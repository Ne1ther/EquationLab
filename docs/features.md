# 使用 Equation Lab 0.9.5 · build 132

Word 的 Equation Lab 功能区可以插入、编辑、编号和引用公式。双击已有 MathType 公式会打开独立编辑窗口；左侧显示当前文档的公式，可以搜索和切换。

可以直接输入 LaTeX，也可以用模板或 MathType 经典快捷键（如 `⌘F` 分式、`⌘R` 根号、`⌘L` / `⌘E` / `⌘J` 上下标、`⇧⌘M` 矩阵、`⌘(` 伸缩括号以及 `⌃G` 单次希腊字母前缀）插入结构。粘贴常见外部 LaTeX 或 Unicode 数学字母时会自动规整为可编辑结构。界面可切换中文和英文。

在 Word 公式的可编辑画布中，点收藏会把公式插入光标处。点“更新公式”或“完成并插入”后才写回 Word。

## 选择文档和插入公式

左侧顶部将当前文档的图标、文件名和下拉箭头居中排列。点开菜单就能选择 Word 当前打开的文档，同名文件也能区分。菜单里的“刷新”更新文档列表和可用状态；公式列表上方的“刷新”重新读取当前文档的公式。

点底部的“插入到 Word”，可以选择行内、居中、右侧编号或左侧编号。顶部选中的文档就是插入目标。如果正在编辑已有公式，新公式会插在它所在段落的后面。独立草稿使用所选文档在 Word 中的空光标位置，内容、字体字号和标尺设置一起带入。

从 Word 功能区开始插入时，会先打开空白编辑区。写好后点“完成并插入”，收到 Word 的保存结果后返回文档。编辑已有公式时，使用编辑模式栏右侧的“更新公式”。两个流程都可以点“取消”返回原文档。

如需在切换公式或返回 Word 前确认未保存的修改，可打开 **文档 → 编辑提醒 → 草稿与未保存提醒**，默认关闭。“文件 → 新建独立草稿”和“打开文件副本…”适合单独写公式或编辑文件副本。草稿保存在本机。开启提醒后，看到「有上次草稿」时点「恢复」即可继续。[恢复说明](draft-recovery.md)

## 长文档与公式列表

列表显示 Word 正文中的编号，支持把编号和 LaTeX 组合搜索。长文档先打开当前选中的公式，其余列表分批载入。缩略图随浏览逐项生成和更新，当前公式会自动滚动到可见位置。加载期间可以继续输入、调整字号或取消；文档内容变化时会保留当前草稿，之后可重新读取列表。

多行公式可以用 `\\` 换行，也可以输入 `aligned`、`gathered` 或 `cases` 环境，保存时所有行一起存回 Word。编辑旧版 MathType 公式时，可以保留原结构直接改字，也可以用编辑器里的结构工具调整。预览也会显示黑板体、花体、颜色和多行排版。

手动输入分式或根式时，编辑区下方会显示光标所在的分子、分母或根号范围，蓝色虚线标出当前输入区域。点“移出根号”或“移出分式”就能到外部继续输入。点“选中结构”先选中整个结构，再输入新内容替换。点击求和、积分符号或它们的上下限后，可以把“上下限位置”设为“上下”或“右侧”，位置会随公式一起保存到 Word。

在画布里修改公式时，可以对照 **Word 排版预览** 和 **LaTeX 源码**。预览采用当前公式的原生字体、字号和间距。重新编辑复杂结构后，写回前请再核对局部样式。

## 局部样式、颜色和标注

在画布上选中一个字符或一段公式，打开 **样式 → 字体与样式 → 选中字符（局部）**。例如，要突出等号右边的向量，可以先选中变量，再从 **样式槽位** 里选 **向量-矩阵**，点深蓝色，查看预览。

- 可以切换正体、粗体、斜体、粗斜体，或恢复默认。MathType 样式槽位还包括文本、函数、变量、用户 1 和用户 2。要给选区单独指定本机字体，选 **其他字体…**。
- 从色条选颜色，或打开 **自定义颜色…**。点右侧的还原按钮即可恢复默认颜色。
- 点 **标注**，选择方框高亮、斜删除线、向量箭头、上划线或下划线，一键包裹选区。某项不可用时，请检查当前结构和选区是否支持这项操作。

## 导出公式图像

按 **⌥⌘E** 打开 **导出公式图像**，可以按当前公式的字体和排版导出六种格式。

| 用途 | 格式 |
| --- | --- |
| 论文、网页或后续矢量编辑 | PDF、SVG、纯矢量 EPS |
| 透明插图、期刊位图或白底图片 | PNG、TIFF、JPEG，可选 150、300、600 或 1200 DPI。JPEG 使用白底 |

导出单张图像不会更新 Word 里的公式。要保留可编辑的对象，请用“更新公式”或“完成并插入”。

## 编号格式、章和节

在 Word 正文中选中一个已有公式对象，再点“右侧编号”或“左侧编号”，可添加编号或把编号移到另一侧；再次点击同一侧会沿用现有编号。“独立编号”在选中公式右侧添加编号。这些操作用于每段一个公式的普通正文段落。

在 App 的 **文档 → 位置与编号** 中选择编号预设或输入自定义格式，设置章和节。`#C` 表示章，`#S` 表示节，`#E` 表示公式序号。点“更新公式”应用到当前公式；新公式在“完成并插入”时生效。格式会成为本篇文档后续新增编号的默认值。

章和节从插入位置之前的 Equation Lab 编号字段读取。修改任一值会从当前公式建立新的章节设置，并把公式序号从 1 开始；后续公式沿用它，直到下一处章／节标记。空文档第一次插入时也可以设置。

没有正在编辑的公式时，Word 功能区的“编号格式”和“章 / 节设置”打开原生弹窗，设置后续新增编号。编辑期间，这两个入口会回到 App 的编号设置。

批量整理 Equation Lab 编号时，在 **文档检查与批量处理 → 将编号格式应用到副本…** 中选择当前公式、全部已有编号或仅后续新增公式。前两项整理已有编号，后一项设置文档后续默认。预览结果后另存副本，范围和结果一目了然。[查看详细用法](document-tools.md)

## 交叉引用与旧 MathType 编号

Word 功能区的“插入引用”打开可搜索的列表。通过编号和附近文字找到目标，选中后插入到当前光标位置。

插入、删除或移动公式后，点“更新编号”重算自动序号和交叉引用（REF），保留各公式的编号格式。旧 MathType 编号也通过 Word 功能区处理：“更新编号”识别 MTEqn、MTChap、MTSec，以及 MTPlaceRef 内部的相关字段，沿用原有的重新起号与重复序号设置。

**文档检查与批量处理 → 检查编号与引用…** 可查看公式编号、正文引用和检查结果，搜索断开的引用、锁定编号或缺少引用书签的项目。能对应到当前文档公式的项目可直接选中该公式。

## 整条公式的字体、字号和间距

在 **样式 → 字体与样式 → 整条公式默认样式（全局）** 中，12 类样式都可以搜索并选用任意已安装的 macOS 字体。比如，把“变量”改成斜体，就能统一当前公式里沿用这一设置的变量。符号字体的字形覆盖各有不同，换完请查看预览。到 **排版 → 原生间距** 可调整上下标、分子分母、积分上下限等距离。

- **MathType 原版匹配（Times+Symbol 12）** 位于“样式”页顶部。点一次即可把当前可编辑公式的 11 类字体样式、5 项标准字号和 30 项间距设为 MathType 7.8 的这套参数。已有公式的第 12 类东亚文本字体会保留。[新公式默认设置](new-formula-defaults.md)
- **命名自定义预设** 可分开保存。在“样式”或“排版”页底部点 **原版默认与预设**，进入对应的自定义预设菜单，选 **保存当前设置为预设…**。样式预设保存字体、字形和字号，排版预设只保存间距。点 **管理自定义预设…** 可导入、导出 JSON 预设包，或[预检并应用到全文副本](document-tools.md)。
- **本地自备字体** 在“字体与样式”底部。可导入本人获准使用的 Windows Symbol、MT Extra 和 Euclid。面板显示三组识别结果，导入或切换总开关会即时热重载，并通知 Word 桥接服务刷新。字体只在渲染子进程中加载，不写入系统字体册。[三步导入指南](install.md#本地自备字体可选)

## Word 行距和段落留白

新建行内公式默认开启 **文档 → 位置与编号 → 行内紧凑防撑行**。公式框上下各留 0.5 pt，减少 Word 正文在 1.5 倍行距下被撑高的情况。旧文档可[一键瘦身全文行内公式](document-tools.md#一键瘦身全文旧行内公式)，预检后另存副本。

独立公式与上下文的留白在 **Word 的“段落”设置 → 段前、段后** 调整。修改“Equation Lab”段落样式可应用到使用该样式的公式段落。

正文中的上下叠放分式可能撑高当前行。行内插入时，可在 **常用结构 → 小分式** 选择较矮的上下叠放样式，或在 LaTeX 中使用 `\tfrac{U}{T}`。公式较复杂时，可以改用居中公式，让它单独占一行。

## 连接诊断

**Office 插件**面板提供安装与修复、连接检查，以及“复制连接诊断”。诊断汇总 App 与组件版本、本地服务状态和最近操作阶段，便于描述连接或保存问题。

[30 公式演示](examples/equation-lab-30-formulas.docx) · [PDF](examples/equation-lab-30-formulas.pdf) · [文档检查与批量处理](document-tools.md)

---

# Using Equation Lab 0.9.5 · build 132

Use the Word ribbon to insert, edit, number, and reference equations. Double-click a MathType equation to open its editor, then browse and search the document’s equations in the sidebar.

Type LaTeX directly, or insert structures with templates and classic MathType shortcuts (`⌘F` fraction, `⌘R` radical, `⌘L`/`⌘E`/`⌘J` scripts, `⇧⌘M` matrix, `⌘(` stretchy fences, and the `⌃G` one-shot Greek prefix). Pasted Unicode math letters and common LaTeX macros normalize automatically. The interface is available in Chinese and English.

In an editable Word equation, choose a favorite to insert it at the caret. Use Update Equation or Finish and Insert to write it to Word.

## Choose a document and insert an equation

The sidebar header centers the active document's icon, filename, and menu arrow. Open the menu to choose a document currently open in Word, even if several have the same filename. Refresh in this menu updates the document list and availability; the Refresh button above the equation list reloads the current document's equations.

Insert into Word at the bottom offers inline, centered, right-numbered, and left-numbered placement. The filename at the top selects the destination. While editing an existing equation, insertion goes after its paragraph. A standalone draft uses the selected document’s empty Word cursor, carrying its content, fonts, sizes, and ruler into the insertion session.

Starting from the Word ribbon opens a blank editor. Choose Finish and insert when ready; the app returns to the document after receiving Word’s save result. For an existing equation, choose Update equation beside the editing mode controls. Both flows offer Cancel to return to the original document.

To confirm unsaved edits before switching equations or returning to Word, turn on **Document → Draft prompts → Unsaved draft prompts**. This is off by default. Use File → New standalone draft or Open a file copy to work independently. Drafts are backed up on this Mac. With prompts on, choose **Restore** when you see **Previous draft**. [Recovery guide](draft-recovery.md)

## Long documents and the equation list

Rows show the equation numbers used in Word, and search accepts numbers and LaTeX together. Long documents open the current equation first and load the rest in batches. Thumbnails appear and update individually as you browse, and the current equation scrolls into view. You can keep typing, adjust sizes, or cancel while loading. If the document changes, the app keeps the current draft so you can reload the list later.

Use `\\` for line breaks, or enter an `aligned`, `gathered`, or `cases` environment. All lines save back to Word together. For legacy MathType equations, you can replace characters while preserving the original structure or use the editor’s structure tools. The preview includes blackboard and script characters, colors, and multiline layouts.

When typing fractions or radicals manually, the controls below the canvas show whether the cursor is in the numerator, denominator, or root. A dashed blue outline marks the input area. Click Exit Root or Exit Fraction to continue outside it. Select Structure selects the whole structure so you can replace it. Click a sum, an integral, or one of its limits to choose Above / below or Right side under Limits position. The placement saves with the equation in Word.

Compare **Word preview** with **LaTeX source** as you edit on the canvas. The preview uses the equation’s native fonts, sizes, and spacing. Check local formatting after restructuring a complex equation and before saving it to Word.

## Local styles, colors, and annotations

Select a character or part of an equation on the canvas and open **Style → Font and style → Selected characters (local)**. To emphasize a vector, for example, select its variable, choose **Vector-Matrix** from **Style slot**, and click the dark blue swatch. Check the result in the preview.

- Choose regular, bold, italic, bold italic, or default. Other MathType slots include Text, Function, Variable, User 1, and User 2. Choose **Other Font…** to set a local font just for the selection.
- Pick a swatch or **Custom Color…**. The reset button restores the default color.
- Open **Annotate** to wrap the selection in a box or add a diagonal strikeout, vector arrow, overline, or underline. Available actions depend on the selection and structure.

## Export an equation image

Press **⌥⌘E** to open **Export Equation Image**. All six formats use the current fonts and layout.

| Use | Formats |
| --- | --- |
| Papers, websites, or vector editing | PDF, SVG, vector EPS |
| Transparent illustrations, print, or white backgrounds | PNG, TIFF, JPEG at 150, 300, 600, or 1200 DPI. JPEG uses a white background. |

Exporting an image leaves the Word document unchanged. Use **Update equation** or **Finish and insert** to save an editable object in Word.

## Number formats, chapters, and sections

Select an equation object in Word and choose Right Number or Left Number to add a number or move it to that side. Repeating the same-side command keeps the existing number. Independent Number adds a right-side number. These actions are for plain body paragraphs containing one equation each.

Under **Document → Placement & numbering**, choose a number-format preset or enter a custom format, then set the chapter and section. `#C` means chapter, `#S` section, and `#E` equation sequence. Update equation applies the settings to the current equation; Finish and insert applies them to a new one. The format becomes this document’s default for later numbered insertions.

Chapter and section values come from Equation Lab sequence fields before the insertion position. Changing either value starts a new chapter/section context at the current equation and restarts equation numbering at 1. Later equations follow it until the next chapter/section marker. You can also set these values on the first insertion in an empty document.

With no equation being edited, Number Format and Chapter / Section in the Word ribbon open native dialogs for later insertions. During editing, these commands return to the app’s numbering settings.

For batch changes to Equation Lab numbering, use **Document checks and batch tools → Apply numbering format to a copy…**. Choose the current equation, existing numbered equations, or future equations only. The first two change existing numbers; the last stores the future default. Review the results and save a copy. [Read the detailed guide](document-tools.md)

## Cross-references and legacy MathType numbers

Insert Reference in the Word ribbon opens a searchable list. Find a target by its number or nearby text, then insert the reference at the current cursor.

After inserting, deleting, or moving equations, choose Update Numbers to recalculate sequence numbers and REF cross-references while retaining their formats. Use the Word ribbon for legacy MathType numbering too. Update Numbers recognizes MTEqn, MTChap, MTSec, and related fields inside MTPlaceRef, preserving existing sequence-restart and repeat settings.

**Document checks and batch tools → Check numbering and references…** lists equation numbers, body references, and findings. Search for broken references, locked numbers, or missing reference bookmarks. Entries matched to an equation in the current document can select that equation directly.

## Fonts, sizes, and spacing for the whole equation

Under **Style → Font and style → Equation defaults (global)** you can search all installed macOS fonts for each of the 12 styles. Setting Variable to italic, for example, affects variables that inherit this style in the current equation. Check the preview for missing glyphs when changing symbol fonts. Use **Layout → Native spacing** for the distances between scripts, fractions, integral limits, and other elements.

- **MathType 7.8 Match (Times+Symbol 12)** at the top of the Style tab applies 11 font styles, 5 standard sizes, and 30 spacing settings to the current editable equation. An existing equation keeps its twelfth style for East Asian text. [New equation defaults](new-formula-defaults.md)
- **Named presets** live under **Defaults and presets** at the bottom of Style or Layout. Open the corresponding custom preset menu and choose **Save current settings as a preset…**. Style presets store font families, faces, and sizes. Layout presets store spacing alone. Use **Manage custom presets…** to import or export JSON preset files or [preview changes across a document copy](document-tools.md).
- **Local Fonts** at the bottom of Font and style lets you import licensed copies of Windows Symbol, MT Extra, and Euclid. The panel reports each group separately. Importing or toggling the switch reloads fonts immediately and notifies the Word bridge. Only the renderer subprocess loads the files. Font Book stays unchanged. [Three-step guide](install.md#local-fonts-optional)

## Line and paragraph spacing in Word

**Document → Placement & numbering → Compact inline box** is on by default for new inline equations. The box adds 0.5 pt above and below the equation to reduce line expansion in text with 1.5-line spacing. For older documents, [preview compact boxes for existing inline equations](document-tools.md#compact-existing-inline-equations) and save a copy.

For space around display equations, adjust Before and After in **Word → Paragraph**. Editing the Equation Lab paragraph style applies to paragraphs using that style.

A stacked fraction can make a line of body text taller. For an inline equation, use **Common → Small fraction** or enter `\tfrac{U}{T}` for a shorter stacked fraction. Use a centered equation to give a more complex formula its own line.

## Connection diagnostics

The **Office plugin** panel provides installation and repair, a connection check, and Copy connection diagnostics. Diagnostics collect app and component versions, local service status, and recent operation stages to help describe connection or saving issues.

[30-equation demo](examples/equation-lab-30-formulas.docx) · [PDF](examples/equation-lab-30-formulas.pdf) · [Document checks and batch tools](document-tools.md)
