import { Setting, type SettingDefinitionRender } from "obsidian";

// Obsidian 1.13+ indexes and renders these rows directly. Older versions use display().
export type SettingsRow = Omit<SettingDefinitionRender, "render"> & { render: (setting: Setting) => void };

export function displaySettingsRows(container: HTMLElement, rows: SettingsRow[]): void {
	container.empty();
	for (const row of rows) {
		const setting = new Setting(container).setName(row.name);
		if (row.desc) setting.setDesc(row.desc);
		row.render(setting);
	}
}
