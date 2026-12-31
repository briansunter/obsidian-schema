import type { ValidationIssue, ValidationState } from "../types";
import { issuePresentation } from "./result-filter";
import { issueCount, getNoteStatus, noteStatusLabel } from "./results-model";

interface NoteOptions {
	issues?: readonly ValidationIssue[];
	showStatus?: boolean;
	matchedRules?: readonly string[];
}

export function renderNote(
	root: HTMLElement, state: ValidationState, path: string, open: (path: string) => void,
	options: NoteOptions = {},
): void {
	const group = root.createDiv({ cls: "note-schema-file-group" });
	const all = state.issuesByFile[path] ?? [];
	const issues = options.issues ?? all;
	const name = path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "");
	const header = group.createEl("button", { cls: "note-schema-file-header" });
	header.dataset.focusKey = JSON.stringify([path]);
	const count = issues.length === all.length ? issueCount(all.length) : `${issues.length} of ${issueCount(all.length)}`;
	header.setAttr("aria-label", issues.length ? `Open ${path}, ${count}` : `Open ${path}`);
	header.createSpan({ cls: "note-schema-file-name", text: name });
	if (issues.length) {
		header.createSpan({ cls: "note-schema-file-count", text: count });
	}
	header.createSpan({ cls: "note-schema-file-path", text: path });
	header.addEventListener("click", () => open(path));

	const outcome = state.noteOutcomes?.[path];
	const status = getNoteStatus(state, path);
	if (options.showStatus !== false && status !== "invalid") {
		group.createDiv({ cls: "note-schema-note-status", text: noteStatusLabel(status, all.length) });
	}
	if (options.matchedRules?.length && (status === "valid" || status === "invalid")) {
		group.createDiv({ cls: "note-schema-note-status", text: `Checked by ${options.matchedRules.join(", ")}` });
	}
	const error = state.fileErrors?.[path] ?? (outcome?.kind === "error" ? outcome.message : undefined);
	if (error !== undefined) group.createDiv({ cls: "note-schema-file-error", text: error });
	if (issues.length && status !== "invalid") {
		group.createDiv({ cls: "note-schema-previous", text: "Issues from the previous check" });
	}
	for (const [index, issue] of issues.entries()) {
		const item = group.createEl("button", { cls: "note-schema-issue" });
		item.dataset.focusKey = JSON.stringify([path, issue.ruleId, issue.instancePath, issue.message, index]);
		const { field, message } = issuePresentation(issue);
		const meta = item.createSpan({ cls: "note-schema-issue-meta" });
		meta.createEl("code", { text: field });
		meta.createSpan({ cls: "note-schema-issue-rule", text: issue.ruleName });
		item.createSpan({ cls: "note-schema-issue-message", text: message });
		item.addEventListener("click", () => open(path));
	}
}
