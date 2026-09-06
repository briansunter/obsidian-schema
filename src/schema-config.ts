import Ajv from "ajv";
import addFormats from "ajv-formats";
import type {ConfigIssue, SchemaConfig, SchemaRule} from "./types";
import type {CompiledRule} from "./validator";

export interface CompiledConfig {
	compiledRules: CompiledRule[];
	configIssues: ConfigIssue[];
	configLoaded: boolean;
}

export function createAjv(): Ajv {
	const ajv = new Ajv({allErrors: true, strict: false, coerceTypes: false});
	addFormats(ajv);
	return ajv;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function describeRulePath(rule: Partial<SchemaRule>, index: number): string {
	const id = typeof rule.id === "string" && rule.id.length > 0 ? rule.id : `[${index}]`;
	return `rules.${id}`;
}

export function compileConfigFromText(rawText: string): CompiledConfig {
	const issues: ConfigIssue[] = [];

	let parsed: unknown;
	try {
		parsed = JSON.parse(rawText);
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		return {
			compiledRules: [],
			configIssues: [{message: `Schema config is not valid JSON: ${message}`}],
			configLoaded: true,
		};
	}

	if (!isPlainObject(parsed)) {
		return {
			compiledRules: [],
			configIssues: [{message: "Schema config must be a JSON object."}],
			configLoaded: true,
		};
	}

	const config = parsed as Partial<SchemaConfig>;
	// Unknown top-level fields are intentionally ignored (forward-compatible).

	if (config.version !== 1) {
		issues.push({
			message: `Schema config "version" must be 1 (got ${JSON.stringify(config.version)}).`,
			path: "version",
		});
		// Fail-closed: do not run v1 assumptions on unknown versions.
		return {compiledRules: [], configIssues: issues, configLoaded: true};
	}

	if (!Array.isArray(config.rules)) {
		issues.push({
			message: 'Schema config must include a "rules" array.',
			path: "rules",
		});
		return {compiledRules: [], configIssues: issues, configLoaded: true};
	}

	const compiledRules: CompiledRule[] = [];
	const seenIds = new Set<string>();

	for (let i = 0; i < config.rules.length; i++) {
		const raw = config.rules[i] as Partial<SchemaRule> | undefined;
		const rulePath = describeRulePath(raw ?? {}, i);

		if (!isPlainObject(raw)) {
			issues.push({message: "Rule must be an object.", path: rulePath});
			continue;
		}

		if (typeof raw.id !== "string" || raw.id.trim().length === 0) {
			issues.push({message: "Rule is missing required non-blank string field \"id\".", path: rulePath});
			continue;
		}

		if (seenIds.has(raw.id)) {
			issues.push({message: `Rule "${raw.id}" is defined more than once.`, path: rulePath});
			continue;
		}
		seenIds.add(raw.id);

		if (typeof raw.name !== "string" || raw.name.trim().length === 0) {
			issues.push({
				message: `Rule "${raw.id}" is missing required non-blank string field "name".`,
				path: `${rulePath}.name`,
			});
			continue;
		}

		if (raw.enabled !== undefined && typeof raw.enabled !== "boolean") {
			issues.push({
				message: `Rule "${raw.id}" field "enabled" must be a boolean (got ${JSON.stringify(raw.enabled)}).`,
				path: `${rulePath}.enabled`,
			});
			continue;
		}

		if (typeof raw.schema === "boolean") {
			issues.push({
				message: `Rule "${raw.id}" schema must be a JSON Schema object.`,
				path: `${rulePath}.schema`,
			});
			continue;
		}
		if (!isPlainObject(raw.schema)) {
			issues.push({
				message: `Rule "${raw.id}" is missing required object field "schema".`,
				path: `${rulePath}.schema`,
			});
			continue;
		}

		// Within-rule $id collision policy: selector and schema share one Ajv
		// instance, so identical $ids would collide. Reject explicitly.
		// Cross-rule reuse stays allowed (per-rule Ajv instances).
		const selectorId =
			isPlainObject(raw.selector) &&
			typeof (raw.selector as Record<string, unknown>).$id === "string"
				? ((raw.selector as Record<string, unknown>).$id as string)
				: undefined;
		const schemaId =
			typeof (raw.schema as Record<string, unknown>).$id === "string"
				? ((raw.schema as Record<string, unknown>).$id as string)
				: undefined;
		if (
			selectorId !== undefined &&
			schemaId !== undefined &&
			selectorId === schemaId
		) {
			issues.push({
				message: `Rule "${raw.id}" selector and schema must not share the same $id ${JSON.stringify(selectorId)}.`,
				path: rulePath,
			});
			continue;
		}

		const ajv = createAjv();

		let selectorFn;
		if (raw.selector !== undefined) {
			if (!isPlainObject(raw.selector)) {
				issues.push({
					message: `Rule "${raw.id}" selector must be a JSON Schema object.`,
					path: `${rulePath}.selector`,
				});
				continue;
			}
			try {
				selectorFn = ajv.compile(raw.selector);
			} catch (err) {
				const msg = err instanceof Error ? err.message : String(err);
				issues.push({
					message: `Rule "${raw.id}" selector failed to compile: ${msg}`,
					path: `${rulePath}.selector`,
				});
				continue;
			}
			if ((selectorFn as unknown as { $async?: unknown }).$async === true) {
				issues.push({
					message: `Rule "${raw.id}" selector must not use async schema ($async:true). Async validators are not supported.`,
					path: `${rulePath}.selector`,
				});
				continue;
			}
		}

		let schemaFn;
		try {
			schemaFn = ajv.compile(raw.schema);
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			issues.push({
				message: `Rule "${raw.id}" schema failed to compile: ${msg}`,
				path: `${rulePath}.schema`,
			});
			continue;
		}
		if ((schemaFn as unknown as { $async?: unknown }).$async === true) {
			issues.push({
				message: `Rule "${raw.id}" schema must not use async schema ($async:true). Async validators are not supported.`,
				path: `${rulePath}.schema`,
			});
			continue;
		}

		compiledRules.push({
			rule: {
				id: raw.id,
				name: raw.name,
				enabled: raw.enabled,
				selector: raw.selector,
				schema: raw.schema,
			},
			selector: selectorFn,
			schema: schemaFn,
		});
	}

	return {compiledRules, configIssues: issues, configLoaded: true};
}

export const EXAMPLE_SCHEMA_FILE_CONTENTS = `${JSON.stringify(
	{
		version: 1,
		rules: [
			{
				id: "project-notes",
				name: "Project notes",
				selector: {
					type: "object",
					properties: {
						tags: {
							type: "array",
							contains: {const: "project"},
						},
					},
					required: ["tags"],
				},
				schema: {
					type: "object",
					required: ["status", "owner"],
					properties: {
						status: {
							type: "string",
							enum: ["planned", "active", "blocked", "done"],
						},
						owner: {type: "string", minLength: 1},
						due: {type: "string", format: "date"},
					},
				},
			},
			{
				id: "meeting-notes",
				name: "Meeting notes",
				selector: {
					type: "object",
					properties: {
						type: {const: "meeting"},
					},
					required: ["type"],
				},
				schema: {
					type: "object",
					required: ["date", "attendees"],
					properties: {
						date: {type: "string", format: "date"},
						attendees: {
							type: "array",
							items: {type: "string"},
							minItems: 1,
						},
					},
				},
			},
		],
	},
	null,
	2,
)}\n`;
