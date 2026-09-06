import { beforeEach, describe, expect, mock, test } from "bun:test";
import { TFile } from "obsidian";
import { ValidationService } from "../validation-service";
import { EXAMPLE_SCHEMA_FILE_CONTENTS } from "../schema-config";

// Runtime points at our test mock (bunfig preload mocks "obsidian"). The real
// `obsidian.d.ts` declares TFile with no constructor, so cast through a
// permissive type.
type TFileCtor = new (
	path: string,
	basename: string,
	extension: string,
) => TFile & {
	path: string;
	basename: string;
	extension: string;
};
const MockTFile = TFile as unknown as TFileCtor;
type MockTFile = InstanceType<TFileCtor>;

interface FakeFileEntry {
	file: MockTFile;
	frontmatter: Record<string, unknown> | null;
	tagsInBody: string[];
	contents?: string;
}

class FakeApp {
	private files = new Map<string, FakeFileEntry>();

	addFile(
		path: string,
		opts: {
			frontmatter?: Record<string, unknown> | null;
			tagsInBody?: string[];
			contents?: string;
			basename?: string;
			extension?: string;
		} = {},
	) {
		const ext = opts.extension ?? "md";
		const basename =
			opts.basename ?? path.split("/").pop()!.replace(/\.md$/, "");
		const file = new MockTFile(path, basename, ext);
		this.files.set(path, {
			file,
			frontmatter: opts.frontmatter ?? null,
			tagsInBody: opts.tagsInBody ?? [],
			contents: opts.contents,
		});
		return file;
	}

	removeFile(path: string) {
		this.files.delete(path);
	}

	renameFile(oldPath: string, newPath: string): MockTFile {
		const entry = this.files.get(oldPath);
		if (!entry) throw new Error(`No such file: ${oldPath}`);
		this.files.delete(oldPath);
		const renamed = new MockTFile(
			newPath,
			newPath.split("/").pop()!.replace(/\.md$/, ""),
			"md",
		);
		this.files.set(newPath, { ...entry, file: renamed });
		return renamed;
	}

	get vault() {
		return {
			getAbstractFileByPath: (p: string) => this.files.get(p)?.file ?? null,
			getMarkdownFiles: () =>
				Array.from(this.files.values())
					.filter((e) => e.file.extension === "md")
					.map((e) => e.file),
			read: async (file: MockTFile) => {
				const entry = this.files.get(file.path);
				if (!entry) throw new Error(`No such file: ${file.path}`);
				if (entry.contents === undefined) {
					throw new Error(`File "${file.path}" has no contents set`);
				}
				return entry.contents;
			},
			create: async (path: string, contents: string) => {
				const file = this.addFile(path, { contents });
				return file;
			},
		};
	}

	get metadataCache() {
		return {
			getFileCache: (file: MockTFile) => {
				const entry = this.files.get(file.path);
				if (!entry) return null;
				return {
					frontmatter: entry.frontmatter,
					tags: entry.tagsInBody.map((t) => ({ tag: t })),
				};
			},
		};
	}
}

const SCHEMA_PATH = "note-schema.json";

function makeService(app: FakeApp) {
	return new ValidationService(app as unknown as never, () => SCHEMA_PATH);
}

describe("ValidationService — config loading", () => {
	let app: FakeApp;
	let service: ValidationService;

	beforeEach(() => {
		app = new FakeApp();
		service = makeService(app);
	});

	test("initial state has no issues, not loaded", () => {
		const state = service.getState();
		expect(state.configLoaded).toBe(false);
		expect(state.schemaFileExists).toBe(false);
		expect(state.configIssues).toEqual([]);
		expect(state.issuesByFile).toEqual({});
		expect(state.isRunning).toBe(false);
	});

	test("reloadConfig with no schema file marks schemaFileExists=false", async () => {
		await service.reloadConfig();
		const s = service.getState();
		expect(s.schemaFileExists).toBe(false);
		expect(s.configLoaded).toBe(false);
		expect(s.configIssues).toEqual([]);
		expect(service.hasUsableConfig()).toBe(false);
	});

	test("reloadConfig with valid schema sets configLoaded=true", async () => {
		app.addFile(SCHEMA_PATH, { contents: EXAMPLE_SCHEMA_FILE_CONTENTS });
		await service.reloadConfig();
		const s = service.getState();
		expect(s.schemaFileExists).toBe(true);
		expect(s.configLoaded).toBe(true);
		expect(s.configIssues).toEqual([]);
		expect(service.hasUsableConfig()).toBe(true);
		expect(service.hasConfigErrors()).toBe(false);
	});

	test("reloadConfig with invalid JSON surfaces a config issue", async () => {
		app.addFile(SCHEMA_PATH, { contents: "{not json" });
		await service.reloadConfig();
		const s = service.getState();
		expect(s.schemaFileExists).toBe(true);
		expect(s.configIssues).toHaveLength(1);
		expect(service.hasConfigErrors()).toBe(true);
		expect(service.hasUsableConfig()).toBe(false);
	});

	test("reloadConfig from existing → missing clears state correctly", async () => {
		app.addFile(SCHEMA_PATH, { contents: EXAMPLE_SCHEMA_FILE_CONTENTS });
		await service.reloadConfig();
		expect(service.hasUsableConfig()).toBe(true);

		app.removeFile(SCHEMA_PATH);
		await service.reloadConfig();
		const s = service.getState();
		expect(s.schemaFileExists).toBe(false);
		expect(s.configLoaded).toBe(false);
		expect(service.hasUsableConfig()).toBe(false);
	});
});

describe("ValidationService — single file validation", () => {
	let app: FakeApp;
	let service: ValidationService;

	beforeEach(async () => {
		app = new FakeApp();
		service = makeService(app);
		app.addFile(SCHEMA_PATH, { contents: EXAMPLE_SCHEMA_FILE_CONTENTS });
		await service.reloadConfig();
	});

	test("validateFile reports issues for non-conforming notes", () => {
		const file = app.addFile("notes/proj.md", {
			frontmatter: { tags: ["project"] },
		});
		service.validateFile(file);
		const issues = service.getState().issuesByFile["notes/proj.md"];
		expect(issues).toBeDefined();
		expect(issues!.length).toBeGreaterThan(0);
		expect(issues!.every((i) => i.ruleId === "project-notes")).toBe(true);
	});

	test("validateFile yields no issues for conforming notes", () => {
		const file = app.addFile("notes/ok.md", {
			frontmatter: { tags: ["project"], status: "active", owner: "me" },
		});
		service.validateFile(file);
		expect(service.getState().issuesByFile["notes/ok.md"]).toBeUndefined();
	});

	test("validateFile clears prior issues when the file becomes valid", () => {
		const file = app.addFile("notes/proj.md", {
			frontmatter: { tags: ["project"] },
		});
		service.validateFile(file);
		expect(service.getState().issuesByFile["notes/proj.md"]).toBeDefined();

		(app as unknown as { files: Map<string, FakeFileEntry> }).files.set(
			"notes/proj.md",
			{
				file,
				frontmatter: { tags: ["project"], status: "active", owner: "me" },
				tagsInBody: [],
			},
		);
		service.validateFile(file);
		expect(service.getState().issuesByFile["notes/proj.md"]).toBeUndefined();
	});

	test("validateFile is a no-op for non-md files", () => {
		const file = app.addFile("notes/img.png", { extension: "png" });
		service.validateFile(file);
		expect(service.getState().issuesByFile).toEqual({});
	});

	test("validateFile is a no-op when no usable config", async () => {
		const fresh = new FakeApp();
		const freshService = makeService(fresh);
		const file = fresh.addFile("notes/x.md", {
			frontmatter: { tags: ["project"] },
		});
		freshService.validateFile(file);
		expect(freshService.getState().issuesByFile).toEqual({});
	});

	test("inline tags from metadata cache feed selector matching", () => {
		const file = app.addFile("notes/proj.md", {
			frontmatter: null,
			tagsInBody: ["#project"],
		});
		service.validateFile(file);
		const issues = service.getState().issuesByFile["notes/proj.md"];
		expect(issues).toBeDefined();
		expect(issues![0]?.ruleId).toBe("project-notes");
	});
});

describe("ValidationService — full vault scan", () => {
	let app: FakeApp;
	let service: ValidationService;

	beforeEach(async () => {
		app = new FakeApp();
		service = makeService(app);
		app.addFile(SCHEMA_PATH, { contents: EXAMPLE_SCHEMA_FILE_CONTENTS });
		await service.reloadConfig();
	});

	test("validateVault inspects every md file and aggregates issues", async () => {
		app.addFile("a.md", { frontmatter: { tags: ["project"] } }); // bad — missing status, owner
		app.addFile("b.md", {
			frontmatter: { tags: ["project"], status: "active", owner: "me" },
		}); // ok
		app.addFile("c.md", { frontmatter: { type: "meeting" } }); // bad — missing date, attendees
		app.addFile("d.md", { frontmatter: {} }); // matches no rule
		app.addFile("e.md", { extension: "png" }); // not markdown — ignored

		await service.validateVault();
		const state = service.getState();
		expect(Object.keys(state.issuesByFile).sort()).toEqual(["a.md", "c.md"]);
		expect(state.lastRunAt).toBeDefined();
		expect(state.isRunning).toBe(false);
		expect(service.totalIssueCount()).toBe(
			state.issuesByFile["a.md"]!.length + state.issuesByFile["c.md"]!.length,
		);
	});

	test("validateVault with no usable config clears any prior issues", async () => {
		app.addFile("a.md", { frontmatter: { tags: ["project"] } });
		await service.validateVault();
		expect(service.totalIssueCount()).toBeGreaterThan(0);

		app.removeFile(SCHEMA_PATH);
		await service.reloadConfig();
		await service.validateVault();
		expect(service.totalIssueCount()).toBe(0);
	});

	test("isRunning toggles around validateVault", async () => {
		app.addFile("a.md", { frontmatter: { tags: ["project"] } });
		const states: boolean[] = [];
		const unsub = service.subscribe(() =>
			states.push(service.getState().isRunning),
		);
		await service.validateVault();
		unsub();
		expect(states).toContain(true);
		expect(states[states.length - 1]).toBe(false);
	});

	test("concurrent validateVault calls coalesce (second run is chained, not overlapped)", async () => {
		app.addFile("a.md", { frontmatter: { tags: ["project"] } });
		// Count full scans by observing isRunning false->true transitions.
		let scanStarts = 0;
		let wasRunning = false;
		const unsub = service.subscribe(() => {
			const running = service.getState().isRunning;
			if (running && !wasRunning) scanStarts++;
			wasRunning = running;
		});
		const a = service.validateVault();
		const b = service.validateVault();
		await Promise.all([a, b]);
		// Chained follow-up run resolves on a later microtask/timer; flush it.
		await new Promise((r) => setTimeout(r, 10));
		unsub();
		expect(service.getState().isRunning).toBe(false);
		expect(service.totalIssueCount()).toBeGreaterThan(0);
		// Exactly 2 scans: the initial run plus one chained follow-up — never
		// more, proving overlap coalesces instead of spawning parallel scans.
		expect(scanStarts).toBe(2);
	});
});

describe("ValidationService — file lifecycle", () => {
	let app: FakeApp;
	let service: ValidationService;

	beforeEach(async () => {
		app = new FakeApp();
		service = makeService(app);
		app.addFile(SCHEMA_PATH, { contents: EXAMPLE_SCHEMA_FILE_CONTENTS });
		await service.reloadConfig();
	});

	test("removeFile drops issues for that path", () => {
		const file = app.addFile("notes/proj.md", {
			frontmatter: { tags: ["project"] },
		});
		service.validateFile(file);
		expect(service.getState().issuesByFile["notes/proj.md"]).toBeDefined();
		service.removeFile("notes/proj.md");
		expect(service.getState().issuesByFile["notes/proj.md"]).toBeUndefined();
	});

	test("removeFile is a no-op for paths with no recorded issues", () => {
		const stateBefore = service.getState();
		service.removeFile("nothing-here.md");
		expect(service.getState()).toBe(stateBefore);
	});

	test("renameFile moves issues from old path to new path", () => {
		const file = app.addFile("old.md", { frontmatter: { tags: ["project"] } });
		service.validateFile(file);
		expect(service.getState().issuesByFile["old.md"]).toBeDefined();

		const renamed = app.renameFile("old.md", "new.md");
		service.renameFile("old.md", renamed);

		const state = service.getState();
		expect(state.issuesByFile["old.md"]).toBeUndefined();
		expect(state.issuesByFile["new.md"]).toBeDefined();
		expect(state.issuesByFile["new.md"]![0]?.filePath).toBe("new.md");
	});

	test("renameFile to a now-valid file just clears the old path", () => {
		const file = app.addFile("old.md", { frontmatter: { tags: ["project"] } });
		service.validateFile(file);
		const renamed = app.renameFile("old.md", "new.md");
		(app as unknown as { files: Map<string, FakeFileEntry> }).files.set(
			"new.md",
			{
				file: renamed,
				frontmatter: { tags: ["project"], status: "active", owner: "me" },
				tagsInBody: [],
			},
		);

		service.renameFile("old.md", renamed);
		const state = service.getState();
		expect(state.issuesByFile["old.md"]).toBeUndefined();
		expect(state.issuesByFile["new.md"]).toBeUndefined();
	});
});

describe("ValidationService — subscriptions", () => {
	let app: FakeApp;
	let service: ValidationService;

	beforeEach(async () => {
		app = new FakeApp();
		service = makeService(app);
		app.addFile(SCHEMA_PATH, { contents: EXAMPLE_SCHEMA_FILE_CONTENTS });
		await service.reloadConfig();
	});

	test("subscribe is invoked on state change", () => {
		const listener = mock(() => {});
		service.subscribe(listener);
		const file = app.addFile("a.md", { frontmatter: { tags: ["project"] } });
		service.validateFile(file);
		expect(listener).toHaveBeenCalled();
	});

	test("unsubscribe stops further notifications", () => {
		const listener = mock(() => {});
		const unsub = service.subscribe(listener);
		unsub();
		const file = app.addFile("a.md", { frontmatter: { tags: ["project"] } });
		service.validateFile(file);
		expect(listener).not.toHaveBeenCalled();
	});

	test("multiple subscribers all fire", () => {
		const a = mock(() => {});
		const b = mock(() => {});
		service.subscribe(a);
		service.subscribe(b);
		const file = app.addFile("a.md", { frontmatter: { tags: ["project"] } });
		service.validateFile(file);
		expect(a).toHaveBeenCalled();
		expect(b).toHaveBeenCalled();
	});
});

describe("ValidationService — totals + flags", () => {
	let app: FakeApp;
	let service: ValidationService;

	beforeEach(async () => {
		app = new FakeApp();
		service = makeService(app);
		app.addFile(SCHEMA_PATH, { contents: EXAMPLE_SCHEMA_FILE_CONTENTS });
		await service.reloadConfig();
	});

	test("totalIssueCount sums across all files", async () => {
		app.addFile("a.md", { frontmatter: { tags: ["project"] } });
		app.addFile("b.md", { frontmatter: { type: "meeting" } });
		await service.validateVault();
		expect(service.totalIssueCount()).toBeGreaterThanOrEqual(2);
		expect(service.totalIssueCount()).toBe(
			Object.values(service.getState().issuesByFile).reduce(
				(acc, list) => acc + list.length,
				0,
			),
		);
	});

	test("hasConfigErrors true after a config issue", async () => {
		app.removeFile(SCHEMA_PATH);
		app.addFile(SCHEMA_PATH, { contents: "{not json" });
		await service.reloadConfig();
		expect(service.hasConfigErrors()).toBe(true);
	});
});

describe("ValidationService — refresh()", () => {
	let app: FakeApp;
	let service: ValidationService;

	beforeEach(() => {
		app = new FakeApp();
		service = makeService(app);
	});

	test("refresh reloads config and validates the vault in one call", async () => {
		app.addFile(SCHEMA_PATH, { contents: EXAMPLE_SCHEMA_FILE_CONTENTS });
		app.addFile("a.md", { frontmatter: { tags: ["project"] } }); // non-conforming
		await service.refresh();
		const state = service.getState();
		expect(state.configLoaded).toBe(true);
		expect(service.hasUsableConfig()).toBe(true);
		expect(state.issuesByFile["a.md"]).toBeDefined();
		expect(state.isRunning).toBe(false);
	});

	test("refresh with no schema clears issues and leaves config unloaded", async () => {
		app.addFile("a.md", { frontmatter: { tags: ["project"] } });
		await service.refresh();
		const state = service.getState();
		expect(state.schemaFileExists).toBe(false);
		expect(state.configLoaded).toBe(false);
		expect(state.issuesByFile).toEqual({});
	});
});
