import type { ValidationState, ValidationSummary, ValidationSummaryStatus } from "./types";

export function summarizeValidation(
	state: ValidationState,
	generation: number,
	revisions: ReadonlyMap<string, number>,
	eligibleCount: number | undefined,
): ValidationSummary {
	const pending = state.pendingFiles ?? [];
	const errors = Object.keys(state.fileErrors ?? {});
	const incomplete = new Set([...pending, ...errors]);
	const outcomes = Object.entries(state.noteOutcomes ?? {});
	let currentGeneration = (state.lastCompletedGeneration ?? generation) === generation;
	let checkedCount = 0;
	let staleCount = 0;
	for (const [path, outcome] of outcomes) {
		if (outcome.configGeneration !== generation) currentGeneration = false;
		if (outcome.kind === "stale") {
			staleCount++;
			incomplete.add(path);
		} else if (
			(outcome.kind === "valid" || outcome.kind === "invalid" || outcome.kind === "unmatched") &&
			outcome.configGeneration === generation && outcome.noteRevision === (revisions.get(path) ?? 0)
		) checkedCount++;
	}
	const issueCount = Object.values(state.issuesByFile).reduce((count, issues) => count + issues.length, 0);
	const uncheckedCount = Math.max(0, (eligibleCount ?? 0) - checkedCount - incomplete.size);

	let status: ValidationSummaryStatus;
	if (state.configStatus === "loading") status = "loading";
	else if (state.configIssues.length || state.configStatus === "invalid" || state.configStatus === "error") status = "config-error";
	else if (!state.schemaFileExists) status = "setup";
	else if (state.configStatus === "empty") status = "empty";
	else if (state.isRunning) status = "validating";
	else if (state.lastRunStatus === "failed") status = "failed";
	else if (state.lastRunStatus === "not-run" && !outcomes.length) status = "not-validated";
	else if (!currentGeneration || staleCount > 0) status = "stale";
	else if (eligibleCount === undefined || incomplete.size || uncheckedCount) status = "partial";
	else status = issueCount ? "issues" : "clean";

	return {
		status, issueCount, checkedCount, staleCount, uncheckedCount, currentGeneration,
		pendingCount: pending.length, errorCount: errors.length, coverageKnown: eligibleCount !== undefined,
		eligibleCount: eligibleCount ?? 0,
	};
}
