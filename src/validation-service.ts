import { type App, getAllTags, TFile } from "obsidian";
import type {
	ConfigIssue,
	NoteFileMeta,
	NoteOutcome,
	ScanCompletion,
	ValidationIssue,
	ValidationState,
	ValidationSummary,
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
	resolve: (completion: ScanCompletion) => void;
	reject: (err: unknown) => void;
}

/** Admission verdict for publishing or validating a path. */
export type Admission =
	| { kind: "accepted"; file: TFile }
	| {
			kind: "excluded";
			reason: "deleted" | "not-found" | "ineligible" | "superseded-identity";
	  }
	| { kind: "error"; error: unknown };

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
	/** Waiters owned by the currently running follow-up scan, if any. */
	private activeFollowUp: Waiter[] | null = null;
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
	/**
	 * Last vault object observed per path. removeFile() deliberately keeps
	 * the old entry so recreation (different object) can be distinguished
	 * from a retained stale reference (same object).
	 */
	private readonly knownIdentity = new Map<string, TFile>();
	/**
	 * Folder-deletion epochs, bumped by removeFolder(). A scan snapshots this
	 * map at start; any path whose ancestor folder epoch changed before
	 * publication is dropped, covering in-flight candidates that were never
	 * individually tracked.
	 */
	private readonly folderGens = new Map<string, number>();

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

	/** Drop queued follow-up scans, settling them as cancelled. */
	cancelPending(): void {
		const waiters = this.runWaiters.splice(0);
		const completion: ScanCompletion = { kind: "cancelled" };
		for (const w of waiters) w.resolve(completion);
		if (this.activeFollowUp !== null) {
			for (const w of this.activeFollowUp) w.resolve(completion);
			this.activeFollowUp = null;
		}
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
		// Settle queued callers AND callers owned by a running follow-up
		// scan (C04): no one observes success for unfinished work.
		const queued = this.runWaiters.splice(0);
		const active = this.activeFollowUp ?? [];
		this.activeFollowUp = null;
		for (const w of [...queued, ...active]) w.resolve({ kind: "cancelled" });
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
		return ValidationService.isEligiblePath(
			file.path,
			file.extension,
			() => this.getSchemaPath(),
			this.activeConfigPath,
		);
	}

	private static isEligiblePath(
		path: string,
		extension: string,
		getSchemaPath: () => string,
		activeConfigPath: string | null,
	): boolean {
		if (extension !== "md") return false;
		try {
			if (path === getSchemaPath()) return false;
		} catch {
			if (activeConfigPath !== null && path === activeConfigPath) return false;
		}
		return true;
	}

	/**
	 * Admission verdict for a path: whether it currently exists with a live
	 * vault identity, remains an eligible note, and is not under a deletion
	 * marker. When `candidate` is non-null, the vault must resolve to that
	 * exact object — a retained reference to a deleted or replaced file is
	 * not proof of anything. A present tombstone still yields to a newly
	 * observed identity (recreation); it only excludes the previously known
	 * object or a currently absent path. Lookup failures are reported as
	 * errors, never silently treated as absence.
	 */
	private checkAdmission(path: string, candidate: TFile | null): Admission {
		let current: unknown;
		try {
			current = this.app.vault.getAbstractFileByPath(path);
		} catch (error) {
			return { kind: "error", error };
		}
		if (!(current instanceof TFile)) {
			return this.tombstones.has(path)
				? { kind: "excluded", reason: "deleted" }
				: { kind: "excluded", reason: "not-found" };
		}
		if (candidate !== null && current !== candidate) {
			return { kind: "excluded", reason: "superseded-identity" };
		}
		if (this.tombstones.has(path)) {
			const known = this.knownIdentity.get(path);
			if (known !== undefined && current === known) {
				return { kind: "excluded", reason: "deleted" };
			}
			// Newly observed identity (or never individually tracked):
			// recreation wins over the historical deletion marker.
		}
		const eligible = ValidationService.isEligiblePath(
			path,
			current.extension,
			() => this.getSchemaPath(),
			this.activeConfigPath,
		);
		if (!eligible) return { kind: "excluded", reason: "ineligible" };
		return { kind: "accepted", file: current };
	}

	private vaultLookup(path: string): TFile | null {
		try {
			const current = this.app.vault.getAbstractFileByPath(path);
			return current instanceof TFile ? current : null;
		} catch {
			return null;
		}
	}

	/**
	 * Lifecycle observation, decoupled from evaluation scheduling: record
	 * that a file currently exists, advance its revision, mark its previous
	 * result stale, and notify subscribers. Callers invoke this on
	 * create/modify/metadata events regardless of the automatic-validation
	 * setting; the setting controls only whether evaluation is scheduled.
	 * A note must never silently keep a "current" result after an observed
	 * change, nor vanish from accounting before its replacement exists.
	 */
	noteObserved(file: TFile): void {
		if (this.disposed) return;
		if (!this.isEligibleFile(file)) return;
		const current = this.vaultLookup(file.path);
		if (current === null) return;
		const rev = this.touch(file.path);
		this.tombstones.delete(file.path);
		this.knownIdentity.set(file.path, current);
		const previous = this.state.noteOutcomes?.[file.path];
		const stale: NoteOutcome = {
			kind: "stale",
			checkedAt: Date.now(),
			matchedRuleIds: previous?.matchedRuleIds ?? [],
			message: "Changed since last check.",
			configGeneration: this.activeSnapshot.generation,
			noteRevision: rev,
		};
		this.setState({
			noteOutcomes: { ...(this.state.noteOutcomes ?? {}), [file.path]: stale },
		});
	}

	/** True when a folder epoch above the path changed since the snapshot. */
	private folderInvalidated(
		path: string,
		epochSnapshot: ReadonlyMap<string, number>,
	): boolean {
		const parts = path.split("/");
		let prefix = "";
		for (let i = 0; i < parts.length - 1; i++) {
			prefix = prefix === "" ? (parts[i] as string) : `${prefix}/${parts[i]}`;
			const then = epochSnapshot.get(prefix) ?? 0;
			const now = this.folderGens.get(prefix) ?? 0;
			if (now !== then) return true;
		}
		return false;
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
		// Admission before any lifecycle mutation: a retained reference to a
		// deleted or replaced file must not clear deletion state (C03), and a
		// vault lookup failure must surface as an error, not silent absence.
		const admission = this.checkAdmission(file.path, file);
		if (admission.kind === "error") {
			this.recordAdmissionError(file.path, admission.error);
			return;
		}
		if (admission.kind !== "accepted") {
			if (admission.reason === "superseded-identity") {
				// The path exists under a new identity: observe reality (no
				// evaluation of either object here) and let events or a scan
				// validate the current file.
				this.noteObserved(file);
				return;
			}
			this.removeFile(file.path);
			return;
		}
		// The note changed (or was explicitly re-requested): advance its
		// revision so an in-flight full scan cannot overwrite this update.
		const myRev = this.touch(file.path);
		this.tombstones.delete(file.path);
		this.knownIdentity.set(file.path, file);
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
					noteRevision: myRev,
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
					noteRevision: myRev,
				};
			} else if (matchedRuleIds.length === 0) {
				delete next[file.path];
				outcomes[file.path] = {
					kind: "unmatched",
					checkedAt: now,
					matchedRuleIds: [],
					configGeneration: snap.generation,
					noteRevision: myRev,
				};
			} else {
				delete next[file.path];
				outcomes[file.path] = {
					kind: "valid",
					checkedAt: now,
					matchedRuleIds,
					configGeneration: snap.generation,
					noteRevision: myRev,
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
				noteRevision: myRev,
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

	/** Record a vault-lookup failure as a run-visible error (C05). */
	private recordAdmissionError(path: string, error: unknown): void {
		if (this.disposed) return;
		const msg = error instanceof Error ? error.message : String(error);
		const full = `Could not check "${path}": ${msg}`;
		const nextErrors = { ...(this.state.fileErrors ?? {}), [path]: full };
		const outcomes: Record<string, NoteOutcome> = {
			...(this.state.noteOutcomes ?? {}),
		};
		outcomes[path] = {
			kind: "error",
			message: full,
			checkedAt: Date.now(),
			configGeneration: this.activeSnapshot.generation,
			noteRevision: this.revOf(path),
		};
		const pending = new Set(this.state.pendingFiles ?? []);
		pending.delete(path);
		this.setState({
			fileErrors: nextErrors,
			noteOutcomes: outcomes,
			pendingFiles: [...pending],
		});
	}

	/** Record a lookup failure found mid-scan as a run-visible error. */
	private recordScanAdmissionError(
		path: string,
		error: unknown,
		fileErrors: Record<string, string>,
		noteOutcomes: Record<string, NoteOutcome>,
		checkedAt: number,
		generation: number,
	): void {
		const msg = error instanceof Error ? error.message : String(error);
		const full = `Could not check "${path}": ${msg}`;
		fileErrors[path] = full;
		noteOutcomes[path] = {
			kind: "error",
			message: full,
			checkedAt,
			configGeneration: generation,
			noteRevision: this.revOf(path),
		};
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
		// Bump the epoch first so in-flight scans drop these candidates even
		// when they were never individually tracked in noteRev.
		this.folderGens.set(folderPath, (this.folderGens.get(folderPath) ?? 0) + 1);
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
	 * Validate every eligible note. Concurrent callers join a queue and each
	 * promise settles with the completion covering their request: overlapping
	 * scans never run, and queued callers coalesce into follow-up scans.
	 * Superseded follow-ups transparently re-queue onto the replacement
	 * configuration, so callers observe completed/cancelled/failed — never a
	 * silent success for untried work. Thrown failures reject.
	 */
	async validateVault(): Promise<ScanCompletion> {
		if (this.disposed) return { kind: "cancelled" };
		if (this.fullRunInFlight) {
			return new Promise<ScanCompletion>((resolve, reject) => {
				this.runWaiters.push({ resolve, reject });
			});
		}
		this.fullRunInFlight = true;
		let completion: ScanCompletion = { kind: "cancelled" };
		try {
			this.setState({ isRunning: true });
			completion = await this.runScanOnce();
			while (!this.disposed && completion.kind !== "failed") {
				// One follow-up scan satisfies every caller queued so far.
				const waiters = this.runWaiters.splice(0);
				if (waiters.length === 0) break;
				this.activeFollowUp = waiters;
				try {
					completion = await this.runScanOnce();
				} catch (err) {
					// Own the local group: the outer catch only sees callers
					// queued *during* the follow-up. Without this, follow-up
					// callers would strand on failure (D02).
					for (const w of waiters) w.reject(err);
					throw err;
				} finally {
					this.activeFollowUp = null;
				}
				if (completion.kind === "completed") {
					for (const w of waiters) w.resolve(completion);
				} else if (completion.kind === "cancelled") {
					for (const w of waiters) w.resolve(completion);
					break;
				} else if (completion.kind === "superseded") {
					// Move onto the replacement generation instead of
					// reporting a stale success.
					this.runWaiters.unshift(...waiters);
				}
			}
			return completion;
		} catch (err) {
			// Fatal failure outside the per-file boundary: every queued caller
			// must observe failure, never success, and the run must read as
			// failed rather than silently idle with transient pending state.
			const waiters = this.runWaiters.splice(0);
			for (const w of waiters) w.reject(err);
			completion = { kind: "failed", error: err };
			if (!this.disposed) {
				try {
					this.setState({
						lastRunStatus: "failed",
						pendingFiles: [],
						scanProgress: null,
					});
				} catch (stateErr) {
					console.error("ValidationService failed to record run failure:", stateErr);
				}
			}
			throw err;
		} finally {
			this.fullRunInFlight = false;
			// Any waiter still queued was never covered by a scan: reject
			// explicitly rather than reporting success for untried work.
			const orphaned = this.runWaiters.splice(0);
			for (const w of orphaned) {
				w.reject(new Error("Validation scan did not complete."));
			}
			if (!this.disposed) {
				try {
					this.setState({ isRunning: false, scanProgress: null });
				} catch (err) {
					console.error("ValidationService failed to reset running flag:", err);
				}
			} else {
				this.state = { ...this.state, isRunning: false, pendingFiles: [] };
			}
		}
	}

	private async runScanOnce(): Promise<ScanCompletion> {
		if (this.disposed) return { kind: "cancelled" };
		const snap = this.activeSnapshot;
		const runGeneration = snap.generation;
		let runPath: string;
		try {
			runPath = this.getSchemaPath();
		} catch {
			runPath = this.activeConfigPath ?? "";
		}

		if (!this.hasUsableConfig()) {
			if (this.disposed) return { kind: "cancelled" };
			if (this.activeSnapshot !== snap) return { kind: "superseded" };
			try {
				if (runPath !== this.getSchemaPath()) return { kind: "superseded" };
			} catch {
				return { kind: "superseded" };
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
				scanProgress: null,
			});
			this.completedScans += 1;
			return { kind: "completed", generation: runGeneration };
		}

		const issuesByFile: Record<string, ValidationIssue[]> = {};
		const fileErrors: Record<string, string> = {};
		const noteOutcomes: Record<string, NoteOutcome> = {};
		const pendingPaths: string[] = [];
		/** Revision observed when each scanned note was read. */
		const readRevs = new Map<string, number>();
		/** Vault object identity per candidate, for recreation detection. */
		const candidates = new Map<string, TFile>();
		/** Folder-deletion epochs at scan start (B02). */
		const epochSnapshot = new Map(this.folderGens);
		const now = Date.now();
		const files = this.app.vault
			.getMarkdownFiles()
			.filter((f) => this.isEligibleFile(f));
		for (const f of files) candidates.set(f.path, f);
		// Progress only; pendingFiles keeps genuine metadata-pending markers.
		this.setState({
			scanProgress: { completed: 0, total: files.length },
		});

		const BATCH_SIZE = 50;
		for (let i = 0; i < files.length; i += BATCH_SIZE) {
			if (this.disposed) return { kind: "cancelled" };
			if (this.activeSnapshot !== snap) return { kind: "superseded" };
			try {
				if (runPath !== this.getSchemaPath()) return { kind: "superseded" };
			} catch {
				return { kind: "superseded" };
			}
			const batch = files.slice(i, i + BATCH_SIZE);
			// Metadata-pendings found by this batch, published at the yield
			// below so retries can discover them while the scan is paused.
			const batchPending: string[] = [];
			for (const file of batch) {
				if (this.disposed) return { kind: "cancelled" };
				if (this.activeSnapshot !== snap) return { kind: "superseded" };
				// Re-enforce admission at read time: the candidate may have
				// been deleted, recreated, renamed, or excluded while paused.
				// A newly observed identity clears a historical deletion
				// marker so restored files are discovered (C01).
				const admission = this.checkAdmission(file.path, file);
				if (admission.kind === "error") {
					// Tracked as read so publication keeps (rather than
					// drops) this run-visible error.
					readRevs.set(file.path, this.revOf(file.path));
					this.recordScanAdmissionError(
						file.path,
						admission.error,
						fileErrors,
						noteOutcomes,
						now,
						runGeneration,
					);
					continue;
				}
				if (admission.kind !== "accepted") continue;
				if (this.tombstones.has(file.path)) {
					this.touch(file.path);
					this.tombstones.delete(file.path);
				}
				this.knownIdentity.set(file.path, admission.file);
				const readRev = this.revOf(file.path);
				readRevs.set(file.path, readRev);
				try {
					const built = this.buildDataForFile(file);
					if (built.pending) {
						pendingPaths.push(file.path);
						batchPending.push(file.path);
						noteOutcomes[file.path] = {
							kind: "pending",
							reason: "metadata",
							checkedAt: now,
							configGeneration: runGeneration,
							noteRevision: readRev,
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
							noteRevision: readRev,
						};
					} else if (matchedRuleIds.length === 0) {
						noteOutcomes[file.path] = {
							kind: "unmatched",
							checkedAt: now,
							matchedRuleIds: [],
							configGeneration: runGeneration,
							noteRevision: readRev,
						};
					} else {
						noteOutcomes[file.path] = {
							kind: "valid",
							checkedAt: now,
							matchedRuleIds,
							configGeneration: runGeneration,
							noteRevision: readRev,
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
						noteRevision: readRev,
					};
				}
			}

			if (i + BATCH_SIZE < files.length) {
				if (!this.disposed && this.activeSnapshot === snap) {
					// Union only: single-file resolutions that happened inside
					// subscriber notifications below can only remove entries
					// afterwards, never resurrect them here.
					const merged = new Set([
						...(this.state.pendingFiles ?? []),
						...batchPending,
					]);
					this.setState({
						pendingFiles: [...merged],
						scanProgress: {
							completed: Math.min(i + BATCH_SIZE, files.length),
							total: files.length,
						},
					});
				}
				await this.yieldScheduler();
			}
		}

		if (this.disposed) return { kind: "cancelled" };
		if (this.activeSnapshot !== snap) return { kind: "superseded" };
		try {
			if (runPath !== this.getSchemaPath()) return { kind: "superseded" };
		} catch {
			return { kind: "superseded" };
		}

		// Reconcile: every published result — scan-computed or imported from
		// live state — passes one admission rule: the path was read by this
		// scan (or observably created after it started), still exists with a
		// live vault identity, remains an eligible note, sits under no
		// deleted folder epoch, and carries this scan's configuration.
		// A live result additionally needs a noteRevision proving it was
		// written after the latest lifecycle event for that path (C02):
		// folder deletion invalidates older results, not results produced
		// for a restored file afterwards.
		const live = this.state;
		const finalIssues = { ...issuesByFile };
		const finalErrors = { ...fileErrors };
		const finalOutcomes = { ...noteOutcomes };
		const dropAll = (path: string) => {
			delete finalIssues[path];
			delete finalErrors[path];
			delete finalOutcomes[path];
		};
		const epochDropped = (path: string): boolean =>
			this.folderInvalidated(path, epochSnapshot);
		const liveOutcomeIsCurrent = (path: string): boolean => {
			const outcome = live.noteOutcomes?.[path];
			return (
				outcome !== undefined && outcome.noteRevision === this.revOf(path)
			);
		};
		const checkLive = (path: string): Admission =>
			this.checkAdmission(path, null);
		// Scan-computed entries: drop anything touched (live wins below),
		// deleted, folder-invalidated, or no longer admittable.
		for (const path of Object.keys(finalOutcomes)) {
			const readRev = readRevs.get(path);
			if (readRev === undefined) {
				dropAll(path);
				continue;
			}
			if (this.tombstones.has(path)) {
				dropAll(path);
				continue;
			}
			if (epochDropped(path)) {
				dropAll(path);
				continue;
			}
			if (this.revOf(path) !== readRev) {
				// Touched mid-scan: live state wins (merged below).
				dropAll(path);
				continue;
			}
			const verdict = this.checkAdmission(path, candidates.get(path) ?? null);
			if (verdict.kind === "error") {
				dropAll(path);
				this.recordScanAdmissionError(
					path,
					verdict.error,
					finalErrors,
					finalOutcomes,
					now,
					runGeneration,
				);
			} else if (verdict.kind !== "accepted") {
				dropAll(path);
			}
		}
		for (const path of Object.keys(finalIssues)) {
			if (!(path in finalOutcomes)) {
				const verdict = this.checkAdmission(path, candidates.get(path) ?? null);
				if (verdict.kind === "error") {
					this.recordScanAdmissionError(
						path,
						verdict.error,
						finalErrors,
						finalOutcomes,
						now,
						runGeneration,
					);
				}
				delete finalIssues[path];
			}
		}
		const finalPending: string[] = [];
		for (const p of pendingPaths) {
			const readRev = readRevs.get(p);
			if (readRev === undefined) continue;
			if (this.tombstones.has(p)) continue;
			if (epochDropped(p)) continue;
			if (this.revOf(p) !== readRev) continue;
			const verdict = this.checkAdmission(p, candidates.get(p) ?? null);
			if (verdict.kind === "error") {
				this.recordScanAdmissionError(
					p,
					verdict.error,
					finalErrors,
					finalOutcomes,
					now,
					runGeneration,
				);
				continue;
			}
			if (verdict.kind !== "accepted") continue;
			finalPending.push(p);
		}
		const touched = (path: string): boolean => {
			const readRev = readRevs.get(path);
			if (readRev === undefined) return false;
			return this.revOf(path) !== readRev;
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
		// Notes touched mid-scan: live state is newer — adopt it when still
		// admittable and proven current by revision equality. The revision
		// proof already orders the live result after every lifecycle event
		// (including folder deletion, which advances tracked revisions), so
		// an old folder snapshot must not veto a newer live result produced
		// after restoration (D01). Otherwise drop the scan's older snapshot.
		for (const path of new Set([
			...Object.keys(live.issuesByFile),
			...Object.keys(live.fileErrors ?? {}),
			...Object.keys(live.noteOutcomes ?? {}),
			...(live.pendingFiles ?? []),
		])) {
			if (!touched(path)) continue;
			if (this.tombstones.has(path)) {
				dropAll(path);
				continue;
			}
			const verdict = checkLive(path);
			if (verdict.kind === "error") {
				dropAll(path);
				this.recordScanAdmissionError(
					path,
					verdict.error,
					finalErrors,
					finalOutcomes,
					now,
					runGeneration,
				);
				continue;
			}
			if (verdict.kind !== "accepted" || !liveOutcomeIsCurrent(path)) {
				dropAll(path);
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
		// Paths never read by this scan: adopt live state only with proof it
		// belongs here — current existence, eligibility, no deletion marker,
		// a current noteRevision, and an outcome stamped with this scan's
		// configuration. Absence from the read set alone proves nothing
		// (excluded, removed, or stale). Revision currency (not the scan's
		// folder snapshot) judges post-restoration results (D01).
		const adoptable = (path: string): boolean => {
			if (readRevs.has(path)) return false;
			if (this.tombstones.has(path)) return false;
			const verdict = checkLive(path);
			if (verdict.kind !== "accepted") return false;
			if (!liveOutcomeIsCurrent(path)) return false;
			return live.noteOutcomes?.[path]?.configGeneration === runGeneration;
		};
		for (const path of new Set([
			...Object.keys(live.issuesByFile),
			...Object.keys(live.noteOutcomes ?? {}),
		])) {
			if (!adoptable(path)) continue;
			const liveIssues = live.issuesByFile[path];
			if (liveIssues !== undefined) finalIssues[path] = liveIssues;
			const liveOutcome = live.noteOutcomes?.[path];
			if (liveOutcome !== undefined) {
				finalOutcomes[path] = liveOutcome;
			}
		}
		for (const path of Object.keys(live.fileErrors ?? {})) {
			if (!adoptable(path)) continue;
			const liveErr = live.fileErrors?.[path];
			if (liveErr !== undefined) finalErrors[path] = liveErr;
		}
		for (const path of live.pendingFiles ?? []) {
			if (readRevs.has(path)) continue;
			if (this.tombstones.has(path)) continue;
			if (epochDropped(path)) continue;
			const verdict = checkLive(path);
			if (verdict.kind !== "accepted") continue;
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
			scanProgress: null,
		});
		this.completedScans += 1;
		return { kind: "completed", generation: runGeneration };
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

	/**
	 * One shared presentation model derived from ValidationState. Every
	 * surface (results view scopes, toolbar, status bar) should derive its
	 * wording from this instead of duplicating partial checks. Cleanliness
	 * requires coverage plus freshness: every eligible note has a current
	 * evaluated result (or an explicitly accounted-for incomplete state),
	 * checked against the active configuration. No recorded issues is
	 * necessary but not sufficient for a clean verdict.
	 */
	getValidationSummary(): ValidationSummary {
		const state = this.state;
		const activeGen = this.activeSnapshot.generation;
		const issueCount = this.totalIssueCount();
		const pendingCount = (state.pendingFiles ?? []).length;
		const errorCount = Object.keys(state.fileErrors ?? {}).length;
		const outcomes = state.noteOutcomes ?? {};
		const staleCount = Object.values(outcomes).filter(
			(o) => o.kind === "stale",
		).length;
		const outcomeGens = new Set(
			Object.values(outcomes).map((o) => o.configGeneration),
		);
		const currentGeneration =
			(state.lastCompletedGeneration ?? activeGen) === activeGen &&
			(outcomeGens.size === 0 ||
				(outcomeGens.size === 1 && outcomeGens.has(activeGen)));
		// Scope coverage: notes with a current evaluated result.
		let eligibleCount = 0;
		let coverageKnown = true;
		try {
			eligibleCount = this.app.vault
				.getMarkdownFiles()
				.filter((f) => this.isEligibleFile(f)).length;
		} catch {
			coverageKnown = false;
		}
		let checkedCount = 0;
		for (const [path, o] of Object.entries(outcomes)) {
			if (
				(o.kind === "valid" ||
					o.kind === "invalid" ||
					o.kind === "unmatched") &&
				o.configGeneration === activeGen &&
				o.noteRevision === this.revOf(path)
			) {
				checkedCount++;
			}
		}
		const accountedIncomplete = pendingCount + errorCount + staleCount;
		const uncheckedCount = coverageKnown
			? Math.max(0, eligibleCount - checkedCount - accountedIncomplete)
			: 0;
		const base = {
			issueCount,
			pendingCount,
			errorCount,
			staleCount,
			eligibleCount,
			checkedCount,
			uncheckedCount,
			currentGeneration,
		};
		if (!state.schemaFileExists) return { status: "setup", ...base };
		if (
			state.configIssues.length > 0 ||
			state.configStatus === "invalid" ||
			state.configStatus === "error"
		) {
			return { status: "config-error", ...base };
		}
		if (state.configStatus === "empty") {
			return { status: "empty", ...base };
		}
		if (state.isRunning) {
			return { status: "validating", ...base };
		}
		if (state.lastRunStatus === "failed") {
			return { status: "failed", ...base };
		}
		if (
			state.lastRunStatus === "not-run" &&
			Object.keys(outcomes).length === 0
		) {
			return { status: "not-validated", ...base };
		}
		if (!currentGeneration || staleCount > 0) {
			return { status: "stale", ...base };
		}
		// Current incompleteness is derived from live state, not from the
		// historical run status: completed pending work reconciles a past
		// partial run (D06), while unchecked notes block clean (D05).
		if (
			pendingCount > 0 ||
			errorCount > 0 ||
			(coverageKnown && uncheckedCount > 0)
		) {
			return { status: "partial", ...base };
		}
		if (issueCount > 0) {
			return { status: "issues", ...base };
		}
		return { status: "clean", ...base };
	}
}

export type { ConfigIssue, ValidationIssue };
