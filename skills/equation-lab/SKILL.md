---
name: equation-lab
description: Use Equation Lab to create, inspect, edit, number, cross-reference, or format editable MathType equations in Word DOCX and PowerPoint PPTX files, including long documents. Applies to Equation Lab or MathType formula work in Word/PowerPoint and to saved DOCX/PPTX copy automation.
---

# Equation Lab for Word and PowerPoint formulas

Choose the route from the user's destination.

- **A new file or a saved DOCX copy.** Use the local Node tools for compact inspection, editable formula generation, targeted batch edits, single-process typography/numbering updates, and verification. Read [Saved DOCX & PPTX commands](references/saved-docx.md).
- **A saved PPTX copy.** Use `inspect-pptx` to inventory embedded MathType equations by slide, extract LaTeX, and read Native SHA-256 hashes (saved-file `.pptx` inspection is read-only; edit slides through live PowerPoint). Read [Saved DOCX & PPTX commands](references/saved-docx.md).
- **Live Word or PowerPoint.** Use the Word/PowerPoint ribbon and Equation Lab editor for inserting at an active cursor or slide, editing unsaved documents, double-clicking embedded equations, or live SEQ/REF evaluation. Read [Live Word & PowerPoint operations](references/live-word.md).

When several existing DOCX formulas need changes and the user accepts a saved copy, prefer one file batch even if the document is open in Word. When the user specifies an insertion point inside existing Word prose, use that exact Word body range and the Ribbon's inline insertion command.

Run `scripts/run` from this Skill with the user's explicit document paths. When installed or exported from the Mac App, the launcher uses the App's bundled runtime and tools; a developer can also run it from the Equation Lab checkout with its Node 24 dependencies installed. Quote document paths and use absolute paths when executing in another directory.

For a first inventory, pass the file path to `inspect` (DOCX) or `inspect-pptx` (PPTX): `sh "$skillDir/scripts/run" inspect "$input" --summary` on long files, or omit `--summary` for small documents. Saved-file commands run locally with the App closed. If another AI client cannot discover this Skill, follow [the shared Skill setup](references/installing.md).

## Work from a stable document version

A single inspection gives each formula's zero-based index, location (`part` or `slideNumber`), editable LaTeX, exact Native SHA-256, and the package `sourceSha256`. Equal LaTeX can appear in multiple places and displayed numbers can repeat after chapter changes. Bind each replacement to its `index` and `nativeSha256`, and bind every batch or transaction to the `sourceSha256` from the same inventory.

Combine multiple edits to existing DOCX equations into one `edit-batch` call. Prefer the single-process `typography` and `numbering` transactions over two-step `plan-*` / `apply-*` so preview renders stay cached in one process; by default they refuse to write when any target is `skipped` unless `"allowSkipped": true` is set explicitly. Reuse the first inventory for operations on that version, and inspect the new copy after any structural change. Use single-index detail queries only for the chosen equation's characters, ruler, or typography.

`create` uses compact inline boxes by default. Set `"compactInline": false` to keep classic padding. To tighten existing inline equations without changing Native data, run `typography` with `{"sourceSha256":"<hash from inspect>","compactInline":true}`.

Each write operation creates a new `.docx` filename and never overwrites the source. Use live Word to resolve actual SEQ/REF field values, pagination, locking, or tracked changes.

## Verify and return the result

Read back the resulting `.docx` with `inspect` or `cli audit` to verify edited equations, bookmarks, and references in scope, and compare untouched Native hashes when exact preservation is requested. Displayed field results in packages are cached; open in Word and run **Update Numbers** when live field values or pagination matter.

For a live Word or PowerPoint write, wait for Equation Lab's host confirmation before retrying, and inspect the host if confirmation is uncertain. Report the output path or live document, operations completed, skipped items, and the exact level of verification performed.
