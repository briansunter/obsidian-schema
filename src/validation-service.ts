import { type App, getAllTags, TFile } from "obsidian";
import type {
	ConfigIssue,
	NoteFileMeta,
	NoteOutcome,
	ValidationIssue,
	ValidationState,
} from "./types";
import { buildNoteValidationData, isMetadataUnavailable } from "./note-data";
import { compileConfigFromText } from "./schema-config";
import type { CompiledRule } from "./validator";
import { validateNote } from "./validator";

type Listener = () => void;

type RunStatus = "ok" | "partial" | "failed" | "not-run";

type ConfigStatus = "missing" | "loading" | "ready" | "invalid" | "error";

export class ValidationService {
	private readonly listeners = new Set<Listener>();
	private compiledRules: CompiledRule[] = [];
	private state: ValidationState = {
		configIssues: [],
		issuesByFile: {},
		configLoaded: false,
		schemaFileExists: false,
		isRunning: false,
		fileErrors: {},
		noteOutcomes: {},
		lastRunStatus: "not-run",
		lastCompletedGeneration: undefined,
		configGeneration: 0,
		configStatus: "missing",
		pendingFiles: [],
	};
	private fullRunInFlight = false;
	private pendingFullRun = false;
	private configGeneration = 0;
	private activeConfigPath: string | null = null;
	private disposed = false;
	private runSeq = 0;

	constructor(
		private readonly app: App,
		private getSchemaPath: () => string,
	) {}

	getState(): ValidationState {
		return this.state;
	}

	getConfigGeneration(): number {
		return this.configGeneration;
	}

	getFileError(path: string): string | undefined {
		return this.state.fileErrors?.[path];
	}

	cancelPending(): void {
		this.pendingFullRun = false;
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		this.pendingFullRun = false;
		// Invalidate any in-flight generations so stale results are dropped.
		this.configGeneration += 1;
		this.runSeq += 1;
		this.listeners.clear();
	}

	subscribe(listener: Listener): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	private emit() {
		const snapshot = [...this.listeners];
		for (const l of snapshot) {
			try {
				l();
			} catch (err) {
				console.error("ValidationService subscriber threw:", err);
			}
		}
	}

	private setState(patch: Partial<ValidationState>) {
		this.state = { ...this.state, ...patch };
		this.emit();
	}

	/** Centralized note eligibility: only md notes that are not the schema file. */
	private isEligibleFile(file: TFile): boolean {
		if (file.extension !== "md") return false;
		try {
			if (file.path === this.getSchemaPath()) return false;
		} catch {
			if (
				this.activeConfigPath !== null &&
				file.path === this.activeConfigPath
			)
				return false;
		}
		return true;
	}

	private isConfigStale(myGeneration: number, myPath: string): boolean {
		if (this.disposed) return true;
		if (myGeneration !== this.configGeneration) return true;
		try {
			if (this.getSchemaPath() !== myPath) return true;
		} catch {
			return true;
		}
		return false;
	}

	async reloadConfig(): Promise<void> {
		if (this.disposed) return;
		const path = this.getSchemaPath();
		this.configGeneration += 1;
		const myGeneration = this.configGeneration;
		this.activeConfigPath = path;
		this.setState({ configStatus: "loading" });
		const file = this.app.vault.getAbstractFileByPath(path);

		if (!(file instanceof TFile)) {
			if (this.isConfigStale(myGeneration, path)) return;
			this.compiledRules = [];
			this.setState({
				configIssues: [],
				configLoaded: false,
				schemaFileExists: false,
				issuesByFile: {},
				fileErrors: {},
				noteOutcomes: {},
				configGeneration: myGeneration,
				configStatus: "missing",
				pendingFiles: [],
			});
			return;
		}

		let raw: string;
		try {
			raw = await this.app.vault.read(file);
		} catch (err) {
			if (this.isConfigStale(myGeneration, path)) return;
			const msg = err instanceof Error ? err.message : String(err);
			this.compiledRules = [];
			this.setState({
				configIssues: [
					{ message: `Could not read schema file at "${path}": ${msg}` },
				],
				configLoaded: false,
				schemaFileExists: true,
				issuesByFile: {},
				fileErrors: {},
				noteOutcomes: {},
				configGeneration: myGeneration,
				configStatus: "error",
				pendingFiles: [],
			});
			return;
		}

		if (this.isConfigStale(myGeneration, path)) return;

		const result = compileConfigFromText(raw);
		if (this.isConfigStale(myGeneration, path)) return;
		this.compiledRules = result.compiledRules;
		const hasErrors = result.configIssues.length > 0;
		const usable = result.configLoaded && result.compiledRules.length > 0;
		let status: ConfigStatus;
		if (!usable && hasErrors) status = "invalid";
		else if (!usable) status = "error";
		else status = "ready";
		this.setState({
			configIssues: result.configIssues,
			configLoaded: result.configLoaded,
			schemaFileExists: true,
			configGeneration: myGeneration,
			configStatus: status,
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
		if (isMetadataUnavailable(cache)) return { pending: true as const };
		const frontmatter = cache?.frontmatter ?? null;
		const allTags = cache ? getAllTags(cache) : null;
		const fileMeta: NoteFileMeta = {
			path: file.path,
			basename: file.basename,
			extension: "md",
		};
		return {
			pending: false as const,
			data: buildNoteValidationData({ frontmatter, allTags, fileMeta }),
		};
	}

	/** Re-run validation for a note whose metadata was previously unavailable. */
	retryPendingFile(file: TFile): void {
		if (this.disposed) return;
		const pending = this.state.pendingFiles ?? [];
		if (!pending.includes(file.path)) return;
		this.validateFile(file);
	}

	validateFile(file: TFile): void {
		if (this.disposed) return;
		if (!this.isEligibleFile(file)) {
			// Schema file itself or non-md: ensure no stale results linger.
			this.removeFile(file.path);
			return;
		}
		if (!this.hasUsableConfig()) return;

		const runGeneration = this.configGeneration;
		const now = Date.now();
		try {
			const built = this.buildDataForFile(file);
			if (built.pending) {
				if (this.disposed) return;
				if (runGeneration !== this.configGeneration) return;
				const pending = new Set(this.state.pendingFiles ?? []);
				pending.add(file.path);
				const outcomes: Record<string, NoteOutcome> = {
					...(this.state.noteOutcomes ?? {}),
				};
				outcomes[file.path] = {
					kind: "pending",
					reason: "metadata",
					checkedAt: now,
					configGeneration: runGeneration,
				};
				this.setState({ pendingFiles: [...pending], noteOutcomes: outcomes });
				return;
			}
			const issues = validateNote({
				data: built.data,
				rules: this.compiledRules,
				filePath: file.path,
			});

			if (this.disposed) return;
			if (runGeneration !== this.configGeneration) return;

			const next = { ...this.state.issuesByFile };
			const nextErrors = { ...(this.state.fileErrors ?? {}) };
			const pending = new Set(this.state.pendingFiles ?? []);
			pending.delete(file.path);
			const outcomes: Record<string, NoteOutcome> = {
				...(this.state.noteOutcomes ?? {}),
			};
			const matchedIds = [
				...new Set(issues.map((i) => (i as { ruleId: string }).ruleId)),
			];
			if (issues.length > 0) {
				next[file.path] = issues;
				outcomes[file.path] = {
					kind: "invalid",
					checkedAt: now,
					matchedRuleIds: matchedIds,
					configGeneration: runGeneration,
				};
			} else {
				delete next[file.path];
				outcomes[file.path] = {
					kind: "valid",
					checkedAt: now,
					matchedRuleIds: [],
					configGeneration: runGeneration,
				};
			}
			delete nextErrors[file.path];
			this.setState({
				issuesByFile: next,
				fileErrors: nextErrors,
				noteOutcomes: outcomes,
				pendingFiles: [...pending],
				configGeneration: runGeneration,
			});
		} catch (err) {
			if (this.disposed) return;
			const msg = err instanceof Error ? err.message : String(err);
			const nextErrors = {
				...(this.state.fileErrors ?? {}),
				[file.path]: msg,
			};
			const pending = new Set(this.state.pendingFiles ?? []);
			pending.delete(file.path);
			const outcomes: Record<string, NoteOutcome> = {
				...(this.state.noteOutcomes ?? {}),
			};
			outcomes[file.path] = {
				kind: "error",
				message: msg,
				checkedAt: now,
				configGeneration: runGeneration,
			};
			this.setState({
				fileErrors: nextErrors,
				noteOutcomes: outcomes,
				pendingFiles: [...pending],
				configGeneration: runGeneration,
			});
		}
	}

	removeFile(path: string): void {
		if (this.disposed) return;
		const hasIssue = path in this.state.issuesByFile;
		const hasError = path in (this.state.fileErrors ?? {});
		const hasOutcome = path in (this.state.noteOutcomes ?? {});
		const hasPending = (this.state.pendingFiles ?? []).includes(path);
		if (!hasIssue && !hasError && !hasOutcome && !hasPending) return;
		const next = { ...this.state.issuesByFile };
		delete next[path];
		const nextErrors = { ...(this.state.fileErrors ?? {}) };
		delete nextErrors[path];
		const outcomes = { ...(this.state.noteOutcomes ?? {}) };
		delete outcomes[path];
		const pending = (this.state.pendingFiles ?? []).filter((p) => p !== path);
		this.setState({
			issuesByFile: next,
			fileErrors: nextErrors,
			noteOutcomes: outcomes,
			pendingFiles: pending,
		});
	}

	renameFile(oldPath: string, newFile: TFile): void {
		if (this.disposed) return;
		const next = { ...this.state.issuesByFile };
		delete next[oldPath];
		const nextErrors = { ...(this.state.fileErrors ?? {}) };
		delete nextErrors[oldPath];
		const outcomes = { ...(this.state.noteOutcomes ?? {}) };
		delete outcomes[oldPath];
		const pending = (this.state.pendingFiles ?? []).filter(
			(p) => p !== oldPath,
		);
		this.setState({
			issuesByFile: next,
			fileErrors: nextErrors,
			noteOutcomes: outcomes,
			pendingFiles: pending,
		});
		this.validateFile(newFile);
	}

	async validateVault(): Promise<void> {
		if (this.disposed) return;
		if (this.fullRunInFlight) {
			this.pendingFullRun = true;
			return;
		}
		try {
			this.fullRunInFlight = true;
			this.setState({ isRunning: true });

			if (this.disposed) return;
			const runGeneration = this.configGeneration;
			let runPath: string;
			try {
				runPath = this.getSchemaPath();
			} catch {
				runPath = this.activeConfigPath ?? "";
			}
			this.runSeq += 1;

			if (!this.hasUsableConfig()) {
				if (this.disposed) return;
				if (runGeneration !== this.configGeneration) return;
				try {
					if (runPath !== this.getSchemaPath()) return;
				} catch {
					return;
				}
				this.setState({
					issuesByFile: {},
					fileErrors: {},
					noteOutcomes: {},
					lastRunAt: Date.now(),
					lastRunStatus: "ok",
					lastCompletedGeneration: runGeneration,
					configGeneration: runGeneration,
					pendingFiles: [],
				});
				return;
			}

			const issuesByFile: Record<string, ValidationIssue[]> = {};
			const fileErrors: Record<string, string> = {};
			const noteOutcomes: Record<string, NoteOutcome> = {};
			const pendingPaths: string[] = [];
			const now = Date.now();
			const files = this.app.vault
				.getMarkdownFiles()
				.filter((f) => this.isEligibleFile(f));
			this.setState({ pendingFiles: files.map((f) => f.path) });

			const BATCH_SIZE = 50;
			for (let i = 0; i < files.length; i += BATCH_SIZE) {
				if (this.disposed) return;
				if (runGeneration !== this.configGeneration) return;
				try {
					if (runPath !== this.getSchemaPath()) return;
				} catch {
					return;
				}
				const batch = files.slice(i, i + BATCH_SIZE);
				for (const file of batch) {
					if (this.disposed) return;
					if (runGeneration !== this.configGeneration) return;
					try {
						const built = this.buildDataForFile(file);
						if (built.pending) {
							pendingPaths.push(file.path);
							noteOutcomes[file.path] = {
								kind: "pending",
								reason: "metadata",
								checkedAt: now,
								configGeneration: runGeneration,
							};
							continue;
						}
						const issues = validateNote({
							data: built.data,
							rules: this.compiledRules,
							filePath: file.path,
						});
						if (issues.length > 0) {
							issuesByFile[file.path] = issues;
							noteOutcomes[file.path] = {
								kind: "invalid",
								checkedAt: now,
								matchedRuleIds: [
									...new Set(
										issues.map((iss) => (iss as { ruleId: string }).ruleId),
									),
								],
								configGeneration: runGeneration,
							};
						} else {
							noteOutcomes[file.path] = {
								kind: "valid",
								checkedAt: now,
								matchedRuleIds: [],
								configGeneration: runGeneration,
							};
						}
					} catch (err) {
						const msg = err instanceof Error ? err.message : String(err);
						fileErrors[file.path] = msg;
						noteOutcomes[file.path] = {
							kind: "error",
							message: msg,
							checkedAt: now,
							configGeneration: runGeneration,
						};
					}
				}

				if (i + BATCH_SIZE < files.length) {
					if (
						!this.disposed &&
						runGeneration === this.configGeneration
					) {
						const remaining = files
							.slice(i + BATCH_SIZE)
							.map((f) => f.path);
						this.setState({ pendingFiles: remaining });
					}
					await new Promise<void>((r) => setTimeout(r, 0));
				}
			}

			if (this.disposed) return;
			if (runGeneration !== this.configGeneration) return;
			try {
				if (runPath !== this.getSchemaPath()) return;
			} catch {
				return;
			}

			let lastRunStatus: RunStatus = "ok";
			const errCount = Object.keys(fileErrors).length;
			if (errCount > 0) {
				if (files.length > 0 && errCount >= files.length) {
					lastRunStatus = "failed";
				} else {
					lastRunStatus = "partial";
				}
			} else if (pendingPaths.length > 0) {
				lastRunStatus = "partial";
			}

			this.setState({
				issuesByFile,
				fileErrors,
				noteOutcomes,
				lastRunAt: Date.now(),
				lastRunStatus,
				lastCompletedGeneration: runGeneration,
				configGeneration: runGeneration,
				pendingFiles: pendingPaths,
			});
		} finally {
			this.fullRunInFlight = false;
			if (this.disposed) {
				this.state = { ...this.state, isRunning: false, pendingFiles: [] };
				this.pendingFullRun = false;
			} else {
				try {
					this.setState({ isRunning: false });
				} catch (err) {
					console.error("ValidationService failed to reset running flag:", err);
				}
				if (this.pendingFullRun) {
					this.pendingFullRun = false;
					void this.validateVault().catch((err) =>
						console.error("note-schema: chained validateVault failed", err),
					);
				}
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
