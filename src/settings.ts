import {App, PluginSettingTab, Setting, TFile, debounce} from "obsidian";
import type SchemaPlugin from "./main";
import {createExampleSchemaFile, openSchemaFile} from "./commands";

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

export class SchemaSettingTab extends PluginSettingTab {
	plugin: SchemaPlugin;

	constructor(app: App, plugin: SchemaPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const {containerEl} = this;
		containerEl.empty();

		// debounce the expensive reload+validate so rapid keystrokes don't trigger repeated full-vault scans
		const debouncedReloadAndValidate = debounce(async () => {
			await this.plugin.service.reloadConfig();
			await this.plugin.service.validateVault();
		}, 600, true);

		new Setting(containerEl)
			.setName("Schema file path")
			.setDesc("Path within the vault to the rules file.")
			.addText((text) =>
				text
					.setPlaceholder("Path to schema file")
					.setValue(this.plugin.settings.schemaPath)
					.onChange(async (value) => {
						this.plugin.settings.schemaPath = value.trim() || "note-schema.json";
						await this.plugin.saveSettings();
						debouncedReloadAndValidate();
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

		const schemaFile = this.app.vault.getAbstractFileByPath(this.plugin.settings.schemaPath);
		const exists = schemaFile instanceof TFile;

		new Setting(containerEl)
			.setName("Schema file")
			.setDesc("Open or create the schema rules file.")
			.addButton((btn) =>
				btn
					.setButtonText("Open schema file")
					.setDisabled(!exists)
					.onClick(() =>
						openSchemaFile({
							plugin: this.plugin,
							service: this.plugin.service,
							getSchemaPath: () => this.plugin.settings.schemaPath,
						}),
					),
			)
			.addButton((btn) =>
				btn
					.setButtonText("Create example schema")
					.setDisabled(exists)
					.onClick(async () => {
						await createExampleSchemaFile({
							plugin: this.plugin,
							service: this.plugin.service,
							getSchemaPath: () => this.plugin.settings.schemaPath,
						});
						this.display();
					}),
			);

		new Setting(containerEl)
			.setName("Validate now")
			.setDesc("Reload the schema file and validate every note.")
			.addButton((btn) =>
				btn
					.setButtonText("Validate vault")
					.setCta()
					.onClick(async () => {
						await this.plugin.service.reloadConfig();
						await this.plugin.service.validateVault();
					}),
			);
	}
}
