import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const CLI = path.join(import.meta.dir, "cli.ts");
let vault = "";

const config = {
	version: 1,
	rules: [
		{
			id: "events",
			name: "Events",
			selector: { type: "object", properties: { tags: { contains: { const: "événement" } } }, required: ["tags"] },
			schema: {
				type: "object",
				required: ["when", "day"],
				properties: { when: { type: "string", format: "date-time" }, day: { type: "string", format: "date" } },
			},
		},
	],
};

async function run(...args: string[]) {
	const proc = Bun.spawn(["bun", CLI, "--vault", vault, ...args], { stdout: "pipe", stderr: "pipe" });
	const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
	return { stdout, stderr, code };
}

beforeAll(async () => {
	vault = await mkdtemp(path.join(tmpdir(), "note-schema-cli-"));
	await writeFile(path.join(vault, "note-schema.json"), JSON.stringify(config));
	await mkdir(path.join(vault, "notes"));
	// Obsidian keeps unquoted dates as written: this local time has no offset.
	await writeFile(path.join(vault, "notes", "local.md"), "---\nwhen: 2020-08-21T10:30:00\nday: 2020-08-21\n---\nAt the #événement\n");
	await writeFile(path.join(vault, "notes", "zoned.md"), "---\nwhen: 2020-08-21T10:30:00Z\nday: 2020-08-21\nTags: [événement]\n---\n");
	await writeFile(path.join(vault, "notes", "broken.md"), "---\nday: 2020-08-21\nday: 2020-08-22\n---\n#événement\n");
});

afterAll(async () => {
	if (vault) await rm(vault, { recursive: true, force: true });
});

describe("note-schema-lint CLI", () => {
	test("validates like Obsidian and keeps going past unreadable frontmatter", async () => {
		const { stdout, stderr, code } = await run("--format", "json");
		const result = JSON.parse(stdout) as {
			summary: { filesScanned: number; notesMatched: number; fileErrors: number };
			issues: { filePath: string; message: string; instancePath: string }[];
			fileErrors: { filePath: string; message: string }[];
		};
		expect(result.summary.filesScanned).toBe(3);
		expect(result.summary.notesMatched).toBe(3);
		expect(result.issues.map((issue) => [issue.filePath, issue.instancePath, issue.message])).toEqual([
			["notes/broken.md", "note", 'must have required property "day"'],
			["notes/broken.md", "note", 'must have required property "when"'],
			["notes/local.md", "when", 'must match format "date-time"'],
		]);
		expect(result.fileErrors).toHaveLength(1);
		expect(result.fileErrors[0]?.filePath).toBe("notes/broken.md");
		expect(result.summary.fileErrors).toBe(1);
		expect(stderr).toContain("notes/broken.md: Frontmatter is not valid YAML");
		expect(code).toBe(2);
	});

	test("exits 1 for issues when every note could be read, naming the property", async () => {
		const { code, stdout } = await run("notes/local.md", "notes/zoned.md");
		expect(stdout).toContain("total issues: 1");
		expect(stdout).toContain('notes/local.md — when: must match format "date-time"');
		expect(code).toBe(1);
	});

	test("a config with no rules is a clean run, not an error", async () => {
		const other = await mkdtemp(path.join(tmpdir(), "note-schema-cli-"));
		try {
			await writeFile(path.join(other, "note-schema.json"), JSON.stringify({ version: 1, rules: [] }));
			await writeFile(path.join(other, "a.md"), "text\n");
			const proc = Bun.spawn(["bun", CLI, "--vault", other, "--format", "json"], { stdout: "pipe", stderr: "pipe" });
			const [stdout, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
			expect(JSON.parse(stdout)).toMatchObject({ summary: { filesScanned: 1, totalIssues: 0 }, issues: [] });
			expect(code).toBe(0);
		} finally {
			await rm(other, { recursive: true, force: true });
		}
	});

	test("runs the valid rules when another rule is broken, skipping a Markdown schema file", async () => {
		const other = await mkdtemp(path.join(tmpdir(), "note-schema-cli-"));
		try {
			const rules = {
				version: 1,
				rules: [
					{ id: "broken", name: "Broken", schema: { type: "str" } },
					{ id: "titled", name: "Titled", schema: { required: ["title"] } },
				],
			};
			// A schema file stored as Markdown must not be linted as a note.
			await writeFile(path.join(other, "rules.md"), JSON.stringify(rules));
			await writeFile(path.join(other, "a.md"), "no frontmatter\n");
			const proc = Bun.spawn(["bun", CLI, "--vault", other, "--schema", path.join(other, "rules.md"), "--format", "json"], { stdout: "pipe", stderr: "pipe" });
			const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
			const result = JSON.parse(stdout) as { summary: { filesScanned: number }; issues: { filePath: string; ruleId: string }[] };
			expect(result.summary.filesScanned).toBe(1);
			expect(result.issues.map((issue) => [issue.filePath, issue.ruleId])).toEqual([["a.md", "titled"]]);
			expect(stderr).toContain('rules.broken.schema: Rule "broken" schema failed to compile: at "/type"');
			expect(code).toBe(2);
		} finally {
			await rm(other, { recursive: true, force: true });
		}
	});
});
