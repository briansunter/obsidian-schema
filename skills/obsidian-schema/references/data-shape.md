# The note data shape

For every markdown note in the vault, the plugin builds a JSON object via `buildNoteValidationData` and runs each rule's selector + schema against it. Internalize this shape before authoring rules — most "why isn't my rule firing?" questions trace back to a misunderstanding here.

## The object's keys

```jsonc
{
  // 1. Every YAML frontmatter key, with values keeping their YAML-parsed types.
  //    YAML unquoted dates → JS Date instances.
  //    YAML keys with empty values → null.
  //    YAML lists → arrays.
  //    YAML mappings → nested objects.
  "title": "algorithms",
  "date": "2022-10-04T00:00:00.000Z",   // a Date instance, not a string
  "year": null,                          // empty key in YAML
  "rating": 8,
  "math": true,
  "author": ["Hannu Rajaniemi"],         // list

  // 2. tags — merged from frontmatter `tags` + inline `#foo` mentions in the body.
  //    Always an array of strings if any tags exist.
  //    Leading `#` stripped, entries trimmed, duplicates removed.
  //    A frontmatter `tags: foo` (single string) becomes ["foo"].
  //    Order is not guaranteed.
  "tags": ["algorithms", "programming"],

  // 3. $file — file metadata. Always present. Always overrides any user
  //    frontmatter key called $file (the plugin clobbers it).
  "$file": {
    "path": "notes/blog/algorithms.md",  // vault-relative POSIX path
    "basename": "algorithms",            // filename without extension
    "extension": "md"
  }
}
```

## Edge cases worth knowing

### Date vs. string

YAML 1.1 / 1.2 parsers (including Obsidian's via js-yaml) eagerly convert unquoted ISO 8601 strings to `Date` objects. So:

```yaml
---
date: 2024-05-01            # → JS Date
created: "2024-05-01"       # → string "2024-05-01"
last-contact: 2024-05-01T09:30:00Z  # → JS Date
---
```

Schema implications:
- `{ "type": "string", "format": "date" }` matches the *quoted* form, not the unquoted one.
- `{ "type": "object" }` would match a Date (Date is an object), but its fields may differ from a plain object.
- The portable approach: presence-only — list the field in `required`, don't constrain its type. This gives you "must be present" without coupling to YAML's serialization choice.

### Empty YAML values

```yaml
---
year:                # → null
rating: 0            # → 0
deleted-flag: false  # → false (not null)
notes: ~             # → null (~ is YAML null)
---
```

A common bug: the schema `{ "year": { "type": "integer" } }` will reject the first row above because `null` is not an integer. Wrap optional typed fields:

```json
{ "year": { "anyOf": [{ "type": "null" }, { "type": "integer" }] } }
```

### Tag normalization

The plugin merges three tag sources:
1. Frontmatter `tags:` (array, single string, or absent).
2. Frontmatter `tag:` (singular variant — also picked up).
3. Inline `#tag` references in the body.

Merging logic:
- Strip leading `#`.
- Trim whitespace.
- Drop empty strings.
- Deduplicate (case-sensitive — `Book` and `book` are different).

A frontmatter `tags: foo` becomes `["foo"]`. A frontmatter without any tags but with `#book` in the body becomes `["book"]`. A note with no tags anywhere has the `tags` key absent from the validation object — selectors with `required: ["tags"]` won't fire.

### `$file` always wins

If a user puts `$file: ...` in frontmatter, the plugin overwrites it with the file metadata object. Never trust user-supplied `$file`. Conversely, you can always rely on `$file.path`, `$file.basename`, `$file.extension` being present and correct.

### Vault paths are POSIX

Even on Windows. Paths use forward slashes. Patterns like `^notes/blog/` work everywhere.

## What's NOT in the data

- Note body content (Markdown text, links, embeds).
- File timestamps (`mtime`, `ctime`).
- Backlinks or outgoing links.
- Embeds, transclusions, callouts.
- Plugin-specific dataview/templater state.

If a rule needs any of these, the plugin can't validate it today. Don't write rules that pretend otherwise.

## Example projection

A sample note at `Tastings/Sample.md` contains this frontmatter.

```yaml
---
tags: [tasting]
roast: light
---
```

A rule can inspect `tags`, `roast`, and `$file.path`. The path is `Tastings/Sample.md` and the basename is `Sample`.
