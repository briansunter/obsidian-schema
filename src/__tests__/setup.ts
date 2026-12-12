import {mock} from "bun:test";
import {parse as parseYaml} from "yaml";

class TFile {
	constructor(
		public path: string,
		public basename: string,
		public extension: string,
	) {}
}

class App {}
class TFolder {}

function getAllTags(cache: {
	tags?: Array<{tag: string}>;
	frontmatter?: {tags?: unknown};
}): string[] {
	const out: string[] = [];
	if (cache?.tags) {
		for (const t of cache.tags) out.push(t.tag);
	}
	const fmt = cache?.frontmatter?.tags;
	if (Array.isArray(fmt)) {
		for (const t of fmt) {
			if (typeof t === "string") out.push(t.startsWith("#") ? t : `#${t}`);
		}
	} else if (typeof fmt === "string") {
		out.push(fmt.startsWith("#") ? fmt : `#${fmt}`);
	}
	return out;
}

void mock.module("obsidian", () => ({TFile, TFolder, App, getAllTags, parseYaml}));

if (typeof window === "undefined") Object.defineProperty(globalThis, "window", { value: globalThis, configurable: true });
