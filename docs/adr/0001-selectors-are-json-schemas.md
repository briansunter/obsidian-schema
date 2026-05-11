# Selectors are JSON Schemas, not a separate filter language

A rule has two fields, both JSON Schemas: `selector` (run first — does this rule apply?) and `schema` (run if selector matched — does the note conform?). There is no separate filter language for selection.

## Why this is the minority choice

Most validation tools use *globs + schema* — VS Code's `json.schemas` (`fileMatch` + `url`), ESLint `overrides[].files`, Prettier, Stylelint, TSConfig — because they think in terms of source files on disk. A second cluster uses *type-based dispatch* (Kubernetes `kind`, OpenAPI operation, MongoDB collection). True unified-language designs (CUE, Dhall, OPA/Rego) are uncommon and mostly live in the policy-as-code space.

## Why it fits this plugin

This plugin doesn't validate files; it validates **note data objects** (frontmatter + normalised tags + `$file`). The selection criteria *are* data conditions, not file-shape conditions:

- "Notes tagged `project` AND in folder `work/` AND missing a `status` field" — one JSON Schema selector with `allOf`.
- A glob plus a frontmatter-type filter would need two languages stitched together; the user would still hit JSON Schema in the validation half.

One mental model (JSON Schema for both halves) is cheaper for users to learn once and reuse than two languages where the boundary is arbitrary.

## Cost

Verbosity for trivial cases. "Notes in folder `books/`" is a one-line glob but ~5 lines of nested-property JSON Schema. Mitigation: short-form sugar (`folder: "books"`, `tags: ["project"]` etc.) that desugars to selectors — tracked in `.scratch/selector-sugar/`.

## Implication

Any future "rule shape" extension (e.g. severity, scope, ordering) must preserve the two-schema contract. Do not introduce a third language for partitioning rules.
