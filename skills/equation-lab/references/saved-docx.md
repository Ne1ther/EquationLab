# Saved DOCX & PPTX commands

Set `eq` to the absolute path of `scripts/run` inside this Skill. For a Skill installed or exported from the macOS App, it uses the App's bundled Node runtime. If the App moves, install or export the Skill again. From the source checkout the launcher can use the checkout's Node 24 dependencies.

```sh
eq="$HOME/.agents/skills/equation-lab/scripts/run"
sh "$eq" inspect "$input"
sh "$eq" inspect "$input" --summary
sh "$eq" inspect "$input" --offset 0 --limit 25
sh "$eq" inspect "$input" --errors-only
sh "$eq" inspect "$input" 12
sh "$eq" cli audit "$input" > "$audit"
sh "$eq" cli references "$input" '2.7'
sh "$eq" cli read-preset "$input"
```

The compact inventory uses zero-based indices. On long documents, start with `--summary` (returns `sourceSha256`, `numberFormat`, `equationCount`, `errorCount`, and per-`part` counts without dumping all rows), then page with `--offset N --limit N` or filter broken items with `--errors-only` (which add `totalCount` and `returnedCount`). `inspect INPUT INDEX` returns one equation's character offsets, native typography, and ruler tabs. `audit` lists equation targets, bookmarks, cached REF/PAGEREF text, and structural findings. `references` searches referenceable numbered targets by cached number, bookmark, or one-based equation display index.

## Inspect saved PowerPoint (`.pptx`) files

```sh
sh "$eq" inspect-pptx "$deck"
sh "$eq" inspect-pptx "$deck" --summary
sh "$eq" inspect-pptx "$deck" --slide 3
sh "$eq" inspect-pptx "$deck" --offset 0 --limit 20 --errors-only
sh "$eq" inspect-pptx "$deck" 4
```

`inspect-pptx` reads embedded MathType OLE objects in presentation slide order (ignoring `mc:Fallback` duplicates) and returns `sourceSha256`, `slideCount`, `equationCount`, and compact rows (`index`, `slideNumber`, `slideOrdinal`, `shapeId`, `shapeName`, `part`, `progId`, `latex`, `nativeSha256`, `readOnly`, `error`). Pass an `INDEX` for one equation's full metadata. Saved `.pptx` support is read-only; to insert or edit slide equations, use [Live Word & PowerPoint operations](live-word.md).

## Generate new editable equations

Create a standalone DOCX fragment with real embedded MathType equation objects. The following spec generates an inline formula and a numbered fraction, then adds a Word REF to the numbered formula in the new document.

```json
{
  "numberingFamily": "mathtype",
  "equations": [
    { "latex": "x^{2}+1", "layout": { "mode": "inline" } },
    {
      "latex": "\\frac{x+1}{y}",
      "layout": { "mode": "numbered-right", "numberFormat": "(#C1.#E1)", "chapter": 2 }
    }
  ],
  "references": [{ "target": 1, "prefix": "See equation " }]
}
```

```sh
sh "$eq" create "$spec" "$new_docx"
sh "$eq" cli audit "$new_docx"
```

`layout.mode` accepts `inline`, `display`, `numbered-left`, and `numbered-right`. Each new equation can also carry `typography` and `ruler`. A numbered standalone document initializes its own counter context. For insertion in existing Word prose, find and verify the exact range in the destination, then use the Ribbon flow with the destination's counters. [Live Word & PowerPoint operations](live-word.md)

`create` defaults to compact inline boxes. Set `"compactInline": false` at the document level for classic 2 pt padding. An equation's own boolean overrides the document setting. Display and numbered equations always use classic padding.

Each `references[].target` is a zero-based index into `equations`. In the example, `1` targets the second equation. The `references` query command also accepts the one-based display ordinal when searching a saved document.

## Modify existing equations in one pass

`edit-batch INPUT EDITS.json NEW_OUTPUT.docx` accepts a JSON object with `sourceSha256` and an `edits` array. Copy the top-level `sourceSha256`, each `index`, and each equation's `nativeSha256` from the same inventory. This binds the entire request to the inspected file version even when equations have identical Native data. Use `latex` for a structural rebuild, `replacements` for native character edits, and add `typography` or `ruler` only where requested. Hold together changes to one equation in the same entry. Entries with separate operations on different equations belong in one invocation.

```json
{
  "sourceSha256": "<package hash from inspect>",
  "edits": [
    {
      "index": 12,
      "expectedNativeSha256": "<hash for index 12>",
      "latex": "\\frac{x+1}{y}",
      "typography": { "fullSize": 12 }
    },
    {
      "index": 30,
      "expectedNativeSha256": "<hash for index 30>",
      "replacements": { "42": "z" }
    }
  ]
}
```

Each changed inline equation keeps its compact box when detected. Set `compactInline` on an individual `edits[]` entry to request compact (`true`) or classic (`false`) padding.

Use the actual character offset returned by `inspect INPUT 30` for the second entry. The displayed character position in LaTeX is independent of the offset in the Native stream. To adjust the native ruler alone, supply `"ruler":[{"position":64,"type":0}]` or `"ruler":[]` to clear it. The position is in 1/32 pt units. Verify the desired ruler by reading the result back.

```sh
sh "$eq" cli edit-batch "$input" "$edits" "$new_docx"
sh "$eq" inspect "$new_docx"
```

When only a specific character needs to change, prefer `replacements` to preserve the equation's structure and local choices. If a structural rebuild reports an unsupported formula, retain the original and try a narrower supported operation or the live Word route. The command also accepts a bare edits array for an already pinned source snapshot; use the object form for ordinary file workflows.

## Number formats, styles, spacing and layout

Prefer the single-process `typography` and `numbering` transactions: they run preflight and apply in one Node process (reusing in-process preview renders for `typography`), require `sourceSha256` in `SPEC.json`, refuse to overwrite the input, and abort before writing if any target is `skipped` unless `"allowSkipped": true` is explicitly set.

```sh
sh "$eq" numbering "$input" "$number_spec" "$new_numbered"
sh "$eq" typography "$new_numbered" "$style_spec" "$new_styled"
```

To tighten all eligible inline previews in one pass, run `sh "$eq" typography "$input" "$style_spec" "$new_styled"` with this spec. Native bytes and standalone equation boxes stay unchanged.

```json
{"sourceSha256":"<hash from inspect>","compactInline":true}
```

Add `indices` to restrict the selection. Add `"typography":{"fullSize":14}` or a font patch to change typography in the same pass. The typography patch applies to all selected equations, while only inline boxes tighten. When repeating the operation, use the new copy's hash and a fresh output path. Matching boxes report `unchanged`.

### Other transaction examples

```json
{"sourceSha256":"<hash from inspect>","scope":"selected","indices":[0,12],"numberFormat":"(#C1-#E1)","updateFuture":false}
```

```json
{"sourceSha256":"<hash from inspect>","indices":[0,12],"typography":{"fullSize":12,"sizes":{"1":{"unit":"%","value":65}}},"allowSkipped":false}
```

```json
{"sourceSha256":"<hash from inspect>","indices":[],"preset":{"name":"Thesis formulas","scope":"new-equations","typography":{"fullSize":12}}}
```

When you need to inspect a dry-run plan file first before writing, the two-step CLI commands remain available:

```sh
sh "$eq" cli plan-numbering "$input" "$number_options" "$number_plan"
sh "$eq" cli apply-numbering "$input" "$number_plan" "$new_numbered"
sh "$eq" cli plan-typography "$new_numbered" "$style_options" "$style_plan"
sh "$eq" cli apply-typography "$new_numbered" "$style_plan" "$new_styled"
```

Number scopes are `current` with `index`, `selected` with `indices`, `all` for eligible existing numbers, and `future` for only the default. Counters use `#C` for chapter, `#S` for section and `#E` for equation. A format suffix is `1`, `A`, `a`, `I`, or `i`. Every format requires an equation counter. An existing legacy number without a bounded reference bookmark can be limited to a separator or bracket change; check the per-target report.

`sh "$eq" catalog` returns the native spacing and extra-size indices, units and candidate font names. Choose a concrete setting from the catalog and selected equation rather than guessing. Use `typography.spaces` for formula internals, for example `{"spaces":{"16":{"unit":"%","value":100}}}` uses the operator spacing factor. Word paragraph spacing, indentation, and line spacing belong to Word's paragraph/style controls.

For a left/right/centered position change of selected existing body formulas, plan the indices from an inventory on the same saved version:

```json
{"sourceSha256":"<hash from inspect>","indices":[0],"layout":{"mode":"numbered-left","numberFormat":"(#C1.#E1)"}}
```

```sh
sh "$eq" arrange-copy "$input" "$arrangement" "$new_layout"
```

The helper checks the source package hash, copies to an unused filename, and validates existing bookmarks, reference resolution and Native hashes after rearrangement. Use a simple paragraph with one standalone formula; the engine rejects mixed prose, protected, tracked, ambiguous or custom layouts. To set the document-wide future format, make a separate `future` numbering transaction or plan.

## Check the saved output

Inspect the resulting copy and run one audit to compare reference targets and state. Review changed, unchanged and skipped targets. A successful native hash or preview check establishes package-level behavior; open the result in Word and use **Update Numbers** when recalculation or actual display matters.

## Known engine boundaries

- Chapter/section breaks reset the equation counter by default (`resetEquation: true`); pass `"resetEquation": false` explicitly only when a document keeps continuous equation numbering across chapters.
- Equation previews use TrueType font-backed vector PDF glyphs (`3A`), while some exotic MathType native settings preserve bytes without exact visual preview parity across hosts.
- Word for Mac local **Save as PDF** rasterizes VML equation objects; when pure vector PDF output is required, export via Microsoft cloud PDF conversion or Word on Windows.
