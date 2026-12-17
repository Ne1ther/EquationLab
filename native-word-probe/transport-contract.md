# Word 编辑通信

原生 Word 组件使用 `http://127.0.0.1:37952` 的 POST JSON 接口，不接受重定向。实现见 `src/editor_transport.mm` 和 `../src/word-native-session.mjs`。

## 打开

`POST /api/native-open`：

```json
{"session":"123","native":"base64 Equation Native","acknowledgement":true,"document":{"ooxml":"Flat OPC XML","index":0,"name":"demo.docx","identity":"123","snapshot":124}}
```

`session` 是无符号 64 位整数的十进制字符串。`native` 含 28 字节头和 MTEF 正文。`document` 可省略；提供时必须与当前公式的原生数据及正文索引匹配。

`identity` 标识当前 Word Document 的生命周期，`snapshot` 标识一次捕获。文档名不参与目标身份判断。读取结果的 `documentContext` 说明快照是否可用、公式数量及选中索引。

返回 `ticket`（64 个小写十六进制字符）和 `editorUrl`（`equationlab://word-edit/<ticket>`）。组件明确定位 `app.equationlab.mac`，不用系统默认 URL 处理程序。仅连接被拒绝时尝试一次唤醒，随后在十秒内最多重试八次。

## 插入

`POST /api/native-insert-open` 使用独立的随机 `session`。若打开响应丢失，组件原样重发同一次捕获。服务核对会话、快照内容、锚点、布局及能力字段，在解析中共享一次打开，在发票后两分钟内可返回原票据。收到首次有效票据请求（包括读取或轮询）后即停止重放打开响应。公式交付仍按原票据等待 ACK。

空光标插入由 Word 保留的正文 Range 定位。已保存文档中，正文 XML 的公式数可以与 VBA 支持的 InlineShapes 数量不同。空光标的 `ELINS1` 片段也可能带出邻近公式。两种情况均不选中任何已有公式。带 `insertionAfter` 的插入、编辑和全文补载仍严格核对计数及目标。

插入打开请求的空闲超时为 30 秒，单次资源超时为 35 秒。首次瞬断或 HTTP 503 后，组件在 20 秒窗口内按 250、500、1000 毫秒退避，后续间隔保持一秒，已发出的请求保留自己的超时。断链时最多唤醒应用一次，单纯的服务繁忙只重试。HTTP 400、409、无效票据和主动取消均不重试。可按 `WordHostInsertion` 查看阶段、重试次数与错误码。

## 编辑、保存和切换

`POST /api/native-poll` 携带 `ticket`，可选的 `waitMs` 为 0 到 5000 的整数。编辑和插入通常等待最多 1500 ms，App 发起的插入在监视取消期间等待最多 500 ms。服务有结果时立即回复。旧服务拒绝该字段并返回 HTTP 400 时，同一票据改用原请求格式。未指定等待或用时少于等待上限一半的空闲 `editing` 回复会补齐轮询周期，编辑端 150 ms、插入端 200 ms，均含请求耗时。

再次激活正在长轮询的对象时，组件立即用原票据唤起编辑器，并向 `/api/native-read` 发送 `ticket`、`session` 和 `verifyOnly: true`。原轮询继续接收结果。服务按顺序处理验票和取消，两路 HTTP 回包可能乱序。验票返回 HTTP 200 且 `verified` 为真，或本次激活后发起的轮询返回 `editing`，都能确认票据仍有效，后续取消不会重开。

若 `cancelled` 先到，组件释放原编辑会话，保留原 OLE 对象，最多再等两秒。验票返回 HTTP 400、旧服务不支持验票或请求失败、超时时，仅在本次激活仍有效的情况下为原对象新建会话。激活其他对象或关闭原对象会撤销待处理的验票。收到 `complete` 则撤销验票，正常写回一次，不因转发原票据而重开。两次轮询之间的重开先做一次无等待查询。

切窗会使尚未发出的文档补全失效。若带 `target` 的保存早于在途 `native-rebind` 回包到达，组件暂存这次交付，停止轮询该票据。绑定成功后，组件用同一快照校验并交付目标，过期 XML 不再缓存。绑定失败、对应文档关闭或会话清理时，组件拒绝尚未交付的目标保存。

| 状态 | 内容 |
| --- | --- |
| `editing` | 继续等待 |
| `complete` | `native`、单页 `pdf`、`width`、`height`，可带 `target` |
| `navigate` | 目标公式的零起始 `index` |
| `cancelled` | 结束编辑，保留原公式 |

宽高以正整数 HIMETRIC 为单位。原生数据和 PDF 分别不超过 16 MiB，组件先校验数据完整性、单页 PDF 与尺寸，再在 Word 主线程执行写回。写回完成后发送 `/api/native-ack`，携带 `ticket`、原 `session` 和 `ok`；App 则通过 `/api/native-status` 等待确认。

App 使用 `/api/native-read` 取得当前公式和文档快照，左侧切换在 App 内完成。保存其他公式时，`/api/native-complete` 在原 ticket 中提交 `target: {index, expectedNativeSha256, documentIdentity}`。服务核对原会话和快照；Word 组件再核对 Document、原 InlineShape 锚点及 Native 哈希，在后台写回并确认。App 收到确认后返回 Word。

`/api/native-navigate` 保留供旧调用方使用，接受 `ticket` 和 `index`，通知 Word 打开目标；它不会替未保存的编辑自动提交。

同一 OLE 对象再次打开而没有新选择事件时，可复用服务已校验的文档快照。关联使用对象生命周期 ID，不使用指针地址或文档名。缓存最多保留 4 份快照、32 个对象关联和 32 MiB XML。写回仍须核对当前对象。

Native 写回立即清空全部 XML 缓存，同时为最多 32 个存活对象保留轻量的 Document 身份、旧快照锚点、索引和 Native SHA。它们没有 XML、文件名、路径或原生对象强引用。缺少新快照时，组件发布一个按需捕获请求；VBA 用已经绑定的 Document 和 InlineShape Range 捕获新快照，不依赖当前选择，也不改变前台窗口。服务仍核对新快照与该对象 Native SHA。

`MathTypeBridgeTakeDocumentCaptureRequest` 只领取当前最新激活的一次请求，`MathTypeBridgeDocumentCapture{RequestToken,Snapshot,Index,Identity}` 返回其绑定。VBA 强制生成新快照后调用 `MathTypeBridgeFinishDocumentCaptureRequest`；失败调用 `MathTypeBridgeFailDocumentCaptureRequest`。只有 Document 生命周期一致、新快照、当前 activation 且未过期的响应可继续。SaveObject 期间不可领取请求。重复打开同一对象共用该请求；文档清理、关闭及对象释放清除关联。请求超时会结束待打开会话，可重新双击重试，已知文档不会静默降为单式。

只有活跃请求、编辑、待处理保存、捕获或激活会让 `MathTypeBridgeCaptureWatch` 要求 VBA 在一秒后再检查。安装状态、空闲的 `native-document-take` 长等待和缓存的锚点不续排。任务就绪时主动唤醒 Word，进入宏前检查输入法组字。Word 在后台时另有每四秒一次的兜底检查。WordOpenXML 不参与周期轮询。正常新捕获沿用约 25ms 的准备路径；只有缺快照的已知对象等待按需捕获，最多等三秒。原生测试可以模拟 VBA 回应，实际 Word 是否完成捕获仍须另行验证。

Helper 在 VBA 调用内复制输入、校验分段头和顺序、核算字节，并在领取时校验令牌和新鲜度。每轮捕获单独计时，初始捕获的超时回调不能终止后续全文补全。中间段返回 `1`，末段接受后返回 `0`。通常由串行队列剔除 Flat OPC 缓存图片。原始分段放不下时，先核对已处理各段的净体积，再按需剔除当前段的缓存图片。分段累积和待编码输入各自仍有 128 MiB 上限。合并、压缩、Base64 和 HTTP 请求体编码在后台执行。编码失败时沿原有的打开或补全失败路径处理，绝不发送缺失内容的快照。

当前式或插入位置已可编辑后，整篇列表的分段捕获只在 Word 位于后台时启动下一段。切回 Word 不会中断已经开始的单次 WordOpenXML。服务把分段合并和原生数据索引交给独立线程，保存、取消和其他会话查询可先返回。安装完整快照前会重新校验原会话及原快照绑定。保存、取消或过期后，正在构建的列表会被丢弃。

## 清理与检查

普通编辑已取回并接受的 `complete`、`cancelled` 或 `navigate` 已消费票据，成功交接后无需再发取消和清理轮询。写回仍须 ACK。失败、关闭或打开中途取消保留清理流程。清理轮询失败时，组件用原票据和会话查询 `native-status`。若结果为 `delivered` 或 `unconfirmed` 且本地从未接手写入，组件补发失败 ACK，网络故障时最多重试三次。已交给写入路径的结果由该路径单独确认。插入继续使用可重放的交付和确认机制。

服务最多保留 64 个会话、256 个回执名额。容量紧张时，可回收打开后超过两分钟仍未收到任何票据请求的 Word 编辑或插入会话。已领取的会话、待交付结果、等待确认的回执不参与这项回收。普通会话仍在二十分钟后过期。临时目录权限为 `0700`，文件权限为 `0600`。日志不记录公式内容、文档名、ticket 或编辑 URL。

接口测试见 `tests/word-native-session.test.mjs` 与 `tests/word-native-rpc.test.mjs`；原生传输和应用定位测试见 `script/run_transport_tests.mjs` 与 `script/run_launch_target_tests.mjs`。发布前必须在真实 Word 中单独测试双击、切换、保存以及重新打开流程。
