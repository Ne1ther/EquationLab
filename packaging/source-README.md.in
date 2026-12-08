<p align="center">
  <img src="design/equation-lab-icons/v6/png/e2-lab-cream-optical-1024.png" width="104" height="104" alt="Equation Lab">
</p>

<h1 align="center">Equation Lab</h1>

<p align="center">
  在 Apple Silicon Mac 的 Word（以及可选 PowerPoint）里，把原来的 MathType 公式接着写下去。
</p>

<p align="center">
  <a href="https://github.com/Ne1ther/EquationLab/releases/tag/v0.8.3"><img src="https://img.shields.io/github/v/release/Ne1ther/EquationLab?label=Release&style=flat-square&color=2d6cdf" alt="Latest Release"></a>
  <img src="https://img.shields.io/badge/macOS-14%2B%20%C2%B7%20Apple%20Silicon-2f3437?style=flat-square" alt="macOS 14+ Apple Silicon">
  <img src="https://img.shields.io/badge/Office-Word%20%2B%20Optional%20PowerPoint-1f6feb?style=flat-square" alt="Word and optional PowerPoint for Mac">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-555555?style=flat-square" alt="MIT License"></a>
</p>

<p align="center">
  <a href="https://github.com/Ne1ther/EquationLab/releases/download/v0.8.3/Equation-Lab-0.8.3.pkg"><strong>⬇ 下载 v0.8.3 安装包（build 121）</strong></a>
  &nbsp;·&nbsp;
  <a href="https://github.com/Ne1ther/EquationLab/releases/download/v0.7.4/EquationLab-0.7.4-demo-zh.mp4">▶ 29 秒演示</a>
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
  <img src="docs/preview/workbench-0.8.2.png" alt="Equation Lab 0.8.2 深色模式工作台，显示新版双色组件库图标、智能深炭底排版预览、三态外观切换与 30 公式实时侧栏" width="100%">
</p>

> [!NOTE]
> 适用 **Apple Silicon（M 系列）Mac，macOS 14 及以上**，联动需要**桌面版 Word / PowerPoint for Mac**。安装包内置 App、Word 插件、可选 PowerPoint 插件、字体与运行时，无需另装 MathType。**默认安装包只装 App 和 Word 插件，PowerPoint 插件需在 App 内确认权限与风险后按需开启。**

---

## 一眼看懂：它能做什么

做这个项目，是因为在 M 系列 Mac 的 Word 里没办法直接接着改以前用 MathType 写的论文公式。现在在 Word 里双击公式就能打开编辑器，改完直接写回原位置；也可以单独打开 App，用模板或 LaTeX 写公式并导出。

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>Word 原地编辑 &amp; 可选 PowerPoint 插件</strong><br><br>
      在 Word 顶部 <strong>Equation Lab</strong> 功能区插入行内、居中或左右编号公式，或直接<strong>双击已有 MathType 公式</strong>写回原位；内置开源 STIX Two Math 直立光学大号积分号与可拉伸定界符，分式、根式、基线与边界留白进一步贴齐 Windows MathType 7.8，支持跟随系统 / 浅色 / 深色三态外观与预览深炭底智能暗墨适配，并加固了文档自动发现、单公式重绑全文列表与写回失败状态回报。也可在 <strong>Office 插件</strong> 面板按需安装可选 <strong>PowerPoint 插件</strong>，支持深色幻灯片透明公式、按文稿实例与 <code>SlideID</code> 抗重排定位、全幻灯片公式目录、双击编辑与顶栏新建。<br><br>
      <a href="docs/features.md">编辑与样式说明</a> · <a href="docs/draft-recovery.md">草稿恢复说明</a>
    </td>
    <td width="50%" valign="top">
      <strong>编号、章节与交叉引用</strong><br><br>
      在右侧 <strong>文档 → Word 编排</strong> 设置章、节与编号格式；在 Word 中可随时为单条公式补加或切换<strong>左侧 / 右侧编号</strong>，正文里按编号或附近文字搜索插入交叉引用。增删公式后点<strong>更新编号</strong>即可全文重算，同时兼容 Equation Lab 与旧版 MathType 编号；首次转换旧版 Equation Lab 编号字段前会提示确认。
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <strong>文档预检与批量整理</strong><br><br>
      打开右侧 <strong>文档 → 文档检查与批量处理</strong>，一次排查全文编号、断开引用、锁定字段与混用格式；把当前公式的字体、字号、间距或编号格式按范围批量应用，或存为文档样式预设。先看逐项预检结果，再<strong>另存 Word 副本</strong>，在 Word 打开副本点<strong>更新编号</strong>即可重算。<br><br>
      <a href="docs/document-tools.md">文档工具详细用法</a>
    </td>
    <td width="50%" valign="top">
      <strong>本地 AI Skill 批处理文档</strong><br><br>
      从工具栏 <strong>AI → 安装或导出 Skill…</strong> 一键安装到共享目录 <code>~/.agents/skills/equation-lab</code>，顶部 <code>AI</code> 按钮也会自动检测 Skill 更新并支持一键原地同步。在 Codex、Claude Code、Antigravity、DeepSeek Harness、WorkBuddy 等客户端里，可对已保存的 <code>.docx</code> 盘点公式、核对编号引用、用单进程快速批量改样式或对长文档做摘要与筛选，也支持用 <code>inspect-pptx</code> 盘点 PPT 里的公式。<br><br>
      <a href="skills/equation-lab/SKILL.md">Skill 说明</a> · <a href="skills/equation-lab/references/installing.md">客户端配置</a>
    </td>
  </tr>
</table>

---

## 排版效果实拍对比（Word 原生公式 vs 原版 MathType vs Equation Lab）

<p align="center">
  <a href="docs/preview/word-comparison-0.8.3.png"><img src="docs/preview/word-comparison-0.8.3.png" alt="同文档 12 pt 真机三方对比：Word 原生公式 OMML (Cambria Math) vs Windows 原版 MathType 7.8 (WMF+OLE) vs Equation Lab v0.8.3" width="100%"></a><br>
  <sub>同文档 12 pt 实拍（Word 原生 PDF 300 DPI）：左为 Word 原生公式（OMML · Cambria Math），中为 Windows 原版 MathType 7.8（WMF+OLE），右为 Equation Lab v0.8.3</sub>
</p>

- Word 自带公式走 **Cambria Math**，字重更粗、偏现代风格；原版 MathType 与 Equation Lab 遵循传统论文常见的 **Times New Roman + Symbol / STIX Two Math** 比例，底层写入的都是标准 `Equation.DSMT4` 原生对象，发给 Windows MathType 双击即可接着改。
- 说实话，Equation Lab 在细微间距和渲染机制上与原版 MathType 仍有差别，并不是逐像素完全等价；另外 Word for Mac 本地「另存为 PDF」会对 OLE 对象做光栅化，如果终稿需要纯矢量 PDF，建议改用微软云端导出或在 Windows Word 里导出。

---

## 界面与演示

<p align="center">
  <a href="docs/preview/workbench-light-0.8.2.png"><img src="docs/preview/workbench-light-0.8.2.png" alt="Equation Lab 0.8.2 浅色模式工作台" width="100%"></a><br>
  <sub><strong>浅色模式工作台</strong> · 支持跟随系统 / 浅色 / 深色三态外观，排版预览支持浅底与深炭底智能暗墨适配</sub>
</p>

<table>
  <tr>
    <td width="50%" valign="top" align="center">
      <a href="docs/preview/word-ribbon-0.7.4.png"><img src="docs/preview/word-ribbon-0.7.4.png" alt="Equation Lab 在 Word for Mac 中的功能区" width="100%"></a><br>
      <sub><strong>Word for Mac 功能区</strong> · 插入公式、左右编号、交叉引用与一键更新编号</sub>
    </td>
    <td width="50%" valign="top" align="center">
      <a href="https://github.com/Ne1ther/EquationLab/releases/download/v0.7.4/EquationLab-0.7.4-demo-zh.mp4"><img src="docs/preview/demo-0.7.4.jpg" alt="观看 29 秒实操演示" width="100%"></a><br>
      <sub><strong>29 秒实操演示（1080p）</strong> · 点击观看从 Word 打开、修改并写回公式的全过程</sub>
    </td>
  </tr>
</table>

<p align="center">
  <a href="docs/preview/README.md">查看更多实际截图（深浅色工作台、实拍对比、模板库、字母库、30 公式样稿）→</a>
</p>

---

## 快速上手

1. 保存正在写的文档，完全退出 **Word** 和 **Equation Lab**。
2. 从 [GitHub Releases](https://github.com/Ne1ther/EquationLab/releases) 下载 `Equation-Lab-0.8.3.pkg`（可对照同版本 `SHA256SUMS.txt` 核对校验和）并双击安装。
3. 先打开 **Equation Lab**，按提示授予 Office 文件夹访问权限并完成 **安装 / 更新 Word 插件**。
4. 重新打开 **Word**，顶部即出现 **Equation Lab** 功能区，可直接插入或双击编辑已有 MathType 公式。如需搭配 **PowerPoint**，可在右上角 **Office 插件** 面板阅读权限与风险说明后按需单独开启（详见 [安装与排查](docs/install.md)）。

> [!TIP]
> **拿一份现成文档直接试**：**[下载 30 公式 Word 示例（DOCX）](docs/examples/equation-lab-30-formulas.docx)** · [查看 PDF 预览](docs/examples/equation-lab-30-formulas.pdf)。内含根式、求和、积分、矩阵、编号与交叉引用，打开 Word 即可体验双击编辑、更新编号与批量整理。

---

## 搭配本地 AI Skill 使用

在 App 工具栏打开 **AI → 安装或导出 Skill…**，点击 **安装共享 Skill** 安装到 `~/.agents/skills/equation-lab`；以后升级 App 时，顶部 `AI` 按钮会自动检测本机 Skill 是否过期，出现蓝点提示后可在气泡内一键原地同步。支持处理**已保存的 `.docx` 文件**（含单进程快速批量排版、`inspect --summary/--offset/--limit/--errors-only` 长文档摘要与筛选）并另存新副本，也支持通过 `inspect-pptx` 盘点 `.pptx` 演示文稿中的公式；在 Word 光标处插入或编辑未保存文档，直接用 Word 插件即可。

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
请用 equation-lab 检查 /path/to/paper.docx 的公式、编号和交叉引用，把全部公式字号统一成 12 pt，结果另存为新副本。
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
