# Add remote (HTTPS) schema resolution

Status: ready-for-agent

Per ADR 0004, schemas can be loaded from either vault paths or HTTPS URLs. Today the loader only handles vault-local paths. Add remote support with on-disk caching.

## Changes

### `src/schema-config.ts` (and/or `src/validator.ts`)

Where a schema reference is resolved (today: `loadVaultFile(path)`), branch on whether the string starts with `http://` or `https://`:

- **Local path** — unchanged.
- **HTTPS URL** — fetch with `requestUrl` from the `obsidian` package (works on Electron and avoids CORS), check the cache first, write the response body to the cache on success, hand the bytes to AJV the same way local paths do.

Reject `http://` URLs with a clear diagnostic ("Use https:// for remote schemas") — no plaintext fetches.

### Cache

Location: `<vault>/.obsidian/plugins/note-schema/schema-cache/<sha256(url)>.json` (use the bytes; do not store the URL in the filename so URLs with query strings or `?` are handled).

A sidecar `<sha256>.url` next to each cached file records the original URL (debugging, refresh-by-url).

On miss: fetch, validate that the response body parses as JSON, write both files atomically (write to `.tmp` then rename).

On hit: read the cached file. No network call. No expiry by default; the cache is durable until the user refreshes.

### `$ref` resolution

AJV's default `loadSchema` callback handles `$ref` to URLs out of the box; wire the same fetch+cache logic into the callback so nested `$ref`s also cache. A schema fetched from URL A whose `$ref` points at URL B should result in *two* cache entries.

### Commands

Add **Note Schema: Refresh remote schemas** — clears the cache directory and re-fetches every URL referenced by any active rule.

Add **Note Schema: Show schema cache** — opens a small modal listing cached URLs, file sizes, fetch dates; with a per-row "evict" button.

### Failure modes

- Network unreachable on a cache miss: validation fails for that rule only, with a diagnostic ("Failed to fetch <url>: <reason>"). Other rules proceed.
- Cache file corrupt: treat as miss, refetch.
- Response is not valid JSON: diagnostic, no cache write, validation fails for that rule.

### Tests (`src/__tests__/`)

Use a mock `requestUrl` (already mockable since `requestUrl` is from the `obsidian` package which is mocked in `setup.ts`):

- Local-path schema still works (regression).
- HTTPS URL on first run: triggers fetch, writes cache, validates successfully.
- HTTPS URL on second run: cache hit, no fetch.
- `Refresh remote schemas` clears cache and re-fetches.
- `http://` URL produces a diagnostic; no fetch attempted.
- `$ref` chain across two URLs creates two cache entries.
- Network failure produces a per-rule diagnostic; other rules unaffected.

### README

Update the **Writing schemas** section to document URL support. Add a short note on caching and the refresh command. Mention the privacy implication directly: "Remote schema URLs are sent to the schema host. Note contents are not."

## Acceptance

- A rule with `"schema": "https://json.schemastore.org/..."` validates successfully on a vault with network access; subsequent reloads work offline.
- The cache directory ends up at `.obsidian/plugins/note-schema/schema-cache/` with one file per fetched URL.
- The new commands are visible in the command palette.

## Out of scope

- ETag / `Last-Modified` revalidation (cache is durable until manual refresh).
- A schemastore browser inside settings (separate UX work).
- Concurrent-fetch coalescing (the dependency on AJV's loader handles serial well enough for now).
- HTTP (plaintext) support.
