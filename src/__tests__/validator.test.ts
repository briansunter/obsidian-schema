import { prepareSchema } from "../draft7";
import { describe, expect, test } from "bun:test";
import { validateNote, type CompiledRule } from "../validator";
import type { NoteValidationData, SchemaRule } from "../types";

const fileMeta = {
	path: "Note.md",
	basename: "Note",
	extension: "md" as const,
};

function compile(rule: SchemaRule): CompiledRule {

	return {
		rule,
		selector: rule.selector ? prepareSchema(rule.selector) : undefined,
		schema: prepareSchema(rule.schema),
	};
}

function makeData(
	overrides: Partial<NoteValidationData> & { tags?: string[] },
): NoteValidationData {
	return {
		tags: [],
		$file: fileMeta,
		...overrides,
	};
}

describe("validateNote — selectors", () => {
	test("tag selector matches notes with that tag", () => {
		const rule = compile({
			id: "r1",
			name: "Project rule",
			selector: {
				type: "object",
				properties: { tags: { type: "array", contains: { const: "project" } } },
				required: ["tags"],
			},
			schema: { type: "object", required: ["status"] },
		});
		const matching = validateNote({
			data: makeData({ tags: ["project"] }),
			rules: [rule],
			filePath: "a.md",
		});
		expect(matching).toHaveLength(1);
		expect(matching[0]?.message).toContain("status");
	});

	test("tag selector does not fire when tag is absent", () => {
		const rule = compile({
			id: "r1",
			name: "Project rule",
			selector: {
				type: "object",
				properties: { tags: { type: "array", contains: { const: "project" } } },
				required: ["tags"],
			},
			schema: { type: "object", required: ["status"] },
		});
		const result = validateNote({
			data: makeData({ tags: ["other"] }),
			rules: [rule],
			filePath: "b.md",
		});
		expect(result).toHaveLength(0);
	});

	test("type selector matches by frontmatter property", () => {
		const rule = compile({
			id: "r2",
			name: "Meeting rule",
			selector: {
				type: "object",
				properties: { type: { const: "meeting" } },
				required: ["type"],
			},
			schema: { type: "object", required: ["date"] },
		});
		expect(
			validateNote({
				data: makeData({ type: "meeting" }),
				rules: [rule],
				filePath: "m.md",
			}),
		).toHaveLength(1);
		expect(
			validateNote({
				data: makeData({ type: "note" }),
				rules: [rule],
				filePath: "n.md",
			}),
		).toHaveLength(0);
	});

	test("rule without selector applies to every note", () => {
		const rule = compile({
			id: "all",
			name: "All notes",
			schema: { type: "object", required: ["title"] },
		});
		expect(
			validateNote({ data: makeData({}), rules: [rule], filePath: "x.md" }),
		).toHaveLength(1);
	});

	test("anyOf-over-contains handles multi-tag synonyms", () => {
		const rule = compile({
			id: "r3",
			name: "Show",
			selector: {
				type: "object",
				properties: {
					tags: {
						type: "array",
						anyOf: [
							{ contains: { const: "show" } },
							{ contains: { const: "tv-show" } },
						],
					},
				},
				required: ["tags"],
			},
			schema: { type: "object", required: ["title"] },
		});
		expect(
			validateNote({
				data: makeData({ tags: ["show"] }),
				rules: [rule],
				filePath: "a.md",
			}),
		).toHaveLength(1);
		expect(
			validateNote({
				data: makeData({ tags: ["tv-show"] }),
				rules: [rule],
				filePath: "b.md",
			}),
		).toHaveLength(1);
		expect(
			validateNote({
				data: makeData({ tags: ["movie"] }),
				rules: [rule],
				filePath: "c.md",
			}),
		).toHaveLength(0);
	});

	test("folder-anchored selector via $file.path", () => {
		const rule = compile({
			id: "blog",
			name: "Astro blog",
			selector: {
				type: "object",
				properties: {
					$file: {
						type: "object",
						properties: { path: { type: "string", pattern: "^notes/blog/" } },
						required: ["path"],
					},
				},
				required: ["$file"],
			},
			schema: { type: "object", required: ["date"] },
		});
		const inFolder = validateNote({
			data: makeData({ $file: { ...fileMeta, path: "notes/blog/post.md" } }),
			rules: [rule],
			filePath: "notes/blog/post.md",
		});
		expect(inFolder).toHaveLength(1);
		const outOfFolder = validateNote({
			data: makeData({ $file: { ...fileMeta, path: "notes/other/post.md" } }),
			rules: [rule],
			filePath: "notes/other/post.md",
		});
		expect(outOfFolder).toHaveLength(0);
	});

	test("`not` clause excludes templates from a tag selector", () => {
		const rule = compile({
			id: "book",
			name: "Book",
			selector: {
				type: "object",
				properties: { tags: { type: "array", contains: { const: "book" } } },
				required: ["tags"],
				not: {
					properties: {
						tags: { type: "array", contains: { const: "template" } },
					},
				},
			},
			schema: { type: "object", required: ["author"] },
		});
		expect(
			validateNote({
				data: makeData({ tags: ["book"] }),
				rules: [rule],
				filePath: "real.md",
			}),
		).toHaveLength(1);
		expect(
			validateNote({
				data: makeData({ tags: ["book", "template"] }),
				rules: [rule],
				filePath: "tmpl.md",
			}),
		).toHaveLength(0);
	});
});

describe("validateNote — enabled flag", () => {
	test("disabled rule with enabled: false is skipped (selector not run)", () => {
		let selectorCalls = 0;
		let schemaCalls = 0;

		const selector = prepareSchema({
			type: "object",
			properties: { tags: { type: "array", contains: { const: "x" } } },
			required: ["tags"],
		});
		const schema = prepareSchema({ type: "object", required: ["x"] });
		const countingSelector = Object.assign(
			(...args: Parameters<typeof selector>) => {
				selectorCalls++;
				return selector(...args);
			},
			selector,
		);
		const countingSchema = Object.assign(
			(...args: Parameters<typeof schema>) => {
				schemaCalls++;
				return schema(...args);
			},
			schema,
		);
		const rule = {
			rule: { id: "r3", name: "Disabled", enabled: false as const, schema: { type: "object", required: ["x"] } },
			selector: countingSelector,
			schema: countingSchema,
		};
		expect(
			validateNote({
				data: makeData({ tags: ["x"] }),
				rules: [rule],
				filePath: "x.md",
			}),
		).toHaveLength(0);
		expect(selectorCalls).toBe(0);
		expect(schemaCalls).toBe(0);
	});

	test("enabled: true is treated as active", () => {
		const rule = compile({
			id: "r3",
			name: "Enabled",
			enabled: true,
			schema: { type: "object", required: ["x"] },
		});
		expect(
			validateNote({ data: makeData({}), rules: [rule], filePath: "x.md" }),
		).toHaveLength(1);
	});

	test("undefined enabled is treated as active (default)", () => {
		const rule = compile({
			id: "r3",
			name: "Default",
			schema: { type: "object", required: ["x"] },
		});
		expect(
			validateNote({ data: makeData({}), rules: [rule], filePath: "x.md" }),
		).toHaveLength(1);
	});
});

describe("validateNote — error reporting", () => {
	test("reports required, type, enum, format errors with keywords", () => {
		const rule = compile({
			id: "r4",
			name: "Project schema",
			schema: {
				type: "object",
				required: ["status", "owner"],
				properties: {
					status: { type: "string", enum: ["planned", "active"] },
					owner: { type: "string" },
					due: { type: "string", format: "date" },
				},
			},
		});
		const issues = validateNote({
			data: makeData({ status: 123, due: "not-a-date" }),
			rules: [rule],
			filePath: "x.md",
		});
		const keywords = issues.map((i) => i.keyword).sort();
		expect(keywords).toContain("required");
		expect(keywords).toContain("enum");
		expect(keywords).toContain("type");
		expect(keywords).toContain("format");
	});

	test("collects all errors (allErrors mode)", () => {
		const rule = compile({
			id: "r5",
			name: "Many required",
			schema: { type: "object", required: ["a", "b", "c"] },
		});
		const issues = validateNote({
			data: makeData({}),
			rules: [rule],
			filePath: "x.md",
		});
		expect(issues).toHaveLength(3);
	});

	test("each issue includes filePath, ruleId, ruleName", () => {
		const rule = compile({
			id: "rid",
			name: "rname",
			schema: { type: "object", required: ["x"] },
		});
		const issues = validateNote({
			data: makeData({}),
			rules: [rule],
			filePath: "specific/file.md",
		});
		expect(issues).toHaveLength(1);
		expect(issues[0]).toMatchObject({
			filePath: "specific/file.md",
			ruleId: "rid",
			ruleName: "rname",
		});
	});

	test("no issues when schema passes", () => {
		const rule = compile({
			id: "ok",
			name: "ok",
			schema: { type: "object", required: ["title"] },
		});
		const issues = validateNote({
			data: makeData({ title: "hello" }),
			rules: [rule],
			filePath: "x.md",
		});
		expect(issues).toEqual([]);
	});

	test("multiple matching rules produce issues from each", () => {
		const r1 = compile({
			id: "r1",
			name: "needs-a",
			schema: { type: "object", required: ["a"] },
		});
		const r2 = compile({
			id: "r2",
			name: "needs-b",
			schema: { type: "object", required: ["b"] },
		});
		const issues = validateNote({
			data: makeData({}),
			rules: [r1, r2],
			filePath: "x.md",
		});
		expect(issues).toHaveLength(2);
		expect(issues.map((i) => i.ruleId).sort()).toEqual(["r1", "r2"]);
	});

	test("non-matching selector means schema not even run", () => {
		const rule = compile({
			id: "r1",
			name: "scoped",
			selector: {
				type: "object",
				properties: { tags: { type: "array", contains: { const: "x" } } },
				required: ["tags"],
			},
			schema: { type: "object", required: ["never_checked"] },
		});
		const issues = validateNote({
			data: makeData({ tags: ["other"] }),
			rules: [rule],
			filePath: "x.md",
		});
		expect(issues).toEqual([]);
	});
});

describe("validateNote — composite errors", () => {
	const project = compile({
		id: "project", name: "Project",
		schema: { type: "object", required: ["date"], anyOf: [{ required: ["github"] }, { required: ["projectUrl"] }] },
	});

	test("collapses required alternatives into one anyOf issue", () => {
		const issues = validateNote({ data: makeData({ date: "2026-01-01" }), rules: [project], filePath: "x.md" });
		expect(issues).toHaveLength(1);
		expect(issues[0]).toMatchObject({ keyword: "anyOf", message: 'must have required property "github" or "projectUrl"', instancePath: "note", schemaPath: "#/anyOf" });
	});

	test("preserves independent required errors", () => {
		const issues = validateNote({ data: makeData({}), rules: [project], filePath: "x.md" });
		expect(issues).toHaveLength(2);
		expect(issues.map((issue) => issue.message)).toContain('must have required property "date"');
		expect(issues.map((issue) => issue.keyword).sort()).toEqual(["anyOf", "required"]);
	});

	test("type-only alternatives list the accepted types", () => {
		const rule = compile({ id: "r", name: "r", schema: { properties: { value: { anyOf: [{ type: "string" }, { type: "number" }] } } } });
		const issues = validateNote({ data: makeData({ value: true }), rules: [rule], filePath: "x.md" });
		expect(issues.map((issue) => [issue.instancePath, issue.message])).toEqual([["value", "must be string or number"]]);
	});

	test("non-required or repeated failures retain the default message", () => {
		for (const schema of [
			{ anyOf: [{ required: ["a"] }, { required: ["a"] }] },
			{ anyOf: [{ required: ["a", "b"] }, { required: ["c"] }] },
			{ anyOf: [{ required: ["a"] }, { properties: { value: { type: "number" } } }] },
		]) {
			const rule = compile({ id: "r", name: "r", schema });
			const issues = validateNote({ data: makeData({ value: true }), rules: [rule], filePath: "x.md" });
			expect(issues).toHaveLength(1);
			expect(issues[0]?.message).toBe("must match a schema in anyOf");
		}
	});

	test("collapses oneOf required alternatives and preserves ambiguity message", () => {
		const rule = compile({ id: "r", name: "r", schema: { oneOf: [{ required: ["a"] }, { required: ["b"] }] } });
		const missing = validateNote({ data: makeData({}), rules: [rule], filePath: "x.md" });
		expect(missing).toHaveLength(1);
		expect(missing[0]).toMatchObject({ keyword: "oneOf", message: 'must have exactly one of the required properties "a", "b"', schemaPath: "#/oneOf" });
		const ambiguous = validateNote({ data: makeData({ a: 1, b: 2 }), rules: [rule], filePath: "x.md" });
		expect(ambiguous).toHaveLength(1);
		expect(ambiguous[0]?.message).toBe("must match exactly one schema in oneOf");
	});

	test("collapses a nested composite at its own instance path", () => {
		const rule = compile({ id: "r", name: "r", schema: { properties: { address: { anyOf: [{ required: ["street"] }, { required: ["box"] }] } } } });
		const issues = validateNote({ data: makeData({ address: {} }), rules: [rule], filePath: "x.md" });
		expect(issues).toHaveLength(1);
		expect(issues[0]).toMatchObject({ instancePath: "address", jsonPointer: "/address", schemaPath: "#/properties/address/anyOf", message: 'must have required property "street" or "box"' });
	});

	test("keeps composite failures in separate array items independent", () => {
		const rule = compile({ id: "r", name: "r", schema: { properties: { items: { type: "array", items: { anyOf: [{ required: ["a"] }, { required: ["b"] }] } } } } });
		const issues = validateNote({ data: makeData({ items: [{}, {}] }), rules: [rule], filePath: "x.md" });
		expect(issues.map((issue) => issue.instancePath)).toEqual(["items[0]", "items[1]"]);
		expect(issues.map((issue) => issue.message)).toEqual(['must have required property "a" or "b"', 'must have required property "a" or "b"']);
	});

	test("nested composites collapse into their outer composite and allOf stays unchanged", () => {
		const rule = compile({ id: "r", name: "r", schema: { allOf: [{ required: ["date"] }], anyOf: [{ anyOf: [{ required: ["a"] }, { required: ["b"] }] }, { required: ["c"] }] } });
		const issues = validateNote({ data: makeData({}), rules: [rule], filePath: "x.md" });
		expect(issues).toHaveLength(2);
		expect(issues.map((issue) => issue.message).sort()).toEqual(['must have required property "date"', "must match a schema in anyOf"]);
	});

	test("non-composite errors remain separate", () => {
		const rule = compile({ id: "r", name: "r", schema: { required: ["a", "b"] } });
		const issues = validateNote({ data: makeData({}), rules: [rule], filePath: "x.md" });
		expect(issues.map((issue) => issue.message)).toEqual(['must have required property "a"', 'must have required property "b"']);
	});
});

describe("validateNote — error message formatting", () => {
	test('"required" → must have required property "<field>"', () => {
		const rule = compile({
			id: "r",
			name: "r",
			schema: { type: "object", required: ["title"] },
		});
		const issues = validateNote({
			data: makeData({}),
			rules: [rule],
			filePath: "x.md",
		});
		expect(issues[0]?.message).toBe('must have required property "title"');
	});

	test('"enum" → must be one of: <values>', () => {
		const rule = compile({
			id: "r",
			name: "r",
			schema: {
				type: "object",
				properties: { status: { type: "string", enum: ["a", "b", "c"] } },
			},
		});
		const issues = validateNote({
			data: makeData({ status: "x" }),
			rules: [rule],
			filePath: "x.md",
		});
		expect(issues[0]?.message).toBe("must be one of: a, b, c");
	});

	test('"type" → must be <type>', () => {
		const rule = compile({
			id: "r",
			name: "r",
			schema: { type: "object", properties: { n: { type: "integer" } } },
		});
		const issues = validateNote({
			data: makeData({ n: "string" }),
			rules: [rule],
			filePath: "x.md",
		});
		expect(issues[0]?.message).toBe("must be integer");
	});

	test('"type" array → must be <a> or <b>', () => {
		const rule = compile({
			id: "r",
			name: "r",
			schema: {
				type: "object",
				properties: { n: { type: ["string", "null"] } },
			},
		});
		const issues = validateNote({
			data: makeData({ n: 123 }),
			rules: [rule],
			filePath: "x.md",
		});
		expect(issues.find((i) => i.keyword === "type")?.message).toBe(
			"must be string or null",
		);
	});

	test('"uniqueItems" → must only contain unique items', () => {
		const rule = compile({
			id: "r",
			name: "r",
			schema: {
				type: "object",
				properties: { arr: { type: "array", uniqueItems: true } },
			},
		});
		const issues = validateNote({
			data: makeData({ arr: [1, 1] }),
			rules: [rule],
			filePath: "x.md",
		});
		expect(issues.find((i) => i.keyword === "uniqueItems")?.message).toBe(
			"must only contain unique items",
		);
	});

	test('"minProperties" → must have at least <n> properties', () => {
		const rule = compile({
			id: "r",
			name: "r",
			schema: {
				type: "object",
				properties: { meta: { type: "object", minProperties: 2 } },
			},
		});
		const issues = validateNote({
			data: makeData({ meta: { a: 1 } }),
			rules: [rule],
			filePath: "x.md",
		});
		expect(issues.find((i) => i.keyword === "minProperties")?.message).toBe(
			"must have at least 2 properties",
		);
	});

	test('"maxProperties" → must have at most <n> properties', () => {
		const rule = compile({
			id: "r",
			name: "r",
			schema: {
				type: "object",
				properties: { meta: { type: "object", maxProperties: 1 } },
			},
		});
		const issues = validateNote({
			data: makeData({ meta: { a: 1, b: 2 } }),
			rules: [rule],
			filePath: "x.md",
		});
		expect(issues.find((i) => i.keyword === "maxProperties")?.message).toBe(
			"must have at most 1 properties",
		);
	});

	test('"format" → must match format "<format>"', () => {
		const rule = compile({
			id: "r",
			name: "r",
			schema: {
				type: "object",
				properties: { d: { type: "string", format: "date" } },
			},
		});
		const issues = validateNote({
			data: makeData({ d: "nope" }),
			rules: [rule],
			filePath: "x.md",
		});
		expect(issues[0]?.message).toBe('must match format "date"');
	});

	test('"minLength" → must be at least <n> characters', () => {
		const rule = compile({
			id: "r",
			name: "r",
			schema: {
				type: "object",
				properties: { s: { type: "string", minLength: 3 } },
			},
		});
		const issues = validateNote({
			data: makeData({ s: "ab" }),
			rules: [rule],
			filePath: "x.md",
		});
		expect(issues[0]?.message).toBe("must be at least 3 characters");
	});

	test('"maxLength" → must be at most <n> characters', () => {
		const rule = compile({
			id: "r",
			name: "r",
			schema: {
				type: "object",
				properties: { s: { type: "string", maxLength: 3 } },
			},
		});
		const issues = validateNote({
			data: makeData({ s: "abcd" }),
			rules: [rule],
			filePath: "x.md",
		});
		expect(issues[0]?.message).toBe("must be at most 3 characters");
	});

	test('"minimum" → must be >= <n>', () => {
		const rule = compile({
			id: "r",
			name: "r",
			schema: {
				type: "object",
				properties: { n: { type: "integer", minimum: 1 } },
			},
		});
		const issues = validateNote({
			data: makeData({ n: 0 }),
			rules: [rule],
			filePath: "x.md",
		});
		expect(issues[0]?.message).toBe("must be >= 1");
	});

	test('"maximum" → must be <= <n>', () => {
		const rule = compile({
			id: "r",
			name: "r",
			schema: {
				type: "object",
				properties: { n: { type: "integer", maximum: 10 } },
			},
		});
		const issues = validateNote({
			data: makeData({ n: 11 }),
			rules: [rule],
			filePath: "x.md",
		});
		expect(issues[0]?.message).toBe("must be <= 10");
	});

	test('"minItems" → must contain at least <n> items', () => {
		const rule = compile({
			id: "r",
			name: "r",
			schema: {
				type: "object",
				properties: { arr: { type: "array", minItems: 2 } },
			},
		});
		const issues = validateNote({
			data: makeData({ arr: [1] }),
			rules: [rule],
			filePath: "x.md",
		});
		expect(issues[0]?.message).toBe("must contain at least 2 items");
	});

	test('"maxItems" → must contain at most <n> items', () => {
		const rule = compile({
			id: "r",
			name: "r",
			schema: {
				type: "object",
				properties: { arr: { type: "array", maxItems: 1 } },
			},
		});
		const issues = validateNote({
			data: makeData({ arr: [1, 2] }),
			rules: [rule],
			filePath: "x.md",
		});
		expect(issues[0]?.message).toBe("must contain at most 1 items");
	});

	test('"pattern" → must match pattern <pattern>', () => {
		const rule = compile({
			id: "r",
			name: "r",
			schema: {
				type: "object",
				properties: { s: { type: "string", pattern: "^a" } },
			},
		});
		const issues = validateNote({
			data: makeData({ s: "b" }),
			rules: [rule],
			filePath: "x.md",
		});
		expect(issues[0]?.message).toBe("must match pattern ^a");
	});

	test('"additionalProperties" → must not have additional property "<k>"', () => {
		const rule = compile({
			id: "r",
			name: "r",
			schema: {
				type: "object",
				properties: {
					a: { type: "string" },
					tags: { type: "array" },
					$file: { type: "object" },
				},
				additionalProperties: false,
			},
		});
		const issues = validateNote({
			data: makeData({ a: "x", extra: 1 }),
			rules: [rule],
			filePath: "x.md",
		});
		const ap = issues.find((i) => i.keyword === "additionalProperties");
		expect(ap?.message).toBe('must not have additional property "extra"');
	});

	test('"const" → must equal <JSON value>', () => {
		const rule = compile({
			id: "r",
			name: "r",
			schema: { type: "object", properties: { flag: { const: "yes" } } },
		});
		const issues = validateNote({
			data: makeData({ flag: "no" }),
			rules: [rule],
			filePath: "x.md",
		});
		expect(issues[0]?.message).toBe('must equal "yes"');
	});

	test('"contains" → must contain a matching item', () => {
		const rule = compile({
			id: "r",
			name: "r",
			schema: {
				type: "object",
				properties: { arr: { type: "array", contains: { const: "needle" } } },
			},
		});
		const issues = validateNote({
			data: makeData({ arr: ["a", "b"] }),
			rules: [rule],
			filePath: "x.md",
		});
		const c = issues.find((i) => i.keyword === "contains");
		expect(c?.message).toBe("must contain a matching item");
	});

	test("unknown keyword falls back to Ajv message", () => {
		const rule = compile({
			id: "r",
			name: "r",
			schema: {
				type: "object",
				properties: { n: { type: "integer", multipleOf: 5 } },
			},
		});
		const issues = validateNote({
			data: makeData({ n: 3 }),
			rules: [rule],
			filePath: "x.md",
		});
		const m = issues.find((i) => i.keyword === "multipleOf");
		expect(m?.message).toBeTruthy();
		expect(typeof m?.message).toBe("string");
	});
});

describe("validateNote — instancePath labelling", () => {
	test("root-level error labels as 'note'", () => {
		const rule = compile({
			id: "r",
			name: "r",
			schema: { type: "object", required: ["title"] },
		});
		const issues = validateNote({
			data: makeData({}),
			rules: [rule],
			filePath: "x.md",
		});
		expect(issues[0]?.instancePath).toBe("note");
	});

	test("first-level field strips the leading slash", () => {
		const rule = compile({
			id: "r",
			name: "r",
			schema: { type: "object", properties: { title: { type: "string" } } },
		});
		const issues = validateNote({
			data: makeData({ title: 123 }),
			rules: [rule],
			filePath: "x.md",
		});
		expect(issues[0]?.instancePath).toBe("title");
	});

	test("nested field uses dot separator", () => {
		const rule = compile({
			id: "r",
			name: "r",
			schema: {
				type: "object",
				properties: {
					meta: {
						type: "object",
						properties: { confidence: { type: "number" } },
					},
				},
			},
		});
		const issues = validateNote({
			data: makeData({ meta: { confidence: "high" } }),
			rules: [rule],
			filePath: "x.md",
		});
		expect(issues[0]?.instancePath).toBe("meta.confidence");
	});
});

describe("validateNote — empty rules", () => {
	test("empty rules array yields no issues", () => {
		expect(
			validateNote({ data: makeData({}), rules: [], filePath: "x.md" }),
		).toEqual([]);
	});
});

describe("validateNote — Draft 7 keyword messages", () => {
	function issuesFor(schema: Record<string, unknown>, data: Record<string, unknown>) {
		return validateNote({
			data: makeData(data),
			rules: [compile({ id: "r", name: "Rule", schema })],
			filePath: "a.md",
		}).map((issue) => [issue.instancePath, issue.message]);
	}

	test("if/then and if/else report only the failing branch", () => {
		const schema = { if: { required: ["type"] }, then: { required: ["due"] }, else: { required: ["owner"] } };
		expect(issuesFor(schema, { type: "task" })).toEqual([["note", 'must have required property "due"']]);
		expect(issuesFor(schema, {})).toEqual([["note", 'must have required property "owner"']]);
	});

	test("an if whose branch is false still explains itself", () => {
		const issues = issuesFor({ if: { required: ["a"] }, then: false }, { a: 1 });
		expect(issues).toContainEqual(["note", 'must match the "then" schema']);
	});

	test("dependencies read as plain requirements", () => {
		expect(issuesFor({ dependencies: { start: ["end"] } }, { start: 1 })).toEqual([
			["note", 'must have property "end" when "start" is present'],
		]);
		expect(issuesFor({ dependencies: { start: { required: ["end"] } } }, { start: 1 })).toEqual([
			["note", 'must have required property "end"'],
		]);
	});

	test("propertyNames names the offending key on its object", () => {
		expect(issuesFor({ properties: { meta: { propertyNames: { pattern: "^[a-z]+$" } } } }, { meta: { Bad: 1, ok: 2 } })).toEqual([
			["meta", 'property name "Bad" must match pattern ^[a-z]+$'],
		]);
	});

	test("additionalItems: false points at the extra item once", () => {
		expect(issuesFor({ properties: { pair: { items: [{ type: "string" }], additionalItems: false } } }, { pair: ["a", "b"] })).toEqual([
			["pair[1]", "is not allowed"],
		]);
	});

	test("numeric, not and false keywords use readable wording", () => {
		expect(issuesFor({ properties: { n: { multipleOf: 5 } } }, { n: 3 })).toEqual([["n", "must be a multiple of 5"]]);
		expect(issuesFor({ properties: { n: { exclusiveMinimum: 5 } } }, { n: 5 })).toEqual([["n", "must be > 5"]]);
		expect(issuesFor({ properties: { n: { exclusiveMaximum: 5 } } }, { n: 5 })).toEqual([["n", "must be < 5"]]);
		expect(issuesFor({ properties: { s: { not: { type: "string" } } } }, { s: "x" })).toEqual([["s", 'must not match the "not" schema']]);
		expect(issuesFor({ properties: { legacy: false } }, { legacy: 1 })).toEqual([["legacy", "is not allowed"]]);
	});

	test("enum renders non-string members as JSON", () => {
		expect(issuesFor({ properties: { v: { enum: [1, "two", null, { a: 1 }] } } }, { v: 3 })).toEqual([
			["v", 'must be one of: 1, two, null, {"a":1}'],
		]);
	});

	test("dependencies keep the array form when a schema form also fails", () => {
		expect(issuesFor({ dependencies: { a: ["b"], c: { required: ["d"] } } }, { a: 1, c: 1 })).toEqual([
			["note", 'must have property "b" when "a" is present'],
			["note", 'must have required property "d"'],
		]);
	});

	test("propertyNames in array items reports each item's own key", () => {
		const schema = { properties: { list: { type: "array", items: { propertyNames: { pattern: "^[a-z]+$" } } } } };
		expect(issuesFor(schema, { list: [{ BAD1: 1 }, { BAD2: 2 }] })).toEqual([
			["list[0]", 'property name "BAD1" must match pattern ^[a-z]+$'],
			["list[1]", 'property name "BAD2" must match pattern ^[a-z]+$'],
		]);
	});

	test("propertyNames does not claim an unrelated false property", () => {
		const schema = { propertyNames: { pattern: "^[a-z$]+$" }, properties: { bad: false } };
		expect(issuesFor(schema, { BAD: 1, bad: 2 })).toEqual([
			["note", 'property name "BAD" must match pattern ^[a-z$]+$'],
			["bad", "is not allowed"],
		]);
	});

	test("required alternatives only collapse when each is one property of the same object", () => {
		expect(issuesFor({ anyOf: [{ required: ["a"] }, { properties: { nested: { required: ["b"] } } }] }, { nested: {} })).toEqual([
			["note", "must match a schema in anyOf"],
		]);
	});

	test("the nullable anyOf pattern reports the real constraint", () => {
		const schema = { properties: { year: { anyOf: [{ type: "null" }, { type: "integer", maximum: 2100 }] } } };
		expect(issuesFor(schema, { year: 9999 })).toEqual([["year", "must be <= 2100"]]);
		expect(issuesFor(schema, { year: "soon" })).toEqual([["year", "must be null or integer"]]);
		expect(issuesFor(schema, { year: null })).toEqual([]);
	});

	test("an anyOf branch that also rejects the type is not singled out", () => {
		const schema = { properties: { v: { anyOf: [{ type: "null" }, { type: "string", enum: ["a", "b"] }] } } };
		expect(issuesFor(schema, { v: 123 })).toEqual([["v", "must match a schema in anyOf"]]);
		expect(issuesFor(schema, { v: "c" })).toEqual([["v", "must be one of: a, b"]]);
	});

	test("a oneOf that matched several branches keeps the oneOf message", () => {
		const schema = { properties: { v: { oneOf: [{ type: "number" }, { minimum: 0 }, { type: "string" }, { type: "boolean" }] } } };
		expect(issuesFor(schema, { v: 5 })).toEqual([["v", "must match exactly one schema in oneOf"]]);
		expect(issuesFor({ properties: { v: { oneOf: [{ type: "string" }, { type: "boolean" }] } } }, { v: 5 })).toEqual([["v", "must be string or boolean"]]);
	});

	test("propertyNames with anyOf keeps each key's errors separate", () => {
		const schema = { properties: { m: { propertyNames: { anyOf: [{ pattern: "^a" }, { pattern: "^b" }] } } } };
		expect(issuesFor(schema, { m: { x: 1, y: 2 } })).toEqual([
			["m", 'property name "x" must match a schema in anyOf'],
			["m", 'property name "y" must match a schema in anyOf'],
		]);
	});

	test("dependency keys with # still explain their wrapper", () => {
		expect(issuesFor({ dependencies: { "a#b": { required: ["c"] } } }, { "a#b": 1 })).toEqual([
			["note", 'must have required property "c"'],
		]);
	});

	test("unquoted YAML dates arrive as strings, so string formats apply", () => {
		const schema = { properties: { date: { type: "string", format: "date" } } };
		expect(issuesFor(schema, { date: "2024-05-01" })).toEqual([]);
		expect(issuesFor(schema, { date: "2024-13-01" })).toEqual([["date", 'must match format "date"']]);
	});
});
