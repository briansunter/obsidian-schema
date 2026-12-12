import { prepareSchema } from "../draft7";
import {describe, expect, test} from "bun:test";
import {
	compileConfigFromText,
	EXAMPLE_SCHEMA_FILE_CONTENTS,
} from "../schema-config";
import type {SchemaConfig} from "../types";

describe("prepareSchema", () => {
	test("names the location of an invalid schema keyword", () => {
		type Schema = Parameters<typeof prepareSchema>[0];
		expect(() => prepareSchema({ properties: { rating: { minimum: "0" } } } as unknown as Schema)).toThrow(
			'at "/properties/rating/minimum": Value type "string" is invalid. Expected "number".',
		);
		expect(() => prepareSchema({ type: "str" } as unknown as Schema)).toThrow('at "/type": Value does not match any of');
	});

	test("interprets Draft 7 string formats", () => {

		const validate = prepareSchema({type: "string", format: "date"});
		expect(validate("2024-05-01")).toBe(true);
		expect(validate("not-a-date")).toBe(false);
	});

	test("uses allErrors: true (collects multiple errors)", () => {

		const validate = prepareSchema({
			type: "object",
			required: ["a", "b", "c"],
		});
		validate({});
		expect(validate.errors).toHaveLength(3);
	});

	test("does not coerce types", () => {

		const validate = prepareSchema({type: "integer"});
		expect(validate("1")).toBe(false);
	});

	test("strict: false allows unknown keywords without throwing", () => {

		expect(() => prepareSchema({type: "object", unknownKeyword: true})).not.toThrow();
	});
});

describe("EXAMPLE_SCHEMA_FILE_CONTENTS", () => {
	test("ends with a trailing newline", () => {
		expect(EXAMPLE_SCHEMA_FILE_CONTENTS.endsWith("\n")).toBe(true);
	});

	test("parses as valid JSON", () => {
		expect(() => { JSON.parse(EXAMPLE_SCHEMA_FILE_CONTENTS); }).not.toThrow();
	});

	test("has version 1 and 2 example rules", () => {
		const parsed = JSON.parse(EXAMPLE_SCHEMA_FILE_CONTENTS) as SchemaConfig;
		expect(parsed.version).toBe(1);
		expect(parsed.rules).toHaveLength(2);
	});
});

describe("compileConfigFromText — happy paths", () => {
	test("compiles the example file with no issues and 2 rules", () => {
		const result = compileConfigFromText(EXAMPLE_SCHEMA_FILE_CONTENTS);
		expect(result.configIssues).toEqual([]);
		expect(result.compiledRules).toHaveLength(2);
		expect(result.configLoaded).toBe(true);
		expect(result.compiledRules.map((r) => r.rule.id).sort()).toEqual([
			"meeting-notes",
			"project-notes",
		]);
	});

	test("rule with no selector compiles", () => {
		const result = compileConfigFromText(
			JSON.stringify({
				version: 1,
				rules: [
					{
						id: "all",
						name: "all notes",
						schema: {type: "object", required: ["title"]},
					},
				],
			}),
		);
		expect(result.configIssues).toEqual([]);
		expect(result.compiledRules).toHaveLength(1);
		expect(result.compiledRules[0]?.selector).toBeUndefined();
	});

	test("rule's enabled flag is preserved", () => {
		const result = compileConfigFromText(
			JSON.stringify({
				version: 1,
				rules: [
					{
						id: "off",
						name: "off",
						enabled: false,
						schema: {type: "object"},
					},
					{
						id: "on",
						name: "on",
						enabled: true,
						schema: {type: "object"},
					},
				],
			}),
		);
		expect(result.compiledRules.find((r) => r.rule.id === "off")?.rule.enabled).toBe(false);
		expect(result.compiledRules.find((r) => r.rule.id === "on")?.rule.enabled).toBe(true);
	});

	test("compiles a rule whose selector uses ajv-formats (date)", () => {
		const result = compileConfigFromText(
			JSON.stringify({
				version: 1,
				rules: [
					{
						id: "dated",
						name: "dated",
						selector: {
							type: "object",
							properties: {due: {type: "string", format: "date"}},
							required: ["due"],
						},
						schema: {type: "object"},
					},
				],
			}),
		);
		expect(result.configIssues).toEqual([]);
		expect(result.compiledRules).toHaveLength(1);
	});

	test("empty rules array yields no rules and no issues", () => {
		const result = compileConfigFromText(JSON.stringify({version: 1, rules: []}));
		expect(result.compiledRules).toEqual([]);
		expect(result.configIssues).toEqual([]);
	});

	test("partial success — bad rules do not block good rules", () => {
		const result = compileConfigFromText(
			JSON.stringify({
				version: 1,
				rules: [
					{id: "good", name: "good", schema: {type: "object"}},
					{id: "bad", name: "bad", schema: {type: "not-a-real-type"}},
					{id: "alsoGood", name: "also good", schema: {type: "object"}},
				],
			}),
		);
		expect(result.compiledRules.map((r) => r.rule.id).sort()).toEqual(["alsoGood", "good"]);
		expect(result.configIssues).toHaveLength(1);
		expect(result.configIssues[0]?.path).toBe("rules.bad.schema");
	});
});

describe("compileConfigFromText — JSON parse failures", () => {
	test("invalid JSON yields a single config issue", () => {
		const result = compileConfigFromText("{not json");
		expect(result.compiledRules).toEqual([]);
		expect(result.configIssues).toHaveLength(1);
		expect(result.configIssues[0]?.message).toContain("not valid JSON");
		expect(result.configLoaded).toBe(true);
	});

	test("empty string yields a config issue", () => {
		const result = compileConfigFromText("");
		expect(result.compiledRules).toEqual([]);
		expect(result.configIssues).toHaveLength(1);
	});

	test("trailing comma yields a config issue", () => {
		const result = compileConfigFromText('{"version": 1, "rules": [],}');
		expect(result.configIssues[0]?.message).toContain("not valid JSON");
	});
});

describe("compileConfigFromText — top-level shape errors", () => {
	test("top-level array yields 'must be a JSON object' issue", () => {
		const result = compileConfigFromText("[]");
		expect(result.compiledRules).toEqual([]);
		expect(result.configIssues).toHaveLength(1);
		expect(result.configIssues[0]?.message).toContain("JSON object");
	});

	test("top-level string yields 'must be a JSON object' issue", () => {
		const result = compileConfigFromText('"hello"');
		expect(result.configIssues[0]?.message).toContain("JSON object");
	});

	test("top-level null yields 'must be a JSON object' issue", () => {
		const result = compileConfigFromText("null");
		expect(result.configIssues[0]?.message).toContain("JSON object");
	});

	test("missing version reports a version issue and refuses to run (fail-closed)", () => {
		const result = compileConfigFromText(
			JSON.stringify({rules: [{id: "x", name: "x", schema: {type: "object"}}]}),
		);
		expect(result.configIssues.some((i) => i.path === "version")).toBe(true);
		expect(result.compiledRules).toHaveLength(0);
	});

	test("wrong version (2) reports issue and compiles nothing (fail-closed)", () => {
		const result = compileConfigFromText(
			JSON.stringify({
				version: 2,
				rules: [{id: "x", name: "x", schema: {type: "object"}}],
			}),
		);
		const versionIssue = result.configIssues.find((i) => i.path === "version");
		expect(versionIssue?.message).toContain("version");
		expect(result.compiledRules).toHaveLength(0);
	});

	test("missing rules array yields a config issue and no rules", () => {
		const result = compileConfigFromText(JSON.stringify({version: 1}));
		expect(result.compiledRules).toEqual([]);
		expect(result.configIssues.some((i) => i.path === "rules")).toBe(true);
	});

	test("rules as an object (not array) yields a config issue", () => {
		const result = compileConfigFromText(JSON.stringify({version: 1, rules: {}}));
		expect(result.configIssues.some((i) => i.path === "rules")).toBe(true);
	});
});

describe("compileConfigFromText — per-rule shape errors", () => {
	test("non-object rule yields a scoped config issue", () => {
		const result = compileConfigFromText(
			JSON.stringify({version: 1, rules: ["not-an-object"]}),
		);
		expect(result.compiledRules).toHaveLength(0);
		expect(result.configIssues[0]?.path).toBe("rules.[0]");
		expect(result.configIssues[0]?.message).toContain("must be an object");
	});

	test("missing id yields an issue with positional path", () => {
		const result = compileConfigFromText(
			JSON.stringify({
				version: 1,
				rules: [{name: "no-id", schema: {type: "object"}}],
			}),
		);
		expect(result.compiledRules).toHaveLength(0);
		expect(result.configIssues[0]?.path).toBe("rules.[0]");
		expect(result.configIssues[0]?.message).toContain("id");
	});

	test("empty-string id is rejected", () => {
		const result = compileConfigFromText(
			JSON.stringify({
				version: 1,
				rules: [{id: "", name: "blank", schema: {type: "object"}}],
			}),
		);
		expect(result.compiledRules).toHaveLength(0);
		expect(result.configIssues[0]?.message).toContain("id");
	});

	test("missing name yields a scoped config issue with rule id in path", () => {
		const result = compileConfigFromText(
			JSON.stringify({
				version: 1,
				rules: [{id: "noname", schema: {type: "object"}}],
			}),
		);
		expect(result.compiledRules).toHaveLength(0);
		expect(result.configIssues[0]?.message).toContain("name");
		expect(result.configIssues[0]?.path).toBe("rules.noname.name");
	});

	test("empty-string name is rejected", () => {
		const result = compileConfigFromText(
			JSON.stringify({
				version: 1,
				rules: [{id: "x", name: "", schema: {type: "object"}}],
			}),
		);
		expect(result.compiledRules).toHaveLength(0);
		expect(result.configIssues[0]?.path).toBe("rules.x.name");
	});

	test("missing schema yields a scoped config issue", () => {
		const result = compileConfigFromText(
			JSON.stringify({
				version: 1,
				rules: [{id: "x", name: "x"}],
			}),
		);
		expect(result.compiledRules).toHaveLength(0);
		expect(result.configIssues[0]?.path).toBe("rules.x.schema");
	});

	test("non-object schema (string) yields a scoped config issue", () => {
		const result = compileConfigFromText(
			JSON.stringify({
				version: 1,
				rules: [{id: "x", name: "x", schema: "not an object"}],
			}),
		);
		expect(result.compiledRules).toHaveLength(0);
		expect(result.configIssues[0]?.path).toBe("rules.x.schema");
	});

	test("non-object selector (string) yields a scoped config issue", () => {
		const result = compileConfigFromText(
			JSON.stringify({
				version: 1,
				rules: [{id: "x", name: "x", selector: "tags", schema: {type: "object"}}],
			}),
		);
		expect(result.compiledRules).toHaveLength(0);
		expect(result.configIssues[0]?.path).toBe("rules.x.selector");
		expect(result.configIssues[0]?.message).toContain("selector");
	});

	test("array selector yields a scoped config issue", () => {
		const result = compileConfigFromText(
			JSON.stringify({
				version: 1,
				rules: [{id: "x", name: "x", selector: [], schema: {type: "object"}}],
			}),
		);
		expect(result.configIssues[0]?.path).toBe("rules.x.selector");
	});

	test("invalid selector schema (bad type) yields a scoped issue", () => {
		const result = compileConfigFromText(
			JSON.stringify({
				version: 1,
				rules: [
					{
						id: "r1",
						name: "bad selector",
						selector: {type: "not-a-real-type"},
						schema: {type: "object"},
					},
				],
			}),
		);
		expect(result.compiledRules).toHaveLength(0);
		expect(result.configIssues[0]?.path).toBe("rules.r1.selector");
	});

	test("invalid validation schema (bad type) yields a scoped issue", () => {
		const result = compileConfigFromText(
			JSON.stringify({
				version: 1,
				rules: [
					{
						id: "r2",
						name: "bad schema",
						schema: {type: "not-a-real-type"},
					},
				],
			}),
		);
		expect(result.compiledRules).toHaveLength(0);
		expect(result.configIssues[0]?.path).toBe("rules.r2.schema");
	});

	test("multiple per-rule errors are reported independently", () => {
		const result = compileConfigFromText(
			JSON.stringify({
				version: 1,
				rules: [
					{id: "a", name: "a", selector: {type: "nope"}, schema: {type: "object"}},
					{id: "b", name: "b", schema: {type: "alsoNope"}},
				],
			}),
		);
		expect(result.compiledRules).toHaveLength(0);
		expect(result.configIssues).toHaveLength(2);
		const paths = result.configIssues.map((i) => i.path).sort();
		expect(paths).toEqual(["rules.a.selector", "rules.b.schema"]);
	});

	test("rule path falls back to [index] when id is missing or invalid", () => {
		const result = compileConfigFromText(
			JSON.stringify({
				version: 1,
				rules: [
					{name: "no-id-here", schema: {type: "object"}},
					{id: 42, name: "numeric-id", schema: {type: "object"}},
				],
			}),
		);
		expect(result.configIssues[0]?.path).toBe("rules.[0]");
		expect(result.configIssues[1]?.path).toBe("rules.[1]");
	});
});

describe("compileConfigFromText — duplicate ids and $id collisions", () => {
	test("duplicate rule id yields a config issue and only the first is compiled", () => {
		const result = compileConfigFromText(
			JSON.stringify({
				version: 1,
				rules: [
					{id: "dupe", name: "first", schema: {type: "object"}},
					{id: "dupe", name: "second", schema: {type: "object"}},
				],
			}),
		);
		expect(result.compiledRules).toHaveLength(1);
		expect(result.compiledRules[0]?.rule.name).toBe("first");
		expect(result.configIssues).toHaveLength(1);
		expect(result.configIssues[0]?.message).toContain('"dupe" is defined more than once');
		expect(result.configIssues[0]?.path).toBe("rules.dupe");
	});

	test("duplicate rule id among multiple rules skips all subsequent duplicates", () => {
		const result = compileConfigFromText(
			JSON.stringify({
				version: 1,
				rules: [
					{id: "a", name: "a1", schema: {type: "object"}},
					{id: "a", name: "a2", schema: {type: "object"}},
					{id: "b", name: "b1", schema: {type: "object"}},
					{id: "a", name: "a3", schema: {type: "object"}},
				],
			}),
		);
		expect(result.compiledRules.map((r) => r.rule.name)).toEqual(["a1", "b1"]);
		expect(result.configIssues).toHaveLength(2);
	});

	test("two rules with schemas sharing the same $id both compile successfully", () => {
		const result = compileConfigFromText(
			JSON.stringify({
				version: 1,
				rules: [
					{
						id: "rule-one",
						name: "Rule One",
						schema: {$id: "http://example.com/shared-id", type: "object", required: ["foo"]},
					},
					{
						id: "rule-two",
						name: "Rule Two",
						schema: {$id: "http://example.com/shared-id", type: "object", required: ["bar"]},
					},
				],
			}),
		);
		expect(result.configIssues).toEqual([]);
		expect(result.compiledRules).toHaveLength(2);
		expect(result.compiledRules.map((r) => r.rule.id).sort()).toEqual(["rule-one", "rule-two"]);
	});

	test("two rules with selectors sharing the same $id both compile successfully", () => {
		const result = compileConfigFromText(
			JSON.stringify({
				version: 1,
				rules: [
					{
						id: "s-one",
						name: "Selector One",
						selector: {$id: "http://example.com/sel-id", type: "object"},
						schema: {type: "object"},
					},
					{
						id: "s-two",
						name: "Selector Two",
						selector: {$id: "http://example.com/sel-id", type: "object"},
						schema: {type: "object"},
					},
				],
			}),
		);
		expect(result.configIssues).toEqual([]);
		expect(result.compiledRules).toHaveLength(2);
	});
});
