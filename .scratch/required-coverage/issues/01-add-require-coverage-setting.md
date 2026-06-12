# Add "Require coverage" setting (opt-in strict mode)

Status: ready-for-human

Per ADR 0003, the default is opt-in coverage — notes that match no rule are silently valid. Add a setting that flips this to required coverage for users / teams that want every note to be governed.

## Why human-first

The exact semantics need design discussion: what counts as "covered"? Is one matched rule enough, or must every note match at least one *enabled* rule? What about notes deliberately outside the policy (drafts, scratch, attachments)? How loud should the diagnostic be — sidebar row, status-bar count, or just a separate "uncovered notes" view?

## Proposed shape (starting point)

- Setting **Require coverage** (default off). When off: behaviour as today (and as documented in ADR 0003).
- When on: any note whose `$file.path` (or per new projection shape `obsidian.file.path`) is not selected by at least one *enabled* rule produces a single diagnostic:
  - Severity: `warning` (not `error` — the note isn't *invalid*, just ungoverned)
  - Source: `coverage`
  - Message: "No rule covers this note"
- An **Exclude paths** setting (vault-relative glob patterns, multi-line textarea) so users can opt specific paths out of the coverage requirement — drafts, attachments, daily notes scaffolds. Globs use the existing `*` / `**` semantics from `src/schema/glob.ts` (if available; otherwise reuse the schema-mapping glob code).
- The status-bar item gets a third state: today it shows "issue count" or "config error"; with required coverage on, it also distinguishes uncovered-note count vs validation-issue count.

## Acceptance

- Off (default): no behaviour change. Adding the setting does not produce new diagnostics on any vault.
- On with one passing rule: notes that match the rule pass; notes that match no rule produce one `coverage` warning each.
- On with **Exclude paths** matching a note: that note produces no coverage warning even if no rule selects it.
- A no-op rule set with required-coverage on produces a coverage warning per non-excluded note (and the setting clearly explains this in its help text — users shouldn't enable this without rules).

## Out of scope

- Per-rule `requireCoverage` (rule-scoped coverage) — adds complexity without obvious demand.
- An "uncovered notes" dedicated view — coverage diagnostics can live in the existing results sidebar for now.
- Auto-suggesting which rule should cover a given note. Cute, but a much bigger project.
