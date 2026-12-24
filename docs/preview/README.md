# Equation Lab 0.9.4 · build 131

[![在 Word 里接着改公式 · Edit an equation in Word](demo-0.9.4.jpg)](https://github.com/Ne1ther/EquationLab/releases/download/v0.9.4/EquationLab-0.9.4-demo-zh.mp4)

[下载 34 秒中文演示](https://github.com/Ne1ther/EquationLab/releases/download/v0.9.4/EquationLab-0.9.4-demo-zh.mp4) · [Download the walkthrough](https://github.com/Ne1ther/EquationLab/releases/download/v0.9.4/EquationLab-0.9.4-demo-zh.mp4) · 1920 × 1080 · 30 fps · H.264

在 Word for Mac 中选中式（1.5），点「编辑选中」。从 30 条公式里切换回来，套用原版预设，给根号里的判别式标红，再核对编号并写回 Word。视频无声，配中文字幕。

This silent walkthrough has Chinese captions. It follows equation (1.5) from the Word ribbon through the 30-equation sidebar, preset selection, local color change and numbering check, then back to the same paragraph in Word.

## 工作台与字体 · Workbench and fonts

![深色工作台，选中判别式并预览红色排版 · Dark workbench and live preview](workbench-0.9.4.png)

「样式」页顶部选中的是 **MathType 原版匹配（Times+Symbol 12）**。选区颜色可以在下方的 Word 排版预览里核对。

The Style tab has **MathType 7.8 Match (Times+Symbol 12)** selected. The Word preview shows the discriminant in red.

![浅色工作台，编号、行内紧凑和文档检查 · Light workbench and document checks](workbench-light-0.9.4.png)

在「文档」页查看当前编号、交叉引用、行内紧凑防撑行设置和批量工具。

Use the Document tab to check numbering, cross-references, compact inline boxes and batch tools.

<p align="center">
  <a href="user-fonts-0.9.4.png"><img src="user-fonts-0.9.4.png" width="456" alt="本地自备字体 · Local Fonts showing three groups ready"></a>
</p>

这台 Mac 上有 18 个自备字体文件。字体只在渲染进程里加载，安装包不含商业字体。[三步导入指南](../install.md#本地自备字体可选)

The 18 files shown here are local to the demo Mac. Only the rendering subprocess loads them. The installer contains no commercial fonts. [Setup guide](../install.md#local-fonts-optional)

## 同文档 12 pt 真机实拍对比（v0.9.4）· Same-document 12 pt layout comparison (v0.9.4)

![同文档 12 pt 真机三方实拍对比（v0.9.4 纯开源模式）](word-comparison-0.9.4.png)

公开版默认纯开源渲染（零商业字体，Word 原生 PDF 300 DPI，6 类常见与复合公式）：左为 Word 原生公式（OMML · Cambria Math），中为真实 Windows Word 16 + MathType 7.8 使用原厂 `Times+Symbol 12.eqp` 全新新建并直接传回 macOS 的原生 WMF+OLE，右为 Equation Lab v0.9.4 使用内置「MathType 原版匹配（Times+Symbol 12）」预设生成，采用 WMF 校准的 11 点楔形根号与围栏/间距规则，6 类公式宽高误差均在 `0.20 pt` 以内。

Public open-source default (zero commercial fonts, Word native PDF at 300 DPI across 6 equations): Word native OMML (Cambria Math) on the left, freshly created Windows Word 16 + MathType 7.8 (`Times+Symbol 12.eqp`) WMF+OLE transferred untouched to macOS in the middle, and Equation Lab v0.9.4 using its built-in MathType 7.8 Match preset with WMF-calibrated wedge radicals and fence/spacing rules on the right (all 6 equations within `0.20 pt`).

![同文档 12 pt 真机四方实拍对比（v0.9.4 含本地自备原版字体）](word-comparison-4way-0.9.4.png)

同文档 12 pt 四方对比：额外加入第 4 列展示用户在本地 `UserFonts` 目录进程隔离导入本人已授权 Windows 字体后的渲染效果（原生 `SymbolMT` 积分号、拼装括号与 `1/3` GDI 人工斜体切变，不安装到 macOS 系统字体册）。

Same-document 12 pt 4-way comparison adding a 4th column showing optional process-isolated local user-supplied Windows fonts (native `SymbolMT` integrals, built-up fences, and `1/3` GDI italic shear without touching macOS Font Book).

[下载演示所用的 30 公式 Word 文档](../examples/equation-lab-30-formulas.docx) · [PDF](../examples/equation-lab-30-formulas.pdf)

<details>
<summary>旧版截图与视频 · Earlier screenshots and video</summary>

## Equation Lab 0.9.3 · build 130

![同文档 12 pt 真机三方实拍对比（0.9.3）](word-comparison-0.9.3.png)

## Equation Lab 0.9.0 · build 127

![Equation Lab 0.9.0 深色模式工作台](workbench-0.9.0.png)

深色模式工作台：横纹 `Equation Lab` 字标、16×16 双色组件图标、2×2 场景字号预设、底部 4 模式视图切换（双栏 / 仅预览 / 仅源码 / 专注画布）、自动深浅色排版预览与 30 公式实时侧栏。

Dark-mode workbench: striped `Equation Lab` wordmark, 16×16 duotone component icons, 2×2 scene size presets, 4-mode canvas dock (Split / Preview / Source / Focus), adaptive preview backdrop, and live 30-equation sidebar.

![Equation Lab 0.9.0 浅色模式工作台](workbench-light-0.9.0.png)

浅色模式工作台与新版「文档」编排面板：整合当前公式编号、行内紧凑防撑行开关与文档预检/批量样式工具。

Light-mode workbench and refreshed Document inspector: unified equation numbering badge, Compact inline box toggle, and document audit/batch tools.

![Equation Lab 0.9.0 Word for Mac Kubai 线性双色功能区](word-ribbon-0.9.0.png)

Word for Mac 功能区：新版 Kubai 线性双色图标 + 原版 `e²` 主按钮，7 大 13 小齐整排版（无落单列）。

Word for Mac ribbon: Kubai line-duo icons with the original `e²` main button in a balanced 7-large / 13-small layout.

![Equation Lab 0.9.0 AI 与 Agent 接入中心](ai-integration-0.9.0.png)

AI 与 Agent 接入中心：一键同步 5 家客户端共享 Skill、安装无头命令行 `equationlab` 与复制标准 `stdio` MCP 配置。

AI & Agent Integration Hub: one-click Skill sync across 5 clients, headless `equationlab` CLI setup, and ready-to-copy `stdio` MCP config.

![Equation Lab 0.9.0 导出公式图像（6 格式）](export-image-0.9.0.png)

导出公式图像（`⌥⌘E`）：支持矢量 PDF / SVG / EPS 与最高 1200 DPI 的 PNG / TIFF / JPEG，支持透明/纯白背景与紧凑边框。

Export Equation Graphic (`⌥⌘E`): vector PDF / SVG / EPS and up to 1200 DPI PNG / TIFF / JPEG with transparent/white backdrop and compact bounds.

## Equation Lab 0.8.3 · build 121

![同文档 12 pt 真机三方实拍对比（0.8.3）](word-comparison-0.8.3.png)

同文档 12 pt 实拍对比（v0.8.3）：左为 Word 原生公式（OMML · Cambria Math），中为 Windows 原版 MathType 7.8（WMF+OLE），右为 Equation Lab v0.8.3。

Same-document 12 pt comparison (v0.8.3): Word native OMML (Cambria Math) on the left, Windows MathType 7.8 (WMF+OLE) in the middle, and Equation Lab v0.8.3 on the right.

## Equation Lab 0.8.2 · build 120

![Equation Lab 0.8.2 深色模式工作台](workbench-0.8.2.png)

![Equation Lab 0.8.2 浅色模式工作台](workbench-light-0.8.2.png)

![同文档 12 pt 真机三方实拍对比（0.8.2）](word-comparison-0.8.2.png)

同文档 12 pt 实拍对比（v0.8.2）：左为 Word 原生公式（OMML · Cambria Math），中为 Windows 原版 MathType 7.8（WMF+OLE），右为 Equation Lab v0.8.2。

Same-document 12 pt comparison (v0.8.2): Word native OMML (Cambria Math) on the left, Windows MathType 7.8 (WMF+OLE) in the middle, and Equation Lab v0.8.2 on the right.

## Equation Lab 0.7.4 · build 108

[![0.7.4 演示，从 Word 打开、修改并写回公式](demo-0.7.4.jpg)](https://github.com/Ne1ther/EquationLab/releases/download/v0.7.4/EquationLab-0.7.4-demo-zh.mp4)

[下载 0.7.4 演示](https://github.com/Ne1ther/EquationLab/releases/download/v0.7.4/EquationLab-0.7.4-demo-zh.mp4) · 29 秒，1080p，无声，带中文字幕。画面来自 0.7.4 和 Word for Mac 的实际操作，按步骤剪辑。可以看见打开公式、切换条目、预览修改，以及更新回 Word 的结果。

[Download the walkthrough](https://github.com/Ne1ther/EquationLab/releases/download/v0.7.4/EquationLab-0.7.4-demo-zh.mp4) · 29 seconds, 1080p, with Chinese captions. The walkthrough uses step-by-step captures of opening an equation, switching rows, previewing an edit, and saving it back to Word.

![Equation Lab 0.7.4 工作台与编号设置](workbench-0.7.4.png)

![Equation Lab 0.7.4 在 Word for Mac 中的功能区](word-ribbon-0.7.4.png)

[![48 秒常用功能演示](demo-0.6.11.jpg)](https://github.com/Ne1ther/EquationLab/releases/download/v0.6.11/EquationLab-0.6.11-demo-zh.mp4)

[看演示视频](https://github.com/Ne1ther/EquationLab/releases/download/v0.6.11/EquationLab-0.6.11-demo-zh.mp4)：48 秒，1080p / 30 fps，无声中文字幕。画面来自 0.6.11 和 Word for Mac，演示公式编辑、模板输入、字号、编号写回与多文档切换。

[Watch the demo](https://github.com/Ne1ther/EquationLab/releases/download/v0.6.11/EquationLab-0.6.11-demo-zh.mp4): 48 seconds, 1080p at 30 fps, silent with Chinese captions. Real 0.6.11 and Word for Mac screens cover equation editing, templates, font size, numbering, and document switching.

使用 Lieflat Code Video Starter 的时间线与镜头工具制作；字幕使用 Noto Sans SC。画面中的文件均为合成演示文档。

Made with the timeline and camera tools from Lieflat Code Video Starter, using Noto Sans SC for captions. All documents shown are synthetic demo files.

![Equation Lab 工作台](workbench-0.6.10.png)

工作台里可以选择文档、浏览公式、编写公式并查看 Word 排版预览。右侧检查器用来调整样式、间距和文档设置。

The workbench combines document selection, equation browsing, editing, and Word layout previews, while the inspector groups typography, spacing, and document settings.

[30 公式 Word 演示](../examples/equation-lab-30-formulas.docx) · [PDF](../examples/equation-lab-30-formulas.pdf)

![三节三十个公式](word-30-formulas.png)

![模板库](template-library.png)

![字母库](letter-library.png)

## 0.6.13 Word 功能区

![新版 Word 功能区与编号公式](word-ribbon-0.6.13.png)

新版图标和 30 条合成公式的实际 Word 界面。

Refreshed ribbon artwork in Word, shown with 30 synthetic equations.

</details>
