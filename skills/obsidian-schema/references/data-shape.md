# The note data shape

For every markdown note in the vault, the plugin builds a JSON object via `buildNoteValidationData` and runs each rule's selector + schema against it. Internalize this shape before authoring rules — most "why isn't my rule firing?" questions trace back to a misunderstanding here.

## The object's keys

```jsonc
{
  // 1. Every YAML frontmatter key, with values keeping their YAML-parsed types.
  //    Parsed as YAML 1.2 (like Obsidian): dates stay strings as written,
  //    booleans are only true/false (`yes` is a string).
  //    YAML keys with empty values → null.
  //    YAML lists → arrays.
  //    YAML mappings → nested objects.
  "title": "algorithms",
  "date": "2022-10-04",                 // a string, exactly as written
  "year": null,                          // empty key in YAML
  "rating": 8,
  "math": true,
  "author": ["Hannu Rajaniemi"],         // list

  // 2. tags — merged from frontmatter `tags` + inline `#foo` mentions in the body.
  //    Always an array of strings; [] when the note has no tags.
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

### Dates are strings

Obsidian parses frontmatter with YAML 1.2 core rules, which have no timestamp type. Unquoted and quoted dates both arrive as the text you wrote:

```yaml
---
date: 2024-05-01            # → "2024-05-01"
created: "2024-05-01"       # → "2024-05-01"
last-contact: 2024-05-01T09:30:00Z  # → "2024-05-01T09:30:00Z"
---
```

Schema implications:
- `{ "type": "string", "format": "date" }` matches both forms.
- `format: "date-time"` needs a time-zone offset, but Obsidian's own date & time property writes `2024-05-01T09:30:00` with none. Use a `pattern` for those.

### Unreadable frontmatter

If the YAML doesn't parse (a duplicate key, tab indentation), Obsidian drops the whole frontmatter. The note is then checked as if it had no properties, so expect "must have required property" issues. The CLI linter names such notes on stderr.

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

The plugin merges two tag sources, the same ones Obsidian's tag index uses:
1. Frontmatter `tags:` (array or single string; Obsidian also reads `Tags:` in any capitalization). A singular `tag:` key is **not** read.
2. Inline `#tag` references in the body, outside code, links, comments and math.

Merging logic:
- Strip leading `#`.
- Trim whitespace.
- Drop empty strings.
- Deduplicate (case-sensitive — `Book` and `book` are different).

A frontmatter `tags: foo` becomes `["foo"]`. A frontmatter without any tags but with `#book` in the body becomes `["book"]`. A note with no tags anywhere gets `tags: []`. The key is always present, so `required: ["tags"]` alone matches every note. Select by tag with `contains`.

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
