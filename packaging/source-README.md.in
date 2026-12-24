<p align="center">
  <img src="design/equation-lab-icons/v6/png/e2-lab-cream-optical-1024.png" width="104" height="104" alt="Equation Lab">
</p>

<h1 align="center">Equation Lab</h1>

<p align="center">
  在 Apple Silicon Mac 的 Word（以及可选 PowerPoint）里，把原来的 MathType 公式接着写下去。
</p>

<p align="center">
  <a href="https://github.com/Ne1ther/EquationLab/releases/tag/v0.9.4"><img src="https://img.shields.io/github/v/release/Ne1ther/EquationLab?label=Release&style=flat-square&color=2d6cdf" alt="Latest Release"></a>
  <img src="https://img.shields.io/badge/macOS-14%2B%20%C2%B7%20Apple%20Silicon-2f3437?style=flat-square" alt="macOS 14+ Apple Silicon">
  <img src="https://img.shields.io/badge/Office-Word%20%2B%20Optional%20PowerPoint-1f6feb?style=flat-square" alt="Word and optional PowerPoint for Mac">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-555555?style=flat-square" alt="MIT License"></a>
</p>

<p align="center">
  <a href="https://github.com/Ne1ther/EquationLab/releases/download/v0.9.4/Equation-Lab-0.9.4.pkg"><strong>⬇ 下载 v0.9.4 安装包（build 131）</strong></a>
  &nbsp;·&nbsp;
  <a href="#排版效果实拍对比">📐 实拍对比</a>
  &nbsp;·&nbsp;
  <a href="#本地自备原版字体不污染系统字体册">🔤 本地自备字体</a>
  &nbsp;·&nbsp;
  <a href="#搭配无头-climcp-server-与本地-ai-skill-使用">⌨ 无头 CLI / MCP</a>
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
  <img src="docs/preview/workbench-0.9.0.png" alt="Equation Lab 深色模式工作台：横纹字标、双色组件库图标、场景字号预设、底部 4 模式视图切换与 30 公式实时侧栏" width="100%">
</p>

> [!NOTE]
> 适用 **Apple Silicon（M 系列）Mac，macOS 14 及以上**，联动需要**桌面版 Word / PowerPoint for Mac**。安装包内置 App、Word 插件、可选 PowerPoint 插件、开源字体与运行时，无需另装 MathType。**默认安装包只装 App 和 Word 插件，PowerPoint 插件需在 App 内确认权限与风险后按需开启。**

> [!TIP]
> **v0.9.4 核心升级**：对照真实 Windows Word 16 + MathType 7.8 原始 WMF 矢量记录完成**符号与排版深度像素对齐**——新增内置 **「MathType 原版匹配（Times+Symbol 12）」** 一键全量预设、11 点楔形根号轮廓、精准伸缩围栏与矩阵间距、以及 Word 原地编辑尺寸保真修复（实测 112 条真机论文公式 **112/112 误差 ≤ 2.2 pt**，6 条全新 Windows 样本 **6/6 误差 ≤ 0.20 pt**）；同时新增**进程隔离「本地自备字体」管理面板与热重载**（软件不内置不分发商业字体，但支持你安全导入本人授权的 Windows 字体且零污染 macOS 系统字体册）。查看 [完整更新记录](docs/releases.md)。

---

## 一眼看懂：它能做什么

做这个项目，是因为换到 M 系列 Mac 后，Word 里没办法直接接着改以前在 Windows 上用 MathType 写的论文公式。现在在 Word 里双击公式就能打开编辑器，改完直接写回原位，不再改坏原公式的字体、字号和尺寸；也可以单独打开 App，用模板或 LaTeX 写公式并导出高清图。

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>Word 原地编辑、MathType 原版预设 &amp; 6 格式导出</strong><br><br>
      在 Word 顶部 <strong>Equation Lab</strong> 功能区插入行内、居中或左右编号公式，或直接<strong>双击已有 MathType 公式</strong>原位编辑写回，完整沿用原公式自身的字体、字号、显示尺寸与排版结构。新增内置 <strong>MathType 原版匹配（Times+Symbol 12）</strong> 一键对齐 11 类样式、5 项字号与 30 项间距；全局 12 类样式支持选用<strong>任意已安装 macOS 字体</strong>，并可保存、导入/导出<strong>命名自定义预设</strong>。支持单字符/局部选区独立切换正斜体、<strong>MathType 样式槽位</strong>（向量-矩阵 / 文本 / 函数 / 用户 1–2）、本机自定义字体、选区颜色及方框 / 删除线 / 向量箭头包裹；按 <strong>⌥⌘E</strong> 可一键导出 PDF、SVG、纯矢量 EPS、PNG、TIFF、JPEG（最高 1200 DPI）。可在 <strong>Office 插件</strong> 面板按需开启可选 <strong>PowerPoint 插件</strong>。<br><br>
      <a href="docs/features.md">编辑与样式说明</a> · <a href="docs/draft-recovery.md">草稿恢复说明</a>
    </td>
    <td width="50%" valign="top">
      <strong>编号、章节与交叉引用</strong><br><br>
      在右侧 <strong>文档 → Word 编排</strong> 设置章、节与编号格式；在 Word 中可随时为单条公式补加或切换<strong>左侧 / 右侧编号</strong>，正文里按编号或附近文字搜索插入交叉引用。增删公式后点<strong>更新编号</strong>即可全文重算，同时兼容 Equation Lab 与旧版 MathType 编号；首次转换旧版 Equation Lab 编号字段前会提示确认。
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <strong>文档预检、行内防撑行与批量整理</strong><br><br>
      打开右侧 <strong>文档 → 文档检查与批量处理</strong>，一次排查全文编号、断开引用、锁定字段与混用格式；新建行内公式默认启用<strong>行内紧凑防撑行</strong>（减少 Word 1.5 倍行距被撑开），也可一键<strong>瘦身全文旧行内公式</strong>，或批量统一字体、字号、间距与编号格式。先看逐项预检结果，再<strong>另存 Word 副本</strong>，在 Word 打开副本点<strong>更新编号</strong>即可重算。<br><br>
      <a href="docs/document-tools.md">文档工具详细用法</a>
    </td>
    <td width="50%" valign="top">
      <strong>无头 CLI、MCP Server 与本地 AI Skill</strong><br><br>
      除了桌面 App，还提供独立无头命令行 <code>equationlab</code> 与标准 <code>stdio</code> <strong>MCP Server</strong>（Release 页面同步提供免装 GUI 的原生 / 便携无头包）。从工具栏 <strong>AI → AI 与 Agent 接入中心…</strong> 可一键安装 CLI、同步共享 Skill（<code>~/.agents/skills/equation-lab</code>）并复制 MCP 配置，让 Codex、Claude Code、Antigravity、DeepSeek Harness、WorkBuddy 等直接批改 <code>.docx</code>、盘点 <code>.pptx</code>、管理本地字体或批量导出图片。<br><br>
      <a href="skills/equation-lab/SKILL.md">Skill 说明</a> · <a href="skills/equation-lab/references/installing.md">客户端配置</a>
    </td>
  </tr>
</table>

---

## 排版效果实拍对比

下面两张对比图均来自**同一份 12 pt Word 文档**，经 Word for Mac 原生导出 300 DPI PDF 实拍（6 类常见与复合公式）。其中「Windows 原版 MathType 7.8」列直接在真实 Windows Word 16 + MathType 7.8（原厂 `Times+Symbol 12.eqp`）全新新建并原封不动传回 macOS；Equation Lab 使用内置 **「MathType 原版匹配（Times+Symbol 12）」** 预设生成，底层均为标准 `Equation.DSMT4` 原生对象。

### 1. 开箱即用（公开版纯开源渲染，零商业字体）

<p align="center">
  <a href="docs/preview/word-comparison-0.9.4.png"><img src="docs/preview/word-comparison-0.9.4.png" alt="同文档 12 pt 真机三方对比：Word 原生 OMML vs Windows MathType 7.8 vs Equation Lab v0.9.4 纯开源模式" width="100%"></a><br>
  <sub>公开版默认效果（不依赖任何商业字体）：内置开源 <strong>STIX Two Math</strong> + macOS 系统字体 + WMF 校准楔形根号与围栏/间距规则，6 类公式宽高与基线误差均在 <strong>0.20 pt</strong> 以内</sub>
</p>

### 2. 四方对照（含本地自备原版 Windows 字体）

<p align="center">
  <a href="docs/preview/word-comparison-4way-0.9.4.png"><img src="docs/preview/word-comparison-4way-0.9.4.png" alt="同文档 12 pt 真机四方对比：Word 原生 OMML vs Windows MathType 7.8 vs Equation Lab 纯开源 vs Equation Lab 自备原版字体" width="100%"></a><br>
  <sub>四方同文档对比：从左到右为 Word 原生（OMML · Cambria Math）、Windows MathType 7.8 原版、Equation Lab 纯开源模式、以及用户本地自备 Windows 字体后的隔离渲染效果（原生 <code>SymbolMT</code> 积分号、拼装括号与 <code>1/3</code> GDI 斜体切变）</sub>
</p>

- 在 112 条真实论文 MathType 公式实测中，相对原版 Windows WMF `dxaOrig/dyaOrig` 尺寸，**纯开源模式**与**本地自备字体模式**双双达到 **112/112（100% ≤ 2.2 pt）**，≤ 1.2 pt 命中率分别达到 **76.8%（86/112）** 与 **84.8%（95/112）**。
- 另外提醒：Word for Mac 本地「另存为 PDF」会对 OLE 对象做光栅化，如果终稿需要纯矢量 PDF，建议用微软云端导出或在 Windows Word 中导出（单条公式可直接用 App 的 `⌥⌘E` 导出纯矢量 PDF / SVG / EPS）。

---

## 本地自备原版字体（不污染系统字体册）

先说清楚版权边界：**Equation Lab 是开源项目，安装包与代码仓库绝不内置也不分发任何商业字体**（包括 Windows `Symbol`、`MT Extra`、`Euclid` 系列等）。

如果你手头原本就有**本人已授权的 Windows 电脑**，又希望 Mac 上连积分号 `∫`、求和 `∑`、拼装括号和 `Euclid` 字形都尽可能贴近 Windows 原版，v0.9.4 提供了**进程隔离的「本地自备字体」入口**：

1. **为什么不会和 macOS 冲突**：macOS 自带受保护的系统版 `Symbol.ttf`，直接装进「字体册」往往会冲突或被系统忽略。Equation Lab 仅在渲染子进程内部从 `~/Library/Application Support/Equation Lab/UserFonts/` 加载字体，**绝不安装到系统字体册，也不影响其他软件**；写回 Word 的底层 MTEF 字体名保持标准 MathType 规范，发回 Windows 无缝互开。
2. **三步导入，热重载免重启**：
   - 从你本人已授权的 Windows 电脑打开 `C:\Windows\Fonts\`；
   - 复制 `symbol.ttf`、`mtextra.ttf` 以及可选的 `euclid*.ttf` 到 Mac；
   - 打开 Equation Lab 右侧 **样式 → 字体与样式 → 本地自备字体**，点击 **「导入字体文件…」** 选中导入即可**立即热重载生效**（面板里只有一个总开关，随时关闭就能瞬切回纯开源模式，不需要重启软件）。
3. **命令行同样支持**：可通过 `equationlab fonts status / import / enable / disable / clear` 管理，或在任意渲染命令后加 `--no-user-fonts` 临时切回纯开源模式。

---

## 界面与演示

<p align="center">
  <a href="docs/preview/workbench-light-0.9.0.png"><img src="docs/preview/workbench-light-0.9.0.png" alt="Equation Lab 浅色模式工作台与文档编排面板" width="100%"></a><br>
  <sub><strong>浅色模式工作台 &amp; 文档编排面板</strong> · 支持跟随系统 / 浅色 / 深色三态外观，右侧集成公式编号、行内紧凑防撑行与批量文档工具</sub>
</p>

<table>
  <tr>
    <td width="50%" valign="top" align="center">
      <a href="docs/preview/word-ribbon-0.9.0.png"><img src="docs/preview/word-ribbon-0.9.0.png" alt="Equation Lab 在 Word for Mac 中的 Kubai 线性双色功能区" width="100%"></a><br>
      <sub><strong>Word for Mac 功能区（Kubai 线性双色）</strong> · 7 大 13 小齐整排版，插入公式、交叉引用与一键更新编号</sub>
    </td>
    <td width="50%" valign="top" align="center">
      <a href="docs/preview/ai-integration-0.9.0.png"><img src="docs/preview/ai-integration-0.9.0.png" alt="Equation Lab AI 与 Agent 接入中心" width="100%"></a><br>
      <sub><strong>AI 与 Agent 接入中心</strong> · 一键同步 5 家客户端 Skill、安装无头 CLI 与复制标准 MCP 配置</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top" align="center">
      <a href="docs/preview/export-image-0.9.0.png"><img src="docs/preview/export-image-0.9.0.png" alt="Equation Lab 导出公式图像弹窗（6 格式）" width="100%"></a><br>
      <sub><strong>导出公式图像（⌥⌘E）</strong> · 矢量 PDF / SVG / EPS 与高分 PNG / TIFF / JPEG，支持透明底与紧凑边框</sub>
    </td>
    <td width="50%" valign="top" align="center">
      <a href="https://github.com/Ne1ther/EquationLab/releases/download/v0.7.4/EquationLab-0.7.4-demo-zh.mp4"><img src="docs/preview/demo-0.7.4.jpg" alt="观看 29 秒实操演示" width="100%"></a><br>
      <sub><strong>29 秒实操演示（1080p）</strong> · 点击观看从 Word 打开、修改并写回公式的全过程</sub>
    </td>
  </tr>
</table>

<p align="center">
  <a href="docs/preview/README.md">查看更多实际截图（三方/四方实拍对比、工作台、模板库、字母库、历史版本）→</a>
</p>

---

## 快速上手

1. 保存正在写的文档，完全退出 **Word** 和 **Equation Lab**。
2. 从 [GitHub Releases](https://github.com/Ne1ther/EquationLab/releases/tag/v0.9.4) 下载 `Equation-Lab-0.9.4.pkg`（可对照同版本 `SHA256SUMS.txt` 核对校验和）并双击安装。如只需命令行批处理或接 AI / MCP，也可以在同页面下载独立的无头版压缩包。
3. 先打开 **Equation Lab**，按提示授予 Office 文件夹访问权限并完成 **安装 / 更新 Word 插件**。
4. 重新打开 **Word**，顶部即出现 **Equation Lab** 功能区，可直接插入或双击编辑已有 MathType 公式。如需搭配 **PowerPoint**，可在右上角 **Office 插件** 面板阅读权限与风险说明后按需单独开启（详见 [安装与排查](docs/install.md)）。

> [!TIP]
> **拿一份现成文档直接试**：**[下载 30 公式 Word 示例（DOCX）](docs/examples/equation-lab-30-formulas.docx)** · [查看 PDF 预览](docs/examples/equation-lab-30-formulas.pdf)。内含根式、求和、积分、矩阵、编号与交叉引用，打开 Word 即可体验双击编辑、更新编号与批量整理。

---

## 搭配无头 CLI、MCP Server 与本地 AI Skill 使用

无头命令行 `equationlab` 与标准 `stdio` **MCP Server** 随桌面 App 内置，也同步托管在 [GitHub Releases](https://github.com/Ne1ther/EquationLab/releases/tag/v0.9.4) 的独立压缩包里，无需打开桌面窗口即可批量处理已保存的 `.docx` / `.pptx` 或导出 6 种格式公式图片：

- **已装桌面版（最省事）**：在工具栏打开 **AI → AI 与 Agent 接入中心…**，一键安装 `~/.local/bin/equationlab`、同步共享 Skill（`~/.agents/skills/equation-lab`）并复制各客户端 MCP 配置。
- **免装 GUI 独立下载（托管于 GitHub Releases，需 Node.js 24+）**：
  - [⬇ macOS Apple Silicon 原生无头包（含原生渲染与 6 格式导出）](https://github.com/Ne1ther/EquationLab/releases/download/v0.9.4/equation-lab-headless-0.9.4-darwin-arm64.tar.gz)
  - [⬇ 跨平台便携无头包（Linux / Windows / CI 检查与批改）](https://github.com/Ne1ther/EquationLab/releases/download/v0.9.4/equation-lab-headless-0.9.4-portable.tar.gz)

```sh
# 1. 下载并解压 macOS 原生无头包（跨平台请换成 portable.tar.gz）
mkdir -p ~/.local/share/equationlab ~/.local/bin
curl -fsSL https://github.com/Ne1ther/EquationLab/releases/download/v0.9.4/equation-lab-headless-0.9.4-darwin-arm64.tar.gz \
  | tar -xz --strip-components=1 -C ~/.local/share/equationlab
ln -sf ~/.local/share/equationlab/bin/equationlab ~/.local/bin/equationlab

# 2. 自检、按 MathType 原版预设创建/排版文档、管理本地字体，或启动 stdio MCP Server
equationlab doctor
equationlab inspect paper.docx --summary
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

- **兼容性边界**：支持常见原版 MathType 公式与旧版编号、交叉引用；遇到暂不能完整保留排版属性的公式会自动设为只读并保留原始数据，避免静默改坏；批量预检也会逐项列出跳过原因。详见 [功能与格式说明](docs/features.md)。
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
