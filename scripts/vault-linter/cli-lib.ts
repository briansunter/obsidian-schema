import { parse } from "yaml";
import { decodeJsonPointer, type RichValidationIssue } from "../../src/validator";

export interface ParsedNote {
	frontmatter: Record<string, unknown>;
	body: string;
	/** Why the frontmatter block was ignored, when it could not be read. */
	error?: string;
}

/**
 * Locate a frontmatter block the way Obsidian does: the note must open with a
 * bare `---` line, and the block ends at the next bare `---` line (or at the
 * end of the file). Returns null when the note has no frontmatter.
 */
function splitFrontmatter(text: string): { yaml: string; body: string } | null {
	const open = /^\uFEFF?---\r?\n/.exec(text);
	if (!open) return null;
	const start = open[0].length;
	const close = /---(?:\r?\n|$)/g;
	close.lastIndex = start;
	let match: RegExpExecArray | null;
	while ((match = close.exec(text)) !== null) {
		if (text.charAt(match.index - 1) === "\n") {
			return { yaml: text.slice(start, match.index), body: text.slice(match.index + match[0].length) };
		}
	}
	return null;
}

/**
 * Parse a note's frontmatter with the same YAML settings Obsidian uses (YAML
 * 1.2 core schema): unquoted dates and times stay strings exactly as written.
 * Frontmatter that cannot be read is ignored, as Obsidian ignores it, and the
 * reason is returned in `error` so callers can warn.
 */
export function parseNote(text: string): ParsedNote {
	const block = splitFrontmatter(text);
	if (!block) return { frontmatter: {}, body: text };
	let data: unknown;
	try {
		data = parse(block.yaml);
	} catch (error) {
		const reason = error instanceof Error ? (error.message.split("\n")[0] ?? "").replace(/:\s*$/, "") : String(error);
		return { frontmatter: {}, body: block.body, error: `Frontmatter is not valid YAML, so its properties were ignored: ${reason}` };
	}
	if (data != null && (typeof data !== "object" || Array.isArray(data))) {
		return { frontmatter: {}, body: block.body, error: "Frontmatter must be a YAML mapping of property names to values, so it was ignored." };
	}
	return { frontmatter: (data ?? {}) as Record<string, unknown>, body: block.body };
}

/**
 * Frontmatter tags as Obsidian's parseFrontMatterTags reads them: the first
 * key matching /^tags$/i, a string taken whole or a list of strings, trimmed,
 * dropping entries that contain a space. getAllTags includes these in the
 * plugin, so the CLI adds them too; buildNoteValidationData separately splits
 * a lowercase `tags` string on spaces and commas.
 */
export function obsidianFrontmatterTags(frontmatter: Record<string, unknown>): string[] {
	const key = Object.keys(frontmatter).find((name) => /^tags$/i.test(name));
	if (key === undefined) return [];
	const value = frontmatter[key];
	const items = typeof value === "string" ? [value] : Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
	return items.map((item) => item.trim()).filter((item) => item.length > 0 && !item.includes(" "));
}

// Obsidian's tag character set: anything except whitespace, general
// punctuation blocks and the listed ASCII punctuation. Letters in any script,
// digits, emoji, "_", "-" and "/" are allowed.
const TAG_PATTERN = /(^|[^\p{L}\p{N}_/])#([^\u2000-\u206F\u2E00-\u2E7F'!"#$%&()*+,.:;<=>?@^`{|}~[\]\\\s]+)/gu;

export function extractInlineTags(body: string): string[] {
	let fence: { char: string; length: number } | undefined;
	const lines: string[] = [];
	for (const line of body.split(/\r?\n/)) {
		const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
		if (fence) {
			if (marker && marker[1]?.[0] === fence.char && marker[1].length >= fence.length && /^\s*$/.test(marker[2] ?? "")) fence = undefined;
			lines.push("");
		} else if (marker && (marker[1]?.[0] !== "`" || !(marker[2] ?? "").includes("`"))) {
			fence = { char: marker[1]![0]!, length: marker[1]!.length };
			lines.push("");
		} else lines.push(line);
	}
	// Backtick runs only delimit a span when a matching-length run follows
	// within the same paragraph.
	const text = lines.join("\n")
		.replace(/(`+)((?:(?!\n[ \t]*\n)[\s\S])*?)\1(?!`)/g, " ")
		// Obsidian tokenizes these before tags, so a # inside is not a tag.
		.replace(/%%[\s\S]*?%%/g, " ")
		.replace(/\$\$[\s\S]*?\$\$/g, " ")
		.replace(/\$(?=[^\s$])[^$\n]*?[^\s$\\]\$|\$[^\s$]\$/g, " ")
		.replace(/!?\[\[[^\]\n]*\]\]/g, " ")
		// URLs first: their own parentheses would end a link target early.
		.replace(/\b(?:[a-z][a-z0-9+.-]*:\/\/|www\.)[^\s<>]*/gi, " ")
		.replace(/\]\([^)\n]*\)/g, "] ");
	const tags: string[] = [];
	for (const match of text.matchAll(TAG_PATTERN)) {
		const tag = match[2]!;
		if (!/^\d+$/.test(tag)) tags.push(tag);
	}
	return tags;
}

export function matchesField(issue: RichValidationIssue, field: string): boolean {
	if (issue.keyword === "required") return issue.params?.missingProperty === field;
	const segments = decodeJsonPointer(issue.jsonPointer ?? "");
	return segments[segments.length - 1] === field;
}
