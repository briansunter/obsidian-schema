import type { SchemaIssue as ErrorObject, ValidateFunction } from "./draft7";
import type { NoteValidationData, SchemaRule, ValidationIssue } from "./types";

export interface CompiledRule {
	rule: SchemaRule;
	selector?: ValidateFunction;
	schema: ValidateFunction;
}

/** Render a constraint value for a message: strings bare, everything else as JSON. */
function formatValue(value: unknown): string {
	return typeof value === "string" ? value : JSON.stringify(value) ?? String(value);
}

function formatSchemaError(error: ErrorObject): string {
	const message = formatKeyword(error);
	const name = error.params.propertyName;
	return typeof name === "string" ? `property name ${JSON.stringify(name)} ${message}` : message;
}

function formatKeyword(error: ErrorObject): string {
	const params = error.params;
	switch (error.keyword) {
		case "required":
			return `must have required property "${String(params.missingProperty)}"`;
		case "enum": {
			const allowed = Array.isArray(params.allowedValues)
				? (params.allowedValues as unknown[]).map(formatValue).join(", ")
				: formatValue(params.allowedValues);
			return `must be one of: ${allowed}`;
		}
		case "type":
			return `must be ${formatTypeParam(params.type)}`;
		case "format":
			return `must match format "${String(params.format)}"`;
		case "minLength":
			return `must be at least ${String(params.limit)} characters`;
		case "maxLength":
			return `must be at most ${String(params.limit)} characters`;
		case "minimum":
			return `must be >= ${String(params.limit)}`;
		case "maximum":
			return `must be <= ${String(params.limit)}`;
		case "exclusiveMinimum":
			return `must be > ${String(params.limit)}`;
		case "exclusiveMaximum":
			return `must be < ${String(params.limit)}`;
		case "multipleOf":
			return `must be a multiple of ${String(params.limit)}`;
		case "not":
			return `must not match the "not" schema`;
		case "false":
			return `is not allowed`;
		case "if":
			return `must match the "${params.branch === "else" ? "else" : "then"}" schema`;
		case "dependencies":
			return typeof params.property === "string" && typeof params.missingProperty === "string"
				? `must have property "${params.missingProperty}" when "${params.property}" is present`
				: `must satisfy the dependencies schema`;
		case "propertyNames":
			return `must only have property names allowed by propertyNames`;
		case "additionalItems":
			return `must not have additional items`;
		case "minItems":
			return `must contain at least ${String(params.limit)} items`;
		case "maxItems":
			return `must contain at most ${String(params.limit)} items`;
		case "uniqueItems":
			return `must only contain unique items`;
		case "minProperties":
			return `must have at least ${String(params.limit)} properties`;
		case "maxProperties":
			return `must have at most ${String(params.limit)} properties`;
		case "pattern":
			return `must match pattern ${String(params.pattern)}`;
		case "additionalProperties":
			return `must not have additional property "${String(params.additionalProperty)}"`;
		case "const":
			return `must equal ${JSON.stringify(params.allowedValue)}`;
		case "contains":
			return `must contain a matching item`;
		default:
			return error.message ?? `failed ${error.keyword} check`;
	}
}

function isComposite(error: ErrorObject): boolean {
	return error.keyword === "anyOf" || error.keyword === "oneOf";
}

/** Ajv's composite schemaPath already includes the anyOf/oneOf keyword. */
function isBranchError(error: ErrorObject, composite: ErrorObject): boolean {
	const parent = composite.instancePath;
	return error.schemaPath.startsWith(`${composite.schemaPath}/`) &&
		(error.instancePath === parent || error.instancePath.startsWith(`${parent}/`));
}

function compositeMessage(error: ErrorObject, branches: ErrorObject[]): string {
	if (branches.length === 0) return formatSchemaError(error);
	const names: string[] = [];
	for (const branch of branches) {
		const name = (branch.params).missingProperty;
		if (branch.keyword !== "required" || typeof name !== "string" || names.includes(name)) {
			return formatSchemaError(error);
		}
		names.push(name);
	}
	const quoted = names.map((name) => JSON.stringify(name));
	return error.keyword === "anyOf"
		? `must have required property ${quoted.join(" or ")}`
		: `must have exactly one of the required properties ${quoted.join(", ")}`;
}

/** Render an Ajv `type` param (single type, array of types, or comma-joined multi-type) as prose. */
function formatTypeParam(type: unknown): string {
	let parts: string[];
	if (Array.isArray(type)) {
		parts = type.map(String);
	} else if (typeof type === "string") {
		parts = type.split(",");
	} else {
		return JSON.stringify(type);
	}
	parts = parts.map((p) => p.trim()).filter((p) => p.length > 0);
	if (parts.length <= 1) return parts[0] ?? String(type);
	if (parts.length === 2) return `${parts[0]} or ${parts[1]}`;
	const head = parts.slice(0, -1).join(", ");
	const tail = parts[parts.length - 1];
	return `${head}, or ${tail}`;
}

export interface RichValidationIssue extends ValidationIssue {
	jsonPointer?: string;
	schemaPath?: string;
	params?: Record<string, unknown>;
}

export function decodeJsonPointer(pointer: string): string[] {
	if (!pointer) return [];
	if (pointer[0] !== "/") {
		// Defensive: not a standard pointer — treat as a single escaped segment.
		return [pointer.replace(/~1/g, "/").replace(/~0/g, "~")];
	}
	return pointer
		.split("/")
		.slice(1)
		.map((seg) => seg.replace(/~1/g, "/").replace(/~0/g, "~"));
}

const IDENTIFIER_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const ARRAY_INDEX_RE = /^(0|[1-9][0-9]*)$/;

/** Render a decoded JSON Pointer as a display label with bracket notation. Root "" -> "note". */
export function formatInstancePath(pointer: string): string {
	const segs = decodeJsonPointer(pointer);
	if (segs.length === 0) return "note";
	let out = "";
	segs.forEach((seg, idx) => {
		if (ARRAY_INDEX_RE.test(seg)) {
			out += `[${seg}]`;
			return;
		}
		if (IDENTIFIER_RE.test(seg)) {
			out += idx === 0 ? seg : `.${seg}`;
			return;
		}
		const bracket = `[${JSON.stringify(seg)}]`;
		out += bracket;
	});
	return out;
}

export function pathLabel(instancePath: string): string {
	return formatInstancePath(instancePath);
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
	return (
		!!value &&
		(typeof value === "object" || typeof value === "function") &&
		typeof (value as { then?: unknown }).then === "function"
	);
}

function assertSyncValidator(fn: ValidateFunction, where: string): void {
	if ((fn as unknown as { $async?: unknown }).$async === true) {
		throw new Error(
			`Async validator (${where}) is not supported: $async:true schemas must be rejected at config compile time.`,
		);
	}
}

function callSyncValidator(
	fn: ValidateFunction,
	data: unknown,
	where: string,
): boolean {
	assertSyncValidator(fn, where);
	const result = (fn as (d: unknown) => unknown)(data);
	if (isThenable(result)) {
		throw new Error(
			`Async validator result (${where}) is not supported: validator returned a Promise.`,
		);
	}
	return !!result;
}

export interface EvaluationResult {
	/** Ids of enabled rules whose selector matched (assertion may still pass). */
	matchedRuleIds: string[];
	issues: RichValidationIssue[];
}

export function evaluateNote(args: {
	data: NoteValidationData;
	rules: CompiledRule[];
	filePath: string;
}): EvaluationResult {
	const { data, rules, filePath } = args;
	const issues: RichValidationIssue[] = [];
	const matchedRuleIds: string[] = [];

	for (const compiled of rules) {
		if (compiled.rule.enabled === false) continue;

		if (compiled.selector) {
			const matches = callSyncValidator(
				compiled.selector,
				data,
				`selector for rule "${compiled.rule.id}"`,
			);
			if (!matches) continue;
		}
		matchedRuleIds.push(compiled.rule.id);

		const ok = callSyncValidator(
			compiled.schema,
			data,
			`schema for rule "${compiled.rule.id}"`,
		);
		if (ok) continue;

		const errors = compiled.schema.errors ?? [];
		const composites = errors.filter(isComposite);
		for (const err of errors) {
			if (composites.some((composite) => isBranchError(err, composite))) continue;
			const branches = isComposite(err) ? errors.filter((candidate) => isBranchError(candidate, err)) : [];
			issues.push({
				filePath,
				ruleId: compiled.rule.id,
				ruleName: compiled.rule.name,
				instancePath: formatInstancePath(err.instancePath ?? ""),
				message: isComposite(err) ? compositeMessage(err, branches) : formatSchemaError(err),
				keyword: err.keyword,
				jsonPointer: err.instancePath ?? "",
				schemaPath: err.schemaPath,
				params: { ...((err.params) ?? {}) },
			});
		}
	}

	return { matchedRuleIds, issues };
}

export function validateNote(args: {
	data: NoteValidationData;
	rules: CompiledRule[];
	filePath: string;
}): RichValidationIssue[] {
	return evaluateNote(args).issues;
}
