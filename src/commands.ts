import {MarkdownView, Notice, Plugin, TFile, WorkspaceLeaf} from "obsidian";
import {EXAMPLE_SCHEMA_FILE_CONTENTS} from "./schema-config";
import type {ValidationService} from "./validation-service";
import {SCHEMA_RESULTS_VIEW_TYPE} from "./views/schema-results-view";

export interface CommandDeps {
	plugin: Plugin;
	service: ValidationService;
	getSchemaPath: () => string;
}

export async function activateResultsView(plugin: Plugin): Promise<void> {
	const {workspace} = plugin.app;
	let leaf: WorkspaceLeaf | null = workspace.getLeavesOfType(SCHEMA_RESULTS_VIEW_TYPE)[0] ?? null;
	if (!leaf) {
		leaf = workspace.getRightLeaf(false);
		if (!leaf) return;
		await leaf.setViewState({type: SCHEMA_RESULTS_VIEW_TYPE, active: true});
	}
	await workspace.revealLeaf(leaf);
}

export async function openSchemaFile(deps: CommandDeps): Promise<void> {
	const path = deps.getSchemaPath();
	const file = deps.plugin.app.vault.getAbstractFileByPath(path);
	if (!(file instanceof TFile)) {
		new Notice(`Schema file not found at "${path}". Use "Create example schema file" to start.`);
		return;
	}
	await deps.plugin.app.workspace.getLeaf(false).openFile(file);
}

export async function createExampleSchemaFile(deps: CommandDeps): Promise<void> {
	const path = deps.getSchemaPath();
	const existing = deps.plugin.app.vault.getAbstractFileByPath(path);
	if (existing instanceof TFile) {
		new Notice(`Schema file already exists at "${path}".`);
		await deps.plugin.app.workspace.getLeaf(false).openFile(existing);
		return;
	}
	try {
		const file = await deps.plugin.app.vault.create(path, EXAMPLE_SCHEMA_FILE_CONTENTS);
		await deps.service.reloadConfig();
		await deps.service.validateVault();
		if (file instanceof TFile) {
			await deps.plugin.app.workspace.getLeaf(false).openFile(file);
		}
	} catch (err) {
		const msg = err instanceof Error ? err.message : String(err);
		new Notice(`Could not create schema file: ${msg}`);
	}
}

export function registerCommands(deps: CommandDeps): void {
	const {plugin, service} = deps;

	plugin.addCommand({
		id: "open-schema-results",
		name: "Open schema results",
		callback: () => void activateResultsView(plugin),
	});

	plugin.addCommand({
		id: "validate-vault",
		name: "Validate vault",
		callback: async () => {
			await service.reloadConfig();
			await service.validateVault();
			void activateResultsView(plugin);
		},
	});

	plugin.addCommand({
		id: "open-schema-file",
		name: "Open schema file",
		callback: () => void openSchemaFile(deps),
	});

	plugin.addCommand({
		id: "create-example-schema-file",
		name: "Create example schema file",
		callback: () => void createExampleSchemaFile(deps),
	});

	plugin.addCommand({
		id: "validate-current-note",
		name: "Validate current note",
		checkCallback: (checking) => {
			const view = plugin.app.workspace.getActiveViewOfType(MarkdownView);
			const file = view?.file;
			if (!(file instanceof TFile) || file.extension !== "md") return false;
			if (checking) return true;
			void (async () => {
				if (!service.hasUsableConfig()) await service.reloadConfig();
				if (!service.hasUsableConfig()) {
					new Notice(
						"No usable schema config found — check the results view for details.",
					);
				} else {
					service.validateFile(file);
				}
				void activateResultsView(plugin);
			})();
			return true;
		},
	});
}
