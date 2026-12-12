import {describe, expect, test} from "bun:test";
import {buildNoteValidationData, injectedKeys} from "../note-data";

const fileMeta = {path: "Notes/test.md", basename: "test", extension: "md" as const};

describe("buildNoteValidationData", () => {
	describe("frontmatter passthrough", () => {
		test("preserves top-level string fields", () => {
			const data = buildNoteValidationData({
				frontmatter: {status: "active", owner: "me"},
				allTags: [],
				fileMeta,
			});
			expect(data.status).toBe("active");
			expect(data.owner).toBe("me");
		});

		test("preserves numeric, boolean, and null values", () => {
			const data = buildNoteValidationData({
				frontmatter: {pages: 588, math: true, year: null},
				allTags: [],
				fileMeta,
			});
			expect(data.pages).toBe(588);
			expect(data.math).toBe(true);
			expect(data.year).toBeNull();
		});

		test("preserves Date instances (YAML unquoted dates)", () => {
			const date = new Date("2024-05-01T00:00:00.000Z");
			const data = buildNoteValidationData({
				frontmatter: {date},
				allTags: [],
				fileMeta,
			});
			expect(data.date).toBe(date);
			expect(data.date instanceof Date).toBe(true);
		});

		test("preserves nested objects and arrays as values", () => {
			const data = buildNoteValidationData({
				frontmatter: {
					authors: ["Alice", "Bob"],
					meta: {source: "import", confidence: 0.9},
				},
				allTags: [],
				fileMeta,
			});
			expect(data.authors).toEqual(["Alice", "Bob"]);
			expect(data.meta).toEqual({source: "import", confidence: 0.9});
		});
	});

	describe("tag normalization — frontmatter only", () => {
		test("string with comma + whitespace splits into tags", () => {
			const data = buildNoteValidationData({
				frontmatter: {tags: "project, planning"},
				allTags: [],
				fileMeta,
			});
			expect([...data.tags].sort()).toEqual(["planning", "project"]);
		});

		test("string with only whitespace splits into tags", () => {
			const data = buildNoteValidationData({
				frontmatter: {tags: "alpha   beta\tgamma"},
				allTags: [],
				fileMeta,
			});
			expect([...data.tags].sort()).toEqual(["alpha", "beta", "gamma"]);
		});

		test("strips leading # from frontmatter array entries", () => {
			const data = buildNoteValidationData({
				frontmatter: {tags: ["#project", "planning"]},
				allTags: [],
				fileMeta,
			});
			expect([...data.tags].sort()).toEqual(["planning", "project"]);
		});

		test("strips multiple leading # characters", () => {
			const data = buildNoteValidationData({
				frontmatter: {tags: ["##nested", "###deep"]},
				allTags: [],
				fileMeta,
			});
			expect([...data.tags].sort()).toEqual(["deep", "nested"]);
		});

		test("drops empty entries (whitespace-only, just '#')", () => {
			const data = buildNoteValidationData({
				frontmatter: {tags: ["#", "  ", "", "real"]},
				allTags: [],
				fileMeta,
			});
			expect(data.tags).toEqual(["real"]);
		});

		test("drops non-string entries inside an array", () => {
			const data = buildNoteValidationData({
				frontmatter: {tags: ["book", 123, null, true, "movie"] as unknown[]},
				allTags: [],
				fileMeta,
			});
			expect([...data.tags].sort()).toEqual(["book", "movie"]);
		});

		test("treats null tags as no tags", () => {
			const data = buildNoteValidationData({
				frontmatter: {tags: null},
				allTags: [],
				fileMeta,
			});
			expect(data.tags).toEqual([]);
		});

		test("treats undefined tags as no tags", () => {
			const data = buildNoteValidationData({
				frontmatter: {tags: undefined},
				allTags: [],
				fileMeta,
			});
			expect(data.tags).toEqual([]);
		});

		test("treats numeric tags value as no tags", () => {
			const data = buildNoteValidationData({
				frontmatter: {tags: 42},
				allTags: [],
				fileMeta,
			});
			expect(data.tags).toEqual([]);
		});

		test("treats object tags value as no tags", () => {
			const data = buildNoteValidationData({
				frontmatter: {tags: {a: "b"}},
				allTags: [],
				fileMeta,
			});
			expect(data.tags).toEqual([]);
		});

		test("dedupes tags within frontmatter", () => {
			const data = buildNoteValidationData({
				frontmatter: {tags: ["book", "book", "#book"]},
				allTags: [],
				fileMeta,
			});
			expect(data.tags).toEqual(["book"]);
		});

		test("dedupe is case-sensitive (Book and book are distinct)", () => {
			const data = buildNoteValidationData({
				frontmatter: {tags: ["Book", "book"]},
				allTags: [],
				fileMeta,
			});
			expect([...data.tags].sort()).toEqual(["Book", "book"]);
		});
	});

	describe("tag merging — frontmatter + inline (allTags)", () => {
		test("merges and dedupes across sources", () => {
			const data = buildNoteValidationData({
				frontmatter: {tags: ["project"]},
				allTags: ["#project", "#urgent"],
				fileMeta,
			});
			expect([...data.tags].sort()).toEqual(["project", "urgent"]);
		});

		test("inline-only tags work when frontmatter has none", () => {
			const data = buildNoteValidationData({
				frontmatter: {},
				allTags: ["#book"],
				fileMeta,
			});
			expect(data.tags).toEqual(["book"]);
		});

		test("strips leading # from inline tags too", () => {
			const data = buildNoteValidationData({
				frontmatter: {},
				allTags: ["#tag-with-hash", "no-hash"],
				fileMeta,
			});
			expect([...data.tags].sort()).toEqual(["no-hash", "tag-with-hash"]);
		});

		test("drops empty inline tags", () => {
			const data = buildNoteValidationData({
				frontmatter: {},
				allTags: ["", "  ", "#", "real"],
				fileMeta,
			});
			expect(data.tags).toEqual(["real"]);
		});

		test("preserves frontmatter-first ordering on insertion (set semantics)", () => {
			const data = buildNoteValidationData({
				frontmatter: {tags: ["a", "b"]},
				allTags: ["#c", "#a"],
				fileMeta,
			});
			expect(data.tags).toEqual(["a", "b", "c"]);
		});
	});

	describe("$file metadata", () => {
		test("$file is always set from fileMeta", () => {
			const data = buildNoteValidationData({
				frontmatter: {},
				allTags: [],
				fileMeta,
			});
			expect(data.$file).toEqual(fileMeta);
		});

		test("user-supplied $file frontmatter is overridden", () => {
			const data = buildNoteValidationData({
				frontmatter: {$file: "user-supplied", path: "fake"},
				allTags: [],
				fileMeta,
			});
			expect(data.$file).toEqual(fileMeta);
		});

		test("$file present even when other inputs are null", () => {
			const data = buildNoteValidationData({
				frontmatter: null,
				allTags: null,
				fileMeta,
			});
			expect(data.$file).toEqual(fileMeta);
			expect(data.tags).toEqual([]);
		});
	});

	describe("nullish frontmatter", () => {
		test("null frontmatter yields empty data + tags + $file", () => {
			const data = buildNoteValidationData({
				frontmatter: null,
				allTags: [],
				fileMeta,
			});
			expect(data.tags).toEqual([]);
			expect(data.$file).toEqual(fileMeta);
		});

		test("undefined frontmatter behaves like null", () => {
			const data = buildNoteValidationData({
				frontmatter: undefined,
				allTags: [],
				fileMeta,
			});
			expect(data.tags).toEqual([]);
			expect(data.$file).toEqual(fileMeta);
		});

		test("null allTags treated as empty", () => {
			const data = buildNoteValidationData({
				frontmatter: {tags: ["x"]},
				allTags: null,
				fileMeta,
			});
			expect(data.tags).toEqual(["x"]);
		});
	});

	describe("invariants", () => {
		test("tags is always an array even when source had no tags", () => {
			const data = buildNoteValidationData({
				frontmatter: null,
				allTags: null,
				fileMeta,
			});
			expect(Array.isArray(data.tags)).toBe(true);
		});

		test("the function is pure — does not mutate the frontmatter input", () => {
			const fm: Record<string, unknown> = {tags: ["a"], extra: 1};
			const snapshot = JSON.parse(JSON.stringify(fm)) as Record<string, unknown>;
			buildNoteValidationData({frontmatter: fm, allTags: ["#b"], fileMeta});
			expect(fm).toEqual(snapshot);
		});
	});
});

describe("injectedKeys", () => {
	test("$file is always injected; tags only when frontmatter has none", () => {
		const without = buildNoteValidationData({frontmatter: {title: "t"}, allTags: ["#x"], fileMeta});
		expect([...injectedKeys(without)].sort()).toEqual(["$file", "tags"]);
		const withTags = buildNoteValidationData({frontmatter: {tags: []}, allTags: [], fileMeta});
		expect([...injectedKeys(withTags)]).toEqual(["$file"]);
		expect([...injectedKeys(buildNoteValidationData({frontmatter: null, allTags: null, fileMeta}))].sort()).toEqual(["$file", "tags"]);
		expect([...injectedKeys({})]).toEqual(["$file"]);
	});
});
