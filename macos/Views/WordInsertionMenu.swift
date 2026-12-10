import SwiftUI

/// The same Word-owned insertion session is used by this menu and the Ribbon.
struct WordInsertionMenu: View {
    let bridge: DesktopBridge
    @ObservedObject private var store: SidebarRenderStore

    init(bridge: DesktopBridge) {
        self.bridge = bridge
        _store = ObservedObject(wrappedValue: bridge.sidebarStore)
    }

    private var snapshot: SidebarRenderSnapshot { store.snapshot }
    private func t(_ source: String) -> String { snapshot.language.text(source) }
    private var isPowerPointSession: Bool {
        snapshot.wordSessionActive && snapshot.activeNativeHost == "powerpoint"
    }
    var body: some View {
        Menu {
            Text(t(snapshot.wordSessionActive && !isPowerPointSession ? "在当前公式所在段落后插入" : "在所选文档的 Word 光标处插入"))
            Button(t("行内公式")) { bridge.invoke("nativeInsertWord", argument: "inline") }
            Button(t("居中公式")) { bridge.invoke("nativeInsertWord", argument: "display") }
            Button(t("右侧编号公式")) { bridge.invoke("nativeInsertWord", argument: "numbered-right") }
            Button(t("左侧编号公式")) { bridge.invoke("nativeInsertWord", argument: "numbered-left") }
        } label: {
            Label(t("插入到 Word"), systemImage: "plus.circle")
                .frame(maxWidth: .infinity)
        }
        .disabled(isPowerPointSession || !snapshot.wordAppInsertionSupported || !snapshot.openWordDocuments.contains(where: { $0.identity == snapshot.wordDocumentIdentity && !$0.readOnly }) || snapshot.busy || snapshot.wordOutcomeUnknown || snapshot.wordSessionIsInsertion || snapshot.wordDocumentUnavailable)
        .help(isPowerPointSession
            ? (snapshot.language.usesEnglish
                ? "Currently editing a PowerPoint equation. Finish or cancel to insert into Word."
                : "当前正在编辑 PowerPoint 公式；完成或取消后可插入到 Word。")
            : t(!snapshot.wordWorkspaceConnected ? "请先打开 Word 文档，并确认 Word 插件已连接。" : !snapshot.wordAppInsertionSupported ? "请更新 Word 插件并重新打开 Word，再从 App 插入。" : "先选择目标文档，再选择公式位置。编号默认使用该文档的设置。"))
    }
}
