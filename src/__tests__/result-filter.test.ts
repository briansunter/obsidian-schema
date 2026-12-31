import { describe, expect, test } from "bun:test";
import type { ValidationIssue, ValidationState } from "../types";
import { filterResults, filterSummary, issuePresentation, resultRules } from "../views/result-filter";
import { resultPaths } from "../views/results-model";

const path = "Fiction/Reading list.md";
const missing: ValidationIssue = {
	filePath: path, ruleId: "r-a", ruleName: "Book details", instancePath: "note", jsonPointer: "",
	message: 'must have required property "author"', keyword: "required", params: { missingProperty: "author" },
};
const score: ValidationIssue = {
	filePath: path, ruleId: "r-b", ruleName: "Rating", instancePath: "score", jsonPointer: "/score",
	message: "must be <= 100", keyword: "maximum", params: { limit: 100 },
};

function fixture(): ValidationState {
	return {
		configIssues: [], isRunning: false, schemaFileExists: true, configLoaded: true,
		issuesByFile: { [path]: [missing, score], "Novel.md": [{ ...missing, filePath: "Novel.md" }] },
		pendingFiles: ["Waiting.md"], fileErrors: { "Other.md": "Read failed" },
	};
}

describe("issue presentation", () => {
	test("labels missing and additional properties at their actual nested paths", () => {
		expect(issuePresentation(missing)).toEqual({ field: "author", message: "Missing required property" });
		expect(issuePresentation({
			...missing, jsonPointer: "/books/1", keyword: "additionalProperties",
			params: { additionalProperty: "old/title~" },
		})).toEqual({ field: 'books[1]["old/title~"]', message: "Unexpected property" });
	});

	test("renders a readable constraint without modifying CLI issue messages", () => {
		expect(issuePresentation(score)).toEqual({ field: "score", message: "Must be at most 100" });
		expect(score.message).toBe("must be <= 100");
	});
});

describe("filtering results", () => {
	test("matches across folder, rule and field, case-insensitively, at individual issue granularity", () => {
		const state = fixture();
		const paths = resultPaths(state);
		expect(filterResults(state, paths, "  FICTION r-a author ", "")).toEqual([{ path, issues: [missing] }]);
		expect(filterResults(state, paths, "fiction at most 100", "")).toEqual([{ path, issues: [score] }]);
		expect(filterResults(state, paths, "author rating", "")).toEqual([]);
		expect(state.issuesByFile[path]).toEqual([missing, score]);
	});

	test("a rule selection also restricts path matches, keeping the same paths in order", () => {
		const state = fixture();
		expect(filterResults(state, resultPaths(state), "Reading list", "r-b")).toEqual([{ path, issues: [score] }]);
		expect(filterResults(state, resultPaths(state), "author", "r-b")).toEqual([]);
		expect(filterResults(state, resultPaths(state), "Book details", "r-a").map((row) => row.path))
			.toEqual([path, "Novel.md"]);
	});

	test("retains pending and failed notes for unfiltered or path searches and supports error text", () => {
		const state = fixture();
		const paths = resultPaths(state);
		expect(filterResults(state, paths, " ", "").map((row) => row.path)).toEqual(paths);
		expect(filterResults(state, paths, "waiting", "")).toEqual([{ path: "Waiting.md", issues: [] }]);
		expect(filterResults(state, paths, "read failed", "")).toEqual([{ path: "Other.md", issues: [] }]);
		expect(filterResults(state, paths, "waiting", "r-a")).toEqual([]);
	});

	test("reports unreadable frontmatter separately from schema issues in the filtered counts", () => {
		const state = fixture();
		state.fileErrors = { "Other.md": "Frontmatter does not parse" };
		const paths = resultPaths(state);
		expect(filterSummary(state, filterResults(state, paths, "frontmatter", ""))).toBe("1 note · 1 check failed");
		expect(filterSummary(state, filterResults(state, paths, "md", ""))).toBe("4 notes · 3 issues · 1 check failed");
		expect(filterSummary(state, filterResults(state, paths, "no-such-note", ""))).toBe("No matching results");
	});

	test("counts issues per rule and keeps distinct IDs even for duplicate display names", () => {
		const state = fixture();
		state.issuesByFile[path]!.push({ ...missing, ruleId: "r-c" });
		expect(resultRules(state)).toEqual([
			{ id: "r-a", name: "Book details", count: 2 },
			{ id: "r-c", name: "Book details", count: 1 },
			{ id: "r-b", name: "Rating", count: 1 },
		]);
	});
});
