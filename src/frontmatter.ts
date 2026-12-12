/** Shared by the plugin and the CLI so both describe unreadable frontmatter alike. */
export const FRONTMATTER_ERROR = "Frontmatter does not parse as a YAML mapping, so this note's properties were not checked.";

/**
 * Locate a frontmatter block the way Obsidian does: the note must open with a
 * bare `---` line, and the block ends at the next bare `---` line (or at the
 * end of the file). Returns null when the note has no frontmatter.
 */
export function splitFrontmatter(text: string): { yaml: string; body: string } | null {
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
