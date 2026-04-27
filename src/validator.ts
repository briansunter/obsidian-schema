import type {ErrorObject, ValidateFunction} from "ajv";
import type {NoteValidationData, SchemaRule, ValidationIssue} from "./types";

export interface CompiledRule {
	rule: SchemaRule;
	selector?: ValidateFunction;
	schema: ValidateFunction;
}

function formatAjvError(error: ErrorObject): string {
	const params = error.params as Record<string, unknown>;
	switch (error.keyword) {
		case "required":
			return `must have required property "${String(params.missingProperty)}"`;
		case "enum": {
			const allowed = Array.isArray(params.allowedValues)
				? (params.allowedValues as unknown[]).join(", ")
				: String(params.allowedValues);
			return `must be one of: ${allowed}`;
		}
		case "type":
			return `must be ${String(params.type)}`;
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
		case "minItems":
			return `must contain at least ${String(params.limit)} items`;
		case "maxItems":
			return `must contain at most ${String(params.limit)} items`;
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

function pathLabel(instancePath: string): string {
	if (!instancePath) return "note";
	return instancePath.replace(/^\//, "").replace(/\//g, ".");
}

export function validateNote(args: {
	data: NoteValidationData;
	rules: CompiledRule[];
	filePath: string;
}): ValidationIssue[] {
	const {data, rules, filePath} = args;
	const issues: ValidationIssue[] = [];

	for (const compiled of rules) {
		if (compiled.rule.enabled === false) continue;

		if (compiled.selector) {
			const matches = compiled.selector(data);
			if (!matches) continue;
		}

		const ok = compiled.schema(data);
		if (ok) continue;

		const errors = compiled.schema.errors ?? [];
		for (const err of errors) {
			issues.push({
				filePath,
				ruleId: compiled.rule.id,
				ruleName: compiled.rule.name,
				instancePath: pathLabel(err.instancePath ?? ""),
				message: formatAjvError(err),
				keyword: err.keyword,
			});
		}
	}

	return issues;
}
