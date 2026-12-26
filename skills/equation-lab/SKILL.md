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
| Recognize a screenshot or cropped PDF region | `equationlab_recognize_formula_image` | `recognize` |
| Export PDF, SVG, EPS, PNG, TIFF or JPEG | `equationlab_render_formula` | `render` |
| Inventory a DOCX or read-only PPTX | `equationlab_inspect_document` | `inspect` or `inspect-pptx` |
| Create editable formulas | `equationlab_create_docx` | `create` |
| Replace selected formulas | `equationlab_edit_docx` | `edit` |
| Convert Word OMML and MathType in a saved copy | `equationlab_convert_omml` | `convert-omml` |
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
equationlab convert-omml draft.docx --direction native-to-omml --dry-run
equationlab convert-omml draft.docx --direction omml-to-native --out editable.docx
equationlab format draft.docx --preset cjk-5 --compact-inline --dry-run
```

For manuscript migration, use UTF-8 `.tex`, `.md` or `.markdown` files. The dry run lists labels, references and warnings before rendering. Import handles up to 500 equations, counting each numbered alignment row separately. Review unresolved references and unsupported commands. The importer does not execute TeX macros or load included files. Export reads the Word body and uses the output extension to select TeX or Markdown. Compile Chinese TeX output twice with XeLaTeX and CTeX to resolve references.

Equation Lab does not bundle or distribute commercial fonts. On macOS you can [import your licensed Windows MathType fonts](references/installing.md#local-fonts-on-macos) for use inside the renderer without installing them system-wide.

Run `presets` for font details. Choose `gb-thesis` (12 pt), `cjk-5` (10.5 pt), `ieee` (10 pt) or `ppt` (20 pt). New inline equations default to compact boxes.

## Formula screenshots

Crop a single formula to PNG, JPEG or WebP first. The CLI reads a file up to 16 MiB or a base64 image data URL via `--stdin`. The local service accepts `POST /api/ocr/recognize` with the same JSON fields as MCP (`image` as a data URL, optional `provider`, `nativePreview` and `allowRemote`). JSON frames must fit in 16 MiB. Use `GET /api/ocr/providers` to check configuration without running a model. In the desktop LaTeX panel click OCR or paste/drop a screenshot. Its 5 MB message limit includes base64. Check the transcription before replacing the current formula.

Set variables in the environment of the process that starts the CLI, MCP, local service or desktop app. Restart that process after changing them. Neither backend runs by default.

```sh
export EQUATIONLAB_OCR_COMMAND=pix2tex
equationlab recognize formula.png --native-preview

export EQUATIONLAB_OCR_BASE_URL=http://127.0.0.1:11434/v1
export EQUATIONLAB_OCR_MODEL="$LOCAL_VISION_MODEL"
equationlab recognize formula.png --provider openai-compatible
```

- `local-cli` is the default. Use an installed `pix2tex`, `rapid-latex-ocr` or an absolute path to a trusted executable that prints only LaTeX on stdout. Configure a JSON argument array with one standalone `{image}`, for example `EQUATIONLAB_OCR_ARGS='["--input","{image}"]'`. The default is `["{image}"]`. Use a trusted wrapper for other flags or output formats. Check the tool's own network behavior and install its model offline before handling private images.
- For LM Studio use its local API base, for example `http://127.0.0.1:1234/v1`. Select an installed vision model. Supply `EQUATIONLAB_OCR_API_KEY` only through the launch environment if needed. Non-loopback endpoints require HTTPS, `EQUATIONLAB_OCR_ALLOW_REMOTE=1` and explicit consent for each image (`--allow-remote` or `allowRemote: true`). Never send a screenshot outside the machine without user consent.
- `EQUATIONLAB_OCR_TIMEOUT_MS` defaults to 30000 (maximum 50000). Compare `rawLatex`, `normalizedLatex` and `diagnostics`. A successful native check verifies conversion, not recognition accuracy. With `nativePreview`, successful results include `nativeBase64` and `svg` inside `nativePreview`.

## Edit and verify a saved copy

1. Inspect once. On long documents start with `--summary`, then filter or page. Check the location and LaTeX, since numbers and formulas can repeat.
2. Use the same inventory's `sourceSha256` and each zero-based `index` plus `nativeSha256`. Send all replacements in one `edit --stdin` or `edit-batch` request. On conflict, inspect again and reselect the targets.
3. For conversion, formatting or numbering use `dryRun` or `--dry-run`. Review skipped targets before allowing a partial result. Always choose a fresh output path.
4. Inspect the new copy. Check changed formulas and untouched Native hashes, then audit relevant bookmarks and references. Report the output path, changes, skips and verification limits. Word must recalculate cached fields.

See [saved-file recipes](references/saved-docx.md) for request bodies, `convert`, native character edits, `typography`, `numbering` and layout changes.
