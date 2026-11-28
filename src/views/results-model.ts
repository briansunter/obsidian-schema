import type { ValidationState, ValidationSummary } from "../types";

export type ResultsScope = "current" | "vault";

export function issueCount(count: number): string {
	return `${count} ${count === 1 ? "issue" : "issues"}`;
}

type NoteStatus = "pending" | "stale" | "older-schema" | "error" | "valid" | "invalid" | "unmatched" | "unchecked";

/** The note's own result can stay current while another note needs a check. */
export function getNoteStatus(state: ValidationState, path: string): NoteStatus {
	const outcome = state.noteOutcomes?.[path];
	if (state.pendingFiles?.includes(path) || outcome?.kind === "pending") return "pending";
	if (outcome?.kind === "stale") return "stale";
	if (outcome && outcome.configGeneration !== state.configGeneration) return "older-schema";
	if (state.fileErrors?.[path] !== undefined) return "error";
	return outcome?.kind ?? "unchecked";
}

export function noteStatusLabel(status: NoteStatus, count: number): string {
	switch (status) {
		case "pending": return "Waiting for metadata";
		case "stale": return "Changed since last check";
		case "older-schema": return "Checked against an older schema";
		case "error": return "Check failed";
		case "valid": return "No schema issues";
		case "invalid": return issueCount(count);
		case "unmatched": return "No matching rules";
		case "unchecked": return "Not checked yet";
	}
}

export function vaultStatus(summary: ValidationSummary): string {
	switch (summary.status) {
		case "loading": return "Loading schema…";
		case "setup": return "No schema file";
		case "config-error": return "Schema configuration error";
		case "empty": return "No rules";
		case "validating": return "Validating vault…";
		case "not-validated": return "Vault not checked yet";
		case "failed": return "Vault check failed";
		case "stale": return "Results need revalidation";
		case "partial": return `Partially checked · ${issueCount(summary.issueCount)}`;
		case "issues": return issueCount(summary.issueCount);
		case "clean": return "No schema issues";
	}
}

export function statusBarText(summary: ValidationSummary): string {
	const details: string[] = [];
	if (summary.status === "clean" || summary.status === "issues" || summary.status === "partial") {
		details.push(issueCount(summary.issueCount));
		if (summary.pendingCount) details.push(`${summary.pendingCount} waiting`);
		if (summary.errorCount) details.push(`${summary.errorCount} ${summary.errorCount === 1 ? "error" : "errors"}`);
		if (summary.status === "partial" && details.length === 1) details.push("partial");
	} else {
		details.push(vaultStatus(summary).toLowerCase());
		if (summary.status === "stale" || summary.status === "failed") details.push(issueCount(summary.issueCount));
	}
	return `Schemas: ${details.join(" · ")}`;
}

/** Include retained issues alongside pending/error state and changed clean notes. */
export function resultPaths(state: ValidationState): string[] {
	const paths = new Set([
		...Object.keys(state.issuesByFile),
		...Object.keys(state.fileErrors ?? {}),
		...(state.pendingFiles ?? []),
	]);
	for (const [path, outcome] of Object.entries(state.noteOutcomes ?? {})) {
		if (outcome.kind === "stale" || outcome.configGeneration !== state.configGeneration) paths.add(path);
	}
	return [...paths].sort((a, b) => a.localeCompare(b));
}
