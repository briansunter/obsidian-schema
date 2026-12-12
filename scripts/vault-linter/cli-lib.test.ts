import { describe, expect, test } from "bun:test";
import { extractInlineTags, matchesField, obsidianFrontmatterTags, parseNote } from "./cli-lib";
import type { RichValidationIssue } from "../../src/validator";

describe("CLI note parsing", () => {
	test("keeps unquoted dates and times as written, like Obsidian", () => {
		const note = parseNote('---\ndate: 2024-02-03\ntime: 2024-02-03T12:30:00Z\nlocal: 2020-08-21T10:30:00\nspaced: 2024-01-15 10:30\nnested: [2024-02-04]\n---\n#hello');
		expect(note.frontmatter).toEqual({
			date: "2024-02-03",
			time: "2024-02-03T12:30:00Z",
			local: "2020-08-21T10:30:00",
			spaced: "2024-01-15 10:30",
			nested: ["2024-02-04"],
		});
		expect(note.body).toBe("#hello");
		expect(note.error).toBeUndefined();
	});
	test("uses YAML 1.2 core scalars, like Obsidian", () => {
		const note = parseNote("---\nyes: yes\nflag: true\nexp: 1e3\nhex: 0x1F\noctal: 0o17\nleading: 017\nempty:\nlist:\n  - 1\n  - two\n---\n");
		expect(note.frontmatter).toEqual({ yes: "yes", flag: true, exp: 1000, hex: 31, octal: 15, leading: 17, empty: null, list: [1, "two"] });
	});
	test("comment-only frontmatter is empty, not unreadable", () => {
		expect(parseNote("---\n# just a comment\n\n---\nbody")).toEqual({ frontmatter: {}, body: "body" });
	});
	test("frontmatter must start the note with a bare fence line", () => {
		expect(parseNote("text\n---\ntags: book\n---\n").frontmatter).toEqual({});
		expect(parseNote("--- \ntags: book\n---\n").frontmatter).toEqual({});
		expect(parseNote("\uFEFF---\r\ntags: book\r\n---\r\nbody")).toEqual({ frontmatter: { tags: "book" }, body: "body" });
		expect(parseNote("---\ntags: book\n---")).toEqual({ frontmatter: { tags: "book" }, body: "" });
		expect(parseNote("---\n---\nbody")).toEqual({ frontmatter: {}, body: "body" });
	});
	test("reports unreadable frontmatter instead of throwing, and says why", () => {
		const list = parseNote("---\n- value\n---\nbody");
		expect(list.frontmatter).toEqual({});
		expect(list.body).toBe("body");
		expect(list.error).toContain("Frontmatter does not parse");
		expect(list.error).toContain("not a mapping");
		const duplicate = parseNote("---\na: 1\na: 2\n---\n");
		expect(duplicate.frontmatter).toEqual({});
		expect(duplicate.error).toContain("Frontmatter does not parse");
		expect(duplicate.error).toContain("Map keys must be unique");
	});
	test("reads frontmatter tags like Obsidian's parseFrontMatterTags", () => {
		expect(obsidianFrontmatterTags({ Tags: ["a", "b c", " d ", 3] })).toEqual(["a", "d"]);
		expect(obsidianFrontmatterTags({ TAGS: "x" })).toEqual(["x"]);
		// A string is taken whole (the plugin's getAllTags yields "a,b" too).
		expect(obsidianFrontmatterTags({ tags: "a,b" })).toEqual(["a,b"]);
		expect(obsidianFrontmatterTags({ tags: "a, b" })).toEqual([]);
		expect(obsidianFrontmatterTags({ title: "x" })).toEqual([]);
	});
	test("ignores # inside links, comments, math and URLs, as Obsidian does", () => {
		const body = "[[#Heading]] [[Note (1)#Sec]] ![[img#x]] [jump](#section) https://example.com/?a=#frag www.x.io/#w %% #secret %% $$x + #m$$ $a#b$ costs $5 and $6 #real";
		expect(extractInlineTags(body)).toEqual(["real"]);
		expect(extractInlineTags("[C](https://en.wikipedia.org/wiki/C_(programming_language)#History) #ok")).toEqual(["ok"]);
	});
	test("an unclosed backtick does not hide tags in later paragraphs", () => {
		expect(extractInlineTags("a `stray\n\n#one\n\nlater ` tick #two")).toEqual(["one", "two"]);
	});
	test("extracts tags in any script", () => {
		expect(extractInlineTags("#café #日本語 #📚 x#no é#no (#paren) #a/b-c_d #tag, #tag2.")).toEqual(["café", "日本語", "📚", "paren", "a/b-c_d", "tag", "tag2"]);
	});
	test("extracts body tags but not headings, code or numeric tags", () => {
		const body = ["- #recipe of the week weekend recipes #cooking", "# Heading", "## Heading", "`#inline` #real", "```js", "#hidden", "```", "~~~", "#hidden2", "~~~", "x#bad /#bad #123 #a/child #42a"].join("\n");
		expect(extractInlineTags(body)).toEqual(["recipe", "cooking", "real", "a/child", "42a"]);
	});
	test("filters required properties and decoded pointer segments", () => {
		const issue: RichValidationIssue = { filePath: "a.md", ruleId: "r", ruleName: "Rule", instancePath: "note", message: "missing", keyword: "required", params: { missingProperty: "pages" }, jsonPointer: "" };
		expect(matchesField(issue, "pages")).toBe(true);
		expect(matchesField({ ...issue, keyword: "type", jsonPointer: "/nested/a~1b" }, "a/b")).toBe(true);
		expect(matchesField(issue, "other")).toBe(false);
	});
});
