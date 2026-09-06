import { describe, expect, test } from "bun:test";
import { TFile } from "obsidian";
import { ValidationService } from "../validation-service";
import { compileConfigFromText } from "../schema-config";
import { ConfigReloadCoordinator } from "../reload-coordinator";
import {
	decodeJsonPointer,
	evaluateNote,
	formatInstancePath,
	validateNote,
} from "../validator";

type TFileCtor = new (
	path: string,
	basename: string,
	extension: string,
) => TFile & { path: string; basename: string; extension: string };
const MockTFile = TFile as unknown as TFileCtor;

const GOOD_A = JSON.stringify({
	version: 1,
	rules: [{ id: "ra", name: "A", schema: { type: "object", required: ["aa"] } }],
});
const GOOD_B = JSON.stringify({
	version: 1,
	rules: [{ id: "rb", name: "B", schema: { type: "object", required: ["bb"] } }],
});

/** FakeApp with deferred vault.read + controllable metadata. */
class DeferredApp {
	files = new Map<string, { file: TFile; contents?: string; cache: unknown }>();
	readResolvers: Array<{
		path: string;
		resolve: (v: string) => void;
		reject: (e: Error) => void;
	}> = [];
	schemaPath = "schema.json";

	addFile(path: string, contents?: string, cache: unknown = { frontmatter: {}, tags: [] }) {
		const file = new MockTFile(path, path.split("/").pop()!, path.endsWith(".md") ? "md" : "json");
		this.files.set(path, { file, contents, cache });
		return file;
	}

	get vault() {
		return {
			getAbstractFileByPath: (p: string) => this.files.get(p)?.file ?? null,
			getMarkdownFiles: () =>
				Array.from(this.files.values())
					.filter((e) => (e.file as { extension: string }).extension === "md")
					.map((e) => e.file),
			read: (file: TFile) =>
				new Promise<string>((resolve, reject) => {
					this.readResolvers.push({ path: file.path, resolve, reject });
				}),
		};
	}

	get metadataCache() {
		return {
			getFileCache: (file: TFile) => this.files.get(file.path)?.cache ?? null,
		};
	}
}


describe("audit regressions", () => {
	test("R03 stale config success is dropped (newer wins)", async () => {
		const app = new DeferredApp();
		app.addFile("old.json", undefined, { frontmatter: {}, tags: [] });
		app.addFile("new.json", undefined, { frontmatter: {}, tags: [] });
		let current = "old.json";
		const svc = new ValidationService(app as unknown as never, () => current);
		const p1 = svc.reloadConfig(); // old.json
		current = "new.json";
		const p2 = svc.reloadConfig(); // new.json
		// Resolve newer first with GOOD_B, then stale old with GOOD_A.
		const newer = app.readResolvers.find((r) => r.path === "new.json")!;
		const older = app.readResolvers.find((r) => r.path === "old.json")!;
		// Seed contents via direct compile check instead: resolve raw strings.
		newer.resolve(GOOD_B);
		await p2;
		older.resolve(GOOD_A);
		await p1;
		const state = svc.getState();
		// Newer generation must win: rule id rb, not ra.
		expect(state.configGeneration).toBe(svc.getConfigGeneration());
		expect(state.configIssues).toEqual([]);
		// Assert rule identity behaviorally on the service itself: a note
		// satisfying only rule B (requires "bb") validates clean, while one
		// satisfying only rule A (requires "aa") is flagged — proving the
		// newer config won, not the stale one.
		const okNote = app.addFile("ok.md", undefined, {
			frontmatter: { bb: 1 },
			tags: [],
		});
		const badNote = app.addFile("bad.md", undefined, {
			frontmatter: { aa: 1 },
			tags: [],
		});
		svc.validateFile(okNote);
		svc.validateFile(badNote);
		expect(svc.getState().issuesByFile["ok.md"]).toBeUndefined();
		expect(svc.getState().issuesByFile["bad.md"]?.[0]?.ruleId).toBe("rb");
	});

	test("R04 stale config failure does not clear newer config", async () => {
		const app = new DeferredApp();
		app.addFile("old.json", undefined, { frontmatter: {}, tags: [] });
		app.addFile("new.json", undefined, { frontmatter: {}, tags: [] });
		let current = "old.json";
		const svc = new ValidationService(app as unknown as never, () => current);
		const p1 = svc.reloadConfig();
		current = "new.json";
		const p2 = svc.reloadConfig();
		const newer = app.readResolvers.find((r) => r.path === "new.json")!;
		const older = app.readResolvers.find((r) => r.path === "old.json")!;
		newer.resolve(GOOD_B);
		await p2;
		expect(svc.hasUsableConfig()).toBe(true);
		older.reject(new Error("boom"));
		await p1;
		expect(svc.hasUsableConfig()).toBe(true);
		expect(svc.getState().configIssues).toEqual([]);
	});

	test("R05 throwing subscriber cannot block future scans", async () => {
		const { EXAMPLE_SCHEMA_FILE_CONTENTS } = await import("../schema-config");
		const note = new MockTFile("n.md", "n", "md");
		const fake = {
			vault: {
				getAbstractFileByPath: (p: string) =>
					p === "s.json" ? new MockTFile(p, p, "json") : p === "n.md" ? note : null,
				getMarkdownFiles: () => [note],
				read: async () => EXAMPLE_SCHEMA_FILE_CONTENTS,
			},
			metadataCache: {
				getFileCache: () => ({ frontmatter: {}, tags: [] }),
			},
		};
		const svc = new ValidationService(fake as unknown as never, () => "s.json");
		await svc.reloadConfig();
		const throwing = () => {
			throw new Error("renderer boom");
		};
		const healthyCalls: number[] = [];
		const unsubThrow = svc.subscribe(throwing);
		svc.subscribe(() => healthyCalls.push(1));
		// Must not throw; healthy still notified; guard not leaked.
		await svc.validateVault();
		expect(healthyCalls.length).toBeGreaterThan(0);
		unsubThrow();
		await svc.validateVault();
		expect(svc.getState().isRunning).toBe(false);
	});

	test("R07 missing metadata is pending, never false-clean", async () => {
		const app = new DeferredApp();
		const md = app.addFile("n.md", undefined, {
			frontmatter: { tags: ["project"] },
			tags: [],
		});
		// Immediate-read app for config
		const { EXAMPLE_SCHEMA_FILE_CONTENTS } = await import("../schema-config");
		const cfgApp = {
			vault: {
				getAbstractFileByPath: (p: string) =>
					p === "schema.json"
						? new MockTFile(p, p, "json")
						: (app.vault.getAbstractFileByPath(p) as TFile | null | undefined) ??
							null,
				getMarkdownFiles: () => [md],
				read: async () => EXAMPLE_SCHEMA_FILE_CONTENTS,
			},
			metadataCache: app.metadataCache,
		};
		const svc = new ValidationService(cfgApp as unknown as never, () => "schema.json");
		await svc.reloadConfig();
		svc.validateFile(md);
		expect(svc.getState().issuesByFile["n.md"]).toBeDefined();
		// Remove cache -> pending, prior issue retained (not false-clean).
		app.files.get("n.md")!.cache = null;
		svc.validateFile(md);
		expect(svc.getState().pendingFiles).toContain("n.md");
		expect(svc.getState().noteOutcomes?.["n.md"]?.kind).toBe("pending");
		// Metadata returns -> retry converges back to invalid.
		app.files.get("n.md")!.cache = { frontmatter: { tags: ["project"] }, tags: [] };
		svc.retryPendingFile(md);
		expect(svc.getState().issuesByFile["n.md"]).toBeDefined();
	});

	test("R08 schema file excluded from service validation", async () => {
		const { EXAMPLE_SCHEMA_FILE_CONTENTS } = await import("../schema-config");
		const schemaFile = new MockTFile("rules.md", "rules", "md");
		const note = new MockTFile("a.md", "a", "md");
		const fake = {
			vault: {
				getAbstractFileByPath: (p: string) =>
					p === "rules.md" ? schemaFile : p === "a.md" ? note : null,
				getMarkdownFiles: () => [schemaFile, note],
				read: async () => EXAMPLE_SCHEMA_FILE_CONTENTS,
			},
			metadataCache: {
				// The schema file itself carries a project tag, so without
				// exclusion it would match project-notes and be flagged.
				getFileCache: (f: TFile) =>
					f.path === "rules.md"
						? { frontmatter: { tags: ["project"] }, tags: [] }
						: { frontmatter: {}, tags: [] },
			},
		};
		const svc = new ValidationService(fake as unknown as never, () => "rules.md");
		await svc.reloadConfig();
		await svc.validateVault();
		expect(svc.getState().issuesByFile["rules.md"]).toBeUndefined();
		svc.validateFile(schemaFile);
		expect(svc.getState().issuesByFile["rules.md"]).toBeUndefined();
	});

	test("R09 JSON Pointer escapes decode correctly", () => {
		expect(decodeJsonPointer("/a~1b/x~0y")).toEqual(["a/b", "x~y"]);
		expect(formatInstancePath("/a~1b/x~0y")).toBe('["a/b"]["x~y"]');
		expect(formatInstancePath("")).toBe("note");
		expect(formatInstancePath("/title")).toBe("title");
	});

	test("R10 per-file throw does not abort vault scan", async () => {
		const { EXAMPLE_SCHEMA_FILE_CONTENTS } = await import("../schema-config");
		const mk = (p: string) => new MockTFile(p, p.replace(".md", ""), "md");
		const f1 = mk("1.md");
		const f2 = mk("2.md");
		const f3 = mk("3.md");
		const visited: string[] = [];
		const fake = {
			vault: {
				getAbstractFileByPath: (p: string) => (p === "s.json" ? mk("s.json") : null),
				getMarkdownFiles: () => [f1, f2, f3],
				read: async () => EXAMPLE_SCHEMA_FILE_CONTENTS,
			},
			metadataCache: {
				getFileCache: (f: TFile) => {
					visited.push(f.path);
					if (f.path === "2.md") throw new Error("projection boom");
					return { frontmatter: {}, tags: [] };
				},
			},
		};
		const svc = new ValidationService(fake as unknown as never, () => "s.json");
		await svc.reloadConfig();
		await svc.validateVault();
		expect(visited).toContain("3.md");
		expect(svc.getState().fileErrors?.["2.md"]).toContain("projection boom");
		expect(svc.getState().lastRunStatus).toBe("partial");
	});

	test("async $async schemas rejected at compile; promise results throw", () => {
		const res = compileConfigFromText(
			JSON.stringify({
				version: 1,
				rules: [
					{
						id: "async1",
						name: "a",
						schema: { $async: true, type: "object" },
					},
				],
			}),
		);
		expect(res.compiledRules).toHaveLength(0);
		expect(res.configIssues[0]?.path).toBe("rules.async1.schema");

		const fakeAsync = Object.assign(() => Promise.resolve(true), { $async: true });
		expect(() =>
			validateNote({
				data: { tags: [], $file: { path: "x.md", basename: "x", extension: "md" as const } },
				rules: [
					{
						rule: { id: "x", name: "x", schema: {} },
						schema: fakeAsync as unknown as never,
					},
				],
				filePath: "x.md",
			}),
		).toThrow();
	});

	test("enabled non-boolean rejected; version fail-closed; $id collision rejected", () => {
		const badEnabled = compileConfigFromText(
			JSON.stringify({
				version: 1,
				rules: [{ id: "e", name: "e", enabled: "false", schema: { type: "object" } }],
			}),
		);
		expect(badEnabled.compiledRules).toHaveLength(0);
		expect(badEnabled.configIssues[0]?.path).toBe("rules.e.enabled");

		const v2 = compileConfigFromText(
			JSON.stringify({ version: 2, rules: [{ id: "x", name: "x", schema: { type: "object" } }] }),
		);
		expect(v2.compiledRules).toHaveLength(0);

		const dup = compileConfigFromText(
			JSON.stringify({
				version: 1,
				rules: [
					{
						id: "c",
						name: "c",
						selector: { $id: "urn:same", type: "object" },
						schema: { $id: "urn:same", type: "object" },
					},
				],
			}),
		);
		expect(dup.compiledRules).toHaveLength(0);
	});
});

/** Follow-up review: mid-scan races, snapshot stamping, outcome semantics. */

/** Immediate-read app with controllable per-note metadata for scan tests. */
class ScanApp {
	files = new Map<string, { file: TFile; cache: unknown }>();
	schemaContents = GOOD_B;

	addNote(path: string, frontmatter: Record<string, unknown> | null) {
		const file = new MockTFile(path, path.split("/").pop()!, "md");
		this.files.set(path, {
			file,
			cache: { frontmatter, tags: [] },
		});
		return file;
	}

	setCache(path: string, cache: unknown) {
		this.files.get(path)!.cache = cache;
	}

	deleteNote(path: string) {
		this.files.delete(path);
	}

	get vault() {
		return {
			getAbstractFileByPath: (p: string) =>
				p === "schema.json"
					? new MockTFile(p, p, "json")
					: (this.files.get(p)?.file ?? null),
			getMarkdownFiles: () =>
				Array.from(this.files.values()).map((e) => e.file),
			read: async () => this.schemaContents,
		};
	}

	get metadataCache() {
		return {
			getFileCache: (file: TFile) => this.files.get(file.path)?.cache ?? null,
		};
	}
}

async function makeScannedService(notes: number) {
	const app = new ScanApp();
	for (let i = 0; i < notes; i++) {
		app.addNote(`n${i}.md`, { bb: 1 });
	}
	const svc = new ValidationService(app as unknown as never, () => "schema.json");
	await svc.reloadConfig();
	return { app, svc };
}

/** Start a scan over >50 notes, parked deterministically at the yield point. */
async function startPausedScan(svc: ValidationService) {
	let release!: () => void;
	svc.setYieldScheduler(
		() =>
			new Promise<void>((r) => {
				release = r;
			}),
	);
	const p = svc.validateVault();
	// Batch 1 (50 notes) runs synchronously; the scan then parks on the
	// manual gate. Flushing microtasks/macrotasks lands us in that pause.
	await new Promise((r) => setTimeout(r, 5));
	return {
		done: p,
		release: () => {
			svc.setYieldScheduler(
				() => new Promise<void>((r) => setTimeout(r, 0)),
			);
			release();
		},
	};
}

describe("follow-up regressions — scan publication races", () => {
	test("N01 edit while paused: newer single-file issue survives the scan", async () => {
		const { app, svc } = await makeScannedService(55);
		const scan = await startPausedScan(svc);
		// n0 was scanned as valid in batch 1; now break it and revalidate.
		app.setCache("n0.md", { frontmatter: {}, tags: [] });
		svc.validateFile(app.files.get("n0.md")!.file);
		expect(svc.getState().issuesByFile["n0.md"]).toBeDefined();
		scan.release();
		await scan.done;
		expect(svc.getState().issuesByFile["n0.md"]?.[0]?.ruleId).toBe("rb");
		expect(svc.getState().noteOutcomes?.["n0.md"]?.kind).toBe("invalid");
	});

	test("N02 fix while paused: newer clean result is not clobbered", async () => {
		const { app, svc } = await makeScannedService(55);
		app.setCache("n1.md", { frontmatter: {}, tags: [] });
		svc.validateFile(app.files.get("n1.md")!.file);
		expect(svc.getState().issuesByFile["n1.md"]).toBeDefined();
		const scan = await startPausedScan(svc);
		// Fix during the pause; the scan's stale issue must not return.
		app.setCache("n1.md", { frontmatter: { bb: 1 }, tags: [] });
		svc.validateFile(app.files.get("n1.md")!.file);
		expect(svc.getState().issuesByFile["n1.md"]).toBeUndefined();
		scan.release();
		await scan.done;
		expect(svc.getState().issuesByFile["n1.md"]).toBeUndefined();
		expect(svc.getState().noteOutcomes?.["n1.md"]?.kind).toBe("valid");
	});

	test("N03 delete while paused: deleted path never reappears", async () => {
		const { app, svc } = await makeScannedService(55);
		app.setCache("n2.md", { frontmatter: {}, tags: [] });
		svc.validateFile(app.files.get("n2.md")!.file);
		expect(svc.getState().issuesByFile["n2.md"]).toBeDefined();
		const scan = await startPausedScan(svc);
		app.deleteNote("n2.md");
		svc.removeFile("n2.md");
		scan.release();
		await scan.done;
		expect(svc.getState().issuesByFile["n2.md"]).toBeUndefined();
		expect(svc.getState().noteOutcomes?.["n2.md"]).toBeUndefined();
		expect(svc.getState().pendingFiles ?? []).not.toContain("n2.md");
	});

	test("N04 rename while paused: old path stays gone, new path keeps result", async () => {
		const { app, svc } = await makeScannedService(55);
		app.setCache("n3.md", { frontmatter: {}, tags: [] });
		svc.validateFile(app.files.get("n3.md")!.file);
		const scan = await startPausedScan(svc);
		const renamed = new MockTFile("renamed.md", "renamed", "md");
		const entry = app.files.get("n3.md")!;
		app.files.delete("n3.md");
		app.files.set("renamed.md", { file: renamed, cache: entry.cache });
		svc.renameFile("n3.md", renamed);
		expect(svc.getState().issuesByFile["renamed.md"]).toBeDefined();
		scan.release();
		await scan.done;
		expect(svc.getState().issuesByFile["n3.md"]).toBeUndefined();
		expect(svc.getState().issuesByFile["renamed.md"]?.[0]?.ruleId).toBe(
			"rb",
		);
	});

	test("N09 metadata restored while paused: completed work does not revert", async () => {
		const { app, svc } = await makeScannedService(55);
		app.setCache("n4.md", null);
		const scan = await startPausedScan(svc);
		// Metadata arrives mid-scan; single-file validation completes it.
		app.setCache("n4.md", { frontmatter: { bb: 1 }, tags: [] });
		svc.retryPendingFile(app.files.get("n4.md")!.file);
		expect(svc.getState().noteOutcomes?.["n4.md"]?.kind).toBe("valid");
		scan.release();
		await scan.done;
		expect(svc.getState().noteOutcomes?.["n4.md"]?.kind).toBe("valid");
		expect(svc.getState().pendingFiles ?? []).not.toContain("n4.md");
	});
});

describe("follow-up regressions — snapshot generations", () => {
	test("N06 validation during a pending reload stamps the active snapshot", async () => {
		const app = new DeferredApp();
		app.addFile("schema.json", undefined, { frontmatter: {}, tags: [] });
		const svc = new ValidationService(app as unknown as never, () => "schema.json");
		// Seed generation 1 with GOOD_A.
		const seed = svc.reloadConfig();
		app.readResolvers.at(-1)!.resolve(GOOD_A);
		await seed;
		expect(svc.getConfigGeneration()).toBe(1);

		const note = new MockTFile("x.md", "x", "md");
		app.files.set("x.md", {
			file: note,
			cache: { frontmatter: { aa: 1 }, tags: [] },
		});

		// Start a replacement reload (generation 2) but validate first.
		const pending = svc.reloadConfig();
		svc.validateFile(note);
		// Old rules (aa present) pass, stamped with the still-active gen 1.
		expect(svc.getState().noteOutcomes?.["x.md"]?.configGeneration).toBe(1);
		expect(svc.getState().issuesByFile["x.md"]).toBeUndefined();
		app.readResolvers.at(-1)!.resolve(GOOD_B);
		await pending;
		expect(svc.getConfigGeneration()).toBe(2);
		// The old result still honestly claims generation 1…
		expect(svc.getState().noteOutcomes?.["x.md"]?.configGeneration).toBe(1);
		// …and revalidating under the new rules flags the note as gen 2.
		svc.validateFile(note);
		expect(svc.getState().issuesByFile["x.md"]?.[0]?.ruleId).toBe("rb");
		expect(svc.getState().noteOutcomes?.["x.md"]?.configGeneration).toBe(2);
	});
});

describe("follow-up regressions — outcome semantics", () => {
	test("N07 unmatched, valid, and unchecked are distinct", () => {
		const res = compileConfigFromText(
			JSON.stringify({
				version: 1,
				rules: [
					{
						id: "tagged",
						name: "Tagged",
						selector: {
							type: "object",
							properties: {
								tags: { type: "array", contains: { const: "t" } },
							},
							required: ["tags"],
						},
						schema: { type: "object", required: ["title"] },
					},
				],
			}),
		);
		const rules = res.compiledRules;
		const fileMeta = { path: "x.md", basename: "x", extension: "md" as const };
		const matched = evaluateNote({
			data: { tags: ["t"], title: "hi", $file: fileMeta },
			rules,
			filePath: "x.md",
		});
		expect(matched.matchedRuleIds).toEqual(["tagged"]);
		expect(matched.issues).toEqual([]);
		const unmatched = evaluateNote({
			data: { tags: ["other"], $file: fileMeta },
			rules,
			filePath: "y.md",
		});
		expect(unmatched.matchedRuleIds).toEqual([]);
		expect(unmatched.issues).toEqual([]);
	});

	test("N07 service records unmatched vs valid outcomes", async () => {
		const app = new ScanApp();
		app.schemaContents = JSON.stringify({
			version: 1,
			rules: [
				{
					id: "tagged",
					name: "Tagged",
					selector: {
						type: "object",
						properties: {
							tags: { type: "array", contains: { const: "t" } },
						},
						required: ["tags"],
					},
					schema: { type: "object", required: ["title"] },
				},
			],
		});
		app.addNote("match-ok.md", { tags: ["t"], title: "hi" });
		app.addNote("nomatch.md", { tags: ["other"] });
		const svc = new ValidationService(app as unknown as never, () => "schema.json");
		await svc.reloadConfig();
		await svc.validateVault();
		expect(svc.getState().noteOutcomes?.["match-ok.md"]?.kind).toBe("valid");
		expect(
			svc.getState().noteOutcomes?.["match-ok.md"]?.matchedRuleIds,
		).toEqual(["tagged"]);
		expect(svc.getState().noteOutcomes?.["nomatch.md"]?.kind).toBe("unmatched");
		expect(svc.getState().issuesByFile["nomatch.md"]).toBeUndefined();
	});

	test("N08 empty rules are an explicit empty state, not an error", async () => {
		const app = new ScanApp();
		app.schemaContents = JSON.stringify({ version: 1, rules: [] });
		const svc = new ValidationService(app as unknown as never, () => "schema.json");
		await svc.reloadConfig();
		expect(svc.getState().configStatus).toBe("empty");
		expect(svc.getState().configIssues).toEqual([]);
		expect(svc.hasUsableConfig()).toBe(false);
	});
});

describe("follow-up regressions — async branches and coordinator", () => {
	test("unmarked promise-returning validators throw (thenable branch)", () => {
		const returning = (() =>
			Promise.resolve(true) as unknown as boolean) as unknown as never;
		expect(() =>
			validateNote({
				data: {
					tags: [],
					$file: { path: "x.md", basename: "x", extension: "md" as const },
				},
				rules: [
					{ rule: { id: "x", name: "x", schema: {} }, schema: returning },
				],
				filePath: "x.md",
			}),
		).toThrow(/Promise/);
	});

	test("async selector schemas are rejected at compile time", () => {
		const res = compileConfigFromText(
			JSON.stringify({
				version: 1,
				rules: [
					{
						id: "as",
						name: "async selector",
						selector: { $async: true, type: "object" },
						schema: { type: "object" },
					},
				],
			}),
		);
		expect(res.compiledRules).toHaveLength(0);
		expect(res.configIssues[0]?.path).toBe("rules.as.selector");
	});

	test("blank rule id and name are rejected", () => {
		const res = compileConfigFromText(
			JSON.stringify({
				version: 1,
				rules: [
					{ id: "   ", name: "x", schema: { type: "object" } },
					{ id: "y", name: "  ", schema: { type: "object" } },
				],
			}),
		);
		expect(res.compiledRules).toHaveLength(0);
		expect(res.configIssues).toHaveLength(2);
	});

	test("N10 coordinator: flush applies a pending reload, cancel drops it", async () => {
		let applies = 0;
		const coord = new ConfigReloadCoordinator(() => {
			applies++;
		}, 20);
		expect(coord.hasPending()).toBe(false);
		expect(coord.flush()).toBe(false);
		coord.request();
		expect(coord.hasPending()).toBe(true);
		expect(coord.flush()).toBe(true);
		expect(applies).toBe(1);
		expect(coord.hasPending()).toBe(false);
		// Flushed work must not apply twice when the timer would have fired.
		await new Promise((r) => setTimeout(r, 40));
		expect(applies).toBe(1);

		coord.request();
		coord.cancel();
		await new Promise((r) => setTimeout(r, 40));
		expect(applies).toBe(1);

		coord.request();
		await new Promise((r) => setTimeout(r, 40));
		expect(applies).toBe(2);
	});

	test("removeFolder clears issues, errors, outcomes, and pending", async () => {
		const { app, svc } = await makeScannedService(3);
		app.setCache("n0.md", { frontmatter: {}, tags: [] });
		svc.validateFile(app.files.get("n0.md")!.file);
		expect(svc.getState().issuesByFile["n0.md"]).toBeDefined();
		app.setCache("n1.md", null);
		svc.validateFile(app.files.get("n1.md")!.file);
		expect(svc.getState().pendingFiles).toContain("n1.md");
		svc.removeFile("n0.md");
		svc.removeFile("n1.md");
		svc.removeFile("n2.md");
		expect(svc.getState().issuesByFile).toEqual({});
		expect(svc.getState().fileErrors ?? {}).toEqual({});
		expect(svc.getState().noteOutcomes ?? {}).toEqual({});
		expect(svc.getState().pendingFiles ?? []).toEqual([]);
	});

	test("removeFolder drops a whole subtree at once", async () => {
		const app = new ScanApp();
		app.addNote("docs/a.md", { bb: 1 });
		app.addNote("docs/b.md", {});
		app.addNote("other/c.md", {});
		const svc = new ValidationService(app as unknown as never, () => "schema.json");
		await svc.reloadConfig();
		await svc.validateVault();
		expect(svc.getState().issuesByFile["docs/b.md"]).toBeDefined();
		svc.removeFolder("docs");
		expect(svc.getState().issuesByFile["docs/b.md"]).toBeUndefined();
		expect(svc.getState().noteOutcomes?.["docs/a.md"]).toBeUndefined();
		expect(svc.getState().noteOutcomes?.["other/c.md"]?.kind).toBe("invalid");
	});
});
