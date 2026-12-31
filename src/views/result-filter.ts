import type { ValidationIssue, ValidationState } from "../types";
import { formatInstancePath } from "../validator";
import { issueCount } from "./results-model";

export interface ResultRow {
	path: string;
	issues: readonly ValidationIssue[];
}

/** A note with unreadable frontmatter has a check error and no schema issues. */
export function filterSummary(state: ValidationState, rows: readonly ResultRow[]): string {
	if (!rows.length) return "No matching results";
	let issues = 0;
	let errors = 0;
	for (const row of rows) {
		issues += row.issues.length;
		if (state.fileErrors?.[row.path] !== undefined) errors++;
	}
	const parts = [`${rows.length} ${rows.length === 1 ? "note" : "notes"}`];
	if (issues) parts.push(issueCount(issues));
	if (errors) parts.push(`${errors} ${errors === 1 ? "check failed" : "checks failed"}`);
	return parts.join(" · ");
}

export interface RuleOption {
	id: string;
	name: string;
	count: number;
}

/** Required and extra properties are reported on their parent object. */
export function issuePresentation(issue: ValidationIssue): { field: string; message: string } {
	const missing = issue.keyword === "required";
	const key = missing ? issue.params?.missingProperty
		: issue.keyword === "additionalProperties" ? issue.params?.additionalProperty : undefined;
	if (typeof key === "string" && issue.jsonPointer !== undefined) {
		const escaped = key.replace(/~/g, "~0").replace(/\//g, "~1");
		return {
			field: formatInstancePath(`${issue.jsonPointer}/${escaped}`),
			message: missing ? "Missing required property" : "Unexpected property",
		};
	}
	let message = issue.message.replace(/^must /, "Must ");
	if (typeof issue.params?.limit === "number") {
		if (issue.keyword === "maximum") message = `Must be at most ${issue.params.limit}`;
		if (issue.keyword === "minimum") message = `Must be at least ${issue.params.limit}`;
	}
	return { field: issue.instancePath, message };
}

export function resultRules(state: ValidationState): RuleOption[] {
	const rules = new Map<string, RuleOption>();
	for (const issues of Object.values(state.issuesByFile)) {
		for (const { ruleId, ruleName } of issues) {
			const option = rules.get(ruleId);
			if (option) option.count++;
			else rules.set(ruleId, { id: ruleId, name: ruleName, count: 1 });
		}
	}
	return [...rules.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

/** Terms can span the path and a single issue, never two unrelated issues. */
export function filterResults(
	state: ValidationState, paths: readonly string[], query: string, ruleId: string,
): ResultRow[] {
	const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
	if (!terms.length && !ruleId) return paths.map((path) => ({ path, issues: state.issuesByFile[path] ?? [] }));
	const rows: ResultRow[] = [];
	for (const path of paths) {
		const all = state.issuesByFile[path] ?? [];
		const pathText = path.toLowerCase();
		const remaining = terms.filter((term) => !pathText.includes(term));
		if (!remaining.length && !ruleId) {
			// A path match includes any check failure or pending state, even without issues.
			rows.push({ path, issues: all });
			continue;
		}
		const issues = all.filter((issue) => {
			if (ruleId && issue.ruleId !== ruleId) return false;
			if (!remaining.length) return true;
			const { field, message } = issuePresentation(issue);
			const text = [field, message, issue.message, issue.ruleName, issue.ruleId, issue.keyword]
				.join(" ").toLowerCase();
			return remaining.every((term) => text.includes(term));
		});
		if (issues.length) rows.push({ path, issues });
		else if (!ruleId && state.fileErrors?.[path] !== undefined) {
			const error = state.fileErrors[path].toLowerCase();
			if (remaining.every((term) => error.includes(term))) rows.push({ path, issues: [] });
		}
	}
	return rows;
}
