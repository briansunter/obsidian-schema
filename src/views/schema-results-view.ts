import {
	ItemView,
	MarkdownView,
	Notice,
	TFile,
	type WorkspaceLeaf,
	setIcon,
} from "obsidian";
import type { ValidationService } from "../validation-service";
import type { ConfigIssue, ValidationIssue } from "../types";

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
		this.render();
		this.unsubscribe = this.service.subscribe(() => this.render());
		this.registerEvent(
			this.app.workspace.on("active-leaf-change", () => {
				if (this.viewScope === "current") {
					const current =
						this.app.workspace.getActiveViewOfType(MarkdownView)?.file?.path ??
						null;
					if (current) this.lastFilePath = current;
					this.render();
				}
			}),
		);
	}

	async onClose(): Promise<void> {
		this.unsubscribe?.();
		this.unsubscribe = null;
	}

	private currentFilePath(): string | null {
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		const path = view?.file?.path ?? null;
		if (path) this.lastFilePath = path;
		return path ?? this.lastFilePath;
	}

	private render() {
		const root = this.containerEl.children[1] ?? this.containerEl;
		root.empty();
		root.addClass("note-schema-view");

		this.renderToolbar(root);

		const state = this.service.getState();

		if (state.configIssues.length > 0) {
			this.renderConfigErrors(root, state.configIssues);
		}

		if (!state.schemaFileExists) {
			this.renderEmptySetup(root);
			return;
		}

		let fileEntries: [string, ValidationIssue[]][];

		if (this.viewScope === "current") {
			const current = this.currentFilePath();
			if (!current) {
				const empty = root.createDiv({ cls: "note-schema-empty" });
				empty.setText("No active note.");
				return;
			}
			const issues = state.issuesByFile[current];
			fileEntries = issues ? [[current, issues]] : [];
		} else {
			fileEntries = Object.entries(state.issuesByFile);
		}

		if (fileEntries.length === 0 && state.configIssues.length === 0) {
			const empty = root.createDiv({ cls: "note-schema-empty" });
			empty.setText(
				state.isRunning ? "Validating…" : "No schema issues found.",
			);
			return;
		}

		fileEntries.sort(([a], [b]) => a.localeCompare(b));
		for (const [path, issues] of fileEntries) {
			this.renderFileGroup(root, path, issues);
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
		currentBtn.addEventListener("click", () => {
			this.viewScope = "current";
			this.render();
		});
		const vaultBtn = toggle.createEl("button", {
			cls: `note-schema-scope-btn ${this.viewScope === "vault" ? "note-schema-scope-btn--active" : ""}`,
			text: "Vault",
		});
		vaultBtn.addEventListener("click", () => {
			this.viewScope = "vault";
			this.render();
		});

		const state = this.service.getState();
		const summary = toolbar.createSpan({ cls: "note-schema-summary" });
		if (state.isRunning) {
			summary.setText("Validating…");
		} else if (this.service.hasConfigErrors()) {
			summary.setText("Config error");
			summary.addClass("note-schema-summary--error");
		} else {
			let count: number;
			if (this.viewScope === "current") {
				const current = this.currentFilePath();
				count =
					current && state.issuesByFile[current]
						? state.issuesByFile[current].length
						: 0;
			} else {
				count = this.service.totalIssueCount();
			}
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
