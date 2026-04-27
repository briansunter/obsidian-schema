---
name: obsidian-schema
description: Write and debug Note Schema rules for Obsidian note properties, tags, and file paths.
---

# Note Schema rules

Note Schema reads rules from `note-schema.json` at the vault root. Each rule has a stable ID, an optional selector that chooses notes, and a JSON Schema that checks the selected notes.

## Write a rule

1. Pick the field, tag, or folder that identifies the notes. Inspect a sample note and decide which properties must be present.
2. Write a selector that requires its identifying fields. A JSON Schema `properties` clause alone allows a missing property.
3. Add checks for required fields and value types. A missing key and a key containing YAML `null` have different meanings.
4. Test a matching note, an unrelated note, and a matching note with an invalid value. Use **Validate current note** for a single edit and **Validate vault** for a broader check.

## Example

This rule checks the roast level of notes tagged `tasting`.

```json
{
  "version": 1,
  "rules": [{
    "id": "tasting-card",
    "name": "Tasting card",
    "selector": {
      "type": "object",
      "required": ["tags"],
      "properties": {"tags": {"type": "array", "contains": {"const": "tasting"}}}
    },
    "schema": {
      "type": "object",
      "required": ["roast"],
      "properties": {"roast": {"enum": ["light", "medium", "dark"]}}
    }
  }]
}
```

## Debug a result

If a note fails to appear, check the selector against the note’s merged tags and its vault-relative `$file.path`. If a note appears unexpectedly, check whether an absent selector field passes. If the note matches and raises an issue, use its field path to find the property that failed.

## References

- [Note data](references/data-shape.md) describes the properties available to a rule.
- [Selectors](references/selectors.md) shows tag, property, and path matches.
- [Field schemas](references/schemas.md) covers nullable fields, numeric ranges, and arrays.
- [Worked examples](references/examples.md) includes a complete configuration and synthetic notes.
- [Offline verification](references/verification.md) explains how to validate a sample vault from the command line.
