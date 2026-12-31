# Note Schema

Find notes with missing or inconsistent properties. For example, require a roast level on coffee notes, an author on book notes, or a status on projects. Put the rules in one JSON file and open a result to fix the note in place.

https://github.com/user-attachments/assets/cab0e253-a39a-4ad2-8a72-8be3223b5546

![A field note beside the schema results showing which tasting notes need a property corrected](./docs/screenshot.png)

Validation runs locally and uses schemas stored in your vault.

For a vault scan, Note Schema lists Markdown files and checks the eligible notes against your rules. Rules are interpreted locally as JSON Schema Draft 7. The plugin does not fetch remote schemas or send your notes to a server.

## Install

Requires Obsidian 1.13.0 or later.

Open **Settings → Community plugins → Browse**, search for **Note Schema**, then choose **Install** and **Enable**. [View the directory listing](https://community.obsidian.md/plugins/note-schema).

For a manual installation:

1. Download `main.js`, `manifest.json`, and `styles.css` from the [latest release](https://github.com/briansunter/obsidian-schema/releases/latest).
2. Place all three files in `.obsidian/plugins/note-schema/` inside your vault.
3. Reload Obsidian, open **Settings → Community plugins**, and enable **Note Schema**.

## Quick start

1. Enable the plugin.
2. Run **Note Schema: Create example schema file** from the command palette. This writes a starter `note-schema.json` at the vault root and opens it.
3. Edit the rules to fit your vault. Save the file — the plugin reloads automatically and re-validates.
4. Open the **Schema results** view from the right sidebar (or run **Note Schema: Open schema results**).
5. Fix issues in your notes; the sidebar updates as you edit.

## Contents

- [Features](#features)
- [Install](#install)
- [Quick start](#quick-start)
- [How a note is validated](#how-a-note-is-validated)
- [The note data shape](#the-note-data-shape)
- [Schema config format](#schema-config-format)
- [Writing selectors](#writing-selectors)
- [Writing schemas](#writing-schemas)
- [Worked examples](#worked-examples)
- [Commands](#commands)
- [Settings](#settings)
- [Sidebar view](#sidebar-view)
- [Status bar](#status-bar)
- [Reloading and re-validation](#reloading-and-re-validation)
- [Troubleshooting](#troubleshooting)
- [Privacy](#privacy)
- [What's not validated yet](#whats-not-validated-yet)
- [Development](#development)

## Features

- Generic JSON Schema (Draft 7) for both rule selection and validation.
- One config file at the vault root (default `note-schema.json`) with any number of rules.
- Sidebar view groups issues by note, with rule name, JSON path, and a readable error message. Click a row to jump to the file.
- Optional status bar item shows the issue count or a config error indicator.
- Automatic re-validation on metadata changes; full re-validation when the schema file changes.
- Five stable commands for opening the schema file, opening results, and validating on demand.
- No remote fetches, no network access, no telemetry.

![The current-note view pinpoints a missing roast property on the open tasting note](./docs/current-note.png)

## How a note is validated

For each markdown note in the vault:

1. The plugin builds a JSON object from the note's frontmatter, tags, and file metadata (see [The note data shape](#the-note-data-shape)).
2. For each enabled rule, it runs the rule's `selector` schema against that object. If there is no selector, the rule applies to every note.
3. If the selector matches, it runs the rule's `schema` against the same object. Each validation error becomes a validation issue in the sidebar.
4. Notes whose path is the schema file itself are skipped.

A rule fires only when its selector matches. Notes that match no rule are silently fine — the plugin never demands that every note be covered.

## The note data shape

Each note is converted into a JSON object before validation:

- **Frontmatter** — every YAML key becomes a top-level property. Values keep the types Obsidian's YAML 1.2 parser gives them: strings, numbers, booleans (`true`/`false` only; `yes` is a string), `null`, arrays and nested objects. Dates and times are **strings exactly as written**: `date: 2024-05-01` arrives as `"2024-05-01"`. If the frontmatter isn't valid YAML (a duplicate key, for example), the note gets a **Frontmatter does not parse** result instead of a check. Frontmatter holding only comments counts as empty.
- **`tags`** — frontmatter tag values and inline `#tag` references in the body are merged into a single normalized `tags: string[]`. Leading `#` is stripped, entries are trimmed, and duplicates are removed. If frontmatter has `tags: foo` (a single string), it is wrapped into `["foo"]`. A note with no tags gets `tags: []`, so the key is always present.
- **`$file`** — a reserved object with `{ path, basename, extension }`. Use this for folder-anchored or filename-anchored selectors. A user frontmatter key called `$file` is overwritten by file metadata.
- **Body content** — not validated in this version.

Worked example. The note `notes/blog/algorithms.md`:

```yaml
---
date: 2022-10-04
title: algorithms
tags: [algorithms, programming]
math: true
---
```

becomes the validation object:

```jsonc
{
  "date": "2022-10-04",                        // a string, as written
  "title": "algorithms",
  "tags": ["algorithms", "programming"],
  "math": true,
  "$file": {
    "path": "notes/blog/algorithms.md",
    "basename": "algorithms",
    "extension": "md"
  }
}
```

> Dates are plain strings, so `{ "type": "string", "format": "date" }` checks them directly.

## Schema config format

```json
{
  "version": 1,
  "rules": [
    {
      "id": "project-notes",
      "name": "Project notes",
      "selector": {
        "type": "object",
        "properties": {
          "tags": { "type": "array", "contains": { "const": "project" } }
        },
        "required": ["tags"]
      },
      "schema": {
        "type": "object",
        "required": ["status", "owner"],
        "properties": {
          "status": { "type": "string", "enum": ["planned", "active", "blocked", "done"] },
          "owner":  { "type": "string", "minLength": 1 },
          "due":    { "type": "string", "format": "date" }
        }
      }
    }
  ]
}
```

Top-level fields:

| Field | Type | Required | Description |
|---|---|---|---|
| `version` | integer | yes | Must be `1`. |
| `rules` | array | yes | List of rule objects. |

Each rule:

| Field | Type | Required | Description |
|---|---|---|---|
| `id` | string | yes | Stable identifier; appears in error messages and the sidebar. |
| `name` | string | yes | Human-readable name shown in the sidebar header. |
| `enabled` | boolean | no | Defaults to `true`. Set `false` to disable without deleting. |
| `selector` | JSON Schema object | no | If omitted, the rule applies to every note. If present, the rule fires only when this schema matches the note data. |
| `schema` | JSON Schema object | yes | The schema applied to matching notes. |

Both `selector` and `schema` are full JSON Schemas — including (`type`, `required`, `properties`, `enum`, `anyOf`, `allOf`, `oneOf`, `not`, `pattern`, `minimum`, `format`, …) is allowed. The `selector` is just a schema used as a predicate.

Errors in the config (invalid JSON, missing `id`/`name`/`schema`, selectors that fail to compile) appear at the top of the sidebar under "Schema config errors" and as "Schemas: config error" in the status bar.

## Writing selectors

A selector is a JSON Schema that decides whether a rule applies. Common patterns:

### Match by tag

```json
{
  "type": "object",
  "properties": {
    "tags": { "type": "array", "contains": { "const": "book" } }
  },
  "required": ["tags"]
}
```

The rule fires only when the note has a `book` tag (frontmatter or inline `#book`). Notes without any tags are not matched, so they are not validated by this rule. This is the recommended default for content-type rules: it is opt-in via a tag, never demands `tags:` on every note.

### Match by tag, but skip templates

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

A `not` clause excludes template files that share the content tag.

### Match by frontmatter property

```json
{
  "type": "object",
  "properties": {
    "type": { "const": "meeting" }
  },
  "required": ["type"]
}
```

Useful when content type is encoded as a single frontmatter value rather than a tag.

### Match multiple synonymous tags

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

### Match by folder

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

Tag-based selectors are usually preferable — they're opt-in and survive moves. Reach for folder-anchored selectors only when a folder path is structurally meaningful (for example, a static-site generator that defines content collections by directory).

### Match every note

Omit the `selector` entirely. The rule's `schema` then runs against every note in the vault.

## Writing schemas

Use Draft 7 keywords for validation. These examples cover common note types:

### Required fields

```json
{ "type": "object", "required": ["author", "pages"] }
```

A missing `author` appears in the sidebar as **Missing required property** with the field name `author`.

### Optional fields that may be absent or `null`

YAML keys with no value parse as `null`, not `undefined`. To allow both:

```json
{
  "year": { "anyOf": [{ "type": "null" }, { "type": "integer" }] }
}
```

If you write `{ "type": "integer" }` and the frontmatter has `year:` with nothing after it, validation will fail because `null` is not an integer.

### Strings or arrays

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

### Numeric ranges

```json
{ "rating": { "type": "integer", "minimum": 0, "maximum": 10 } }
```

### Enums

```json
{ "status": { "type": "string", "enum": ["planned", "active", "blocked", "done"] } }
```

### Dates

Unquoted and quoted dates both arrive as strings, so `format: "date"` works either way:

```json
{ "date": { "type": "string", "format": "date" } }
```

Obsidian's **Date & time** property writes values like `2020-08-21T10:30:00`, with no time zone. JSON Schema's `format: "date-time"` requires an offset (`Z` or `+02:00`), so it rejects those values. Use a pattern for them instead:

```json
{ "time": { "type": "string", "pattern": "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}(:\\d{2})?$" } }
```

### URIs

```json
{ "github": { "type": "string", "format": "uri" } }
```

The local validator supports string formats, so `format: "uri"`, `format: "email"`, `format: "date"`, `format: "date-time"`, etc. all work — but only when the value is a string.

### Don't lock down with `additionalProperties: false`

Notes accumulate ad-hoc fields (`aliases`, `cssclass`, plugin-specific keys). Forbidding extras tends to spam the sidebar. Validate the fields you care about and leave the rest alone.

If you do need a closed shape, a top-level `additionalProperties` ignores the keys the plugin adds: `$file` always, and `tags` when the note has no `tags` property in its frontmatter. A `tags` property you wrote still counts. `propertyNames` still sees both keys. Inside `anyOf`/`oneOf` branches the exemption doesn't apply, so keep `additionalProperties` at the top level.

## Worked examples

### Project notes, by tag

```json
{
  "id": "project-note",
  "name": "Project notes",
  "selector": {
    "type": "object",
    "properties": {
      "tags": { "type": "array", "contains": { "const": "project" } }
    },
    "required": ["tags"]
  },
  "schema": {
    "type": "object",
    "required": ["date"],
    "properties": {
      "github":     { "anyOf": [{ "type": "null" }, { "type": "string", "format": "uri" }] },
      "projectUrl": { "anyOf": [{ "type": "null" }, { "type": "string", "format": "uri" }] },
      "status":     { "anyOf": [{ "type": "null" }, { "type": "string" }] },
      "visibility": { "anyOf": [{ "type": "null" }, { "type": "string" }] }
    }
  }
}
```

### Book notes, with required page count

```json
{
  "id": "book-note",
  "name": "Book notes",
  "selector": {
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
  },
  "schema": {
    "type": "object",
    "required": ["author", "pages"],
    "properties": {
      "author": {
        "anyOf": [
          { "type": "string" },
          { "type": "array", "items": { "type": "string" } }
        ]
      },
      "pages":  { "type": "integer", "minimum": 1 },
      "year":   { "anyOf": [{ "type": "null" }, { "type": "integer", "minimum": -3000, "maximum": 2100 }] },
      "rating": { "anyOf": [{ "type": "null" }, { "type": "integer", "minimum": 0, "maximum": 10 }] }
    }
  }
}
```

### TV shows, accepting two synonymous tags

```json
{
  "id": "show-note",
  "name": "Show notes",
  "selector": {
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
  },
  "schema": {
    "type": "object",
    "properties": {
      "year":   { "anyOf": [{ "type": "null" }, { "type": "integer" }] },
      "rating": { "anyOf": [{ "type": "null" }, { "type": "integer", "minimum": 0, "maximum": 10 }] }
    }
  }
}
```

### Astro blog posts, by folder

```json
{
  "id": "astro-blog",
  "name": "Astro blog posts",
  "selector": {
    "type": "object",
    "properties": {
      "$file": {
        "type": "object",
        "properties": { "path": { "type": "string", "pattern": "^notes/blog/" } },
        "required": ["path"]
      }
    },
    "required": ["$file"]
  },
  "schema": {
    "type": "object",
    "required": ["date"],
    "properties": {
      "title": { "type": "string", "minLength": 1 },
      "tags":  {
        "anyOf": [
          { "type": "null" },
          { "type": "array", "items": { "type": "string" } }
        ]
      }
    }
  }
}
```

## Commands

| ID | Description |
|---|---|
| `note-schema:open-schema-results` | Open the schema results sidebar. |
| `note-schema:validate-vault` | Reload config and validate every markdown note. |
| `note-schema:open-schema-file` | Open the configured schema file. |
| `note-schema:create-example-schema-file` | Create a starter `note-schema.json` if one does not exist. |
| `note-schema:validate-current-note` | Validate just the active note. |

## Settings

- **Schema file path** — vault path to the rules file (default `note-schema.json`). Changing this reloads the config and re-validates the vault.
- **Validate on startup** — run a full vault validation when Obsidian opens.
- **Validate on metadata change** — re-validate a note when its frontmatter or tags change. Disable on very large vaults if it feels too chatty.
- **Show status bar** — display the issue count in the bottom status bar (desktop only).
- **Schema file** — buttons to open or create the schema file from settings.
- **Validate now** — reload the schema and re-validate every note.

## Sidebar view

Select **Vault** to follow a scan and see how many notes have been checked. For large result sets, **Show more** reveals the next group of notes.

- Search by note path, property, rule name or ID, or message. For example, `Books author` finds author issues in the Books folder. Each search term must match the same issue or its note path.
- When multiple rules report issues, choose a rule from **All rules** to narrow the list. The header keeps the vault total. Below the search box, the counts reflect your filters.
- Press **Enter** in search to focus the first matching note. Press **Escape** in search or select **Clear filters** to reset both filters.

Select **Current note** for the open note’s result, check time and matching rules. Select **Check note** to recheck just this note after an edit. Return to **Vault** to resume your filtered list. The sidebar follows the note when you navigate or move it. It also shows when no rule matched, when metadata is pending, and when a note needs revalidation. Issues retained from a previous check are labeled.

Each result shows the note path, issue message, rule name, and affected property. Select a file header or issue to open the note. **Validate vault** refreshes the whole vault from either scope. The **Validate current note** command opens the results for that note.

If the schema file is missing, select **Create example schema**. The plugin creates any missing parent folders in the configured vault path. If the schema contains errors, the sidebar shows their locations and messages. Rules that compiled successfully can still produce results.

## Status bar

On desktop, the status bar shows the vault issue count, pending checks, or a schema error. It also indicates when results need revalidation. Select the indicator to open the results view.

## Reloading and re-validation

- **Schema file edits** — saving the schema file triggers a debounced reload (~500 ms) and a full re-validation. You don't need to restart Obsidian.
- **Note frontmatter edits** — when "Validate on metadata change" is on, a single note's edits trigger a debounced single-file re-validation (~300 ms).
- **Renames and deletes** — handled automatically. If the schema file itself is renamed/deleted, the plugin re-runs config load against the configured path.
- **Manual** — run **Note Schema: Validate vault** any time.

## Troubleshooting

**A rule isn't firing on a note I expect.**
The selector didn't match. Open the note, run **Note Schema: Validate current note**, and double-check the selector. Common causes:

- The tag isn't on the note, or it's spelled differently. Tags are case-sensitive here (`Book` and `book` differ). The plugin merges inline `#tag` into `tags` *before* validation, so inline tags do count. `tags` is always present (an empty array when a note has no tags), so `required: ["tags"]` on its own matches every note; the `contains` check is what selects by tag.
- The selector requires a `tags` array but the note's tag is written as a bare string. The plugin normalizes a single-string `tags` value into an array, but if your selector is hand-written for an exact shape, the normalization may matter.
- Folder-pattern mismatch — `^notes/blog/` won't match a note in `Notes/Blog/` (paths are case-sensitive).

**Date-time validation fails even though the value looks right.**
Obsidian's date & time values (`2020-08-21T10:30:00`) have no time zone, and `format: "date-time"` requires one. Use a `pattern` instead (see [Dates](#dates)). Plain dates (`2024-05-01`) pass `format: "date"`.

**A note shows "Frontmatter does not parse".**
Its frontmatter is probably not valid YAML (a duplicate key, a tab used for indentation, or a stray `---`). Obsidian drops unreadable frontmatter. Such a note shows **Frontmatter does not parse** as its result instead of being checked as if it had no properties. The command-line linter reports it the same way.

**Optional integer/string fields trip on `null`.**
A YAML key with no value (`year:`) is `null`. Wrap optional typed fields with `anyOf: [{ "type": "null" }, …]`.

**The status bar shows "config error" but the sidebar is empty.**
Open the sidebar with **Note Schema: Open schema results** — config errors appear at the top of that view.

**Big vaults feel slow on startup.**
Disable **Validate on startup**, then run **Validate vault** on demand. Per-note validation on metadata change is debounced and cheap; the startup full pass is the only heavyweight phase.

**A rule's `schema` won't compile.**
Syntactic JSON Schema errors (unknown keyword, malformed `type`) surface as a config error with the offending rule's id. Fix and save the schema file; the plugin will reload.

## Privacy

- No network requests.
- No telemetry.
- No remote schemas — `$ref` to remote URLs is not supported and will fail to compile.
- All validation runs locally inside Obsidian.

## What's not validated yet

- Note body content (Markdown text, links, embeds).
- Auto-fixes for invalid frontmatter — issues are reported only.
- Cross-note constraints (e.g. "every note linked from `index.md` must have a `status`").

## Development

```bash
bun install
bun run dev               # watch + rebuild
bun run build             # type-check + production bundle
bun test                  # run unit tests
bun test --coverage       # with coverage summary
bun run lint
```

The bundle (`main.js`) is generated and is intentionally not committed. Releases include `main.js`, `manifest.json`, and `styles.css`.

Releases start in the `0.x` range. The version-bump script refuses major-version bumps unless `ALLOW_MAJOR_VERSION_BUMP=1` is set explicitly for a manually approved release.

## Command-line vault linter

Lint notes without running Obsidian. The CLI reads the existing `note-schema.json`
configuration and uses the plugin's current validation rules and note data model.
It reads files only and skips hidden directories during a vault-wide scan.

```sh
bun scripts/vault-linter/cli.ts --vault /path/to/vault
bun scripts/vault-linter/cli.ts --vault /path/to/vault --format json --rule books --field pages
bun scripts/vault-linter/cli.ts --vault /path/to/vault --format csv "Books/My note.md"
node cli/note-schema-lint.mjs --vault /path/to/vault --schema /path/to/note-schema.json
```

The bundled `.mjs` runs on Node 18 or newer without installed dependencies; regenerate
it with `bun run build:cli`. Alternatively, use `bun run lint:notes -- --vault <dir>`
with Bun installed. Positional note paths may be vault-relative or absolute paths
inside the vault. `--rule` filters to a rule ID, and `--field` filters issues by
missing property or the final JSON path segment. `--quiet` suppresses clean text
output; JSON and CSV remain machine-readable. Summary `rulesApplied` counts matching
note/rule pairs; `notesMatched` counts notes matching at least one selected rule.
Issue totals reflect the requested filters. CSV includes one row per reported issue.
Exit status is 0 for no issues, 1 for issues, and 2 for usage, input, or configuration
errors (reported on stderr). Inline tags in fenced and inline code are excluded.
Frontmatter is parsed with the same YAML 1.2 rules as Obsidian, so values such as dates
stay strings as written. A note whose frontmatter can't be read is reported on stderr
and in the JSON `fileErrors` list instead of being validated, as in the plugin. The run
continues, and the exit status is 2.

## License

[0BSD](./LICENSE)

Third-party license texts are included in the [bundled dependency notices](./THIRD-PARTY-NOTICES.txt).

Portions derived from the Obsidian plugin template are copyright (C) 2020–2025 by Dynalist Inc. and distributed under the same 0BSD license.
