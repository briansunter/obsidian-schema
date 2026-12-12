/**
 * Internal smoke-test runner. Invoked in a fresh Bun subprocess by
 * `smokeTestBundle()` so that the `obsidian`/external module mocks it registers
 * never leak into the test process (which uses a different `obsidian` mock).
 *
 * Usage: bun scripts/smoke-runner.ts <path-to-main.js>
 * Prints "SMOKE_OK" on success, or "SMOKE_FAIL:<message>" to stderr and exits 1.
 */
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { mock } from "bun:test";

class Base {
	constructor() {}
}
const noop = (): undefined => undefined;

function obsidianStub(): Record<string, unknown> {
	return {
		Plugin: Base,
		ItemView: Base,
		PluginSettingTab: Base,
		Setting: Base,
		MarkdownView: Base,
		TFile: function TFile() {},
		TAbstractFile: function TAbstractFile() {},
		TFolder: function TFolder() {},
		WorkspaceLeaf: function WorkspaceLeaf() {},
		Debouncer: function Debouncer() {},
		Notice: function Notice() {},
		App: function App() {},
		Platform: { isMobile: false, isDesktopApp: true },
		debounce: () => noop,
		setIcon: noop,
		getAllTags: () => [],
		parseYaml: () => null,
	};
}

const EXTERNALS = [
	"obsidian",
	"electron",
	"@codemirror/autocomplete",
	"@codemirror/collab",
	"@codemirror/commands",
	"@codemirror/language",
	"@codemirror/lint",
	"@codemirror/search",
	"@codemirror/state",
	"@codemirror/view",
	"@lezer/common",
	"@lezer/highlight",
	"@lezer/lr",
];

async function main(): Promise<void> {
	const target = process.argv[2];
	if (!target) {
		throw new Error("missing bundle path argument");
	}
	await mock.module("obsidian", obsidianStub);
	for (const ext of EXTERNALS) {
		if (ext === "obsidian") continue;
		await mock.module(ext, () => ({}));
	}

	const req = createRequire(import.meta.url);
	const mod = req(resolve(target)) as Record<string, unknown>;
	const exported = mod.default ?? mod;
	if (typeof exported !== "function") {
		throw new Error(
			`main.js default export is not a function/constructor (typeof=${typeof exported})`,
		);
	}
	if (!exported.prototype || typeof exported.prototype !== "object") {
		throw new Error(
			"main.js default export has no prototype object (not a class/constructor)",
		);
	}
	process.stdout.write("SMOKE_OK\n");
}

main().catch((err: unknown) => {
	const msg = err instanceof Error ? err.message : String(err);
	process.stderr.write(`SMOKE_FAIL:${msg}\n`);
	process.exit(1);
});
