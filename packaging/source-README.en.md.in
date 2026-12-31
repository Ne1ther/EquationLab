<p align="center">
  <img src="design/equation-lab-icons/v6/png/e2-lab-cream-optical-1024.png" width="104" height="104" alt="Equation Lab">
</p>

<h1 align="center">Equation Lab</h1>

<p align="center">
  Keep editing existing MathType equations in Word (and optionally PowerPoint) on Apple Silicon Macs.
</p>

<p align="center">
  <a href="https://github.com/Ne1ther/EquationLab/releases/tag/v0.9.7"><img src="https://img.shields.io/github/v/release/Ne1ther/EquationLab?label=Release&style=flat-square&color=2d6cdf" alt="Latest Release"></a>
  <a href="https://ne1ther.github.io/EquationLab/"><img src="https://img.shields.io/badge/Website-ne1ther.github.io-0f766e?style=flat-square" alt="Product Website"></a>
  <img src="https://img.shields.io/badge/macOS-14%2B%20%C2%B7%20Apple%20Silicon-2f3437?style=flat-square" alt="macOS 14+ Apple Silicon">
  <img src="https://img.shields.io/badge/Office-Word%20%2B%20Optional%20PowerPoint-1f6feb?style=flat-square" alt="Word and optional PowerPoint for Mac">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-555555?style=flat-square" alt="MIT License"></a>
</p>

<p align="center">
  <a href="https://github.com/Ne1ther/EquationLab/releases/download/v0.9.7/Equation-Lab-0.9.7.pkg"><strong>⬇ Download v0.9.7 Installer (build 134)</strong></a>
  &nbsp;·&nbsp;
  <a href="https://ne1ther.github.io/EquationLab/"><strong>🌐 Website</strong></a>
  &nbsp;·&nbsp;
  <a href="https://github.com/Ne1ther/EquationLab/releases/download/v0.9.4/EquationLab-0.9.4-demo-zh.mp4"><strong>▶ 34-second demo</strong></a>
  &nbsp;·&nbsp;
  <a href="#side-by-side-layout-comparison">📐 Comparison</a>
  &nbsp;·&nbsp;
  <a href="#optional-local-fonts-process-isolated">🔤 Local Fonts</a>
  &nbsp;·&nbsp;
  <a href="#headless-cli-mcp-and-ai-clients">⌨ Headless CLI / MCP</a>
  &nbsp;·&nbsp;
  <a href="docs/examples/equation-lab-30-formulas.docx">30-Equation Sample</a>
  &nbsp;·&nbsp;
  <a href="docs/releases.md">Release Notes</a>
  &nbsp;·&nbsp;
  <a href="docs/install.md">Install &amp; Troubleshooting</a>
  &nbsp;·&nbsp;
  <a href="README.md">中文</a>
</p>

<p align="center">
  <a href="docs/preview/workbench-0.9.4.png"><img src="docs/preview/workbench-0.9.4.png" alt="Dark workbench showing equation (1.5), the selected discriminant, and its red Word preview" width="100%"></a><br>
  <sub>Choose <strong>MathType 7.8 Match (Times+Symbol 12)</strong> in Style. Select the discriminant and click red to see the result in the Word preview.</sub>
</p>

> [!NOTE]
> Requires **an Apple Silicon Mac with macOS 14 or later**. The installer includes the app, Word plugin, open-source fonts and runtime. You can use it without MathType. Office integration requires the corresponding desktop app for Mac. Enable the optional PowerPoint plugin under Office Plugins.

> [!TIP]
> **v0.9.7** focuses on end-to-end smoothness: adds preview-to-save warm caching, preserved undo history with raw-byte Undo Last Update, `⌘S` keep-editing live updates, and opt-in auto-sync—while slashing sidebar refresh and foreground GPU/WindowServer overhead so macOS system animations stay fluid on high-refresh 5K displays. [Release notes](docs/releases.md)

---

## At a glance

I built Equation Lab after switching to an Apple Silicon Mac. I wanted to keep working on the MathType equations I’d written in Word on Windows. Now I can double-click a supported equation in Word, edit it and click **Update equation** to put it back in the same place. I can also open the app on its own to write equations with templates or LaTeX.

- **Edit and export.** Existing equations keep their own fonts and sizes. Change the style, font or color of a single character, or add a box, strikeout or vector arrow. Press **⌥⌘E** to export PDF, SVG, EPS, PNG, TIFF or JPEG. [Editor guide](docs/features.md) · [Draft recovery](docs/draft-recovery.md)
- **Presets.** New equations start in 12 pt Times New Roman. Choose an installed macOS font for each of the 12 style slots. Save your settings under a name or use the built-in MathType 7.8 Match preset. [New equation defaults](docs/new-formula-defaults.md)
- **Numbers and references.** Use the Word ribbon to insert an inline, centered or left- or right-numbered equation. Set chapters, sections and number formats in **Document → Placement & numbering**. Search by number or nearby text to insert a reference. Click **Update Numbers** after adding or removing equations.
- **Batch edits.** New inline equations use compact boxes by default. For existing documents, check numbers and references, tighten inline boxes or apply a named preset. Review the proposed changes before saving a Word copy. [Document tools](docs/document-tools.md)
- **Convert, migrate, and OCR.** Preflight and batch-convert saved `.docx` copies between native Word OMML and MathType while preserving body text, numbering fields, and bookmarks. The CLI and MCP also migrate `.tex` / Markdown manuscripts to and from MathType DOCX, and include opt-in local-first screenshot OCR (off by default). [Website](https://ne1ther.github.io/EquationLab/) · [Skill guide](skills/equation-lab/SKILL.md)

---

## Side-by-side layout comparison

Both images show **the same 12 pt Word document**, exported to PDF in Word for Mac and rendered at 300 DPI. The Windows column was created in Word 16 with MathType 7.8 and `Times+Symbol 12.eqp`, then transferred to the Mac unchanged. Equation Lab used its built-in MathType 7.8 Match preset. Both columns contain `Equation.DSMT4` objects.

### 1. Out of the box (public open-source rendering, zero commercial fonts)

<p align="center">
  <a href="docs/preview/word-comparison-0.9.4.png"><img src="docs/preview/word-comparison-0.9.4.png" alt="Same-document 12 pt 3-way comparison: Word native OMML vs Windows MathType 7.8 vs Equation Lab v0.9.4 open-source mode" width="100%"></a><br>
  <sub>With the bundled STIX Two Math and macOS system fonts, all six samples were within <strong>0.20 pt</strong> of the Windows originals in width and height.</sub>
</p>

### 2. Four-way comparison (including optional local Windows fonts)

<p align="center">
  <a href="docs/preview/word-comparison-4way-0.9.4.png"><img src="docs/preview/word-comparison-4way-0.9.4.png" alt="Same-document 12 pt 4-way comparison: Word OMML vs Windows MathType 7.8 vs Equation Lab open-source vs Equation Lab with local fonts" width="100%"></a><br>
  <sub>Four-way capture: Word native OMML (Cambria Math), Windows MathType 7.8, Equation Lab open-source mode, and Equation Lab with user-supplied local Windows fonts (native <code>SymbolMT</code> integrals, built-up fence pieces, and <code>1/3</code> GDI italic shear)</sub>
</p>

- In a separate test of 112 thesis equations, we compared the results with the original dimensions stored in Word (`dxaOrig` and `dyaOrig`). All 112 were within 2.2 pt in both modes. The default fonts put 86 equations (76.8%) within 1.2 pt, compared with 95 (84.8%) using local fonts.
- Word for Mac may rasterize OLE equations when saving a local PDF. Use `⌥⌘E` to export individual equations as vector PDF, SVG or EPS. Check the equations at high magnification in the finished document.

---

## Optional local fonts (process-isolated)

You can edit and export equations with the default installation. Equation Lab ships without commercial fonts. If your licenses allow it, you can import Windows Symbol, MT Extra and Euclid to bring integrals and built-up brackets closer to the originals.

1. Locate your licensed fonts in `C:\Windows\Fonts\` on Windows.
2. Copy `symbol.ttf`, `mtextra.ttf` and any `euclid*.ttf` files you need to your Mac.
3. Open **Style → Font and style → Local Fonts** and click **Import Font Files…**. Turn on **Enable local fonts** and check the status of each group.

<p align="center">
  <a href="docs/preview/user-fonts-0.9.4.png"><img src="docs/preview/user-fonts-0.9.4.png" alt="Local Fonts with all three groups ready, import controls and setup instructions" width="456"></a><br>
  <sub>The 18 files shown here were on the Mac used for this demo. Your count depends on what you import.</sub>
</p>

Only the rendering subprocess loads fonts from `~/Library/Application Support/Equation Lab/UserFonts/`. They stay out of macOS Font Book. Changes take effect immediately, and switching local fonts off keeps the files. Run `equationlab fonts status` to check them or pass `--no-user-fonts` for a single render. [Font setup](docs/install.md#local-fonts-optional)

---

## Screenshots and walkthrough

<p align="center">
  <a href="https://github.com/Ne1ther/EquationLab/releases/download/v0.9.4/EquationLab-0.9.4-demo-zh.mp4"><img src="docs/preview/demo-0.9.4.jpg" alt="Download the 34-second walkthrough of editing an equation in Word" width="100%"></a><br>
  <sub>34 seconds · 1080p · Chinese captions · Open equation (1.5) in Word, color the discriminant and save it back in place.</sub>
</p>

<p align="center">
  <a href="docs/preview/workbench-light-0.9.4.png"><img src="docs/preview/workbench-light-0.9.4.png" alt="Light workbench showing equation (1.5), compact inline boxes and document tools" width="100%"></a><br>
  <sub>The Document tab shows the current equation number, references and batch tools.</sub>
</p>

[See more comparisons and earlier screenshots](docs/preview/README.md)

---

## Quick start

1. Save your open documents and quit both **Word** and **Equation Lab**.
2. Download `Equation-Lab-0.9.7.pkg` from [GitHub Releases](https://github.com/Ne1ther/EquationLab/releases/tag/v0.9.7) (verify against `SHA256SUMS.txt`) and run the installer. If you only need CLI/MCP automation without the desktop UI, standalone native and portable headless tarballs are published on the same release page.
3. Open **Equation Lab** first, grant Office folder access if prompted, and run **Install / Update Word plugin**.
4. Reopen **Word** to use the **Equation Lab** ribbon at the top, or double-click an existing MathType equation. To also enable **PowerPoint**, open the **Office Plugins** panel in the top-right toolbar and review its permissions and risks first (see [Install &amp; Troubleshooting](docs/install.md)).

> [!TIP]
> **Try a ready-made document**: **[Download the 30-equation Word sample (DOCX)](docs/examples/equation-lab-30-formulas.docx)** · [View PDF](docs/examples/equation-lab-30-formulas.pdf). Includes radicals, sums, integrals, matrices, numbering, and cross-references so you can test double-click editing and batch tools right away.

---

## Headless CLI, MCP and AI clients

The desktop app includes the `equationlab` CLI and a `stdio` MCP server. With the window closed you can inspect saved Word and PowerPoint files, batch-edit copies of `.docx` files and export equations in six graphic formats.

- **Desktop installation.** Choose **AI → Set Up Integrations…** to install `~/.local/bin/equationlab`, sync the shared Skill in `~/.agents/skills/equation-lab` or copy the MCP configuration.
- **Standalone downloads.** Both archives require Node.js 20 or later.
  - [⬇ macOS Apple Silicon native headless tarball (with native rendering &amp; 6-format export)](https://github.com/Ne1ther/EquationLab/releases/download/v0.9.7/equation-lab-headless-0.9.7-darwin-arm64.tar.gz)
  - [⬇ Cross-platform portable headless tarball (Linux / Windows / CI inspection &amp; batch edits)](https://github.com/Ne1ther/EquationLab/releases/download/v0.9.7/equation-lab-headless-0.9.7-portable.tar.gz)

```sh
# Standalone setup on an Apple Silicon Mac. Skip this step if you installed the CLI in the app.
mkdir -p ~/.local/share/equationlab-0.9.7
curl -fsSL https://github.com/Ne1ther/EquationLab/releases/download/v0.9.7/equation-lab-headless-0.9.7-darwin-arm64.tar.gz \
  | tar -xz --strip-components=1 -C ~/.local/share/equationlab-0.9.7
export PATH="$HOME/.local/share/equationlab-0.9.7/bin:$PATH"

# Replace paper.docx with the name of your document. Inspect it and preview the changes.
equationlab doctor
equationlab inspect paper.docx --summary
equationlab format paper.docx --preset mathtype --compact-inline --dry-run
# After reviewing the preview, save a copy
equationlab format paper.docx --preset mathtype --compact-inline --out paper-mt.docx
equationlab fonts status
equationlab mcp
```

| Client | Setup | How to invoke |
| --- | --- | --- |
| **Codex** | Reads the shared folder by default | Use `$equation-lab` in a session |
| **DeepSeek Harness (DSH)** | Reads the shared folder with the default profile | Use `/equation-lab` or invoke by name |
| **Claude Code** | Click the **Claude Code** card to link | Use `/equation-lab` in a new session |
| **Antigravity** | Click the **Antigravity** card to link | Open a new session or run `/skills reload` in `agy` |
| **WorkBuddy** | Click the **WorkBuddy** card to link | Use `/equation-lab` or mention the `equation-lab` Skill in a new session |
| **Other clients** | Click **Other clients** to copy instructions or export a standalone folder | Load using your client’s skill setup |

**Try this prompt:**

```text
Use equation-lab to check the equations, numbers, and cross-references in /path/to/paper.docx, unify all equations with the MathType 12 pt preset, and save the result as a new copy.
```

See the [Skill guide](skills/equation-lab/SKILL.md) and [client setup reference](skills/equation-lab/references/installing.md) for details.

---

## Compatibility & troubleshooting

- **Compatibility limits**: Covers common existing MathType equations as well as legacy numbering and cross-references. Equations with native layout features that cannot yet be preserved cleanly open read-only with their original data intact, and batch preflight lists skipped items with reasons. See the [features guide](docs/features.md).
- **Not notarized**: The app uses ad-hoc signing and is not notarized by Apple, so macOS may warn about an unverified developer on first launch. See [Install & Troubleshooting](docs/install.md) for the exact steps.
- **Missing ribbon or connection issues**: If the ribbon does not appear or Word reports `Word native component is not connected.`, quit Word completely and use the app’s **Office plugin** panel to repair the plugin, test the connection, or copy diagnostics. See [Install & Troubleshooting](docs/install.md) and [App updates](docs/updates.md), or [open an issue](https://github.com/Ne1ther/EquationLab/issues) with your app/macOS/Word versions, repro steps, or diagnostics.

<details>
<summary><strong>Build from source (developers)</strong></summary>

Requires **Node.js 24** and **Swift 6.2 / Xcode command-line tools**:

```sh
npm ci
swift build
./scripts/build_and_run.sh
```

[Development guide](docs/development.md) · [Directory & file guide](docs/file-guide.md) · [Packaging](packaging/README.md)

</details>

---

<p align="center">
  Source code is licensed under <a href="LICENSE">MIT</a> · Bundled third-party resources are listed in <a href="THIRD_PARTY_NOTICES.md">THIRD_PARTY_NOTICES.md</a>
</p>
