import { parse } from "yaml";
import { decodeJsonPointer, type RichValidationIssue } from "../../src/validator";

export function normalizeDates(value: unknown): unknown {
	if (value instanceof Date) {
		const iso = value.toISOString();
		return iso.endsWith("T00:00:00.000Z") ? iso.slice(0, 10) : iso;
	}
	if (Array.isArray(value)) return value.map(normalizeDates);
	if (value && typeof value === "object") {
		return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normalizeDates(item)]));
	}
	return value;
}

export function parseNote(text: string): { frontmatter: Record<string, unknown>; body: string } {
	const match = /^(?:\uFEFF)?---[ \t]*\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m.exec(text);
	if (!match || match.index !== 0) return { frontmatter: {}, body: text };
	const data: unknown = normalizeDates(parse(match[1] ?? "", { customTags: ["timestamp"] }));
	if (data != null && (typeof data !== "object" || Array.isArray(data))) {
		throw new Error("Frontmatter must be a YAML mapping");
	}
	return { frontmatter: (data ?? {}) as Record<string, unknown>, body: text.slice(match[0].length) };
}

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
	// Backtick runs only delimit a span when a matching-length run follows.
	const text = lines.join("\n").replace(/(`+)([\s\S]*?)\1(?!`)/g, " ");
	const tags: string[] = [];
	const pattern = /(^|[^\w/])#([A-Za-z0-9_][A-Za-z0-9_/-]*)/g;
	for (const match of text.matchAll(pattern)) {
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
