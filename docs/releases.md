# 版本记录

## 0.9.7 · build134

- **刷新、切公式与主线程性能全面提速，搭配克制原生动效**。
  - **原位增量刷新与跨路径快照复用**：同文档刷新保留已有目录并按原生字节摘要复用缩略图，2,000 行单行变动跨桥负载从 `16.99 MB` 降至 `519 B`、耗时降 **75.8%**（`27.27 ms → 6.61 ms`），插入回执后列表刷新降 **76.6%**；首次跨行 `editPreview` 复用双摘要校验的私有快照，消除重复 ZIP 解析，耗时从 `16.443 ms` 降至 `0.309 ms`（**-98.1%**）。
  - **后台准备与输入隔离**：JSON 解析、行索引与图片摘要迁至串行后台队列，2,000 行重置主线程模型提交从 `6.821 ms` 降至 `0.016 ms`（**-99.8%**），12 张 PNG 增量主线程提交降 **85.4%**、冷解码降 **45.3%**；1,000 输入帧提速 **28.2%**，2,000 行编号刷新提速 **31.1%**，原有打字零重绘隔离保持 0 发布。
  - **流畅动效（全部适配系统「减少动态效果」）**：侧栏空列表延迟 300 ms 显示柔和骨架占位（与成图等高）、选中与缩略图 `180 ms easeOut` 淡入；预览区旧图延迟 240 ms 轻淡、新图解码完成后 `180 ms` 交叉淡入消除闪白；更新/插入按钮保持等宽并显示阶段进度细线，状态栏数字改为等宽防抖动；检查器、恢复条与选区条补齐轻量微位移淡入。
- **写回 Word 四大顺手升级（兼容现有 Word 原生组件 `0.0.47`，免重装插件）**。
  - **预览即预编译热缓存**：新增 `src/word-save-cache.mjs`（4 项 / 12 MiB 上限，随 `fontGeneration` 与源哈希自动失效），在预览通过后低优先级预热写回用 `OLE + PDF + PNG`；20 对真实 CoreText 冷热实测显示提交 P50 由 `7.24 ms` 降至 `3.80 ms`（**-47.5%**），点击后 CoreText 渲染请求 **`40 次 → 0 次`**。
  - **写回可撤回（保留撤销栈 + 20 步原字节回滚）**：写回 Word 成功后不再清空画布 `editorHistory`，同时在内存保留最多 20 次内容更新快照；通过状态栏 **「撤销上次更新」** 或 **Word** 菜单可严格校验目标哈希后用原始 Native 字节零重算还原 Word、画布与侧栏缩略图。
  - **`⌘S` 连续原地更新与在途合并**：`⌘S`「更新到 Word（继续编辑）」留在当前公式不踢出会话、不丢光标、不锁画布，写回在途继续输入自动合并只补推最后一版，并原地更新侧栏当前行缩略图；`⌘↩` /「更新公式」保留原有完成并返回体验。
  - **可选「停手自动同步到 Word」（默认关闭）**：在右侧 **文档** 检查器按需开启（偏好持久化，仅对已有 Word 公式内容编辑生效，插入/编号/IME 组字期间不误触发），停手约 `750 ms` 自动走热缓存+在途合并静默推送，空闲 0 轮询。
- **前台 GPU 与 `WindowServer` 合成器深度瘦身（解决高刷屏拖慢整机系统动画）**。
  - **恢复 `WKWebView` 不透明合成**：移除 `drawsBackground = false`，首次绘制前与明暗切换时把原生 `NSColor.windowBackgroundColor` 精准同步给 CSS `--native-surface`，明暗底色无缝一致且恢复 5K 编辑区不透明遮挡剔除。
  - **移除 5 处冗余实时毛玻璃与 8 处离屏 `.shadow(...)`**：保留系统原生左侧栏质感，把顶部模板栏、右侧检查器、三处底栏与浮层胶囊改为不透明原生表面色 + 0.5–0.75 pt 精细描边与高光，清掉按钮/卡片上的空阴影 `.shadow(color: .clear)` 以及 CSS 多重 `box-shadow` / `superellipse` 遮罩；检查器 30 项间距控件改为按需挂载。
  - **修复两条 WebKit 持续唤醒泄漏**：MathLive 无限闪烁光标改为闪烁 6 次后静止（失焦/隐藏/遮挡立即停闪），修复鼠标按下即创建的 32 ms 拖选滚动计时器泄漏（异常拖选后残留计时器 `2 → 0`）；5K 100 Hz 实机空闲实测 `WebKit.GPU` 唤醒归零（`0.0%` CPU / `0` 唤醒）。本版未改动 Word / PowerPoint 原生组件，升级后无需重装插件。

- **Major refresh, switching & main-thread speedups paired with restrained native motion.**
  - **In-place incremental refresh & cross-path snapshot reuse**: same-document refreshes retain the catalogue and reuse thumbnails by native digest, cutting 2,000-row single-line bridge payloads from `16.99 MB` to `519 B` (**-75.8%** time, `27.27 ms → 6.61 ms`) and post-insertion list publishes by **-76.6%**; first cross-row `editPreview` reuses dual-digest private snapshots to eliminate duplicate ZIP parsing (`16.443 ms → 0.309 ms`, **-98.1%**).
  - **Off-main-thread prep & typing isolation**: moves JSON parsing, row indexing, and image digests onto a serial background queue—cutting 2,000-row main-thread model commits by **-99.8%** (`6.821 ms → 0.016 ms`), 12-PNG delta commits by **-85.4%**, and cold decoding by **-45.3%**, while accelerating 1,000 typing frames by **-28.2%** and 2,000-row numbering refreshes by **-31.1%** with zero sidebar/inspector/shelf redraws during typing.
  - **Native motion (all respecting Reduce Motion)**: 300 ms delayed sidebar skeleton placeholders matching final row height, `180 ms easeOut` thumbnail & selection fades, `180 ms` preview crossfade after decode (eliminating blank flashes), constant-width writeback buttons with staged progress indicators, tabular numerals, and subtle `160 ms` transitions for inspector tabs, recovery banners, and selection controls.
- **Four Word writeback & undo upgrades (fully compatible with existing Word helper `0.0.47`).**
  - **Preview-to-save warm cache**: adds `src/word-save-cache.mjs` (4 entries / 12 MiB cap, invalidated on `fontGeneration` or source hash changes) to prewarm `OLE + PDF + PNG` at low priority after preview validation; 20 paired CoreText runs cut submit P50 from `7.24 ms` to `3.80 ms` (**-47.5%**) and post-click CoreText calls from `40` to **`0`**.
  - **Preserved undo & 20-step raw-byte Undo Last Update**: keeps canvas `editorHistory` across Word saves and records up to 20 content-save snapshots; **Undo Last Update** (status bar & Word menu) verifies the live target hash before rolling back the exact original Native bytes without re-encoding and syncing canvas + sidebar thumbnail.
  - **`⌘S` keep-editing live updates & in-flight coalescing**: `⌘S` pushes changes to Word without leaving the equation, clearing undo history, or locking the canvas; edits made mid-flight coalesce into a single follow-up push, while `⌘↩` / **Update equation** retains the return-to-Word flow.
  - **Opt-in Auto-Sync on pause (off by default)**: toggleable in the **Document** inspector (persisted, existing Word content edits only, skipped during IME composition, insertions, or numbering changes) with ~750 ms debounce and zero idle polling.
- **Foreground GPU & `WindowServer` compositor slimming for high-refresh 5K displays.**
  - **Opaque `WKWebView` compositing**: removes `drawsBackground = false` and syncs native `NSColor.windowBackgroundColor` into `--native-surface` before first paint and on light/dark switches, keeping seamless tones while restoring opaque-region culling.
  - **5 fewer live backdrop materials & 8 fewer offscreen `.shadow(...)` passes**: keeps system-native sidebar chrome while switching TemplateShelf, FormatInspector, footers, and floating capsules to crisp opaque native surfaces with 0.5–0.75 pt borders and highlights, removing `.shadow(color: .clear)` passes and heavy CSS multi-shadows / `superellipse` masks; mounts the 30 spacing controls on demand.
  - **Eliminates two WebKit idle wakeup leaks**: caps MathLive caret blinking at 6 cycles (pausing immediately on blur/hide/occlusion) and fixes a leaked 32 ms drag-scroll timer (`2 → 0` leaked timers), bringing idle `WebKit.GPU` wakeups on a 5K 100 Hz display down to `0` (`0.0%` CPU). Word and PowerPoint native plugins are unchanged in this release.

[下载 0.9.7 · Download 0.9.7](https://github.com/Ne1ther/EquationLab/releases/tag/v0.9.7)

## 0.9.6 · build133

- **Word 原生 OMML ↔ MathType OLE 双向批量转换**。新增 `src/omml-convert.mjs`，打通 macOS 桌面「文档工具」面板、无头 CLI（`equationlab convert-omml`）与 MCP（`equationlab_convert_omml`）三条入口：支持针对已保存 `.docx` 副本进行只读预检（`--dry-run`）与原子另存双向批量转换，保留正文文字、公式编号域与书签，并输出逐条转换/降级报告；30 公式示例文档连续三轮往返转换零跳过并通过 ZIP / ECMA-376 XML Schema 与内部关系校验（注：个别旧版矩阵基线参数降级会在报告中明示，尚未覆盖全部 Windows Word / MathType 宿主打开细节）。
- **整篇 TeX / Markdown ↔ MathType DOCX 双向迁移**。新增 `src/tex-docx-migrate.mjs`，在无头 CLI（`migrate-tex` / `export-tex`）与 MCP（`equationlab_migrate_tex` / `equationlab_export_tex`）支持 UTF-8 `.tex`、`.md` / `.markdown` 与含原生 MathType 公式的 `.docx` 互相迁移：支持行内与独立公式、编号对齐行、标签与 Word 交叉引用映射，预检会先列出未解析引用与不支持命令再落盘副本。
- **本地优先公式截图 OCR（可选开启，默认不联网）**。新增 `src/formula-ocr.mjs`、`desktop/ocr-panel.js`、本地服务 `/api/ocr/*`、无头 CLI（`equationlab recognize`）与 MCP（`equationlab_recognize_formula_image`）：默认不启用任何外部后端，支持按需配置本机 `pix2tex` / `rapid-latex-ocr` 或本地 OpenAI 兼容视觉接口（如 Ollama / LM Studio），支持桌面端点击识别或直接粘贴/拖入公式截图，自动规整 LaTeX 并做原生往返校验；外网端点强制要求 HTTPS、环境变量放行与逐图显式确认，绝不静默外发截图。
- **大文档并行渲染大幅提速与手稿排版保真修复**。
  - **受控并行与缓存复用**：新增 `src/document-render.mjs` 与 `src/document-render-worker.mjs`，对 `≥ 120` 条公式的大文档自动启用最多 4 个空闲回收 Worker 并行渲染并保持文档写入有序；扩容布局缓存、复用已校验预览/PDF，并对未改动的大图片媒体直接原样透传压缩字节。在可复现基准脚本 `scripts/bench-perf.mjs` 实测中综合提速 **1.95×**（18 MiB 大图文档局改 **3.57×**、重复预览 **155×**），9 组 DOCX 解包全部 part 的 SHA-256 校验 **100% 一致**。
  - **原生手稿记号保真**：修复多组手稿记号、算子操作数与对齐矩阵布局在原生公式往返中的丢失或重排问题，并补齐专项回归测试。
- **双语项目官网与 GitHub Pages 工作流**。新增 `site/` 静态双语产品介绍页与 `.github/workflows/pages.yml` 自动部署工作流（仅随附开源 OFL `STIX Two Math` 字体，零商业字体）。本版未改动 Word / PowerPoint 原生组件，升级后无需重装插件。

- **Bidirectional Word OMML ↔ native MathType OLE batch conversion.** Adds `src/omml-convert.mjs` across the macOS Document Tools sheet, headless CLI (`equationlab convert-omml`), and MCP (`equationlab_convert_omml`) for preflight (`--dry-run`) and atomic copy-based bidirectional conversion on saved `.docx` files. Preserves body text, numbering fields, and bookmarks with per-equation conversion/degradation reports; verified across 3 consecutive round-trip passes on the 30-equation sample with ZIP, ECMA-376 XML Schema, and relationship checks (any degraded legacy matrix baseline parameter is explicitly reported; live Windows Word/MathType host verification is not yet claimed for every edge case).
- **Whole-manuscript TeX / Markdown ↔ MathType DOCX migration.** Adds `src/tex-docx-migrate.mjs` with CLI (`migrate-tex` / `export-tex`) and MCP (`equationlab_migrate_tex` / `equationlab_export_tex`) support for UTF-8 `.tex`, `.md`, and `.markdown` manuscripts, handling inline/display equations, numbered alignment rows, labels, and Word cross-references with dry-run diagnostics.
- **Opt-in local-first formula screenshot OCR.** Adds `src/formula-ocr.mjs`, `desktop/ocr-panel.js`, local `/api/ocr/*` endpoints, CLI `recognize`, and MCP `equationlab_recognize_formula_image`. Disabled by default; supports user-configured local CLI engines (`pix2tex`, `rapid-latex-ocr`) or local OpenAI-compatible vision endpoints (e.g., Ollama, LM Studio) with paste/drop in the desktop editor and automatic LaTeX normalization/validation. Non-loopback endpoints require HTTPS, `EQUATIONLAB_OCR_ALLOW_REMOTE=1`, and per-image explicit consent.
- **Large-document parallel rendering speedups & manuscript notation fidelity.**
  - **Bounded parallelism & media passthrough**: adds `src/document-render.mjs` and `src/document-render-worker.mjs` (up to 4 idle-expiring workers for `≥ 120` equations with deterministic write order), expanded layout caches, verified preview/PDF reuse, and compressed-media passthrough for untouched images—achieving **1.95×** overall speedup in `scripts/bench-perf.mjs` (**3.57×** on 18 MiB media-heavy partial edits, **155×** on repeated previews) with **100%** per-part SHA-256 identity across 9 unpacked DOCX suites.
  - **Manuscript fidelity**: preserves manuscript notation, operator operands, and aligned matrix layouts in native equations.
- **Bilingual product site & GitHub Pages workflow.** Adds static bilingual product pages under `site/` (bundling only open-source OFL `STIX Two Math`) and `.github/workflows/pages.yml`. Word and PowerPoint native plugins are unchanged in this release.

[下载 0.9.6 · Download 0.9.6](https://github.com/Ne1ther/EquationLab/releases/tag/v0.9.6)

## 0.9.5 · build132

- **引擎、文档、字体与插件链路 30+ 项稳定性修复**。
  - **Word 与 DOCX 引擎**：修复中文 Word 段落首行字符缩进（`firstLineChars`）误缩可用行宽的问题；修复多部件快照 `styles.xml` 合并与 `<w:numPr>` / 隐藏书签（`_GoBack`/`_Toc*`/`OLE_LINK*`）行内判定；修复章节起号与公式重排漏标交叉引用 `REF` 脏标记、DOM `SEQ` 计数解析及跨卷另存 `publishCopy` 回退；Word 单公式重绑改用原子暂存与超时中止/代次保护。
  - **`.eqp` 偏好文件、字体事务与 PowerPoint**：修复 `.eqp` 样式键位映射、`,BI` 粗斜体、`in`/`cm`/`pc` 单位换算、含 Style 12 东亚字体导出及原子写盘；引入跨进程 `fontGeneration` 原子代次与 64 文件写锁，拦截渲染中途切字体导致的旧帧串入与缓存污染；修复 PowerPoint 只读文档保护、POSIX 路径规范化与按幻灯片宽画幅渲染；统一 CLI/MCP 16 MiB 输入边界、MCP 控制快车道与完整工具 Schema。
  - **编辑器画布与 macOS 原生界面**：修复 `#latex` 源码框输入跳光标/吞空格，统一画布/字号排版/字符模式的撤销栈并保护可编辑宏锚点；修复 300 pt 右侧检查器卡名截断、`DimensionEditorRow` 提示、深浅色弹窗对比度、隐藏检查器 `Tab` 焦点陷阱、无边框文件弹窗附着与关窗超时保护；保持「草稿与未保存提醒」默认关闭的同时加固静默切稿双槽备份与关窗落盘，并解耦 `EquationEngine` 有界写入队列与超时状态队列（消除管道阻塞与 `SIGPIPE`）。
- **并发调度、渲染与批量处理实测提速**。
  - **交互车道预留**：为前台校验/编辑保留独立渲染车道，32 路并发请求压测下前台校验延迟由 `180.74 ms` 降至 `18.89 ms`（**-89.5%**），并补齐取消信号透传与快照缓存错误隔离。
  - **大文档批量基准（300 公式，3 次中位数）**：缩略图同向复扫由 `384.56 ms` 降至 `0.57 ms`（**-99.9%**），编号预检+应用由 `361.41 ms` 降至 `222.18 ms`（**-38.5%**），批量排版应用由 `530.45 ms` 降至 `264.15 ms`（**-50.2%**）；修复 Node 小 Buffer 共享内存池导致的缓存字节误算，500 公式批量排版 Helper 调用恢复稳定 `500 / 500`（原为 `872`）。
- **MathType 经典快捷键、粘贴规整与原生格式能力拓展**。
  - **经典快捷键与空选区样式切换**：支持 `⌘F` / `⌃F`（分式）、`⌘/`（斜分式）、`⌘R` / `⌃R`（平方根）、`⌃⌥R`（n 次根）、`⌘L`（下标）、`⌘E` / `⌃H`（上标）、`⌘J`（上下标）、`⌃I` / `⇧⌘I`（积分）、`⇧⌘M`（矩阵，31 列上限保护）、`⌘(` / `[` / `{`（伸缩括号）、`⌘+`/`-`/`0`（缩放）、`⌃G` 单次希腊字母前缀（底部状态栏即时提示，支持 `Esc` 或 3 秒自动退出）以及空光标下直接切换正体/粗体/斜体/粗斜体输入态；所有快捷键与顶栏菜单单次消费不重复触发，同步提供中英文入口。
  - **粘贴规整与原生 MathType 7.8 拓展**：粘贴时自动将 Unicode 数学字母（`U+1D400..1D7FF`）与常见 `\bm`/`\textbf`/`\substack`/`\pmod`/`\big..\Bigg`/`\middle|`/`\textstyle` 规整为可编辑原生结构；新增含微调（`nudge`）公式的矢量渲染与字节安全「保留结构替换字符」模式（自动锁定结构与标尺、展示双语提示）；支持 CMYK 颜色（`\mtcmyk`）、虚线/点线矩阵分隔线（`\mtpartition`）、控制空白（`\mtspace`）及 `⋰ ∡ ∢ ○ ⊄ ⊅ ″ ≙ ♦ ♥ Ϝ` 等增补字形；`inspect` / `audit` 与侧栏空态新增只读 Word 原生 OMML 公式计数（`ommlCount`）。本版未改动 Word / PowerPoint 原生组件，升级后无需重装插件。

- **30+ reliability fixes across Engine, DOCX, Fonts, PowerPoint, CLI/MCP, and macOS GUI.**
  - **Word & DOCX engine**: fixes Chinese Word `firstLineChars` paragraph indent squashing usable width, multi-part `styles.xml` merging, `<w:numPr>` and hidden bookmark (`_GoBack`/`_Toc*`/`OLE_LINK*`) inline detection, missing `REF` dirty flags on chapter/section and arrange runs, DOM `SEQ` counter parsing, cross-volume `publishCopy` fallback, and atomic Word rebind staging with timeout/generation guards.
  - **`.eqp`, font transactions & PowerPoint**: fixes `.eqp` key mapping, `,BI` bold-italic, `in`/`cm`/`pc` units, Style 12 export skipping, and atomic writes; introduces cross-process `fontGeneration` versioning and write locks to prevent stale preview frames across live font switches; fixes PowerPoint read-only guards, POSIX path normalization, and slide-width rendering; unifies 16 MiB CLI/MCP bounds, MCP control fast-lanes, and full tool schemas.
  - **Canvas & native macOS UI**: fixes `#latex` caret jumps and swallowed spaces, unifies undo history across canvas/typography/character-mode edits, and protects editable macro anchors; fixes 300 pt Inspector truncation, hidden-inspector `Tab` focus traps, sheet-modal file pickers, dark/light sheet contrast, and close-timeout guards; preserves silent draft switching (`defaultDraftPromptsEnabled == false`) with mandatory dual-slot backup before replacement and decouples `EquationEngine` bounded writes from timeout handling (`F_SETNOSIGPIPE`).
- **Measured concurrency, rendering & batch-processing speedups.**
  - **Interactive lane reservation**: cuts foreground validation latency under 32 concurrent in-flight requests from `180.74 ms` to `18.89 ms` (**-89.5%**), with cancel-signal propagation and snapshot-cache error isolation.
  - **300-equation batch benchmarks (3-run median)**: same-direction thumbnail rescan drops from `384.56 ms` to `0.57 ms` (**-99.9%**), numbering preflight + apply from `361.41 ms` to `222.18 ms` (**-38.5%**), and batch format apply from `530.45 ms` to `264.15 ms` (**-50.2%**); fixes Node small-Buffer slab-pool cache over-counting so 500-equation typography runs stay at a steady `500 / 500` helper calls (down from `872`).
- **MathType classic shortcuts, paste normalization & native format breakthroughs.**
  - **Classic shortcuts & empty-caret styles**: adds `⌘F`/`⌃F` (fraction), `⌘/` (slash fraction), `⌘R`/`⌃R` (square root), `⌃⌥R` (nth root), `⌘L` (subscript), `⌘E`/`⌃H` (superscript), `⌘J` (sub+sup), `⌃I`/`⇧⌘I` (integral), `⇧⌘M` (matrix with 31-column guard), `⌘(`/`[`/`{` (stretchy fences), `⌘+`/`-`/`0` (zoom), `⌃G` one-shot Greek prefix (with status-bar notice and `Esc`/3 s timeout), and empty-caret typing style toggles—deduplicated with top menus and localized in Chinese & English.
  - **Paste normalization & MathType 7.8 extensions**: normalizes pasted Unicode math letters (`U+1D400..1D7FF`) and common `\bm`/`\textbf`/`\substack`/`\pmod`/`\big..\Bigg`/`\middle|`/`\textstyle` constructs; adds vector rendering and byte-safe character-only editing for `nudge` formulas (automatically locking structure & ruler with bilingual guidance); supports CMYK colors (`\mtcmyk`), dashed/dotted matrix partitions (`\mtpartition`), control spaces (`\mtspace`), and additional `Symbol`/`MT Extra` glyphs (`⋰ ∡ ∢ ○ ⊄ ⊅ ″ ≙ ♦ ♥ Ϝ`); reports read-only native Word OMML equation counts (`ommlCount`) in `inspect`, `audit`, and the sidebar empty state. Word and PowerPoint native plugins are unchanged in this release.

[下载 0.9.5 · Download 0.9.5](https://github.com/Ne1ther/EquationLab/releases/tag/v0.9.5)

## 0.9.4 · build131

- **内置「MathType 原版匹配（Times+Symbol 12）」全量预设**。在右侧「样式」检查器顶部（附高清矢量根号求和徽章）、「间距」页、格式菜单及无头 CLI（`--preset mathtype`）一键对齐 Windows MathType 7.8 原厂全部 11 类字体样式、5 项字号与 30 项间距；对已有可编辑公式同样可用（保留 Style 12 东亚字体与一键恢复原样），并修复与「国标论文 12 pt」同时高亮的冲突。
- **对照真实 Windows MathType 7.8 WMF 矢量记录完成符号与排版像素级对齐**。
  - **11 点楔形根号轮廓**：将 `src/radical-contour.mjs` 由瘦曲线改为还原 MathType 几何的 11 点闭合楔形多边形（左下加粗楔形、起笔挑钩、右上细斜线与 `G07` 顶横线），6 条全新 Windows 样本根号顶点最大单轴误差 `≤ 0.178 pt`，开源与自备模式同步受益。
  - **伸缩围栏、矩阵列距、撇号与运算符留白校准**：自备 `SymbolMT` 下直接使用原版 `F0E6..F0FE` 拼装 `( ) [ ] { }`，开源模式同步校准围栏内距、矩阵列宽、大算子数学轴/上下限、导数撇号（`embPRIME` 与 `^{\prime}`）及 Apple Symbol 细运算符代理；`SymbolMT` 人工斜体对齐 Windows GDI `1/3` 切变；补齐 `Euclid Math One` `F700/6C` 零宽语义映射，消除原论文唯一残余大偏差（`#82`）。
  - **Word 实时编辑尺寸保真修复**：修复在 Word 中编辑旧 MathType 公式写回时因段落缩进误限宽、丢失纵向缩放比例导致的约 13% 缩水问题，以及 MathLive `\textcolor` 分组误重建原生结构的问题（单字替换严格保持原字节长与原字体不变）。
  - **实测结果**：112 条真实论文 MathType 公式在**纯开源模式**与**自备 18 字体模式**下均达到 **112/112（100% ≤ 2.2 pt，最大 2.037 pt）**，≤ 1.2 pt 命中率分别升至 **76.8%（86/112）** 与 **84.8%（95/112）**；6 条全新 Windows Word 16 + MathType 7.8 样本双模式均达 **6/6（≤ 0.20 pt）**。
- **进程隔离「本地自备字体」管理面板、热重载与 CLI/Skill 完整收口**。
  - **明确版权边界**：公开安装包与仓库绝不内置也不分发任何商业字体（Windows `Symbol`、`MT Extra`、`Euclid` 等）。
  - **极简原生界面与即时热重载**：在右侧「样式 → 字体与样式」底部提供 1 个简洁单行入口，点击弹出独立原生管理面板（仅 1 个总开关、3 组字体检测状态、导入/打开目录/清空 3 按钮与 3 步 Windows 本地自备指南）。字体仅在 `EquationFontMetrics` 子进程内注册，**绝不安装到 macOS 系统字体册**；切开关、导入或清空立即热重载并同步通知 Word 桥接服务（`/api/reload-fonts`）刷新，无需重启软件。
  - **无头 CLI 与 Skill**：新增 `equationlab fonts`（`status / import / enable / disable / clear`）、渲染命令全局 `--no-user-fonts` 开关、`doctor.userFonts` 状态汇报，并同步更新 `skills/equation-lab`。本版未改动 Word / PowerPoint 原生组件，升级后无需重装插件。

- **Built-in “MathType 7.8 Match (Times+Symbol 12)” full preset.** One-click alignment of all 11 style fonts, 5 sizes, and 30 spacing rules from the Style inspector (with a crisp vector radical-sigma badge), Layout inspector, Format menu, and headless CLI (`--preset mathtype`). Works on existing editable equations while preserving Style 12 East Asian font and reset capability, and suppresses duplicate highlight with the 12 pt Standard Paper card.
- **WMF-calibrated symbol & layout alignment against real Windows MathType 7.8.**
  - **11-point wedge radical contour**: replaces slim curves in `src/radical-contour.mjs` with MathType’s geometric 11-point closed wedge polygon (max single-axis vertex error `≤ 0.178 pt` on fresh Windows samples) across both open-source and local-fonts modes.
  - **Stretchy fences, matrices, primes, operators & Euclid mapping**: uses native `SymbolMT` built-up fence pieces (`F0E6..F0FE`) when present and aligns open-source fence padding, matrix column spacing, big-operator axis/limits, primes (`embPRIME` & `^{\prime}`), Apple Symbol slim operators, `1/3` GDI synthetic italic shear for `SymbolMT`, and `Euclid Math One` `F700/6C` zero-width semantics.
  - **Word live-edit scale & structure preservation**: fixes ~13% shrinking when live-editing legacy Word MathType equations with inherited paragraph indents and prevents MathLive `\textcolor` regrouping from rebuilding native MTEF runs on single-character edits.
  - **Verified accuracy**: **112/112 (100% ≤ 2.2 pt, max 2.037 pt)** across real thesis equations in both open-source (**86/112 ≤ 1.2 pt**) and local-fonts (**95/112 ≤ 1.2 pt**) modes, plus **6/6 (≤ 0.20 pt)** on freshly created Windows Word 16 + MathType 7.8 samples.
- **Process-isolated Local Fonts manager, hot reload & CLI/Skill integration.**
  - **Clear licensing boundary**: public installers and the repository never bundle or redistribute any commercial fonts.
  - **Minimal native UI & hot reload**: adds a single compact row under **Style → Fonts & Styles → Local Fonts** opening a focused sheet (one master toggle, 3-group detection, Import / Reveal in Finder / Clear buttons, and a 3-step self-import guide). Fonts register strictly inside the `EquationFontMetrics` helper process (`~/Library/Application Support/Equation Lab/UserFonts/`) with zero macOS Font Book collision, and toggling or importing hot-reloads both the app and the Word bridge service (`/api/reload-fonts`) immediately without restarting.
  - **CLI & Skill**: adds `equationlab fonts status/import/enable/disable/clear`, `--no-user-fonts`, `doctor.userFonts`, and updated `skills/equation-lab` docs. Word and PowerPoint native plugins are unchanged in this release.

[下载 0.9.4 · Download 0.9.4](https://github.com/Ne1ther/EquationLab/releases/tag/v0.9.4)

## 0.9.3 · build130

> 特别感谢社区贡献者 [@TonyHu0117](https://github.com/TonyHu0117)（`MathType-to-Mac`）提出的系统字体与自定义预设实践思路，本版本以原生 macOS / CoreText / MTEF 架构完成了全新落地。

- **全局 12 类样式全面支持本机已安装 macOS 字体**。在右侧「字体与样式」中可直接通过原生 `FontFamilyPicker` 搜索并选用任意已安装的 macOS 字体（拉丁与中文字体均支持），底层按需通过 CoreText 懒发现校验并写入标准 MTEF `FONT_DEF`（原厂与便携预设零额外进程开销），同时严格保留符号编码保护与既有 `Euclid` / `Symbol` / `MT Extra` 字节映射；无头 CLI 与 MCP Server 同步支持本机字体。
- **纯原生命名自定义样式与排版预设**。新增「自定义样式预设（字体 + 字号）」与「自定义排版预设（30 项间距）」管理体系：支持在右侧检查器底部「原版默认与预设」菜单保存当前设置、快速载入、按预检批量应用到 Word 副本，以及通过原生弹窗重命名、删除、导入/导出 JSON 预设包（数据保存在 `~/Library/Application Support/Equation Lab/user-presets.json`）；无头 CLI 同步支持 `--preset` 直接复用命名预设；新增 `presets` 脏标记隔离，150 公式打字期间 0 额外重绘。
- **上/下标选区上色、虚线框定位与字体保真修复**。
  - 修复在画布中选中整段上标或下标（如 `1+e^{-2x}` 里的 `-2x`）并上色或套框时将颜色误挂到 `subsup` 容器导致导出失败（`e\textcolor{...}{^{-2x}}`）的问题。
  - 修复上/下标结构虚线框在点按与拖动选中时的错位：改用 Shadow DOM 实时 `getBoundingClientRect()`（绕过 MathLive 0.111.1 选中条展开后 `getElementInfo().bounds` 的旧缓存偏移）叠加真实字形墨迹裁剪，点按和拖动都紧贴目标上下标。
  - 修复非 `Times New Roman` 公式在对局部字符施加 `\mathbf` / `\mathrm` / `\mathit` / `\boldsymbol` 时回退为 `Times New Roman`，以及保存写回 Word 脱离会话后继续预览/编辑丢失该公式自身排版设置的问题（已有公式默认沿用自身字体，新建默认 `Times New Roman`）。
- **界面与细节修复**。修复深色模式下侧栏缩略图占比很小的红字被反色成青色（补齐 `.hueRotation(.degrees(180))`）；修复保存写回 Word 后右侧「文档 → 当前公式编号」丢失保留行编号而误显示为第 1 式（如 `(2.4)` 误显 `(2.1)`）；修复「场景字号预设」高亮只核对完整字号而不核对全部 5 项字号的 Bug；细化 Word 单公式重绑失败时的四类可操作提示（文档不匹配 / 缺锚点 / 超时 / 抓取失败）。本版未改动 Word / PowerPoint 原生组件，升级后无需重装插件。

> Special thanks to community contributor [@TonyHu0117](https://github.com/TonyHu0117) (`MathType-to-Mac`) for the ideas and feedback on installed system fonts and custom presets, re-implemented natively across CoreText, MTEF, and SwiftUI in this release.

- **Installed macOS font support across all 12 global styles.** Search and apply any installed macOS Latin or CJK font directly in **Fonts & Styles** via native `FontFamilyPicker`, validated lazily through CoreText (zero helper startup cost for factory/portable patches) and written cleanly as standard MTEF `FONT_DEF` records while preserving symbol-encoding guards and `Euclid`/`Symbol`/`MT Extra` byte mappings; also supported in the headless CLI and MCP Server.
- **Pure native named Style & Layout presets.** Save, load, manage, import/export JSON bundles, and batch-apply named **Style presets** (fonts & sizes) and **Layout presets** (30 spacings) to Word copies with full preflight from the Inspector’s **Defaults & Presets** menu (stored in `~/Library/Application Support/Equation Lab/user-presets.json`), and reuse named presets via CLI `--preset`; isolated behind a dedicated `presets` dirty flag so typing triggers zero extra redraws.
- **Superscript/subscript selection styling, dashed-outline alignment & font fidelity fixes.**
  - Prevents coloring or wrapping an entire superscript/subscript (e.g. `-2x` in `1+e^{-2x}`) from painting onto MathLive’s `subsup` container and generating invalid `e\textcolor{...}{^{-2x}}`.
  - Fixes dashed structure-outline misalignment on both click and pointer drag-selection by reading live Shadow DOM `getBoundingClientRect()` (bypassing MathLive 0.111.1’s stale `getElementInfo().bounds` cache after the selection toolbar shifts the viewport) combined with real glyph ink metrics.
  - Preserves the equation’s own global font family on local `\mathbf`/`\mathrm`/`\mathit`/`\boldsymbol` overrides and across post-Word-save detach (existing equations inherit their own fonts; new equations default to `Times New Roman`).
- **UI & diagnostic polish.** Adds `.hueRotation(.degrees(180))` alongside dark-mode sidebar `.colorInvert()` so small red highlights no longer invert to cyan; retains the saved equation’s numbering metadata in the Document panel after saving back to Word instead of falling back to equation 1; fixes `SceneSizePreset.matching` to verify all 5 size fields; and clarifies Word single-equation rebind failure messages across mismatch, missing-anchor, timeout, and capture failures. Word and PowerPoint native plugins are unchanged in this release.

[下载 0.9.3 · Download 0.9.3](https://github.com/Ne1ther/EquationLab/releases/tag/v0.9.3)

## 0.9.2 · build129

- **全栈 15 项真 Bug 修复（引擎 / DOCX / Portable / PPT / macOS GUI）**。
  - **引擎与文档**：修复 `\mtfont` / `\mtslot` 包裹 `\sin x` 等函数时丢失函数语义以及 `\mathsf{\text{abc}}` 嵌套与公共 LaTeX 展开丢分组的问题；统一 `editDocxBatch` 与 `format` 的共享运行区安全保护（不再误改同 `<w:r>` 正文 `w:position`）并补齐 CLI/MCP 输出回读校验；修复批量编辑仅切换 `compactInline` 时被静默跳过的问题；修复 Portable PDF 静默忽略背景色及拒绝彩色/方框/删除线、Portable PNG 降采样后报假尺寸与假 DPI 以及批处理丢失降级提示的问题；修复 PPT 保存丢首次回执时沿用旧哈希/旧缩略图及刷新并发读到已清零 OLE 的竞态。
  - **macOS GUI 与编辑画布**：修复导出图像预检失败永久锁死按钮及旧预览/成功提示遮挡本次失败；修复 PPT 保存后保留画布导出 Word 失败、Word 目录加载时点击当前行误取消重开、相同 LaTeX 公式跨行串用选区、内联取色器快速回调原色丢末次选择、「保留结构」替换字符后画布丢失局部字形，以及 PowerPoint 目录授权误进 Word 分支；同步细化选区字体/颜色/标注启用判定与隐藏检查器焦点保护。
- **并发吞吐、重绘流畅度与开启/重载链路全面提速**。
  - **引擎与并发**：消除 MTEF `renderNodes` 的 `O(n²)` 前缀切片复制（4,000 个上标复制元素 `23,998,000 → 0`）；合并 DOCX 排版事务重复源解析（ZIP 加载 `3 → 2` 次，80 公式排版中位数 `77.8 ms → 55.3 ms`）；建立 OPC 关系引用计数自动清理独占孤儿旧 OLE/PNG（连续 3 轮编辑副本由 `1.48 MB` 降至 `395 KB`）；Word 8 张缩略图完整 `native-read` 由 `9 → 1` 次，并发存储预览提取 `8 → 1` 次，并发字形请求 `6 → 1` 次；桌面启动接入低优先级 `warmRenderer` 渲染预热，拆分交互与导出双通道 `EquationFontMetrics`（空闲 32 秒自动回收），拆分调度车道与单请求超时隔离，MCP 支持 `ping` 快车道与只读有界并发。
  - **GUI 与动画重绘**：消除长公式全选 `O(N²)` 扫描与自动缩放双轮 Layout Thrashing；大文档缩略图回传解耦整表数组写时复制（单行更新 `0` 次整表复制），24 行可见性变化合并为 `1` 次跨桥，100 次纯文本输入根视图通知 `0` 次；移除导出弹窗 4× 预览 PNG 冗余回传 JS，消除自动跟随 Word 前台核验期间预览短暂空白闪烁，优化横向工具条中段滚动状态更新。
- **REA 排版深度对齐与双轨字体渲染（诚实边界）**。对照原版 MathType 7.8 静态表与 78 条真机 Windows 实测真值，补齐原厂整数间距、嵌套分式 `G12`/`G13` 与最小一格量化、多重积分/括号拼接墨迹与斜体避让规律：**宽/高/深三项全等从 `35/78` 提升至 `51/78`（+16 条）**，**基线完全一致 `74/78`**，**66 条无 Windows 端缺字替换的有效样本中 `65/66` 达到 `≤ 1 pt`（66/66 达到 `≤ 2 pt`）**；支持自动检测本机用户自装的 `Euclid` / `MT Extra` 原版字体并优先按原厂字位直出，同时在右侧「字体与样式」底部展示只读状态提示（开源安装包绝不捆绑商业字体；受本机未装商业字体及部分 Windows GDI 网格差异限制，仍存在如 `FRAC-04` / `PREF-07` 等个别残差，不宣称 100% 像素等价）。
- **Word 原生组件 `0.0.47` 与可选 PowerPoint 原生组件 `0.1.1`**。Word 原生组件 `0.0.47` 为正常写回成功 `/api/native-ack` 补齐有限退避重试（绝不重复写 OLE）并配合文档补全长轮询，已完成真实 Word `16.118` 冷启动 `AutoExec` 验收与冻结（保留原 `kubai-ribbon-v2-2a41d44682b4` 功能区模板不变）；可选 PowerPoint 原生组件 `0.1.1` 复用 `waitMs` 长轮询，大幅降低空闲轮询开销并消除 150 ms 等待窗口。**本版更新了 Word 原生组件 `0.0.47`，建议退出 Word 后安装。**

- **15 end-to-end bug fixes across Engine, DOCX, Portable, PowerPoint & macOS GUI.**
  - **Engine & documents**: preserves function semantics inside `\mtfont`/`\mtslot` (e.g. `\sin x`), fixes `\mathsf{\text{abc}}` nesting and public LaTeX grouping loss (`\mtslot{10}{x+y}^{2}`), unifies shared-run safety guards across `editDocxBatch` and `format` (preventing body `w:position` shifts) with output readback verification across CLI/MCP, fixes `compactInline`-only batch edits being silently skipped, adds RGB/stroke/clip/background support and true downsampled DPI to Portable PDF/PNG exports plus batch fidelity notices, and fixes PPT lost-reply hash fallback and concurrent snapshot-wipe OLE zeroing races.
  - **macOS GUI & editor**: prevents export preflight failures from locking export buttons permanently and stops stale previews/success banners from masking new errors; fixes DOCX export after PPT saves, duplicate clicks during Word catalogue loading, cross-formula selection carryover on identical LaTeX, rapid `A→B→A` ColorPicker deduplication, structure-replace local-font loss on canvas, and PPT folder authorization crossing into Word installation; refines selection capability flags and inspector-hide focus handoff.
- **Throughput, redraw & reload speedups.**
  - **Engine & concurrency**: eliminates `O(n²)` prefix slicing in MTEF `renderNodes` (`23,998,000 → 0` elements copied across 4,000 scripts), cuts DOCX typography ZIP loads from `3 → 2` (80-equation median `77.8 ms → 55.3 ms`), prunes unreferenced orphaned OLE/PNG parts via OPC relation refcounting (3 edit rounds `1.48 MB → 395 KB`), reduces 8-thumbnail Word full `native-read` calls from `9 → 1`, deduplicates concurrent stored-preview (`8 → 1`) and glyph (`6 → 1`) requests, adds cold-start `warmRenderer` prewarming with dual interactive/export `EquationFontMetrics` lanes (auto-exiting after 32 s idle), isolates single-request timeouts from killing the whole worker, and adds MCP fast-path `ping` + bounded read concurrency.
  - **GUI & animations**: removes `O(N²)` large-selection scans and double layout-thrashing during auto-zoom; decouples thumbnail updates from full-table CoW array copies (`0` copies per row update), batches 24 visibility changes into `1` bridge call, triggers `0` root-view publishes across 100 plain text edits, drops redundant 4× PNG JSON round-trips to WebKit, eliminates preview blank flashes during auto-follow verification, and throttles mid-scroll toolbar state churn.
- **Deeper REA MathType 7.8 layout parity & dual-track font detection.** Applies verified original PE spacing, fraction `G12`/`G13` & minimum-grid quantization, integral/fence ink geometry, and cross-font clearance rules: raises exact W/H/baseline matches against real Windows MathType 7.8 from `35/78` to **`51/78`** (`+16`), exact baselines to **`74/78`**, and non-substituted samples within `≤ 1 pt` to **`65/66`** (`66/66` within `≤ 2 pt`). Automatically prefers user-installed `Euclid` / `MT Extra` fonts via native font-position mappings when present and shows a read-only status hint in **Fonts & Styles** (commercial fonts are never bundled; minor GDI-metric deltas such as `FRAC-04` and `PREF-07` remain).
- **Word native helper `0.0.47` & optional PowerPoint bridge `0.1.1`.** Word helper `0.0.47` adds bounded retry for successful `/api/native-ack` receipts (never re-writing OLE) and enrichment long-polling, cold-start verified in real Word `16.118` (preserving the existing `kubai-ribbon-v2-2a41d44682b4` Ribbon template); PowerPoint bridge `0.1.1` adopts `waitMs` long-polling. **Quit Word before installing so helper `0.0.47` updates cleanly.**

[下载 0.9.2 · Download 0.9.2](https://github.com/Ne1ther/EquationLab/releases/tag/v0.9.2)

## 0.9.1 · build128

- **选中局部字符直接绑定 MathType 原生样式槽位**。在公式中选中任意字母或片段后，可直接设为 **向量-矩阵**、**文本**、**函数**、**变量**、**用户 1**、**用户 2** 或恢复默认数学（例如把变量直接切到向量-矩阵粗体槽位），底层写入标准 MTEF `typeface` 槽位编号（用户 1/2 对应原生槽位 9/10，不占用原生 11 号 `MT Extra`），并动态联动全局 12 样式字体与斜体定义；同时采用可跳过的 MTEF 注释标记保留显式槽位绑定，不影响既有 `\mathbf` 反编译行为。
- **局部自定义字体与无衬线 / 等宽快捷样式**。支持为选中字符单独指定任意已安装的 macOS 字体及常规 / 粗体 / 斜体 / 粗斜体样式，底层按标准 MTEF `FONT_DEF` + `FONT_STYLE_DEF` 编码，并新增无衬线（`\mathsf`）与等宽（`\mathtt`）局部样式入口；已在 DOCX 往返与 PDF / SVG / EPS / PNG 图形导出及真机 WKWebView 自动化测试中完成验证（Windows MathType 7.8 真机对新增局部槽位与自定义字体的往返暂未实测）。
- **局部选区文字颜色**。将引擎既有的 MTEF `COLOR_DEF` + `COLOR` 编码接入编辑器与检查器，支持在选区上通过 7 色快捷色板、原生系统取色器或清除颜色按钮为局部公式上色，同步接入顶部「格式 → 选区颜色」菜单。
- **一键包裹标注、升级「样式」菜单与 `⌘K` 命令检索**。选中任意公式片段后可一键非破坏式套用方框（`\boxed`）、删除线（`\cancel`）、向量箭头（`\vec`）、上划线（`\overline`）或下划线（`\underline`）；升级顶部 **样式** 菜单（上半部分直接作用于当前选区，下半部分定义全局 12 样式），全部新动作同步接入 `⌘K` 命令检索与中英文界面；复制 LaTeX 时自动展开为标准公开 LaTeX，不泄露内部宏；新增选区属性严格隔离在细粒度 `SelectionStyleStore` 内，打字期间不触发侧栏、模板栏与检查器重绘。本版未改动 Word / PowerPoint 原生组件，升级后无需重装插件。

- **Bind selected characters directly to native MathType style slots.** Select any character or sub-expression and assign it to **Vector-Matrix**, **Text**, **Function**, **Variable**, **User 1**, **User 2**, or reset to automatic Math; writes native MTEF `typeface` slot indices (mapping User 1/2 cleanly to native slots 9/10 without clobbering `MT Extra` slot 11), dynamically follows the global 12-style font definitions, and preserves explicit slot bindings via skippable MTEF comments without altering existing `\mathbf` decompilation.
- **Per-selection custom fonts plus Sans-Serif & Monospace styles.** Apply any installed macOS font family and regular/bold/italic/bold-italic combination to a selection via standard MTEF `FONT_DEF` + `FONT_STYLE_DEF` records, alongside quick Sans-Serif (`\mathsf`) and Monospace (`\mathtt`) controls; verified across automated DOCX round-trip, PDF/SVG/EPS/PNG export, and WKWebView selection tests (live Windows MathType 7.8 round-trip for these new local slot/custom-font edits has not yet been tested).
- **Per-selection text color.** Exposes the engine's existing MTEF `COLOR_DEF` + `COLOR` encoding in the editor, Inspector (7 quick swatches, native `ColorPicker`, and clear), and `Format → Selection Color` menu.
- **One-click non-destructive wrapping annotations, upgraded `Style` menu & `⌘K` search.** Wrap a selection in `\boxed`, `\cancel`, `\vec`, `\overline`, or `\underline` without overwriting its contents; upgrades the top **Style** menu (selection styles on top, global 12-style definitions below) and adds all actions to `⌘K` Command Search in both Chinese and English; expands internal macros cleanly on public LaTeX copy; and isolates all new selection attributes inside `SelectionStyleStore` so typing causes zero extra sidebar/inspector/shelf redraws. Word and PowerPoint native plugins are unchanged in this release.

[下载 0.9.1 · Download 0.9.1](https://github.com/Ne1ther/EquationLab/releases/tag/v0.9.1)

## 0.9.0 · build127

- **与 Windows MathType 7.8 深度对齐与双向互通实测**。基于真实 Windows MathType 7.8.0.0 完成 80 条覆盖根式、积分、分式、矩阵、上/下标、希腊字母、花体/双线体与多行对齐的公式双轮互测（80/80 双向正常打开编辑、0 替换乱码字符，200/200 间距表逐项对齐，基线 75/80 精确一致、66/80 宽高误差 ≤ 1 pt）。**需要提前说明**：原版 MathType 使用的 Euclid、MT Extra 及 Windows 商业字体存在版权限制，开源项目无法打包分发，因此 Mac 端显示无法做到与原版 MathType 字体 100% 一模一样；Equation Lab 在底层 MTEF 字体语义、字号与间距上尽量贴齐，并在 Mac 端采用开源 `STIX Two Math` 与系统字体渲染，文件发回 Windows MathType 仍可正常双击编辑。
- **独立无头命令行（`equationlab`）、标准 MCP Server 与新版 AI 集成中心**。新增无需 GUI 的无头 CLI 与 `stdio` MCP Server（支持 `inspect`、`inspect-pptx`、`render`、`export`、`create`、`typography`、`numbering`、`convert` 等工作流），Release 页面同步提供免装 App 的 macOS 原生无头包与跨平台便携无头包；配套重写 Agent-First Skill 与 macOS 端 **AI 与 Agent 集成** 面板，支持一键安装/同步 Skill、检测 `PATH` 覆盖、生成各客户端 MCP 配置。
- **6 格式公式图像导出引擎与原生导出弹窗（`⌥⌘E`）**。新增 PDF、SVG、纯矢量 EPS（自研 EPSF-3.0 矢量生成，通过 Ghostscript 核验）、PNG、TIFF（LZW 无损 + DPI 元数据）与 JPEG（强制不透明白底 + 质量滑块 + DPI）六种导出格式，支持最高 1200 DPI、行内紧凑盒切换与实时预览，CLI 与 MCP 同步开放。
- **单字符 / 局部选区正斜体独立控制**。支持在公式中选中任意单个或多个字母（如把脚标 `w` 单独设为正体），通过画布下方快捷条、右侧「字体与样式」顶部或格式菜单切换正体（`⌥⌘R`）、粗体（`⌘B`）、斜体（`⌘I`）、粗斜体（`⇧⌘B`）或恢复默认，不再牵连整条公式的全部变量。
- **全面性能、内存减负与 macOS 界面精修**。整机空闲常驻内存由 `405.8 MB` 降至 `293.0 MB`（**-27.8%**，`EquationFontMetrics` 改为按需启停、空闲 0 常驻）；2,000 行编号状态更新提速 677×，1,000 次打字同步提速 4.4×，50 条收藏缩略图桥接负载缩减 96.1%，SVG/PNG/PDF 渲染与 80 公式批量文档处理提速 32%–40%。全面打磨顶栏（去除多余方框）、模板栏、侧栏与检查器细节，并修复鼠标横向/纵向滚轮在模板工具条上不滚动的问题。
- **稳定性与体验修复（Word 原生组件 `0.0.46`）**。彻底排查并修复 Word 插入 `Bridge error: 1` 的 7 处根因（服务端增加已保存文档文本框增量容差、空光标相邻公式容差、会话与回执容量上限扩容、丢回执幂等恢复与快照池忙时可重试 503；Word 原生组件 `0.0.46` 增加断连自动重连唤醒与更稳健超时）；修复 Word / PowerPoint 插件状态检测在启动或点「检查连接」时自废代数导致卡在「尚未安装 Word 插件」的存量 Bug；在右侧「文档 → 编辑提醒」与「文件」菜单新增 **「草稿与未保存提醒」** 开关（默认关闭，不再每次返回 Word 弹窗打扰，同时保留写回结果未确认时的安全保护）。本版更新了 Word 原生组件 `0.0.46`，建议退出 Word 后安装。

- **Deep Windows MathType 7.8 parity & two-way round-trip verification.** Verified against real Windows MathType 7.8.0.0 across 80 formulas covering radicals, integrals, fractions, matrices, scripts, Greek, blackboard/calligraphic styles, and multi-line alignments (80/80 two-way open & edit, zero replacement glyphs, 200/200 spacing table entries matched, 75/80 exact baseline, 66/80 within ≤ 1 pt width/height). **Upfront note on fonts**: pixel-identical font matching with original MathType is not achievable because MathType’s commercial/proprietary fonts (Euclid, MT Extra, and Windows commercial metrics) cannot be bundled or redistributed due to licensing; Equation Lab aligns native MTEF font semantics, sizes, and spacing while rendering on macOS with open-source `STIX Two Math` and system fonts, keeping files cleanly editable back in Windows MathType.
- **Standalone Headless CLI (`equationlab`), stdio MCP Server & AI Integration Center.** Ships a GUI-free headless CLI and standard `stdio` MCP server for batch `.docx`/`.pptx` inspection, styling, numbering, conversion, and graphic export, published alongside standalone macOS native and cross-platform portable headless tarballs; paired with an upgraded Agent-First Skill and an in-app **AI & Agent Integration** panel with one-click Skill sync, `PATH` shadowing checks, and ready-to-copy MCP snippets.
- **6-format graphic export engine & native macOS export sheet (`⌥⌘E`).** Exports standalone equations to PDF, SVG, pure-vector EPS (EPSF-3.0, Ghostscript-verified), PNG, TIFF (LZW lossless with DPI metadata), and JPEG (opaque white background, quality slider, DPI) up to 1200 DPI with live preview and compact-inline toggle, exposed across GUI, CLI, and MCP.
- **Per-character / selection local style overrides.** Select any individual letter or range (e.g., making a single subscript `w` upright) and toggle upright (`⌥⌘R`), bold (`⌘B`), italic (`⌘I`), bold-italic (`⇧⌘B`), or default from the inline selection bar, Inspector, or Format menu without affecting all variables in the equation.
- **Broad performance, memory & macOS UI craft upgrades.** Reduces live idle RSS from `405.8 MB` to `293.0 MB` (**-27.8%**, with `EquationFontMetrics` spawned on demand instead of staying resident); accelerates 2,000-row numbering state updates by 677×, 1,000 typing syncs by 4.4×, cuts 50-favorite thumbnail bridge payloads by 96.1%, and speeds up SVG/PNG/PDF renders and 80-equation batch DOCX tasks by 32%–40%. Refines toolbar, shelf, sidebar, and inspector visuals (removing excessive toolbar boxes) and fixes horizontal/vertical mouse-wheel scrolling on the horizontal template strip.
- **Reliability & UX fixes (Word native helper `0.0.46`).** Eliminates 7 root causes behind Word insertion `Bridge error: 1` across the local service (saved-doc textbox count tolerance, empty-cursor adjacent-formula tolerance, higher session/receipt caps, idempotent lost-reply recovery, retryable 503 on busy snapshot pool) and Word native helper `0.0.46` (auto-reconnect & wake on transient socket drops plus hardened timeouts); fixes a pre-existing probe-generation self-invalidation bug that left Word/PowerPoint plugin status stuck at "not installed"; and adds an opt-in **Draft & Unsaved Prompts** toggle in the Document inspector and File menu (off by default, while keeping unconfirmed writeback safety guards). Quit Word before installing so helper `0.0.46` updates cleanly.

[下载 0.9.0 · Download 0.9.0](https://github.com/Ne1ther/EquationLab/releases/tag/v0.9.0)

## 0.8.8 · build126

- **大文档打开、刷新与提前写回提速 36%–55%**。将已保存大型 Word 文档的主 XML 解析从三次合并为一次，通过双 SHA-256 与防符号链接（`lstat + O_NOFOLLOW`）校验的私有投影复用结果并常驻有界 Worker，在 112 公式真实论文双进程离线基准中，冷启动首批 8 张缩略图耗时由 `1323 ms` 降至 `597 ms`（**-54.9%**），全部 112 张缩略图由 `2396 ms` 降至 `1532 ms`（**-36.1%**）；大文档未载完提前保存消除冷解析（`453 ms → 12.8 ms`，**-97.2%**），跨目标切换写回免重开 ZIP（**-43.6%**）。同步优化前端调度（全文请求与首帧验证并行、可视区缩略图双并发优先、同票据 `verifyOnly` 验活、普通保存单行增量更新）并保持 150 行大文档连续打字 0 重绘。
- **MathJax 单实例复用与内存减负 82.9%**。修复 `tagformat` / `mathtools` 全局注册表导致的 MathJax 实例累积泄漏（449 实例 → 1 个复用实例），长会话堆内存由 `131.35 MiB` 降至 `22.53 MiB`（**-82.9%**），新增 16 项 / 4 MiB 原始布局 LRU 缓存，预览与矢量 PDF 几何保持逐项一致。
- **Word 原生辅助组件 `0.0.45` 主线程减负与毫秒级写回唤醒**。移除空闲时的 1 Hz `CaptureWatch` 常驻定时器回调（前台空闲 6.5 秒定时回调 `6 次 → 0 次`，保留显式唤醒、输入法组字保护与后台 4 秒兜底）；为 `native-poll` 引入队列外有界事件长轮询与客户端断连撤权，隔离实测中保存写回至 Helper 收到回复由 `127.5 ms` 降至 `0.44 ms`（ACK `129.4 ms → 0.98 ms`，插入续发 `203 ms → 0.037 ms`），同时兼容旧服务端退避且消除冗余收尾清理；新增后台串行编码队列将分段剔图、DEFLATE、Base64 与大 JSON 序列化移出 Word 主线程（8 段大文档主线程累计占用 **-87.6%**）。同步新增前台切换代次 `activeRevision`、服务端原子取消 `onlyQueued`、选区/`rebind` 快照升级重算与 `verifyOnly` 线性化重开裁定，加固多文档切窗与并发取消稳定性。
- **深色模式视觉统一与功能区图标优化**。将 Word 功能区 `Equation Lab` 按钮更新为透明底品牌 `e²`（主蓝 `e` + 橙色渐变 `²`，保留原 `vbaProject.bin` 字节不变），消除 Word 暗色模式对中性灰反色发灰及外圈底块问题；将编辑区 WKWebView 改为透明底与深色半透叠层卡片，使标尺、画布外缘、结构栏与两侧原生 macOS 窗口底色完全统一。本版更新了 Word 原生组件与功能区模板，建议退出 Word 后安装。

- **36%–55% faster large-document opening, refresh, and early writeback.** Consolidates saved-DOCX main XML parsing from three passes into one via a reusable bounded worker and symlink-hardened (`lstat + O_NOFOLLOW`) private snapshot projection: in offline dual-process benchmarks on a 112-equation manuscript, cold first-8 thumbnails drop from `1323 ms` to `597 ms` (**-54.9%**) and all 112 thumbnails drop from `2396 ms` to `1532 ms` (**-36.1%**); early save before full-document readiness eliminates cold parsing (`453 ms → 12.8 ms`, **-97.2%**), and cross-target saves reuse the shared snapshot (**-43.6%**). Parallelizes full-document loading with first-frame validation, prioritizes visible thumbnails (2 concurrent batches), uses `verifyOnly` for same-ticket reopens, and preserves 0 sidebar/inspector/shelf redraws during 150-row continuous typing.
- **82.9% lower long-session MathJax heap memory.** Reuses a single MathJax `TeX` instance with cleanup instead of accumulating instances in global registries (449 → 1 instance, heap `131.35 MiB → 22.53 MiB`, **-82.9%**) and adds a 16-entry / 4 MiB raw-layout LRU cache with identical SVG/PNG/PDF output.
- **Word native helper `0.0.45`: zero idle 1 Hz timer callbacks, ~1 ms writeback wakeup, and background encoding.** Removes idle 1 Hz `CaptureWatch` polling (`6 → 0` foreground idle callbacks over 6.5 s while keeping explicit wakeup, IME composition guard, and 4 s background reconciliation); introduces out-of-queue bounded `native-poll` event waiting with client-disconnect abort guards, cutting isolated save-to-helper latency from `127.5 ms` to `0.44 ms` (ACK `129.4 ms → 0.98 ms`, insertion poll gap `203 ms → 0.037 ms`) while backing off cleanly on legacy servers; offloads multi-chunk image stripping, DEFLATE, Base64, and large JSON serialization off Word's main thread (**-87.6%** main-thread time). Hardens concurrency with monotonic foreground `activeRevision`, atomic `onlyQueued` cancellation, snapshot-upgrade single retry on selection/rebind saves, and linearized `verifyOnly` reopen handling.
- **Dark-mode visual consistency and refreshed Word Ribbon app icon.** Updates the Word Ribbon `Equation Lab` button to a transparent brand `e²` icon (blue `e` + orange `²`, keeping `vbaProject.bin` byte-for-byte intact) so macOS Word Dark Mode no longer inverts charcoal ink or adds a pale sticker box; makes the native WKWebView surface transparent with translucent dark cards so the ruler, canvas surrounds, structure bar, and native macOS window chrome share one unified tone. This release updates the Word native helper and Ribbon template; quit Word before installing.

[下载 0.8.8 · Download 0.8.8](https://github.com/Ne1ther/EquationLab/releases/tag/v0.8.8)

## 0.8.7 · build125

- **双线体 `\mathbb{}` 与花体 `\mathcal{}` 统一经典衬线数学字形（#7）**。保持底层 MTEF 二进制字节与 Windows MathType 兼容不变，将 Mac 端 SVG / PNG / Word 矢量 PDF 预览中的 `Euclid Math Two`（`\mathbb{A–Z}`）与 `Euclid Math One`（`\mathcal{A–Z}`）统一改用内置开源 MathJax AMS 衬线黑板粗体与 Calligraphic 矢量轮廓（Apache-2.0），彻底消除缺失商业字体时回退为 Helvetica / Menlo 等宽字体 / Apple Symbols 或细线无衬线紧贴方括号的问题；补充跨字体相邻斜体与上标轮廓避让，确保 `\mathbb{Q}f`、`\mathcal{A}x`、`\mathcal{D}^f` 等组合零笔画重叠。
- **数字等式与多行 `aligned` 等号左右间距对称修复（#7）**。移除等号后接数字的过度压缩特例，改为按真实边缘墨迹对称平衡左右间隙：`v = 1 m/s`、`v = 2 m/s`、`1 = 1^2`、`x_1 = 2` 等单行与复合上下标公式等号左右精确一致，`\begin{aligned} v &= 1 \\ v &= 2 \end{aligned}`、`x_1 &= 1^2` 等多行等式在保持等号列严格垂直对齐的同时实现逐行左右平衡，并完整联动自定义运算符间距偏好。
- **离线 WebKit CI 超时加固**。放宽 `desktop-preview-panels.test.mjs` 中的 `swiftc` 编译超时阈值，减少 macOS 共享 runner 并发构建下的偶发超时抖动。

- **Unified classic serif `\mathbb{}` & `\mathcal{}` outlines on macOS (#7).** Keeps underlying MTEF bytes untouched for Windows MathType compatibility while mapping `Euclid Math Two` (`\mathbb{A–Z}`) and `Euclid Math One` (`\mathcal{A–Z}`) in macOS SVG, PNG, and Word vector PDF previews to bundled open-source MathJax AMS blackboard-bold and Calligraphic vector outlines (Apache-2.0), eliminating mixed Helvetica / Menlo / Apple Symbols fallbacks and tight bracket spacing; extends cross-font outline clearance so adjacent italics and superscripts (such as `\mathbb{Q}f`, `\mathcal{A}x`, `\mathcal{D}^f`) render with zero stroke overlap.
- **Symmetric equals-sign spacing across numbers, scripts, and `aligned` rows (#7).** Replaces the over-compressed equals-to-digit rule with ink-edge balancing so `v = 1 m/s`, `v = 2 m/s`, `1 = 1^2`, `x_1 = 2`, and multi-line `aligned` rows maintain symmetric left/right clearance while preserving exact column alignment and operator-spacing preferences.
- **More resilient macOS WebKit CI timing.** Widens the `swiftc` compile timeout in `desktop-preview-panels.test.mjs` to avoid spurious timeouts on busy macOS runners.

[下载 0.8.7 · Download 0.8.7](https://github.com/Ne1ther/EquationLab/releases/tag/v0.8.7)

## 0.8.6 · build124

- **长文档批量排版去重提速与 DOCX 引擎加固**。批量改字号/字体与一键瘦身改用按唯一公式与渲染参数去重缓存（8 MiB 预算逐项 FIFO 淘汰），并复用关系 ID / 文件名分配器与全故事字段书签索引：160 条（10 种复杂公式）统一改 14 pt 实测总耗时由 `5.26 s` 降至 `1.02 s`（下降约 **80.7%**，渲染助手调用 `320 → 10` 次），500 条不同公式提速 **13.8%**。同步修复三项存量 DOCX 边界：按主文档 `.rels` 关系统一枚举全故事部件（涵盖非标准文件名页眉/页脚的书签与 REF 更新）、OPC ZIP 部件与 Override 大小写不敏感防重名、以及窄页页眉/页脚与保留首行缩进（含样式继承）段落的精确限宽。
- **行内紧凑盒二次编辑全链路保持与 AI Skill 补齐**。修复 v0.8.5 新建紧凑行内公式在单条编辑、批量编辑及 Word 实时写回后弹回 `18 pt` 重新撑行的问题；统一完整检查、预检、单改/批改与 Word RPC 的段落分类，基于样式链制表位继承与 `<w:tab/>` 槽位纯结构判定保护所有居中与静态编号公式。AI Skill 同步开放 `create` 默认行内紧凑（可传 `false` 关闭）与 `typography` 独立/联合 `compactInline` 瘦身。
- **Word 文档三态绑定（#7）与 PowerPoint 实例代次保护**。明确区分文件副本、Word 实时文档与单公式会话，修复从文件副本切回 Word 实时文档被误禁用的问题，副本侧栏新增一键连接回 Word 实时文档入口；双击单公式带有效锚点时自动尝试一次安全重绑。PowerPoint 引入 Word/PPT 共享编辑代次与每文稿 `openGeneration`，封死迟到快照覆写新会话及同路径关闭重开后的旧目录激活竞态；磁盘回退显示「当前显示上次保存版本」，页数变化后台刷新改为 `10s → 20s → 40s` 有限退避重试。
- **多行 LaTeX 行距保真与收藏夹完整闭环**。支持 `aligned`、`align*`、`split` 与顶层 `\\[6pt]` 编码、解码与结构编辑往返（修复顶层 `[6pt]` 被编成可见文本及分组 `{=}` 错列），拒绝无法表达的 `\hline`，并修复 MathLive 归一化 LaTeX 叠加原字号提交时丢失嵌套 MTEF 注释的问题。收藏夹无损迁移旧数据、上限扩至 50 条，新增**星标一键切换收藏 / 取消收藏**（独立轻量观察状态，翻转与打字期间模板栏/侧栏/检查器保持 0 额外重绘）、右键重命名（限 128 字符）/取消收藏与顶部收藏条深色缩略图适配；文档预检 0 可应用改动时禁用保存按钮，检查器点击「文档工具」一次直达滚动到位。

- **Batch typography deduplication speedup and DOCX engine hardening.** Deduplicates batch typography previews by unique formula and rendering parameters with an 8 MiB FIFO eviction budget, pooled relationship/media allocators, and shared story/bookmark/field indices: 160 repeated complex equations changed to 14 pt drop from `5.26 s` to `1.02 s` (**-80.7%**, `320 → 10` renderer calls) and 500 unique equations run **13.8%** faster. Also fixes three legacy DOCX edge cases: enumerating all story parts from `.rels` relationships (covering non-standard header/footer names for bookmark ambiguity checks and REF updates), ASCII case-insensitive OPC part/Override deduplication, and accurate width clamping for narrow headers/footers and paragraphs retaining first-line indentation (including style inheritance).
- **Compact inline box persistence across edits and AI Skill parity.** Keeps compact inline equations compact through single edits, batch edits, and live Word saves instead of snapping back to `18 pt`; unifies classification across inspection, preflight, fast edits, and Word RPC using inherited tab-stop resolution and tab-slot structural layout so centered and static-numbered equations stay classic. Brings `compactInline` to the AI Skill CLI (`create` defaults to compact inline with opt-out; `typography` supports standalone and combined tightening).
- **Word three-state binding (#7) and PowerPoint open-generation protection.** Separates file-copy, live-Word, and single-formula states to fix returning from copies to live Word, adds a quick reconnect control in copy mode, and safely auto-rebinds anchored single-formula opens once. Adds shared Word/PPT editing epochs and per-open `openGeneration` verification across snapshots and row activation to stop delayed captures or reopen races; surfaces disk-fallback notices and uses bounded `10s → 20s → 40s` backoff refresh.
- **Multiline LaTeX row spacing fidelity and complete favorites management.** Supports `aligned`, `align*`, `split`, and top-level `\\[6pt]` round-trips (fixing visible `[6pt]` leakage and grouped `{=}` alignment shifts), rejects unsupported `\hline` in piles, and preserves nested MTEF comments under MathLive-normalized submissions with typography patches. Upgrades favorites with lossless migration, 50-item capacity, **one-click star toggle** (isolated lightweight state with zero extra template-shelf/sidebar/inspector redraws), right-click rename (128-char cap) / remove, and dark-mode shelf thumbnails; disables Save Copy on zero-change preflights and auto-scrolls directly to Document Tools from other inspector tabs.

[下载 0.8.6 · Download 0.8.6](https://github.com/Ne1ther/EquationLab/releases/tag/v0.8.6)

## 0.8.5 · build123

- **行内紧凑盒（防撑行）默认开启**。新建**行内公式**默认启用紧凑包围盒：上下透明留白收紧至 `0.5 pt`、左右保留 `1.0 pt` 防斜体切边，按真实矢量墨水收敛高度并写入精准基线下移 `<w:position>`，在 Word 1.5 倍等行距正文中不再额外撑开行高；**独立居中**与**编号公式**保持原版 MathType 7.8 `+2 pt` 留白不变，双击原地编辑已有公式继续保留原基线不飘移。
- **右侧「文档」面板持久化开关**。在右侧 `文档 → Word 编排 → 公式位置` 下方新增原生开关 **「行内紧凑防撑行」**（默认开启并持久化记忆，接入细粒度状态隔离不影响大文档打字性能），需要时可随时切回原版 MathType `+2 pt` 留白。
- **存量文档一键「瘦身全文行内公式（另存副本）」**。在 `文档 → 应用当前公式样式…` 中新增 **「瘦身全文行内公式（防撑行 · 另存副本）」**，自动识别正文里的行内公式并批量压缩预览框尺寸与 `<w:position>` 基线，自动跳过独立居中与编号公式，原 MTEF 二进制字节不变，二次运行幂等；使用「全文公式（另存副本）」批量修改字体字号时，只要开关处于开启状态也会一并收紧行内公式。

- **Compact Inline Box enabled by default.** Newly inserted **inline equations** now use tight vertical padding (`0.5 pt` top/bottom, `1.0 pt` left/right to protect italic overhangs) fitted to actual vector ink with precise `<w:position>` baseline lowering so Word body paragraphs (such as 1.5x line spacing) are no longer pushed apart; **centered display** and **numbered equations** keep classic MathType 7.8 `+2 pt` padding, and double-click in-place edits retain their existing baselines.
- **Persisted toggle in the Document inspector.** Adds a native **Compact inline box** switch under `Document → Word layout → Placement` (on by default, persisted across sessions, and isolated from keystroke redraws) so you can return to classic MathType padding whenever needed.
- **One-click batch tightening for existing manuscripts.** Adds **Tighten inline equations (Save copy)** under `Document → Apply current equation style…` to automatically detect inline equations in saved `.docx` files and compact their preview boxes and `<w:position>` baselines while skipping display/numbered equations and leaving MTEF bytes untouched (idempotent on repeat runs). Running full-document batch typography with the toggle enabled also tightens inline equations in the same pass.

[下载 0.8.5 · Download 0.8.5](https://github.com/Ne1ther/EquationLab/releases/tag/v0.8.5)

## 0.8.4 · build122

- **原生 macOS 界面精修与编辑体验打磨**。顶部工具栏、侧栏与模板栏换装 16×16 双色矢量图标、渐进连续圆角与柔和悬浮微动效；顶栏启用与 `e²Lab` 图标呼应的 6 条横纹 `Equation Lab` 字标；预览画布支持自动跟随深浅色外观，新增底部 4 模式视图切换（分栏 / 预览 / LaTeX / 专注）与粘贴自动去 LaTeX 定界符；右侧「文档」面板合并重复编号卡片、精简帮助文案，并统一 5 家 AI 客户端官方图标为圆角徽章；保存写回 Word 后保留当前选中公式定位，并减少切公式与回写时的窗口闪烁。
- **大文档公式编辑区流畅度优化**。将 SwiftUI 侧栏、右侧检查器与顶部模板栏拆分为细粒度状态源，连续打字时 100+ 公式文档侧栏与 30 项间距面板 0 重绘；打字期与校验期自动暂停后台缩略图渲染，停打 600 ms 后平滑恢复；用脏标记缓存消除 `publishWorkbenchState()` 按键期 O(N) 扫描与重复 DOM 查询。
- **Word 插件功能区 Kubai 线性双色升级与模板更新检测**。19 枚 Word Ribbon 功能按钮按 `kubai-line` 线性双色规范重绘（克制单主色蓝，深浅色 Word 同时清晰耐看），主按钮保留原版 `e²Lab` 品牌圆角标；将高频的「插入引用」「更新编号」「文档公式」升为大图标，消除两个 `3+1` 落单列（保留原 `vbaProject.bin` 字节不变）。同时增强 App 侧 Word 插件状态检测，能自动识别 `.dotm` 模板或原生组件哈希落后并提醒一键更新。本版更新了 Word 插件模板，建议退出 Word 后安装。

- **Native macOS workbench polish and editing ergonomics.** Upgrades toolbar, sidebar, and shelf controls with 16×16 duotone vector icons, progressive continuous corners, and subtle hover motion; adds the 6-bar striped `Equation Lab` wordmark matching the `e²Lab` icon; adds light/dark adaptive preview backdrop, a 4-mode bottom canvas switcher (Split / Preview / LaTeX / Focus), and smart `⌘V` LaTeX delimiter stripping; streamlines the right-hand Document inspector and unifies all 5 official AI client icons into continuous-corner badges; retains the selected equation after saving back to Word while reducing switching flicker.
- **Large-document formula typing performance.** Splits SwiftUI sidebar, inspector, and template shelf subscriptions into granular stores so typing in 100+ equation manuscripts triggers zero sidebar/inspector redraws; pauses background thumbnail rendering during active typing/validation and resumes after a 600 ms cooldown; replaces keystroke-path O(N) sidebar and typography DOM scans with dirty-flag caching.
- **Kubai line-duo Word Ribbon refresh and template update detection.** Redraws all 19 Word Ribbon functional buttons in `kubai-line` dual-tone blue calibrated for both Dark and Light Word while keeping the original `e²Lab` mark on the main button; promotes Insert Reference, Update Numbers, and Document Equations to large buttons to eliminate orphan `3+1` columns (with `vbaProject.bin` preserved byte-for-byte). Also upgrades Word add-in update detection to check both bundle tree and `.dotm` template SHA-256 hashes so outdated Ribbon templates are flagged automatically. Quit Word before installing so the updated Ribbon template syncs cleanly.

[下载 0.8.4 · Download 0.8.4](https://github.com/Ne1ther/EquationLab/releases/tag/v0.8.4)

## 0.8.3 · build121

- **与 Windows MathType 7.8 视觉深度对齐与渲染修复**。定积分与多重积分改用内置开源 `STIXTwoMath-Regular` 直立光学大号造型，消除分式与根式的双重缩字，统一数学中轴、矩阵行距与 `LineBox` 基线（同文档 12 pt 实测更贴齐 Windows MathType 7.8，细微间距仍非逐像素等价）；同步修复字体缓存污染与无轮廓字符静默留白。
- **Word 原生插件与工作区可靠性加固**。修复首次自动发现文档失败后的锁死并加入有界退避重试；目录拉取遇到瞬时 RPC 报错时保留已有列表不误清；支持从单公式会话重新绑定所属文档的全文公式目录，同时严格校验原文档锚点防止误绑到另一份同字节文档；消除自动切换文档覆盖未保存草稿的竞态，并隔离重开编辑器失败以免覆盖已成功的保存回执。
- **PowerPoint 原生插件加固与写回状态一致性**。PowerPoint 插入与双击激活绑定当前打开的文稿实例与 `SlideID`（叠加 `shapeId`、`requestId` 与内容 SHA-256 核验），抗幻灯片重排、防跨文稿或重开同名文件错绑；大文稿改用 64 MiB 前置大小校验与后台快照读取。Word 与 PowerPoint 的 `SaveObject` 写回失败时先尝试完整回滚，若已通知宿主或无法确认完整回滚则诚实回报未确认状态，同时修复 PPT 失败分支的会话清理。本版包含新版 Word 与可选 PowerPoint 原生组件，安装后请退出 Office 并更新对应插件。

- **Deeper Windows MathType 7.8 visual parity and rendering fixes.** Definite and multiple integrals now use bundled open-source `STIXTwoMath-Regular` upright optical glyphs, eliminating double shrinking in fractions and radicals while aligning the math axis, matrix row spacing, and `LineBox` baselines closer to Windows MathType 7.8 (same-document 12 pt checks; minor spacing differences remain and it is not a pixel-for-pixel clone). Also fixes font cache pollution and silent blank glyphs when outlines are missing.
- **Word native plugin and workspace hardening.** Fixes initial document auto-discovery stalls with bounded backoff retries, preserves the existing equation catalog on transient RPC errors, and allows rebinding single-equation sessions to the full document list while strictly verifying the original document anchor against same-byte copies in another file. Eliminates auto-switch races that could clear unsaved drafts and isolates editor reopen failures from prior successful save acknowledgements.
- **PowerPoint native plugin hardening and save-state honesty.** PowerPoint insertion and double-click activation now bind to the open presentation instance and `SlideID` (with `shapeId`, `requestId`, and content SHA-256 checks) to survive slide reordering and prevent cross-deck or reopened-file mismatches, with 64 MiB pre-checks and background snapshot reads for large decks. Both Word and PowerPoint attempt full rollback on `SaveObject` failure and honestly report an unconfirmed state whenever rollback cannot be guaranteed, alongside fixing PowerPoint session cleanup on failure. Both Word and optional PowerPoint native components are updated in 0.8.3—quit Office and update your plugins after installing.

[下载 0.8.3 · Download 0.8.3](https://github.com/Ne1ther/EquationLab/releases/tag/v0.8.3)

## 0.8.2 · build120

- **大文档加载、批量排版与界面零卡顿优化**。Word 100 公式缩略图加载约快 4×，PowerPoint 缩略图改为首屏 8 张按需懒加载；批量改字号/样式复用字体表并复写预检阶段已生成的预览，耗时约降为原来的 1/1.7；单条写回确认改为文件事件唤醒（ACK 感知约 1 ms），Swift 管道接收大响应优化为线性时间；右侧栏 `样式 | 排版 | 文档` 切换、顶部外观菜单与 Office 插件窗口完成状态解耦与惰性挂载，长文档下切换与弹层不再牵连侧栏重绘。
- **三态外观主题与 Word 预览「深底」智能暗墨适配**。支持在工具栏和 `显示 → 外观` 菜单切换**跟随系统 / 浅色 / 深色**，原生壳、弹窗与公式画布同步生效；Word 排版预览「深底」升级为深炭底 `#1b1e24`，自动采样墨水亮度——普通黑字和深色公式在深底上柔白反色且保留彩色色相，专门为深色 PPT 写的白色/浅色公式直接原色呈现，导出与写回始终保持公式原色和透明背景。
- **AI Skill 精简增强与工具栏自动检测更新**。`SKILL.md` 精简至 32 行，新增 `inspect-pptx` 盘点 PowerPoint 公式、`typography` / `numbering` 单进程快速批量执行，以及 `inspect --summary/--offset/--limit/--errors-only` 长文档摘要与筛选；顶部 `AI` 按钮后台静默检测本机已安装 Skill 是否落后于当前版本，有更新时显示蓝点并在气泡内一键原地同步。

- **Large-document performance and zero-lag UI switching.** Word 100-equation thumbnail loading is ~4x faster and PowerPoint thumbnails load lazily beyond the first 8 slides; batch typography changes reuse font tables and preflight previews (~1.7x faster); live save acknowledgements switch to event-driven wakeups (~1 ms) and Swift pipe reads scale in O(N); decoupled inspector tabs, appearance menu, and Office plugin sheet prevent full-sidebar redraws on long documents.
- **System / Light / Dark appearance and smart dark-backdrop preview.** Switch between **System**, **Light**, and **Dark** from the toolbar or **View → Appearance** with instant sync across native chrome, sheets, and the equation canvas. The preview dark backdrop now uses charcoal `#1b1e24` with luminance sampling so ordinary dark ink stays readable while preserving hues, light slide ink stays untouched, and exported/saved equations always keep their original colors and transparent background.
- **Streamlined AI Skill and toolbar update sync.** Trims `SKILL.md` to 32 lines, adds `inspect-pptx` for PowerPoint decks, single-process batch `typography`/`numbering`, and `inspect --summary/--offset/--limit/--errors-only` for large files. The toolbar **AI** button quietly checks whether your installed Skill is behind the bundled version, shows a blue badge when an update is available, and syncs in place in one click.

[下载 0.8.2 · Download 0.8.2](https://github.com/Ne1ther/EquationLab/releases/tag/v0.8.2)

## 0.8.1 · build119

- **修复 Word 顶栏章节分节符编号重置（#7）**。通过 Word 顶栏插入章节分节符时，会自动附带 `MTEqn` 重置标记，使新章节后的公式序号正确从 `.1` 重新起号（如第 2 章从 `2.1` 开始）。
- **矢量 PDF 预览的 TrueType 真字体渲染**。在生成 Word 预览的矢量 PDF 时，对 `glyf` TrueType 字体采用子集真字体矢量绘制，OTF/CFF 延展括号与线条结构继续保持精确路径绘制，提升 Word 屏幕上的公式清晰度并保持双层矢量兼容。
- **AI Skill 面板新增 WorkBuddy 原生接入**。支持一键将共享 Skill 软链至 `~/.workbuddy/skills/equation-lab` 并展示 WorkBuddy 官方图标，客户端面板同步整理为对称的 2×3 网格布局。
- **组件库定制双色矢量图标与卡片质感**。组件库 6 大分类、顶部功能区（收藏公式、全部结构/字母、标尺、公式菜单）换装 16×16 定制双色面性矢量图标，替换「自定义矩阵」图标为带 `+` 角标的细线括号矩阵，并微调模板卡片的深浅色边框与悬停层次。

- **Fixes Word ribbon chapter break numbering reset (#7).** Inserting a chapter break from the Word ribbon now resets `MTEqn` so equations in the new chapter restart cleanly from `.1` (for example, `2.1` after chapter 2).
- **TrueType real-font rendering in vector PDF previews.** Uses embedded TrueType font subsets for `glyf` glyphs in vector PDF previews while keeping OTF/CFF stretched delimiters and structural strokes as vector paths, improving on-screen sharpness in Word while preserving dual-layer vector compatibility.
- **Native WorkBuddy support in AI Skill setup.** Adds one-click linking to `~/.workbuddy/skills/equation-lab` with the official WorkBuddy icon and arranges the client setup cards into a symmetric 2×3 grid.
- **Custom duotone vector icons and card polish in the component library.** Replaces generic symbols across the 6 template categories and top shelf actions with custom 16×16 duotone vector icons, adds a refined bracketed Custom Matrix tile, and polishes template card surfaces in both light and dark modes.

[下载 0.8.1 · Download 0.8.1](https://github.com/Ne1ther/EquationLab/releases/tag/v0.8.1)

## 0.8.0 · build118

- **可选 PowerPoint for Mac 原生公式插件**。正式安装包默认仍只安装 App 与 Word 插件；需要时可在 App 的 **Office 插件** 面板确认权限与风险后一键安装或移除 PowerPoint 插件。支持双击原地编辑已有 MathType 公式、深色幻灯片透明排版、自动发现已打开的演示文稿并列出全幻灯片公式目录；授一次系统管理员权限写入 `EquationLab.reg` 后即可解锁顶栏新建公式（跳过授权仍可双击编辑）。
- **Windows / Mac MathType 7.8 排版一致性**。对齐公式 2 pt 图片边界留白、整点取整、`LineBox` 定位与模板基底上标的数学轴对齐，引入 STIX Two Math 13 档可拉伸定界符，修复带撇号函数名（如 `tanh'(x)`）及 Word 编辑回写焦点切换。
- **双宿主界面、流畅度与 AI Skill 核验**。工具栏右上角新增 Word + PowerPoint 合并式叠放状态按钮，优化动画与空闲轮询开销、缩略图后台解码，并在 **AI Skill** 面板点击检测时直接核验手工符号链接状态。

- **Optional PowerPoint for Mac native equation plugin.** The main installer continues to install only the app and Word plugin by default. When needed, install or remove the optional PowerPoint plugin from the app’s **Office Plugins** panel after reviewing permissions and risks. Supports double-click in-place editing of existing MathType equations, transparent rendering on dark slides, automatic discovery of open presentations with a slide-by-slide equation list, and ribbon insertion once `EquationLab.reg` is installed with one administrator authorization (skipping authorization still leaves double-click editing working).
- **Windows / Mac MathType 7.8 layout parity.** Aligns 2 pt picture padding, whole-point ceiling bounds, `LineBox` sizing, and template-base superscript math-axis placement, adds 13-size STIX Two Math stretched delimiters, and fixes primed function names (such as `tanh'(x)`) and Word focus handoff.
- **Dual-host toolbar, smoothness & AI Skill checks.** Unifies the Word + PowerPoint toolbar status control, reduces idle polling and main-thread thumbnail decoding overhead, and verifies manual AI Skill symlinks directly on check.

[下载 0.8.0 · Download 0.8.0](https://github.com/Ne1ther/EquationLab/releases/tag/v0.8.0)

## 0.7.13 · build117

恢复 22 条原版 MathType 求和与 min/max 公式的编辑。修复大运算符模板变体、嵌套字号与脚标，统一复制到剪贴板的 LaTeX，并修复双限和单限积分及 `\overgroup` 的回导。

Restores editing for 22 original MathType sum and min/max equations. Fixes large-operator template variants, nested sizes and scripts, makes copied LaTeX consistent, and fixes reimport of integrals with one or two limits and `\overgroup`.

[下载 0.7.13 · Download 0.7.13](https://github.com/Ne1ther/EquationLab/releases/tag/v0.7.13)

## 0.7.12 · build116

更新下载现在会持续显示进度，失败时会说明原因，「关闭 App 并更新」会自动关闭更新窗口并启动安装。新公式使用 Windows 11 自带字体显示中日韩和扩展文本。独立草稿插入 Word 时会保护已经修改过的编号设置，同时修复了含注释公式的编辑和预览黑块。

Downloads now show progress and explain failures. Quit & Install dismisses the update window and starts the installer. New equations use built-in Windows 11 fonts for CJK and extended text. Inserting a standalone draft into Word protects edited numbering settings. This release also fixes editing equations with comments and black-box previews.

[下载 0.7.12 · Download 0.7.12](https://github.com/Ne1ther/EquationLab/releases/tag/v0.7.12)

## 0.7.11 · build115

可以从公式侧栏定位到 Word 原文。更新修复了 Word 中公式插入、大公式保存和 LaTeX 粘贴的问题，改善了公式缩略图和符号显示。

You can reveal an equation in Word from the sidebar. This update fixes equation insertion, saving large equations in Word, and pasting LaTeX, and improves equation thumbnails and symbol rendering.

[下载 0.7.11 · Download 0.7.11](https://github.com/Ne1ther/EquationLab/releases/tag/v0.7.11)

## 0.7.10 · build114

修复带大型嵌入对象的长 Word 文档在侧栏停在第一条公式的问题。侧栏分批显示公式和已读到的正文编号，全文核对期间可以搜索已载入的条目。核对结束后，进度提示变成勾选。更新还整理了文档工具入口和 AI Skill 安装面板。

Long Word documents with large embedded objects now display equations and available numbers in batches. You can search loaded rows while Equation Lab checks the full document. A checkmark appears when the check finishes. This update also reorganizes the document tools and AI Skill setup.

[下载 0.7.10 · Download 0.7.10](https://github.com/Ne1ther/EquationLab/releases/tag/v0.7.10)

## 0.7.7 · build111

修复不同版本 WebKit 下的 Word 排版预览缩放。放大宽公式或高公式后，可以横向和纵向滚动查看完整公式。

Fixes Word layout preview zoom differences across WebKit versions. Wide and tall equations remain fully reachable by scrolling horizontally and vertically after zooming in.

[下载 0.7.7 · Download 0.7.7](https://github.com/Ne1ther/EquationLab/releases/tag/v0.7.7)

## 0.7.6 · build110

- **草稿保护。** 新建、打开副本和切换公式前会提示处理未保存的编辑。草稿恢复涵盖编号、排版和原生字符替换。
- **Word 编号。** 在仍使用旧 Equation Lab 编号的文档里，首次保存编号格式前会提示确认把全文编号字段转换为共享 MathType 编号。已使用共享编号的文档继续按当前公式更新编号格式。
- **公式列表。** 打开 DOCX 副本时先显示公式目录，缩略图随浏览加载。文档和收藏夹分别记住搜索条件。
- **标尺和 PDF。** 修复从制表位侧边拖动时的跳位，圆角公式框导出矢量 PDF 时保留圆角。

在桌面版 Word 的 30 公式共享编号副本中，第 9 式从 `(1.9)` 改为 `(1-9)`，对应的 `REF` 引用随之更新。99 个 `SEQ` 域、其余 29 式的编号结构、全部 30 个公式的 OLE 数据与书签，以及对照 `REF` 均保持原样。

- **Draft protection.** The app prompts before replacing unsaved edits when you start a draft, open a copy, or switch equations. Recovery includes numbering, layout, and native character replacements.
- **Word numbering.** The first format save in a document with legacy Equation Lab numbering asks for confirmation before converting its numbering fields to shared MathType numbering. In documents already using shared numbering, the format change applies to the current equation.
- **Equation list.** DOCX copies show the equation list first and load thumbnails as you browse. Documents and Favorites keep separate search terms.
- **Ruler and PDF.** Tab stops no longer jump when grabbed off center. Vector PDF export preserves rounded equation boxes.

In a 30-equation Word for Mac test copy using shared numbering, equation 9 changed from `(1.9)` to `(1-9)` and its `REF` updated. All 99 `SEQ` fields, the other 29 numbering structures, all 30 equation OLE payloads and their bookmarks, and the control `REF` were unchanged.

[下载 0.7.6 · Download 0.7.6](https://github.com/Ne1ther/EquationLab/releases/tag/v0.7.6)

## 0.7.5 · build109

- 修复 Word 保存后重新打开公式时偶尔出现的旧编号，结束编辑后会自动刷新。
- 修复 AI Skill 面板卡顿。手工添加的链接会显示为「待核验」，连接说明和导出可直接打开。
- 减少空闲查询和收藏缩略图的开销，改善部分 Word 文档的编号与排版设置读取。

- Fixes stale equation numbers when reopening a formula after saving in Word. Numbering refreshes automatically when editing ends.
- Fixes stalls in the AI Skill panel. Manual links are shown as unverified, and setup instructions and export remain available.
- Reduces idle polling and favorite thumbnail overhead, and improves how numbering and layout settings are read in some Word documents.

[下载 0.7.5 · Download 0.7.5](https://github.com/Ne1ther/EquationLab/releases/tag/v0.7.5)

## 0.7.4 · build108

- 加快未保存的长 Word 文档读取，缩略图后台生成时优先响应公式编辑和写回。
- 改善公式内容和编号一起更新时的定位，以及编号变更后的自动刷新。
- 修复标尺拖拽误删和文字输入撤销，优化更新包复用与 AI Skill 链接状态。

- Loads unsaved Word documents faster and prioritizes editing and saving over thumbnails.
- Improves target selection when saving equation content and numbering together, and automatically refreshes numbering when needed.
- Fixes ruler drag and text undo, and improves update package reuse and AI Skill link status.

[下载 0.7.4 · Download 0.7.4](https://github.com/Ne1ther/EquationLab/releases/tag/v0.7.4)

## 0.7.3 · build107

- 修改现有单条 Word 公式的编号格式后，列表只更新这一条的编号，保留其余公式和缩略图。取消编辑后重新打开也会沿用已核对的列表，常规流程中无需手动刷新。
- 标尺支持撤销与重做、还原制表位及就地用法提示。现在可以分别删除旧恢复草稿和取消当前编辑。
- 减少 Word 读取公式时的界面重绘干扰，并在安装内置更新前更明确地提示需先退出 Word 或结束当前编辑。

- Changing the numbering format of an existing Word equation updates only that item's number in the list while keeping other rows and thumbnails intact. Reopening after cancelling also reuses the verified list, so routine editing does not require a manual refresh.
- The equation ruler now supports undo and redo, reverting tab stop changes, and inline help. You can delete an older recovery draft and cancel the current edit separately.
- Reduces UI redraw interference while reading equations from Word and clarifies pre-install update prompts when Word is running or an edit is in progress.

[下载 0.7.3 · Download 0.7.3](https://github.com/Ne1ther/EquationLab/releases/tag/v0.7.3)

## 0.7.2 · build106

修复「适合窗口」模式下公式和标尺闪动、空闲时 CPU 占用偏高的问题。修改单条 Word 公式的编号格式后，侧栏会保留公式列表和缩略图，可直接点回刚编辑的公式。

---

Fixes equation and ruler flicker and high idle CPU usage in Fit to Window. After changing a Word equation's numbering format, the sidebar keeps the equation list and thumbnails so you can reopen the edited equation directly.

[下载 0.7.2 · Download 0.7.2](https://github.com/Ne1ther/EquationLab/releases/tag/v0.7.2)

## 0.7.1 · build105

在 **AI → 安装或导出 Skill…** 选择 Codex、Claude Code、Antigravity 或 DeepSeek Harness。四个客户端共用一份本地 Skill，其他客户端也可复制连接说明或导出文件夹。彩色 AI 按钮直接打开使用指引。

---

Choose Codex, Claude Code, Antigravity, or DeepSeek Harness under **AI → Install or Export Skill…**. The four clients can share one local Skill. Copy setup instructions or export the Skill folder for other clients. The colorful AI button opens the guide directly.

[下载 0.7.1 · Download 0.7.1](https://github.com/Ne1ther/EquationLab/releases/tag/v0.7.1)

## 0.7.0 · build104

- **本地 AI Skill**。工具栏点 **AI → 安装或导出 Skill… → 安装到 Codex**，即可用 `$equation-lab` 检查 Word 公式、编号和引用，或批量编辑后另存副本。也可以导出给同一台 Mac 上支持 Skill 的客户端。
- **长文档目录**。支持的 Word 文档可先显示可点选的公式目录，再补齐编号和公式内容。缩略图按需加载。
- **编辑体验**。窄窗缩放菜单更易读，侧栏能区分空文档和读取失败。行内公式优先展示小分式模板。

在 Codex 里试一句：`请用 $equation-lab 检查这份 Word 的公式、编号和交叉引用。`

适用于 Apple Silicon 和 macOS 14+。实时联动需要桌面版 Word for Mac。安装前请保存文档并退出 Word 和 Equation Lab。

---

- **Local AI Skill.** Choose **AI → Install or Export Skill… → Install for Codex**. Use `$equation-lab` to check Word equations, numbers, and references, or apply batch edits to a new copy. You can also export it to another client that supports Skills on the same Mac.
- **Long-document directory.** Supported Word documents can show a selectable equation directory first, then fill in equation text and numbers. Thumbnails load on demand.
- **A clearer editor.** The zoom menu stays readable in narrow windows, and the sidebar distinguishes empty documents from read failures. The compact fraction template comes first for inline equations.

Try in Codex: `Use $equation-lab to check this Word file’s equations, numbers, and cross-references.`

Requires Apple Silicon and macOS 14 or later. Live integration requires desktop Word for Mac. Save your documents and quit Word and Equation Lab before installing.

[下载 0.7.0 · Download 0.7.0](https://github.com/Ne1ther/EquationLab/releases/tag/v0.7.0)

## 0.6.15 · build103

修复旧 MathType 编号与跨段落引用书签的兼容问题，以及编号失败后的部分写入。取消编辑和引用选择不再预先修改全文编号；失败时恢复正文与编号设置。改善长文档导航、快照复用、App 启动和预览调度，并更新彩色工作台、模板分类及窄窗口布局。

已在独立论文副本上完成 Word 和 App 各四种插入、保存重开，以及编号、引用、章节、默认格式和冲突回滚测试；原有 112 个公式 Native 与 28 个其他 OLE 对象保留。以上宿主测试对应所保留的匹配 Word 组件，正式安装后的核验另行记录。

适用于 Apple Silicon、macOS 14+ 和桌面版 Word for Mac。旧字体编码和复杂编号段落仍可能安全跳过；未覆盖所有 MathType 格式或 Windows 往返。安装前请保存并完全退出 Word 和 Equation Lab。App 使用 ad-hoc 签名，尚未公证；自动更新清单使用 Ed25519 签名。

---

Fixes legacy MathType numbering with enclosing reference bookmarks and partial writes after numbering failures. Cancelling an editor or reference selection no longer upgrades document numbering in advance; failures restore document edits and numbering settings. Improves long-document navigation, snapshot reuse, app startup and preview scheduling, and refreshes the colorful workbench, template categories and narrow-window layout.

On independent thesis copies, the matching Word components passed all four insertion modes from both Word and the app, save/reopen, numbering, references, chapters, default formats and conflict rollback. The original 112 Native equation payloads and 28 other OLE objects were preserved. Release-package installation is checked separately.

Apple Silicon, macOS 14 or later, and desktop Word for Mac. Unsupported font encodings and complex numbering paragraphs may still be safely skipped; not all MathType formats or Windows round trips have been verified. Save your documents and quit Word and Equation Lab before installing. The app is ad-hoc signed and not notarized; update metadata is signed with Ed25519.

[下载 0.6.15](https://github.com/Ne1ther/EquationLab/releases/tag/v0.6.15)

## 0.6.14 · build102

长文档的字号和编号预检现在会给编辑预览让出执行时间，预检期间仍可输入；侧栏使用更精简的文档快照，按需读取旧预览。修复新 Word 会话与文档状态竞争、宿主回退成功后被误判超时，以及后台目标更新后 Word 普通保存可能漏写的问题。

Word 16.114.4 测试中，300 公式副本的末条公式通过普通保存、关闭和重开，其他公式 Native、编号及书签保持。112 公式原稿副本也通过单条保存重开；其样式预检因未知字体编码而安全跳过。Word 重存的 300 公式样本含额外隐藏图形，整篇编号预检会保守跳过；未重存的原始结构可预检 300 条。预检结果不代表已执行批量修改。

[0.6.14 安装包](https://github.com/Ne1ther/EquationLab/releases/download/v0.6.14/Equation-Lab-0.6.14.pkg)

### English

Long-document style and numbering preflights now make room for editor previews, and typing remains available while they run. The sidebar keeps more compact document snapshots and loads stored previews when needed. This build also fixes a Word session identity race, a false timeout after a successful host fallback, and a case where Word could omit a background equation update from an ordinary save.

In Word 16.114.4 testing, the last equation in a 300-equation copy survived an ordinary save, close, and reopen; the other Native payloads, numbers, and bookmarks stayed unchanged. A separate 112-equation copy also passed a single-equation save and reopen, while its style preflight safely skipped unsupported font encodings. The Word-resaved 300-equation sample contains extra hidden shapes, so whole-document numbering preflight skips those equations; the original, unresaved structure has 300 eligible targets. A preflight does not apply changes.

## 0.6.13 · build101

这版加入了保存结果核对、本机草稿恢复、侧栏正文编号和组合搜索、按版心与分栏编排、积分上下限与文档工具，以及长文档分批加载和缓存优化。

修复了插入时可能带入上一条公式的问题。每次插入使用独立文件，只导入公式正文，保留 Word 原来的页边距和分栏。行内公式还会保留正文的样式、缩进和行距。预览图准备好后才能提交；打开靠后的公式时，侧栏会定位到所选行，缩略图载入后也保持位置。

Word 功能区恢复新版图标。打包时会核对模板中的图标资源，避免更新宏时又带回旧图标。

[下载 0.6.13](https://github.com/Ne1ther/EquationLab/releases/tag/v0.6.13)

### English

This build brings together save-result recovery, local drafts, sidebar number search, page and column layout, integral controls and document tools, and staged loading and caching for longer documents.

Each insertion now uses its own file and imports only the equation body, preserving Word’s margins and columns. Inline insertion also keeps the surrounding paragraph’s style, indents, and line spacing. Submission waits for the preview image to be ready. Opening an equation later in a document brings its sidebar row into view, with stable row heights as thumbnails arrive.

The refreshed Word ribbon artwork is included again. Packaging checks the actual template images so that updating the macros cannot silently restore older icons.

## 0.6.12 · build100

这次调整了安装时的 Office 授权流程。如果 macOS 暂时不允许访问 Word 文件夹，先把 App 装好，再从 App 按提示授权、完成插件安装。App 内的“安装 / 更新 Word 插件”也支持首次安装，不用再打开一次系统安装器。

安装和修复仍按原有记录核对 Word 组件，保留其他加载项。这个版本也包含 0.6.11 的中文组字保护、Word 自动启动和公式编辑修复。

[下载 0.6.12](https://github.com/Ne1ther/EquationLab/releases/tag/v0.6.12)

This release improves Office folder consent during installation. If macOS has not granted access to Word's folder, the app installs first and guides you through consent and plugin setup. Install / Update Word plugin now also handles first-time setup from the app, without opening macOS Installer again.

Component ownership checks and other add-ins are preserved. The release includes the Chinese composition, Word startup and formula editing fixes from 0.6.11.

## 0.6.11 · build99

中文输入是这次的重点。Word 正文、公式画布和 LaTeX 源码区会等组字完成后再同步，长拼音可以继续停留和选词。Word 的启动入口也重新整理，打开 Word 后自动连接公式组件。

手动编辑增加结构位置提示和求和上下标操作，改善旧 MathType 矩阵括号、颜色与中文标注的显示。预览面板会保留内容，应用图标的留白也作了调整。

读回和更新旧 MathType 的编号、章和节及交叉引用时，保留原生公式和引用关系。

[下载 0.6.11](https://github.com/Ne1ther/EquationLab/releases/tag/v0.6.11)

This release focuses on Chinese input. Word, the formula canvas, and the LaTeX editor defer synchronization until composition finishes, allowing longer Pinyin input and candidate selection. Word startup now connects the native formula component automatically.

Manual editing adds structure cues and sum-limit controls. Rendering improves legacy MathType matrix delimiters, colors, and Chinese annotations; preview panels retain their contents, and the app icon has more consistent spacing. Numbering updates preserve native equations and references while improving legacy MathType chapter and section handling.

## 0.6.10 · build98

这次补上了整篇文档的整理工具。在右侧“文档”页检查公式编号与引用，选好范围后，可以统一字体、字号、间距和编号格式，另存一份整理好的 Word 副本。也可以只保存后续新公式的默认设置。

Word 的“插入引用”现在有可搜索的选择器，输入编号或附近的文字就能找到目标。选好后，引用会插回原来的光标位置。

长文档继续先打开当前公式，再分批补齐列表和缩略图；侧栏按变化更新，编辑和预览优先处理。还加了连接诊断，修复同路径升级后的后台服务记录，并把文档选择框的图标、文件名和箭头对齐。

[下载 0.6.10](https://github.com/Ne1ther/EquationLab/releases/tag/v0.6.10)

The Document inspector now includes numbering and reference checks, plus batch tools for fonts, sizes, spacing, and numbering. Choose the equations to process and save the result as a Word copy, or keep a preset for future equations.

Word's Insert Reference command now opens a searchable picker. Find an equation by its number or nearby text and insert the reference at the original cursor. Long documents open the selected equation first, then fill the list and previews in stages. Incremental sidebar updates prioritize editing and previews. This release also adds connection diagnostics, updates service receipts after in-place upgrades, and aligns the document selector's icon, filename, and arrow.

## 0.6.9 · build94

直接从 App 选择 Word 文档并插入行内、居中或左右编号公式。编辑已有公式时，新公式放在它所在段落之后；独立草稿会连同排版设置带入 Word 光标位置。App 和 Word 功能区共用编号格式、章和节，连续插入接着生成 `(1.1)`、`(1.2)`。

文档选择器改用 Word 图标，侧栏插入入口使用原生菜单。切换时保留草稿，来源关闭后清理旧列表，Word 功能区图标也重新整理了。

[下载 0.6.9](https://github.com/Ne1ther/EquationLab/releases/tag/v0.6.9)

Insert inline, centered, or left/right numbered equations directly from the app. New equations go after the paragraph being edited, or at the selected document's cursor for a standalone draft. The app and Word share number formats, chapters, and sections. This release also refreshes the Word icons and native menus, preserves drafts during switching, and clears closed document entries.

## 0.6.7 · build90

打通编辑器编号设置与 Word 写回。当前公式采用修改后的格式，后续新增编号沿用它；插入后光标移到新公式后面。打开靠后的公式时，侧栏自动滚动到选中位置。也改善了 Dock 重开后的文档恢复和最后一份文档关闭后的状态清理。

[下载 0.6.7](https://github.com/Ne1ther/EquationLab/releases/tag/v0.6.7)

Editor numbering settings now apply to Word and later insertions. The cursor advances after insertion, the sidebar scrolls to the selected equation, and document state is restored when reopening from the Dock.

## 0.6.6 · build86

长文档先打开正在编辑的公式，其余内容分批读取，缩略图随浏览补齐。增加对旧 MathType 黑板体、花体、颜色及多行结构的显示支持。“更新编号”可识别 MTEqn、MTChap、MTSec 与 MTPlaceRef，保留原有的重置、重复序号和交叉引用关系。

[下载 0.6.6](https://github.com/Ne1ther/EquationLab/releases/tag/v0.6.6)

Long documents open the selected equation first and load the rest in stages. This release expands legacy MathType rendering and updates MTEqn, MTChap, MTSec, and MTPlaceRef numbering while retaining resets, repeated numbers, and references.

## 0.6.5 · build85

文档菜单区分同名文件，切换时保留草稿，并同步已关闭的文档。完善公式选区、上一条／下一条导航和重新打开流程。选中正文普通段落中的公式，可用左侧编号、右侧编号补上或移动编号，再用“更新编号”刷新序号与引用。侧栏统一为独立编辑器中的原生列表。

[下载 0.6.5](https://github.com/Ne1ther/EquationLab/releases/tag/v0.6.5)

The document menu distinguishes files with identical names, retains drafts during switching, and follows document closure. Equation selection, navigation, and reopening are improved. Left Number and Right Number add or move numbering for a selected equation in a plain body paragraph; Update Numbers refreshes its sequence and references.

## 0.6.4 · build73

从 Dock 重开时刷新文档公式，插入期间也可以切换到已有公式。“取消”、“完成并插入”和“更新公式”放到了编辑模式栏右侧。也调整了双击后的窗口置前和保存后返回 Word 的处理。

[下载 0.6.4](https://github.com/Ne1ther/EquationLab/releases/tag/v0.6.4)

Dock reopening refreshes document equations. Existing equations can be selected during insertion, and the editing mode row now holds Cancel and the submit action. Window activation and the return to Word are improved.

## 0.6.3 · build68

Word 的浅蓝文字选区也能通过“编辑选中”打开公式。双击与功能区共用打开流程，并增加自动更新检查与工具栏更新按钮。

[下载 0.6.3](https://github.com/Ne1ther/EquationLab/releases/tag/v0.6.3)

Word's blue text selection can open an equation through Edit Selected. Double-click and ribbon commands share the same opening flow. Automatic update checks and the toolbar update button are added.

## 0.6.2 · build67

新公式从空白画布开始，完成后插入。补齐卷积星号、`\dots`、`\displaystyle`、cases 行距、多行公式与中文标注；改善文档列表、隐藏窗口恢复、侧栏保存和行内插入。

[下载 0.6.2](https://github.com/Ne1ther/EquationLab/releases/tag/v0.6.2)

New equations start on a blank canvas. Rendering adds convolution asterisks, `\dots`, `\displaystyle`, cases row spacing, multiline equations, and Chinese annotations. Document lists, window restoration, sidebar saves, and inline insertion are improved.

## 0.6.1 · build63

修复多行公式保存，加入文档解析与缩略图缓存，改善编辑器重开和原位置保存。根号使用连续轮廓，编号信息更清晰，安装包包含完整 Word 功能区资源。

[下载 0.6.1](https://github.com/Ne1ther/EquationLab/releases/tag/v0.6.1)

This release fixes multiline saving, caches document parsing and thumbnails, improves reopening and in-place saving, refines radical contours and numbering readability, and packages the complete Word ribbon.

## 0.6.0

加入文档公式列表、搜索、切换、原位置回存，以及编号预设、自定义格式和实时预览。提供三节三十个公式的 Word 与 PDF 演示。

[下载 0.6.0](https://github.com/Ne1ther/EquationLab/releases/tag/v0.6.0) · [所有版本](https://github.com/Ne1ther/EquationLab/releases)

Document equation browsing, search, switching, in-place saving, numbering presets, and live format previews are introduced, along with the thirty-equation Word and PDF demo.
