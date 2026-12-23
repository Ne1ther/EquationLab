<p align="center">
  <img src="design/equation-lab-icons/v6/png/e2-lab-cream-optical-1024.png" width="104" height="104" alt="Equation Lab">
</p>

<h1 align="center">Equation Lab</h1>

<p align="center">
  Keep editing existing MathType equations in Word (and optionally PowerPoint) on Apple Silicon Macs.
</p>

<p align="center">
  <a href="https://github.com/Ne1ther/EquationLab/releases/tag/v0.9.3"><img src="https://img.shields.io/github/v/release/Ne1ther/EquationLab?label=Release&style=flat-square&color=2d6cdf" alt="Latest Release"></a>
  <img src="https://img.shields.io/badge/macOS-14%2B%20%C2%B7%20Apple%20Silicon-2f3437?style=flat-square" alt="macOS 14+ Apple Silicon">
  <img src="https://img.shields.io/badge/Office-Word%20%2B%20Optional%20PowerPoint-1f6feb?style=flat-square" alt="Word and optional PowerPoint for Mac">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-555555?style=flat-square" alt="MIT License"></a>
</p>

<p align="center">
  <a href="https://github.com/Ne1ther/EquationLab/releases/download/v0.9.3/Equation-Lab-0.9.3.pkg"><strong>⬇ Download v0.9.3 Installer (build 130)</strong></a>
  &nbsp;·&nbsp;
  <a href="#using-the-headless-cli-mcp-server--local-ai-skill">⌨ Headless CLI / MCP</a>
  &nbsp;·&nbsp;
  <a href="https://github.com/Ne1ther/EquationLab/releases/download/v0.7.4/EquationLab-0.7.4-demo-zh.mp4">▶ 29s Walkthrough</a>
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
  <img src="docs/preview/workbench-0.9.0.png" alt="Equation Lab 0.9.0 dark-mode workbench showing striped wordmark, duotone component icons, 2x2 size presets, 4-mode canvas dock, and live 30-equation sidebar" width="100%">
</p>

> [!NOTE]
> Requires an **Apple Silicon Mac running macOS 14 or later** and **desktop Word / PowerPoint for Mac** for Office integration. The installer bundles the app, Word plugin, optional PowerPoint plugin, fonts, and runtime — MathType is not required. **By default, the installer only installs the app and Word plugin; the PowerPoint plugin is strictly opt-in from the app’s Office Plugins panel after reviewing permissions and risks.**

> [!TIP]
> **What’s new in v0.9.3 (special thanks to [@TonyHu0117](https://github.com/TonyHu0117) for the community ideas)**: editing existing Windows MathType equations in Word for Mac (such as recoloring a script or tweaking a term) now keeps the equation’s own fonts, sizes, and layout steady on writeback (existing equations inherit their own fonts; new ones default to `Times New Roman`). Also adds **installed macOS font support across all 12 global styles**, **pure native named Style & Layout presets** (with JSON import/export, batch Word-copy preflight, and CLI `--preset`), plus cleaner superscript/subscript selection styling and live-aligned dashed scope outlines. See [Release Notes](docs/releases.md).

---

## At a glance

I built Equation Lab so I could keep editing existing MathType equations in Word on an Apple Silicon Mac. Double-click any supported equation in Word to open it in the editor and save it right back in place, or open the app standalone to draft equations with visual templates or LaTeX.

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>In-place Word editing, custom presets &amp; 6-format export</strong><br><br>
      Use the <strong>Equation Lab</strong> ribbon in Word to insert inline, centered, or left/right-numbered equations, or <strong>double-click an existing MathType equation</strong> to edit in place while preserving its own fonts, sizes, and layout. All 12 global styles support any <strong>installed macOS font</strong>, and you can save, share (JSON), and batch-apply <strong>named Style &amp; Layout presets</strong>. Select any individual character or sub-expression (including full superscripts/subscripts) to switch upright / bold / italic locally, bind native <strong>MathType style slots</strong> (Vector-Matrix / Text / Function / User 1–2), pick any <strong>custom macOS font</strong>, apply selection colors, or wrap in boxes / cancel / vector arrows — or press <strong>⌥⌘E</strong> to export clean equation graphics in PDF, SVG, pure-vector EPS, PNG, TIFF, or JPEG (up to 1200 DPI). Spacing and layout are aligned closer to Windows MathType 7.8 using open-source STIX Two Math and system fonts, and the optional <strong>PowerPoint plugin</strong> can be enabled from <strong>Office Plugins</strong>.<br><br>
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
      Alongside the macOS app, Equation Lab now ships a standalone headless CLI (<code>equationlab</code>) and a standard <code>stdio</code> <strong>MCP Server</strong> (also available as standalone native and portable headless tarballs on the Release page). Open <strong>AI → AI &amp; Agent Integration…</strong> to install or sync the shared Skill (<code>~/.agents/skills/equation-lab</code>) and copy ready-to-use MCP config for Codex, Claude Code, Antigravity, DeepSeek Harness, WorkBuddy, or other agents.<br><br>
      <a href="skills/equation-lab/SKILL.md">Skill guide</a> · <a href="skills/equation-lab/references/installing.md">Client setup</a>
    </td>
  </tr>
</table>

---

## Side-by-side layout comparison (Word OMML vs MathType vs Equation Lab)

<p align="center">
  <a href="docs/preview/word-comparison-0.9.3.png"><img src="docs/preview/word-comparison-0.9.3.png" alt="Same-document 12 pt comparison: Word native OMML (Cambria Math) vs Windows MathType 7.8 (WMF+OLE) vs Equation Lab v0.9.3" width="100%"></a><br>
  <sub>Same-document 12 pt capture (Word native PDF at 300 DPI): Word native OMML (Cambria Math) on the left, Windows MathType 7.8 (WMF+OLE) in the middle, and Equation Lab v0.9.3 on the right</sub>
</p>

- Word’s built-in equations use **Cambria Math** (heavier, more modern strokes), while original MathType and Equation Lab follow classic **Times New Roman + Symbol / STIX Two Math** proportions. Both write standard `Equation.DSMT4` native OLE objects, tested for two-way open and edit round-trips with Windows MathType 7.8.
- **An upfront note on fonts**: matching original MathType’s fonts 100% on macOS isn’t realistically possible because MathType’s proprietary/commercial fonts (Euclid, MT Extra, and Windows commercial font metrics) cannot be bundled or redistributed in an open-source project due to licensing. Equation Lab aligns the underlying MTEF font semantics, sizes, and spacing closely with Windows MathType 7.8 while rendering on macOS by default with bundled open-source **STIX Two Math** and system fonts (and automatically detects and prefers user-installed Euclid / MT Extra fonts when available on your Mac), so subtle glyph and spacing differences remain. Also, Word for Mac’s local “Save as PDF” rasterizes OLE equation objects; if your final submission needs pure vector PDFs, export through Microsoft’s cloud service or Windows Word (or use `⌥⌘E` inside the app for standalone vector PDF / SVG / EPS graphics).

---

## Screenshots & walkthrough

<p align="center">
  <a href="docs/preview/workbench-light-0.9.0.png"><img src="docs/preview/workbench-light-0.9.0.png" alt="Equation Lab 0.9.0 light-mode workbench and Document inspector" width="100%"></a><br>
  <sub><strong>Light-mode workbench &amp; Document inspector</strong> · System / Light / Dark appearance with equation numbering, Compact inline box toggle, and batch document tools</sub>
</p>

<table>
  <tr>
    <td width="50%" valign="top" align="center">
      <a href="docs/preview/word-ribbon-0.9.0.png"><img src="docs/preview/word-ribbon-0.9.0.png" alt="Equation Lab 0.9.0 Kubai line-duo ribbon in Word for Mac" width="100%"></a><br>
      <sub><strong>Word for Mac ribbon (Kubai line-duo)</strong> · Balanced 7-large / 13-small layout for equation insertion, cross-references, and numbering updates</sub>
    </td>
    <td width="50%" valign="top" align="center">
      <a href="docs/preview/ai-integration-0.9.0.png"><img src="docs/preview/ai-integration-0.9.0.png" alt="Equation Lab 0.9.0 AI and Agent Integration Hub" width="100%"></a><br>
      <sub><strong>AI &amp; Agent Integration Hub</strong> · One-click Skill sync across 5 clients, headless CLI installer, and ready-to-copy MCP config</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top" align="center">
      <a href="docs/preview/export-image-0.9.0.png"><img src="docs/preview/export-image-0.9.0.png" alt="Equation Lab 0.9.0 6-format equation graphic export sheet" width="100%"></a><br>
      <sub><strong>Export Equation Graphic (⌥⌘E)</strong> · Vector PDF / SVG / EPS and high-DPI PNG / TIFF / JPEG with transparent backdrop and compact bounds</sub>
    </td>
    <td width="50%" valign="top" align="center">
      <a href="https://github.com/Ne1ther/EquationLab/releases/download/v0.7.4/EquationLab-0.7.4-demo-zh.mp4"><img src="docs/preview/demo-0.7.4.jpg" alt="Watch the 29-second walkthrough" width="100%"></a><br>
      <sub><strong>29-second walkthrough (1080p)</strong> · Click to watch opening, editing, and saving back to Word</sub>
    </td>
  </tr>
</table>

<p align="center">
  <a href="docs/preview/README.md">More screenshots (full v0.9.0 gallery, layout comparison, template library, symbol picker, earlier versions) →</a>
</p>

---

## Quick start

1. Save your open documents and quit both **Word** and **Equation Lab**.
2. Download `Equation-Lab-0.9.3.pkg` from [GitHub Releases](https://github.com/Ne1ther/EquationLab/releases) (verify against `SHA256SUMS.txt`) and run the installer. If you only need CLI/MCP automation without the desktop UI, standalone native and portable headless tarballs are published on the same release page.
3. Open **Equation Lab** first, grant Office folder access if prompted, and run **Install / Update Word plugin**.
4. Reopen **Word** to use the **Equation Lab** ribbon at the top, or double-click an existing MathType equation. To also enable **PowerPoint**, open the **Office Plugins** panel in the top-right toolbar and review its permissions and risks first (see [Install &amp; Troubleshooting](docs/install.md)).

> [!TIP]
> **Try a ready-made document**: **[Download the 30-equation Word sample (DOCX)](docs/examples/equation-lab-30-formulas.docx)** · [View PDF](docs/examples/equation-lab-30-formulas.pdf). Includes radicals, sums, integrals, matrices, numbering, and cross-references so you can test double-click editing and batch tools right away.

---

## Using the headless CLI, MCP Server &amp; local AI Skill

The standalone `equationlab` CLI and standard `stdio` **MCP Server** are bundled inside the desktop app and also hosted directly as standalone tarballs on [GitHub Releases](https://github.com/Ne1ther/EquationLab/releases/tag/v0.9.3), so you can inspect or batch-edit saved `.docx` / `.pptx` files and export 6 graphic formats without launching the GUI:

- **With the macOS desktop app (easiest)**: open **AI → AI &amp; Agent Integration…** in the toolbar to install `~/.local/bin/equationlab`, sync the shared Skill (`~/.agents/skills/equation-lab`), and copy MCP config in one click.
- **Standalone headless downloads (hosted on GitHub Releases, requires Node.js 24+)**:
  - [⬇ macOS Apple Silicon native headless tarball (with native rendering &amp; 6-format export)](https://github.com/Ne1ther/EquationLab/releases/download/v0.9.3/equation-lab-headless-0.9.3-darwin-arm64.tar.gz)
  - [⬇ Cross-platform portable headless tarball (Linux / Windows / CI inspection &amp; batch edits)](https://github.com/Ne1ther/EquationLab/releases/download/v0.9.3/equation-lab-headless-0.9.3-portable.tar.gz)

```sh
# 1. Download and extract the macOS native headless tarball (use portable.tar.gz on Linux/Windows)
mkdir -p ~/.local/share/equationlab ~/.local/bin
curl -fsSL https://github.com/Ne1ther/EquationLab/releases/download/v0.9.3/equation-lab-headless-0.9.3-darwin-arm64.tar.gz \
  | tar -xz --strip-components=1 -C ~/.local/share/equationlab
ln -sf ~/.local/share/equationlab/bin/equationlab ~/.local/bin/equationlab

# 2. Check environment, inspect equations, batch-format + compact inline boxes, or start stdio MCP
equationlab doctor
equationlab inspect paper.docx --summary
equationlab format paper.docx --preset gb-thesis --compact-inline --out paper-12pt.docx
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
Use equation-lab to check the equations, numbers, and cross-references in /path/to/paper.docx, set all equations to 12 pt, and save the result as a new copy.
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
