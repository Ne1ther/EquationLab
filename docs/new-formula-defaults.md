# 新公式默认设置

Equation Lab 0.9.4（build 131）新建公式时，正文、变量和数字默认使用 **Times New Roman，12 pt**。变量默认斜体，希腊字母和常用数学符号使用 Symbol。上下标、次级上下标、符号和次级符号的默认字号依次是完整字号的 58%、42%、150% 和 100%。

**已有公式沿用自己的字体、字号和间距。** 修改新建默认值不会重排旧公式。文档如果保存了自己的样式预设，在这份文档中新插入的公式会优先采用它。

## 恢复原版排版或保存自己的默认值

- 在右侧 **样式** 页顶部点 **MathType 原版匹配（Times+Symbol 12）**，当前可编辑公式会采用 Windows MathType 7.8 这套预设中的 11 类字体样式、5 项标准字号和 30 项间距。已有公式的第 12 类东亚文本字体会保留。套用预设不会覆盖已保存的新建默认值，也不需要导入商业字体。
- 要撤回这次对排版的调整，在检查器底部选 **原版默认与预设 → 恢复此公式原始设置**，回到载入时的设置。
- 想让今后的新公式也用这套设置，调整好字体、字号和间距后，选 **原版默认与预设 → 设为新公式默认**。如果只想在某一份文档里沿用，见[保存文档样式预设](document-tools.md#保存文档样式预设)。

## 行内公式的紧凑盒

**文档 → 位置与编号 → 行内紧凑防撑行** 默认开启。新建行内公式的外框上下各留 0.5 pt，减少正文在 Word 里被撑高的情况。居中公式和带编号的独立公式保留常规留白。这个开关不会批量改写已有公式。需要整理旧文档时，可以[预检全文行内公式并另存副本](document-tools.md#一键瘦身全文旧行内公式)。

无头 CLI 新建行内公式时也默认启用紧凑盒。以下命令用原版预设生成一份新的 Word 文件。需要常规留白时可加 `--no-compact-inline`。

```sh
equationlab create --latex 'x_i' --mode inline --preset mathtype --out inline.docx
```

原版参数见 [新公式定义](../src/new-formula.mjs)，资源与许可见[第三方说明](../THIRD_PARTY_NOTICES.md)。

---

# New equation defaults

Equation Lab 0.9.4 (build 131) starts new equations with **Times New Roman at 12 pt** for text, variables, and numbers. Variables are italic by default. Greek letters and common mathematical symbols use Symbol. Scripts, nested scripts, symbols, and subsymbols default to 58%, 42%, 150%, and 100% of the full size, respectively.

**Existing equations retain their own fonts, sizes, and spacing.** Changing the defaults for new equations leaves them intact. When a document has its own saved preset, it takes precedence for new insertions in that document.

## Restore the factory settings or save your own defaults

- At the top of **Style**, choose **MathType 7.8 Match (Times+Symbol 12)**. This applies the Windows MathType 7.8 preset’s 11 font styles, 5 standard sizes, and 30 spacing settings to the current editable equation. Existing equations retain their twelfth style for East Asian text. Your saved defaults stay unchanged. The preset works without importing commercial fonts.
- To undo the layout changes, choose **Defaults and presets → Restore equation settings** at the bottom of the inspector. This restores the settings from when you opened the equation.
- To reuse the current fonts, sizes, and spacing, choose **Defaults and presets → Use for new equations**. To limit the changes to one document, [store a document style preset](document-tools.md#store-a-document-style-preset).

## Compact inline boxes

**Document → Placement & numbering → Compact inline box** is on by default. New inline equations have 0.5 pt of padding above and below to reduce line expansion in Word. Centered and numbered display equations keep their usual padding. The switch leaves existing equations alone. To update an older document, [preview compact inline boxes and save a copy](document-tools.md#compact-existing-inline-equations).

The headless CLI also creates compact inline equations by default. The command above creates a Word file with the factory preset. Add `--no-compact-inline` for the usual padding.

See the [factory settings](../src/new-formula.mjs) and [third-party notices](../THIRD_PARTY_NOTICES.md).
