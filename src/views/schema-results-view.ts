import { ItemView, Notice, TFile, setIcon, type WorkspaceLeaf } from "obsidian";
import type { ValidationService } from "../validation-service";
import type { ValidationState, ValidationSummary } from "../types";
import { getNoteStatus, noteStatusLabel, vaultStatus, type ResultsScope } from "./results-model";
import { renderNote } from "./result-rows";
import { VaultFilters } from "./vault-filters";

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
	private progress!: HTMLProgressElement;
	private checkNote!: HTMLButtonElement;
	private filters!: VaultFilters;
	private body!: HTMLElement;
	private refresh!: HTMLButtonElement;
	private openSchema!: HTMLButtonElement;

	constructor(leaf: WorkspaceLeaf, private readonly service: ValidationService, private readonly actions: Actions) {
		super(leaf);
	}

	getViewType(): string { return SCHEMA_RESULTS_VIEW_TYPE; }
	getDisplayText(): string { return "Schema results"; }
	getIcon(): string { return "check-circle"; }

	setScope(scope: ResultsScope, file?: TFile): void {
		this.viewScope = scope;
		if (file) this.currentFile = this.service.isEligibleFile(file) &&
			this.app.vault.getAbstractFileByPath(file.path) === file ? file : null;
		if (this.body) {
			this.render();
			this.body.scrollTop = 0;
		}
	}

	async onOpen(): Promise<void> {
		const active = this.app.workspace.getActiveFile();
		if (active) this.currentFile = this.service.isEligibleFile(active) ? active : null;
		this.contentEl.empty();
		this.contentEl.addClass("note-schema-view");
		this.buildToolbar();
		this.body = this.contentEl.createDiv({ cls: "note-schema-results" });
		this.render();
		this.unsubscribe = this.service.subscribe((change) => {
			if (change === "progress") this.renderProgress(this.service.getState());
			else this.render();
		});
		const rememberNote = (file: TFile | null) => {
			// Focusing the sidebar itself can briefly leave no active file.
			if (!file) return;
			const note = this.service.isEligibleFile(file) ? file : null;
			if (note === this.currentFile) return;
			this.currentFile = note;
			if (this.viewScope === "current") {
				this.render();
				this.body.scrollTop = 0;
			}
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
		if (this.currentFile && (!this.service.isEligibleFile(this.currentFile) ||
			this.app.vault.getAbstractFileByPath(this.currentFile.path) !== this.currentFile)) {
			this.currentFile = null;
		}
		if (this.viewScope === "current") this.render();
	}

	private buildToolbar(): void {
		const bar = this.contentEl.createDiv({ cls: "note-schema-toolbar" });
		const toggle = bar.createDiv({ cls: "note-schema-scope-toggle", attr: { role: "group", "aria-label": "Results scope" } });
		for (const scope of ["vault", "current"] as const) {
			const button = toggle.createEl("button", { text: scope === "current" ? "Current note" : "Vault" });
			this.registerDomEvent(button, "click", () => this.setScope(scope));
			this.scopeButtons.set(scope, button);
		}
		const actions = bar.createDiv({ cls: "note-schema-actions" });
		this.refresh = this.iconButton(actions, "refresh-cw", "Validate vault", this.actions.onValidate);
		this.openSchema = this.iconButton(actions, "file-cog", "Open schema file", this.actions.onOpenSchema);

		const status = this.contentEl.createDiv({ cls: "note-schema-status-row" });
		const labels = status.createDiv();
		this.summary = labels.createDiv({ cls: "note-schema-summary", attr: { role: "status" } });
		this.detail = labels.createDiv({ cls: "note-schema-detail" });
		this.checkNote = status.createEl("button", { text: "Check note", attr: { title: "Validate current note" } });
		this.registerDomEvent(this.checkNote, "click", () => {
			const file = this.currentFile;
			if (file && this.service.isEligibleFile(file) && !this.service.getState().isRunning) {
				this.service.validateFile(file);
			}
		});
		this.progress = this.contentEl.createEl("progress", { attr: { "aria-label": "Vault scan progress" } });
		this.filters = new VaultFilters(this, this.contentEl, () => {
			this.limit = PAGE_SIZE;
			this.renderRows(this.service.getState());
			this.body.scrollTop = 0;
		}, () => this.body.querySelector<HTMLElement>(".note-schema-file-header")?.focus());
	}

	private iconButton(root: HTMLElement, icon: string, label: string, callback: () => void): HTMLButtonElement {
		const button = root.createEl("button", { cls: "clickable-icon", attr: { "aria-label": label, title: label } });
		setIcon(button, icon);
		this.registerDomEvent(button, "click", () => {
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
		this.checkNote.hidden = this.viewScope !== "current" || state.configStatus !== "ready" ||
			!this.currentFile || !this.service.isEligibleFile(this.currentFile);
		this.checkNote.disabled = state.isRunning;
		this.filters.update(state, this.viewScope === "vault");
		this.renderStatus(state, model);
		this.renderRows(state);
	}

	private renderProgress(state: ValidationState): void {
		this.progress.hidden = !state.scanProgress;
		if (!state.scanProgress) return;
		const { completed, total } = state.scanProgress;
		this.progress.max = Math.max(total, 1);
		this.progress.value = completed;
		this.detail.setText(`${completed} of ${total} notes scanned`);
		this.detail.hidden = false;
	}

	private renderStatus(state: ValidationState, model: ValidationSummary): void {
		const isCurrent = this.viewScope === "current" && state.configStatus === "ready";
		let text = vaultStatus(model);
		if (isCurrent && model.status !== "config-error" && !state.isRunning) {
			const path = this.currentFile?.path;
			text = path ? noteStatusLabel(getNoteStatus(state, path), state.issuesByFile[path]?.length ?? 0) : "No current note";
		}
		if (this.summary.textContent !== text) this.summary.setText(text);
		this.renderProgress(state);
		if (state.scanProgress) return;
		let detail = "";
		if (isCurrent) {
			const outcome = this.currentFile && state.noteOutcomes?.[this.currentFile.path];
			if (outcome?.checkedAt && outcome.configGeneration === state.configGeneration &&
				["valid", "invalid", "unmatched"].includes(outcome.kind)) {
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
		const scrollTop = this.body.scrollTop;
		this.body.empty();
		this.renderContent(state);
		this.body.scrollTop = scrollTop;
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
			if (this.currentFile) {
				renderNote(this.body, state, this.currentFile.path, this.openNote, {
					showStatus: state.isRunning || !!state.configIssues.length,
					matchedRules: this.service.getMatchedRuleNames(this.currentFile.path),
				});
			} else this.hint("Open a Markdown note to see its results.");
			return;
		}

		const matches = this.filters.results(state);
		for (const { path, issues } of matches.slice(0, this.limit)) {
			renderNote(this.body, state, path, this.openNote, { issues });
		}
		if (matches.length > this.limit) {
			const more = this.body.createEl("button", { text: `Show ${Math.min(PAGE_SIZE, matches.length - this.limit)} more` });
			more.dataset.focusKey = "more";
			more.addEventListener("click", () => {
				const firstNew = matches[this.limit]?.path;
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
