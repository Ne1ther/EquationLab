# 打包

版本与运行时配置在 `packaging/release.json`。先执行 `npm ci`，使用现有脚本构建：

```sh
EQUATIONLAB_NATIVE_WORD_ARTIFACTS_DIR="/path/to/accepted-native-artifacts" \
EQUATIONLAB_NATIVE_PPT_ARTIFACTS_DIR="/path/to/accepted-ppt-artifacts" \
EQUATIONLAB_UPDATE_PRIVATE_KEY="$PWD/.local/update-signing/ed25519-private.pem" \
./scripts/package_release.sh --app-only --output dist/0.9.4-build131
```

版本和构建号默认读取配置；输出目录须为空。如果已经保留了该构建的产物，请给新构建指定另一个空目录。本地功能迭代用 `./scripts/build_and_run.sh --word-test run`，不运行安装器。

上述原生组件目录需要按后文流程预先准备好，不能直接拿旧版模板替代。参数 `--app-only` 会跳过 ZIP 和 DMG 的生成；只要提供了有效的原生组件，仍会完整输出 PKG 安装包与已签名的更新清单。

安装包自带 App、独立 Node 运行时、生产依赖、字体、预览资源、Word 模板及辅助组件。运行资源从 App 自身的位置查找，用户不必配置开发环境。

Word 模板在真实 Word 中编译、保存，并通过冷启动加载检查。当前标准模块为 `AutoExec`、`EquationLabEntryPoints`、`EquationLabDynamicStartupLoader`、`EquationLabDocumentContext` 和 `EquationLabRibbon`，另有 `EquationLabWordEvents` 类和模板自带的 `ThisDocument`。启动入口只有 `AutoExec.Main`；目录中的旧 `EquationLabStartupLoader.bas` 是固定路径探针，不导入当前模板。

`word-native-installer/artifacts.mjs` 按模板、源码、原生组件和验收记录的哈希冻结产物。VBA 导入文件使用 CRLF 行尾；发布时核对实际保存的七个模块，并重开 Word 验证入口和文档事件。冻结前还须确认 Equation Lab 顶栏和永久打开面板按钮可见，在验收记录中填写 `ribbonVerified: true`。验收源码只收录模板实际包含的模块。

安装器从 Word 设置中检测 Startup 目录，只管理本产品登记过的文件。安装前检查 Word 与 App 是否已退出。安装完成后，还要分别核对用户安装记录、后台服务和新 Word 进程的加载记录。

0.9.4（build 131）的 [Release](https://github.com/Ne1ther/EquationLab/releases/tag/v0.9.4) 包含安装包、Apple Silicon 原生无头包、跨平台便携无头包、`EquationLab-update.json` 和 `SHA256SUMS.txt`。两个无头包分别用 `./scripts/package_headless.sh --output <空目录>` 和 `./scripts/package_headless.sh --portable --output <另一空目录>` 构建。独立包需要外部 Node.js 20 或更高版本。演示视频作为单独附件上传。

更新密钥只保存在本地，公共验证密钥在 `updater/UpdateTrust.swift`；不要把私钥放进 Git 或 App。

如需导出源码包，可运行 `node packaging/export-source.mjs --review --output dist/source-review`（目标输出目录必须事先不存在）。主仓库只保留源码、文档与演示材料，正式安装包统一发布到 GitHub Releases。

只从构建清单复制运行所需的源码、依赖和资源。`evidence/`、`research/`、`.local/` 和 `output/` 里的私有文档、测试副本、截图和记录不进入安装包或源码导出。发布前检查包内清单与待提交文件，不上传个人文档或本地路径。App 使用 ad-hoc 代码签名，未经过 Apple 公证；更新清单使用 Ed25519 签名。
