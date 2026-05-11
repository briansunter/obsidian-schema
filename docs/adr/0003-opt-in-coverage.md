# Coverage is opt-in: notes that match no rule are silently valid

A rule fires only when its `selector` matches the note. Notes that no rule selects produce zero issues — there is no "this note isn't covered by any schema" diagnostic. The plugin grows a vault's invariants additively; it never demands that every note be governed.

The opposite model — *required coverage*, where unmatched notes are themselves an issue — would invert the meaning of every existing rule. Today, adding a rule constrains a *subset* of notes. Under required coverage, the absence of a rule constrains *all* of them.

This shape fits the product: a personal Obsidian vault where the user is gradually formalising their note structure, not a shared/team vault enforcing a contract that every artifact must comply with. Loud "uncovered note" diagnostics would dominate the sidebar in any vault older than a week and train the user to ignore the plugin.

## Future work

A `Require coverage` setting (default off) could opt into the strict mode for shared / team vaults or for users who want to drive their vault toward full schema coverage. Until that exists, the projection-and-rules contract assumes opt-in. See `.scratch/required-coverage/`.

## Implication

A no-op rule set (zero rules, or all rules disabled) must produce zero diagnostics, not "every note is uncovered." Any future feature that surfaces unselected notes must be behind an explicit setting, not the default.
