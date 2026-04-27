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

export interface ValidationIssue {
	filePath: string;
	ruleId: string;
	ruleName: string;
	instancePath: string;
	message: string;
	keyword: string;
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
}
