# Store rules as one-file-per-rule in a user-chosen vault folder

Status: ready-for-human

Replace the single `note-schema.json` config with **one rule per file** in a **user-chosen vault folder** (default: `Schemas/` at the vault root). Each file *is* a rule — not a `{ rules: [...] }` wrapper. Presence in the folder = active; the existing `enabled: false` field still works for keeping a rule on disk but inactive.

This is the design the rest of the Obsidian ecosystem already uses for user-editable content; see the research summary below for why we're not inventing a new pattern.

## Why this shape

Researched how popular plugins handle user-editable multi-file config:

- **Templater** — templates in a user-chosen vault folder; files visible in the file tree; presence = active.
- **Excalidraw** — drawings and scripts in user-chosen vault folders; sub-folder structure has meaning (panel grouping).
- **QuickAdd** — each choice points at a vault-relative template path.
- **CSS Snippets** (built-in) — lives in hidden `.obsidian/snippets/`, with per-file toggles in the GUI. **No community plugin imitates this**; it works for Obsidian-internal concerns only.
- **Dataview / Tasks** — inline-only, no multi-file config. Not applicable here.
- **Style Settings** — config values live in `data.json`, not in vault files. Confirms the split: state in `data.json`, content in vault files.

The convergent convention: **user-chosen vault folder + files visible in tree + presence-as-enable**. Hiding rules in `.obsidian/` would be the outlier and would block the user goals (browse, edit by hand, sync, version-control, share).

## Design

### File layout

```
<vault>/
  Schemas/                          # configurable; default name
    book.json                       # one rule per file
    project.json
    daily-note.json
    drafts/
      experimental-tag-policy.json  # subfolders allowed; not semantically meaningful in v1
  note-schema.json                  # legacy single-file config; read for back-compat
```

### File shape

Each `.json` file is one rule:

```json
{
  "id": "book",
  "name": "Book notes",
  "enabled": true,
  "selector": { ... },
  "schema": { ... }
}
```

If `id` is omitted, derive it from the filename (`book.json` → `id: "book"`). `id` must be unique across the folder; collision is a load-time error surfaced in diagnostics.

### Settings

- **Schemas folder**: vault-relative path. Default: `Schemas/`. Empty = disabled folder discovery (only legacy single-file mode).
- **Recurse into subfolders**: boolean, default `true`.
- **Disabled rule ids**: opaque list in `data.json` for per-rule toggles set from the GUI (overrides the file's own `enabled` field). This is the only "where do toggles live?" decision; storing toggle state in `data.json` follows the Style Settings convention.

### Discovery / watch

- On load: glob the folder for `*.json` (recurse if enabled), parse each, merge by `id`.
- Watch the folder: on add/modify/delete of any `.json` inside, reload + re-validate.
- Continue to read `note-schema.json` at the vault root if present; its `rules[]` entries merge into the same set. If a rule `id` collides, prefer the folder file and emit a diagnostic.

### Migration

New command **Note Schema: Migrate single-file config to folder**:

1. Read `note-schema.json`.
2. For each rule, write `<schemas-folder>/<id>.json` containing just that rule object.
3. Rename `note-schema.json` to `note-schema.json.legacy` so users can verify before deleting.
4. Show a notice with the count of migrated rules and a link to the folder.

Until migration is run, both formats are read (back-compat).

### Schema-of-schema-config

The existing JSON Schema in `src/schema-config.ts` is the source of truth for *one rule's* shape. Wrap it in a top-level "either single rule or `{ rules: [...] }`" union for the legacy file. The per-file format only needs the single-rule shape.

## Acceptance

- Default vault has no `Schemas/` folder; plugin behaves as today (legacy single-file only).
- Creating `Schemas/book.json` with a valid rule registers it without restart.
- Editing `Schemas/book.json` re-validates affected notes.
- Deleting `Schemas/book.json` drops the rule and clears its issues.
- `id` collision across files (or against legacy) surfaces as a status-bar diagnostic with both source paths.
- `bun test` in `src/__tests__/` covers: directory discovery, subfolder recursion toggle, id-from-filename, id-collision, legacy + folder coexistence, migration command, watch add/modify/delete.

## Out of scope

- A GUI for rule management (create / edit / toggle / share). Future work — files-on-disk is the contract, GUI is a layer over it.
- A rule registry / "community schemas" import command.
- Schema authoring assistance (JSON Schema is the bare-bones format; sugars are tracked in `.scratch/selector-sugar/`).

## Follow-up ADR

Once shipped, write `docs/adr/0002-rules-as-files-in-vault-folder.md` recording the directory-based design and the convention research. Skipping the ADR until the code lands because the current single-file state was not a deliberate decision (per ADR 0001's "real trade-off" criterion).
