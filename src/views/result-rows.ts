import type { ValidationState } from "../types";
import { issueCount, getNoteStatus, noteStatusLabel } from "./results-model";

export function renderNote(
	root: HTMLElement, state: ValidationState, path: string, open: (path: string) => void,
	showStatus = true,
): void {
	const group = root.createDiv({ cls: "note-schema-file-group" });
	const issues = state.issuesByFile[path] ?? [];
	const name = path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "");
	const header = group.createEl("button", { cls: "note-schema-file-header" });
	header.dataset.focusKey = JSON.stringify([path]);
	header.setAttr("aria-label", `Open ${path}`);
	header.createSpan({ cls: "note-schema-file-name", text: name });
	if (issues.length) {
		header.createSpan({ cls: "note-schema-file-count", text: issueCount(issues.length) });
	}
	header.createSpan({ cls: "note-schema-file-path", text: path });
	header.addEventListener("click", () => open(path));

	const outcome = state.noteOutcomes?.[path];
	const status = getNoteStatus(state, path);
	if (showStatus && status !== "invalid") {
		group.createDiv({ cls: "note-schema-note-status", text: noteStatusLabel(status, issues.length) });
	}
	const error = state.fileErrors?.[path] ?? (outcome?.kind === "error" ? outcome.message : undefined);
	if (error !== undefined) group.createDiv({ cls: "note-schema-file-error", text: error });
	if (issues.length && status !== "invalid") {
		group.createDiv({ cls: "note-schema-previous", text: "Issues from the previous check" });
	}
	for (const [index, issue] of issues.entries()) {
		const item = group.createEl("button", { cls: "note-schema-issue" });
		item.dataset.focusKey = JSON.stringify([path, issue.ruleId, issue.instancePath, issue.message, index]);
		item.createSpan({ cls: "note-schema-issue-message", text: issue.message });
		const meta = item.createSpan({ cls: "note-schema-issue-meta" });
		meta.createSpan({ cls: "note-schema-issue-rule", text: issue.ruleName });
		meta.createEl("code", { text: issue.instancePath });
		item.addEventListener("click", () => open(path));
	}
}
