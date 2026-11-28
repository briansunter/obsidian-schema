import { ItemView, Notice, TFile, setIcon, type WorkspaceLeaf } from "obsidian";
import type { ValidationService } from "../validation-service";
import type { ValidationState, ValidationSummary } from "../types";
import { getNoteStatus, noteStatusLabel, resultPaths, vaultStatus, type ResultsScope } from "./results-model";
import { renderNote } from "./result-rows";

export const SCHEMA_RESULTS_VIEW_TYPE = "note-schema-results";
const PAGE_SIZE = 50;

interface Actions {
	onValidate: () => void;
	onOpenSchema: () => void;
	onCreateExample: () => void;
}

export class SchemaResultsView extends ItemView {
	private unsubscribe?: () => void;
	private viewScope: ResultsScope = "vault";
	private currentFile: TFile | null = null;
	private limit = PAGE_SIZE;
	private scopeButtons = new Map<ResultsScope, HTMLButtonElement>();
	private summary!: HTMLElement;
	private detail!: HTMLElement;
	private search!: HTMLInputElement;
	private body!: HTMLElement;
	private refresh!: HTMLButtonElement;
	private openSchema!: HTMLButtonElement;
	private paths: string[] = [];

	constructor(leaf: WorkspaceLeaf, private readonly service: ValidationService, private readonly actions: Actions) {
		super(leaf);
	}

	getViewType(): string { return SCHEMA_RESULTS_VIEW_TYPE; }
	getDisplayText(): string { return "Schema results"; }
	getIcon(): string { return "check-circle"; }

	setScope(scope: ResultsScope, file?: TFile): void {
		this.viewScope = scope;
		if (file) this.currentFile = this.app.vault.getAbstractFileByPath(file.path) === file ? file : null;
		if (this.body) this.render();
	}

	async onOpen(): Promise<void> {
		const active = this.app.workspace.getActiveFile();
		if (active?.extension === "md") this.currentFile = active;
		this.contentEl.empty();
		this.contentEl.addClass("note-schema-view");
		this.buildToolbar();
		this.body = this.contentEl.createDiv({ cls: "note-schema-results" });
		this.render();
		this.unsubscribe = this.service.subscribe(() => this.render());
		const rememberNote = (file: TFile | null) => {
			if (file?.extension !== "md" || file === this.currentFile) return;
			this.currentFile = file;
			if (this.viewScope === "current") this.render();
		};
		this.registerEvent(this.app.workspace.on("file-open", rememberNote));
		this.registerEvent(this.app.workspace.on("active-leaf-change", () => rememberNote(this.app.workspace.getActiveFile())));
		// Track the file object so folder moves also update the remembered path.
		this.registerEvent(this.app.vault.on("rename", () => this.refreshCurrent()));
		this.registerEvent(this.app.vault.on("delete", () => this.refreshCurrent()));
	}

	async onClose(): Promise<void> {
		this.unsubscribe?.();
	}

	private refreshCurrent(): void {
		if (this.currentFile && this.app.vault.getAbstractFileByPath(this.currentFile.path) !== this.currentFile) {
			this.currentFile = null;
		}
		if (this.viewScope === "current") this.render();
	}

	private buildToolbar(): void {
		const bar = this.contentEl.createDiv({ cls: "note-schema-toolbar" });
		const toggle = bar.createDiv({ cls: "note-schema-scope-toggle", attr: { role: "group", "aria-label": "Results scope" } });
		for (const scope of ["vault", "current"] as const) {
			const button = toggle.createEl("button", { text: scope === "current" ? "Current note" : "Vault" });
			button.addEventListener("click", () => this.setScope(scope));
			this.scopeButtons.set(scope, button);
		}
		const actions = bar.createDiv({ cls: "note-schema-actions" });
		this.refresh = this.iconButton(actions, "refresh-cw", "Validate vault", this.actions.onValidate);
		this.openSchema = this.iconButton(actions, "file-cog", "Open schema file", this.actions.onOpenSchema);

		this.summary = this.contentEl.createDiv({ cls: "note-schema-summary", attr: { role: "status" } });
		this.detail = this.contentEl.createDiv({ cls: "note-schema-detail" });
		this.search = this.contentEl.createEl("input", {
			cls: "note-schema-filter", type: "search", placeholder: "Filter by note path…",
			attr: { "aria-label": "Filter by note path" },
		});
		this.search.hidden = true;
		this.search.addEventListener("input", () => {
			this.limit = PAGE_SIZE;
			this.renderRows(this.service.getState());
		});
	}

	private iconButton(root: HTMLElement, icon: string, label: string, callback: () => void): HTMLButtonElement {
		const button = root.createEl("button", { cls: "clickable-icon", attr: { "aria-label": label, title: label } });
		setIcon(button, icon);
		button.addEventListener("click", () => {
			if (button.getAttribute("aria-disabled") !== "true") callback();
		});
		return button;
	}

	private render(): void {
		const state = this.service.getState();
		const model = this.service.getValidationSummary();
		for (const [scope, button] of this.scopeButtons) button.setAttr("aria-pressed", String(scope === this.viewScope));
		this.refresh.setAttr("aria-disabled", String(state.isRunning || model.status === "loading"));
		this.openSchema.disabled = !state.schemaFileExists;
		const showNotes = state.configStatus === "ready";
		this.paths = showNotes && this.viewScope === "vault" ? resultPaths(state) : [];
		if (this.viewScope !== "vault") this.search.hidden = true;
		else if (model.status !== "loading") this.search.hidden = !showNotes || (!this.paths.length && !this.search.value);
		this.renderStatus(state, model);
		this.renderRows(state);
	}

	private renderStatus(state: ValidationState, model: ValidationSummary): void {
		const isCurrent = this.viewScope === "current" && state.configStatus === "ready";
		let text = vaultStatus(model);
		if (isCurrent && model.status !== "config-error" && !state.isRunning) {
			const path = this.currentFile?.path;
			text = path ? noteStatusLabel(getNoteStatus(state, path), state.issuesByFile[path]?.length ?? 0) : "No current note";
		}
		if (this.summary.textContent !== text) this.summary.setText(text);
		let detail = "";
		if (state.scanProgress) {
			detail = `${state.scanProgress.completed} of ${state.scanProgress.total} notes scanned`;
		} else if (isCurrent) {
			const outcome = this.currentFile && state.noteOutcomes?.[this.currentFile.path];
			if (outcome?.checkedAt && ["valid", "invalid", "unmatched"].includes(outcome.kind)) {
				detail = `Checked ${new Date(outcome.checkedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
			}
		} else if (state.configStatus === "ready" && model.coverageKnown) {
			detail = `${model.checkedCount} of ${model.eligibleCount} notes checked`;
		}
		this.detail.setText(detail);
		this.detail.hidden = !detail;
	}

	private renderRows(state: ValidationState): void {
		const focused = this.body.ownerDocument.activeElement;
		const key = focused && this.body.contains(focused) ? focused.getAttribute("data-focus-key") : null;
		this.body.empty();
		this.renderContent(state);
		if (key) {
			this.body.querySelector<HTMLElement>(`[data-focus-key="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
		}
	}

	private renderContent(state: ValidationState): void {
		if (state.configStatus === "loading") return;
		if (state.configStatus === "missing") {
			this.hint("Create a schema file to start checking notes.");
			const create = this.body.createEl("button", { text: "Create example schema", cls: "mod-cta" });
			create.dataset.focusKey = "create";
			create.addEventListener("click", this.actions.onCreateExample);
			return;
		}
		if (state.configIssues.length) {
			const list = this.body.createEl("ul", { cls: "note-schema-config-error" });
			for (const issue of state.configIssues) {
				const item = list.createEl("li");
				if (issue.path) item.createEl("code", { text: issue.path });
				item.createSpan({ text: issue.message });
			}
		}
		if (state.configStatus === "empty") this.hint("Add a rule to the schema file to start checking notes.");
		if (state.configStatus !== "ready") return;
		if (this.viewScope === "current") {
			if (this.currentFile) renderNote(this.body, state, this.currentFile.path, this.openNote, state.isRunning || !!state.configIssues.length);
			else this.hint("Open a Markdown note to see its results.");
			return;
		}

		const query = this.search.value.trim().toLowerCase();
		const matches = query ? this.paths.filter((p) => p.toLowerCase().includes(query)) : this.paths;
		if (query && !matches.length) this.hint("No note paths match this filter.");
		for (const path of matches.slice(0, this.limit)) renderNote(this.body, state, path, this.openNote);
		if (matches.length > this.limit) {
			const more = this.body.createEl("button", { text: `Show ${Math.min(PAGE_SIZE, matches.length - this.limit)} more` });
			more.dataset.focusKey = "more";
			more.addEventListener("click", () => {
				const firstNew = matches[this.limit];
				this.limit += PAGE_SIZE;
				this.renderRows(state);
				this.body.querySelector<HTMLElement>(`[data-focus-key="${CSS.escape(JSON.stringify([firstNew]))}"]`)?.focus();
			});
		}
	}

	private hint(text: string): void {
		this.body.createEl("p", { cls: "note-schema-hint", text });
	}

	private openNote = (path: string): void => {
		const file = this.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile)) {
			new Notice(`File not found: ${path}`);
			return;
		}
		void this.app.workspace.getLeaf(false).openFile(file).catch((err: unknown) => {
			new Notice(`Could not open ${path}: ${err instanceof Error ? err.message : String(err)}`);
		});
	};
}
