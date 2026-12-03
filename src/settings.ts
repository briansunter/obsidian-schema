import { displaySettingsRows, type SettingsRow } from "./settingsRows";
import { type App, type ButtonComponent, Notice, PluginSettingTab, TFile } from "obsidian";
import { isVaultFilePath } from "./schema-file";
import type SchemaPlugin from "./main";
import { createExampleSchemaFile, openSchemaFile } from "./commands";

export interface SchemaPluginSettings {
	schemaPath: string;
	validateOnStartup: boolean;
	validateOnMetadataChange: boolean;
	showStatusBar: boolean;
}

export const DEFAULT_SETTINGS: SchemaPluginSettings = {
	schemaPath: "note-schema.json",
	validateOnStartup: true,
	validateOnMetadataChange: true,
	showStatusBar: true,
};

export function normalizeSchemaPath(raw: unknown): string {
	if (typeof raw !== "string") return DEFAULT_SETTINGS.schemaPath;
	let value = raw.trim();
	while (value.startsWith("/")) {
		value = value.slice(1);
	}
	value = value.trim();
	return value || DEFAULT_SETTINGS.schemaPath;
}

function coerceBoolean(value: unknown, fallback: boolean): boolean {
	return typeof value === "boolean" ? value : fallback;
}

/**
 * Runtime validation for persisted settings. Accepts unknown input (from
 * `loadData()`), normalizes `schemaPath` (trim, fallback to default, strip
 * leading "/") and coerces booleans (only accepts real booleans, else
 * default). Exported for `main.ts` use.
 */
export function parseSettings(raw: unknown): SchemaPluginSettings {
	if (raw == null || typeof raw !== "object") {
		return { ...DEFAULT_SETTINGS };
	}
	const record = raw as Record<string, unknown>;
	return {
		schemaPath: normalizeSchemaPath(record["schemaPath"]),
		validateOnStartup: coerceBoolean(
			record["validateOnStartup"],
			DEFAULT_SETTINGS.validateOnStartup,
		),
		validateOnMetadataChange: coerceBoolean(
			record["validateOnMetadataChange"],
			DEFAULT_SETTINGS.validateOnMetadataChange,
		),
		showStatusBar: coerceBoolean(
			record["showStatusBar"],
			DEFAULT_SETTINGS.showStatusBar,
		),
	};
}

/**
 * Applies a saved configuration change (e.g. a new schema path) without
 * depending on the settings panel lifecycle. Re-exported here for
 * convenience; see `./reload-coordinator`.
 */
export { ConfigReloadCoordinator } from "./reload-coordinator";

export class SchemaSettingTab extends PluginSettingTab {
	plugin: SchemaPlugin;

	constructor(app: App, plugin: SchemaPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	hide(): void {
		// A saved path change must converge even when the panel closes
		// before the debounce fires — flush, don't drop, the model update.
		this.plugin.flushConfigReload();
		super.hide();
	}

	display(): void {
		displaySettingsRows(this.containerEl, this.getSettingDefinitions());
	}

	getSettingDefinitions(): SettingsRow[] {
		const rows: SettingsRow[] = [];

		let openBtn: ButtonComponent | null = null;
		let createBtn: ButtonComponent | null = null;

		const updateFileButtons = (path: string) => {
			const schemaFile = this.app.vault.getAbstractFileByPath(path);
			const exists = schemaFile instanceof TFile;
			openBtn?.setDisabled(!exists);
			createBtn?.setDisabled(!!schemaFile || !isVaultFilePath(path));
		};

		rows.push({
			name: "Schema file path",
			desc: "Path within the vault to the rules file.",
			render: (setting) => {
				setting.addText((text) =>
						text
							.setPlaceholder("Path to schema file")
							.setValue(this.plugin.settings.schemaPath)
							.onChange(async (value) => {
								this.plugin.settings.schemaPath = normalizeSchemaPath(value);
								await this.plugin.saveSettings();
								updateFileButtons(this.plugin.settings.schemaPath);
								// Owned by the plugin, not the panel: rapid keystrokes
								// debounce, and hide() flushes a saved change.
								this.plugin.requestConfigReload();
							}),
					);
			},
		});

		rows.push({
			name: "Validate on startup",
			desc: "Validate every note in the vault on startup.",
			render: (setting) => {
				setting.addToggle((toggle) =>
						toggle
							.setValue(this.plugin.settings.validateOnStartup)
							.onChange(async (value) => {
								this.plugin.settings.validateOnStartup = value;
								await this.plugin.saveSettings();
							}),
					);
			},
		});

		rows.push({
			name: "Validate on metadata change",
			desc: "Re-validate a note when its frontmatter or tags change.",
			render: (setting) => {
				setting.addToggle((toggle) =>
						toggle
							.setValue(this.plugin.settings.validateOnMetadataChange)
							.onChange(async (value) => {
								this.plugin.settings.validateOnMetadataChange = value;
								await this.plugin.saveSettings();
							}),
					);
			},
		});

		rows.push({
			name: "Show status bar",
			desc: "Display the issue count in the status bar (desktop only).",
			render: (setting) => {
				setting.addToggle((toggle) =>
						toggle
							.setValue(this.plugin.settings.showStatusBar)
							.onChange(async (value) => {
								this.plugin.settings.showStatusBar = value;
								await this.plugin.saveSettings();
								this.plugin.refreshStatusBar();
							}),
					);
			},
		});

		rows.push({
			name: "Schema file",
			desc: "Open or create the schema rules file.",
			render: (setting) => {
				setting.addButton((btn) => {
						openBtn = btn;
						btn
							.setButtonText("Open schema file")
							.onClick(() =>
								openSchemaFile({
									plugin: this.plugin,
								}),
							);
					})
					.addButton((btn) => {
						createBtn = btn;
						btn
							.setButtonText("Create example schema")
							.onClick(async () => {
								await createExampleSchemaFile({
									plugin: this.plugin,
								});
								if (typeof this.update === "function") this.update();
								else this.display();
							});
					});
				updateFileButtons(this.plugin.settings.schemaPath);
			},
		});


		rows.push({
			name: "Validate now",
			desc: "Reload the schema file and validate every note.",
			render: (setting) => {
				setting.addButton((btn) =>
						btn
							.setButtonText("Validate vault")
							.setCta()
							.onClick(() => {
								this.plugin.service
									.refresh()
									.catch((err: unknown) => {
										const msg =
											err instanceof Error ? err.message : String(err);
										new Notice(`Validation failed: ${msg}`);
									});
							}),
					);
			},
		});
		return rows;
	}
}
