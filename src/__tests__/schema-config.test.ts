import {describe, expect, test} from "vitest";
import {compileConfigFromText, EXAMPLE_SCHEMA_FILE_CONTENTS} from "../schema-config";

describe("compileConfigFromText", () => {
	test("compiles a valid config with no issues", () => {
		const result = compileConfigFromText(EXAMPLE_SCHEMA_FILE_CONTENTS);
		expect(result.configIssues).toEqual([]);
		expect(result.compiledRules).toHaveLength(2);
		expect(result.compiledRules.map((r) => r.rule.id).sort()).toEqual([
			"meeting-notes",
			"project-notes",
		]);
	});

	test("invalid JSON yields a config issue", () => {
		const result = compileConfigFromText("{not json");
		expect(result.compiledRules).toEqual([]);
		expect(result.configIssues).toHaveLength(1);
		expect(result.configIssues[0]?.message).toContain("not valid JSON");
	});

	test("missing rules array yields a config issue", () => {
		const result = compileConfigFromText(JSON.stringify({version: 1}));
		expect(result.compiledRules).toEqual([]);
		expect(result.configIssues.some((i) => i.path === "rules")).toBe(true);
	});

	test("invalid selector schema yields a scoped config issue", () => {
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
		expect(result.configIssues).toHaveLength(1);
		expect(result.configIssues[0]?.path).toBe("rules.r1.selector");
	});

	test("invalid validation schema yields a scoped config issue", () => {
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
		expect(result.configIssues).toHaveLength(1);
		expect(result.configIssues[0]?.path).toBe("rules.r2.schema");
	});

	test("missing required rule fields yields config issues", () => {
		const result = compileConfigFromText(
			JSON.stringify({
				version: 1,
				rules: [{id: "noname", schema: {type: "object"}}],
			}),
		);
		expect(result.compiledRules).toHaveLength(0);
		expect(result.configIssues[0]?.message).toContain("name");
	});
});
