import obsidianmd from "eslint-plugin-obsidianmd";
import globals from "globals";
import { defineConfig, globalIgnores } from "eslint/config";
import type { Linter } from "eslint";

// eslint-plugin-obsidianmd's `recommended` preset is an iterable config (it implements
// Symbol.iterator) whose plugin-level types predate eslint's resolved flat-config shape.
// Runtime spread is correct; the cast bridges the type gap to the resolved Linter.Config.
const obsidianRecommended = obsidianmd.configs?.recommended as unknown as
	| Linter.Config[]
	| undefined;

export default defineConfig(
	{
		languageOptions: {
			globals: {
				...globals.browser,
			},
			parserOptions: {
				projectService: {
					allowDefaultProject: ["eslint.config.mts", "manifest.json"],
				},
				tsconfigRootDir: import.meta.dirname,
				extraFileExtensions: [".json"],
			},
		},
	},
	...(obsidianRecommended ?? []),
	{
		files: ["src/**/*.ts"],
		ignores: ["src/__tests__/**"],
		rules: {
			"no-restricted-imports": ["error", {
				paths: [{
					name: "obsidian",
					importNames: ["request", "requestUrl"],
					message: "Note Schema validates against schemas stored in the vault.",
				}],
			}],
			"no-restricted-globals": ["error", {
				globals: ["fetch", "XMLHttpRequest", "WebSocket", "EventSource", "app", "localStorage"],
				checkGlobalObject: true,
			}],
		},
	},
	{
		files: ["scripts/**/*.ts", "src/cli.ts"],
		languageOptions: {
			globals: {
				...globals.node,
			},
		},
		rules: {
			"import/no-nodejs-modules": "off",
			"no-console": "off",
		},
	},
	globalIgnores([
		"node_modules",
		"dist",
		"esbuild.config.mjs",
		"versions.json",
		"main.js",
		"cli/note-schema-lint.mjs",
		".scratch",
	]),
);
