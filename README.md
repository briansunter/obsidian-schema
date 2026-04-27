# Note Schema

Validate notes in your Obsidian vault against user-defined [JSON Schema](https://json-schema.org/) rules. Each rule decides which notes it applies to (`selector`) and how those notes must look (`schema`). Validation results show up in a dedicated sidebar view and an optional status bar indicator.

The plugin is fully local. It does not make network requests, fetch remote schemas, or transmit any vault contents.

## Features

- Generic JSON Schema (Draft-07 via [Ajv](https://ajv.js.org/)) for both selection and validation.
- One config file at the vault root (default `note-schema.json`) with any number of rules.
- Sidebar view groups issues by note, with rule name, JSON path, and a readable error message.
- Optional status bar item shows the issue count or a config error indicator.
- Automatic re-validation on metadata changes; full re-validation when the schema file changes.
- Five stable commands for opening the schema file, opening results, and validating on demand.

## Getting started

1. Install and enable the plugin.
2. Run **Note Schema: Create example schema file** from the command palette. This writes a starter `note-schema.json` at the vault root and opens it.
3. Edit the rules to fit your vault. Save the file — the plugin reloads automatically and re-validates.
4. Open the **Schema results** view from the right sidebar (or run **Note Schema: Open schema results**).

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

Each rule:

- `id` — stable identifier (used in error messages).
- `name` — human-readable name shown in the sidebar.
- `enabled` — optional, defaults to `true`. Set to `false` to disable.
- `selector` — optional JSON Schema. If omitted, the rule applies to every markdown note. If present, the rule only applies to notes whose data passes the selector.
- `schema` — required JSON Schema applied to matching notes.

## Note data shape

Each note is converted into a JSON object before validation:

- All YAML frontmatter fields become top-level properties (so you can validate `status`, `type`, `owner`, etc. directly).
- Frontmatter tags and inline `#tag` references are merged into a normalized `tags: string[]` array (no leading `#`, deduped).
- File metadata is exposed under the reserved key `$file`: `{ path, basename, extension }`. A user frontmatter key called `$file` is overwritten.
- Note body content is **not** validated in this version.

## Commands

| ID | Description |
|---|---|
| `note-schema:open-schema-results` | Open the schema results sidebar. |
| `note-schema:validate-vault` | Reload config and validate every markdown note. |
| `note-schema:open-schema-file` | Open the configured schema file. |
| `note-schema:create-example-schema-file` | Create a starter `note-schema.json` if one does not exist. |
| `note-schema:validate-current-note` | Validate just the active note. |

## Settings

- **Schema file path** — vault path to the rules file (default `note-schema.json`).
- **Validate on startup** — run a full vault validation when Obsidian opens.
- **Validate on metadata change** — re-validate a note when its frontmatter or tags change.
- **Show status bar** — display the issue count in the bottom status bar (desktop only).

## Privacy

- No network requests. No telemetry. No remote schemas.
- All validation runs locally inside Obsidian.

## What's not validated yet

- Note body content.
- Auto-fixes for invalid frontmatter — issues are reported only.

## Development

```bash
npm install
npm run dev      # watch + rebuild
npm run build    # type-check + production bundle
npm test         # run unit tests with vitest
npm run lint
```

The bundle (`main.js`) is generated and is intentionally not committed. Releases include `main.js`, `manifest.json`, and `styles.css`.
