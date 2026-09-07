import {
	ItemView,
	MarkdownView,
	Notice,
	TFile,
	type TAbstractFile,
	type WorkspaceLeaf,
	setIcon,
} from "obsidian";
import type { ValidationService } from "../validation-service";
import type { ConfigIssue, ValidationIssue, ValidationState } from "../types";

export const SCHEMA_RESULTS_VIEW_TYPE = "note-schema-results";

type Scope = "current" | "vault";

export class SchemaResultsView extends ItemView {
	private unsubscribe: (() => void) | null = null;
	private viewScope: Scope = "vault";
	private lastFilePath: string | null = null;

	constructor(
		leaf: WorkspaceLeaf,
		private readonly service: ValidationService,
		private readonly callbacks: {
			onValidate: () => void;
			onOpenSchema: () => void;
			onCreateExample: () => void;
		},
	) {
		super(leaf);
	}

	getViewType(): string {
		return SCHEMA_RESULTS_VIEW_TYPE;
	}

	getDisplayText(): string {
		return "Schema results";
	}

	getIcon(): string {
		return "check-circle";
	}

	async onOpen(): Promise<void> {
		// Seed remembered path from the currently active note (if any).
		const initial =
			this.app.workspace.getActiveViewOfType(MarkdownView)?.file?.path ??
			null;
		if (initial) this.lastFilePath = initial;
		this.render();
		this.unsubscribe = this.service.subscribe(() => this.render());
		// Leaf changes (including focus moving to sidebar) must not clear the
		// remembered note — keep note selection separate from sidebar focus.
		this.registerEvent(
			this.app.workspace.on("active-leaf-change", () => {
				this.updateCurrentFile();
			}),
		);
		// Same-leaf navigation does not fire active-leaf-change, so follow
		// file-open as well.
		this.registerEvent(
			this.app.workspace.on("file-open", () => {
				this.updateCurrentFile();
			}),
		);
		// Reconcile remembered path on rename/delete.
		this.registerEvent(
			this.app.vault.on("rename", (file: TAbstractFile, oldPath: string) => {
				if (this.lastFilePath === oldPath) {
					this.lastFilePath = file?.path ?? null;
					if (this.viewScope === "current") this.render();
				}
			}),
		);
		this.registerEvent(
			this.app.vault.on("delete", (file: TAbstractFile) => {
				if (file?.path === this.lastFilePath) {
					this.lastFilePath = null;
					if (this.viewScope === "current") this.render();
				}
			}),
		);
	}

	async onClose(): Promise<void> {
		this.unsubscribe?.();
		this.unsubscribe = null;
	}

	/**
	 * Read the active Markdown file, remember it when non-null, and re-render
	 * the current scope. A null active file (e.g. sidebar focus) leaves
	 * `lastFilePath` untouched so the current-note view stays stable.
	 */
	private updateCurrentFile(): void {
		const current =
			this.app.workspace.getActiveViewOfType(MarkdownView)?.file?.path ??
			null;
		if (current) this.lastFilePath = current;
		if (this.viewScope === "current") this.render();
	}

	private currentFilePath(): string | null {
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		const path = view?.file?.path ?? null;
		if (path) this.lastFilePath = path;
		return path ?? this.lastFilePath;
	}

	private render() {
		// Preserve toolbar focus across re-renders (root.empty() drops nodes).
		const active = document.activeElement as HTMLElement | null;
		const focusAriaLabel = active?.getAttribute?.("aria-label") ?? null;
		const focusId = active?.id ?? null;

		const root = this.containerEl.children[1] ?? this.containerEl;
		root.empty();
		root.addClass("note-schema-view");

		this.renderToolbar(root);

		const state = this.service.getState();

		if (!state.schemaFileExists) {
			this.renderEmptySetup(root);
			this.restoreFocus(root, focusAriaLabel, focusId);
			return;
		}

		const configStatus = state.configStatus;
		const hasConfigStatusError =
			configStatus === "error" || configStatus === "invalid";
		if (hasConfigStatusError || state.configIssues.length > 0) {
			this.renderConfigErrors(root, state.configIssues);
		}
		if (configStatus === "empty") {
			const empty = root.createDiv({ cls: "note-schema-empty" });
			empty.setText("Schema file has no rules. Add a rule to start validating.");
			this.restoreFocus(root, focusAriaLabel, focusId);
			return;
		}

		if (this.viewScope === "current") {
			this.renderCurrentScope(root, state);
		} else {
			this.renderVaultScope(root, state);
		}
		this.restoreFocus(root, focusAriaLabel, focusId);
	}

	private restoreFocus(
		root: Element,
		ariaLabel: string | null,
		id: string | null,
	): void {
		try {
			let target: Element | null = null;
			if (id) {
				// IDs are unique document-wide; prefer them when present.
				target =
					root.querySelector(`#${CSS.escape(id)}`) ??
					document.querySelector(`#${CSS.escape(id)}`);
			}
			if (!target && ariaLabel) {
				target = root.querySelector(`[aria-label="${CSS.escape(ariaLabel)}"]`);
			}
			if (target instanceof HTMLElement) target.focus();
		} catch {
			// Focus restore is best-effort; never break rendering.
		}
	}

	private renderCurrentScope(root: Element, state: ValidationState) {
		const current = this.currentFilePath();
		if (!current) {
			const empty = root.createDiv({ cls: "note-schema-empty" });
			empty.setText("No active note.");
			return;
		}
		if (state.isRunning) {
			const empty = root.createDiv({ cls: "note-schema-empty" });
			empty.setText("Validating…");
			return;
		}
		const pending = state.pendingFiles ?? [];
		if (pending.includes(current)) {
			const empty = root.createDiv({ cls: "note-schema-empty" });
			empty.setText("Waiting for metadata…");
			return;
		}
		const fileError = state.fileErrors?.[current];
		if (fileError) {
			this.renderFileError(root, current, fileError);
			return;
		}
		const issues = state.issuesByFile[current] ?? [];
		const outcome = state.noteOutcomes?.[current];
		// An outcome stamped with an older configuration must never read as
		// current: the rules that produced it are no longer in force.
		const outcomeIsStale =
			outcome?.configGeneration !== undefined &&
			state.configGeneration !== undefined &&
			outcome.configGeneration !== state.configGeneration;
		if (issues.length > 0) {
			this.renderFileGroup(root, current, issues);
			if (outcomeIsStale) {
				const stale = root.createDiv({ cls: "note-schema-empty" });
				stale.setText("Checked against an older schema. Revalidate to update.");
			}
			return;
		}
		const empty = root.createDiv({ cls: "note-schema-empty" });
		if (!outcome) {
			empty.setText("Not checked yet. Run validation to check this note.");
		} else if (outcome.kind === "stale") {
			empty.setText("Changed since last check. Revalidate to update.");
		} else if (outcomeIsStale) {
			empty.setText("Checked against an older schema. Revalidate to update.");
		} else if (outcome.kind === "unmatched") {
			empty.setText("No rules matched this note.");
		} else if (outcome.kind === "pending") {
			empty.setText("Waiting for metadata…");
		} else if (outcome.kind === "error") {
			empty.setText(outcome.message ?? "Error validating note.");
		} else {
			// 'valid' (and 'invalid' with no issues as a fallback).
			empty.setText("No schema issues found.");
		}
	}

	private renderVaultScope(root: Element, state: ValidationState) {
		const fileEntries: [string, ValidationIssue[]][] = Object.entries(
			state.issuesByFile,
		);
		const pending = state.pendingFiles ?? [];
		const fileErrors = state.fileErrors ?? {};
		const errorPaths = Object.keys(fileErrors);
		const summary = this.service.getValidationSummary();

		if (
			fileEntries.length === 0 &&
			pending.length === 0 &&
			errorPaths.length === 0 &&
			state.configIssues.length === 0
		) {
			const empty = root.createDiv({ cls: "note-schema-empty" });
			// A clean result requires a current, successful check — never
			// infer it from empty maps alone.
			switch (summary.status) {
				case "validating":
					empty.setText("Validating…");
					break;
				case "not-validated":
				case "setup":
					empty.setText("Not validated yet. Run validation to check notes.");
					break;
				case "failed":
					empty.setText("Validation failed; results may be incomplete.");
					break;
				case "stale":
					empty.setText("Not checked against the current schema.");
					break;
				case "partial":
					empty.setText("Partially validated.");
					break;
				default:
					empty.setText("No schema issues found.");
					break;
			}
			return;
		}

		// Surface run-level caveats above per-file rows.
		if (summary.status === "failed") {
			const warn = root.createDiv({ cls: "note-schema-empty" });
			warn.setText("Validation failed; results may be incomplete.");
		} else if (summary.status === "stale") {
			const warn = root.createDiv({ cls: "note-schema-empty" });
			warn.setText("Not checked against the current schema.");
		} else if (summary.status === "partial") {
			const warn = root.createDiv({ cls: "note-schema-empty" });
			warn.setText("Partially validated.");
		}

		fileEntries.sort(([a], [b]) => a.localeCompare(b));
		for (const [path, issues] of fileEntries) {
			this.renderFileGroup(root, path, issues);
		}
		// Surface pending/error files that have no issues yet so the vault
		// scope reflects per-scope pending/error counts.
		const issuePaths = new Set(fileEntries.map(([p]) => p));
		for (const path of [...pending].sort()) {
			if (issuePaths.has(path) || fileErrors[path]) continue;
			const empty = root.createDiv({ cls: "note-schema-empty" });
			empty.setText(`${path}: Waiting for metadata…`);
		}
		for (const path of [...errorPaths].sort()) {
			if (issuePaths.has(path)) continue;
			this.renderFileError(root, path, fileErrors[path] as string);
		}
	}

	private renderToolbar(root: Element) {
		const toolbar = root.createDiv({ cls: "note-schema-toolbar" });

		const title = toolbar.createSpan({ cls: "note-schema-title" });
		title.setText("Schema results");

		// Scope toggle
		const toggle = toolbar.createDiv({ cls: "note-schema-scope-toggle" });
		const currentBtn = toggle.createEl("button", {
			cls: `note-schema-scope-btn ${this.viewScope === "current" ? "note-schema-scope-btn--active" : ""}`,
			text: "Current",
		});
		currentBtn.setAttr(
			"aria-pressed",
			this.viewScope === "current" ? "true" : "false",
		);
		currentBtn.setAttr("aria-label", "Show current note");
		currentBtn.addEventListener("click", () => {
			this.viewScope = "current";
			// Refresh remembered path before rendering so switching scopes
			// picks up the latest active note.
			const current =
				this.app.workspace.getActiveViewOfType(MarkdownView)?.file?.path ??
				null;
			if (current) this.lastFilePath = current;
			this.render();
		});
		const vaultBtn = toggle.createEl("button", {
			cls: `note-schema-scope-btn ${this.viewScope === "vault" ? "note-schema-scope-btn--active" : ""}`,
			text: "Vault",
		});
		vaultBtn.setAttr(
			"aria-pressed",
			this.viewScope === "vault" ? "true" : "false",
		);
		vaultBtn.setAttr("aria-label", "Show vault results");
		vaultBtn.addEventListener("click", () => {
			this.viewScope = "vault";
			this.render();
		});

		const state = this.service.getState();
		const model = this.service.getValidationSummary();
		const summary = toolbar.createSpan({ cls: "note-schema-summary" });
		summary.setAttr("role", "status");
		const markError = (text: string) => {
			summary.setText(text);
			summary.addClass("note-schema-summary--error");
		};
		if (model.status === "validating") {
			summary.setText("Validating…");
		} else if (model.status === "config-error") {
			markError("Config error");
		} else if (model.status === "setup") {
			summary.setText("No schema file");
		} else if (model.status === "empty") {
			summary.setText("No rules");
		} else if (model.status === "not-validated") {
			summary.setText("Not validated");
		} else if (model.status === "failed") {
			markError(`Validation failed · ${model.issueCount} ${model.issueCount === 1 ? "issue" : "issues"}`);
		} else if (model.status === "stale") {
			summary.setText(`Stale · ${model.issueCount} ${model.issueCount === 1 ? "issue" : "issues"}`);
		} else if (this.viewScope === "current") {
			const current = this.currentFilePath();
			const pending = state.pendingFiles ?? [];
			const fileError = current ? state.fileErrors?.[current] : undefined;
			if (current && pending.includes(current)) {
				summary.setText("Waiting…");
			} else if (fileError) {
				summary.setText("Error");
				summary.addClass("note-schema-summary--error");
			} else {
				const count =
					current && state.issuesByFile[current]
						? state.issuesByFile[current].length
						: 0;
				// Distinguish "no matching rules" from "valid" in the body;
				// the toolbar keeps a stable count.
				summary.setText(`${count} ${count === 1 ? "issue" : "issues"}`);
				if (state.lastRunAt) {
					const time = new Date(state.lastRunAt).toLocaleTimeString(undefined, {
						hour: "2-digit",
						minute: "2-digit",
					});
					const lastRun = toolbar.createSpan({ cls: "note-schema-last-run" });
					lastRun.setText(`· checked ${time}`);
				}
			}
		} else {
			const count = this.service.totalIssueCount();
			const pendingCount = (state.pendingFiles ?? []).length;
			const errorCount = Object.keys(state.fileErrors ?? {}).length;
			let text = `${count} ${count === 1 ? "issue" : "issues"}`;
			if (pendingCount > 0) text += ` · ${pendingCount} pending`;
			if (errorCount > 0)
				text += ` · ${errorCount} ${errorCount === 1 ? "error" : "errors"}`;
			if (model.status === "partial") text += " · partial";
			summary.setText(text);
			if (state.lastRunAt) {
				const time = new Date(state.lastRunAt).toLocaleTimeString(undefined, {
					hour: "2-digit",
					minute: "2-digit",
				});
				const lastRun = toolbar.createSpan({ cls: "note-schema-last-run" });
				lastRun.setText(`· checked ${time}`);
			}
		}

		const refresh = toolbar.createEl("button", {
			cls: "note-schema-toolbar-btn",
		});
		setIcon(refresh, "refresh-cw");
		refresh.setAttr("aria-label", "Validate vault");
		refresh.addEventListener("click", () => this.callbacks.onValidate());

		const openSchema = toolbar.createEl("button", {
			cls: "note-schema-toolbar-btn",
		});
		setIcon(openSchema, "file-cog");
		openSchema.setAttr("aria-label", "Open schema file");
		openSchema.addEventListener("click", () => this.callbacks.onOpenSchema());
	}

	private renderFileError(root: Element, path: string, message: string) {
		const block = root.createDiv({ cls: "note-schema-config-error" });
		block.createEl("h4", { text: this.basename(path) });
		const pathEl = block.createEl("p", { cls: "note-schema-file-path" });
		pathEl.setText(path);
		const msg = block.createEl("p");
		msg.setText(message);
	}

	private renderConfigErrors(root: Element, issues: ConfigIssue[]) {
		const block = root.createDiv({ cls: "note-schema-config-error" });
		block.createEl("h4", { text: "Schema config errors" });
		const list = block.createEl("ul");
		for (const issue of issues) {
			const li = list.createEl("li");
			if (issue.path) {
				const path = li.createSpan({ cls: "note-schema-config-path" });
				path.setText(issue.path);
				li.createSpan({ text: " — " });
			}
			li.createSpan({ text: issue.message });
		}
	}

	private renderEmptySetup(root: Element) {
		const empty = root.createDiv({ cls: "note-schema-empty" });
		empty.createEl("p", {
			text: "No schema file found. Create one to start validating notes.",
		});
		const actions = empty.createDiv({ cls: "note-schema-empty-actions" });
		const create = actions.createEl("button", {
			text: "Create example schema",
		});
		create.addEventListener("click", () => this.callbacks.onCreateExample());
		const open = actions.createEl("button", { text: "Open schema file" });
		open.addEventListener("click", () => this.callbacks.onOpenSchema());
	}

	private renderFileGroup(
		root: Element,
		path: string,
		issues: ValidationIssue[],
	) {
		const group = root.createDiv({ cls: "note-schema-file-group" });

		const header = group.createDiv({ cls: "note-schema-file-header" });
		const name = header.createSpan({ cls: "note-schema-file-name" });
		name.setText(this.basename(path));
		const pathEl = header.createSpan({ cls: "note-schema-file-path" });
		pathEl.setText(path);
		const countEl = header.createSpan({ cls: "note-schema-file-count" });
		countEl.setText(`${issues.length}`);

		this.makeActivatable(
			header,
			() => this.openFile(path),
			`Open ${this.basename(path)}`,
		);

		const list = group.createDiv({ cls: "note-schema-issues" });
		for (const issue of issues) {
			const item = list.createDiv({ cls: "note-schema-issue" });
			const ruleEl = item.createSpan({ cls: "note-schema-issue-rule" });
			ruleEl.setText(issue.ruleName);
			const pathLabel = item.createSpan({ cls: "note-schema-issue-path" });
			pathLabel.setText(issue.instancePath);
			const msg = item.createSpan({ cls: "note-schema-issue-message" });
			msg.setText(issue.message);
			this.makeActivatable(
				item,
				() => this.openFile(path),
				`Open ${this.basename(path)}: ${issue.message}`,
			);
		}
	}

	private basename(path: string): string {
		const slash = path.lastIndexOf("/");
		const base = slash >= 0 ? path.slice(slash + 1) : path;
		return base.endsWith(".md") ? base.slice(0, -3) : base;
	}

	/** Make an element keyboard-activatable as a button (Enter/Space), preserving the click callback. */
	private makeActivatable(
		el: HTMLElement,
		onActivate: () => void,
		label: string,
	): void {
		el.setAttr("role", "button");
		el.setAttr("tabindex", "0");
		el.setAttr("aria-label", label);
		el.addEventListener("click", onActivate);
		el.addEventListener("keydown", (event: KeyboardEvent) => {
			if (event.key === "Enter" || event.key === " ") {
				event.preventDefault();
				onActivate();
			}
		});
	}

	private openFile(path: string) {
		const file = this.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile)) {
			new Notice(`File not found: ${path}`);
			return;
		}
		void this.app.workspace.getLeaf(false).openFile(file);
	}
}
