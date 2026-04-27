# Worked examples

In a sample vault, save this configuration as `note-schema.json`. The first rule selects notes by tag. The second checks notes saved under `Drafts/`.

```json
{
  "version": 1,
  "rules": [
    {
      "id": "tasting-card",
      "name": "Tasting card",
      "selector": {
        "type": "object",
        "required": [
          "tags"
        ],
        "properties": {
          "tags": {
            "type": "array",
            "contains": {
              "const": "tasting"
            }
          }
        }
      },
      "schema": {
        "type": "object",
        "required": [
          "roast"
        ],
        "properties": {
          "roast": {
            "enum": [
              "light",
              "medium",
              "dark"
            ]
          }
        }
      }
    },
    {
      "id": "draft-status",
      "name": "Draft status",
      "selector": {
        "type": "object",
        "required": [
          "$file"
        ],
        "properties": {
          "$file": {
            "type": "object",
            "required": [
              "path"
            ],
            "properties": {
              "path": {
                "type": "string",
                "pattern": "^Drafts/"
              }
            }
          }
        }
      },
      "schema": {
        "type": "object",
        "required": [
          "stage"
        ],
        "properties": {
          "stage": {
            "enum": [
              "outline",
              "editing",
              "ready"
            ]
          }
        }
      }
    }
  ]
}
```

## Try the tasting rule

Create `Tastings/Sample.md` with this frontmatter.

```yaml
---
tags: [tasting]
roast: light
---
```

The note passes. Remove `roast` and validate it again to see a missing-property issue. Remove the tasting tag and the rule skips this note.

## Try the draft rule

Create `Drafts/Sample.md` and set `stage: outline` in its frontmatter. Change the value to `archived` to see the enum check. Move the note outside `Drafts/` to see how the folder selector changes the result.
