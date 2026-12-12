#!/usr/bin/env node
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { buildNoteValidationData } from "../../src/note-data";
import { compileConfigFromText } from "../../src/schema-config";
import { evaluateNote, type RichValidationIssue } from "../../src/validator";
import { extractInlineTags, matchesField, obsidianFrontmatterTags, parseNote } from "./cli-lib";

interface Options {
	vault: string;
	schema?: string;
	format: "text" | "json" | "csv";
	rule?: string;
	field?: string;
	quiet: boolean;
	files: string[];
}

function parseArgs(args: string[]): Options {
	const options: Options = { vault: "", format: "text", quiet: false, files: [] };
	let positional = false;
	for (let i = 0; i < args.length; i++) {
		const arg = args[i]!;
		if (arg === "--" && !positional) { positional = true; continue; }
		if (!positional && arg === "--quiet") { options.quiet = true; continue; }
		if (!positional && ["--vault", "--schema", "--format", "--rule", "--field"].includes(arg)) {
			const value = args[++i];
			if (!value || value.startsWith("--")) throw new Error(`Missing value for ${arg}`);
			switch (arg) {
				case "--vault": options.vault = value; break;
				case "--schema": options.schema = value; break;
				case "--rule": options.rule = value; break;
				case "--field": options.field = value; break;
				case "--format":
					if (value !== "text" && value !== "json" && value !== "csv") throw new Error(`Invalid format: ${value}`);
					options.format = value; break;
			}
		} else if (!positional && arg.startsWith("-")) throw new Error(`Unknown option: ${arg}`);
		else options.files.push(arg);
	}
	if (!options.vault) throw new Error("--vault is required");
	return options;
}

function inside(root: string, file: string): boolean {
	const relative = path.relative(root, file);
	return relative !== "" && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

async function collectFiles(root: string, requested: string[]): Promise<string[]> {
	const files = new Set<string>();
	async function add(file: string): Promise<void> {
		const actual = await realpath(file);
		if (!inside(root, actual)) throw new Error(`File is outside the vault: ${file}`);
		if (!(await stat(actual)).isFile() || path.extname(actual).toLowerCase() !== ".md") throw new Error(`Not a Markdown file: ${file}`);
		files.add(actual);
	}
	async function walk(dir: string): Promise<void> {
		for (const entry of await readdir(dir, { withFileTypes: true })) {
			if (entry.name.startsWith(".")) continue;
			const file = path.join(dir, entry.name);
			if (entry.isDirectory()) await walk(file);
			else if (entry.isFile() && path.extname(entry.name).toLowerCase() === ".md") await add(file);
		}
	}
	if (requested.length) for (const file of requested) await add(path.resolve(root, file));
	else await walk(root);
	return [...files].sort();
}

function csvCell(value: string): string {
	return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

async function main(): Promise<number> {
	const options = parseArgs(process.argv.slice(2));
	const root = await realpath(options.vault);
	if (!(await stat(root)).isDirectory()) throw new Error("Vault must be a directory");
	const configPath = options.schema ? path.resolve(options.schema) : path.join(root, "note-schema.json");
	const config = compileConfigFromText(await readFile(configPath, "utf8"));
	// Like the plugin, report broken rules and still run the valid ones.
	for (const issue of config.configIssues) console.error(`${issue.path ? `${issue.path}: ` : ""}${issue.message}`);
	if (config.configIssues.length && !config.compiledRules.length) return 2;
	if (options.rule && !config.compiledRules.some((item) => item.rule.id === options.rule)) throw new Error(`Unknown rule: ${options.rule}`);
	const rules = config.compiledRules.filter((item) => item.rule.enabled !== false && (!options.rule || item.rule.id === options.rule));
	// The schema file itself is never a note to validate, as in the plugin.
	const schemaFile = await realpath(configPath);
	const files = (await collectFiles(root, options.files)).filter((file) => file !== schemaFile);
	let notesMatched = 0;
	let rulesApplied = 0;
	const issues: RichValidationIssue[] = [];
	const fileErrors: { filePath: string; message: string }[] = [];
	for (const file of files) {
		const relative = path.relative(root, file).split(path.sep).join("/");
		const note = parseNote(await readFile(file, "utf8"));
		if (note.error) {
			// Like the plugin: a distinct result for the note, not a check of
			// an empty object. Keep going with the other notes.
			fileErrors.push({ filePath: relative, message: note.error });
			console.error(`${relative}: ${note.error}`);
			continue;
		}
		const allTags = [...obsidianFrontmatterTags(note.frontmatter), ...extractInlineTags(note.body)];
		const data = buildNoteValidationData({ frontmatter: note.frontmatter, allTags, fileMeta: { path: relative, basename: path.basename(relative, path.extname(relative)), extension: "md" } });
		const result = evaluateNote({ data, rules, filePath: relative });
		if (result.matchedRuleIds.length) notesMatched++;
		rulesApplied += result.matchedRuleIds.length;
		issues.push(...result.issues.filter((issue) => !options.field || matchesField(issue, options.field)));
	}
	const order = new Map(rules.map((rule, index) => [rule.rule.id, index]));
	const compare = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;
	issues.sort((a, b) => (order.get(a.ruleId)! - order.get(b.ruleId)!) || compare(a.filePath, b.filePath) || compare(a.message, b.message));
	const byRule: Record<string, number> = Object.create(null) as Record<string, number>;
	for (const issue of issues) byRule[issue.ruleId] = (byRule[issue.ruleId] ?? 0) + 1;
	const summary = { filesScanned: files.length, notesMatched, rulesApplied, totalIssues: issues.length, byRule, fileErrors: fileErrors.length };
	if (options.format === "json") {
		console.log(JSON.stringify({ summary, issues: issues.map(({ filePath, ruleId, ruleName, instancePath, keyword, message }) => ({ filePath, ruleId, ruleName, instancePath, keyword, message })), fileErrors }));
	} else if (options.format === "csv") {
		console.log(["File path,Rule ID,Rule name,JSON path,Keyword,Message", ...issues.map((issue) => [issue.filePath, issue.ruleId, issue.ruleName, issue.instancePath, issue.keyword, issue.message].map(csvCell).join(","))].join("\n"));
	} else if (!options.quiet || issues.length) {
		console.log(`Files scanned: ${files.length}; notes matched: ${notesMatched}; rules applied: ${rulesApplied}; total issues: ${issues.length}`);
		if (!issues.length) console.log(fileErrors.length ? "No schema issues in the notes that could be read" : "No issues");
		for (const rule of rules) {
			const selected = issues.filter((issue) => issue.ruleId === rule.rule.id);
			if (!selected.length) continue;
			console.log(`\n${rule.rule.id} — ${rule.rule.name} (${selected.length})`);
			for (const issue of selected) console.log(`  ${issue.filePath} — ${issue.instancePath === "note" ? "" : `${issue.instancePath}: `}${issue.message}`);
		}
		console.log(`\nTotals by rule: ${rules.filter((rule) => byRule[rule.rule.id]).map((rule) => `${rule.rule.id}: ${byRule[rule.rule.id]}`).join(", ") || "none"}`);
		if (fileErrors.length) console.log(`Notes with unreadable frontmatter: ${fileErrors.length} (details on stderr)`);
	}
	if (fileErrors.length || config.configIssues.length) return 2;
	return issues.length ? 1 : 0;
}

main().then((code) => { process.exitCode = code; }).catch((error: unknown) => {
	console.error(error instanceof Error ? error.message : String(error));
	process.exitCode = 2;
});
