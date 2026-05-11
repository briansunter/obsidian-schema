# Schemas can be loaded from local vault paths or remote HTTPS URLs

A rule's `schema` (and any `$ref` resolution chain inside it) can refer to either a vault-local path or an HTTPS URL. Both forms are first-class — neither is gated behind a setting. Remote schemas are fetched once, cached locally, and re-used until the user explicitly refreshes.

This is the deliberate departure from `obsidian-data-editor` ADR 0005, which defaults to local and requires opt-in for remote. The two plugins make different bets:

- **Data editor** validates *user data files* (Kubernetes manifests, project configs) where vault contents may be sensitive, so refusing network calls by default is the privacy-correct stance.
- **Schema** validates *notes in the user's own vault*. The schemas are typically community-standard (schemastore.org, Frontmatter specs, custom team schemas hosted in a public repo) and the privacy concern is much smaller: the schema host sees that a URL was fetched, not the note contents.

The privacy cost of allowing remote schemas by default is therefore narrow (the schema URL is leaked to the host, which is the same thing that would happen if the user clicked the link in a browser) and the ergonomic win is real (drop a `https://json.schemastore.org/...` URL into a rule and it works).

## Cache

Resolved remote schemas are written into `<vault>/.obsidian/plugins/note-schema/schema-cache/<sha256>.json` keyed by URL. Subsequent loads hit the cache; the cache makes validation results reproducible offline. A **Note Schema: Refresh remote schemas** command bypasses the cache for a one-shot re-fetch.

## What this does not change

- The default config search remains local (`note-schema.json` at vault root, or the rules folder once `.scratch/rules-as-files/` lands).
- No telemetry, no analytics, no fetch beyond schema resolution.
- The plugin still doesn't transmit any vault contents — only schema URLs that the user wrote into a rule.

## Implication

Any future authoring affordance (e.g. a schemastore browser, a "common schemas" template gallery) sits on top of this — the plumbing already supports HTTPS. Do not re-introduce a "remote disallowed" flag without a new ADR; this is a deliberate posture choice, not the absence of a decision.
