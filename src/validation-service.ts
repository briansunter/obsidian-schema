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
import { evaluateNote } from "./validator";

type Listener = () => void;

type RunStatus = "ok" | "partial" | "failed" | "not-run";

type ConfigStatus =
	| "missing"
	| "loading"
	| "ready"
	| "empty"
	| "invalid"
	| "error";

/**
 * The compiled rules actually in force. `generation` identifies the completed
 * reload that produced them — outcomes are stamped with this, never with the
 * generation of a reload that is still in flight.
 */
interface CompiledSnapshot {
	readonly path: string;
	readonly generation: number;
	readonly rules: readonly CompiledRule[];
}

const EMPTY_SNAPSHOT: CompiledSnapshot = {
	path: "",
	generation: 0,
	rules: [],
};

interface Waiter {
	resolve: () => void;
	reject: (err: unknown) => void;
}

export class ValidationService {
	private readonly listeners = new Set<Listener>();
	private activeSnapshot: CompiledSnapshot = EMPTY_SNAPSHOT;
	private requestedGeneration = 0;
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
	private runWaiters: Waiter[] = [];
	private completedScans = 0;
	/** Between-batch yield; replaceable in tests for deterministic pauses. */
	private yieldScheduler: () => Promise<void> = () =>
		new Promise<void>((r) => setTimeout(r, 0));
	private activeConfigPath: string | null = null;
	private disposed = false;
	/** Per-note revision, bumped on every event the service observes. */
	private readonly noteRev = new Map<string, number>();
	/** Paths deleted while a scan may be in flight, with the deletion revision. */
	private readonly tombstones = new Map<string, number>();

	constructor(
		private readonly app: App,
		private getSchemaPath: () => string,
	) {}

	getState(): ValidationState {
		return this.state;
	}

	/** Generation of the compiled rules currently in force. */
	getConfigGeneration(): number {
		return this.activeSnapshot.generation;
	}

	getFileError(path: string): string | undefined {
		return this.state.fileErrors?.[path];
	}

	/** Number of full scans completed (observability for tests/scheduling). */
	getCompletedScanCount(): number {
		return this.completedScans;
	}

	/**
	 * Override the between-batch yield (tests use a manual gate to pause a
	 * scan deterministically). Production default yields to the event loop.
	 */
	setYieldScheduler(fn: () => Promise<void>): void {
		this.yieldScheduler = fn;
	}

	/** Drop queued follow-up scans (resolving their promises). */
	cancelPending(): void {
		const waiters = this.runWaiters.splice(0);
		for (const w of waiters) w.resolve();
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		// Invalidate any in-flight work so stale results are dropped.
		this.requestedGeneration += 1;
		this.activeSnapshot = {
			path: "",
			generation: this.requestedGeneration,
			rules: [],
		};
		this.cancelPending();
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

	private revOf(path: string): number {
		return this.noteRev.get(path) ?? 0;
	}

	/** Record an observed change; clears any deletion marker for the path. */
	private touch(path: string): number {
		const rev = this.revOf(path) + 1;
		this.noteRev.set(path, rev);
		this.tombstones.delete(path);
		return rev;
	}

	private markDeleted(path: string): void {
		const rev = this.revOf(path) + 1;
		this.noteRev.set(path, rev);
		this.tombstones.set(path, rev);
	}

	private static isDescendantOrSelf(path: string, folder: string): boolean {
		return path === folder || path.startsWith(`${folder}/`);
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

	private isReloadStale(myGeneration: number, myPath: string): boolean {
		if (this.disposed) return true;
		if (myGeneration !== this.requestedGeneration) return true;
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
		this.requestedGeneration += 1;
		const myGeneration = this.requestedGeneration;
		this.activeConfigPath = path;
		this.setState({ configStatus: "loading" });
		const file = this.app.vault.getAbstractFileByPath(path);

		if (!(file instanceof TFile)) {
			if (this.isReloadStale(myGeneration, path)) return;
			this.activeSnapshot = { path, generation: myGeneration, rules: [] };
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
			if (this.isReloadStale(myGeneration, path)) return;
			const msg = err instanceof Error ? err.message : String(err);
			this.activeSnapshot = { path, generation: myGeneration, rules: [] };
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

		if (this.isReloadStale(myGeneration, path)) return;

		const result = compileConfigFromText(raw);
		if (this.isReloadStale(myGeneration, path)) return;
		this.activeSnapshot = {
			path,
			generation: myGeneration,
			rules: result.compiledRules,
		};
		const hasErrors = result.configIssues.length > 0;
		const usable = result.configLoaded && result.compiledRules.length > 0;
		let status: ConfigStatus;
		if (!usable && hasErrors) status = "invalid";
		else if (!usable && result.configLoaded) status = "empty";
		else if (!usable) status = "error";
		else if (hasErrors) status = "ready";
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
		return this.state.configLoaded && this.activeSnapshot.rules.length > 0;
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
		// The note changed (or was explicitly re-requested): advance its
		// revision so an in-flight full scan cannot overwrite this update.
		this.touch(file.path);
		if (!this.hasUsableConfig()) return;

		// Synchronous: the active snapshot cannot change mid-call, so stamping
		// with it accurately identifies the rules actually used.
		const snap = this.activeSnapshot;
		const now = Date.now();
		try {
			const built = this.buildDataForFile(file);
			if (built.pending) {
				if (this.disposed) return;
				const pending = new Set(this.state.pendingFiles ?? []);
				pending.add(file.path);
				const outcomes: Record<string, NoteOutcome> = {
					...(this.state.noteOutcomes ?? {}),
				};
				outcomes[file.path] = {
					kind: "pending",
					reason: "metadata",
					checkedAt: now,
					configGeneration: snap.generation,
				};
				this.setState({ pendingFiles: [...pending], noteOutcomes: outcomes });
				return;
			}
			const { matchedRuleIds, issues } = evaluateNote({
				data: built.data,
				rules: [...snap.rules],
				filePath: file.path,
			});

			if (this.disposed) return;

			const next = { ...this.state.issuesByFile };
			const nextErrors = { ...(this.state.fileErrors ?? {}) };
			const pending = new Set(this.state.pendingFiles ?? []);
			pending.delete(file.path);
			const outcomes: Record<string, NoteOutcome> = {
				...(this.state.noteOutcomes ?? {}),
			};
			if (issues.length > 0) {
				next[file.path] = issues;
				outcomes[file.path] = {
					kind: "invalid",
					checkedAt: now,
					matchedRuleIds,
					configGeneration: snap.generation,
				};
			} else if (matchedRuleIds.length === 0) {
				delete next[file.path];
				outcomes[file.path] = {
					kind: "unmatched",
					checkedAt: now,
					matchedRuleIds: [],
					configGeneration: snap.generation,
				};
			} else {
				delete next[file.path];
				outcomes[file.path] = {
					kind: "valid",
					checkedAt: now,
					matchedRuleIds,
					configGeneration: snap.generation,
				};
			}
			delete nextErrors[file.path];
			this.setState({
				issuesByFile: next,
				fileErrors: nextErrors,
				noteOutcomes: outcomes,
				pendingFiles: [...pending],
				configGeneration: snap.generation,
			});
		} catch (err) {
			if (this.disposed) return;
			const msg = err instanceof Error ? err.message : String(err);
			const next = { ...this.state.issuesByFile };
			delete next[file.path];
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
				configGeneration: snap.generation,
			};
			this.setState({
				issuesByFile: next,
				fileErrors: nextErrors,
				noteOutcomes: outcomes,
				pendingFiles: [...pending],
				configGeneration: snap.generation,
			});
		}
	}

	removeFile(path: string): void {
		if (this.disposed) return;
		this.markDeleted(path);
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

	/** Remove every tracked result at or under a folder path. */
	removeFolder(folderPath: string): void {
		if (this.disposed) return;
		const match = (p: string) =>
			ValidationService.isDescendantOrSelf(p, folderPath);
		const next = { ...this.state.issuesByFile };
		const nextErrors = { ...(this.state.fileErrors ?? {}) };
		const outcomes = { ...(this.state.noteOutcomes ?? {}) };
		let pending = this.state.pendingFiles ?? [];
		let changed = false;
		for (const p of Object.keys(next)) {
			if (match(p)) {
				delete next[p];
				changed = true;
			}
		}
		for (const p of Object.keys(nextErrors)) {
			if (match(p)) {
				delete nextErrors[p];
				changed = true;
			}
		}
		for (const p of Object.keys(outcomes)) {
			if (match(p)) {
				delete outcomes[p];
				changed = true;
			}
		}
		const keptPending = pending.filter((p) => !match(p));
		if (keptPending.length !== pending.length) {
			pending = keptPending;
			changed = true;
		}
		for (const p of [...this.noteRev.keys()]) {
			if (match(p)) this.markDeleted(p);
		}
		if (changed || pending !== (this.state.pendingFiles ?? [])) {
			this.setState({
				issuesByFile: next,
				fileErrors: nextErrors,
				noteOutcomes: outcomes,
				pendingFiles: pending,
			});
		}
	}

	renameFile(oldPath: string, newFile: TFile): void {
		if (this.disposed) return;
		this.markDeleted(oldPath);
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

	/**
	 * Validate every eligible note. Concurrent callers join a queue: each
	 * returned promise resolves only after a scan covering their request has
	 * completed. Overlapping scans never run; queued callers coalesce into a
	 * single follow-up scan.
	 */
	async validateVault(): Promise<void> {
		if (this.disposed) return;
		if (this.fullRunInFlight) {
			await new Promise<void>((resolve, reject) => {
				this.runWaiters.push({ resolve, reject });
			});
			return;
		}
		this.fullRunInFlight = true;
		try {
			this.setState({ isRunning: true });
			await this.runScanOnce();
			while (!this.disposed) {
				// One follow-up scan satisfies every caller queued so far.
				const waiters = this.runWaiters.splice(0);
				if (waiters.length === 0) break;
				try {
					await this.runScanOnce();
					for (const w of waiters) w.resolve();
				} catch (err) {
					for (const w of waiters) w.reject(err);
					throw err;
				}
			}
		} finally {
			this.fullRunInFlight = false;
			this.cancelPending();
			if (!this.disposed) {
				try {
					this.setState({ isRunning: false });
				} catch (err) {
					console.error("ValidationService failed to reset running flag:", err);
				}
			} else {
				this.state = { ...this.state, isRunning: false, pendingFiles: [] };
			}
		}
	}

	private async runScanOnce(): Promise<void> {
		if (this.disposed) return;
		const snap = this.activeSnapshot;
		const runGeneration = snap.generation;
		let runPath: string;
		try {
			runPath = this.getSchemaPath();
		} catch {
			runPath = this.activeConfigPath ?? "";
		}

		if (!this.hasUsableConfig()) {
			if (this.disposed) return;
			if (this.activeSnapshot !== snap) return;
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
			this.completedScans += 1;
			return;
		}

		const issuesByFile: Record<string, ValidationIssue[]> = {};
		const fileErrors: Record<string, string> = {};
		const noteOutcomes: Record<string, NoteOutcome> = {};
		const pendingPaths: string[] = [];
		/** Revision observed when each scanned note was read. */
		const readRevs = new Map<string, number>();
		const now = Date.now();
		const files = this.app.vault
			.getMarkdownFiles()
			.filter((f) => this.isEligibleFile(f));
		this.setState({ pendingFiles: files.map((f) => f.path) });

		const BATCH_SIZE = 50;
		for (let i = 0; i < files.length; i += BATCH_SIZE) {
			if (this.disposed) return;
			if (this.activeSnapshot !== snap) return;
			try {
				if (runPath !== this.getSchemaPath()) return;
			} catch {
				return;
			}
			const batch = files.slice(i, i + BATCH_SIZE);
			for (const file of batch) {
				if (this.disposed) return;
				if (this.activeSnapshot !== snap) return;
				readRevs.set(file.path, this.revOf(file.path));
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
					const { matchedRuleIds, issues } = evaluateNote({
						data: built.data,
						rules: [...snap.rules],
						filePath: file.path,
					});
					if (issues.length > 0) {
						issuesByFile[file.path] = issues;
						noteOutcomes[file.path] = {
							kind: "invalid",
							checkedAt: now,
							matchedRuleIds,
							configGeneration: runGeneration,
						};
					} else if (matchedRuleIds.length === 0) {
						noteOutcomes[file.path] = {
							kind: "unmatched",
							checkedAt: now,
							matchedRuleIds: [],
							configGeneration: runGeneration,
						};
					} else {
						noteOutcomes[file.path] = {
							kind: "valid",
							checkedAt: now,
							matchedRuleIds,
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
				if (!this.disposed && this.activeSnapshot === snap) {
					const remaining = files
						.slice(i + BATCH_SIZE)
						.map((f) => f.path);
					// Merge, don't replace: single-file updates for already
					// scanned notes (including pending markers) are newer
					// than this scan's snapshot and must be preserved.
					const merged = new Set([
						...remaining,
						...(this.state.pendingFiles ?? []),
					]);
					this.setState({ pendingFiles: [...merged] });
				}
				await this.yieldScheduler();
			}
		}

		if (this.disposed) return;
		if (this.activeSnapshot !== snap) return;
		try {
			if (runPath !== this.getSchemaPath()) return;
		} catch {
			return;
		}

		// Reconcile: notes touched (edited, deleted, renamed, revalidated)
		// while the scan was paused keep their newer live state. The scan's
		// older snapshot must never overwrite them or resurrect deleted paths.
		// Deletion markers always win over scan data for the same revision.
		const live = this.state;
		const finalIssues = { ...issuesByFile };
		const finalErrors = { ...fileErrors };
		const finalOutcomes = { ...noteOutcomes };
		const finalPending = pendingPaths.filter((p) => {
			const readRev = readRevs.get(p);
			if (readRev === undefined) return true;
			if (this.revOf(p) !== readRev) return false;
			const tomb = this.tombstones.get(p);
			if (tomb !== undefined && tomb > readRev) return false;
			return true;
		});
		const touched = (path: string): boolean => {
			const readRev = readRevs.get(path);
			if (readRev === undefined) return false;
			if (this.revOf(path) !== readRev) return true;
			const tomb = this.tombstones.get(path);
			return tomb !== undefined && tomb > readRev;
		};
		const takeLiveOrDrop = (
			target: Record<string, ValidationIssue[]>,
			source: Record<string, ValidationIssue[]> | undefined,
			path: string,
		) => {
			const entry = source?.[path];
			if (entry !== undefined) target[path] = entry;
			else delete target[path];
		};
		for (const path of new Set([
			...Object.keys(live.issuesByFile),
			...Object.keys(live.fileErrors ?? {}),
			...Object.keys(live.noteOutcomes ?? {}),
			...(live.pendingFiles ?? []),
		])) {
			if (!touched(path)) continue;
			const tomb = this.tombstones.get(path);
			const readRev = readRevs.get(path);
			if (tomb !== undefined && readRev !== undefined && tomb > readRev) {
				delete finalIssues[path];
				delete finalErrors[path];
				delete finalOutcomes[path];
				continue;
			}
			takeLiveOrDrop(finalIssues, live.issuesByFile, path);
			const liveErr = live.fileErrors?.[path];
			if (liveErr !== undefined) {
				finalErrors[path] = liveErr;
			} else {
				delete finalErrors[path];
			}
			const liveOutcome = live.noteOutcomes?.[path];
			if (liveOutcome !== undefined) {
				finalOutcomes[path] = liveOutcome;
			} else {
				delete finalOutcomes[path];
			}
			if ((live.pendingFiles ?? []).includes(path) && !finalPending.includes(path)) {
				finalPending.push(path);
			}
		}
		// Deletions always win: a path deleted after it was read must never
		// be (re)published by this scan, even when it has no live state left
		// to visit in the loop above.
		for (const [path, tomb] of this.tombstones) {
			const readRev = readRevs.get(path);
			if (readRev !== undefined && tomb > readRev) {
				delete finalIssues[path];
				delete finalErrors[path];
				delete finalOutcomes[path];
			}
		}
		// Paths created mid-scan were never read: adopt their live state.
		for (const path of new Set([
			...Object.keys(live.issuesByFile),
			...Object.keys(live.noteOutcomes ?? {}),
		])) {
			if (readRevs.has(path) || this.tombstones.has(path)) continue;
			const liveIssues = live.issuesByFile[path];
			if (liveIssues !== undefined) finalIssues[path] = liveIssues;
			const liveOutcome = live.noteOutcomes?.[path];
			if (liveOutcome !== undefined) {
				finalOutcomes[path] = liveOutcome;
			}
		}
		for (const path of Object.keys(live.fileErrors ?? {})) {
			if (readRevs.has(path) || this.tombstones.has(path)) continue;
			const liveErr = live.fileErrors?.[path];
			if (liveErr !== undefined) finalErrors[path] = liveErr;
		}
		for (const path of live.pendingFiles ?? []) {
			if (readRevs.has(path) || this.tombstones.has(path)) continue;
			if (!finalPending.includes(path)) finalPending.push(path);
		}

		let lastRunStatus: RunStatus = "ok";
		const errCount = Object.keys(finalErrors).length;
		if (errCount > 0) {
			const total = Object.keys(finalOutcomes).length;
			if (total > 0 && errCount >= total) {
				lastRunStatus = "failed";
			} else {
				lastRunStatus = "partial";
			}
		} else if (finalPending.length > 0) {
			lastRunStatus = "partial";
		}

		this.setState({
			issuesByFile: finalIssues,
			fileErrors: finalErrors,
			noteOutcomes: finalOutcomes,
			lastRunAt: Date.now(),
			lastRunStatus,
			lastCompletedGeneration: runGeneration,
			configGeneration: runGeneration,
			pendingFiles: finalPending,
		});
		this.completedScans += 1;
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
