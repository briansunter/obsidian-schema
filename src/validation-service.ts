import { type App, getAllTags, TFile } from "obsidian";
import type {
	ConfigIssue,
	NoteFileMeta,
	ValidationIssue,
	ValidationState,
} from "./types";
import { buildNoteValidationData } from "./note-data";
import { compileConfigFromText } from "./schema-config";
import type { CompiledRule } from "./validator";
import { validateNote } from "./validator";

type Listener = () => void;

export class ValidationService {
	private readonly listeners = new Set<Listener>();
	private compiledRules: CompiledRule[] = [];
	private state: ValidationState = {
		configIssues: [],
		issuesByFile: {},
		configLoaded: false,
		schemaFileExists: false,
		isRunning: false,
	};
	private fullRunInFlight = false;
	private pendingFullRun = false;

	constructor(
		private readonly app: App,
		private getSchemaPath: () => string,
	) {}

	getState(): ValidationState {
		return this.state;
	}

	subscribe(listener: Listener): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	private emit() {
		for (const l of this.listeners) l();
	}

	private setState(patch: Partial<ValidationState>) {
		this.state = { ...this.state, ...patch };
		this.emit();
	}

	async reloadConfig(): Promise<void> {
		const path = this.getSchemaPath();
		const file = this.app.vault.getAbstractFileByPath(path);

		if (!(file instanceof TFile)) {
			this.compiledRules = [];
			this.setState({
				configIssues: [],
				configLoaded: false,
				schemaFileExists: false,
				issuesByFile: {},
			});
			return;
		}

		let raw: string;
		try {
			raw = await this.app.vault.read(file);
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			this.compiledRules = [];
			this.setState({
				configIssues: [
					{ message: `Could not read schema file at "${path}": ${msg}` },
				],
				configLoaded: false,
				schemaFileExists: true,
				issuesByFile: {},
			});
			return;
		}

		const result = compileConfigFromText(raw);
		this.compiledRules = result.compiledRules;
		this.setState({
			configIssues: result.configIssues,
			configLoaded: result.configLoaded,
			schemaFileExists: true,
		});
	}

	hasUsableConfig(): boolean {
		return this.state.configLoaded && this.compiledRules.length > 0;
	}

	/** Reload the schema config, then re-validate the whole vault. */
	async refresh(): Promise<void> {
		await this.reloadConfig();
		await this.validateVault();
	}

	private buildDataForFile(file: TFile) {
		const cache = this.app.metadataCache.getFileCache(file);
		const frontmatter = cache?.frontmatter ?? null;
		const allTags = cache ? getAllTags(cache) : null;
		const fileMeta: NoteFileMeta = {
			path: file.path,
			basename: file.basename,
			extension: "md",
		};
		return buildNoteValidationData({ frontmatter, allTags, fileMeta });
	}

	validateFile(file: TFile): void {
		if (file.extension !== "md") return;
		if (!this.hasUsableConfig()) return;

		const data = this.buildDataForFile(file);
		const issues = validateNote({
			data,
			rules: this.compiledRules,
			filePath: file.path,
		});

		const next = { ...this.state.issuesByFile };
		if (issues.length > 0) {
			next[file.path] = issues;
		} else {
			delete next[file.path];
		}
		this.setState({ issuesByFile: next });
	}

	removeFile(path: string): void {
		if (!(path in this.state.issuesByFile)) return;
		const next = { ...this.state.issuesByFile };
		delete next[path];
		this.setState({ issuesByFile: next });
	}

	renameFile(oldPath: string, newFile: TFile): void {
		const next = { ...this.state.issuesByFile };
		delete next[oldPath];
		this.setState({ issuesByFile: next });
		this.validateFile(newFile);
	}

	async validateVault(): Promise<void> {
		if (this.fullRunInFlight) {
			this.pendingFullRun = true;
			return;
		}
		this.fullRunInFlight = true;
		this.setState({ isRunning: true });

		try {
			if (!this.hasUsableConfig()) {
				this.setState({ issuesByFile: {}, lastRunAt: Date.now() });
				return;
			}

			const issuesByFile: Record<string, ValidationIssue[]> = {};
			const files = this.app.vault.getMarkdownFiles();
			for (const file of files) {
				const data = this.buildDataForFile(file);
				const issues = validateNote({
					data,
					rules: this.compiledRules,
					filePath: file.path,
				});
				if (issues.length > 0) issuesByFile[file.path] = issues;
			}

			this.setState({ issuesByFile, lastRunAt: Date.now() });
		} finally {
			this.fullRunInFlight = false;
			this.setState({ isRunning: false });
			if (this.pendingFullRun) {
				this.pendingFullRun = false;
				void this.validateVault();
			}
		}
	}

	totalIssueCount(): number {
		let count = 0;
		for (const list of Object.values(this.state.issuesByFile))
			count += list.length;
		return count;
	}

	hasConfigErrors(): boolean {
		return this.state.configIssues.length > 0;
	}
}

export type { ConfigIssue, ValidationIssue };
