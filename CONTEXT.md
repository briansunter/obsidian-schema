# Obsidian Schema

A vault-wide JSON Schema validator for Obsidian notes. Users write **Rules** that combine a `selector` (which notes a rule applies to) and a `schema` (how those notes must look). Both are JSON Schemas — there is no separate filter language.

## Language

**Rule**:
A single record with `id`, `name`, optional `selector`, and a `schema`. Stored either inline in the legacy `note-schema.json` or (post-refactor) as one file per **Rule** in a vault folder. Distinct from a JSON Schema — a **Rule** *contains* two schemas plus identity / display metadata.
_Avoid_: Schema (ambiguous — see below), constraint, policy.

**Selector**:
The JSON Schema half of a **Rule** that decides whether the **Rule** applies to a given **Projection**. If the **Selector** validates the **Projection**, the **Rule** fires; otherwise it's silently skipped. Absence of a **Selector** means "apply to every note." See ADR 0001.
_Avoid_: Filter, matcher, predicate.

**Projection**:
The single JSON object built from a note before validation. Two layers: frontmatter at the top level (normalised — dates → ISO, single-string `tags` → array), and a reserved `obsidian` namespace with `file` / `tags` / `body` / `links` sub-keys. See ADR 0002.
_Avoid_: Note data, payload, document, view (each is overloaded).

**Issue**:
One validation failure for one **Rule** on one note — `{ rule, notePath, jsonPath, message, severity }`. Surfaced in the sidebar results view and in the status-bar count. Distinct from a **Diagnostic** (which is about config loading, not note content).
_Avoid_: Error, violation.

**Diagnostic**:
A problem detected at config load or schema parse — not at note validation. Examples: a rule with invalid JSON Schema syntax, a reserved-namespace collision in frontmatter, a missing cached remote schema.
_Avoid_: Issue (reserve for note-content findings), warning, error (use them only as `Diagnostic.severity` values).

**Coverage**:
Whether a note matches any enabled **Rule**'s **Selector**. The plugin treats no-coverage as *silently valid* by default (ADR 0003); a future setting may flip this to required.
_Avoid_: Match, hit.

**`obsidian` namespace**:
The single reserved top-level key in the **Projection** under which all computed metadata lives. Specifically: `obsidian.file`, `obsidian.tags`, `obsidian.body`, `obsidian.links`. Frontmatter keys named `obsidian` are shadowed and trigger a per-note **Diagnostic**.
_Avoid_: Meta, $-prefix, sigil (these were rejected in ADR 0002).

**Schema reference**:
A pointer to a JSON Schema — either a vault-relative path or an HTTPS URL (ADR 0004). Resolves to bytes that AJV compiles into a validator. Remote references are cached on disk at `.obsidian/plugins/note-schema/schema-cache/`.
_Avoid_: Path (ambiguous with vault path), URL (only sometimes).

## Relationships

- A **Rule** has at most one **Selector** and exactly one **Schema reference**.
- A **Projection** is rebuilt from a note whenever the note, its frontmatter, or its tags change.
- Each enabled **Rule** is applied to each **Projection**: **Selector** decides applicability, **Schema reference** is compiled by AJV and run, every AJV error becomes one **Issue**.
- **Diagnostics** are emitted at config-load / fetch time; **Issues** are emitted at note-validation time. They surface in the same sidebar but are distinct categories.
- **Coverage** is computed from `(note × set of enabled Rules)`; the default no-coverage behaviour is silent-valid.

## Example dialogue

> **Dev:** "If a note has `tags: project` in frontmatter and `#draft` in the body, what does a selector see at top level under the new projection?"
> **Domain expert:** "Top-level `tags` is frontmatter-only — `["project"]`. The body tag lives at `obsidian.tags.body`, and `obsidian.tags.all` is the union. So a **Selector** of `{ properties: { tags: { contains: { const: "project" } } } }` matches, and a **Selector** of `{ properties: { tags: { contains: { const: "draft" } } } }` does NOT match — which is what users expect, since `draft` is not in the frontmatter."
>
> **Dev:** "What if frontmatter has `obsidian: "something"`?"
> **Domain expert:** "We don't shadow it silently. The note's **Projection** has the real `obsidian` namespace (file metadata wins), AND we emit a per-note **Diagnostic** telling the user to rename their frontmatter key. That's the contract from ADR 0002."
>
> **Dev:** "If a rule's selector matches but the schema doesn't, that's an Issue?"
> **Domain expert:** "Right — one **Issue** per AJV error. If the selector doesn't match, the rule is silently skipped; no **Issue**, no **Diagnostic**."

## Flagged ambiguities

- "Schema" is overloaded: a JSON Schema (the format), the `schema` field of a **Rule** (one of two schemas), or a JSON Schema's compiled validator (AJV). Always qualify in code: `ruleSchema`, `selectorSchema`, `compiledValidator`.
- "Path" can mean a vault file path, a JSON Pointer into the projection (used in **Issue** messages), or a folder path inside `obsidian.file.folder`. Use the specific term: `notePath`, `jsonPath`, `folderPath`.
- "Match" is reserved for **Selector** application — a **Rule** *matches* a note when its **Selector** validates the **Projection**. Don't use "match" for AJV validation results (use "validate" / "issue").
