import { type App, type ButtonComponent, Notice, PluginSettingTab, Setting, TFile } from "obsidian";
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
		const { containerEl } = this;
		containerEl.empty();

		let openBtn: ButtonComponent | null = null;
		let createBtn: ButtonComponent | null = null;

		const updateFileButtons = (path: string) => {
			const schemaFile = this.app.vault.getAbstractFileByPath(path);
			const exists = schemaFile instanceof TFile;
			openBtn?.setDisabled(!exists);
			createBtn?.setDisabled(exists);
		};

		new Setting(containerEl)
			.setName("Schema file path")
			.setDesc("Path within the vault to the rules file.")
			.addText((text) =>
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

		new Setting(containerEl)
			.setName("Validate on startup")
			.setDesc("Validate every note in the vault on startup.")
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.validateOnStartup)
					.onChange(async (value) => {
						this.plugin.settings.validateOnStartup = value;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("Validate on metadata change")
			.setDesc("Re-validate a note when its frontmatter or tags change.")
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.validateOnMetadataChange)
					.onChange(async (value) => {
						this.plugin.settings.validateOnMetadataChange = value;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("Show status bar")
			.setDesc("Display the issue count in the status bar (desktop only).")
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.showStatusBar)
					.onChange(async (value) => {
						this.plugin.settings.showStatusBar = value;
						await this.plugin.saveSettings();
						this.plugin.refreshStatusBar();
					}),
			);

		const schemaFile = this.app.vault.getAbstractFileByPath(
			this.plugin.settings.schemaPath,
		);
		const exists = schemaFile instanceof TFile;

		new Setting(containerEl)
			.setName("Schema file")
			.setDesc("Open or create the schema rules file.")
			.addButton((btn) => {
				openBtn = btn;
				btn
					.setButtonText("Open schema file")
					.setDisabled(!exists)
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
					.setDisabled(exists)
					.onClick(async () => {
						await createExampleSchemaFile({
							plugin: this.plugin,
						});
						this.display();
					});
			});

		new Setting(containerEl)
			.setName("Validate now")
			.setDesc("Reload the schema file and validate every note.")
			.addButton((btn) =>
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
	}
}
