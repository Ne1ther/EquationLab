# 安装与使用

**[下载 Equation Lab v0.9.4（build 131）](https://github.com/Ne1ther/EquationLab/releases/download/v0.9.4/Equation-Lab-0.9.4.pkg)** · [SHA256SUMS.txt](https://github.com/Ne1ther/EquationLab/releases/download/v0.9.4/SHA256SUMS.txt)

适用 M 系列 Mac、macOS 14 及以上；Word 联动需要桌面版 Word for Mac（可选 PowerPoint 联动需要桌面版 PowerPoint for Mac）。App、插件、开源字体和运行时已打包在一起，不用另外安装开发工具。

此安装包中的 App 使用 ad-hoc 签名，未经过 Apple 公证；macOS 可能提示无法验证开发者。请从本项目的 GitHub Releases 获取安装包，并先核对同一版本提供的 SHA256SUMS。

1. 保存文档，退出 Word 和 Equation Lab。
2. 双击安装包，按 macOS 安装器提示完成安装。
3. 打开 Equation Lab；如果提示访问 Office 文件夹，按提示授权，再点击“安装 / 更新 Word 插件”。
4. 重新打开 **Word**，新建或打开文档，点击顶部的 **Equation Lab**。

## 可选：PowerPoint for Mac 插件（默认不安装）

正式安装包默认**不会**安装 PowerPoint 插件。如果你也需要在桌面版 PowerPoint for Mac 里编辑或插入原生 MathType 公式：

1. 先保存演示文稿并完全退出 **PowerPoint**。
2. 打开 **Equation Lab** 右上角的 **Office 插件** 面板，阅读 PowerPoint 卡片中的权限与风险说明后，点击 **安装 / 更新 PowerPoint 插件…** 并确认。
3. 安装会先把加载项与原生桥接放入用户 Startup 目录，再按需请求一次 macOS 管理员授权把 `EquationLab.reg` 写入 `/Library/Application Support/Microsoft/Registries/com.microsoft.PowerPoint/`（用于顶栏新建公式；若取消授权，仍可双击编辑已有公式）。
4. 重新打开 PowerPoint，打开 `.pptx` 即可在左侧自动发现并浏览全幻灯片公式，或双击幻灯片中的公式原地编辑。不需要时可随时在同一面板一键 **移除…**（同步清理用户组件与 `EquationLab.reg`）。

> 注意：PowerPoint 插件注册的是 `Equation.DSMT4` 类标识，若本机同时安装了 MathType 或 MathCapture 的 PowerPoint 插件可能存在冲突；仅需 Word 时无需安装。

## 本地自备字体（可选）

默认就能编辑和导出公式。Equation Lab 不附带或分发商业字体。如果你有相应授权，可以导入自己的字体，让积分号、括号等字形更接近 Windows 上的原稿。

1. 在有相应字体授权的 Windows 电脑上打开 `C:\Windows\Fonts\`。
2. 将 `symbol.ttf`、`mtextra.ttf` 和需要的 `euclid*.ttf` 复制到 Mac。
3. 在右侧 **样式 → 字体与样式 → 本地自备字体** 点 **导入字体文件…**，选中这些文件。打开 **启用本地自备字体**，分别查看 Symbol (Windows)、MT Extra 和 Euclid 系列的识别状态。

App 将副本放在 `~/Library/Application Support/Equation Lab/UserFonts/`。只有渲染子进程会加载这些副本，macOS 字体册和其他应用的字体保持原样。导入或切换开关时，App 会即时重载字体并通知 Word 桥接服务刷新，无需重启。关闭开关会保留文件，点 **清空…** 并确认才会删除这里的字体副本。

## AI 与 Agent 接入中心

在工具栏点 **AI → 打开接入中心…**，按需要选择功能。

- **命令行**　在 **无头 CLI 与 MCP** 点 **安装 CLI**，App 会创建 `~/.local/bin/equationlab`。点 **复制自检命令**，在终端运行。若提示设置 PATH，按面板说明操作后重新打开终端。
- **MCP**　在同一卡片选择客户端，点 **复制配置**。在客户端添加配置并重新连接，用 `equationlab_doctor` 检查连接。
- **Skill**　点 **安装共享 Skill** 将说明放到 `~/.agents/skills/equation-lab`，也可从对应客户端卡片安装或链接。在新会话里试试“请用 equation-lab 检查这份 Word 的公式、编号和交叉引用”。[各客户端设置](../skills/equation-lab/references/installing.md)

## 单独下载无头 CLI

只处理已保存的文件时，可直接使用独立包，无需安装桌面版或打开 Word。两种独立包都需要 **Node.js 20 或更高版本**。已用接入中心安装 CLI 的用户可直接使用 App 自带的运行时。

- [Apple Silicon Mac 原生包](https://github.com/Ne1ther/EquationLab/releases/download/v0.9.4/equation-lab-headless-0.9.4-darwin-arm64.tar.gz) 使用 macOS 原生渲染器，支持本地字体。
- [跨平台便携包](https://github.com/Ne1ther/EquationLab/releases/download/v0.9.4/equation-lab-headless-0.9.4-portable.tar.gz) 适合 Linux、Windows 或持续集成环境。便携渲染器的字形和间距可能与 Mac 原生版有差异。

解压后保留完整目录。在包的根目录运行 `./bin/equationlab doctor`，Windows 下运行 `node .\bin\equationlab doctor`。查看 `version`、`engineReady` 和 `renderer`，再按[命令行示例](document-tools.md#无头-cli)操作。若未将 `bin` 加入 PATH，请用上述启动路径替换示例中的 `equationlab`。

## 开始编辑

双击 Word 中的 MathType 公式，进入独立编辑窗口。左侧浏览和搜索文档公式，右侧调整样式、排版和编号。改好后点“更新公式”，保存回 Word 中的原位置。

要添加公式，在左侧顶部选择 Word 文档，再点底部“插入到 Word”，选择行内、居中、右侧编号或左侧编号。也可以从 Word 的 Equation Lab 功能区开始插入。写好后点“完成并插入”，App 会显示 Word 的保存结果；点“取消”返回原文档。

正在编辑已有公式时，新公式插在它所在段落之后；独立草稿使用所选文档在 Word 中的空光标位置。**文件 → 新建独立草稿**和**打开文件副本…**可用于单独写公式或编辑文件副本。

如需在切换公式或返回 Word 时确认未保存的修改，可在 **文档 → 编辑提醒** 开启 **草稿与未保存提醒**，默认关闭。开启后，若有可恢复的草稿，点编辑区上方的「恢复」即可继续。[草稿恢复说明](draft-recovery.md)

左侧文件名菜单列出 Word 打开的文档，并区分同名文件。菜单刷新更新文档列表；公式区刷新重新读取当前文档公式。支持的长文档可先显示可点选的公式目录，编号、内容和缩略图随后载入。

## 编号和引用

在 Word 正文中选中一个公式对象，点功能区的“右侧编号”或“左侧编号”，给它添加编号或移动编号位置。这项操作用于每段一个公式的普通正文段落；“独立编号”会在公式右侧添加编号。

在 App 的 **文档 → 位置与编号** 中调整编号格式、章和节，点“更新公式”应用到当前公式；新公式在“完成并插入”时采用这些设置。格式也会用于后续新增编号。修改章或节会从当前公式重新起号，后面的公式沿用该设置，直到下一处章／节标记。

如果文档仍采用旧 Equation Lab 编号，首次保存编号格式前会提示确认将全文编号字段转换为共享 MathType 编号。取消后可继续编辑编号草稿。

旧 MathType 公式的编号通过 Word 功能区调整。插入、删除或移动公式后，点“更新编号”重算公式序号和交叉引用。它也会更新旧 MathType 的 MTEqn、MTChap、MTSec 和 MTPlaceRef 中的相关字段。点“插入引用”后，可以在列表中搜索编号和附近文字，再选择目标。

## 检查和批量整理

在右侧 **文档 → 文档检查与批量处理** 中，可检查编号和引用，把当前公式的字体、字号、间距应用到文档副本，或按范围整理 Equation Lab 编号格式。

先查看预检结果，再点“另存应用后的副本…”。这些工具生成新文件。保存后在 Word 中打开副本，检查排版，再点“更新编号”刷新序号和引用。[详细用法](document-tools.md)

预检期间可以继续输入和更新公式预览。无法安全处理的字体编码会被跳过；Word 保存后的部分文档包含额外隐藏图形时，编号预检也可能跳过公式。请查看逐项原因，跳过不表示已经修改。

## Word 里没有显示 Equation Lab

先完全退出 Word。在 Equation Lab 的 **Office 插件**窗口中安装或修复插件，再重新打开 Word。程序会检测 Word 和它的实际 Startup 位置；如果移动过 Word 或更改过启动目录，重新修复一次。

如果系统要求选择 Office 文件夹，按窗口提示选择。安装前需要关闭 Word，窗口也会提示仍在运行的程序。

该面板还提供连接检查和“复制连接诊断”。诊断列出版本、组件状态、本地服务和最近操作阶段，便于随问题描述一起提供。

### 看得到功能区，但提示原生组件未连接

`Word native component is not connected.` 表示功能区宏已执行，但本机原生组件尚未成功加载或注册。功能区显示出来不等于全部组件已连接；仅凭这句话不能确定是组件缺失、加载失败还是环境不兼容。

先保存文档并完全退出 Word，从 App 的 **Office 插件**面板安装／更新配套插件，再重开 Word。旧的 30 公式演示是普通 DOCX，不携带插件代码，无需因为这条提示重新生成演示文件。仍失败时提供 App、Word 版本、Mac 芯片及连接诊断，便于继续定位。

## 更新

默认每天检查一次，有新版时在工具栏显示更新按钮。在 **Equation Lab → 检查更新…** 中可随时手动检查、设置自动下载；下载完成后选择合适的时间安装。

安装包同时更新 App 和 Word 插件。保存文档并退出两个程序，安装完成后重新打开 Word，即可加载新组件。

## 安装报错

退出 Word 和 Equation Lab 后重试。仍失败时，请在安装器的 **窗口 → 安装器日志 → 显示所有日志** 中保存日志，在 [issue](https://github.com/Ne1ther/EquationLab/issues) 附上安装包名称、Mac 芯片、macOS 和 Word 版本。

已有反馈的定位和修复进度见[问题处理记录](issue-status.md)，其中注明了哪些修复已经发布。

---

# Installation and use

**[Download Equation Lab v0.9.4 (build 131)](https://github.com/Ne1ther/EquationLab/releases/download/v0.9.4/Equation-Lab-0.9.4.pkg)** · [SHA256SUMS.txt](https://github.com/Ne1ther/EquationLab/releases/download/v0.9.4/SHA256SUMS.txt)

Use an Apple Silicon Mac with macOS 14 or later. Word integration requires desktop Word for Mac (optional PowerPoint integration requires desktop PowerPoint for Mac). The package includes the app, plugin, open-source fonts, and runtime.

The app uses ad-hoc signing and has not been notarized by Apple, so macOS may report that it cannot verify the developer. Download the package from this project's GitHub Releases and check it against the matching SHA256SUMS first.

1. Save your documents and quit Word and Equation Lab.
2. Open the package and follow the macOS Installer.
3. Open Equation Lab. If prompted for Office folder access, grant it and choose **Install / Update Word plugin**.
4. Reopen Word, create or open a document, and choose the **Equation Lab** ribbon.

## Optional: PowerPoint for Mac plugin (not installed by default)

The main installer does **not** install the PowerPoint plugin by default. If you also want to edit or insert native MathType equations in desktop PowerPoint for Mac:

1. Save your presentations and quit **PowerPoint** completely.
2. Open the **Office Plugins** panel from the top-right toolbar in **Equation Lab**, review the permissions and risks shown on the PowerPoint card, and click **Install / Update PowerPoint add-in…**.
3. The installer places the add-in and native bridge in your user Startup folder, then prompts once for macOS administrator authorization to install `EquationLab.reg` under `/Library/Application Support/Microsoft/Registries/com.microsoft.PowerPoint/` (required for inserting new equations from the ribbon; cancelling authorization still leaves double-click editing working).
4. Reopen PowerPoint to browse equations across open `.pptx` slides in the sidebar or double-click equations in place. Click **Remove…** in the same panel at any time to remove both user files and `EquationLab.reg`.

> Note: The PowerPoint plugin registers the `Equation.DSMT4` class and may conflict if another MathType or MathCapture PowerPoint add-in is installed. Skip it if you only use Word.

## Local Fonts (optional)

You can edit and export equations with the bundled fonts. Equation Lab does not distribute commercial fonts. If your license allows it, you can import your own fonts to match integral signs, brackets, and other glyphs more closely to a Windows original.

1. On your licensed Windows PC, open `C:\Windows\Fonts\`.
2. Copy `symbol.ttf`, `mtextra.ttf`, and any optional `euclid*.ttf` files to your Mac.
3. Choose **Style → Font and style → Local Fonts → Import Font Files…** and select the files. Turn on **Enable local fonts** and check the status of Symbol (Windows), MT Extra, and the Euclid family.

Only the renderer subprocess loads the copies in `~/Library/Application Support/Equation Lab/UserFonts/`. Font Book and other apps keep their existing fonts. Importing files or changing the switch reloads fonts immediately and notifies the Word bridge. Turning the switch off keeps the files. Confirming **Clear…** deletes only the local copies.

## AI & Agent Integrations

Choose **AI → Set Up Integrations…** in the toolbar.

- **CLI** — Choose **Install CLI** under **Headless CLI & MCP** to create `~/.local/bin/equationlab`. Click **Copy doctor command** and run it in Terminal. If prompted, follow the PATH instructions and open a new terminal.
- **MCP** — Select your client on the same card and click **Copy MCP**. Add the configuration to the client, reconnect, and call `equationlab_doctor`.
- **Skill** — Choose **Install shared Skill** to install it at `~/.agents/skills/equation-lab`, or install or link it from your client's card. In a new session, try “Use equation-lab to check equations, numbers, and cross-references in this Word file.” [Client setup](../skills/equation-lab/references/installing.md)

## Standalone headless CLI

To work with saved files without installing the app or opening Word, choose a standalone archive. Both require **Node.js 20 or later**. The CLI installed through the app uses the bundled runtime.

- [Apple Silicon Mac](https://github.com/Ne1ther/EquationLab/releases/download/v0.9.4/equation-lab-headless-0.9.4-darwin-arm64.tar.gz) uses the native macOS renderer and supports local fonts.
- [Portable](https://github.com/Ne1ther/EquationLab/releases/download/v0.9.4/equation-lab-headless-0.9.4-portable.tar.gz) works on Linux, Windows, and CI systems. Glyphs and spacing may differ from the native Mac renderer.

Keep the extracted directory intact. From its root, run `./bin/equationlab doctor` or, on Windows, `node .\bin\equationlab doctor`. Check `version`, `engineReady`, and `renderer`. Use this launcher in the [CLI examples](document-tools.md#headless-cli) if you haven't added `bin` to PATH.

## Start editing

Double-click a MathType equation in Word to open the editor window. Browse and search equations on the left, and adjust style, layout, and numbering on the right. Choose Update equation to save back in place.

To add an equation, choose a Word document at the top of the sidebar and use Insert into Word at the bottom. Pick inline, centered, right-numbered, or left-numbered placement. You can also start from the Word ribbon. Choose Finish and insert when ready; the app displays Word’s save result. Cancel returns to the original document.

While editing an existing equation, insertion goes after its paragraph. A standalone draft uses the selected document’s empty Word cursor. **File → New standalone draft** and **Open a file copy…** let you write independently or edit a file copy.

To confirm unsaved edits when switching equations or returning to Word, turn on **Unsaved draft prompts** under **Document → Draft prompts**. This is off by default. With prompts enabled, choose **Restore** above the editor when a previous draft is available. [Draft recovery](draft-recovery.md)

The filename menu lists open Word documents and distinguishes matching names. The menu refresh updates the document list; the formula-area refresh reloads the current document’s equations. Supported long documents can show a selectable equation directory first, then fill in numbers and formula text. Thumbnails load as you browse.

## Numbering and references

Select an equation object in Word and choose Right Number or Left Number to add a number or move it to that side. This action is for plain body paragraphs containing one equation each. Independent Number adds a right-side number.

Under **Document → Placement & numbering** in the app, adjust the number format, chapter, and section, then choose Update equation. New equations use these settings at Finish and insert. The format also becomes the default for later numbered insertions. Changing the chapter or section restarts numbering at the current equation; later equations follow it until the next chapter/section marker.

If a document still uses legacy Equation Lab numbering, the app asks for confirmation before the first format save converts its numbering fields to shared MathType numbering. Cancel to keep editing the numbering draft.

Use the Word ribbon to adjust legacy MathType numbering. After inserting, deleting, or moving equations, choose Update Numbers to recalculate equation sequences and cross-references. This also updates legacy MTEqn, MTChap, MTSec, and related fields inside MTPlaceRef. Insert Reference opens a list you can search by number or nearby text.

## Check and organize a document

Under **Document → Document checks and batch tools**, check numbering and references, apply the current equation’s fonts, sizes, and spacing to a document copy, or choose a scope for Equation Lab number-format changes.

Review the preview, then choose Save changed copy. These tools create a new file. Open that copy in Word, check its layout, and update numbering and references to use the changes. [Read the full guide](document-tools.md)

You can keep typing and updating the equation preview during preflight. Unsupported font encodings are skipped when they cannot be handled safely. Numbering preflight may also skip equations in Word-saved documents that contain extra hidden shapes. Review each reason; skipped equations have not been changed.

## If the ribbon is missing

Quit Word completely. Install or repair the plugin from Equation Lab’s **Office plugin** window, then reopen Word. The app detects Word and its Startup folder. Run repair again if you moved Word or changed its startup location.

If prompted to choose an Office folder, follow the window’s instructions. The panel also provides a connection check and Copy connection diagnostics, which lists versions, component status, local service status, and recent operation stages for a problem report.

### The ribbon appears, but the native component is not connected

`Word native component is not connected.` means the ribbon macro ran, but the local native component has not loaded and registered successfully. A visible ribbon alone does not establish a working connection. This message does not identify whether the component is missing, failed to load, or is incompatible with the environment.

Save your documents and quit Word completely. Install or update the matching plugin from the app’s **Office plugin** panel, then reopen Word. The 30-equation demo is an ordinary DOCX and contains no plugin code; this message does not require regenerating that document. If it persists, provide the app and Word versions, Mac chip, and connection diagnostics.

## Updates

The app checks daily by default and shows an update button for a newer version. Use **Equation Lab → Check for updates…** to check manually or set up automatic downloads. Install at a convenient time once the download finishes.

The installer updates both the app and Word plugin. Save your documents and quit both programs before installing, then reopen Word to load the new components.

## Installation errors

Quit Word and Equation Lab and retry. If installation still fails, save the log from **Installer → Window → Installer Log → Show All Logs**. Attach it to an [issue](https://github.com/Ne1ther/EquationLab/issues) with the package name, Mac chip, macOS version, and Word version.

See the [issue status](issue-status.md) for findings, fixes and their release status.
