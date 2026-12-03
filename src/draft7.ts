import { dereference, validate, type OutputUnit, type Schema } from "@cfworker/json-schema";
import draft7 from "ajv/dist/refs/json-schema-draft-07.json";

export interface SchemaIssue {
	keyword: string;
	instancePath: string;
	schemaPath: string;
	params: Record<string, unknown>;
	message: string;
}

export interface ValidateFunction {
	(data: unknown): boolean;
	errors?: SchemaIssue[] | null;
}

type Lookup = Record<string, Schema | boolean>;
const meta = draft7 as Schema;
const metaLookup = dereference(meta);
const containers = new Set(["properties", "patternProperties", "items", "allOf", "$ref", "then", "else"]);

// The evaluator reports the route through each $ref. Follow that same route to
// retrieve the constraint for a diagnostic, including schemas with escaped keys.
function constraintAt(schema: Schema | boolean, pointer: string, lookup: Lookup): unknown {
	let node: unknown = schema;
	for (const part of pointer.split("/").slice(1)) {
		if (!node || typeof node !== "object") return undefined;
		const key = decodeURIComponent(part).replace(/~1/g, "/").replace(/~0/g, "~");
		const object = node as Record<string, unknown>;
		if (key === "$ref" && typeof object.__absolute_ref__ === "string") {
			node = lookup[object.__absolute_ref__] ?? lookup[object.__absolute_ref__.replace(/#$/, "")];
		} else {
			node = object[key];
		}
	}
	return node;
}

function describeIssue(issue: OutputUnit, value: unknown): SchemaIssue {
	const params: Record<string, unknown> = {};
	let message = issue.error;
	switch (issue.keyword) {
		case "required":
			params.missingProperty = message.slice('Instance does not have required property "'.length, -2);
			break;
		case "additionalProperties":
			params.additionalProperty = message.slice('Property "'.length, -'" does not match additional properties schema.'.length);
			break;
		case "anyOf": message = "must match a schema in anyOf"; break;
		case "oneOf": message = "must match exactly one schema in oneOf"; break;
		case "type": params.type = value; break;
		case "enum": params.allowedValues = value; break;
		case "const": params.allowedValue = value; break;
		case "pattern": params.pattern = value; break;
		case "format": params.format = value; break;
		default: params.limit = value;
	}
	return { keyword: issue.keyword, instancePath: decodeURIComponent(issue.instanceLocation.slice(1)), schemaPath: issue.keywordLocation, params, message };
}

/** Prepare a local Draft 7 schema for repeated interpretation. No JavaScript is generated. */
export function prepareSchema(schema: Schema | boolean, references: readonly Schema[] = []): ValidateFunction {
	const shape = validate(schema, meta, "7", metaLookup);
	if (!shape.valid) throw new Error(shape.errors[shape.errors.length - 1]?.error ?? "Invalid Draft 7 schema");
	const lookup: Lookup = Object.create(null) as Lookup;
	for (const reference of references) dereference(reference, lookup);
	dereference(schema, lookup);
	for (const object of Object.values(lookup)) {
		if (typeof object !== "object") continue;
		if (object.$async === true) throw new Error("Async schemas ($async:true) are not supported.");
		const ref = object.__absolute_ref__;
		if (ref && !(ref in lookup) && !(ref.replace(/#$/, "") in lookup)) throw new Error(`Unknown schema reference: ${object.$ref}`);
	}
	const check: ValidateFunction = (data) => {
		const result = validate(data, schema, "7", lookup, false);
		const errors: SchemaIssue[] = [];
		for (const issue of result.errors) {
			if (containers.has(issue.keyword)) continue;
			const value = constraintAt(schema, issue.keywordLocation, lookup);
			if (issue.keyword === "additionalProperties" && value !== false) continue;
			if (issue.keyword === "false" && errors.some((e) => e.keyword === "additionalProperties" &&
				e.instancePath + "/" + String(e.params.additionalProperty).replace(/~/g, "~0").replace(/\//g, "~1") === decodeURIComponent(issue.instanceLocation.slice(1)))) continue;
			errors.push(describeIssue(issue, value));
		}
		check.errors = errors;
		return result.valid;
	};
	return check;
}
