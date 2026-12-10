<p align="center">
  <img src="design/equation-lab-icons/v6/png/e2-lab-cream-optical-1024.png" width="104" height="104" alt="Equation Lab">
</p>

<h1 align="center">Equation Lab</h1>

<p align="center">
  Keep editing existing MathType equations in Word (and optionally PowerPoint) on Apple Silicon Macs.
</p>

<p align="center">
  <a href="https://github.com/Ne1ther/EquationLab/releases/tag/v0.8.4"><img src="https://img.shields.io/github/v/release/Ne1ther/EquationLab?label=Release&style=flat-square&color=2d6cdf" alt="Latest Release"></a>
  <img src="https://img.shields.io/badge/macOS-14%2B%20%C2%B7%20Apple%20Silicon-2f3437?style=flat-square" alt="macOS 14+ Apple Silicon">
  <img src="https://img.shields.io/badge/Office-Word%20%2B%20Optional%20PowerPoint-1f6feb?style=flat-square" alt="Word and optional PowerPoint for Mac">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-555555?style=flat-square" alt="MIT License"></a>
</p>

<p align="center">
  <a href="https://github.com/Ne1ther/EquationLab/releases/download/v0.8.4/Equation-Lab-0.8.4.pkg"><strong>⬇ Download v0.8.4 Installer (build 122)</strong></a>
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
  <img src="docs/preview/workbench-0.8.2.png" alt="Equation Lab 0.8.2 dark-mode workbench showing duotone component icons, smart charcoal dark-backdrop preview, three-way appearance menu, and live 30-equation sidebar" width="100%">
</p>

> [!NOTE]
> Requires an **Apple Silicon Mac running macOS 14 or later** and **desktop Word / PowerPoint for Mac** for Office integration. The installer bundles the app, Word plugin, optional PowerPoint plugin, fonts, and runtime — MathType is not required. **By default, the installer only installs the app and Word plugin; the PowerPoint plugin is strictly opt-in from the app’s Office Plugins panel after reviewing permissions and risks.**

---

## At a glance

I built Equation Lab so I could keep editing existing MathType equations in Word on an Apple Silicon Mac. Double-click any supported equation in Word to open it in the editor and save it right back in place, or open the app standalone to draft equations with visual templates or LaTeX.

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>In-place Word editing &amp; optional PowerPoint plugin</strong><br><br>
      Use the <strong>Equation Lab</strong> ribbon in Word to insert inline, centered, or left/right-numbered equations, or <strong>double-click an existing MathType equation</strong> to edit in place — with bundled open-source STIX Two Math upright optical integrals and stretched delimiters, fraction/radical scaling, baseline and padding aligned closer to Windows MathType 7.8, System / Light / Dark appearance switching, smart charcoal dark-backdrop preview, and hardened document discovery, single-equation rebinding, and honest save-failure reporting. You can also opt in to the <strong>PowerPoint plugin</strong> from the <strong>Office Plugins</strong> panel for dark-slide transparent equations, slide-reorder-safe <code>SlideID</code> and deck-instance targeting, slide-by-slide formula lists, double-click editing, and ribbon insertion.<br><br>
      <a href="docs/features.md">Editor guide</a> · <a href="docs/draft-recovery.md">Draft recovery</a>
    </td>
    <td width="50%" valign="top">
      <strong>Numbering, chapters &amp; cross-references</strong><br><br>
      Configure chapter, section, and numbering formats under <strong>Document → Word layout</strong>. Add or switch <strong>Left / Right Number</strong> on standalone equations, and insert cross-references by searching equation numbers or nearby text. Click <strong>Update Numbers</strong> after edits to recalculate both Equation Lab and legacy MathType numbering (with confirmation before converting older Equation Lab fields).
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <strong>Batch checks &amp; document-copy tools</strong><br><br>
      Open <strong>Document → Document checks and batch tools</strong> to audit equation numbers, broken references, locked fields, and mixed styles. Apply the current equation’s fonts, sizes, spacing, or numbering format across a chosen scope, or save a document style preset. Review the per-item preflight first, then <strong>save a new Word copy</strong> and run <strong>Update Numbers</strong> in Word.<br><br>
      <a href="docs/document-tools.md">Document tools guide</a>
    </td>
    <td width="50%" valign="top">
      <strong>Local AI Skill for saved <code>.docx</code> &amp; <code>.pptx</code> files</strong><br><br>
      Open <strong>AI → Install or Export Skill…</strong> in the toolbar to install to <code>~/.agents/skills/equation-lab</code>; the toolbar <code>AI</code> button also checks for Skill updates automatically and lets you sync in place in one click. Let Codex, Claude Code, Antigravity, DeepSeek Harness, WorkBuddy, or other agents inspect Word equations (with summary/filter flags for long documents), inventory PowerPoint equations via <code>inspect-pptx</code>, verify numbers and references, or run fast single-process batch styling into a new copy.<br><br>
      <a href="skills/equation-lab/SKILL.md">Skill guide</a> · <a href="skills/equation-lab/references/installing.md">Client setup</a>
    </td>
  </tr>
</table>

---

## Side-by-side layout comparison (Word OMML vs MathType vs Equation Lab)

<p align="center">
  <a href="docs/preview/word-comparison-0.8.3.png"><img src="docs/preview/word-comparison-0.8.3.png" alt="Same-document 12 pt comparison: Word native OMML (Cambria Math) vs Windows MathType 7.8 (WMF+OLE) vs Equation Lab v0.8.3" width="100%"></a><br>
  <sub>Same-document 12 pt capture (Word native PDF at 300 DPI): Word native OMML (Cambria Math) on the left, Windows MathType 7.8 (WMF+OLE) in the middle, and Equation Lab v0.8.3 on the right</sub>
</p>

- Word’s built-in equations use **Cambria Math** (heavier, more modern strokes), while original MathType and Equation Lab follow classic **Times New Roman + Symbol / STIX Two Math** proportions. Both write standard `Equation.DSMT4` native OLE objects, so files sent to Windows MathType can be double-clicked and edited as usual.
- To be upfront, small spacing details and rendering pipelines still differ from original MathType — it is not a pixel-for-pixel clone. Also, Word for Mac’s local “Save as PDF” rasterizes OLE equation objects; if your final submission needs pure vector PDFs, export through Microsoft’s cloud service or Windows Word instead.

---

## Screenshots & walkthrough

<p align="center">
  <a href="docs/preview/workbench-light-0.8.2.png"><img src="docs/preview/workbench-light-0.8.2.png" alt="Equation Lab 0.8.2 light-mode workbench" width="100%"></a><br>
  <sub><strong>Light-mode workbench</strong> · System / Light / Dark appearance with light and smart charcoal dark-backdrop preview</sub>
</p>

<table>
  <tr>
    <td width="50%" valign="top" align="center">
      <a href="docs/preview/word-ribbon-0.7.4.png"><img src="docs/preview/word-ribbon-0.7.4.png" alt="Equation Lab ribbon in Word for Mac" width="100%"></a><br>
      <sub><strong>Word for Mac ribbon</strong> · Insert equations, left/right numbers, cross-references, and update numbering</sub>
    </td>
    <td width="50%" valign="top" align="center">
      <a href="https://github.com/Ne1ther/EquationLab/releases/download/v0.7.4/EquationLab-0.7.4-demo-zh.mp4"><img src="docs/preview/demo-0.7.4.jpg" alt="Watch the 29-second walkthrough" width="100%"></a><br>
      <sub><strong>29-second walkthrough (1080p)</strong> · Click to watch opening, editing, and saving back to Word</sub>
    </td>
  </tr>
</table>

<p align="center">
  <a href="docs/preview/README.md">More screenshots (dark &amp; light workbench, layout comparison, template library, symbol picker, 30-equation sample) →</a>
</p>

---

## Quick start

1. Save your open documents and quit both **Word** and **Equation Lab**.
2. Download `Equation-Lab-0.8.4.pkg` from [GitHub Releases](https://github.com/Ne1ther/EquationLab/releases) (verify against `SHA256SUMS.txt`) and run the installer.
3. Open **Equation Lab** first, grant Office folder access if prompted, and run **Install / Update Word plugin**.
4. Reopen **Word** to use the **Equation Lab** ribbon at the top, or double-click an existing MathType equation. To also enable **PowerPoint**, open the **Office Plugins** panel in the top-right toolbar and review its permissions and risks first (see [Install &amp; Troubleshooting](docs/install.md)).

> [!TIP]
> **Try a ready-made document**: **[Download the 30-equation Word sample (DOCX)](docs/examples/equation-lab-30-formulas.docx)** · [View PDF](docs/examples/equation-lab-30-formulas.pdf). Includes radicals, sums, integrals, matrices, numbering, and cross-references so you can test double-click editing and batch tools right away.

---

## Using the local AI Skill

Choose **AI → Install or Export Skill…** in the toolbar and click **Install Shared Skill** to install into `~/.agents/skills/equation-lab`. After app upgrades, the toolbar **AI** button quietly detects when your installed Skill is out of date, shows a blue badge, and lets you sync in place with one click. Best for **saved `.docx` files** (including fast single-process batch styling and `inspect --summary/--offset/--limit/--errors-only` for large documents) written out to a new copy, as well as `inspect-pptx` for inventorying PowerPoint equations; use the Word plugin when inserting at the cursor or working on an unsaved document.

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
