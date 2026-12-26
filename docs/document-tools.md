# 文档检查与批量处理

在编辑器右侧打开 **文档 → 文档检查与批量处理**，可以检查编号和引用，将当前公式的样式应用到更多公式，或按范围整理编号格式。等文档列表载入完成后即可使用。

检查面板读取当前载入的文档。批量处理先给出修改预览，再保存为新的 Word 文件。保存后在 Word 中打开副本，检查排版并更新编号与引用；当前打开的原文档保持原样。

在 0.9.6（build 133）中，从 Word 进入批量处理时，先在 Word 保存文档，再按提示选择对应的 `.docx` 文件。样式和编号的只读预检期间，可以继续在源码或画布中输入并查看预览。保存、写副本和切换文档要等预检结束。报告沿用预检开始时的设置，之后如果又改了字号或编号格式，请关闭报告并重新预检。

## 检查编号与引用

点“检查编号与引用…”查看公式编号、正文引用和检查结果。搜索框可以按编号、引用或提示内容筛选；与当前文档公式对应的项目可以直接选中该公式。

报告区分 Equation Lab 和旧 MathType 编号，显示锁定字段、断开的引用、缺少引用书签等情况。重新起号和混合编号格式也会列出，方便核对章节安排。旧 MathType 编号即使没有单式书签，也可按文档中保存的显示值查看。

要在正文中添加引用，回到 Word 的 Equation Lab 功能区，点“插入引用”。在列表中搜索编号或附近文字，选择目标后插入到当前光标位置。候选来自能明确定位到公式的编号书签。

## 批量应用字体、字号和间距

1. 选一条公式，在右侧调好字体、字号和内部间距。
2. 打开“应用当前公式样式…”，选择“当前公式”或“全文公式（另存副本）”。
3. 查看预检结果中的修改、保持原样和跳过项目，以及对应原因。
4. 点“另存应用后的副本…”，选择新文件名。

批量套用当前样式时，会保留局部特殊格式、编号和引用。如果开启了“行内紧凑防撑行”，这次操作也会收紧所选行内公式的外框。

## 一键瘦身全文旧行内公式

正文设置了 1.5 倍行距，带公式的几行却明显偏高时，可以先看公式框的上下留白。**文档 → 位置与编号 → 行内紧凑防撑行** 默认开启，新建行内公式上下各留 0.5 pt。要整理之前插入的公式，按下面的步骤操作。

1. 在 **文档检查与批量处理 → 应用当前公式样式…** 里选 **瘦身全文行内公式（防撑行 · 另存副本）**。
2. 查看预检报告。单独使用这个命令只会重算可识别的行内公式预览和外框，保留原生公式内容、字体和字号。独立居中或带编号的公式保持原样。
3. 点 **另存应用后的副本…**，在 Word 打开副本，检查原来行距异常的段落。较高的分式或矩阵仍可能需要单独占一行。

## 按名称批量应用自定义预设

在 **样式** 或 **排版** 页底部点 **原版默认与预设**，打开 **自定义样式预设** 或 **自定义排版预设**。选 **保存当前设置为预设…** 并命名，例如“论文正文”。样式预设保存字体、字形和字号，排版预设只保存间距。

在同一菜单点 **管理自定义预设…**，找到预设名，点旁边的双文档图标 **预检并应用到全文副本…**。检查修改和跳过的项目后再另存。预设只会应用自身保存的设置，跳过的公式保持原样。只想改一条时，选 **载入当前公式**。

## 保存文档样式预设

在“应用当前公式样式…”中选择“保存文档预设（另存副本）”，将当前字体、字号和间距存为该文档后续公式的预设。

打开带有预设的文档后，新插入的公式会沿用这套预设。你也可以选择“将文档预设载入当前草稿”，将它用于当前公式，再点更新公式或完成插入。

## 编号的作用范围

在右侧 **文档 → 位置与编号** 中选好编号格式，再到 **文档检查与批量处理 → 将编号格式应用到副本…** 选择范围。

| 菜单选项 | 用途 |
| --- | --- |
| 当前公式 | 修改当前 Equation Lab 公式的编号格式 |
| 全部已有编号（另存副本） | 统一整理可识别的 Equation Lab 和旧 MathType 编号格式 |
| 仅设为后续新增默认（另存副本） | 保存后续新增编号的默认格式，已有编号沿用原格式 |

预检会列出修改和跳过的项目。保存后用 Word 打开新副本，点功能区的“更新编号”重算序号和交叉引用。

对缺少单式书签的旧 MathType 编号，批量预检支持已识别的分隔符和括号替换，例如 `(2.1)` 改为 `(2-1)`。章节或序号字段的结构需要变动时，这类编号会跳过，并在预检里列出原因。

## 连接诊断

打开 **Office 插件**面板查看连接状态。反馈问题时，点“复制连接诊断”，把诊断文本和复现步骤一起提供。诊断包括 App 与组件版本、本地服务状态、最近操作阶段和耗时，不含文档内容与路径；是否分享这段文本由你决定。

## 无头 CLI

安装桌面版后，可从工具栏 **AI → 打开接入中心…** 安装 CLI、同步 [Equation Lab Skill](../skills/equation-lab/SKILL.md) 或复制 MCP 配置。也可[单独下载无头 CLI](install.md#单独下载无头-cli)。下面的命令直接读取已保存的 `.docx`，无需打开 Word。

```sh
equationlab inspect input.docx --summary
equationlab audit input.docx
equationlab references input.docx '1.2'
equationlab format --list-presets
```

以下是三种独立的处理方式。先运行对应的 `--dry-run` 命令，查看 `summary`、`targets` 和 `skipped`。确认后，使用同样的参数和新的输出文件名写副本。

```sh
# 只收紧已有行内公式的外框
equationlab format input.docx --compact-inline --dry-run
equationlab format input.docx --compact-inline --out compact.docx

# 使用本机命名样式，名称换成上面列表 customStyles 里的实际名称
equationlab format input.docx --preset '论文正文' --dry-run
equationlab format input.docx --preset '论文正文' --out thesis.docx

# 应用 MathType 原版匹配，并同时收紧行内公式
equationlab format input.docx --preset mathtype --compact-inline --dry-run
equationlab format input.docx --preset mathtype --compact-inline --out matched.docx
```

`--preset` 接受内置预设和本机命名**样式**预设。要单独批量应用命名**排版**预设，请使用 App 的预设管理面板。合用 `--preset` 和 `--compact-inline` 时，样式作用于所有符合条件的公式，紧凑盒只作用于行内公式。

有跳过项时，CLI 默认停止写入。确认可以接受部分修改后，再加 `--allow-skipped`。要确保预检后输入文件未变，可在写入命令中加 `--source-sha256` 并传入预检返回的 `sourceSha256`。编号也能先预检，再保存副本。

```sh
equationlab number input.docx --format '(#C1.#E1)' --dry-run
equationlab number input.docx --format '(#C1.#E1)' --out numbered.docx
equationlab audit numbered.docx
```

## 从源码保存和应用计划

如需把预检计划单独保存成 JSON，可在已安装依赖的源码仓库中使用以下脚本。独立无头包用户请用上面的 `equationlab` 命令。

```sh
node src/cli.mjs audit input.docx
node src/cli.mjs references input.docx '1.2'
node src/cli.mjs read-preset input.docx
node src/cli.mjs edit-batch input.docx edits.json new-equation-copy.docx

node src/cli.mjs plan-typography input.docx typography-options.json typography-plan.json
node src/cli.mjs apply-typography input.docx typography-plan.json new-style-copy.docx

node src/cli.mjs plan-numbering input.docx numbering-options.json numbering-plan.json
node src/cli.mjs apply-numbering input.docx numbering-plan.json new-number-copy.docx
```

将下列样式选项保存为 `typography-options.json`。

```json
{"indices":[0,2],"typography":{"fullSize":12,"sizes":{"1":{"unit":"%","value":60}}}}
```

将下列编号选项保存为 `numbering-options.json`。

```json
{"scope":"selected","indices":[0,2],"numberFormat":"(#C1.#E1)","updateFuture":false}
```

公式索引从 0 开始。编号计划支持四种范围：

| `scope` | 选择方式 |
| --- | --- |
| `current` | 用 `index` 指定一条公式 |
| `selected` | 用 `indices` 指定多条公式 |
| `all` | 检查全部公式并处理可识别的 Equation Lab 和旧 MathType 编号 |
| `future` | 设置文档后续编号默认格式 |

前三种范围可加 `updateFuture:true`，同时更新后续默认。只保存样式预设时使用 `indices:[]`，并提供 `preset`；修改已有公式时在 `indices` 中列出目标。

计划文件和输出副本使用新路径。生成计划后，阅读其中的 `targets`、`summary` 和各项原因，再运行 `apply`。计划对应生成时的源文件；源文件变化后，重新生成计划即可。副本按计划调整公式设置，并保留公式对象、段落和书签。

---

# Document checks and batch tools

Open **Document → Document checks and batch tools** in the inspector to review numbering and references, apply the current equation’s style to more equations, or organize number formats by scope. The tools are available once the document list finishes loading.

Checks read the loaded document. Batch tools preview changes and save a new Word file. Open the copy in Word, check its layout, and update numbering and references to use the result. The original open document stays as it is.

In 0.9.6 (build 133), when starting a batch operation from Word, save the document in Word first and choose that `.docx` when prompted. You can keep typing on the canvas or in LaTeX and see previews during a read-only style or numbering check. Wait for the check to finish before saving or switching documents. Each report uses the settings captured at the start. Close the report and repeat the check if you changed those settings.

## Check numbering and references

Choose Check numbering and references to view equation numbers, body references, and findings. Search by number, reference, or finding text. An entry matched to an equation in the current document can select that equation directly.

The report distinguishes Equation Lab and legacy MathType numbers and shows locked fields, broken references, and missing reference bookmarks. It also lists sequence restarts and mixed formats to help you review chapter numbering. Legacy MathType numbers can be listed from their saved display even without an individual equation bookmark.

To add a reference in the body, use Insert Reference in Word’s Equation Lab ribbon. Search by number or nearby text, select a target, and insert at the current cursor. The list uses numbering bookmarks that identify individual equations.

## Apply fonts, sizes, and spacing

1. Select an equation and adjust its fonts, sizes, and internal spacing in the inspector.
2. Open Apply current formula style and choose Current equation or All equations in a copy.
3. Review the changed, unchanged, and skipped entries and their reasons.
4. Choose Save changed copy and select a new filename.

Applying the current style preserves local formatting, numbering, and references. With Compact inline box enabled, this operation also tightens the selected inline boxes.

## Compact existing inline equations

If a few lines with equations stand out in text with 1.5-line spacing, check the padding around the equations. **Document → Placement & numbering → Compact inline box** is on by default for new inline equations, with 0.5 pt above and below. For older equations, follow these steps.

1. Open **Document checks and batch tools → Apply current formula style… → Compact all inline equations (copy)**.
2. Review the preview. This command alone updates the previews and boxes of recognized inline equations. It preserves native equation content, fonts, and sizes. Centered and numbered display equations stay unchanged.
3. Choose **Save changed copy…**, open the copy in Word, and check the affected paragraphs. Tall fractions or matrices may still need a line of their own.

## Apply a named preset to a document copy

At the bottom of **Style** or **Layout**, choose **Defaults and presets**. Open **Custom style presets** or **Custom layout presets**, choose **Save current settings as a preset…**, and give it a name. Style presets save font families, faces, and sizes. Layout presets save spacing alone.

Open **Manage custom presets…** in the same menu. Click the two-document icon beside a preset for **Preview and apply to a document copy…**. Review changes and skipped entries before saving. Only settings stored in the preset are applied. Skipped equations stay unchanged. For one equation, choose **Load into current equation**.

## Store a document style preset

Under Apply current formula style, choose Store document preset in a copy to save the current fonts, sizes, and spacing for future equations in that document.

When you open a document with a saved preset, newly inserted equations automatically adopt it. You can also choose Load document preset into draft to apply it to the current equation, then update or insert as usual.

## Choose a numbering scope

Set the format under **Document → Placement & numbering**, then choose a scope under **Document checks and batch tools → Apply numbering format to a copy…**.

| Menu option | Purpose |
| --- | --- |
| Current equation | Change the current Equation Lab equation’s number format |
| All existing numbers (copy) | Apply the format to eligible Equation Lab and legacy MathType numbers |
| Future equations default only (copy) | Store the default for later numbered insertions while keeping existing formats |

Review changed and skipped entries, save the copy, then open it in Word and choose Update Numbers to recalculate sequences and cross-references.

For legacy MathType numbers without individual bookmarks, the preflight supports recognized separator and bracket changes, such as `(2.1)` to `(2-1)`. If the change would alter the chapter or sequence fields, the report explains why the number is skipped.

## Connection diagnostics

Open the **Office plugin** panel to check the connection status. When reporting an issue, click Copy connection diagnostics to copy app and component versions, local service status, recent stages, and operation timing. The copied text omits document content and paths. You choose how to share it.

## Headless CLI

Choose **AI → Set Up Integrations…** to install the CLI, sync the [Equation Lab Skill](../skills/equation-lab/SKILL.md), or copy MCP settings. You can also [download the standalone CLI](install.md#standalone-headless-cli). The [command examples above](#无头-cli) work on saved documents without opening Word.

Run `equationlab format --list-presets` to see built-ins and local style names under `customStyles`. Replace `'论文正文'` in the examples with a name from your list. To apply a named layout preset for spacing alone, use the app. The built-in `--preset mathtype` applies MathType 7.8 settings to all eligible equations. Adding `--compact-inline` also tightens inline boxes. Use that flag alone to preserve native equation data.

Run `format` or `number` with `--dry-run` and inspect `summary`, `targets`, and `skipped`. Then replace `--dry-run` with `--out` and a new filename. Pass the returned `sourceSha256` with `--source-sha256` to guard against changes since preflight. Skipped entries block writes by default. Add `--allow-skipped` only if partial changes are acceptable. Run `equationlab audit` on the saved copy after numbering changes.

## Save and apply plans from source

The `node src/cli.mjs` examples above require a source checkout with dependencies installed. Use them if you need separate JSON plan files.

Equation indices start at zero. The table lists the four scopes available for numbering plans.

| `scope` | Selection |
| --- | --- |
| `current` | One equation specified by `index` |
| `selected` | Multiple equations specified by `indices` |
| `all` | Check all equations and process eligible Equation Lab and legacy MathType numbers |
| `future` | Set the default format for later numbers |

For the first three scopes, add `updateFuture:true` to update the future default too. To store only a style preset, use `indices:[]` with `preset`. List target indices when changing existing equations.

Use new paths for plans and output copies. After creating a plan, review its `targets`, `summary`, and per-entry reasons, then run `apply`. A plan matches the source file used to create it; regenerate the plan if that file changes. The copy applies the reviewed settings while retaining equation objects, paragraphs, and bookmarks.
