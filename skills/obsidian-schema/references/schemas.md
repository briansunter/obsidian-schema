# Schema patterns and field-by-field gotchas

The `schema` field of a rule is a full JSON Schema applied to the note data after the selector matches. This file documents the patterns that hold up across a real vault and the traps to avoid.

## Required vs. optional

```json
{
  "type": "object",
  "required": ["author", "pages"],
  "properties": { /* … */ }
}
```

`required` is a hard constraint — failures surface as `must have required property "author"` in the sidebar. Bias toward fewer required fields. Every required field becomes a maintenance burden across the existing corpus, and the user has to fill them in retroactively or watch the sidebar light up red.

A field listed in `properties` but not in `required` is optional. But "optional" isn't enough — you also need to handle the `null` case (see below).

## The `null` trap (optional fields)

YAML keys with empty values parse as `null`:

```yaml
year:
rating: 0
```

`year` is `null`, not absent. A schema of `{ "type": "integer" }` rejects `null`. Wrap optional typed fields:

```json
{
  "year":   { "anyOf": [{ "type": "null" }, { "type": "integer", "minimum": -3000, "maximum": 2100 }] },
  "rating": { "anyOf": [{ "type": "null" }, { "type": "integer", "minimum": 0, "maximum": 10 }] }
}
```

Required fields don't need this wrapper — if they're required, `null` should fail. But every optional typed field should be `anyOf`-wrapped.

## The `Date` trap (date fields)

YAML unquoted dates parse as JS `Date` objects, not strings. So `{ "type": "string", "format": "date" }` rejects them.

Three options, in order of preference:

1. **Presence-only.** List the field in `required`, don't constrain its type. This is the portable choice when frontmatter dates may be quoted or unquoted.
   ```json
   { "required": ["date"] }
   ```
2. **Quoted strings only.** Constrain to string + format, and ensure all your notes use `date: "2024-05-01"` (with quotes). This is brittle — one unquoted YAML date breaks it.
3. **`anyOf` over both.** Verbose, rarely worth it.

Choose a constraint that matches how dates are stored in the vault.

## String OR array fields

Some fields legitimately appear in both shapes (e.g. `author` is sometimes a single name, sometimes a list of co-authors):

```json
{
  "author": {
    "anyOf": [
      { "type": "string" },
      { "type": "array", "items": { "type": "string" } }
    ]
  }
}
```

Don't force the user to pick one — match how the data actually lives.

## Numeric ranges

```json
{ "rating": { "type": "integer", "minimum": 0, "maximum": 10 } }
{ "year":   { "type": "integer", "minimum": -3000, "maximum": 2100 } }
{ "pages":  { "type": "integer", "minimum": 1 } }
```

Choose numeric limits based on the meaning of the field. Check the range against a sample note before applying the rule widely.

## Enums

```json
{ "status": { "type": "string", "enum": ["planned", "active", "blocked", "done"] } }
```

Use enums sparingly. They're great when the value set really is closed (the example above is fine). They're a maintenance trap when the user uses ad-hoc values across notes — every new value becomes a config-edit ceremony. Audit the existing values across the vault before locking down with an enum.

## URIs and emails

```json
{ "github":          { "anyOf": [{ "type": "null" }, { "type": "string", "format": "uri" }] } }
{ "linkedin-thread": { "anyOf": [{ "type": "null" }, { "type": "string", "format": "uri" }] } }
{ "email":           { "anyOf": [{ "type": "null" }, { "type": "string", "format": "email" }] } }
```

Use a supported string format and check both a valid and an invalid example with the installed release.

## Arrays

```json
{
  "participants": {
    "anyOf": [
      { "type": "null" },
      { "type": "array", "items": { "type": "string" } }
    ]
  }
}
```

For arrays of strings (tags, participants, attendees), this pattern handles both the populated and empty/null cases.

## What NOT to do

- **`additionalProperties: false`.** Notes accumulate ad-hoc fields. This setting spams the sidebar with noise about `aliases`, `cssclass`, `cssclasses`, plugin-specific keys, etc. Don't use it.
- **`patternProperties` for typo-catching.** It's hard to review and the failure messages are confusing.
- **Duplicating selector constraints in the schema.** The selector already established preconditions; restating them in the schema is dead weight.
- **Highly nested `oneOf` with overlapping branches.** Validation messages become indecipherable. Flatten with `anyOf` and let the validator pick the closest match.
- **`$ref` to remote URLs.** The plugin runs offline and remote refs fail to compile.

## Putting it together — a representative schema

```json
{
  "type": "object",
  "required": ["author", "pages"],
  "properties": {
    "title":  { "anyOf": [{ "type": "null" }, { "type": "string" }] },
    "author": {
      "anyOf": [
        { "type": "string" },
        { "type": "array", "items": { "type": "string" } }
      ]
    },
    "pages":  { "type": "integer", "minimum": 1 },
    "year":   { "anyOf": [{ "type": "null" }, { "type": "integer", "minimum": -3000, "maximum": 2100 }] },
    "rating": { "anyOf": [{ "type": "null" }, { "type": "integer", "minimum": 0, "maximum": 10 }] },
    "status": { "anyOf": [{ "type": "null" }, { "type": "string" }] },
    "tags":   { "anyOf": [{ "type": "null" }, { "type": "array", "items": { "type": "string" } }] }
  }
}
```

Two required fields, everything else null-tolerant, no `additionalProperties: false`, no enum on `status` (status values vary in practice). This is the shape to default to.
