import { describe, expect, test } from "bun:test";
import type { ValidationState } from "../types";
import { getNoteStatus, resultPaths, statusBarText, vaultStatus } from "../views/results-model";
import { summarizeValidation } from "../validation-summary";

function ready(): ValidationState {
	return {
		isRunning: false, schemaFileExists: true, configLoaded: true, configStatus: "ready",
		configIssues: [], issuesByFile: {}, configGeneration: 2, lastRunStatus: "ok",
		noteOutcomes: { "Book.md": { kind: "valid", configGeneration: 2, noteRevision: 0 } },
	};
}

describe("results by note", () => {
	test("other notes can be stale while the current note is valid", () => {
		const state = ready();
		state.noteOutcomes!["Other.md"] = { kind: "invalid", configGeneration: 1 };
		expect(getNoteStatus(state, "Book.md")).toBe("valid");
		expect(getNoteStatus(state, "Other.md")).toBe("older-schema");
		expect(getNoteStatus(state, "New.md")).toBe("unchecked");
		expect(resultPaths(state)).toEqual(["Other.md"]);
	});

	test("retained issues cannot mask pending, stale or failed checks", () => {
		const state = ready();
		const path = "Book.md";
		state.issuesByFile[path] = [{ filePath: path, ruleId: "r", ruleName: "Rule", message: "Missing author", instancePath: "note", keyword: "required" }];
		state.noteOutcomes![path] = { kind: "invalid", configGeneration: 2 };
		expect(getNoteStatus(state, path)).toBe("invalid");
		state.pendingFiles = [path];
		expect(getNoteStatus(state, path)).toBe("pending");
		state.pendingFiles = [];
		state.fileErrors = { [path]: "Read failed" };
		expect(getNoteStatus(state, path)).toBe("error");
		state.noteOutcomes![path] = { kind: "stale", configGeneration: 2 };
		expect(getNoteStatus(state, path)).toBe("stale");
		expect(resultPaths(state)).toEqual([path]);
	});

	test("lists changed and incomplete notes exactly once in path order", () => {
		const state = ready();
		state.fileErrors = { "C.md": "Error" };
		state.pendingFiles = ["D.md", "C.md"];
		state.noteOutcomes!["A.md"] = { kind: "stale", configGeneration: 2 };
		expect(resultPaths(state)).toEqual(["A.md", "C.md", "D.md"]);
	});

	test("an unmatched note remains distinct from a passing note", () => {
		const state = ready();
		state.noteOutcomes!["Book.md"]!.kind = "unmatched";
		expect(getNoteStatus(state, "Book.md")).toBe("unmatched");
		expect(resultPaths(state)).toEqual([]);
	});
});

describe("vault status", () => {
	test("a vault inventory failure cannot produce a clean report", () => {
		const summary = summarizeValidation(ready(), 2, new Map(), undefined);
		expect(summary.coverageKnown).toBe(false);
		expect(summary.status).toBe("partial");
	});

	test("counts incomplete notes only once when old errors and pending markers overlap", () => {
		const state = ready();
		state.pendingFiles = ["B.md"];
		state.fileErrors = { "B.md": "Read failed" };
		const summary = summarizeValidation(state, 2, new Map(), 3);
		expect(statusBarText(summary)).toBe("Schemas: 0 issues · 1 waiting · 1 error");
		expect(summary.uncheckedCount).toBe(1);
		expect(summary.checkedCount).toBe(1);
		expect(summary.status).toBe("partial");
	});

	test("initial loading and lookup errors take precedence over missing-file setup", () => {
		const state = { ...ready(), schemaFileExists: false };
		state.configStatus = "loading";
		expect(vaultStatus(summarizeValidation(state, 2, new Map(), 0))).toBe("Loading schema…");
		state.configStatus = "error";
		expect(summarizeValidation(state, 2, new Map(), 0).status).toBe("config-error");
	});
});
