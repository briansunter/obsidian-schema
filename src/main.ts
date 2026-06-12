import {Debouncer, Platform, Plugin, TAbstractFile, TFile, debounce} from "obsidian";
import {DEFAULT_SETTINGS, SchemaPluginSettings, SchemaSettingTab} from "./settings";
import {ValidationService} from "./validation-service";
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

export default class SchemaPlugin extends Plugin {
	settings!: SchemaPluginSettings;
	service!: ValidationService;
	private statusBarEl: HTMLElement | null = null;

	async onload() {
		await this.loadSettings();

		this.service = new ValidationService(this.app, () => this.settings.schemaPath);

		this.registerView(
			SCHEMA_RESULTS_VIEW_TYPE,
			(leaf) =>
				new SchemaResultsView(leaf, this.service, {
					onValidate: () => {
						void (async () => {
							await this.service.reloadConfig();
							await this.service.validateVault();
						})();
					},
					onOpenSchema: () =>
						void openSchemaFile({
							plugin: this,
							service: this.service,
							getSchemaPath: () => this.settings.schemaPath,
						}),
					onCreateExample: () =>
						void createExampleSchemaFile({
							plugin: this,
							service: this.service,
							getSchemaPath: () => this.settings.schemaPath,
						}),
				}),
		);

		registerCommands({
			plugin: this,
			service: this.service,
			getSchemaPath: () => this.settings.schemaPath,
		});

		this.addSettingTab(new SchemaSettingTab(this.app, this));

		this.refreshStatusBar();
		this.service.subscribe(() => this.updateStatusBar());

		this.registerVaultListeners();

		this.app.workspace.onLayoutReady(async () => {
			await this.service.reloadConfig();
			if (this.settings.validateOnStartup) {
				await this.service.validateVault();
			}
		});
	}

	onunload() {
		this.statusBarEl = null;
	}

	async loadSettings() {
		this.settings = Object.assign(
			{},
			DEFAULT_SETTINGS,
			(await this.loadData()) as Partial<SchemaPluginSettings>,
		);
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}

	refreshStatusBar(): void {
		if (this.settings.showStatusBar && !Platform.isMobile) {
			if (!this.statusBarEl) {
				this.statusBarEl = this.addStatusBarItem();
				this.statusBarEl.addClass("note-schema-status");
				this.statusBarEl.addEventListener("click", () => void activateResultsView(this));
			}
			this.updateStatusBar();
		} else if (this.statusBarEl) {
			this.statusBarEl.detach();
			this.statusBarEl = null;
		}
	}

	private updateStatusBar(): void {
		if (!this.statusBarEl) return;
		const state = this.service.getState();
		if (state.isRunning) {
			this.statusBarEl.setText("Schemas: validating…");
			return;
		}
		if (this.service.hasConfigErrors()) {
			this.statusBarEl.setText("Schemas: config error");
			return;
		}
		const count = this.service.totalIssueCount();
		this.statusBarEl.setText(`Schemas: ${count} ${count === 1 ? "issue" : "issues"}`);
	}

	private registerVaultListeners(): void {
		// one debouncer per file path so rapid changes to different files are each handled
		const fileValidators = new Map<string, Debouncer<[TFile], void>>();

		const getValidator = (path: string): Debouncer<[TFile], void> => {
			let d = fileValidators.get(path);
			if (!d) {
				d = debounce((file: TFile) => {
					fileValidators.delete(file.path);
					void this.service.validateFile(file);
				}, 300, true);
				fileValidators.set(path, d);
			}
			return d;
		};

		const cancelValidator = (path: string) => {
			fileValidators.get(path)?.cancel();
			fileValidators.delete(path);
		};

		const reloadAndValidate = async () => {
			await this.service.reloadConfig();
			await this.service.validateVault();
		};
		const debouncedReload = debounce(() => void reloadAndValidate(), 500, true);

		this.registerEvent(
			this.app.metadataCache.on("changed", (file) => {
				if (!this.settings.validateOnMetadataChange) return;
				if (!(file instanceof TFile) || file.extension !== "md") return;
				if (file.path === this.settings.schemaPath) return;
				getValidator(file.path)(file);
			}),
		);

		this.registerEvent(
			this.app.vault.on("modify", (file: TAbstractFile) => {
				if (!(file instanceof TFile)) return;
				if (file.path === this.settings.schemaPath) {
					debouncedReload();
				}
			}),
		);

		this.registerEvent(
			this.app.vault.on("delete", (file: TAbstractFile) => {
				if (file.path === this.settings.schemaPath) {
					void reloadAndValidate();
					return;
				}
				cancelValidator(file.path);
				this.service.removeFile(file.path);
			}),
		);

		this.registerEvent(
			this.app.vault.on("rename", (file: TAbstractFile, oldPath: string) => {
				if (oldPath === this.settings.schemaPath || file.path === this.settings.schemaPath) {
					void reloadAndValidate();
					return;
				}
				cancelValidator(oldPath);
				if (file instanceof TFile && file.extension === "md") {
					this.service.renameFile(oldPath, file);
				} else {
					this.service.removeFile(oldPath);
				}
			}),
		);
	}
}
