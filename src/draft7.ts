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
	/**
	 * `exemptKeys` are top-level keys the caller injected into the data; a
	 * top-level additionalProperties does not count them as additional.
	 */
	(data: unknown, exemptKeys?: ReadonlySet<string>): boolean;
	errors?: SchemaIssue[] | null;
}

type Lookup = Record<string, Schema | boolean>;
const meta = draft7 as Schema;
const metaLookup = dereference(meta);
const containers = new Set(["properties", "patternProperties", "items", "allOf", "$ref", "then", "else"]);
// Keywords whose own error only summarises nested errors. When a nested error
// explains the failure, report that instead of a second, vaguer issue.
const wrappers = new Set(["if", "dependencies", "propertyNames", "additionalItems"]);

function decodeInstance(location: string): string {
	return decodeURIComponent(location.slice(1));
}

/** Last JSON Pointer segment of an evaluator instance location, unescaped. */
function lastSegment(location: string): string {
	const pointer = decodeInstance(location);
	return pointer.slice(pointer.lastIndexOf("/") + 1).replace(/~1/g, "/").replace(/~0/g, "~");
}

function instanceWithin(child: OutputUnit, parent: OutputUnit): boolean {
	return child.instanceLocation === parent.instanceLocation || child.instanceLocation.startsWith(`${parent.instanceLocation}/`);
}

/** Instance location of the object that owns the key at `location`. */
function parentInstance(location: string): string {
	return location.slice(0, location.lastIndexOf("/"));
}

/** True when `child` is one of the nested errors that explains `wrapper`. */
function explains(child: OutputUnit, wrapper: OutputUnit): boolean {
	if (child === wrapper || !instanceWithin(child, wrapper)) return false;
	switch (wrapper.keyword) {
		case "if": {
			// "if" is reported at its own location, but the failing errors
			// live under the sibling "then" or "else" keyword.
			if (!wrapper.keywordLocation.endsWith("/if")) return false;
			const base = wrapper.keywordLocation.slice(0, -"/if".length);
			return child.keywordLocation.startsWith(`${base}/then/`) || child.keywordLocation.startsWith(`${base}/else/`);
		}
		case "dependencies": {
			// Only the schema form has nested errors; the array form's own
			// message is the explanation. Match the dependency's key.
			const key = /^Instance has "(.*)" but does not match dependant schema\.$/.exec(wrapper.error)?.[1];
			if (key === undefined) return false;
			// Same encoding the evaluator uses for keyword locations.
			const escaped = encodeURI(key.replace(/~/g, "~0").replace(/\//g, "~1")).replace(/#/g, "%23");
			return child.keywordLocation.startsWith(`${wrapper.keywordLocation}/${escaped}/`);
		}
		case "propertyNames":
			return child.keywordLocation.startsWith(`${wrapper.keywordLocation}/`) && parentInstance(child.instanceLocation) === wrapper.instanceLocation;
		case "additionalItems":
			// The evaluator reports a `false` subschema at the item's instance
			// location only, without the keyword path.
			return child.keywordLocation.startsWith(`${wrapper.keywordLocation}/`) ||
				(child.keyword === "false" && child.instanceLocation !== wrapper.instanceLocation);
		default:
			return false;
	}
}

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
		case "dependencies": {
			const match = /^Instance has "(.*)" but does not have "(.*)"\.$/.exec(message);
			if (match) {
				params.property = match[1];
				params.missingProperty = match[2];
			}
			break;
		}
		case "if":
			params.branch = message.includes('"else"') ? "else" : "then";
			break;
		case "anyOf": message = "must match a schema in anyOf"; break;
		case "oneOf":
			params.passingSchemas = Number(/\((\d+) matches\)/.exec(message)?.[1] ?? Number.NaN);
			message = "must match exactly one schema in oneOf";
			break;
		case "type": params.type = value; break;
		case "enum": params.allowedValues = value; break;
		case "const": params.allowedValue = value; break;
		case "pattern": params.pattern = value; break;
		case "format": params.format = value; break;
		default: params.limit = value;
	}
	return { keyword: issue.keyword, instancePath: decodeInstance(issue.instanceLocation), schemaPath: issue.keywordLocation, params, message };
}

const metaContainers = new Set([...containers, "additionalProperties", "anyOf", "oneOf", "dependencies"]);

/**
 * Explain why a schema is not valid Draft 7: the first specific failure at the
 * deepest location in the schema, with that location as a JSON Pointer.
 */
function describeSchemaError(errors: readonly OutputUnit[]): string {
	const depth = (unit: OutputUnit) => unit.instanceLocation.split("/").length;
	const leaves = errors.filter((unit) => !metaContainers.has(unit.keyword));
	const pool = leaves.length ? leaves : errors;
	const deepest = Math.max(...pool.map(depth));
	const chosen = pool.find((unit) => depth(unit) === deepest);
	if (!chosen) return "Invalid Draft 7 schema";
	const pointer = decodeInstance(chosen.instanceLocation);
	const message = chosen.error.replace(/^Instance\b/, "Value");
	return pointer ? `at "${pointer}": ${message}` : message;
}

const schemaMaps = ["properties", "patternProperties", "definitions", "$defs", "dependencies"];
const schemaSingles = ["additionalItems", "additionalProperties", "contains", "propertyNames", "not", "if", "then", "else", "items"];
const schemaLists = ["allOf", "anyOf", "oneOf", "items"];

/**
 * Copy a schema with every `type: "integer"` written as `type: ["integer"]`.
 * The evaluator's single-type integer check accepts Infinity (YAML `.inf`);
 * its type-list check does not. Only subschema positions are rewritten, never
 * `const`, `enum` or `default` values.
 */
function guardIntegers(node: unknown): unknown {
	if (!node || typeof node !== "object" || Array.isArray(node)) return node;
	const out: Record<string, unknown> = { ...(node as Record<string, unknown>) };
	if (out.type === "integer") out.type = ["integer"];
	for (const key of schemaMaps) {
		const map = out[key];
		if (map && typeof map === "object" && !Array.isArray(map)) {
			out[key] = Object.fromEntries(Object.entries(map).map(([name, sub]) => [name, guardIntegers(sub)]));
		}
	}
	for (const key of schemaSingles) if (key in out) out[key] = guardIntegers(out[key]);
	for (const key of schemaLists) {
		const list = out[key];
		if (Array.isArray(list)) out[key] = list.map(guardIntegers);
	}
	return out;
}

/**
 * additionalProperties that applies to the note object itself: at the root or
 * reached only through allOf or $ref. Inside if/then/else, anyOf, oneOf, not
 * or dependencies the exemption is not applied.
 */
const TOP_LEVEL_AP = /^#(?:\/allOf\/\d+|\/\$ref)*\/additionalProperties$/;

/** Instance location of an exempt top-level key, if the location is under one. */
function exemptKeyOf(location: string, exemptKeys: ReadonlySet<string>): string | undefined {
	const key = decodeInstance(location).split("/")[1]?.replace(/~1/g, "/").replace(/~0/g, "~");
	return key !== undefined && exemptKeys.has(key) ? key : undefined;
}

/** Prepare a local Draft 7 schema for repeated interpretation. No JavaScript is generated. */
export function prepareSchema(original: Schema | boolean, originalReferences: readonly Schema[] = []): ValidateFunction {
	const shape = validate(original, meta, "7", metaLookup);
	if (!shape.valid) throw new Error(describeSchemaError(shape.errors));
	const schema = guardIntegers(original) as Schema | boolean;
	const references = originalReferences.map((reference) => guardIntegers(reference) as Schema);
	const lookup: Lookup = Object.create(null) as Lookup;
	for (const reference of references) dereference(reference, lookup);
	dereference(schema, lookup);
	for (const object of Object.values(lookup)) {
		if (typeof object !== "object") continue;
		if (object.$async === true) throw new Error("Async schemas ($async:true) are not supported.");
		const ref = object.__absolute_ref__;
		if (ref && !(ref in lookup) && !(ref.replace(/#$/, "") in lookup)) throw new Error(`Unknown schema reference: ${object.$ref}`);
	}
	const check: ValidateFunction = (data, exemptKeys) => {
		const result = validate(data, schema, "7", lookup, false);
		// Top-level additionalProperties failures caused by an injected key:
		// the false form's own error, or a nested error under the schema form.
		const exempted = new Set<OutputUnit>();
		if (exemptKeys?.size) {
			for (const wrapper of result.errors) {
				if (wrapper.keyword !== "additionalProperties" || !TOP_LEVEL_AP.test(wrapper.keywordLocation)) continue;
				const key = /^Property "(.*)" does not match additional properties schema\.$/.exec(wrapper.error)?.[1];
				if (key === undefined || !exemptKeys.has(key)) continue;
				exempted.add(wrapper);
				for (const unit of result.errors) {
					// The false form reports the key itself at #/<key>; the
					// schema form nests under the wrapper's keyword location.
					const own = unit.keyword === "false" && unit.keywordLocation === unit.instanceLocation &&
						unit.instanceLocation === `#/${encodeURI(key.replace(/~/g, "~0").replace(/\//g, "~1")).replace(/#/g, "%23")}`;
					const nested = unit.keywordLocation.startsWith(`${wrapper.keywordLocation}/`) &&
						exemptKeyOf(unit.instanceLocation, exemptKeys) === key;
					if (own || nested) exempted.add(unit);
				}
			}
		}
		const errors: SchemaIssue[] = [];
		for (const issue of result.errors) {
			if (exempted.has(issue)) continue;
			if (containers.has(issue.keyword)) continue;
			if (wrappers.has(issue.keyword) && result.errors.some((other) => !exempted.has(other) && explains(other, issue))) continue;
			// A propertyNames subschema validates the key itself: report it on
			// the object that owns the key, naming the offending key.
			const names = result.errors.find((other) => other.keyword === "propertyNames" && explains(issue, other));
			const value = constraintAt(schema, issue.keywordLocation, lookup);
			if (issue.keyword === "additionalProperties" && value !== false) continue;
			if (issue.keyword === "false" && errors.some((e) => e.keyword === "additionalProperties" &&
				e.instancePath + "/" + String(e.params.additionalProperty).replace(/~/g, "~0").replace(/\//g, "~1") === decodeInstance(issue.instanceLocation))) continue;
			const described = describeIssue(issue, value);
			if (names) {
				described.params.propertyName = lastSegment(issue.instanceLocation);
				described.instancePath = decodeInstance(names.instanceLocation);
			}
			errors.push(described);
		}
		check.errors = errors;
		// Valid when the only failures were exempt injected keys.
		return result.valid || (exempted.size > 0 && errors.length === 0 && result.errors.every((unit) => exempted.has(unit) || containers.has(unit.keyword)));
	};
	return check;
}
