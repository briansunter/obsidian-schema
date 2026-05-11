# Note projection: frontmatter at top level (normalized), one reserved `obsidian` namespace

Every note is projected into a single JSON object before validation. The projection has exactly two layers:

1. **Top level — frontmatter only.** Keys from the note's YAML frontmatter, with two normalisations:
   - JS `Date` instances are coerced to ISO 8601 strings (so `{ "format": "date" }` works in JSON Schema).
   - A bare-string `tags: foo` is wrapped to `["foo"]` so `tags` is always an array.
   - All other values arrive as the user wrote them.

2. **`obsidian` key — computed metadata.** A single reserved object with four sub-keys: `file`, `tags`, `body`, `links`. All file metadata, link graph, body summaries, and the tag breakdown live under this one namespace. If a note's frontmatter contains a top-level `obsidian` key, file metadata wins and the loader emits a per-note diagnostic — there is no silent shadowing.

```jsonc
{
  "title": "algorithms",                       // frontmatter
  "tags": ["algorithms", "programming"],       // frontmatter tags only (no body merge)
  "date": "2022-10-04",                        // frontmatter Date, normalised to ISO
  "math": true,
  "obsidian": {
    "file":  { path, basename, extension, folder, ctime, mtime, size },
    "tags":  { all, frontmatter, body },       // body tags live here
    "body":  { length, wordCount, headings, codeBlocks },
    "links": { outgoing, incoming }
  }
}
```

## Why this shape

- **Frontmatter at top level** keeps the common case ergonomic. "Notes tagged `project`" is `{ properties: { tags: { contains: { const: "project" } } } }`, not a 5-level-deep nested selector under `note.frontmatter.tags`.
- **One namespace, not many.** A `$file` / `$tags` / `$body` / `$links` scheme would be four collision surfaces, four things to document, four things to remember when adding a fifth. One `obsidian` key is a single thing.
- **Top-level `tags` is frontmatter-only**, not merged with body tags. The previous merged behaviour was misleading: a user writing `tags: project` and validating `{ tags: { contains: { const: "project" } } }` thought they were checking frontmatter and weren't. Body tags are accessible at `obsidian.tags.body`.
- **Date coercion fixes a documented leak.** The previous shape exposed `Date` instances, breaking `{ "format": "date" }`. The projection now does the coercion so the schema language users expect to work, works.
- **Reserved namespace, not silent shadow.** If frontmatter has an `obsidian` key, the user gets told — they're not surprised later by a rule that doesn't match.

## Cost

This is a breaking change to every rule anyone has written that relies on:

- `tags` at top level matching frontmatter + body tags (now frontmatter only — use `obsidian.tags.all` for the merged set).
- Frontmatter `Date` values being `Date` objects (now ISO strings).
- The `$file` namespace (now `obsidian.file`).

Accepted because the plugin is still pre-1.0 / not on the community browser; the cost of breaking now is much lower than the cost of carrying a bad shape forever. No migration shim, no `version: 2` flag — the projection is just the projection.

## Implication

Any future addition (a `body.raw` field, a `links.embeds` field, a `file.cwd` field) lives under `obsidian.*`. Do not add new top-level computed keys; frontmatter owns the top level.
