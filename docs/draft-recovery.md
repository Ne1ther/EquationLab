# 恢复未保存的公式草稿

Equation Lab 0.9.6（build 133）会在本机备份草稿。**文档 → 编辑提醒 → 草稿与未保存提醒** 默认关闭。想在切换公式或返回 Word 前收到提醒，可以打开这个开关。

编辑公式时，App 会在停下输入后把草稿存到本机。除了公式内容，还会保存字体、字号、标尺和编号设置。“保留结构 · 替换字符”模式也会保留原生基底和替换内容。中文组字期间不会读取或改写输入框。

打开提醒后，如果有可恢复的草稿，编辑区上方会显示「有上次草稿」。点「恢复」就能继续独立编辑、导出 Word 文件，或重新选择 Word 文档和插入位置。

如果上次写回 Word 没有收到确认，即使关闭了提醒，也可能看到恢复入口。先核对原文档，避免重复插入。恢复草稿本身不会再次提交公式，也不会恢复旧的 Word 编辑会话。

点「忽略」会删除这份旧草稿。草稿只存于本机的 `~/Library/Application Support/Equation Lab/drafts/`，保留最近 10 份记录，14 天后清理过期记录。它们不进入项目仓库，也不会自动上传。

---

# Recover an unsaved equation draft

Equation Lab 0.9.6 (build 133) backs up drafts locally. **Document → Draft prompts → Unsaved draft prompts** is off by default. Turn it on for reminders before switching equations or returning to Word.

After you pause typing, the app saves a local draft with its content, fonts, sizes, ruler and numbering settings. Character-only editing also retains the original native structure and replacements. Backup waits until input-method composition ends.

With prompts on, **Previous draft** appears above the editor when a draft is available. Choose **Restore** to keep editing it independently, export it or select a Word destination again.

If Word did not confirm the previous save, recovery can appear even with prompts off. Check the original document before inserting again. Recovery does not repeat the submission or revive the old Word session.

Use **Dismiss** to remove a recovery copy. Drafts stay on this Mac in `~/Library/Application Support/Equation Lab/drafts/`. The app keeps up to 10 recent records and removes expired records after 14 days. They are not added to the repository or uploaded automatically.
