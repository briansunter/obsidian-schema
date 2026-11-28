import { expect, mock, test } from "bun:test";
import { TFile, TFolder } from "obsidian";
import { createExampleFile, loadVaultConfig } from "../schema-file";
import { EXAMPLE_SCHEMA_FILE_CONTENTS } from "../schema-config";

test("schema lookup errors explain the failure and finish loading", async () => {
	const config = await loadVaultConfig({
		getAbstractFileByPath: () => { throw new Error("Storage unavailable"); },
		read: mock(),
	}, "rules.json");
	expect(config.configStatus).toBe("error");
	expect(config.configIssues[0]?.message).toContain("Storage unavailable");
	expect(config.schemaFileExists).toBe(false);
});

test("an existing folder is a configuration error", async () => {
	const read = mock();
	const config = await loadVaultConfig({ getAbstractFileByPath: () => new TFolder(), read }, "Settings");
	expect(config.configStatus).toBe("error");
	expect(config.configIssues[0]?.message).toContain("folder");
	expect(read).not.toHaveBeenCalled();
});

test("create the parent folder before writing a nested example", async () => {
	const calls: string[] = [];
	const file = new TFile();
	const created = await createExampleFile({
		getAbstractFileByPath: () => null,
		createFolder: async (path) => { calls.push(path); return new TFolder(); },
		create: async (path, contents) => {
			expect(contents).toBe(EXAMPLE_SCHEMA_FILE_CONTENTS);
			calls.push(path);
			return file;
		},
	}, "Settings/Rules/notes.json");
	expect(calls).toEqual(["Settings/Rules", "Settings/Rules/notes.json"]);
	expect(created).toBe(file);
});

test("invalid path components cannot trigger vault reads or writes", async () => {
	const vault = { getAbstractFileByPath: mock(), read: mock(), createFolder: mock(), create: mock() };
	for (const path of ["../schema.json", "a/../b.json", "C:/outside/schema.json", "a\\..\\b.json", "/notes.json"]) {
		expect((await loadVaultConfig(vault, path)).configStatus).toBe("error");
		const [attempt] = await Promise.allSettled([createExampleFile(vault, path)]);
		expect(attempt).toMatchObject({ status: "rejected", reason: new Error("Enter a file path relative to the vault.") });
	}
	for (const method of Object.values(vault)) expect(method).not.toHaveBeenCalled();
});
