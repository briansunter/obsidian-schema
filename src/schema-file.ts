import { TFile, type Vault } from "obsidian";
import { compileConfigFromText, EXAMPLE_SCHEMA_FILE_CONTENTS, type CompiledConfig } from "./schema-config";
import type { ValidationState } from "./types";

interface LoadedConfig extends CompiledConfig {
	configStatus: NonNullable<ValidationState["configStatus"]>;
	schemaFileExists: boolean;
}

export function isVaultFilePath(path: string): boolean {
	return !/^[A-Za-z]:/.test(path) && !path.includes("\\") &&
		path.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

function checkPath(path: string): void {
	if (!isVaultFilePath(path)) throw new Error("Enter a file path relative to the vault.");
}

export async function loadVaultConfig(vault: Pick<Vault, "getAbstractFileByPath" | "read">, path: string): Promise<LoadedConfig> {
	let schemaFileExists = false;
	try {
		checkPath(path);
		const file = vault.getAbstractFileByPath(path);
		if (!file) {
			return { configStatus: "missing", schemaFileExists, configLoaded: false, configIssues: [], compiledRules: [] };
		}
		if (!(file instanceof TFile)) throw new Error("The configured path is a folder.");
		schemaFileExists = true;
		const result = compileConfigFromText(await vault.read(file));
		const configStatus = result.compiledRules.length ? "ready" : result.configIssues.length ? "invalid" : "empty";
		return { ...result, configStatus, schemaFileExists };
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return {
			configStatus: "error", configLoaded: false, schemaFileExists, compiledRules: [],
			configIssues: [{ path, message: `Could not read schema file at "${path}": ${message}` }],
		};
	}
}

export async function createExampleFile(vault: Pick<Vault, "getAbstractFileByPath" | "createFolder" | "create">, path: string): Promise<TFile> {
	checkPath(path);
	const parent = path.split("/").slice(0, -1).join("/");
	if (parent && !vault.getAbstractFileByPath(parent)) {
		try {
			await vault.createFolder(parent);
		} catch (error) {
			// A folder created concurrently also satisfies this operation.
			if (!vault.getAbstractFileByPath(parent)) throw error;
		}
	}
	return vault.create(path, EXAMPLE_SCHEMA_FILE_CONTENTS);
}
