# Replace the note-data projection with the new shape (ADR 0002)

Status: ready-for-agent

Implement the projection contract recorded in `docs/adr/0002-note-projection-shape.md`. Breaking change — no migration, no version flag.

## Changes

### `src/note-data.ts`

Build the projection in two layers:

1. **Frontmatter at top level**, with two normalisations:
   - Coerce any `instanceof Date` value to an ISO 8601 string (`d.toISOString()` truncated to date if the time is `00:00:00.000Z`, otherwise full ISO).
   - Wrap bare-string `tags` into `[tags]`.
   - Reject (with a diagnostic on that note) any frontmatter key named `obsidian` — file metadata always wins.
2. **`obsidian` namespace** with four keys:

```ts
{
  file: {
    path: string,           // vault-relative
    basename: string,
    extension: string,
    folder: string,         // parent directory, vault-relative; "" for vault root
    ctime: string,          // ISO 8601
    mtime: string,
    size: number,           // bytes
  },
  tags: {
    all: string[],          // dedupe(frontmatter ∪ body), normalised (lowercase? keep case?  match today's behaviour)
    frontmatter: string[],  // raw frontmatter tags, normalised (leading # stripped, deduped)
    body: string[],         // inline #tag references in body, normalised
  },
  body: {
    length: number,         // characters of body content (after frontmatter strip)
    wordCount: number,      // whitespace-split, non-empty tokens
    headings: { level: number; text: string; line: number }[],
    codeBlocks: { language: string | null; line: number }[],
  },
  links: {
    outgoing: string[],     // resolved vault paths from Obsidian's metadata cache
    incoming: string[],     // resolved vault paths from Obsidian's metadata cache
  },
}
```

Read all `obsidian.*` data from the Obsidian metadata cache where possible. Don't re-parse the file unless the cache doesn't have it (size, ctime, mtime come from the vault adapter `stat`).

### Tests (`src/__tests__/note-data.test.ts`)

Cover:

- Top-level `tags` is frontmatter-only when frontmatter has `tags: [a, b]` and body has `#c`.
- Top-level `tags` is `["a"]` when frontmatter has `tags: a` (single string wrapped).
- `obsidian.tags.all` is dedupe(frontmatter ∪ body) in the same fixture.
- Frontmatter `date: 2024-01-15` arrives as `"2024-01-15"` (ISO string, not Date) at the top level.
- Frontmatter `date: 2024-01-15T10:00:00Z` arrives as the full ISO string.
- Frontmatter `obsidian: foo` triggers a diagnostic on that note; file metadata still wins.
- `obsidian.file.folder` is `"notes/blog"` for `notes/blog/algorithms.md`.
- `obsidian.file.folder` is `""` for `algorithms.md` at vault root.
- `obsidian.links.outgoing` and `obsidian.links.incoming` come from `app.metadataCache.resolvedLinks` / `unresolvedLinks` (or equivalent).
- `obsidian.body.headings` is populated correctly from the metadata cache.
- `obsidian.body.codeBlocks` enumerates fenced blocks with their language tag.

### README

Rewrite the **"The note data shape"** section to match the new contract. Drop the warning about JS `Date` objects (it's no longer a leaky abstraction). Add a new section enumerating `obsidian.*` with one selector example per sub-key:

- `obsidian.file.folder` example: a rule that fires on notes in `books/`
- `obsidian.tags.body` example: a rule that disallows inline `#draft` in published notes
- `obsidian.body.headings` example: a rule that requires at least one H1
- `obsidian.links.incoming` example: a rule that requires ≥ 3 incoming links

### Migration of existing rules in this repo

The example schema file (`Note Schema: Create example schema file` command) needs updating to match the new shape. Update the literal JSON template embedded in `src/commands.ts`.

## Acceptance

- All existing tests in `src/__tests__/note-data.test.ts`, `validation-service.test.ts`, `validator.test.ts` updated for the new shape and passing under `bun test`.
- Manual: open a vault with a `date: 2024-01-15` note and a rule that uses `{ "format": "date" }` on that field — validation passes.
- Manual: a note with frontmatter key `obsidian:` shows a diagnostic in the results sidebar; file metadata is intact in the projection.

## Out of scope

- The selector-sugar work (`.scratch/selector-sugar/`) — independent.
- The rules-as-files work (`.scratch/rules-as-files/`) — independent; both can ship in either order.
- Body raw text exposure (`obsidian.body.raw`) — would mean reading every note's content on every validation. Postpone until there's a concrete use case.
- Backlinks resolved to *linker tags* (e.g. "incoming links from notes tagged team") — JSON Schema can't express graph traversal. Out of scope until a different validation model exists.
