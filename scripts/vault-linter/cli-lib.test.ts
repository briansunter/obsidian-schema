import { describe, expect, test } from "bun:test";
import { extractInlineTags, matchesField, parseNote } from "./cli-lib";
import type { RichValidationIssue } from "../../src/validator";

describe("CLI note parsing", () => {
	test("normalizes nested YAML dates and preserves body", () => {
		const note = parseNote('---\ndate: 2024-02-03\ntime: 2024-02-03T12:30:00Z\nmidnight: 2024-02-03T00:00:00Z\nnested: [2024-02-04]\n---\n#hello');
		expect(note.frontmatter).toEqual({ date: "2024-02-03", time: "2024-02-03T12:30:00.000Z", midnight: "2024-02-03", nested: ["2024-02-04"] });
		expect(note.body).toBe("#hello");
	});
	test("frontmatter must start the note and be a mapping", () => {
		expect(parseNote("text\n---\ntags: book\n---\n").frontmatter).toEqual({});
		expect(() => parseNote("---\n- value\n---\n")).toThrow();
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
