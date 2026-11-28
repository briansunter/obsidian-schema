export type JsonSchema = Record<string, unknown>;

export interface SchemaRule {
	id: string;
	name: string;
	enabled?: boolean;
	selector?: JsonSchema;
	schema: JsonSchema;
}

export interface SchemaConfig {
	version: 1;
	rules: SchemaRule[];
}

export interface NoteFileMeta {
	path: string;
	basename: string;
	extension: "md";
}

export interface NoteValidationData {
	[frontmatterKey: string]: unknown;
	tags: string[];
	$file: NoteFileMeta;
}

export type NoteOutcomeKind = 'pending'|'unmatched'|'valid'|'invalid'|'error'|'stale';

export interface NoteOutcome {
	kind: NoteOutcomeKind;
	checkedAt?: number;
	matchedRuleIds?: string[];
	message?: string;
	reason?: 'metadata'|'not-scanned';
	configGeneration?: number;
	noteRevision?: number;
}

export interface NoteResult {
	configGeneration: number;
	noteRevision: number;
	outcome: NoteOutcome;
}

/** How a full scan ended. Only "completed" means the requested work ran. */
export type ScanCompletion =
	| { kind: "completed"; generation: number }
	| { kind: "superseded" }
	| { kind: "cancelled" }
	| { kind: "failed"; error: unknown };

/** Shared presentation model derived from ValidationState. */
export type ValidationSummaryStatus =
	| "loading"
	| "setup"
	| "config-error"
	| "empty"
	| "validating"
	| "not-validated"
	| "failed"
	| "stale"
	| "partial"
	| "issues"
	| "clean";

export interface ValidationSummary {
	readonly status: ValidationSummaryStatus;
	readonly issueCount: number;
	readonly pendingCount: number;
	readonly errorCount: number;
	/** Notes changed since their last check (dirty, awaiting revalidation). */
	readonly staleCount: number;
	readonly eligibleCount: number;
	readonly coverageKnown: boolean;
	readonly checkedCount: number;
	readonly uncheckedCount: number;
	/** True when results were checked against the active configuration. */
	readonly currentGeneration: boolean;
}

export interface ValidationIssue {
	filePath: string;
	ruleId: string;
	ruleName: string;
	instancePath: string;
	message: string;
	keyword: string;
	jsonPointer?: string;
	schemaPath?: string;
	params?: Record<string,unknown>;
}

export interface ConfigIssue {
	message: string;
	path?: string;
}

export interface ValidationState {
	configIssues: ConfigIssue[];
	issuesByFile: Record<string, ValidationIssue[]>;
	configLoaded: boolean;
	schemaFileExists: boolean;
	lastRunAt?: number;
	isRunning: boolean;
	noteOutcomes?: Record<string, NoteOutcome>;
	fileErrors?: Record<string,string>;
	pendingFiles?: string[];
	/** Genuine metadata-unavailable notes only — never scan progress. */
	scanProgress?: { completed: number; total: number } | null;
	lastRunStatus?: 'ok'|'partial'|'failed'|'not-run';
	lastCompletedGeneration?: number;
	configGeneration?: number;
	configStatus?: 'missing'|'loading'|'ready'|'empty'|'invalid'|'error';
	startupValidation?: 'enabled'|'disabled'|'completed';
}
