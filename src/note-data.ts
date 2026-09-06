import type {NoteFileMeta, NoteValidationData} from "./types";

/**
 * Metadata-cache contract (P1-3).
 *
 * The validation service treats a `null`/`undefined` metadata cache as
 * "metadata unavailable" (e.g. cache not yet ready) rather than "note has
 * no metadata". Use these helpers to make that distinction explicit.
 *
 * `buildNoteValidationData` itself stays pure: it only normalizes the
 * frontmatter/tags inputs it is given and never reads the vault.
 */

/** True when a metadata cache object is present (even if empty). */
export function hasMetadataCache(cache: unknown): boolean {
	return cache != null;
}

/** True when no metadata cache is available (`null`/`undefined`). */
export function isMetadataUnavailable(cache: unknown): boolean {
	return cache == null;
}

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
