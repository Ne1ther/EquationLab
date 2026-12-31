<p align="center">
  <img src="design/equation-lab-icons/v6/png/e2-lab-cream-optical-1024.png" width="104" height="104" alt="Equation Lab">
</p>

<h1 align="center">Equation Lab</h1>

<p align="center">
  在 Apple Silicon Mac 的 Word（以及可选 PowerPoint）里，把原来的 MathType 公式接着写下去。
</p>

<p align="center">
  <a href="https://github.com/Ne1ther/EquationLab/releases/tag/v0.9.7"><img src="https://img.shields.io/github/v/release/Ne1ther/EquationLab?label=Release&style=flat-square&color=2d6cdf" alt="Latest Release"></a>
  <a href="https://ne1ther.github.io/EquationLab/"><img src="https://img.shields.io/badge/Website-ne1ther.github.io-0f766e?style=flat-square" alt="Product Website"></a>
  <img src="https://img.shields.io/badge/macOS-14%2B%20%C2%B7%20Apple%20Silicon-2f3437?style=flat-square" alt="macOS 14+ Apple Silicon">
  <img src="https://img.shields.io/badge/Office-Word%20%2B%20Optional%20PowerPoint-1f6feb?style=flat-square" alt="Word and optional PowerPoint for Mac">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-555555?style=flat-square" alt="MIT License"></a>
</p>

<p align="center">
  <a href="https://github.com/Ne1ther/EquationLab/releases/download/v0.9.7/Equation-Lab-0.9.7.pkg"><strong>⬇ 下载 v0.9.7 安装包（build 134）</strong></a>
  &nbsp;·&nbsp;
  <a href="https://ne1ther.github.io/EquationLab/"><strong>🌐 在线官网</strong></a>
  &nbsp;·&nbsp;
  <a href="https://github.com/Ne1ther/EquationLab/releases/download/v0.9.4/EquationLab-0.9.4-demo-zh.mp4"><strong>▶ 34 秒实机演示</strong></a>
  &nbsp;·&nbsp;
  <a href="#排版效果实拍对比">📐 实拍对比</a>
  &nbsp;·&nbsp;
  <a href="#本地自备原版字体不污染系统字体册">🔤 本地自备字体</a>
  &nbsp;·&nbsp;
  <a href="#无头-climcp-与-ai-客户端">⌨ 无头 CLI / MCP</a>
  &nbsp;·&nbsp;
  <a href="docs/examples/equation-lab-30-formulas.docx">30 公式示例</a>
  &nbsp;·&nbsp;
  <a href="docs/releases.md">更新记录</a>
  &nbsp;·&nbsp;
  <a href="docs/install.md">安装与排查</a>
  &nbsp;·&nbsp;
  <a href="README.en.md">English</a>
</p>

<p align="center">
  <a href="docs/preview/workbench-0.9.4.png"><img src="docs/preview/workbench-0.9.4.png" alt="深色工作台上选中式（1.5）的判别式，右侧选择红色，下方预览实时更新" width="100%"></a><br>
  <sub>在「样式」里点 <strong>MathType 原版匹配（Times+Symbol 12）</strong>。选中根号里的判别式，点红色，就能在下方看到写回 Word 的效果。</sub>
</p>

> [!NOTE]
> 需要 **Apple Silicon Mac 和 macOS 14 或更高版本**。默认安装 App 和 Word 插件，自带开源字体和运行时，无需另装 MathType。与 Office 联动需要相应的 Mac 桌面版。PowerPoint 插件可在「Office 插件」面板按需开启。

> [!TIP]
> **v0.9.7** 重点做了全链路顺滑度打磨：新增预览热缓存、写回后保留撤销栈与原字节「撤销上次更新」、`⌘S` 连续更新不踢出会话与可选停手自动同步；同时大幅压低侧栏刷新与前台 GPU / WindowServer 合成开销，高刷屏前台也不再拖慢系统动画。[查看更新记录](docs/releases.md)

---

## 日常用法

换到 M 系列 Mac 后，我想接着改以前在 Windows 上用 MathType 写的论文公式，这就是做 Equation Lab 的起点。现在我在 Word 里双击能编辑的公式，改好后点「更新公式」，就能写回原来的位置。也可以单独打开 App，用模板或 LaTeX 写公式。

- **编辑和导出**　旧公式沿用自己的字体和字号。可以只改一个字符的样式、字体或颜色，也能加方框、删除线或向量箭头。按 **⌥⌘E** 可导出 PDF、SVG、EPS、PNG、TIFF 和 JPEG。[编辑与样式](docs/features.md) · [草稿恢复](docs/draft-recovery.md)
- **预设**　新公式默认用 Times New Roman 12 pt。全局 12 类样式可以分别选用已安装的 macOS 字体。常用设置可以命名保存，也可以直接用 MathType 原版匹配预设。[新公式默认设置](docs/new-formula-defaults.md)
- **编号和引用**　在 Word 功能区插入行内、居中或带左侧或右侧编号的公式。到 **文档 → 位置与编号** 设置章、节和编号格式。插入引用时可按编号或附近文字搜索。增删公式后，点「更新编号」刷新序号和交叉引用。
- **批量整理**　新建行内公式默认开启「行内紧凑防撑行」。旧文档可先检查编号和引用，再批量收紧行内公式的外框，或套用命名预设。核对预检结果后另存 Word 副本。[文档工具](docs/document-tools.md)
- **转换、迁移与截图识别**　可对已保存的 `.docx` 副本做 Word 原生 OMML 与 MathType 双向批量转换，保留正文、编号域与书签；命令行和 MCP 还支持 `.tex` / Markdown 与 MathType DOCX 整稿互转，以及按需开启、默认不联网的本地公式截图 OCR。[在线官网](https://ne1ther.github.io/EquationLab/) · [Skill 说明](skills/equation-lab/SKILL.md)

---

## 排版效果实拍对比

两张图来自**同一份 12 pt Word 文档**，由 Word for Mac 导出 PDF 后以 300 DPI 展示。Windows 那一列是在 Word 16 里用 MathType 7.8 的 `Times+Symbol 12.eqp` 新建的，传到 Mac 后没有改动。Equation Lab 那一列使用内置的「MathType 原版匹配」预设。两列都是 `Equation.DSMT4` 对象。

### 1. 开箱即用（公开版纯开源渲染，零商业字体）

<p align="center">
  <a href="docs/preview/word-comparison-0.9.4.png"><img src="docs/preview/word-comparison-0.9.4.png" alt="同文档 12 pt 真机三方对比：Word 原生 OMML vs Windows MathType 7.8 vs Equation Lab v0.9.4 纯开源模式" width="100%"></a><br>
  <sub>默认使用随附的 STIX Two Math 和 macOS 系统字体。这 6 个样本与 Windows 原版的宽高差都在 <strong>0.20 pt</strong> 以内。</sub>
</p>

### 2. 四方对照（含本地自备原版 Windows 字体）

<p align="center">
  <a href="docs/preview/word-comparison-4way-0.9.4.png"><img src="docs/preview/word-comparison-4way-0.9.4.png" alt="同文档 12 pt 真机四方对比：Word 原生 OMML vs Windows MathType 7.8 vs Equation Lab 纯开源 vs Equation Lab 自备原版字体" width="100%"></a><br>
  <sub>四方同文档对比：从左到右为 Word 原生（OMML · Cambria Math）、Windows MathType 7.8 原版、Equation Lab 纯开源模式、以及用户本地自备 Windows 字体后的隔离渲染效果（原生 <code>SymbolMT</code> 积分号、拼装括号与 <code>1/3</code> GDI 斜体切变）</sub>
</p>

- 另测了论文中的 112 条 MathType 公式。以 Word 文档记录的原始尺寸（`dxaOrig`、`dyaOrig`）为准，两种模式下的误差都在 2.2 pt 以内。误差在 1.2 pt 以内的，默认模式有 86 条（76.8%），自备字体模式有 95 条（84.8%）。
- Word for Mac 本地导出的 PDF 可能把 OLE 公式转成位图。需要矢量图时，可用 `⌥⌘E` 单独导出 PDF、SVG 或 EPS。整篇论文导出后，建议放大检查公式。

---

## 本地自备原版字体（不污染系统字体册）

默认安装就能编辑和导出公式。Equation Lab 不附带商业字体。如果你有相应授权，可以导入 Windows Symbol、MT Extra 和 Euclid，让积分号和拼接括号等字形更接近原稿。

1. 在 Windows 的 `C:\Windows\Fonts\` 找到有权使用的字体。
2. 把 `symbol.ttf`、`mtextra.ttf` 和需要的 `euclid*.ttf` 复制到 Mac。
3. 打开 **样式 → 字体与样式 → 本地自备字体**，点「导入字体文件…」。打开总开关，查看三组字体的识别结果。

<p align="center">
  <a href="docs/preview/user-fonts-0.9.4.png"><img src="docs/preview/user-fonts-0.9.4.png" alt="本地自备字体面板，三个字体组已就绪，含导入、在访达中打开和清空按钮" width="456"></a><br>
  <sub>这是拍摄时这台 Mac 上的 18 个字体文件。你看到的数量取决于自己导入的文件。</sub>
</p>

只有渲染子进程会加载 `~/Library/Application Support/Equation Lab/UserFonts/` 里的字体。它们不会安装到 macOS 字体册。导入或切换开关后立即生效，关闭开关会保留文件。用 `equationlab fonts status` 查看状态，单次渲染可加 `--no-user-fonts`。[字体管理说明](docs/install.md#本地自备字体可选)

---

## 界面与演示

<p align="center">
  <a href="https://github.com/Ne1ther/EquationLab/releases/download/v0.9.4/EquationLab-0.9.4-demo-zh.mp4"><img src="docs/preview/demo-0.9.4.jpg" alt="下载 34 秒中文实机演示，从 Word 打开公式并写回原位" width="100%"></a><br>
  <sub>34 秒 · 1080p · 中文字幕 · 从 Word 打开式（1.5），给判别式标色，再写回原位。</sub>
</p>

<p align="center">
  <a href="docs/preview/workbench-light-0.9.4.png"><img src="docs/preview/workbench-light-0.9.4.png" alt="浅色工作台的文档页显示式（1.5）、行内紧凑防撑行和批量工具" width="100%"></a><br>
  <sub>在「文档」页核对当前编号和引用，预检批量修改。</sub>
</p>

[查看更多实拍对比与历史截图](docs/preview/README.md)

---

## 快速上手

1. 保存正在写的文档，完全退出 **Word** 和 **Equation Lab**。
2. 从 [GitHub Releases](https://github.com/Ne1ther/EquationLab/releases/tag/v0.9.7) 下载 `Equation-Lab-0.9.7.pkg`（可对照同版本 `SHA256SUMS.txt` 核对校验和）并双击安装。如只需命令行批处理或接 AI / MCP，也可以在同页面下载独立的无头版压缩包。
3. 先打开 **Equation Lab**，按提示授予 Office 文件夹访问权限并完成 **安装 / 更新 Word 插件**。
4. 重新打开 **Word**，顶部即出现 **Equation Lab** 功能区，可直接插入或双击编辑已有 MathType 公式。如需搭配 **PowerPoint**，可在右上角 **Office 插件** 面板阅读权限与风险说明后按需单独开启（详见 [安装与排查](docs/install.md)）。

> [!TIP]
> **拿一份现成文档直接试**：**[下载 30 公式 Word 示例（DOCX）](docs/examples/equation-lab-30-formulas.docx)** · [查看 PDF 预览](docs/examples/equation-lab-30-formulas.pdf)。内含根式、求和、积分、矩阵、编号与交叉引用，打开 Word 即可体验双击编辑、更新编号与批量整理。

---

## 无头 CLI、MCP 与 AI 客户端

桌面版自带 `equationlab` 命令行和 `stdio` MCP 服务。无需打开工作台就能检查已保存的 Word 和 PowerPoint 文件、批量修改 `.docx` 副本，或导出六种格式的公式图片。

- **已安装桌面版**　在工具栏点 **AI → 打开接入中心…**。在「AI 与 Agent 接入中心」可以安装 `~/.local/bin/equationlab`、同步共享 Skill（`~/.agents/skills/equation-lab`）或复制 MCP 配置。
- **独立下载**　需要 Node.js 20 或更高版本。
  - [⬇ macOS Apple Silicon 原生无头包（含原生渲染与 6 格式导出）](https://github.com/Ne1ther/EquationLab/releases/download/v0.9.7/equation-lab-headless-0.9.7-darwin-arm64.tar.gz)
  - [⬇ 跨平台便携无头包（Linux / Windows / CI 检查与批改）](https://github.com/Ne1ther/EquationLab/releases/download/v0.9.7/equation-lab-headless-0.9.7-portable.tar.gz)

```sh
# 仅独立安装时需要这一步。以下以 Apple Silicon Mac 为例。
mkdir -p ~/.local/share/equationlab-0.9.7
curl -fsSL https://github.com/Ne1ther/EquationLab/releases/download/v0.9.7/equation-lab-headless-0.9.7-darwin-arm64.tar.gz \
  | tar -xz --strip-components=1 -C ~/.local/share/equationlab-0.9.7
export PATH="$HOME/.local/share/equationlab-0.9.7/bin:$PATH"

# 把 paper.docx 换成自己的文件名，先检查，再预览修改。
equationlab doctor
equationlab inspect paper.docx --summary
equationlab format paper.docx --preset mathtype --compact-inline --dry-run
# 核对预检结果后另存副本
equationlab format paper.docx --preset mathtype --compact-inline --out paper-mt.docx
equationlab fonts status
equationlab mcp
```

| 客户端 | 接入方式 | 调用方式 |
| --- | --- | --- |
| **Codex** | 默认读取共享目录 | 会话里使用 `$equation-lab` |
| **DeepSeek Harness (DSH)** | 默认配置读取共享目录 | 使用 `/equation-lab` 或直接按名称调用 |
| **Claude Code** | 在面板点击 **Claude Code** 卡片自动链接 | 新会话里使用 `/equation-lab` |
| **Antigravity** | 在面板点击 **Antigravity** 卡片自动链接 | 新开会话，或在 `agy` 中运行 `/skills reload` |
| **WorkBuddy** | 在面板点击 **WorkBuddy** 卡片自动链接 | 新会话里输入 `/equation-lab` 或直接提及 `equation-lab` Skill |
| **其他客户端** | 点击 **其他客户端** 复制说明或导出独立 Skill 文件夹 | 按各自客户端方式加载 |

**试一句：**

```text
请用 equation-lab 检查 /path/to/paper.docx 的公式、编号和交叉引用，把全部公式按 MathType 原版 12 pt 统一排版，结果另存为新副本。
```

更多命令与参数见 [Skill 说明](skills/equation-lab/SKILL.md) 和 [客户端配置](skills/equation-lab/references/installing.md)。

---

## 兼容性边界与常见问题

- **兼容性边界**：支持常见原版 MathType 公式与旧版编号、交叉引用。遇到暂不能完整保留排版属性的公式会自动设为只读并保留原始数据，避免静默改坏。批量预检也会逐项列出跳过原因。详见 [功能与格式说明](docs/features.md)。
- **macOS 未公证提示**：安装包内 App 为 ad-hoc 签名、未经 Apple 公证，首次打开可能提示“无法验证开发者”。完整放行与安装步骤见 [安装与排查指南](docs/install.md)。
- **功能区未出现或连接异常**：若 Word 顶部没出现功能区，或提示 `Word native component is not connected.`，请完全退出 Word，在 App 的 **Office 插件** 面板修复插件、测试连接或复制诊断信息。更多见 [安装与排查](docs/install.md) 与 [自动更新说明](docs/updates.md)，有新问题欢迎 [提交 Issue](https://github.com/Ne1ther/EquationLab/issues)（请附上版本号、macOS 与 Word 版本、复现步骤或连接诊断）。

<details>
<summary><strong>从源码本地编译（开发者）</strong></summary>

需要 **Node.js 24** 与 **Swift 6.2 / Xcode 命令行工具**：

```sh
npm ci
swift build
./scripts/build_and_run.sh
```

[开发说明](docs/development.md) · [目录与文件说明](docs/file-guide.md) · [打包说明](packaging/README.md)

</details>

---

<p align="center">
  源码采用 <a href="LICENSE">MIT 许可</a> · 随附第三方资源见 <a href="THIRD_PARTY_NOTICES.md">THIRD_PARTY_NOTICES.md</a>
</p>
