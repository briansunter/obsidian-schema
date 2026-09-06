import {
	type Debouncer,
	Platform,
	Plugin,
	type TAbstractFile,
	TFile,
	debounce,
} from "obsidian";
import {
	parseSettings,
	type SchemaPluginSettings,
	SchemaSettingTab,
} from "./settings";
import { ConfigReloadCoordinator } from "./reload-coordinator";
import { ValidationService } from "./validation-service";
import {
	SCHEMA_RESULTS_VIEW_TYPE,
	SchemaResultsView,
} from "./views/schema-results-view";
import {
	activateResultsView,
	createExampleSchemaFile,
	openSchemaFile,
	registerCommands,
} from "./commands";

/** True when `path` is the folder itself or lives inside it (boundary-aware). */
export function isSameOrDescendant(path: string, folder: string): boolean {
	return path === folder || path.startsWith(`${folder}/`);
}

/** Central eligibility check: only markdown notes other than the schema file. */
export function isEligibleNote(
	path: string,
	schemaPath: string,
	extension: string,
): boolean {
	return extension === "md" && path !== schemaPath;
}

export default class SchemaPlugin extends Plugin {
	settings!: SchemaPluginSettings;
	service!: ValidationService;
	private statusBarEl: HTMLElement | null = null;
	private fileValidators = new Map<string, Debouncer<[TFile], void>>();
	private debouncedReload: Debouncer<[], void> | null = null;
	private unsubscribeStatusBar: (() => void) | null = null;
	/**
	 * Applies saved schema-path changes. Owned by the plugin — not the
	 * settings panel — so closing settings cannot cancel a required reload.
	 */
	private readonly configReload = new ConfigReloadCoordinator(() => {
		this.reloadAndValidate("schema path changed");
	}, 600);

	/** Debounced; rapid path keystrokes collapse into one reload. */
	requestConfigReload(): void {
		this.configReload.request();
	}

	/** Apply a pending saved-path reload now (settings hide). */
	flushConfigReload(): void {
		this.configReload.flush();
	}

	async onload() {
		await this.loadSettings();

		this.service = new ValidationService(
			this.app,
			() => this.settings.schemaPath,
		);

		this.registerView(
			SCHEMA_RESULTS_VIEW_TYPE,
			(leaf) =>
				new SchemaResultsView(leaf, this.service, {
					onValidate: () => {
						this.service
							.refresh()
							.catch((err) =>
								console.error("note-schema: refresh failed", err),
							);
					},
					onOpenSchema: () => {
						openSchemaFile({ plugin: this }).catch((err) =>
							console.error("note-schema: open schema file failed", err),
						);
					},
					onCreateExample: () => {
						createExampleSchemaFile({ plugin: this }).catch((err) =>
							console.error("note-schema: create example schema failed", err),
						);
					},
				}),
		);

		registerCommands({ plugin: this });

		this.addSettingTab(new SchemaSettingTab(this.app, this));

		this.refreshStatusBar();
		this.unsubscribeStatusBar = this.service.subscribe(() =>
			this.updateStatusBar(),
		);

		this.registerVaultListeners();

		this.app.workspace.onLayoutReady(() => {
			void (async () => {
				try {
					await this.service.reloadConfig();
					if (this.settings.validateOnStartup) {
						await this.service.validateVault();
					}
				} catch (err) {
					console.error("note-schema: startup validation failed", err);
				}
			})();
		});
	}

	onunload() {
		this.disposeFileValidators();
		this.debouncedReload?.cancel();
		this.debouncedReload = null;
		this.configReload.cancel();
		this.unsubscribeStatusBar?.();
		this.unsubscribeStatusBar = null;
		if (this.service) {
			const svc = this.service as unknown as { dispose?: unknown };
			if (typeof svc.dispose === "function") {
				try {
					(svc.dispose as () => void)();
				} catch (err) {
					console.error("note-schema: service dispose failed", err);
				}
			}
		}
		this.statusBarEl = null;
	}

	async loadSettings() {
		this.settings = parseSettings(await this.loadData());
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}

	refreshStatusBar(): void {
		if (this.settings.showStatusBar && !Platform.isMobile) {
			if (!this.statusBarEl) {
				this.statusBarEl = this.addStatusBarItem();
				this.statusBarEl.addClass("note-schema-status");
				this.statusBarEl.setAttr("role", "button");
				this.statusBarEl.setAttr("tabindex", "0");
				this.statusBarEl.addEventListener("click", () => {
					activateResultsView(this).catch((err) =>
						console.error("note-schema: open results view failed", err),
					);
				});
				this.statusBarEl.addEventListener("keydown", (event) => {
					if (event.key === "Enter" || event.key === " ") {
						event.preventDefault();
						activateResultsView(this).catch((err) =>
							console.error("note-schema: open results view failed", err),
						);
					}
				});
			}
			this.updateStatusBar();
		} else if (this.statusBarEl) {
			this.statusBarEl.detach();
			this.statusBarEl = null;
		}
	}

	private updateStatusBar(): void {
		if (!this.statusBarEl) return;
		const summary = this.service.getValidationSummary();
		switch (summary.status) {
			case "validating":
				this.statusBarEl.setText("Schemas: validating…");
				return;
			case "config-error":
				this.statusBarEl.setText("Schemas: config error");
				return;
			case "setup":
				this.statusBarEl.setText("Schemas: no schema file");
				return;
			case "empty":
				this.statusBarEl.setText("Schemas: no rules");
				return;
			case "not-validated":
				this.statusBarEl.setText("Schemas: not validated");
				return;
			case "failed":
				this.statusBarEl.setText(
					`Schemas: validation failed (${summary.issueCount} ${summary.issueCount === 1 ? "issue" : "issues"})`,
				);
				return;
			case "stale":
				this.statusBarEl.setText(
					`Schemas: stale — revalidate (${summary.issueCount} ${summary.issueCount === 1 ? "issue" : "issues"})`,
				);
				return;
			case "partial":
			case "issues":
			case "clean": {
				const count = summary.issueCount;
				let text = `Schemas: ${count} ${count === 1 ? "issue" : "issues"}`;
				if (summary.pendingCount > 0) text += ` · ${summary.pendingCount} waiting`;
				if (summary.errorCount > 0) {
					text += ` · ${summary.errorCount} error${summary.errorCount === 1 ? "" : "s"}`;
				}
				if (summary.status === "partial" && summary.pendingCount === 0 && summary.errorCount === 0) {
					text += " · partial";
				}
				this.statusBarEl.setText(text);
				return;
			}
		}
	}

	/**
	 * Ordinary note change (metadata/contents/create). Lifecycle observation
	 * always runs so the service recognizes creations and restorations;
	 * completing already requested pending validation always runs; starting
	 * new automatic validation respects the user's setting.
	 */
	private handleNoteEvent(file: TFile): void {
		if (file.path === this.settings.schemaPath) return;
		if (!isEligibleNote(file.path, this.settings.schemaPath, file.extension)) {
			return;
		}
		this.service.noteObserved(file);
		const pending = this.service.getState().pendingFiles ?? [];
		if (pending.includes(file.path)) {
			try {
				this.service.retryPendingFile(file);
			} catch (err) {
				console.error("note-schema: retryPendingFile failed", err);
			}
			return;
		}
		if (!this.settings.validateOnMetadataChange) return;
		this.getValidator(file.path)(file);
	}

	private reloadAndValidate(reason: string): void {
		this.service
			.refresh()
			.catch((err) =>
				console.error(`note-schema: refresh failed (${reason})`, err),
			);
	}

	private getValidator(path: string): Debouncer<[TFile], void> {
		let d = this.fileValidators.get(path);
		if (!d) {
			d = debounce(
				(file: TFile) => {
					this.fileValidators.delete(file.path);
					if (
						!isEligibleNote(
							file.path,
							this.settings.schemaPath,
							file.extension,
						)
					) {
						return;
					}
					try {
						this.service.validateFile(file);
					} catch (err) {
						console.error("note-schema: validateFile failed", err);
					}
				},
				300,
				true,
			);
			this.fileValidators.set(path, d);
		}
		return d;
	}

	private cancelValidator(path: string): void {
		const d = this.fileValidators.get(path);
		if (d) {
			d.cancel();
			this.fileValidators.delete(path);
		}
	}

	private cancelDescendantValidators(folder: string): void {
		for (const key of [...this.fileValidators.keys()]) {
			if (isSameOrDescendant(key, folder)) {
				this.fileValidators.get(key)?.cancel();
				this.fileValidators.delete(key);
			}
		}
	}

	private removeDescendantIssues(folder: string): void {
		this.service.removeFolder(folder);
	}

	private disposeFileValidators(): void {
		for (const d of this.fileValidators.values()) {
			d.cancel();
		}
		this.fileValidators.clear();
	}

	private registerVaultListeners(): void {
		// one debouncer per file path so rapid changes to different files are each handled
		this.debouncedReload = debounce(
			() => {
				this.reloadAndValidate("schema change");
			},
			500,
			true,
		);
		const debouncedReload = this.debouncedReload;

		this.registerEvent(
			this.app.metadataCache.on("changed", (file) => {
				if (!(file instanceof TFile)) return;
				this.handleNoteEvent(file);
			}),
		);

		this.registerEvent(
			this.app.vault.on("modify", (file: TAbstractFile) => {
				if (!(file instanceof TFile)) return;
				if (file.path === this.settings.schemaPath) {
					debouncedReload();
					return;
				}
				this.handleNoteEvent(file);
			}),
		);

		this.registerEvent(
			this.app.vault.on("create", (file: TAbstractFile) => {
				// folder creates carry no content to validate
				if (!(file instanceof TFile)) return;
				if (file.path === this.settings.schemaPath) {
					debouncedReload();
					return;
				}
				this.handleNoteEvent(file);
			}),
		);

		this.registerEvent(
			this.app.vault.on("delete", (file: TAbstractFile) => {
				const schemaPath = this.settings.schemaPath;
				if (file instanceof TFile) {
					if (file.path === schemaPath) {
						this.reloadAndValidate("schema deleted");
						return;
					}
					this.cancelValidator(file.path);
					this.service.removeFile(file.path);
					return;
				}
				// folder delete: drop pending work and stale issues underneath it
				this.cancelDescendantValidators(file.path);
				this.removeDescendantIssues(file.path);
				this.service.removeFile(file.path);
				if (isSameOrDescendant(schemaPath, file.path)) {
					this.reloadAndValidate("schema folder deleted");
				}
			}),
		);

		this.registerEvent(
			this.app.vault.on("rename", (file: TAbstractFile, oldPath: string) => {
				const schemaPath = this.settings.schemaPath;
				const newPath = file.path;
				if (
					oldPath === schemaPath ||
					newPath === schemaPath ||
					isSameOrDescendant(schemaPath, oldPath) ||
					isSameOrDescendant(schemaPath, newPath)
				) {
					this.cancelValidator(oldPath);
					this.cancelDescendantValidators(oldPath);
					this.reloadAndValidate("schema moved");
					return;
				}
				if (file instanceof TFile) {
					this.cancelValidator(oldPath);
					if (isEligibleNote(newPath, schemaPath, file.extension)) {
						this.service.renameFile(oldPath, file);
					} else {
						this.service.removeFile(oldPath);
					}
					return;
				}
				// folder rename/move: descendant paths all changed, so drop pending
				// work, clear stale descendant issues, then converge with a full run
				this.cancelDescendantValidators(oldPath);
				this.removeDescendantIssues(oldPath);
				this.service.removeFile(oldPath);
				this.service
					.validateVault()
					.catch((err) =>
						console.error(
							"note-schema: validateVault failed (folder renamed)",
							err,
						),
					);
			}),
		);
	}
}
