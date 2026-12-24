<p align="center">
  <img src="design/equation-lab-icons/v6/png/e2-lab-cream-optical-1024.png" width="104" height="104" alt="Equation Lab">
</p>

<h1 align="center">Equation Lab</h1>

<p align="center">
  Keep editing existing MathType equations in Word (and optionally PowerPoint) on Apple Silicon Macs.
</p>

<p align="center">
  <a href="https://github.com/Ne1ther/EquationLab/releases/tag/v0.9.4"><img src="https://img.shields.io/github/v/release/Ne1ther/EquationLab?label=Release&style=flat-square&color=2d6cdf" alt="Latest Release"></a>
  <img src="https://img.shields.io/badge/macOS-14%2B%20%C2%B7%20Apple%20Silicon-2f3437?style=flat-square" alt="macOS 14+ Apple Silicon">
  <img src="https://img.shields.io/badge/Office-Word%20%2B%20Optional%20PowerPoint-1f6feb?style=flat-square" alt="Word and optional PowerPoint for Mac">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-555555?style=flat-square" alt="MIT License"></a>
</p>

<p align="center">
  <a href="https://github.com/Ne1ther/EquationLab/releases/download/v0.9.4/Equation-Lab-0.9.4.pkg"><strong>⬇ Download v0.9.4 Installer (build 131)</strong></a>
  &nbsp;·&nbsp;
  <a href="#side-by-side-layout-comparison">📐 Comparison</a>
  &nbsp;·&nbsp;
  <a href="#optional-local-fonts-process-isolated">🔤 Local Fonts</a>
  &nbsp;·&nbsp;
  <a href="#using-the-headless-cli-mcp-server--local-ai-skill">⌨ Headless CLI / MCP</a>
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
  <img src="docs/preview/workbench-0.9.0.png" alt="Equation Lab dark-mode workbench showing striped wordmark, duotone component icons, scene size presets, 4-mode canvas dock, and live 30-equation sidebar" width="100%">
</p>

> [!NOTE]
> Requires an **Apple Silicon Mac running macOS 14 or later** and **desktop Word / PowerPoint for Mac** for Office integration. The installer bundles the app, Word plugin, optional PowerPoint plugin, open-source fonts, and runtime — MathType is not required. **By default, the installer only installs the app and Word plugin; the PowerPoint plugin is strictly opt-in from the app’s Office Plugins panel after reviewing permissions and risks.**

> [!TIP]
> **What’s new in v0.9.4**: deep symbol & layout calibration against real Windows Word 16 + MathType 7.8 WMF vector records — adds a built-in **MathType 7.8 Match (`Times+Symbol 12`)** full preset, 11-point wedge radical contours, calibrated stretchy fences & matrix column spacing, and fixes Word live-edit size shrinking (verified **112/112 within ≤ 2.2 pt** across real thesis equations and **6/6 within ≤ 0.20 pt** on fresh Windows MathType 7.8 samples). Also adds a **process-isolated Local Fonts manager with hot reload** (commercial fonts are never bundled; optionally import your own licensed Windows fonts locally with zero macOS Font Book collision). See [Release Notes](docs/releases.md).

---

## At a glance

I built Equation Lab so I could keep editing existing MathType equations in Word on an Apple Silicon Mac without breaking their fonts, sizes, or dimensions. Double-click any supported equation in Word to open it in the editor and save it right back in place, or open the app standalone to draft equations with visual templates or LaTeX.

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>In-place Word editing, MathType Match preset &amp; 6-format export</strong><br><br>
      Use the <strong>Equation Lab</strong> ribbon in Word to insert inline, centered, or left/right-numbered equations, or <strong>double-click an existing MathType equation</strong> to edit in place while preserving its own fonts, sizes, display scale, and layout. Use the built-in <strong>MathType 7.8 Match (Times+Symbol 12)</strong> preset to align all 11 styles, 5 sizes, and 30 spacing rules in one click, pick any <strong>installed macOS font</strong> across all 12 global styles, or save/share (JSON) <strong>named Style &amp; Layout presets</strong>. Select any individual character or sub-expression to switch upright / bold / italic locally, bind native <strong>MathType style slots</strong> (Vector-Matrix / Text / Function / User 1–2), pick custom fonts, apply colors, or wrap in boxes / cancel / vector arrows — or press <strong>⌥⌘E</strong> to export clean graphics in PDF, SVG, pure-vector EPS, PNG, TIFF, or JPEG (up to 1200 DPI). The optional <strong>PowerPoint plugin</strong> can be enabled from <strong>Office Plugins</strong>.<br><br>
      <a href="docs/features.md">Editor guide</a> · <a href="docs/draft-recovery.md">Draft recovery</a>
    </td>
    <td width="50%" valign="top">
      <strong>Numbering, chapters &amp; cross-references</strong><br><br>
      Configure chapter, section, and numbering formats under <strong>Document → Word layout</strong>. Add or switch <strong>Left / Right Number</strong> on standalone equations, and insert cross-references by searching equation numbers or nearby text. Click <strong>Update Numbers</strong> after edits to recalculate both Equation Lab and legacy MathType numbering (with confirmation before converting older Equation Lab fields).
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <strong>Batch checks, compact inline spacing &amp; copy tools</strong><br><br>
      Open <strong>Document → Document checks and batch tools</strong> to audit equation numbers, broken references, locked fields, and mixed styles. New inline equations enable <strong>Compact inline box</strong> by default to reduce 1.5x line-spacing stretching in Word, and you can batch-compact existing inline equations or unify fonts, sizes, spacing, and numbering in a new Word copy after inspecting the per-item preflight.<br><br>
      <a href="docs/document-tools.md">Document tools guide</a>
    </td>
    <td width="50%" valign="top">
      <strong>Headless CLI, MCP Server &amp; local AI Skill</strong><br><br>
      Alongside the macOS app, Equation Lab ships a standalone headless CLI (<code>equationlab</code>) and a standard <code>stdio</code> <strong>MCP Server</strong> (also available as standalone native and portable headless tarballs on the Release page). Open <strong>AI → AI &amp; Agent Integration…</strong> to install the CLI, sync the shared Skill (<code>~/.agents/skills/equation-lab</code>), and copy ready-to-use MCP config for Codex, Claude Code, Antigravity, DeepSeek Harness, WorkBuddy, or other agents.<br><br>
      <a href="skills/equation-lab/SKILL.md">Skill guide</a> · <a href="skills/equation-lab/references/installing.md">Client setup</a>
    </td>
  </tr>
</table>

---

## Side-by-side layout comparison

Both captures below were exported directly from **the same 12 pt Word document** via Word for Mac native PDF at 300 DPI across 6 representative and composite equations. The **Windows MathType 7.8** column was freshly created in real Windows Word 16 + MathType 7.8 (factory `Times+Symbol 12.eqp`) and transferred to macOS untouched; Equation Lab generated its equations using its built-in **MathType 7.8 Match (`Times+Symbol 12`)** preset. Both produce standard `Equation.DSMT4` native OLE objects.

### 1. Out of the box (public open-source rendering, zero commercial fonts)

<p align="center">
  <a href="docs/preview/word-comparison-0.9.4.png"><img src="docs/preview/word-comparison-0.9.4.png" alt="Same-document 12 pt 3-way comparison: Word native OMML vs Windows MathType 7.8 vs Equation Lab v0.9.4 open-source mode" width="100%"></a><br>
  <sub>Public default (zero commercial fonts): bundled open-source <strong>STIX Two Math</strong> + macOS system fonts + WMF-calibrated wedge radicals, fences, and spacing — all 6 equations within <strong>0.20 pt</strong> of original dimensions</sub>
</p>

### 2. Four-way comparison (including optional local Windows fonts)

<p align="center">
  <a href="docs/preview/word-comparison-4way-0.9.4.png"><img src="docs/preview/word-comparison-4way-0.9.4.png" alt="Same-document 12 pt 4-way comparison: Word OMML vs Windows MathType 7.8 vs Equation Lab open-source vs Equation Lab with local fonts" width="100%"></a><br>
  <sub>Four-way capture: Word native OMML (Cambria Math), Windows MathType 7.8, Equation Lab open-source mode, and Equation Lab with user-supplied local Windows fonts (native <code>SymbolMT</code> integrals, built-up fence pieces, and <code>1/3</code> GDI italic shear)</sub>
</p>

- Across 112 real-world thesis MathType equations measured against original Windows WMF `dxaOrig/dyaOrig` bounds, both **open-source mode** and **local-fonts mode** reach **112/112 (100% ≤ 2.2 pt)**, with **76.8% (86/112)** and **84.8% (95/112)** within **≤ 1.2 pt** respectively.
- Note: Word for Mac’s local “Save as PDF” rasterizes OLE equation objects. If your final submission requires pure vector PDFs, export via Microsoft’s cloud service or Windows Word (or press `⌥⌘E` inside Equation Lab for standalone vector PDF / SVG / EPS graphics).

---

## Optional local fonts (process-isolated)

To be completely clear on licensing: **Equation Lab is open-source and never bundles or distributes any commercial fonts** (such as Windows `Symbol`, `MT Extra`, or the `Euclid` family).

If you already own a **licensed Windows PC** and want even integrals (`∫`), summations (`∑`), built-up fences, and `Euclid` glyphs on macOS to track Windows MathType as closely as possible, v0.9.4 includes a **process-isolated Local Fonts manager**:

1. **Zero macOS Font Book collisions**: macOS ships a system-protected `Symbol.ttf`, so installing Windows `symbol.ttf` into Font Book causes conflicts or gets ignored. Equation Lab loads files from `~/Library/Application Support/Equation Lab/UserFonts/` strictly inside its own font helper process — **never touching macOS Font Book or any other app** — while writing standard MathType MTEF font names for seamless Windows round trips.
2. **Import in 3 steps with instant hot reload**:
   - Open `C:\Windows\Fonts\` on your own licensed Windows PC;
   - Copy `symbol.ttf`, `mtextra.ttf`, and optionally `euclid*.ttf` to your Mac;
   - In Equation Lab, open **Style → Fonts & Styles → Local Fonts** and click **Import Font Files…**. Changes take effect immediately with hot reload — flip the single toggle off anytime to switch right back to pure open-source mode without restarting the app.
3. **CLI support**: manage via `equationlab fonts status / import / enable / disable / clear`, or pass `--no-user-fonts` to any render/format command to force pure open-source mode.

---

## Screenshots & walkthrough

<p align="center">
  <a href="docs/preview/workbench-light-0.9.0.png"><img src="docs/preview/workbench-light-0.9.0.png" alt="Equation Lab light-mode workbench and Document inspector" width="100%"></a><br>
  <sub><strong>Light-mode workbench &amp; Document inspector</strong> · System / Light / Dark appearance with equation numbering, Compact inline box toggle, and batch document tools</sub>
</p>

<table>
  <tr>
    <td width="50%" valign="top" align="center">
      <a href="docs/preview/word-ribbon-0.9.0.png"><img src="docs/preview/word-ribbon-0.9.0.png" alt="Equation Lab Kubai line-duo ribbon in Word for Mac" width="100%"></a><br>
      <sub><strong>Word for Mac ribbon (Kubai line-duo)</strong> · Balanced 7-large / 13-small layout for equation insertion, cross-references, and numbering updates</sub>
    </td>
    <td width="50%" valign="top" align="center">
      <a href="docs/preview/ai-integration-0.9.0.png"><img src="docs/preview/ai-integration-0.9.0.png" alt="Equation Lab AI and Agent Integration Hub" width="100%"></a><br>
      <sub><strong>AI &amp; Agent Integration Hub</strong> · One-click Skill sync across 5 clients, headless CLI installer, and ready-to-copy MCP config</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top" align="center">
      <a href="docs/preview/export-image-0.9.0.png"><img src="docs/preview/export-image-0.9.0.png" alt="Equation Lab 6-format equation graphic export sheet" width="100%"></a><br>
      <sub><strong>Export Equation Graphic (⌥⌘E)</strong> · Vector PDF / SVG / EPS and high-DPI PNG / TIFF / JPEG with transparent backdrop and compact bounds</sub>
    </td>
    <td width="50%" valign="top" align="center">
      <a href="https://github.com/Ne1ther/EquationLab/releases/download/v0.7.4/EquationLab-0.7.4-demo-zh.mp4"><img src="docs/preview/demo-0.7.4.jpg" alt="Watch the 29-second walkthrough" width="100%"></a><br>
      <sub><strong>29-second walkthrough (1080p)</strong> · Click to watch opening, editing, and saving back to Word</sub>
    </td>
  </tr>
</table>

<p align="center">
  <a href="docs/preview/README.md">More screenshots (3-way &amp; 4-way comparisons, workbench, template library, symbol picker, earlier versions) →</a>
</p>

---

## Quick start

1. Save your open documents and quit both **Word** and **Equation Lab**.
2. Download `Equation-Lab-0.9.4.pkg` from [GitHub Releases](https://github.com/Ne1ther/EquationLab/releases/tag/v0.9.4) (verify against `SHA256SUMS.txt`) and run the installer. If you only need CLI/MCP automation without the desktop UI, standalone native and portable headless tarballs are published on the same release page.
3. Open **Equation Lab** first, grant Office folder access if prompted, and run **Install / Update Word plugin**.
4. Reopen **Word** to use the **Equation Lab** ribbon at the top, or double-click an existing MathType equation. To also enable **PowerPoint**, open the **Office Plugins** panel in the top-right toolbar and review its permissions and risks first (see [Install &amp; Troubleshooting](docs/install.md)).

> [!TIP]
> **Try a ready-made document**: **[Download the 30-equation Word sample (DOCX)](docs/examples/equation-lab-30-formulas.docx)** · [View PDF](docs/examples/equation-lab-30-formulas.pdf). Includes radicals, sums, integrals, matrices, numbering, and cross-references so you can test double-click editing and batch tools right away.

---

## Using the headless CLI, MCP Server &amp; local AI Skill

The standalone `equationlab` CLI and standard `stdio` **MCP Server** are bundled inside the desktop app and also hosted directly as standalone tarballs on [GitHub Releases](https://github.com/Ne1ther/EquationLab/releases/tag/v0.9.4), so you can inspect or batch-edit saved `.docx` / `.pptx` files and export 6 graphic formats without launching the GUI:

- **With the macOS desktop app (easiest)**: open **AI → AI &amp; Agent Integration…** in the toolbar to install `~/.local/bin/equationlab`, sync the shared Skill (`~/.agents/skills/equation-lab`), and copy MCP config in one click.
- **Standalone headless downloads (hosted on GitHub Releases, requires Node.js 24+)**:
  - [⬇ macOS Apple Silicon native headless tarball (with native rendering &amp; 6-format export)](https://github.com/Ne1ther/EquationLab/releases/download/v0.9.4/equation-lab-headless-0.9.4-darwin-arm64.tar.gz)
  - [⬇ Cross-platform portable headless tarball (Linux / Windows / CI inspection &amp; batch edits)](https://github.com/Ne1ther/EquationLab/releases/download/v0.9.4/equation-lab-headless-0.9.4-portable.tar.gz)

```sh
# 1. Download and extract the macOS native headless tarball (use portable.tar.gz on Linux/Windows)
mkdir -p ~/.local/share/equationlab ~/.local/bin
curl -fsSL https://github.com/Ne1ther/EquationLab/releases/download/v0.9.4/equation-lab-headless-0.9.4-darwin-arm64.tar.gz \
  | tar -xz --strip-components=1 -C ~/.local/share/equationlab
ln -sf ~/.local/share/equationlab/bin/equationlab ~/.local/bin/equationlab

# 2. Check environment, format using the MathType Match preset, inspect local fonts, or start stdio MCP
equationlab doctor
equationlab inspect paper.docx --summary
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
