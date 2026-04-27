# Selector patterns

A `selector` is a JSON Schema used as a predicate: the rule fires only when the selector validates the note's data. If `selector` is omitted, the rule fires on every note.

This file is a catalog of the selector patterns that work in real vaults. Default to the tag-driven pattern unless you have a strong reason not to.

## Pattern 1: Tag-driven (default for content types)

```json
{
  "type": "object",
  "properties": {
    "tags": { "type": "array", "contains": { "const": "book" } }
  },
  "required": ["tags"]
}
```

Fires when the note has a `book` tag (frontmatter or inline `#book`). Notes without any tags don't match — that's the desired behavior.

This is the default for `book-note`, `movie-note`, `game-note`, `recipe-note`, `recruiter-contact`, etc. Use it.

## Pattern 2: Tag-driven, excluding templates

```json
{
  "type": "object",
  "properties": {
    "tags": { "type": "array", "contains": { "const": "book" } }
  },
  "required": ["tags"],
  "not": {
    "properties": {
      "tags": { "type": "array", "contains": { "const": "template" } }
    }
  }
}
```

Same as pattern 1, but skips template files that share the content tag. Use this when you have templates in your vault that carry the content tag for inheritance/preview purposes — otherwise they'd flag as "missing required fields" forever.

## Pattern 3: Multiple synonymous tags (any of)

```json
{
  "type": "object",
  "properties": {
    "tags": {
      "type": "array",
      "anyOf": [
        { "contains": { "const": "show" } },
        { "contains": { "const": "tv-show" } }
      ]
    }
  },
  "required": ["tags"]
}
```

Fires when the note has either `show` or `tv-show`. Useful when historical tagging is inconsistent and renormalizing all notes isn't practical.

## Pattern 4: Property value, not tag

```json
{
  "type": "object",
  "properties": {
    "type": { "const": "meeting" }
  },
  "required": ["type"]
}
```

This selects notes whose frontmatter already identifies their type as `meeting`.

## Pattern 5: Folder path

```json
{
  "type": "object",
  "properties": {
    "$file": {
      "type": "object",
      "properties": { "path": { "type": "string", "pattern": "^notes/blog/" } },
      "required": ["path"]
    }
  },
  "required": ["$file"]
}
```

A folder selector is useful when location determines the document type. A tag selector continues to match when a note moves between folders.

## Pattern 6: Match every note (no selector)

Omit `selector` entirely. The rule's schema runs against every note. Reserve this for vault-wide invariants — e.g. "every note must have a `created` date" — and use sparingly. Vault-wide rules tend to balloon the issue count and reduce the signal-to-noise ratio of the sidebar.

## Pattern 7: Conjunction (multiple constraints)

Selectors are full JSON Schemas, so you can combine via `allOf` or just put multiple constraints at the top level:

```json
{
  "type": "object",
  "properties": {
    "tags":   { "type": "array", "contains": { "const": "recruiter" } },
    "status": { "const": "active" }
  },
  "required": ["tags", "status"]
}
```

Fires only when both conditions hold. Useful for narrowing — e.g. "active recruiters specifically need `next-step` set, but archived ones don't."

## Pattern 8: Tag-driven with sub-property check

```json
{
  "type": "object",
  "properties": {
    "tags":   { "type": "array", "contains": { "const": "recipe" } },
    "$file":  {
      "type": "object",
      "properties": { "extension": { "const": "md" } }
    }
  },
  "required": ["tags"]
}
```

Tag-driven, but also requires the file extension to be `md`. (In practice all notes are `.md` so this is rarely needed; included for completeness.)

## What NOT to do

- **`required: ["tags"]` at the *schema* level.** The selector can require tags as a precondition. The schema (the validation step) should never make `tags` mandatory on the note itself — it would force every legacy note to grow a `tags:` field.
- **Nested `not`/`anyOf` deeper than one level.** Draft 7 permits it, but the resulting failures are unreadable in the sidebar. Keep selectors flat.
- **`additionalProperties: false` in a selector.** It excludes any note that has extra fields, which is almost every real note. You'll get zero matches.
- **Regex patterns over basenames for content typing.** E.g. `pattern: "Book - "` on `$file.basename` to identify books. Fragile, breaks on rename..
