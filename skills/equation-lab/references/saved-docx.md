# Saved formulas, DOCX and PPTX

Use `equationlab` or substitute the absolute path to `scripts/run`. Quote paths. Use a fresh output path for every write. With MCP pass `input` and `out` as absolute paths and follow the current tool's `inputSchema`. The CLI also accepts advanced document specs.

## Check and export LaTeX

```sh
equationlab doctor
equationlab presets
printf '%s\n' '["x_i","\\frac{1}{2}"]' | equationlab validate --stdin
equationlab render --latex 'x_i' --size 12 --compact-inline --out x.svg
equationlab render --latex 'x_i' --dpi 300 --out x.png
equationlab render --latex 'x_i' --format pdf --stdout
equationlab convert --latex 'x_i' --to mtef --out x.mtef
equationlab convert --latex 'x_i' --to ole --out x.bin
equationlab convert x.bin --to latex
equationlab convert x.bin --to svg --out from-ole.svg
```

Use one backslash in single-quoted shell LaTeX and two in JSON strings. Validate a raw formula or an array on stdin. Read each result's `ok`, `roundtripLatex`, warnings and error. A normalized round trip can use different LaTeX spelling. Check the measured width, height and baseline in points when sizing an image. With `--stdout`, SVG streams directly and PNG/PDF return base64 in JSON. A successful render verifies the local engine only. Check Windows MathType compatibility in the intended host.

## Locate equations and references

```sh
equationlab inspect "$input" --summary
equationlab inspect "$input" --offset 0 --limit 25
equationlab inspect "$input" --errors-only
equationlab inspect "$input" --query 'x_{i}'
equationlab inspect "$input" --index 12
equationlab inspect "$deck" --slide 3
equationlab audit "$input"
equationlab references "$input" '2.7'
```

An unfiltered inventory gives the package `sourceSha256` and rows with global zero-based indices and Native hashes. Keep the original indices when filtering or paging. Use a separate summary request. On DOCX inspect `part`, `layout`, `parseError`, `previewError` and `typographyError`. One detail request (`inspect INPUT INDEX` also works) adds characters, ruler and typography. `audit` checks bookmark targets and cached REF/PAGEREF fields. `references` searches by cached number, bookmark or **one-based** display ordinal.

Saved PPTX inspection is read-only. `inspect` routes by extension and `inspect-pptx` remains available. `--slide` selects a one-based `slideNumber` in presentation order. `slideOrdinal` counts equations within that slide, starting at one. Check `shapeId`, `shapeName`, `readOnly` and `error` before [editing in PowerPoint](live-word.md).

## Create editable equations

```sh
equationlab create --latex 'E=mc^2' --mode display --preset ieee --out display.docx
equationlab create --out chapter.docx --stdin <<'JSON'
{
  "equations": [
    {"latex":"x_i"},
    {"latex":"\\frac{x+1}{y}","layout":{"mode":"numbered-right","numberFormat":"(#C1.#E1)","chapter":2}}
  ],
  "references": [{"target":1,"prefix":"See equation "}]
}
JSON
equationlab audit chapter.docx
```

The reference targets the second equation by zero-based index. Each target must be numbered. Use `inline`, `display`, `numbered-left` or `numbered-right`. A new numbered document initializes its counters. The CLI accepts `label`, `typography`, `ruler` and `compactInline` per equation. Use `--no-compact-inline` or `"compactInline":false` for classic inline padding. Individual flags override the document setting. Display and numbered boxes keep classic padding.

For MCP use `equationlab_create_docx` with e.g. `{"out":"/work/new.docx","formulas":["x_i","y_i"],"mode":"inline","compactInline":true}`. For existing CLI spec files both `create SPEC.json NEW.docx` and `create NEW.docx SPEC.json` work.

## Edit from one inventory

Select the correct occurrence by location. For one formula, set the variables from the same inspection. For a batch, serialize the full request to stdin and replace the example hashes and indices with the inspected values.

```sh
equationlab edit "$input" --index 12 --sha "$native" --source-sha256 "$source" --latex 'x_i+1' --out one.docx
equationlab edit "$input" --out batch.docx --stdin <<'JSON'
{
  "sourceSha256":"<package hash>",
  "edits":[
    {"index":12,"nativeSha256":"<hash for index 12>","latex":"\\frac{x+1}{y}"},
    {"index":30,"nativeSha256":"<hash for index 30>","latex":"z"}
  ]
}
JSON
```

Pass the same batch object plus `input` and `out` to `equationlab_edit_docx`. Group operations on one index into one entry. File-based `edit-batch INPUT EDITS.json NEW.docx` also accepts `expectedNativeSha256` for the per-equation hash. If a hash fails, inspect the current document, verify the intended locations again and rebuild the request.

For a native character change use the CLI's `replacements` instead of `latex`, e.g. `"replacements":{"42":"z"}`. Use an actual Native offset from detail inspection. LaTeX string offsets differ. Optional patches include `typography`, `compactInline` and `ruler` (e.g. `[{"position":64,"type":0}]` in 1/32 pt units, or `[]` to clear). Verify with a second detail query.

## Format and number a copy

```sh
equationlab format "$input" --source-sha256 "$source" --compact-inline --dry-run
equationlab format "$input" --source-sha256 "$source" --compact-inline --out compact.docx
equationlab format "$input" --preset gb-thesis --size 12 --font 'Times New Roman' --dry-run
equationlab number "$input" --source-sha256 "$source" --format '(#C1.#E1)' --dry-run
equationlab number "$input" --source-sha256 "$source" --format '(#C1.#E1)' --out numbered.docx
```

These are independent examples. To continue from a new copy, inspect it and use its hash. With MCP set `sourceSha256` and `dryRun:true` for the preflight. Review `summary` and `skipped`. By default a skipped target prevents writing. Use `--allow-skipped` or `allowSkipped:true` only when the task permits a partial result. Compaction alone preserves Native data. A preset, size or font change can change it.

`number` reformats existing numbers. Unnumbered paragraphs can be skipped. Each pattern uses one equation counter `#E`, optionally preceded by chapter `#C` and section `#S`. Append `1`, `A`, `a`, `I` or `i` to each counter. Use `--chapter` and `--section` only for a single standard counter context. For a new chapter boundary or ambiguous fields use [live Word](live-word.md).

### Advanced specs and compatible commands

| Command | Request |
| --- | --- |
| `typography INPUT SPEC.json NEW.docx` | `{"sourceSha256":"…","indices":[0,12],"typography":{"fullSize":12,"sizes":{"1":{"unit":"%","value":65}}},"compactInline":true}` |
| `numbering INPUT SPEC.json NEW.docx` | `{"sourceSha256":"…","scope":"selected","indices":[0,12],"numberFormat":"(#C1-#E1)","updateFuture":false}` |
| `arrange-copy INPUT SPEC.json NEW.docx` | `{"sourceSha256":"…","indices":[0],"layout":{"mode":"numbered-left","numberFormat":"(#C1.#E1)"}}` |

`typography` and `numbering` run preflight and apply in one process. Number scopes include `current` with `index`, `selected` with `indices`, `all` and `future`. To set typography for future equations only, use `"indices":[]` and `"preset":{"name":"Thesis","scope":"new-equations","typography":{"fullSize":12}}`.

Use `catalog` for candidate fonts, spacing and extra-size indices. Use `format --dry-run` / `number --dry-run` (or `typography` / `numbering` with `SPEC.json`) for preflight planning and safe copy-on-write application.

Use `arrange-copy` for a standalone formula in a simple body paragraph. Inspect existing bookmarks, references and hashes afterward. Handle mixed prose, tracked changes or custom layouts in Word.

## Verify and recover

Read the new copy with `inspect`. Match `sourceSha256` to the write result's `outputSha256` and check the intended rows. Run `audit` for numbering or cross-reference work. Word's **Update Numbers** refreshes cached fields. Report skipped or unresolved items and whether the result was checked in Office.

The headless CLI exits with `0` on success, `2` for argument errors, `3` for validation or hash conflicts and `1` for runtime failures. Keep the original on failure. Correct the arguments, inspect the current input or run `doctor` as appropriate.
