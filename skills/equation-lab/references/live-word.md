# Live Word & PowerPoint operations

Use a live host for cursor or slide insertion, unsaved changes, chapter boundaries, references within existing prose or field recalculation. Start Equation Lab and enable the relevant Office add-in. Identify the document or presentation by its title, location and active selection.

`equationlab doctor` and `equationlab_doctor` report a lightweight Word connection check. A false `wordLiveBridge.connected` leaves [saved-file operations](saved-docx.md) available. A true value still requires checking the intended host and document. The headless CLI and MCP tools operate on saved copies and cannot confirm a live edit.

## Word

| Goal | Word / Equation Lab operation |
| --- | --- |
| Insert at the current Word cursor | Place a collapsed cursor in the intended body text. Choose Equation Lab's inline, centered, right-numbered or left-numbered insertion. Enter LaTeX or insert structure templates, check the preview, then use **Finish and Insert**. |
| Insert after an existing equation | Open the exact equation in Equation Lab, then use the App's **Insert into Word** menu for the intended position mode. This path places the insertion after the selected equation's paragraph. |
| Edit an existing equation | Double-click the MathType object or find it in the active document list by displayed number and LaTeX. Prefer preserving structure for character-only changes. Use **Update Equation** and wait for the Word result. |
| Change current number, chapter or section | With the target equation active, use **Document → Word Layout** for the number format and counters. A chapter/section change establishes a new context at that location and restarts the equation sequence. Check the exact boundary and the following numbered equation. |
| Add or move a number at an existing formula | Select the formula in its own plain body paragraph. Use the Word ribbon's **Left Number** or **Right Number**. Use **Update Numbers** after numbered objects move or their order changes. |
| Add a cross-reference | Place the cursor in the prose, choose **Insert Reference** in the Word ribbon, and select the exact numbered bookmark. Use surrounding text as well as the displayed number when candidates resemble each other. |
| Adjust visual style | Use the App's typography inspector for native fonts, sizes, ruler and formula spacing. For separation from surrounding prose or paragraph indent, use **Word → Paragraph**. |

For an exact insertion inside existing prose, find the anchor in the intended Word document and verify the surrounding text. If Find highlights the anchor, collapse the selection to the requested side or place the cursor between the specified characters. Check that Word shows a caret with no selected text, then use the Equation Lab Ribbon's inline formula command. Verify the formula and adjacent prose in the same paragraph after Word confirms the insertion. The App's menu for inserting after an existing equation works at the paragraph boundary.

## PowerPoint

| Goal | PowerPoint / Equation Lab operation |
| --- | --- |
| Edit an existing slide equation | Double-click the MathType OLE object on the slide (or pick it from the active presentation sidebar list) to open it in Equation Lab, then use **Update Equation** and wait for PowerPoint confirmation. |
| Insert a new equation on the current slide | Use the PowerPoint ribbon's **Insert Equation** command (or the App's top-bar PowerPoint insert action) to place a new editable MathType object on the active slide. |
| Refresh the slide equation list | Save or switch presentations in PowerPoint, then trigger **Refresh** in Equation Lab's sidebar to re-read slide order and embedded equations. |

## Coordination rules

Use the localized labels in Equation Lab and Office. Work on one verified active equation at a time. On a large document you can edit the current equation while the list loads. Wait for complete number metadata before changing numbering or selecting another row.

1. Wait for Word or PowerPoint to confirm each write. If the save is pending or uncertain, inspect the host before retrying to prevent duplicates.
2. For delivery on disk, save the host document after updating its OLE object. Run `equationlab inspect "/path/to/saved.docx"` or `equationlab inspect "/path/to/saved.pptx" --slide 3` to check the saved content.
3. For a batch on an existing DOCX, use `edit --stdin`, `format` or `number` when a saved copy is acceptable. Reopen the result in Word to check pagination, run **Update Numbers**, verify the reference text and save. Use `audit` to check the saved targets.
4. Report the document path, the affected equations or slides, host confirmation and any remaining checks.
