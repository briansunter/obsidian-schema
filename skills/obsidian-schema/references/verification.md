# Offline verification

The repository includes a read-only command-line validator. Run it from the plugin checkout with a sample vault containing a `note-schema.json` file and a few Markdown notes.

```sh
node cli/note-schema-lint.mjs --vault ./sample-vault
node cli/note-schema-lint.mjs --vault ./sample-vault --format json
node cli/note-schema-lint.mjs --vault ./sample-vault --rule tasting-card "Tastings/Sample.md"
```

Set `--vault` to the directory you want to check. Use `--schema` to select a different rules file. A positional note path can be relative to the vault. Its exact spelling matters on case-sensitive filesystems.

An exit code of **0** means the selected checks passed. **1** indicates validation issues. **2** indicates an invalid command, unreadable input, or a configuration error. JSON output includes issue paths and counts for rule matches.

With the [worked examples](examples.md), verify that a valid note passes, that removing a required property produces the expected issue, and that an unrelated note stays outside the rule. Confirm inline-tag and editor behavior in Obsidian if your workflow depends on them.
