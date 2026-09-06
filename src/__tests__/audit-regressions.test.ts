import { describe, expect, test } from "bun:test";
import { TFile } from "obsidian";
import { ValidationService } from "../validation-service";
import { compileConfigFromText } from "../schema-config";
import {
	decodeJsonPointer,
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
