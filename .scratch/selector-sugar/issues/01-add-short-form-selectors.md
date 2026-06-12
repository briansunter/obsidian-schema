# Short-form sugar for common selector patterns

Status: ready-for-human

ADR 0001 keeps selectors as full JSON Schemas, but the most common cases ("notes in this folder", "notes with this tag") are verbose enough that users will resent writing them. Add a short-form sugar layer that desugars to a JSON Schema selector at load time.

## Why human-first

UX call: which sugars to support, how they compose, naming conventions, and how to surface the desugaring to users (e.g. "show resolved selector" debug command).

## Proposed sugars (initial set)

In a rule, alongside or instead of `selector`:

```jsonc
{
  "id": "books",
  "name": "Book notes",
  "folder": "books",                       // → $file.path starts with "books/"
  "tags": ["book"],                        // → tags array contains all
  "tagsAny": ["draft", "wip"],             // → tags array contains any
  "filename": "**/Book - *.md",            // → $file.path matches glob
  "type": "book",                          // → properties.type.const = "book"
  "schema": { ... }
}
```

Combination semantics: when multiple sugar fields are present, they `allOf` together. When `selector` is also present, the desugared sugars `allOf` with the explicit selector.

## Acceptance

- Loading a rule with sugar fields produces the same validation behaviour as the equivalent hand-written `selector`.
- A debug command **Note Schema: Show resolved selector** prints the desugared selector for a chosen rule.
- README documents both forms and shows the desugaring for each sugar.
- Tests in `src/__tests__/schema-config.test.ts` cover each sugar individually and combined.

## Out of scope

- A visual schema builder.
- Removing or deprecating the `selector` field — both forms coexist.
- Body-content selectors (the `body` validation feature is separately scoped).
