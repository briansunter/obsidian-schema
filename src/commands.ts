import {
	MarkdownView,
	Notice,
	type Plugin,
	TFile,
	type WorkspaceLeaf,
} from "obsidian";
import { createExampleFile } from "./schema-file";
import type SchemaPlugin from "./main";
import type { ResultsScope } from "./views/results-model";
import { SchemaResultsView, SCHEMA_RESULTS_VIEW_TYPE } from "./views/schema-results-view";

export interface CommandDeps {
	plugin: SchemaPlugin;
}

function reportCommandError(what: string, err: unknown): void {
	const msg = err instanceof Error ? err.message : String(err);
	console.error(`note-schema: ${what} failed: ${msg}`);
	new Notice(`${what} failed: ${msg}`);
}

export async function activateResultsView(plugin: Plugin, scope?: ResultsScope, file?: TFile): Promise<void> {
	const { workspace } = plugin.app;
	let leaf: WorkspaceLeaf | null =
		workspace.getLeavesOfType(SCHEMA_RESULTS_VIEW_TYPE)[0] ?? null;
	if (!leaf) {
		leaf = workspace.getRightLeaf(false);
		if (!leaf) return;
		await leaf.setViewState({ type: SCHEMA_RESULTS_VIEW_TYPE, active: true });
	}
	await workspace.revealLeaf(leaf);
	if (scope && leaf.view instanceof SchemaResultsView) leaf.view.setScope(scope, file);
}

export async function openSchemaFile(deps: CommandDeps): Promise<void> {
	const path = deps.plugin.settings.schemaPath;
	const file = deps.plugin.app.vault.getAbstractFileByPath(path);
	if (!(file instanceof TFile)) {
		new Notice(
			`Schema file not found at "${path}". Use "Create example schema file" to start.`,
		);
		return;
	}
	try {
		await deps.plugin.app.workspace.getLeaf(false).openFile(file);
	} catch (err) {
		reportCommandError("Open schema file", err);
	}
}

export async function createExampleSchemaFile(
	deps: CommandDeps,
): Promise<void> {
	const path = deps.plugin.settings.schemaPath;
	const existing = deps.plugin.app.vault.getAbstractFileByPath(path);
	if (existing instanceof TFile) {
		new Notice(`Schema file already exists at "${path}".`);
		try {
			await deps.plugin.app.workspace.getLeaf(false).openFile(existing);
		} catch (err) {
			reportCommandError("Open schema file", err);
		}
		return;
	}
	try {
		const file = await createExampleFile(deps.plugin.app.vault, path);
		await deps.plugin.service.refresh();
		if (file instanceof TFile) {
			await deps.plugin.app.workspace.getLeaf(false).openFile(file);
		}
	} catch (err) {
		const msg = err instanceof Error ? err.message : String(err);
		console.error(`note-schema: Create example schema file failed: ${msg}`);
		new Notice(`Could not create schema file: ${msg}`);
	}
}

export function registerCommands(deps: CommandDeps): void {
	const { plugin } = deps;
	const service = plugin.service;

	plugin.addCommand({
		id: "open-schema-results",
		name: "Open schema results",
		callback: () => {
			activateResultsView(plugin).catch((err) =>
				reportCommandError("Open schema results", err),
			);
		},
	});

	plugin.addCommand({
		id: "validate-vault",
		name: "Validate vault",
		callback: async () => {
			try {
				await service.refresh();
				await activateResultsView(plugin, "vault");
			} catch (err) {
				reportCommandError("Validate vault", err);
			}
		},
	});

	plugin.addCommand({
		id: "open-schema-file",
		name: "Open schema file",
		callback: () => {
			openSchemaFile(deps).catch((err) =>
				reportCommandError("Open schema file", err),
			);
		},
	});

	plugin.addCommand({
		id: "create-example-schema-file",
		name: "Create example schema file",
		callback: () => {
			createExampleSchemaFile(deps).catch((err) =>
				reportCommandError("Create example schema file", err),
			);
		},
	});

	plugin.addCommand({
		id: "validate-current-note",
		name: "Validate current note",
		checkCallback: (checking) => {
			const view = plugin.app.workspace.getActiveViewOfType(MarkdownView);
			const file = view?.file;
			if (!(file instanceof TFile) || file.extension !== "md") return false;
			if (checking) return true;
			if (file.path === plugin.settings.schemaPath) {
				new Notice("Schema file itself is not validated");
				return true;
			}
			void (async () => {
				try {
					if (!service.hasUsableConfig()) await service.reloadConfig();
					if (!service.hasUsableConfig()) {
						new Notice(
							"No usable schema config found — check the results view for details.",
						);
					} else {
						// Re-resolve after the await: the note may have been
						// deleted or replaced while configuration loaded (C03).
						const current =
							plugin.app.vault.getAbstractFileByPath(file.path);
						if (current !== file) {
							new Notice(
								"The note changed before validation could run — nothing was validated.",
							);
						} else {
							service.validateFile(file);
						}
					}
					await activateResultsView(plugin, "current", file);
				} catch (err) {
					reportCommandError("Validate current note", err);
				}
			})();
			return true;
		},
	});
}
