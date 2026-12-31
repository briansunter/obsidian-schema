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
		const byPath = new Map<string, TFile>([
			["s.json", mk("s.json")],
			["1.md", f1],
			["2.md", f2],
			["3.md", f3],
		]);
		const fake = {
			vault: {
				// Coherent vault: every listed markdown file resolves, as in
				// a real host. (The admission gate rechecks existence, so a
				// null return here would skip the candidate entirely.)
				getAbstractFileByPath: (p: string) => byPath.get(p) ?? null,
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
	throwOnLookup = new Set<string>();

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
			getAbstractFileByPath: (p: string) => {
				if (this.throwOnLookup.has(p)) throw new Error(`lookup boom: ${p}`);
				return p === "schema.json"
					? new MockTFile(p, p, "json")
					: (this.files.get(p)?.file ?? null);
			},
			getMarkdownFiles: () =>
				Array.from(this.files.values()).map((e) => e.file),
			read: async () => this.schemaContents,
		};
	}

	get metadataCache() {
		return {
			getFileCache: (file: TFile) => {
				const cache = this.files.get(file.path)?.cache ?? null;
				if (
					cache !== null &&
					typeof cache === "object" &&
					"__throw" in (cache as Record<string, unknown>)
				) {
					throw new Error(
						String((cache as Record<string, unknown>).__throw),
					);
				}
				return cache;
			},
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
		const app = new ScanApp();
		app.addNote("gone/bad.md", {});
		app.addNote("gone/err.md", { bb: 1 });
		app.addNote("gone/wait.md", { bb: 1 });
		app.addNote("stays/ok.md", { bb: 1 });
		const svc = new ValidationService(app as unknown as never, () => "schema.json");
		await svc.reloadConfig();
		svc.validateFile(app.files.get("gone/bad.md")!.file);
		expect(svc.getState().issuesByFile["gone/bad.md"]).toBeDefined();
		app.setCache("gone/err.md", { __throw: "cache boom" });
		svc.validateFile(app.files.get("gone/err.md")!.file);
		expect(svc.getState().fileErrors?.["gone/err.md"]).toContain("cache boom");
		expect(svc.getState().noteOutcomes?.["gone/err.md"]?.kind).toBe("error");
		app.setCache("gone/err.md", { frontmatter: { bb: 1 }, tags: [] });
		app.setCache("gone/wait.md", null);
		svc.validateFile(app.files.get("gone/wait.md")!.file);
		expect(svc.getState().pendingFiles).toContain("gone/wait.md");
		svc.validateFile(app.files.get("stays/ok.md")!.file);
		svc.removeFolder("gone");
		for (const p of ["gone/bad.md", "gone/err.md", "gone/wait.md"]) {
			expect(svc.getState().issuesByFile[p]).toBeUndefined();
			expect(svc.getState().fileErrors?.[p]).toBeUndefined();
			expect(svc.getState().noteOutcomes?.[p]).toBeUndefined();
			expect(svc.getState().pendingFiles ?? []).not.toContain(p);
		}
		expect(svc.getState().noteOutcomes?.["stays/ok.md"]?.kind).toBe("valid");
	});

	test("removeFolder drops a whole subtree at once", async () => {
		const app = new ScanApp();
		app.addNote("docs/a.md", { bb: 1 });
		app.addNote("docs/b.md", {});
		app.addNote("docs/err.md", { bb: 1 });
		app.addNote("other/c.md", {});
		const svc = new ValidationService(app as unknown as never, () => "schema.json");
		await svc.reloadConfig();
		// Seed a runtime error outcome inside the subtree before the scan.
		app.setCache("docs/err.md", { __throw: "seed boom" });
		svc.validateFile(app.files.get("docs/err.md")!.file);
		app.setCache("docs/err.md", { frontmatter: { bb: 1 }, tags: [] });
		await svc.validateVault();
		expect(svc.getState().issuesByFile["docs/b.md"]).toBeDefined();
		svc.removeFolder("docs");
		expect(svc.getState().issuesByFile["docs/b.md"]).toBeUndefined();
		expect(svc.getState().noteOutcomes?.["docs/a.md"]).toBeUndefined();
		expect(svc.getState().noteOutcomes?.["docs/err.md"]).toBeUndefined();
		expect(svc.getState().fileErrors?.["docs/err.md"]).toBeUndefined();
		expect(svc.getState().noteOutcomes?.["other/c.md"]?.kind).toBe("invalid");
	});
});

describe("scan races across batch positions", () => {
	// Positions relative to the 50-note batch boundary: already read (n0),
	// next to be read (n50), and deep in the second batch (n54).
	const POSITIONS = [
		{ name: "read", note: "n0.md" },
		{ name: "next", note: "n50.md" },
		{ name: "later", note: "n54.md" },
	];

	for (const { name, note } of POSITIONS) {
		test(`edit while paused (${name}): newer issue survives`, async () => {
			const { app, svc } = await makeScannedService(55);
			const scan = await startPausedScan(svc);
			app.setCache(note, { frontmatter: {}, tags: [] });
			svc.validateFile(app.files.get(note)!.file);
			scan.release();
			await scan.done;
			expect(svc.getState().issuesByFile[note]?.[0]?.ruleId).toBe("rb");
			expect(svc.getState().noteOutcomes?.[note]?.kind).toBe("invalid");
		});

		test(`delete while paused (${name}): absent from every category`, async () => {
			const { app, svc } = await makeScannedService(55);
			const scan = await startPausedScan(svc);
			app.deleteNote(note);
			svc.removeFile(note);
			scan.release();
			await scan.done;
			const state = svc.getState();
			expect(state.issuesByFile[note]).toBeUndefined();
			expect(state.fileErrors?.[note]).toBeUndefined();
			expect(state.noteOutcomes?.[note]).toBeUndefined();
			expect(state.pendingFiles ?? []).not.toContain(note);
		});

		test(`rename while paused (${name}): old gone, new kept`, async () => {
			const { app, svc } = await makeScannedService(55);
			app.setCache(note, { frontmatter: {}, tags: [] });
			svc.validateFile(app.files.get(note)!.file);
			const scan = await startPausedScan(svc);
			const target = note.replace(".md", "-moved.md");
			const renamed = new MockTFile(target, target.replace(".md", ""), "md");
			const entry = app.files.get(note)!;
			app.files.delete(note);
			app.files.set(target, { file: renamed, cache: entry.cache });
			svc.renameFile(note, renamed);
			scan.release();
			await scan.done;
			expect(svc.getState().issuesByFile[note]).toBeUndefined();
			expect(svc.getState().noteOutcomes?.[note]).toBeUndefined();
			expect(svc.getState().issuesByFile[target]?.[0]?.ruleId).toBe("rb");
		});
	}

	test("B01 delete of unread note: never recorded, even as pending", async () => {
		const { app, svc } = await makeScannedService(55);
		const scan = await startPausedScan(svc);
		// n50 sits in the second batch: unread when deleted.
		app.deleteNote("n50.md");
		svc.removeFile("n50.md");
		scan.release();
		await scan.done;
		const state = svc.getState();
		expect(state.issuesByFile["n50.md"]).toBeUndefined();
		expect(state.fileErrors?.["n50.md"]).toBeUndefined();
		expect(state.noteOutcomes?.["n50.md"]).toBeUndefined();
		expect(state.pendingFiles ?? []).not.toContain("n50.md");
		expect(state.lastRunStatus).toBe("ok");
	});

	test("B02 folder deleted mid-scan: subtree never republished", async () => {
		const app = new ScanApp();
		for (let i = 0; i < 51; i++) {
			app.addNote(`docs/n${i}.md`, {});
		}
		const svc = new ValidationService(app as unknown as never, () => "schema.json");
		await svc.reloadConfig();
		const scan = await startPausedScan(svc);
		// Folder-only event sequence: no per-file child events.
		for (const path of [...app.files.keys()]) app.deleteNote(path);
		svc.removeFolder("docs");
		scan.release();
		await scan.done;
		const state = svc.getState();
		expect(Object.keys(state.issuesByFile)).toEqual([]);
		expect(Object.keys(state.noteOutcomes ?? {})).toEqual([]);
		expect(Object.keys(state.fileErrors ?? {})).toEqual([]);
		expect(state.pendingFiles ?? []).toEqual([]);
	});

	test("B03a rename to .txt via mutated object: not validated", async () => {
		const { app, svc } = await makeScannedService(55);
		const scan = await startPausedScan(svc);
		// Same vault object, new identity: extension no longer markdown.
		const entry = app.files.get("n50.md")!;
		(entry.file as { path: string }).path = "n50.txt";
		(entry.file as { extension: string }).extension = "txt";
		app.files.delete("n50.md");
		app.files.set("n50.txt", entry);
		svc.removeFile("n50.md");
		scan.release();
		await scan.done;
		const state = svc.getState();
		expect(state.issuesByFile["n50.md"]).toBeUndefined();
		expect(state.issuesByFile["n50.txt"]).toBeUndefined();
		expect(state.noteOutcomes?.["n50.txt"]).toBeUndefined();
	});

	test("B03b rename to .txt via replacement object: not validated", async () => {
		const { app, svc } = await makeScannedService(55);
		const scan = await startPausedScan(svc);
		const replacement = new MockTFile("n50.txt", "n50", "txt");
		app.files.delete("n50.md");
		app.files.set("n50.txt", {
			file: replacement,
			cache: { frontmatter: {}, tags: [] },
		});
		svc.removeFile("n50.md");
		scan.release();
		await scan.done;
		const state = svc.getState();
		expect(state.issuesByFile["n50.md"]).toBeUndefined();
		expect(state.issuesByFile["n50.txt"]).toBeUndefined();
		expect(state.noteOutcomes?.["n50.txt"]).toBeUndefined();
	});

	test("B04 refresh after path becomes excluded: old results removed", async () => {
		const app = new ScanApp();
		app.addNote("rules.md", { tags: ["project"], status: "x" });
		const { EXAMPLE_SCHEMA_FILE_CONTENTS } = await import("../schema-config");
		app.schemaContents = EXAMPLE_SCHEMA_FILE_CONTENTS;
		let schemaPath = "schema.json";
		const svc = new ValidationService(app as unknown as never, () => schemaPath);
		await svc.reloadConfig();
		// rules.md is an ordinary note here: project tag matches, but the
		// example project schema is satisfied (status+owner present?) — force
		// an issue by dropping owner.
		app.setCache("rules.md", {
			frontmatter: { tags: ["project"], status: "active" },
			tags: [],
		});
		svc.validateFile(app.files.get("rules.md")!.file);
		expect(svc.getState().issuesByFile["rules.md"]).toBeDefined();
		expect(svc.getState().noteOutcomes?.["rules.md"]?.configGeneration).toBe(1);
		// Now the configured schema path IS rules.md: refresh must exclude it
		// and must not re-import its generation-1 issues.
		schemaPath = "rules.md";
		await svc.refresh();
		expect(svc.getConfigGeneration()).toBe(2);
		expect(svc.getState().issuesByFile["rules.md"]).toBeUndefined();
		expect(svc.getState().noteOutcomes?.["rules.md"]).toBeUndefined();
	});
});

describe("scan failure propagation", () => {
	test("B05 queued caller rejects when the scan fails", async () => {
		const { app, svc } = await makeScannedService(55);
		void app;
		svc.setYieldScheduler(() => Promise.reject(new Error("yield boom")));
		const a = svc.validateVault();
		const b = svc.validateVault();
		// try/catch rather than expect().rejects (Bun 1.4 misattributes
		// rejections already in flight through waiter plumbing).
		try {
			await a;
			expect.unreachable("first caller should reject");
		} catch (err) {
			expect((err as Error).message).toBe("yield boom");
		}
		try {
			await b;
			expect.unreachable("queued caller should reject, not succeed");
		} catch (err) {
			expect((err as Error).message).toBe("yield boom");
		}
		expect(svc.getCompletedScanCount()).toBe(0);
		expect(svc.getState().lastRunStatus).toBe("failed");
		expect(svc.getState().pendingFiles ?? []).toEqual([]);
		expect(svc.getState().isRunning).toBe(false);
		// The service recovers: a later scan works.
		svc.setYieldScheduler(() => new Promise<void>((r) => setTimeout(r, 0)));
		await svc.validateVault();
		expect(svc.getCompletedScanCount()).toBe(1);
		expect(svc.getState().lastRunStatus).toBe("ok");
	});
});

describe("staleness disclosure and agreement", () => {
	test("B06 retained old-generation outcomes are detectable as stale", async () => {
		const app = new DeferredApp();
		app.addFile("schema.json", undefined, { frontmatter: {}, tags: [] });
		const svc = new ValidationService(app as unknown as never, () => "schema.json");
		const first = svc.reloadConfig();
		app.readResolvers.at(-1)!.resolve(GOOD_A);
		await first;
		const note = new MockTFile("x.md", "x", "md");
		app.files.set("x.md", {
			file: note,
			cache: { frontmatter: { aa: 1 }, tags: [] },
		});
		svc.validateFile(note);
		expect(svc.getState().noteOutcomes?.["x.md"]?.kind).toBe("valid");
		const second = svc.reloadConfig();
		app.readResolvers.at(-1)!.resolve(GOOD_B);
		await second;
		const state = svc.getState();
		const outcome = state.noteOutcomes?.["x.md"];
		// The view's staleness rule: only present clean results whose
		// generation matches the active configuration.
		const isCurrent =
			outcome?.configGeneration === state.configGeneration;
		expect(state.configGeneration).toBe(2);
		expect(outcome?.configGeneration).toBe(1);
		expect(isCurrent).toBe(false);
	});

	test("incremental results agree with a fresh full scan", async () => {
		const seed: Array<[string, Record<string, unknown> | null]> = [];
		for (let i = 0; i < 60; i++) {
			seed.push([`m${i}.md`, i % 3 === 0 ? {} : { bb: i }]);
		}
		const build = () => {
			const app = new ScanApp();
			for (const [p, fm] of seed) app.addNote(p, fm);
			return app;
		};
		// Incremental service: event sequence, then a settling scan.
		const appA = build();
		const svcA = new ValidationService(appA as unknown as never, () => "schema.json");
		await svcA.reloadConfig();
		await svcA.validateVault();
		// Edit m1 (break), fix m3, delete m6, rename m9, add new60.
		appA.setCache("m1.md", { frontmatter: {}, tags: [] });
		svcA.validateFile(appA.files.get("m1.md")!.file);
		appA.setCache("m3.md", { frontmatter: { bb: 3 }, tags: [] });
		svcA.validateFile(appA.files.get("m3.md")!.file);
		appA.deleteNote("m6.md");
		svcA.removeFile("m6.md");
		const m9renamed = new MockTFile("m9r.md", "m9r", "md");
		const m9entry = appA.files.get("m9.md")!;
		appA.files.delete("m9.md");
		appA.files.set("m9r.md", { file: m9renamed, cache: m9entry.cache });
		svcA.renameFile("m9.md", m9renamed);
		const fresh = appA.addNote("new60.md", {});
		svcA.validateFile(fresh);
		await svcA.validateVault();
		// Fresh service over the identical final vault snapshot.
		const appB = build();
		appB.setCache("m1.md", { frontmatter: {}, tags: [] });
		appB.setCache("m3.md", { frontmatter: { bb: 3 }, tags: [] });
		appB.deleteNote("m6.md");
		appB.files.delete("m9.md");
		appB.files.set("m9r.md", { file: m9renamed, cache: m9entry.cache });
		appB.addNote("new60.md", {});
		const svcB = new ValidationService(appB as unknown as never, () => "schema.json");
		await svcB.reloadConfig();
		await svcB.validateVault();

		const summarize = (svc: ValidationService) => {
			const s = svc.getState();
			const issues: Record<string, string[]> = {};
			for (const [p, list] of Object.entries(s.issuesByFile)) {
				issues[p] = list.map((i) => i.ruleId).sort();
			}
			const outcomes: Record<string, string> = {};
			for (const [p, o] of Object.entries(s.noteOutcomes ?? {})) {
				outcomes[p] = `${o.kind}:${(o.matchedRuleIds ?? []).sort().join(",")}`;
			}
			return {
				issues,
				outcomes,
				pending: [...(s.pendingFiles ?? [])].sort(),
				errors: Object.keys(s.fileErrors ?? {}).sort(),
			};
		};
		expect(summarize(svcA)).toEqual(summarize(svcB));
	});
});

describe("restoration lifecycle (C01/C02/C03)", () => {
	test("C01 scan discovers recreation without any single-file validation", async () => {
		const { app, svc } = await makeScannedService(3);
		const victim = app.files.get("n0.md")!.file;
		app.setCache("n0.md", { frontmatter: {}, tags: [] });
		svc.validateFile(victim);
		expect(svc.getState().issuesByFile["n0.md"]).toBeDefined();
		// Delete, then recreate with a new object; no validateFile/observe.
		app.deleteNote("n0.md");
		svc.removeFile("n0.md");
		const recreated = new MockTFile("n0.md", "n0", "md");
		app.files.set("n0.md", {
			file: recreated,
			cache: { frontmatter: {}, tags: [] },
		});
		// Manual refresh alone must validate the replacement.
		await svc.validateVault();
		expect(svc.getState().issuesByFile["n0.md"]?.[0]?.ruleId).toBe("rb");
		expect(svc.getState().noteOutcomes?.["n0.md"]?.kind).toBe("invalid");
	});

	test("C01 observed recreation converges (automatic-validation-disabled path)", async () => {
		const { app, svc } = await makeScannedService(3);
		app.deleteNote("n1.md");
		svc.removeFile("n1.md");
		const recreated = new MockTFile("n1.md", "n1", "md");
		app.files.set("n1.md", {
			file: recreated,
			cache: { frontmatter: {}, tags: [] },
		});
		// What main.handleNoteEvent does when automatic validation is off:
		// lifecycle observation only, no evaluation.
		svc.noteObserved(recreated);
		await svc.validateVault();
		expect(svc.getState().issuesByFile["n1.md"]?.[0]?.ruleId).toBe("rb");
		expect(svc.getState().noteOutcomes?.["n1.md"]?.kind).toBe("invalid");
	});

	test("C02 folder restored mid-scan: newer live result survives", async () => {
		const app = new ScanApp();
		for (let i = 0; i < 55; i++) {
			app.addNote(`docs/n${i}.md`, { bb: 1 });
		}
		const svc = new ValidationService(app as unknown as never, () => "schema.json");
		await svc.reloadConfig();
		const scan = await startPausedScan(svc);
		// Delete, restore with a broken replacement, validate it live.
		const target = app.files.get("docs/n0.md")!;
		app.files.delete("docs/n0.md");
		svc.removeFile("docs/n0.md");
		const replacement = new MockTFile("docs/n0.md", "n0", "md");
		app.files.set("docs/n0.md", {
			file: replacement,
			cache: { frontmatter: {}, tags: [] },
		});
		void target;
		svc.noteObserved(replacement);
		svc.validateFile(replacement);
		expect(svc.getState().issuesByFile["docs/n0.md"]).toBeDefined();
		scan.release();
		await scan.done;
		// The old scan must not discard the newer, correct live result.
		expect(svc.getState().issuesByFile["docs/n0.md"]?.[0]?.ruleId).toBe(
			"rb",
		);
		expect(svc.getState().noteOutcomes?.["docs/n0.md"]?.kind).toBe("invalid");
	});

	test("C03 stale object validates nothing; current object works", async () => {
		const { app, svc } = await makeScannedService(2);
		const stale = app.files.get("n0.md")!.file;
		app.files.delete("n0.md");
		svc.removeFile("n0.md");
		// No metadata anywhere: lookup resolves null.
		svc.validateFile(stale);
		expect(svc.getState().noteOutcomes?.["n0.md"]).toBeUndefined();
		expect(svc.getState().pendingFiles ?? []).not.toContain("n0.md");
		expect(svc.getState().fileErrors?.["n0.md"]).toBeUndefined();
		// Recreated under a new identity validates normally.
		const recreated = new MockTFile("n0.md", "n0", "md");
		app.files.set("n0.md", {
			file: recreated,
			cache: { frontmatter: {}, tags: [] },
		});
		svc.validateFile(recreated);
		expect(svc.getState().issuesByFile["n0.md"]?.[0]?.ruleId).toBe("rb");
	});
});

describe("completion, failure, and summary", () => {
	test("progress-only ticks preserve results but a new pending note notifies result subscribers", async () => {
		const { app, svc } = await makeScannedService(151);
		app.setCache("n51.md", null);
		const updates: string[] = [];
		svc.subscribe((change) => {
			const { scanProgress, pendingFiles } = svc.getState();
			if (!scanProgress) return;
			updates.push(`${change} ${scanProgress.completed} ${pendingFiles?.length}`);
		});
		await svc.validateVault();
		expect(updates).toEqual(["progress 0 0", "progress 50 0", "state 100 1", "progress 150 1"]);
		expect(svc.getState().pendingFiles).toEqual(["n51.md"]);
		expect(svc.getValidationSummary().status).toBe("partial");
	});

	test("current note rule names belong to the checked schema and revision", async () => {
		const { app, svc } = await makeScannedService(1);
		const file = app.files.get("n0.md")!.file;
		await svc.validateVault();
		expect(svc.getMatchedRuleNames(file.path)).toEqual(["B"]);
		svc.noteObserved(file);
		expect(svc.getMatchedRuleNames(file.path)).toEqual([]);
		svc.validateFile(file);
		expect(svc.getMatchedRuleNames(file.path)).toEqual(["B"]);
		app.schemaContents = GOOD_A;
		await svc.reloadConfig();
		expect(svc.getMatchedRuleNames(file.path)).toEqual([]);
		svc.validateFile(file);
		expect(svc.getMatchedRuleNames(file.path)).toEqual(["A"]);
		expect(svc.getState().noteOutcomes?.[file.path]?.kind).toBe("invalid");
	});

	test("C04 dispose during follow-up settles callers as cancelled", async () => {
		const { svc } = await makeScannedService(55);
		// Persistent manual gate (unlike startPausedScan, which restores the
		// real timer on release) so the follow-up parks until told otherwise.
		let release!: () => void;
		svc.setYieldScheduler(
			() =>
				new Promise<void>((r) => {
					release = r;
				}),
		);
		const a = svc.validateVault();
		await new Promise((r) => setTimeout(r, 5));
		const b = svc.validateVault();
		release();
		await new Promise((r) => setTimeout(r, 5));
		// Initial scan finished (count 1); follow-up is parked again.
		expect(svc.getCompletedScanCount()).toBe(1);
		svc.dispose();
		release();
		const [aCompletion, bCompletion] = await Promise.all([a, b]);
		expect(aCompletion).toEqual({ kind: "cancelled" });
		expect(bCompletion).toEqual({ kind: "cancelled" });
		expect(svc.getCompletedScanCount()).toBe(1);
	});

	test("C06 reload supersedes a paused scan explicitly", async () => {
		const { app, svc } = await makeScannedService(55);
		const scan = await startPausedScan(svc);
		app.schemaContents = GOOD_A;
		await svc.reloadConfig();
		scan.release();
		const completion = await scan.done;
		expect(completion).toEqual({ kind: "superseded" });
		expect(svc.getConfigGeneration()).toBe(2);
	});

	test("C05 lookup failure records an error, not silent exclusion", async () => {
		const app = new ScanApp();
		app.addNote("ok.md", { bb: 1 });
		app.addNote("bad-lookup.md", {});
		const svc = new ValidationService(app as unknown as never, () => "schema.json");
		await svc.reloadConfig();
		// Single-file path first.
		app.throwOnLookup.add("bad-lookup.md");
		svc.validateFile(app.files.get("bad-lookup.md")!.file);
		expect(svc.getState().fileErrors?.["bad-lookup.md"]).toContain(
			"Could not check",
		);
		app.throwOnLookup.delete("bad-lookup.md");
		// Full-scan path: one throwing lookup among healthy notes.
		app.throwOnLookup.add("bad-lookup.md");
		await svc.validateVault();
		expect(svc.getState().fileErrors?.["bad-lookup.md"]).toContain(
			"Could not check",
		);
		expect(svc.getState().noteOutcomes?.["bad-lookup.md"]?.kind).toBe("error");
		expect(svc.getState().lastRunStatus).toBe("partial");
		expect(svc.getState().noteOutcomes?.["ok.md"]?.kind).toBe("valid");
	});

	test("summary covers every run state", async () => {
		const app = new ScanApp();
		const svc = new ValidationService(app as unknown as never, () => "schema.json");
		await svc.reloadConfig();
		expect(svc.getValidationSummary().status).toBe("not-validated");

		app.addNote("a.md", {});
		await svc.validateVault();
		expect(svc.getValidationSummary().status).toBe("issues");

		app.setCache("a.md", { frontmatter: { bb: 1 }, tags: [] });
		svc.validateFile(app.files.get("a.md")!.file);
		await svc.validateVault();
		expect(svc.getValidationSummary().status).toBe("clean");

		app.setCache("a.md", null);
		svc.validateFile(app.files.get("a.md")!.file);
		expect(svc.getValidationSummary().status).toBe("partial");

		app.setCache("a.md", { frontmatter: { bb: 1 }, tags: [] });
		svc.retryPendingFile(app.files.get("a.md")!.file);
		app.schemaContents = GOOD_A;
		await svc.reloadConfig();
		// Gen-2 config, gen-1 outcomes retained: stale, not clean.
		expect(svc.getValidationSummary().status).toBe("stale");

		app.schemaContents = "{not json";
		await svc.reloadConfig();
		expect(svc.getValidationSummary().status).toBe("config-error");

		app.schemaContents = JSON.stringify({ version: 1, rules: [] });
		await svc.reloadConfig();
		expect(svc.getValidationSummary().status).toBe("empty");
	});

	test("incremental work agrees with a fresh scan without repair", async () => {
		const seed: Array<[string, Record<string, unknown> | null]> = [];
		for (let i = 0; i < 20; i++) {
			seed.push([`k${i}.md`, i % 4 === 0 ? {} : { bb: i }]);
		}
		const build = () => {
			const app = new ScanApp();
			for (const [p, fm] of seed) app.addNote(p, fm);
			return app;
		};
		// Service A: only incremental event operations, never a full scan.
		const appA = build();
		const svcA = new ValidationService(appA as unknown as never, () => "schema.json");
		await svcA.reloadConfig();
		// Break k1, fix k4, delete k8, rename k12, observe-only recreate k16.
		appA.setCache("k1.md", { frontmatter: {}, tags: [] });
		svcA.validateFile(appA.files.get("k1.md")!.file);
		appA.setCache("k4.md", { frontmatter: { bb: 4 }, tags: [] });
		svcA.validateFile(appA.files.get("k4.md")!.file);
		appA.deleteNote("k8.md");
		svcA.removeFile("k8.md");
		const k12r = new MockTFile("k12r.md", "k12r", "md");
		const k12entry = appA.files.get("k12.md")!;
		appA.files.delete("k12.md");
		appA.files.set("k12r.md", { file: k12r, cache: k12entry.cache });
		svcA.renameFile("k12.md", k12r);
		appA.deleteNote("k16.md");
		svcA.removeFile("k16.md");
		const k16new = new MockTFile("k16.md", "k16", "md");
		appA.files.set("k16.md", {
			file: k16new,
			cache: { frontmatter: { bb: 16 }, tags: [] },
		});
		svcA.noteObserved(k16new);
		// Fresh service B over the identical final content, with a scan.
		const appB = build();
		appB.setCache("k1.md", { frontmatter: {}, tags: [] });
		appB.setCache("k4.md", { frontmatter: { bb: 4 }, tags: [] });
		appB.deleteNote("k8.md");
		appB.files.delete("k12.md");
		appB.files.set("k12r.md", { file: k12r, cache: k12entry.cache });
		appB.deleteNote("k16.md");
		appB.files.set("k16.md", {
			file: k16new,
			cache: { frontmatter: { bb: 16 }, tags: [] },
		});
		const svcB = new ValidationService(appB as unknown as never, () => "schema.json");
		await svcB.reloadConfig();
		await svcB.validateVault();

		const a = svcA.getState();
		const b = svcB.getState();
		// Every issue A reports must be real in B.
		for (const [p, list] of Object.entries(a.issuesByFile)) {
			expect(list.map((i) => i.ruleId).sort()).toEqual(
				(b.issuesByFile[p] ?? []).map((i) => i.ruleId).sort(),
			);
		}
		// Every evaluated A outcome must match B's outcome kind. An A
		// outcome of "stale" (observed but not yet re-evaluated) is
		// honestly incomplete: B may hold any evaluated kind there.
		for (const [p, o] of Object.entries(a.noteOutcomes ?? {})) {
			if (o.kind === "stale") continue;
			expect(b.noteOutcomes?.[p]?.kind).toBe(o.kind);
		}
		// A must hold nothing for deleted paths or the old config.
		expect(a.issuesByFile["k8.md"]).toBeUndefined();
		expect(a.noteOutcomes?.["k12.md"]).toBeUndefined();
		expect(svcA.getConfigGeneration()).toBe(svcB.getConfigGeneration());
		// k16 was observed but never evaluated on A: honestly stale there.
		expect(a.noteOutcomes?.["k16.md"]?.kind).toBe("stale");
		expect(b.noteOutcomes?.["k16.md"]?.kind).toBe("valid");
	});
});

describe("folder restoration and dirty state (D01/D03/D04)", () => {
	for (const note of ["docs/n0.md", "docs/n50.md"]) {
		test(`D01 folder remove/restore mid-scan (${note}): live result survives`, async () => {
			const app = new ScanApp();
			for (let i = 0; i < 55; i++) {
				app.addNote(`docs/n${i}.md`, { bb: 1 });
			}
			const svc = new ValidationService(
				app as unknown as never,
				() => "schema.json",
			);
			await svc.reloadConfig();
			const scan = await startPausedScan(svc);
			// Real folder operation (not removeFile): epoch advances.
			app.deleteNote(note);
			svc.removeFolder("docs");
			// Restore + observe + validate the replacement before resuming.
			const replacement = new MockTFile(
				note,
				note.split("/").pop()!.replace(".md", ""),
				"md",
			);
			app.files.set(note, {
				file: replacement,
				cache: { frontmatter: {}, tags: [] },
			});
			svc.noteObserved(replacement);
			svc.validateFile(replacement);
			expect(svc.getState().issuesByFile[note]).toBeDefined();
			scan.release();
			const completion = await scan.done;
			expect(completion.kind).toBe("completed");
			expect(svc.getState().issuesByFile[note]?.[0]?.ruleId).toBe("rb");
			expect(svc.getState().noteOutcomes?.[note]?.kind).toBe("invalid");
		});
	}

	test("D03 observed edit without evaluation stays accounted, never clean", async () => {
		const { app, svc } = await makeScannedService(51);
		const scan = await startPausedScan(svc);
		// Change an already-read note; observe, but run no evaluation.
		app.setCache("n0.md", { frontmatter: {}, tags: [] });
		svc.noteObserved(app.files.get("n0.md")!.file);
		scan.release();
		const completion = await scan.done;
		expect(completion.kind).toBe("completed");
		const state = svc.getState();
		expect(Object.keys(state.noteOutcomes ?? {})).toHaveLength(51);
		expect(state.noteOutcomes?.["n0.md"]?.kind).toBe("stale");
		const summary = svc.getValidationSummary();
		expect(summary.status).toBe("stale");
		expect(summary.staleCount).toBe(1);
	});

	test("D04 clean result becomes stale on observe, with notification", async () => {
		const { app, svc } = await makeScannedService(1);
		await svc.validateVault();
		expect(svc.getState().noteOutcomes?.["n0.md"]?.kind).toBe("valid");
		expect(svc.getValidationSummary().status).toBe("clean");
		let notifications = 0;
		svc.subscribe(() => notifications++);
		app.setCache("n0.md", { frontmatter: {}, tags: [] });
		svc.noteObserved(app.files.get("n0.md")!.file);
		expect(notifications).toBeGreaterThan(0);
		expect(svc.getState().noteOutcomes?.["n0.md"]?.kind).toBe("stale");
		expect(svc.getValidationSummary().status).toBe("stale");
	});
});

describe("coverage-derived summaries (D05/D06)", () => {
	test("D05 one checked note does not make the vault clean", async () => {
		const app = new ScanApp();
		app.addNote("good.md", { bb: 1 });
		app.addNote("bad.md", {});
		const svc = new ValidationService(app as unknown as never, () => "schema.json");
		await svc.reloadConfig();
		svc.validateFile(app.files.get("good.md")!.file);
		const summary = svc.getValidationSummary();
		expect(summary.status).toBe("partial");
		expect(summary.uncheckedCount).toBe(1);
		expect(summary.checkedCount).toBe(1);
	});

	test("D06 completed pending work reconciles a partial run", async () => {
		const app = new ScanApp();
		app.addNote("a.md", { bb: 1 });
		const svc = new ValidationService(app as unknown as never, () => "schema.json");
		await svc.reloadConfig();
		app.setCache("a.md", null);
		await svc.validateVault();
		expect(svc.getState().lastRunStatus).toBe("partial");
		app.setCache("a.md", { frontmatter: { bb: 1 }, tags: [] });
		svc.retryPendingFile(app.files.get("a.md")!.file);
		expect(svc.getState().noteOutcomes?.["a.md"]?.kind).toBe("valid");
		// Historical run status stays partial; the live summary is clean.
		expect(svc.getState().lastRunStatus).toBe("partial");
		expect(svc.getValidationSummary().status).toBe("clean");
	});
});

describe("completion matrix", () => {
	test("D02 follow-up failure rejects callers queued before and during", async () => {
		const { svc } = await makeScannedService(55);
		// Fail the second scheduler call: the first parks the initial scan,
		// the second breaks its queued follow-up.
		let calls = 0;
		let release!: () => void;
		svc.setYieldScheduler(() =>
			++calls >= 2
				? Promise.reject(new Error("followup boom"))
				: new Promise<void>((r) => {
						release = r;
					}),
		);
		const a = svc.validateVault();
		await new Promise((r) => setTimeout(r, 5));
		const b = svc.validateVault();
		release();
		// Queued synchronously after the release, while the follow-up runs
		// its first batch — owned by the outer catch when it throws.
		const c = svc.validateVault();
		const settled = await Promise.allSettled([a, b, c]);
		expect(settled.map((s) => s.status)).toEqual([
			"rejected",
			"rejected",
			"rejected",
		]);
		for (const s of settled) {
			const reason = (s as { reason?: unknown }).reason;
			expect(reason).toBeInstanceOf(Error);
			expect((reason as Error).message).toBe("followup boom");
		}
		expect(svc.getState().lastRunStatus).toBe("failed");
		expect(svc.getState().isRunning).toBe(false);
	});

	test("superseded follow-up moves queued callers onto the new config", async () => {
		const { app, svc } = await makeScannedService(55);
		const scan = await startPausedScan(svc);
		const b = svc.validateVault();
		app.schemaContents = GOOD_A;
		await svc.reloadConfig();
		scan.release();
		const [aCompletion, bCompletion] = await Promise.all([scan.done, b]);
		// The initial scan was superseded, but both callers were moved onto
		// replacement work instead of receiving a stale success.
		expect(svc.getConfigGeneration()).toBe(2);
		expect(bCompletion).toEqual({ kind: "completed", generation: 2 });
		expect(aCompletion.kind).toBe("completed");
	});
});
