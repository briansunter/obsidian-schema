import {describe, expect, test} from "vitest";
import {buildNoteValidationData} from "../note-data";

const fileMeta = {path: "Notes/test.md", basename: "test", extension: "md" as const};

describe("buildNoteValidationData", () => {
	test("preserves frontmatter top-level fields", () => {
		const data = buildNoteValidationData({
			frontmatter: {status: "active", owner: "me"},
			allTags: [],
			fileMeta,
		});
		expect(data.status).toBe("active");
		expect(data.owner).toBe("me");
	});

	test("normalizes frontmatter tags as a string", () => {
		const data = buildNoteValidationData({
			frontmatter: {tags: "project, planning"},
			allTags: [],
			fileMeta,
		});
		expect(data.tags.sort()).toEqual(["planning", "project"]);
	});

	test("normalizes frontmatter tags as an array, stripping leading #", () => {
		const data = buildNoteValidationData({
			frontmatter: {tags: ["#project", "planning", " #"]},
			allTags: [],
			fileMeta,
		});
		expect(data.tags.sort()).toEqual(["planning", "project"]);
	});

	test("merges inline tags with frontmatter tags and dedupes", () => {
		const data = buildNoteValidationData({
			frontmatter: {tags: ["project"]},
			allTags: ["#project", "#urgent"],
			fileMeta,
		});
		expect(data.tags.sort()).toEqual(["project", "urgent"]);
	});

	test("$file overrides any user frontmatter $file key", () => {
		const data = buildNoteValidationData({
			frontmatter: {$file: "user-supplied"},
			allTags: [],
			fileMeta,
		});
		expect(data.$file).toEqual(fileMeta);
	});

	test("handles missing frontmatter and tags", () => {
		const data = buildNoteValidationData({
			frontmatter: null,
			allTags: null,
			fileMeta,
		});
		expect(data.tags).toEqual([]);
		expect(data.$file).toEqual(fileMeta);
	});
});
