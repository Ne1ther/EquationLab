---
name: equation-lab
description: Validate, render or convert LaTeX, create and edit native MathType OLE equations in Word DOCX, batch-format or renumber equations, audit cross-references and inspect PowerPoint PPTX. Use for Equation Lab CLI, MCP and live Office workflows.
---

# Equation Lab

Prefer the local MCP tools when available. Otherwise run `equationlab` or this Skill's `scripts/run`. Use absolute paths and pass JSON via `--stdin` to avoid temporary specs. Office can stay closed for saved files.

| Task | MCP tool | CLI |
| --- | --- | --- |
| Check engine and Word connection | `equationlab_doctor` | `doctor` |
| Manage local fonts on macOS | CLI only | `fonts status`, `fonts import`, `fonts enable`, `fonts disable`, `fonts clear` |
| Ignore local fonts for one command | CLI only | `--no-user-fonts` |
| Verify a formula round trip | `equationlab_validate_formula` | `validate` |
| Export PDF, SVG, EPS, PNG, TIFF or JPEG | `equationlab_render_formula` | `render` |
| Inventory a DOCX or read-only PPTX | `equationlab_inspect_document` | `inspect` or `inspect-pptx` |
| Create editable formulas | `equationlab_create_docx` | `create` |
| Replace selected formulas | `equationlab_edit_docx` | `edit` |
| Change fonts, sizes or inline padding | `equationlab_format_docx` | `format` |
| Reformat existing numbers | `equationlab_number_docx` | `number` |
| Check bookmarks and fields | `equationlab_audit_docx` | `audit`, `references` |
| Import TeX or Markdown with numbered equations | `equationlab_migrate_tex` | `migrate-tex` |
| Export DOCX body text and MathType equations | `equationlab_export_tex` | `export-tex` |

For an unsaved document, insertion at a specific cursor, editing a slide or recalculating fields, follow [live Word and PowerPoint](references/live-word.md). For engine discovery or `equationlab mcp`, see [setup](references/installing.md).

## Quick recipes

```sh
equationlab fonts status
equationlab doctor --no-user-fonts
equationlab validate --latex '\frac{a}{b}'
equationlab render --latex 'x_i' --compact-inline --out formula.svg
printf '%s\n' '{"formulas":["x_i","y_i"]}' | equationlab create --stdin --preset gb-thesis --out draft.docx
equationlab inspect draft.docx --query 'x_{i}'
equationlab migrate-tex paper.tex --dry-run
equationlab migrate-tex paper.tex --out manuscript.docx
equationlab export-tex manuscript.docx --out revised.md
equationlab format draft.docx --preset cjk-5 --compact-inline --dry-run
```

For manuscript migration, use UTF-8 `.tex`, `.md` or `.markdown` files. The dry run lists labels, references and warnings before rendering. Import handles up to 500 equations, counting each numbered alignment row separately. Review unresolved references and unsupported commands. The importer does not execute TeX macros or load included files. Export reads the Word body and uses the output extension to select TeX or Markdown. Compile Chinese TeX output twice with XeLaTeX and CTeX to resolve references.

Equation Lab does not bundle or distribute commercial fonts. On macOS you can [import your licensed Windows MathType fonts](references/installing.md#local-fonts-on-macos) for use inside the renderer without installing them system-wide.

Run `presets` for font details. Choose `gb-thesis` (12 pt), `cjk-5` (10.5 pt), `ieee` (10 pt) or `ppt` (20 pt). New inline equations default to compact boxes.

## Edit and verify a saved copy

1. Inspect once. On long documents start with `--summary`, then filter or page. Check the location and LaTeX, since numbers and formulas can repeat.
2. Use the same inventory's `sourceSha256` and each zero-based `index` plus `nativeSha256`. Send all replacements in one `edit --stdin` or `edit-batch` request. On conflict, inspect again and reselect the targets.
3. For formatting or numbering use `dryRun` or `--dry-run`. Review skipped targets before allowing a partial result. Always choose a fresh output path.
4. Inspect the new copy. Check changed formulas and untouched Native hashes, then audit relevant bookmarks and references. Report the output path, changes, skips and verification limits. Word must recalculate cached fields.

See [saved-file recipes](references/saved-docx.md) for request bodies, `convert`, native character edits, `typography`, `numbering` and layout changes.
