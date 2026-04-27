import {describe, expect, test} from "vitest";
import {createAjv} from "../schema-config";
import {validateNote, type CompiledRule} from "../validator";
import type {NoteValidationData, SchemaRule} from "../types";

const fileMeta = {path: "Note.md", basename: "Note", extension: "md" as const};

function compile(rule: SchemaRule): CompiledRule {
	const ajv = createAjv();
	return {
		rule,
		selector: rule.selector ? ajv.compile(rule.selector) : undefined,
		schema: ajv.compile(rule.schema),
	};
}

function makeData(overrides: Partial<NoteValidationData> & {tags?: string[]}): NoteValidationData {
	return {
		tags: [],
		$file: fileMeta,
		...overrides,
	};
}

describe("validateNote", () => {
	test("tag selector applies to matching notes", () => {
		const rule = compile({
			id: "r1",
			name: "Project rule",
			selector: {
				type: "object",
				properties: {tags: {type: "array", contains: {const: "project"}}},
				required: ["tags"],
			},
			schema: {type: "object", required: ["status"]},
		});
		const matching = validateNote({
			data: makeData({tags: ["project"]}),
			rules: [rule],
			filePath: "a.md",
		});
		expect(matching).toHaveLength(1);
		expect(matching[0]?.message).toContain("status");

		const nonMatching = validateNote({
			data: makeData({tags: ["other"]}),
			rules: [rule],
			filePath: "b.md",
		});
		expect(nonMatching).toHaveLength(0);
	});

	test("type selector applies to matching notes", () => {
		const rule = compile({
			id: "r2",
			name: "Meeting rule",
			selector: {
				type: "object",
				properties: {type: {const: "meeting"}},
				required: ["type"],
			},
			schema: {type: "object", required: ["date"]},
		});
		expect(
			validateNote({data: makeData({type: "meeting"}), rules: [rule], filePath: "m.md"}),
		).toHaveLength(1);
		expect(
			validateNote({data: makeData({type: "note"}), rules: [rule], filePath: "n.md"}),
		).toHaveLength(0);
	});

	test("rule without selector applies to every note", () => {
		const rule = compile({
			id: "all",
			name: "All notes",
			schema: {type: "object", required: ["title"]},
		});
		expect(
			validateNote({data: makeData({}), rules: [rule], filePath: "x.md"}),
		).toHaveLength(1);
	});

	test("disabled rule is skipped", () => {
		const rule = compile({
			id: "r3",
			name: "Disabled",
			enabled: false,
			schema: {type: "object", required: ["x"]},
		});
		expect(
			validateNote({data: makeData({}), rules: [rule], filePath: "x.md"}),
		).toHaveLength(0);
	});

	test("required, type, enum, and date format errors are reported", () => {
		const rule = compile({
			id: "r4",
			name: "Project schema",
			schema: {
				type: "object",
				required: ["status", "owner"],
				properties: {
					status: {type: "string", enum: ["planned", "active"]},
					owner: {type: "string"},
					due: {type: "string", format: "date"},
				},
			},
		});
		const issues = validateNote({
			data: makeData({status: 123, due: "not-a-date"}),
			rules: [rule],
			filePath: "x.md",
		});
		const keywords = issues.map((i) => i.keyword).sort();
		expect(keywords).toContain("required");
		expect(keywords).toContain("enum");
		expect(keywords).toContain("type");
		expect(keywords).toContain("format");
	});

	test("multiple Ajv errors preserved (allErrors)", () => {
		const rule = compile({
			id: "r5",
			name: "Many required",
			schema: {type: "object", required: ["a", "b", "c"]},
		});
		const issues = validateNote({
			data: makeData({}),
			rules: [rule],
			filePath: "x.md",
		});
		expect(issues).toHaveLength(3);
	});
});
