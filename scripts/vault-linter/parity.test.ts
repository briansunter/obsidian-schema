import { describe, expect, test } from "bun:test";
import { TFile } from "obsidian";
import { ValidationService } from "../../src/validation-service";
import { buildNoteValidationData } from "../../src/note-data";
import { evaluateNote } from "../../src/validator";
import { compileConfigFromText } from "../../src/schema-config";
import { FRONTMATTER_ERROR } from "../../src/frontmatter";
import { extractInlineTags, obsidianFrontmatterTags, parseNote } from "./cli-lib";

const CONFIG = JSON.stringify({
	version: 1,
	rules: [{
		id: "closed",
		name: "Closed shape",
		schema: { type: "object", properties: { title: { type: "string" }, count: { type: "integer" } }, additionalProperties: false },
	}],
});

/** One-note fake vault whose metadata cache holds what Obsidian would cache. */
function plugin(text: string, cacheOverride?: Record<string, unknown>) {
	const note = parseNote(text);
	const file = Object.assign(new (TFile as unknown as new (p: string, b: string, e: string) => TFile)("a.md", "a", "md"), { stat: { mtime: 1, size: text.length } });
	const schema = new (TFile as unknown as new (p: string, b: string, e: string) => TFile)("note-schema.json", "note-schema", "json");
	const inline = extractInlineTags(note.body).map((tag) => ({ tag: `#${tag}` }));
	const cache = cacheOverride ?? (note.error ? { tags: inline } : { frontmatter: note.frontmatter, tags: inline });
	const app = {
		vault: {
			getAbstractFileByPath: (p: string) => (p === "a.md" ? file : p === "note-schema.json" ? schema : null),
			getMarkdownFiles: () => [file],
			read: async () => CONFIG,
			cachedRead: async () => text,
		},
		metadataCache: { getFileCache: () => cache },
	};
	const service = new ValidationService(app as never, () => "note-schema.json");
	return { service, file };
}

async function pluginResult(text: string, cache?: Record<string, unknown>) {
	const { service, file } = plugin(text, cache);
	await service.reloadConfig();
	service.validateFile(file);
	const state = service.getState();
	return { issues: (state.issuesByFile["a.md"] ?? []).map((i) => i.message), error: state.fileErrors?.["a.md"], kind: state.noteOutcomes?.["a.md"]?.kind, service, file };
}

function cliResult(text: string) {
	const note = parseNote(text);
	if (note.error) return { issues: [], error: note.error };
	const allTags = [...obsidianFrontmatterTags(note.frontmatter), ...extractInlineTags(note.body)];
	const data = buildNoteValidationData({ frontmatter: note.frontmatter, allTags, fileMeta: { path: "a.md", basename: "a", extension: "md" } });
	const rules = compileConfigFromText(CONFIG).compiledRules;
	return { issues: evaluateNote({ data, rules, filePath: "a.md" }).issues.map((i) => i.message), error: undefined };
}

describe("plugin and CLI agree", () => {
	const notes: [string, string, string[]][] = [
		["injected tags and $file are not additional", "---\ntitle: t\n---\nbody #inline\n", []],
		["tags written in frontmatter still count", "---\ntitle: t\ntags: [a]\n---\n", ['must not have additional property "tags"']],
		["other extra keys still count", "---\ntitle: t\nextra: 1\n---\n", ['must not have additional property "extra"']],
		["YAML .inf is not an integer", "---\ncount: .inf\n---\n", ["must be integer"]],
	];
	for (const [name, text, expected] of notes) {
		test(name, async () => {
			const fromPlugin = await pluginResult(text);
			const fromCli = cliResult(text);
			expect(fromPlugin.issues).toEqual(expected);
			expect(fromCli.issues).toEqual(expected);
		});
	}
});

describe("additionalProperties exemption scope", () => {
	function check(schema: Record<string, unknown>, frontmatter: Record<string, unknown>) {
		const config = JSON.stringify({ version: 1, rules: [{ id: "r", name: "R", schema }] });
		const data = buildNoteValidationData({ frontmatter, allTags: [], fileMeta: { path: "a.md", basename: "a", extension: "md" } });
		return evaluateNote({ data, rules: compileConfigFromText(config).compiledRules, filePath: "a.md" }).issues.map((i) => i.message);
	}
	const closed = { properties: { title: {} }, additionalProperties: false };

	test("applies at the root, through allOf and through $ref", () => {
		expect(check(closed, { title: "t" })).toEqual([]);
		expect(check({ allOf: [closed] }, { title: "t" })).toEqual([]);
		expect(check({ definitions: { c: closed }, $ref: "#/definitions/c" }, { title: "t" })).toEqual([]);
	});

	test("does not apply inside if/then or anyOf, and never yields an empty failure", () => {
		const viaThen = check({ if: { required: ["title"] }, then: closed }, { title: "t" });
		expect(viaThen).toContain('must not have additional property "$file"');
		const viaAnyOf = check({ anyOf: [{ ...closed, required: ["x"] }, { ...closed, required: ["y"] }] }, { title: "t" });
		expect(viaAnyOf).toEqual(["must match a schema in anyOf"]);
	});

	test("does not swallow an unrelated false subschema on an injected key", () => {
		const schema = { allOf: [{ properties: { tags: { type: "array", items: false } } }, closed] };
		const config = JSON.stringify({ version: 1, rules: [{ id: "r", name: "R", schema }] });
		const data = buildNoteValidationData({ frontmatter: { title: "t" }, allTags: ["#x"], fileMeta: { path: "a.md", basename: "a", extension: "md" } });
		const result = evaluateNote({ data, rules: compileConfigFromText(config).compiledRules, filePath: "a.md" });
		expect(result.issues.map((i) => [i.instancePath, i.message])).toEqual([["tags[0]", "is not allowed"]]);
	});

	test(".inf is rejected under $defs too", () => {
		expect(check({ $defs: { n: { type: "integer" } }, properties: { count: { $ref: "#/$defs/n" } } }, { count: Infinity })).toEqual(["must be integer"]);
	});
});

describe("frontmatter that does not parse", () => {
	const yamlSection = (lines: number) => ({ sections: [{ type: "yaml", position: { start: { line: 0, col: 0, offset: 0 }, end: { line: lines, col: 3, offset: 0 } } }] });

	test("is its own error result in the plugin and the CLI, not an empty-object check", async () => {
		const text = "---\ntitle: a\ntitle: b\n---\n";
		const fromPlugin = await pluginResult(text, yamlSection(3));
		expect(fromPlugin.kind).toBe("error");
		expect(fromPlugin.error).toBe(FRONTMATTER_ERROR);
		expect(fromPlugin.issues).toEqual([]);
		const fromCli = cliResult(text);
		expect(fromCli.error?.startsWith(FRONTMATTER_ERROR)).toBe(true);
		expect(fromCli.issues).toEqual([]);
	});

	test("comment-only frontmatter is confirmed empty and then validated", async () => {
		const text = "---\n# only a comment\n---\n";
		const { service, file, kind } = await pluginResult(text, yamlSection(2));
		expect(kind).toBe("error");
		// The confirming read is asynchronous; let it finish.
		for (let i = 0; i < 5; i++) await Promise.resolve();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(service.getState().noteOutcomes?.[file.path]?.kind).toBe("valid");
		expect(service.getState().fileErrors?.[file.path]).toBeUndefined();
		expect(cliResult(text)).toEqual({ issues: [], error: undefined });
	});

	test("a scan that only saw comment-only frontmatter does not stay failed", async () => {
		const text = "---\n# only a comment\n---\n";
		const { service } = plugin(text, yamlSection(2));
		await service.reloadConfig();
		await service.validateVault();
		for (let i = 0; i < 5; i++) await Promise.resolve();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(service.getState().lastRunStatus).toBe("ok");
		expect(service.getValidationSummary().status).toBe("clean");
	});

	test("an empty fence pair is not flagged", async () => {
		expect((await pluginResult("---\n---\n", yamlSection(1))).kind).toBe("valid");
	});
});
