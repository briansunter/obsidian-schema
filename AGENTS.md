Work in this checkout and verify the change locally.
Gate: `bun run check`. After changing src/ or scripts/vault-linter/, run `bun run build:cli` and commit cli/note-schema-lint.mjs (a test fails if it is stale).
Release: set package.json version, `bun run version`, commit, then push an annotated numeric tag (no "v"); the Release workflow attaches the assets.
