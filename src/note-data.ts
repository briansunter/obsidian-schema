import type {NoteFileMeta, NoteValidationData} from "./types";

function normalizeTag(raw: string): string {
	let value = raw.trim();
	while (value.startsWith("#")) {
		value = value.slice(1);
	}
	return value.trim();
}

function collectFrontmatterTags(value: unknown): string[] {
	if (value == null) return [];
	if (typeof value === "string") {
		return value
			.split(/[\s,]+/)
			.map(normalizeTag)
			.filter((t) => t.length > 0);
	}
	if (Array.isArray(value)) {
		const out: string[] = [];
		for (const item of value) {
			if (typeof item === "string") {
				const normalized = normalizeTag(item);
				if (normalized.length > 0) out.push(normalized);
			}
		}
		return out;
	}
	return [];
}

export function buildNoteValidationData(args: {
	frontmatter: Record<string, unknown> | null | undefined;
	allTags: string[] | null | undefined;
	fileMeta: NoteFileMeta;
}): NoteValidationData {
	const {frontmatter, allTags, fileMeta} = args;

	const fmTags = collectFrontmatterTags(frontmatter?.tags);
	const cacheTags = (allTags ?? []).map(normalizeTag).filter((t) => t.length > 0);

	const tagSet = new Set<string>();
	for (const tag of fmTags) tagSet.add(tag);
	for (const tag of cacheTags) tagSet.add(tag);

	const data: NoteValidationData = {
		...(frontmatter ?? {}),
		tags: Array.from(tagSet),
		$file: fileMeta,
	};

	return data;
}
