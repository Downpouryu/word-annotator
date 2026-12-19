# WordAnnotator

面向触控白板的 Windows 只读 Word 文档手绘批注工具。用 Electron + TypeScript + Vite 构建，使用 docx-preview 渲染 `.docx`，所有笔迹保存在原文档旁的独立 `.annotations.json` 文件里，**永远不会写回原文档**。

**下载（Windows x64 便携版）**：[WordAnnotator.exe v1.0.0](https://github.com/Downpouryu/word-annotator/releases/download/v1.0.0/WordAnnotator.exe) · [发布页与版本说明](https://github.com/Downpouryu/word-annotator/releases/tag/v1.0.0)

![恢复保存批注后的 WordAnnotator 界面](test-results/e2e-final-reopened.png)

> 界面截图来自自动化验收过程中的真实窗口（1600×1000，跟随包内的浅色主题）。工具栏在窄窗口会自动换行，所有可操作控件保持触控友好的大尺寸。

## 直接使用

1. 下载并解压/移动 [WordAnnotator.exe](https://github.com/Downpouryu/word-annotator/releases/download/v1.0.0/WordAnnotator.exe) 到一个**可写**文件夹（不要放在 `Program Files` 等只读目录）。
2. 双击运行。它是单文件便携版，不需要安装；首次启动由 NSIS 自解压到系统临时目录，启动可能需要几秒。
3. 点击“打开”，或直接把 `.docx` 拖进窗口；也可以先点空状态卡片的“选择 Word 文档”。
4. 画完后点“保存”。批注写到文档同目录的 `<原文件名>.annotations.json`。把文档和这个 sidecar 一起拷贝即可带走批注；文档改名后也要同时改 sidecar 文件名。
5. 关闭窗口时如果有未保存改动，会弹出三选一确认：**保存 / 不保存 / 取消**。点击“保存”会等写入成功后再退出；取消则返回编辑。

也可用随包的 [fixtures/教学示例.docx](fixtures/教学示例.docx) 体验：6 页，包含标题、段落、表格、列表和嵌入图片。

> 当前 exe 未做代码签名。Windows 可能显示 SmartScreen 提示（需“更多信息 → 仍要运行”）；这是未签名的开发构建，不是下载损坏。发布给最终用户前建议配置代码签名证书。

> **GitHub 源码仓库说明**：这里跟踪源码、测试、示例文档和构建配置；`.gitignore` 排除的 `release/WordAnnotator.exe`、`dist/`、`test-results/` 是本地构建和验收产物，不随 Git 源码历史提交，最新便携 exe 通过 GitHub Releases 发布。克隆后先运行 `pnpm install`，用 `pnpm start` 启动开发版或 `pnpm run dist` 自行生成便携 exe。下文指向本地验收产物的截图和日志相对链接，需在本地构建或重跑测试后查看。

![便携 exe 首次启动界面](test-results/portable-first-run.png)

## 功能

| 区域 | 行为 |
| --- | --- |
| 文档 | 打开/拖入 `.docx`；分页渲染标题、段落、列表、表格、图片、页眉页脚/脚注尾注（docx-preview 能力范围）；只读显示 |
| 模式 | “绘制”和“浏览”；浏览模式下单指/鼠标拖动平移，不产生笔迹 |
| 工具 | 画笔、荧光笔、激光笔、橡皮擦；工具与模式始终常驻工具栏 |
| 画笔 | 1–20 px 基础粗细；触控笔按压力实时改变线宽（归一化压力 0.05–1 对应线宽约 0.6×–1.45×，写入的 0.5 中性压力对应 1×）；鼠标/手指压力中性 |
| 荧光笔 | 同色半透明（alpha 0.36）、宽度为工具栏粗细的 2.2 倍；整笔一次叠加，交叉处不叠加变深 |
| 激光笔 | 按住显示红色光晕点，移动跟随，松手立即消失，不进入历史、不弄脏文档、不保存 |
| 橡皮擦 | 按笔画命中并整笔擦除，能擦历史批注；一次拖动可连续擦多笔，全部进入撤销栈 |
| 撤销/重做 | 画笔、擦除、清屏都进入历史；撤销/重做按受影响页面重绘；能准确回到已保存状态（标题栏的 `●` 和“未保存改动”会消失） |
| 清屏 | 先弹确认框，确认后一次清空全部页；作为单条历史动作可立即撤销。确认框主文案按需求固定为“确定清空全部批注？此操作不可撤销”，副文案明确说明清屏后可立即点“撤销”恢复，因此不会和可撤销行为冲突 |
| 颜色 | 8 个预设高对比色、系统取色器“自定义”、最近颜色 4 槽（持久化）；颜色值为小写 `#rrggbb` |
| 缩放 | 工具栏“缩小 / 放大”每次 ±10%；初始适应宽度（0.75–2.25，按 5% 取整，本机 1600 宽时为 195%）；范围 50%–300%；缩放围绕视口中心或双指中心，批注随页面缩放保持对齐 |
| 滚动 | 滚轮只做文档纵向滚动；横向滚轮增量被丢弃，Ctrl+滚轮不改变缩放；不依赖浏览器缩放或页面横向滚动 |
| 仅笔模式 | 只有触控笔和鼠标能留下笔迹；手指、手掌不会绘制；**双指平移/缩放仍然可用**。开启时会自动关闭“手指可画” |
| 手指可画 | 开启后，在“绘制”模式下单指可以书写；会同时退出“仅笔模式”。关闭后单指只用于手势/浏览；触控笔与鼠标不受影响 |
| 防误触设置 | “防误触”弹窗内可调手掌阈值（10–80，默认 30，步进按钮 ±5 + 滑块）；接触面的宽或高超过阈值即视为手掌并完全忽略；设置立即持久化 |
| 全屏 | 进入真正的窗口全屏并隐藏应用标题栏，四边提供可拦截页面操作的应用内边缘保护区；退出后恢复 |
| 工具栏位置 | “工具栏置底 / 置顶”一键切换，默认置顶保持原布局；置底时同一工具栏节点移到状态栏下方、文档视口外，状态栏仍在工具栏上方，底部留 16px 内边距；选择持久化，与全屏互不干扰。工具栏可收起成 40px 高的窄把手，只保留一个至少 132×56 的「展开」按钮，文档视口随即增高；每次启动默认展开，收起状态不写入设置。详见下方“工具栏置顶 / 置底” |
| 主题 | 浅色/深色两套高对比主题，选项持久化 |
| 无障碍/触控 | 所有可点击工具栏控件最小 56×56 CSS px；按钮带中文文字标签、`title`、`aria-label`/`aria-pressed`；模态框不点遮罩关闭，避免误触丢内容 |

所有操作都通过大按钮完成，**没有键盘快捷键依赖**，不需要键盘即可打开文档、书写、保存和关闭。

## 实时笔迹：双层画布与增量绘制

- **静态层 `canvas.ink-base`**：所有已提交笔画的位图缓存。`pointerdown`/`pointermove` 期间完全不动它；正常 `pointerup` 先把当前笔画排入下一动画帧的提交队列，届时才写入 `AnnotationStore`（此时才产生一条撤销历史）并画到静态层一次。撤销/重做/擦除/缩放/清屏/切换或关闭文档与保存都会先用 `flushPendingCommits()` 结清队列。静态层仍只重建受影响页。
- **动态层 `canvas.ink-live`**：只叠加尚未提交的湿墨。每条活跃笔画（按 `pointerId` 独立）维护 `lastPaintedIndex`，即已经画进动态层的源点数。增量 `flushLive()` 只把该笔新增的 `[lastPaintedIndex, points.length)` 交给 `drawLiveStrokeIncrement` 追加，画完把索引更新为 `points.length`。它由同步快路或 rAF 合并触发（见下条），但用同一个增量函数：**常规 pointermove/rAF 刷新不调用 `clearRect`、不遍历旧点、不 slice 全量点集、不重画已提交历史**；成本只与本批新增点数有关，与当前笔画已经多长无关。多指并发时每条笔的索引独立推进，互不清除。
- **平滑的增量曲线**：每个新增采样点 i 只贡献下一小段：以上一采样点 `p[i-1]` 为控制点，用 `quadraticCurveTo` 从上一条 `mid(p[i-2], p[i-1])` 画到 `mid(p[i-1], p[i])`；相邻段在各自中点相接且切线连续。开头是 `p0 → mid(p0,p1)` 的短线。动态层平时收在最近两点的中点，不预画最后半段，所以后续帧不需要擦除或重画任何已经画好的墨；**`pointerup` 在同一个事件处理器里调用 `drawLiveStrokeFinalTail` 补上最后半段到最新采样点**，与 `drawWholeStroke` 的前缀几何相同。荧光笔的湿墨是半透明整笔一次叠色，`pointerup` 同步用 `redrawLiveLayerWithFinished` 把已完成笔按整笔单一路径重画、其他活跃笔仍按各自增量前缀重画，避免用尾段二次 alpha。静态层、撤销/重做、缩放重建也使用同一套平滑几何，抬笔不会发生形状跳变。压力线宽按段应用到对应二次曲线；动态画笔在 `pointerdown` 同步先画不透明圆点（复用现有 `drawLiveStrokeIncrement(…, 0)` 的首点路径）。
- **事件时序（跟手性）**：`pointerdown` 在同一个事件处理器里把起手圆点同步画到 live（钢笔圆点 alpha 实测 255）。每个 `pointermove` 追加采样后立即标记页面脏并调用 `flushLiveSoon()`：若距上次**同步**绘制已 ≥4 ms 且没有挂起的 live rAF，就立即同步 `flushLive()`；否则只调度一次 rAF 合并，回调里也只追加新样本。rAF 合并不推进 4 ms 同步节流时间戳，否则紧贴每帧 rAF 之后到达的输入会永远显得“太新”而饿死同步快路。高频移动最多每 4 ms 同步一次，其余交 rAF；不使用 `setTimeout`/`debounce`。`pointerup` 先同步补完可能挂起的移动前缀与终点，再把 store 提交与 static 绘制排到下一动画帧（不阻塞抬笔事件）；该窗口内撤销、保存、打开其它文档、关闭、缩放等入口都有 `flushPendingCommits()` 屏障。鼠标、触控笔、手指及多指并发共用这一路径；被取消的湿墨、激光笔仍不提交。
- **高频采样**：`pointermove` 优先遍历 `event.getCoalescedEvents()` 的每个样本，并把派发事件本身补为最后一个样本（防止某些 Chromium 版本只返回较早的合并样本）；采样间距阈值为 0.6 个页面逻辑像素，既滤掉亚像素抖动，也避免慢速曲线出现明显折线。
- **指针捕获**：在 `pointerdown` 对 `canvas.ink-live` 调用 `setPointerCapture(event.pointerId)`，使笔滑出画布/页面时仍持续收到该指针的 `pointermove`；`pointerup`/`pointercancel`/失去捕获时释放。事件仍通过事件冒泡到达 viewport 上的统一监听，所以原有笔优先、手掌忽略和手势规则不变。
- **抬笔、并发与整层清理**：正常单笔 `pointerup` 先同步补齐 live 终点；下一动画帧的 pending 提交再 `store.addStroke`（产生撤销记录）→ `commitStrokeToBase` 只把这一笔画入静态层一次 → 清空动态层（若同页仍有其他活跃不透明 pen，保留其 live 副本）。多笔并发时，不透明 **pen** 抬笔后其副本可留在动态层（刚提交到静态层的副本像素相同、不透明，不是残影）直到该页最后一个活跃笔画抬笔，期间其他书写者继续增量追加，不因清理一支笔而擦掉或整条重画别人的湿墨；本页最后一位抬笔后才整层清空。半透明 **荧光笔** 不能与静态副本重复叠加，所以荧光笔抬笔同步重绘动态层（已完成笔整笔单一路径、剩余活跃笔按各自增量前缀），随后静态提交与动态层重建在同一个提交回调里完成，不留下双 alpha。`pointercancel`、窗口失去焦点/失去 pointer capture、进入双指手势取消第一指湿墨时，取消的墨不进入 store，并清空动态层（只重画剩余活跃笔画）。撤销/重做/擦除/清屏及导致 canvas backing 重建的缩放、窗口 resize、页面尺寸变化走完整重建（静态层受影响页 + 动态层活跃前缀，同步更新每笔 `lastPaintedIndex`）；这些都不是实时 move 路径。**常规增量 `flushLive()` 中没有整层 `clearRect`。**
- **不强制回流、不产生大数组**：每笔在 `pointerdown` 用 `capturePageInputMapping` **只读一次** `getBoundingClientRect` 并把左右/上下偏移与 x/y 缩放缓存到 `LiveStroke.mapping`；后续所有合并样本、move 与 rAF 只读这个缓存。`flushLive` 不再构造整条点集的数组或对象，只做数值索引循环与 O(1) 的上下文状态设置。性能 E2E 在 pointerdown 之后逐帧计数确认 `getBoundingClientRect`、`getComputedStyle`、`offsetWidth/offsetHeight` 都是 0 次。
- **DPR 钳制与尺寸变更**：`canvas.ink-base`/`canvas.ink-live` 的 backing 由纯函数 `computeCanvasBacking` 计算：有效 DPR 先钳到 **min(devicePixelRatio, 1.5)**；若宽度仍超过 **4096 设备像素**，再把有效 DPR 按比例降到 `4096 / (pageWidth × zoom)`，宽度硬钉在 4096，高度用同一个有效 DPR 保持页面比例。上下文变换为 `bw / pageWidth` 与 `bh / pageHeight`，绘制上下文始终用页面逻辑坐标，因此降采样只影响光栅密度，不改变坐标或对齐。不同实际 DPR 的有效值可在同一次绘制后取不同 `sx/sy`，无需改任何坐标代码。1.5 是逐级实测后确定的最终上限（见下方“书写瓶颈诊断与最终取舍”）：它比 2× 每层少约 43.8% 的像素，同时仍以约 1.5 个设备像素表示每个 CSS 像素；4096 硬上限保留，用于更宽的页面。 
- **缩放/resize 只防抖重建 canvas backing**：`applyZoom`（包括每个 ±10% 按钮）与 window resize 用 120 ms 尾部防抖的 `scheduleSizeSettle`，连续点击只在最后一次静默后执行一次 `refreshLoadedPages`/`renderPage`；新的 pointerdown 会先 `flushPendingSizeChanges` 把待处理重建结清再捕获映射；活跃笔画或双指手势期间到达的尺寸变化会推迟到最后一个活跃笔画结束/手势结束后重建。`pointermove` 和增量 rAF 不触发任何 canvas 尺寸重建。手势中的 pinch 仍在结束时一次性重建。
- **上下文与合成审计**：动态层继续使用同步的 `{ alpha: true }` 2D 上下文（不用实验性的 `desynchronized: true`）；实时增量不再每帧清空，所以不存在旧像素残留路径。`.ink-live` 是绝对定位 overlay（z-index 6、`pointer-events:auto`、`touch-action:none`），没有 `filter`、`opacity` 动画。保留实验 A：`.ink-base`、`.ink-live` 与包含整页内容的 `.pages` 缩放容器都声明 `will-change: transform`，由合成器各自提升；最终日志确认 base/live 是独立的绘图层（`independentLayer=true`、`drawsContent=true`、`compositingReasons=["WillChangeTransform"]`），并有正确的 CSS 与设备像素 bounds。仅提升层本身没有带来达标的帧时间，详见诊断表。主进程没有调用 `app.disableHardwareAcceleration()`；等待 GPU 初始化完成后的状态与 `app.getGPUInfo('complete')` 实测为硬件 ANGLE/D3D11（非软件回退）。
- **荧光笔实时增量**：每一帧新增的曲线合成一条路径、一次 `stroke`（避免新段在旧段半透明像素上二次叠加）；批与批之间在同一个中点用平帽对接，而不是叠画圆帽。E2E 在四个跨帧批次、多个接缝中心采样，live alpha 恒为 **92 ≈ 0.36×255**。静态层仍把整笔作为一条闭合圆头路径一次绘制。

```text
pointerdown ──► beginLiveStroke: capture page mapping ONCE, lastPaintedIndex=0 ──► scheduleLiveFlush()
pointermove ──► append coalesced samples to stroke.points ──► dirtyLivePages.add() ──► scheduleLiveFlush()
requestAnimationFrame ──► flushLive(): for each active stroke append ONLY [lastPaintedIndex, n)
                                      └─ quadraticCurveTo(previous point as control, midpoint endpoint); lastPaintedIndex=n
pointerup   ──► store.addStroke() (undo entry) ──► drawWholeStroke once to ink-base ──► clear live (or retain opaque copy briefly for concurrent writers)
```

相关代码：[drawing-controller.ts](src/renderer/drawing-controller.ts) 的 `capturePointer` / `appendLiveSamples` / `appendLivePoint` / `scheduleLiveFlush` / `flushLive`，[ink.ts](src/renderer/ink.ts) 的 `drawLiveStrokeIncrement` / `drawWholeStroke`，[document-view.ts](src/renderer/document-view.ts) 的 `appendLiveInk` / `redrawLiveLayer` / `capturePageInputMapping` / `scheduleSizeSettle`，以及 [canvas-metrics.ts](src/renderer/canvas-metrics.ts) 的 `computeCanvasBacking`。

## 输入规则说明

### 笔优先与手掌抑制

- 触控笔“活跃”包括笔悬停（在笔感应范围内移动但未按下）和按下状态。只要存在活跃的笔，就忽略新的 touch 落笔，并取消正在进行的 touch 湿墨；笔松开后，之前被挡住的 touch 不会补画。
- 手掌判定只看 touch 指针的 `width` / `height`（`max(width, height) > palmThreshold`）。默认 30 px，可在“防误触”里调整。判定为手掌的指针从头到尾被忽略，不参与绘制或双指手势。
- 鼠标与笔都属于非触控指针。非触控指针绘制期间进入的 touch 会被抑制，直到所有手指抬起，避免笔/鼠标笔迹被误手势打断。
- 两个触控笔（或笔+鼠标）可以同时各画各的：按 `pointerId` 分状态，各自从落笔时工具栏读取颜色/粗细。

### 双指手势与多指并发绘制（重要设计取舍）

需求同时要求“双指手势撤销第一指未完成笔画”和“多人多指同时绘制互不干扰”。同一对触摸事件无法在意图上同时满足二者，因此实现采用**先落笔的时间窗口**来区分：

- 两根手指在约 **320 ms 内**先后落下（典型的双指捏合），进入平移+缩放手势：
  - 双指中心移动 = 以页面坐标锚定平移；
  - 双指距离变化 = 围绕双指中心缩放；
  - 进入手势时，第一根手指已经画出的**未提交湿墨会被取消**，不进入历史、不写 sidecar、不留下痕迹。
- 第一根手指已经持续书写超过约 320 ms，之后落下的第二根手指 = **第二位并发书写者**：它在自己的 `pointerId` 上开始独立笔画，从此刻的工具栏取颜色/粗细；第一根手指的笔迹继续，不串线、不丢笔。第三根及之后按同样规则作为新的并发书写者。结束后可继续单指书写。
- 关闭“手指可画”或开启“仅笔模式”时，单指不画，但两根手指仍可平移/缩放（第一根没留下湿墨可取消）。
- 这个 320 ms 窗口是启发式，不是意图识别：多位书写者若几乎同时（<0.32 s）落指，会被优先识别为双指手势。实际课堂若需要同时多点书写，建议错开约 0.3 秒落笔，或使用多支触控笔。
- 浏览模式的双指手势无此窗口限制；任何两根正常手指都可用于平移/缩放。

相关常量在 [src/renderer/drawing-controller.ts](src/renderer/drawing-controller.ts)（`GESTURE_START_WINDOW_MS`）。

## 数据、只读和恢复

### 原文档只读

- 主进程打开文档时只执行 `fs.promises.readFile` 并计算 SHA-256；渲染在隐藏的 docx-preview 容器中完成。
- 保存只写 sidecar，不写 `.docx`。自动化测试在每个保存/撤销/重做/清屏/关闭阶段及最终结束后都比对原文件 SHA-256，确认字节完全一致。
- 渲染后文档文本可被页面自身重新解析；应用没有“编辑文档/另存为 docx”入口。

### sidecar 格式

文件位于文档同目录，名字就是 `文档名.docx.annotations.json`，例如 `教学示例.docx.annotations.json`。JSON 结构（v1）：

```json
{
  "version": 1,
  "docHash": "原 .docx 的 SHA-256 十六进制",
  "pages": [
    {
      "pageIndex": 0,
      "strokes": [
        { "color": "#dc2626", "width": 6, "points": [[123.4, 85.2, 0.5], [140.1, 92.0, 0.62]] },
        { "color": "#f59e0b", "width": 26.4, "tool": "highlighter", "points": [[80.0, 160.0, 0.5]] }
      ]
    }
  ]
}
```

- `points` 是页面逻辑坐标 `[x, y, pressure]`（渲染页面尺寸为 1.0 时，单位约等于 CSS px）；与当前缩放/滚动/DPR 无关，所以缩放、滚动、窗口调整后批注仍对齐。
- 画笔的 `tool` 可省略（默认 `pen`）；荧光笔为 `"highlighter"`。`width` 为该笔的实际页面宽度，荧光笔已乘 2.2。
- 压力范围约 0.05–1（触控笔），鼠标与触控为 0.5；压力只影响渲染线宽，不改变存储格式。
- 运行时用于撤销历史的笔画 id 不持久化；重新打开后加载的批注作为新的基线，没有上一会话的撤销栈。
- 写入采用“先写临时文件再原子改名”；保存期间新画的笔画会保留“未保存改动”状态，不会因异步写入被误标为已保存。
- 没有自动保存、后台草稿或云同步；不保存的改动在退出后不可恢复。

### 异常 sidecar

- `docHash` 与当前文档 SHA-256 不一致：打开时弹“文档已变更 / 文档已变更，批注可能错位”，可选“忽略批注”（以空白层开始）或“仍然加载”（把旧批注叠加到新文档）。两种选择都不会在用户点“保存”前覆盖原 sidecar。
- sidecar JSON 损坏/版本或点数据非法：弹“批注文件无法读取”，可选“取消打开”或“继续打开（空白批注）”；继续打开也不会立即覆盖损坏文件，只有用户主动点“保存”才会写新的合法文件。
- 如果存在未保存改动，打开另一个文档或关闭窗口前会询问“保存 / 不保存 / 取消”；取消会回到原文档编辑状态。
- 保存失败（目录只读、权限不足等）会显示错误对话框，并保持原文档的未保存状态；关闭流程不会在保存失败后擅自退出。

### 应用数据目录

应用不使用 `%APPDATA%\WordAnnotator` 存放数据（便携版启动后已通过自动化检查：`%APPDATA%\WordAnnotator` 和 `%APPDATA%\word-annotator` 均不存在/未被创建）。

- **打包版**：`<WordAnnotator.exe 所在目录>\data\`（通过 electron-builder 的 `PORTABLE_EXECUTABLE_DIR` 解析；不是临时解压目录）。
- **开发/源码运行**：`word-annotator/data/`。
- **自动化测试**：可通过仅测试用的环境变量 `WORD_ANNOTATOR_DATA_DIR` 指向临时目录。
- `data\profile\`：Chromium/Electron 用户配置与缓存；`data\logs\WordAnnotator.log`：启动/打开/保存日志（单文件超过 2 MB 自动轮换）；`data\crashes\`；`data\settings.json`：主题、手掌阈值、开关状态、最近颜色、工具栏位置（`toolbarPosition: "top" | "bottom"`，缺省/非法值清理为 `top`）。

**便携注意**：单文件 exe 不含用户数据。移动 exe 时，若想保留主题/设置和日志，请一起移动 `data` 文件夹；批注不在 `data` 里，而在每个文档旁边的 sidecar 中。若 exe 所在目录不可写，应用启动时会提示无法创建数据目录，请换到可写目录。

## 从源码运行与构建

环境：Windows 10/11 x64；Node.js 24.x、pnpm 11.x（本项目验证用 Node 24.22.3、pnpm 11.28.5）。Node 需要带：

- Electron 38.8.6
- TypeScript 5.9.3、Vite 7.3.8
- docx-preview 0.4.1、Vitest 3.2.7、playwright-core 1.66.1、electron-builder 26.18.0

```powershell
cd word-annotator
pnpm install
# 网络受限时可指定镜像后再安装/重建 Electron：
# $env:ELECTRON_MIRROR = 'https://npmmirror.com/mirrors/electron/'
# pnpm rebuild electron
pnpm run build      # 主进程 tsc → 渲染器 tsc --noEmit → vite build（dist/ + dist-electron/）
pnpm start          # 构建后用本地 Electron 启动开发实例
```

生产打包（在 Windows 上生成单个 x64 portable exe）：

```powershell
$env:ELECTRON_MIRROR = 'https://npmmirror.com/mirrors/electron/'
$env:ELECTRON_BUILDER_BINARIES_MIRROR = 'https://npmmirror.com/mirrors/electron-builder-binaries/'
$env:CSC_IDENTITY_AUTO_DISCOVERY = 'false'   # 不签名时避免自动寻找证书
pnpm run dist
```

产物在 `release/WordAnnotator.exe`，配置还生成中间目录 `release/win-unpacked/`（仅调试用，分发只需要单文件 exe）。打包脚本已展开为 `tsc ... && vite build && electron-builder --win portable --x64`，无需在脚本里嵌套调用 pnpm。electron-builder 收集依赖时会调用 PATH 中的 `pnpm`，请确保 pnpm 在 PATH 上；若在受限环境，可用一个指向 `pnpm.cjs` 的 `pnpm.cmd` 包装器。
`pnpm dev` 是 Vite HMR 开发脚本（未纳入下方验收用例；日常启动推荐 `pnpm start`）。

### 自动化测试

```powershell
pnpm test                 # Vitest：22 个单元测试（4 个文件），约 0.5 s
pnpm run test:e2e         # 真实 Electron 窗口的 9 套 E2E：smoke → core → dialogs → window → toolbar-position → touch → live → perf → feel
pnpm run test:portable    # 先确保 release/WordAnnotator.exe 已生成；会启动便携 exe 并通过 CDP 检查
```

- 单元测试：[tests/unit/annotations.test.ts](tests/unit/annotations.test.ts)、[input-policy.test.ts](tests/unit/input-policy.test.ts)、[settings.test.ts](tests/unit/settings.test.ts)、[canvas-metrics.test.ts](tests/unit/canvas-metrics.test.ts)。覆盖 AnnotationStore 增/擦/清屏撤销重做、脏标记 token（撤销/重做/保存点/保存期间改动）、sidecar 严格解析与几何命中、压力归一化；手掌阈值/手指绘制策略/捏合数学；设置清理与只限笔互斥、性能诊断默认关闭且仅接受布尔真值、工具栏位置默认 `top` 且只接受 `top/bottom`；canvas backing 的 DPR 3→1.5、原生 DPR≤1.5 保留、更宽页面触发 4096 宽度硬上限及有效 DPR 等比例降低。
- E2E 用 `playwright-core` 的 Electron 驱动真实 Chromium 窗口；测试临时目录创建数据目录并把 fixture 复制到临时目录，**不会污染仓库中的 fixture 或改写原文件**。touch 用例通过合成 PointerEvent（touch/pen 的 pointerType、width、height、pressure、pointerId）驱动，在没有实体触控硬件时覆盖状态机。
- `tests/portable-check.mjs` 会把 release exe 复制到全新临时目录，带远程调试端口启动，连接实际页面检查界面；验证 `data\profile/logs/crashes` 生在 exe 同目录、日志写 `packaged=true` 和正确的 dataRoot、`%APPDATA%\WordAnnotator` 没有被创建、然后通过界面 IPC 正常关闭。它不依赖测试专用数据目录环境变量。
- 实时笔迹用例 [tests/e2e-live.mjs](tests/e2e-live.mjs) 用 Playwright 真实鼠标按下并在**尚未 mouseup** 时读取 `canvas.ink-live` 的 alpha 像素，逐次确认 pointermove 已经画出新端点；再用合成 pen/touch 输入重复验证，并模拟 DPR 2（由 1.5× 上限钳制）。
- 工具栏位置用例 [tests/e2e-toolbar-position.mjs](tests/e2e-toolbar-position.mjs)：真实点击切换后验证同一工具栏 DOM 节点/按钮顺序/换行，顶/底所有控件≥56×56 且命中区域完整；底栏在状态栏下方且留 16px，滚轮只滚文档、顶/底栏不动；底栏绘图/保存/撤销/重做/缩放/滚动/清屏/模式切换；全屏内往返切换位置；退出全屏及两次重启后位置与批注保持。**本轮扩展收起**：真实点「收起」验证只有唯一「展开」（132×56、中心可命中）、toolbar 高40、顶/底几何和视口增量、状态栏仍显示文件/页码/缩放、普通按钮和分组不可见；收起期间用隐藏按钮程序化 click 做底栏绘图/保存/撤销/重做/缩放/滚轮 scrollTop/清屏确认与取消/撤销；展开后同一节点/顺序/高度/命中恢复；顶底全屏均测；无文档收起关闭后重开、有文档收起关闭后重开都验证默认完整展开，位置仍按原 `toolbarPosition` 恢复，设置无 `toolbarCollapsed`。截图 [e2e-toolbar-top.png](test-results/e2e-toolbar-top.png)、[e2e-toolbar-bottom.png](test-results/e2e-toolbar-bottom.png)、[e2e-toolbar-bottom-fullscreen.png](test-results/e2e-toolbar-bottom-fullscreen.png)、[e2e-toolbar-collapsed-bottom-drawn.png](test-results/e2e-toolbar-collapsed-bottom-drawn.png)。
- 性能/高 DPI 用例 [tests/e2e-perf.mjs](tests/e2e-perf.mjs)：把 `devicePixelRatio` 模拟为 3 验证两层 backing 都按最终 1.5× 钳制；通过真实“设置 → 性能诊断”开关启用一次性采集，断言 GPU 已启用硬件加速、CDP 层树与 CSS/设备 bounds、flush/rAF 统计；验收 dtMedian ≤17.5 ms、第 1 与第 21 条中位差 <3 ms；双并发 pen 的独立增量、抬笔提交与保留另一个人的湿墨；多帧批次荧光笔的实时 alpha 接缝；双指手势进入时第一指湿墨取消后零残影；5.25 秒绕 10 圈的长曲线逐帧统计；21 条各 120 次移动的长笔画（保存后均 ≥100 点）并比较第 1 与第 21 条；DPR3 + 300% zoom 仍按 1.5× 生成 backing（这个竖版 fixture 为 3572×5051，未触及 4096；宽页硬上限由单元测试覆盖）。指标见下方“已实际验证的范围”。
- 跟手性用例 [tests/e2e-feel.mjs](tests/e2e-feel.mjs)：F1 `pointerdown` 同步首点、F2 多次 `setTimeout(8)` 移动逐次确认最新中点已画、F3 `pointerup` 同步补尾与下一 rAF 静态提交、F4 三笔短间隔及同一任务紧急再落笔、F5 抬笔同任务立即真实保存/撤销屏障、无迟到的 rAF 僵尸笔；同时验证原 `.docx` 哈希与最终 sidecar。数据见上方“本轮复测”。日志 [e2e-feel.log](test-results/e2e-feel.log)。
- 截图与最近一次测试日志在 `test-results/`；实时书写中（仍按住、状态栏仍为“无未保存改动”）见 [e2e-live-in-progress.png](test-results/e2e-live-in-progress.png)，多指并发中见 [e2e-perf-concurrent-in-progress.png](test-results/e2e-perf-concurrent-in-progress.png)，实时荧光笔见 [e2e-perf-highlighter-in-progress.png](test-results/e2e-perf-highlighter-in-progress.png)，带批注状态见 [e2e-touch-final.png](test-results/e2e-touch-final.png)。

## 书写瓶颈诊断与最终取舍

**设置 → 性能诊断** 是默认关闭的显式选项，保存为 `settings.performanceDiagnostics`（仅布尔 `true` 接受，其余输入回到 `false`）。打开并应用后，只采集下一段实际按住书写的活跃时间，累计满约 5000 ms 生成一次报告；未落笔的停顿不计入活跃时间。报告是一次性的；**只要开关仍开着，窗口右上角（文档视口内、任一种工具栏位置下方）有实时性能 HUD**，关闭开关即取消未完成采集并移除 HUD 和它的 rAF。关闭状态下没有诊断元素、rAF 循环或 IPC 写入；写入热路径只做通知/计时 token 的轻量调用，HUD 的 rAF 不采样 canvas、不读 DOM 布局，只更新两个文本数值。性能 E2E 通过真实设置对话框勾选并应用，断言关闭时 `#performanceHud` 不存在、打开后出现且在按住书写时读到数字 fps 与延迟；设置单元测试断言默认值与清理规则。

报告写入主进程日志 `data/logs/WordAnnotator.log`，含三类可直接检索的数据：

- `gpu feature status {...}` / `gpu info settled {...}` / `gpu command switches {...}`：等 GPU 初始化稳定后记录 feature status、完整 GPU 设备的精简摘要和启动参数。初始化早期读取的 `gpu feature status` 曾短暂报告 `disabled_software`；这是过早读取造成的暂态，不是最终运行状态。修正为等待稳定后，最终验收读到硬件 ANGLE/D3D11。
- `performance diagnostics layerTree {...}`：主进程通过 `webContents.debugger`（CDP 1.3）的 `LayerTree` 收集，附 `DOM`/`CSS` 查找节点和计算样式。每个 layer 输出 `layerId`、`parentLayerId`、`nodeId`、`backendNodeId`、`selector`/`className`、`boundsCss` 与 `boundsDevice`（及来源）、`drawsContent`/`composited`/`independentLayer`、`compositingReasons`、计算样式和原始 layer offset/transform。这些查询只走 CDP；renderer 内不用 `getBoundingClientRect`/`getComputedStyle` 做注解，否则会污染逐帧 probe 的零强制回流计数。
- `performance diagnostics report {...}`（**version 2**）：与层树共用 `sessionId`，含 `writingMs`、`flushLive` 的调用次数/中位/P95/最大耗时、活跃 rAF 相邻间隔统计、`devicePixelRatio`、当前 zoom 和两层实际 backing 宽高；新增 `inputLatency`、`droppedFrames`，并由主进程把同一次 CDP trace 的 `compositing` 聚合附到同一个报告。它是 opt-in、one-shot 的观测，不是自动优化或后台常驻采样；实时 HUD 是独立于该一次性报告的诊断显示。
  - `inputLatency`＝每个实际推进湿墨的 `pointermove.event.timeStamp` 到它所属的 `requestAnimationFrame` 中 `flushLive()` 绘制调用全部返回后的 `performance.now()`；只结算本次真正推进的活动笔画，取消/结束的 pointerId 不串到后续帧。它衡量 **输入事件→JS 提交完成** 的延迟，不是显示器扫描出光子的延迟，也不是整帧显示延迟。
  - `droppedFrames`：活跃书写 rAF 相邻间隔中 **严格大于 20 ms** 的数量/总数/比例（`ratio=count/total`），不把未落笔的停顿计入。
  - 实时 HUD 第二项使用同一口径：当前仍按住笔画的最近一次「事件时间戳→本次 flush 完成」毫秒数；抬笔后显示 `—`，下一笔刷新。第一项是 HUD 自己最近 30 个 rAF 间隔平均值的倒数（会随机器刷新节奏/负载变化，是诊断数值，不是承诺帧率）。

### 逐项验证与决定

以下 A–E 是**上一轮**本机实际 Electron 运行记录，保留作历史对照；A–D 阶段主要使用同一 1600×1000 桌面/RTX 3070 环境，帧间隔为同一 5.25 秒十圈长曲线的逐帧中位数，旧验收目标 ≤17.5 ms。本轮在最终1.5×配置上用更细的手感诊断重新测量的基线，以及 backdrop / DirectRenderingDisplayCompositor 两组新实验，见下一小节；不要把旧轮关闭诊断的14.8 ms与下列带 tracing 的13.6 ms混作同口径提升。

| 步骤 | 实验/结果 | 长曲线 dt 中位 | 结论 |
| --- | --- | --- | --- |
| 起点 | 原 `.pages` 缩放，canvas 无提升，有效 DPR 2；诊断开启 | 22.65 ms（P95 24.44，最大 26.5） | 超过目标；不是仅凭感觉判断瓶颈 |
| A | 仅给 `.ink-base`、`.ink-live` 加 `will-change: transform`，保留 `.pages` | **23.3 ms** | 层树确认两个 canvas 已是独立绘图层且有正确设备像素 bounds，但帧时间无改善。代码保留；把“层没提升”当唯一根因的假设不成立 |
| B | 先只移除 `.pages` 的 `will-change`；再试把 canvas 移出缩放容器、由 viewport 直接合成并用 spacer 排版 | 仅移除：**22.0 ms**；真正 reparent：**59.05 ms**（P95 107.08，最大115.7） | 前者仍超 18 ms，证明 `.pages` 提升不是主要成本；后者严重退化，已全部撤回，不留在产品代码/结构中 |
| C | A 基础上释放虚拟化页的 canvas backing（卸载时宽高清零并重建，而非只隐藏）；A+C 稳态复测 | **23.4 ms**（P95 26.5，最大30.0） | 与 A 的 23.3 基本相同；活跃的只有第 0/1 页，释放远端页不是实时绘制瓶颈。作为内存/资源清理保留 |
| D | 核查硬件加速、启动 switches 与稳定后的 GPU 状态 | 与 A+C 同一硬件环境，23.4 ms；无软件回退可修 | 最终 `gpu feature status`：2d_canvas、gpu_compositing、opengl、rasterization 等 enabled；`gpu info settled`：RTX 3070、ANGLE D3D11、GaneshGL、sandboxed、进程外 GPU。启动参数无 disable-gpu/disableHardwareAcceleration。D 不改变绘制算法；纠正了早期暂态误读 |
| E（1.75×） | 保留 A+C，把有效 DPR 上限降到 1.75 再测 | **19.5 ms**（P95 21.5，最大29.8；诊断 rAF 中位22.1） | 比2×快，但仍高于17.5 ms，拒绝 |
| E（1.5×，最终） | 保留 A+C，把上限定为 1.5；完整最终套件复验 | **14.8 ms**（P95 16.63，最大20.6；前/后段15.0/14.6）；独立终验14.3 ms | 达到 ≤17.5 ms，选1.5；按约定不再做 F |

**根因判断**：JS 热路径不是限制——最终诊断的 `flushLive` 中位 0 ms、P95 0.1 ms，5 秒内每帧 live stroke 恒为1、绘制调用只与本帧新增采样有关且无强制回流。A 验证了独立层本身不够；B 的只移除/重排证明单纯调整 `.pages` 提升或移动 canvas 不解决，重排还破坏原有合成收益。D 排除了软件回退可修的情形。把有效 DPR 从2降到1.5后，每层 backing 从 3096×4378（约13.55M像素）降到2322×3283（约7.62M像素），单层光栅/填充/纹理上传像素量减少约43.8%，帧时间相应显著下降。证据共同指向每帧绘制/提交的总像素量，而不是 JS 增量算法或合成层数量。

诊断只覆盖记分板上的场景与工具：最终验收使用的是本机显卡、1600×1000 窗口和合成 PointerEvent；它不代表所有真实触控屏、4K实体显示器或更复杂文档的固定帧率。诊断默认关闭，不会在普通使用中自动写报告。

### 本轮补充：输入→像素手感诊断、backdrop 与 GPU 合成路径实测

本轮先补齐了上一份报告看不到的「手感」证据：输入事件到湿墨提交完成要多久、活跃书写时有多少 >20 ms 的 rAF 间隔，以及同一次书写中主线程帧、纹理上传、光栅、GPU 提交各阶段的耗时。`compositing` 由主进程用 `webContents.debugger` 做一次约 5 s 的 CDP Tracing（`ReturnAsStream`，只解析聚合、不把 raw trace 交给 renderer 或日志）：在层树注解**之前**开始采集，避免首次注解耗时占掉窗口；记录结束等 `Tracing.tracingComplete`，`IO.read` 读完流后报告 `status/windowMs/categories/traceEvents/traceBytes/dataLossOccurred/stageMetrics/note`。

**当前运行时没有 legacy `CompositeLayers`。** Electron 38.8.6 / Chromium 140.0.7339.249 的运行时文件里没有这个事件名字面量，宽类别 raw trace 的 32 万余事件里也没有它；所以报告如实写 `legacyEventAvailable:false, compositeLayersCount:0, averageMs:null`，并给 `note`，不把其它事件改名冒充它。同一 trace 的现代 `stageMetrics` 是有实测的替代信息（如下）；若未来运行时重新发出旧事件，legacy 分支才会填平均值，并由 E2E 按可用分支断言。

同口径基线（本轮最终通过 run，DPR 1.5×、195% zoom、2322×3283 backing、无 backdrop blur 前、性能诊断开；同一 trace 的各线程耗时**会重叠，不能相加当墙钟**）：

| stage | CDP 事件 | count | 平均 ms | 中位 ms | P95 ms | 最大 ms | 该线程合计 ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| rendererMainFrame | `ProxyMain::BeginMainFrame` | 355 | **13.725** | 13.641 | 15.337 | 19.485 | 4872.511 |
| canvasImageUpload | `ImageUploadTask` | 355 | **1.760** | 1.674 | 2.264 | 3.467 | 624.943 |
| implActivateSyncTree | `LayerTreeHostImpl::ActivateSyncTree` | 355 | 1.498 | — | — | — | 531.673 |
| rasterWorkerTask | `RasterTask` | 6410 | 0.015 | 0.010 | 0.033 | 0.114 | 94.864 |
| gpuRasterFinish | `RasterDecoderImpl::DoEndRasterCHROMIUM` | 6522 | 0.049 | — | — | — | 317.600 |
| displayDrawAndSwap | `Display::DrawAndSwap` | 393 | 0.397 | 0.392 | 0.506 | 0.979 | 156.122 |
| displayDirectRendererDrawFrame | `DirectRenderer::DrawFrame` | 393 | 0.316 | — | — | — | 124.239 |
| gpuSwapBuffers | `SkiaOutputSurfaceImplOnGpu::SwapBuffers` | 393 | 0.095 | — | — | 0.853 | 37.168 |
| gpuPresent | `DXGISwapChainImageBacking::Present` | 393 | 0.050 | — | — | 0.819 | 19.794 |

报告里每个 stage 都带完整 `averageMs/medianMs/p95Ms/maxMs/totalThreadMs`；上表「—」只是本文没列，不是缺失。trace 窗口 5011 ms、323,966 个事件、59,308,960 字节、`dataLossOccurred=false`。这组证据把可见的大头指向**主线程帧本身与其每帧的 canvas 纹理上传/图层提交**，而不是 JS 增量 flush：同窗口 `flushLive` 中位 0 ms/P95 0.1 ms/最大 0.3 ms；rAF 中位 11.2 ms 表明 rAF 被唤醒时并无长回调，真正长的部分是浏览器主线程的渲染帧。各软件/GPU 线程并行、事件平均 CPU 时长也不等于最终扫描延迟。

三组可比较实验（各组都开启同一套诊断 + CDP tracing；长曲线为 5.25 s 合成 PointerEvent；tracing 本身有开销，所以下表只组内比较，不与旧轮仅 rAF 计数的14.8 ms混算）：

| 实验 | 长曲线 dt 中位 / P95 / 最大 | 输入延迟 count；中位 / P95 / 最大 | >20 ms 丢帧 | 决定 |
| --- | --- | --- | --- | --- |
| 本轮基线，原 backdrop blur 保留 | **13.6** / 15.4 / 19.5 ms（377 计） | 362；**13.7** / 15.4 / 20.0 ms | **4/363 = 1.1%** | — |
| 2a：移除 `.app-header` 的 `backdrop-filter: blur(18px) saturate(1.25)`、`.statusbar` 的 `blur(14px)`，保留其半透明静态背景 | **12.8** / 14.5 / 15.4 ms（395 计） | 381；**12.8** / 14.5 / 19.3 ms | **1/382 = 0.3%** | 可复现的小幅改善，保留；不是首要根因 |
| 3：额外传 `--enable-features=DirectRenderingDisplayCompositor` 走 GPU 低延迟呈现 | **14.8** / 17.0 / 23.9 ms（344 计） | 331；**14.8** / 17.0 / 25.0 ms | **9/333 = 2.7%** | 更慢；且特性实际未启用，已完全回滚 |

- **2a 的收益**：同口径长曲线中位 −0.8 ms（约 5.9%）、输入延迟中位 −0.9 ms，>20 ms 丢帧 4→1；但中位仍高于 12 ms 的启发式参考线，不能把白板卡顿主要归咎于两项实时模糊。移除后 header/footer 仍绘制且仍是独立合成层，但 `compositingReasons` 从 `BackdropFilter` 变为 `Overlap`；两者是 rgba 半透明纯色静态条。质感会比真正实时模糊背景略硬，这是保留此取舍的视觉成本。其余疑似实时 backdrop 仅剩加载/模态遮罩，不在常规书写帧内。
- **3 的否定结果**：启动日志确认 `enable-features:"DirectRenderingDisplayCompositor"` 已传入，但 GPU feature status 仍是 `direct_rendering_display_compositor: disabled_off_ok`——当前环境忽略/不支持此实验特性；同次测量也比 2a 退化。因此未保留启动 flag，未为此改产品代码（也无该实验的提交）。这不能外推为「其它显卡/OS 的 DirectRendering 一定无效」。
- **2b/2c**：2a 已直接成为「静态背景」版本，保留其测得结果；2a 既没有把中位压到 12 ms 以内，不再叠加未验证的 2c。
- **合成范围检查（条件步骤4）**：分析基线的宽类别 raw trace，`#document` 的 RootScroller 合成层（layer4，`RootScroller/OverflowScrolling`）在 5 s 内被 `RasterTask.args.tileData.layerId=4` 统计为 **0 次**，没有证据表明它在被逐帧无谓重光栅化。layer35 实时 canvas 有 1248 个小任务合计 14.44 ms；`.pages` layer30 有 4368 个小任务合计 68.24 ms；分层/分 tile 的工作分散在 worker（单任务量级 0.01–0.03 ms），大层几何 bounds 不等于整层上传。故不为了一个未观察到的成本改画布层级/裁剪结构。这是只读 trace 分析，无代码变更。
- **实时 HUD（条件步骤5）**：它已实现并单独提交，但只是诊断辅助，不是优化。只在“性能诊断”开时存在；显示实时滚动 fps 与当前按住笔画的「事件→flush 完成 ms」。实际 perf E2E 在按住时读到 `实时 123 fps`、`本次输入→像素 13.4 ms`（数字随运行负载变化），并验证关闭状态无 HUD。加入 HUD 后的单独 perf E2E 通过：长曲线中位 13.4 ms、输入延迟中位13.4 ms、丢帧2/369=0.5%，按住时 HUD 读到123 fps/13.4 ms。最终完整八套件复验再次通过：长曲线中位 **13.0 ms**（P95 15.2、最大17.0）、输入延迟中位 **13.0 ms**（P95 15.2、最大17.0）、>20 ms 丢帧 **0/373**、trace窗口5014 ms/328,916事件/60,763,264字节且无数据丢失，HUD按住时读到129 fps/13.5 ms。HUD 是否在实体白板上有帮助需用户现场对照观看；合成输入不证明真实视觉/触觉主观感受。
- **仍不能证明的**：输入为页面合成 PointerEvent，无实体高 DPI 触控屏/压感笔/白板投屏链路；`inputLatency` 止于 JS 提交，不含 GPU 排队、扫描输出和面板响应；上面是单一机器多次运行，有波动，不是其它硬件的帧率承诺。


### 本轮复测：同步起手/增量的跟手性（实测）

新增 [tests/e2e-feel.mjs](tests/e2e-feel.mjs)，在真实 Electron 窗口用合成 PointerEvent 把“输入事件处理器开始执行 → 像素已可读”按同一任务内的时间对齐。延迟口径是 `dispatchEvent()` 返回时的耗时；随后的 `getImageData` 只用来确认 alpha，**不计入延迟**（它本身是昂贵的观察操作）。完整套件最终日志 [e2e-suite.log](test-results/e2e-suite.log) 的实测（独立复测见 [e2e-feel.log](test-results/e2e-feel.log)）：

- **F1 起手点立即有墨**：`pointerdown` 同一宏任务里 live 目标像素 alpha **255**、base **0**；处理器耗时 **0.8 ms**。
- **F2 移动中点增量不必等下一帧**：按名义 `setTimeout(8)` 连续 12 次移动（Windows 下实际相邻派发中位间隔 **13.7 ms**）。`dispatchEvent` 延迟中位 **0.1 ms**、最大 **0.4 ms**，每次读取到的最近移动中点 live alpha 都属于该段（`minAlpha=255`）。
- **F3 抬笔立即补终点，提交下一帧到达**：最后一次移动前 live/base 目标 alpha 为 0/0；`pointerup` 返回后立刻是 live **255** / base **0**，不用等下一次移动或重绘。下一动画帧后 base **255** / live **0**，本次测得从抬笔到静态提交完成 **0.5 ms**（调度语义仍是下一 rAF，不是强制同步布局或人为 flush）。
- **F4 连续三笔都从第一点起手**：相隔 20 ms 的三次 `pointerdown` 当场 live alpha 全为 **255**，三次起手耗时分别 0.1/0.3/0.0 ms；第三笔记账尚未提交完的同一任务里立刻按下下一笔，起手耗时 **0.1 ms**、live alpha **255**，两笔不串墨或漏笔。
- **F5 抬笔后的延迟提交不丢保存/撤销**：抬笔同一任务立刻点真实“保存”，屏障先把队列提交完，sidecar 含最后第 **8** 笔（该笔 4 个点）；另一支未保存脏笔抬笔后立刻点真实“撤销”，撤销目标是刚抬的笔，base/live 起点均为 0 且不残留迟到的 rAF 复活；重做后最终保存 **9** 笔，原 `.docx` SHA-256 不变。
- **旧性能/诊断用例同步复测仍过**（完整最终 `e2e-suite.log`；独立复测 [feel-perf.log](test-results/feel-perf.log) 同向通过）：5 秒长曲线 rAF 间隔中位 **12.9 ms**（≤17.5）、P95 15.25、最大 18.7（独立复测14.3 / 16.82 / 19.4）；逐帧 live `stroke` 中位/P95/最大仍 **1/1/1**，没有改平滑几何或增加每帧重画。启用性能诊断/HUD 时 `inputLatency`（`PointerEvent.timeStamp` → 完成增量 flush，含排队的 rAF 合并样本）计数 378：中位 **0.0 ms**、P95 **0.1**、最大 **9.5**（独立复测 count345，中位0.1、P95 0.2、最大2.4），较此前同一 HUD 口径的中位 13–14 ms 明显缩短；丢帧 2/378≈0.5%。按住时 HUD 实测 `实时 150 fps`、`本次输入→像素 0.0 ms`。第 1/21 条长笔画仍每帧 6 次 stroke，两者每笔都 119 quadratic+120 stroke，rAF 中位 12.7→12.55 ms（验收要求 <3）；并发笔、半透明荧光笔、取消墨、DPR/缩放断言全过。

边界：这测的是本机 Electron 的 JS 事件处理结束到 `flushLive()` 写完，不是光栅/GPU/扫描输出或面板的最终光子出现时间；合成 PointerEvent 只能证明应用路径，不能代替实体白板笔/屏幕的端到端手感验收。HUD 数字随运行负载波动，不是跨硬件帧率承诺。同步快路用 4 ms 最小间隔限制最坏主线程负担（最多约 250 次/秒，其余交 rAF 合并）；低到 8 ms 名义间隔的自动化在 Windows 上实际约 14 ms，不代表对所有硬件采样率的保证。


## 工具栏置顶 / 置底

工具栏“视图与设置”组的「工具栏置底 / 置顶」按钮（`data-action="toolbar-position"`，≥56×56、带文字/title/aria-label/对应方向 SVG 图标）切换 `settings.toolbarPosition`；默认 `top` 与原布局完全一致。

- **顶**：原结构 `appHeader（titlebar + toolbar）→ viewport → statusbar`，按钮文案「工具栏置底」。
- **底**：不是复制一份工具栏或视觉覆盖，而是把**同一个 toolbar 节点**移到 statusbar 后，最终 flex 顺序 `titlebar → viewport → statusbar → toolbar`。状态栏始终在工具栏上方，工具栏在滚动视口外；`.app` 高 `100dvh` 底部留 16px 安全内边距，底部栏用内阴影分隔避免几何偏移。按钮文案变「工具栏置顶」。
- 位置切换保留原按钮顺序、相对换行/尺寸；E2E 同时检查顶/底每个可操作控件 ≥56×56、中心命中在工具栏内、文本不被裁切，且顶部/底部工具栏宽高与各按钮相对偏移一致。持久化写入现有 `settings.json`，重启恢复；全屏仅隐藏标题栏，不重置位置，全屏时也能切换，退出后保留用户选择。
- E2E 还覆盖底栏真实笔迹的保存/可见性、sidecar、clean/dirty、undo/redo、缩放、滚轮只滚动文档而三栏几何不变、模式切换、清屏确认（模态居中且取消/确认/撤销正确）、全屏往返、退出全屏恢复1600×1000且原 `.docx` SHA-256 不变、两次重启保留位置与既有批注。运行日志 [r2-e2e-toolbar-position.log](test-results/r2-e2e-toolbar-position.log)（上一轮）。
- **收起成窄把手（本轮）**：「视图与设置」组增加 `data-action="toolbar-collapse"` 的「收起」按钮。真实点击后**仍是同一个 toolbar 节点**，加 `toolbar-collapsed` class 和 `data-collapsed="true"`；工具栏矩形高 **40 px**，标题栏/状态栏（文件名、页码、缩放、未保存状态）保留，所有常规按钮和分组隐藏，只显示最后一个 `.toolbar-expand-btn`（`data-action="toolbar-expand"`，文字「展开」）作为唯一可见控件。展开按钮 **132×56 px**（触控高度 ≥56），水平居中；顶置时 toolbar 为 y=56..96、展开按钮 y=56..112，借标题栏下沿在视口上方多出的 16px 提供触控高度；底置时 toolbar 为 y=944..984、按钮 y=944..1000（利用底部 16px 内边距，不越出 1600×1000 窗口）。实测顶置视口由 753 增至 **849**（136−40=96）、底置视口由 737 增至 **833**（136−40=96）；页面内容/viewport 顶部和状态栏不移动。
- 收起状态是**临时 UI 状态**，只在 `main.ts` 内存中，不加入 `AppSettings`，不读写 `toolbarCollapsed`；每次启动/窗口重开默认完整展开。位置切换只移动同一节点，不改变收起状态；顶置、底置、全屏顶置/底置四种情况都能收起/展开，退出全屏后位置照常保留。展开后原按钮顺序/最近颜色/布局和视口高度逐项恢复，命中区域仍全过。收起时真实触控只能点「展开」；E2E 用隐藏按钮的程序化 click 验证了底栏收起时的底栏绘图/保存/撤销/重做/缩放/滚动与清屏确认后仍对齐（这些不是用户可点的替代路径），恢复展开后再走真实命中。截图：[顶置收起](test-results/e2e-toolbar-collapsed-top.png)、[底置收起](test-results/e2e-toolbar-collapsed-bottom.png)、[底置全屏收起](test-results/e2e-toolbar-collapsed-bottom-fullscreen.png)、[顶置全屏收起](test-results/e2e-toolbar-collapsed-top-fullscreen.png)、[展开后三笔恢复](test-results/e2e-toolbar-expanded-bottom-after-collapse.png)；本轮最终日志 [e2e-toolbar-position-collapse.log](test-results/e2e-toolbar-position-collapse.log)。

## 已实际验证的范围

以下均为本机真实运行结果（不是仅代码审阅）：

- **构建**：`pnpm run build` 成功；主进程和渲染器 TypeScript 严格检查通过；Vite 生成 `dist/`；`pnpm run dist` 成功生成 x64 portable 单文件。
- **单元测试**：4 个测试文件 **22/22** 通过，覆盖 AnnotationStore、输入策略、设置清理与 canvas backing（含上轮工具栏位置默认/持久化/非法值清理；最终日志 [final-unit.log](test-results/final-unit.log)）。
- **Smoke（真实 Electron）**：启动无 pageerror、`window.wordApp` 桥存在；1600×1000 默认展开时 `#toolbar button` 的 DOM 计数为 **29** = 原26个 + 位置切换 + 收起 + DOM 中隐藏的展开按钮，即初始可见28个（使用颜色后最近颜色槽还可能多一个按钮）；展开态所有可点击控件命中区域 ≥56×56。数据目录的 profile/logs/crashes 创建。最终完整套件日志 [e2e-suite.log](test-results/e2e-suite.log) 全绿。
- **核心 E2E（真实 Electron + Playwright 鼠标）**：6 页 fixture 正确显示标题/正文/表格，滚动到第 2 页后嵌入图片 naturalWidth>0，并验证 ±1 页虚拟化；鼠标画两笔（红 6 px、蓝 4 px），保存后 sidecar 的颜色/宽度/点数据正确且不含运行时 id；原 docx SHA-256 前后一致；撤销/重做时对应 canvas 像素消失/恢复且脏状态精确回到保存点；清屏取消/确认/撤销/重做/清屏后新画再逐步撤销；缩放 195%→185%→195% 后两笔像素仍贴合页面，canvas backing 与当前缩放 × DPR 一致；滚轮纵滚、水平分量丢弃、Ctrl+滚轮不缩放；干净关闭无弹窗；重新启动后两笔恢复、可继续画第三笔；脏关闭分别走取消（保留编辑）、不保存（sidecar 不变且进程退出）、保存（写第三笔后退出）；最终重开三笔全部可见、干净关闭。
- **实时笔迹 E2E**：真实 Playwright 鼠标下按住拖动画曲线，在 `pointerup` 之前读取到 `canvas.ink-live` 上每个新端点的 alpha（pointerdown 先出现湿墨点，`pointermove` 后整个当前笔画保留并增长，静态 `ink-base` 仍为空、保存按钮仍未变脏、撤销仍禁用）；抬笔后仅该笔进入静态层、动态层清零、撤销栈才出现该笔。第二条笔画按住时第一条已在静态层保留而动态层只绘制当前笔；撤销一次只删第二条、重做恢复。缩放 195%→185% 后新画实时出现，保存的页面逻辑坐标与落笔位置一致；滚动 `scrollTop=350` 后同样验证实时显示和页面坐标对齐。合成 pen 与 touch 各验证 pointermove 实时湿墨、palm 不产生湿墨、悬停笔/按下笔时手指不产生实时湿墨也不干扰笔迹。将 `window.devicePixelRatio` 模拟为 2 并派发 resize 后，base/live backing 约等于 CSS 尺寸×1.5（最终上限钳制后的有效 DPR），DPR2 下的实时笔迹可读且抬笔后与指针落点对齐。
- **上一轮最终 1.5× 验收记录（下述数值与截图保留作历史对照；本轮重新运行的同用例以最终日志为准）——增量绘制/性能/高 DPI E2E（真实 Electron；输入由 Playwright 或合成 PointerEvent 驱动）**：
  - 模拟 DPR 3 并派发 resize 后，195% zoom 下 `rect=1547.75×2188.91 CSS px`，`ink-base` 与 `ink-live` backing 都是 **2322×3283**（按 min(3,1.5)=1.5×；原始 3× 会是约 4643 宽）。两层每帧共承载约 15.25M 像素，较 2× 的约 27.11M 少约 43.8%。
  - 最终验收的 5.25 秒、每 rAF 一个 pointermove、绕 10 圈：共 363 个 rAF 样本（去掉 8 帧预热后计 355 帧）。逐帧统计的帧间隔中位 **14.8 ms**（≤17.5 ms 验收线）、P95 **16.63 ms**、最大 **20.6 ms**；前段中位 15.0 ms、后段 14.6 ms。计入帧里每帧 `stroke` 数中位/P95/最大都是 **1**，`quadraticCurveTo` 共 354 次、live `stroke` 共 354 次；`clearRect` 对 live 0 次、base 0 次；`getBoundingClientRect`/`getComputedStyle`/`offsetWidth|Height` 在预热后的实时路径均 **0** 次。绘制量不随笔画长度增长；抬笔后 live 清空、长笔画在 base 正确、保存成功且 docx SHA-256 不变。
  - 再画 21 条长笔画（每条 120 次 pointermove，保存后 21 条均 ≥100 点；整轮总计 25 条）。第 1 条 vs 第 21 条：每帧 live `stroke` 数中位/P95/最大均 **6/6/6**，两条每笔均 119 个 quadratic +120 次 stroke；rAF 间隔中位 **14.35→13.85 ms**（差 0.50 ms，验收要求 <3 ms）、P95 **16.31→15.15 ms**、最大 16.6→16.2 ms。第 21 条的绘制量没有增加，中位/P95 未上升，且同样零强制回流/零 live clear。
  - 两个并发 pen 各用自己的 `lastPaintedIndex` 增量：A 抬笔后 base 有 A、B live 仍存在且可继续增长；最后一位抬笔后 live 清零、两笔都在 base。撤销只删最后抬笔的 B，重做恢复 B。
  - 多帧批次的荧光笔在 11 个中心采样点（含多个跨帧接缝）live alpha 全为 **92**（≈0.36×255），抬笔后 live 清空、静态层显示；没有接缝变深。
  - 第一指为 touch 湿墨时，第二指在 320 ms 窗口内落下进入双指手势：第一指起始点和末端的 live alpha 均变为 0、base 无被取消的墨、没有新历史；两指抬起后 live 仍为 0、无新增笔画/zoom 不变。
  - DPR3 再把缩放点到 300%：页面 rect 约 2381.16×3367.55 CSS px，DPR 仍为 3，两层 backing 均按最终 1.5× 有效 DPR 生成 **3572×5051**（高=圆整(CSS 高×1.5)，宽高比误差 <0.002）。这个竖版 fixture 此时未触及 4096；更宽的 1100 CSS px 页面在同为 300%/DPR3 时由 `computeCanvasBacking` 单元测试验证宽度钉在 **4096**、有效 DPR≈1.241<1.5、高度用同一有效 DPR 等比降低。
  - 性能日志：[e2e-suite.log](test-results/e2e-suite.log)；截图为 [e2e-perf-concurrent-in-progress.png](test-results/e2e-perf-concurrent-in-progress.png)、[e2e-perf-highlighter-in-progress.png](test-results/e2e-perf-highlighter-in-progress.png)、[e2e-perf-gesture-cancel-before.png](test-results/e2e-perf-gesture-cancel-before.png)。
- **上一轮最终 1.5× 书写诊断记录**：主进程日志 `gpu feature status` 的 `2d_canvas/gpu_compositing/opengl/rasterization` 均为 enabled；`gpu info settled`（等初始化稳定后的 `app.getGPUInfo('complete')`）为 NVIDIA GeForce RTX 3070、ANGLE D3D11（`gl=egl-angle,angle=d3d11`）、sandboxed=true。CDP 层树显示 `.pages` 为独立绘图层（layerId 30，nodeId/backendNodeId 有效，bounds CSS 1547.752×13523.434、设备 4643.256×40570.302，reasons=[WillChangeTransform]）；`canvas.ink-base[data-page-index="0"]` 与 `canvas.ink-live[data-page-index="0"]` 都是独立绘图层，CSS bounds 同为 `(21,243.7,1547.752,2188.936)`，设备 bounds 同为 `(63,731.1,4643.256,6566.808)`，reasons=[WillChangeTransform]、计算样式 `will-change: transform`；第 2 页未激活的两个 canvas `drawsContent=false`。本次 5 秒活跃书写报告的 `writingMs`≈5 s、`flushLive` 测量 344 次中位 **0 ms**/P95 0.1/最大0.4 ms，活跃 rAF 间隔 344 次中位 **16.6 ms**/P95 16.8/最大22.3 ms，报告内 dpr=3、zoom=195%、两层 backing 2322×3283。主进程 CDP 注解在 renderer 中零 DOM 读取；逐帧 probe 的 rect/style/offset 次数均为 0。
- **本轮最终 E2E 全绿**：最终构建依次通过 smoke、core、dialogs、window、toolbar-position、touch、live、perf、feel **九套**真实 Electron 用例（[e2e-suite.log](test-results/e2e-suite.log)，末行 `All end-to-end suites passed.`）；unit 4 文件22/22。最终 HUD-enabled perf 报告：inputLatency count378、中位0.0/P95 0.1/最大9.5 ms；droppedFrames 2/378≈0.5%；flush中位0/P95 0.1/最大0.2 ms；长曲线 dtMedian12.9 ms；trace现代阶段仍给全9项，legacy如实不可用。工具栏位置、收起与既有回归均在同一最终构建通过。
- **输入状态机 E2E（合成 PointerEvent，非实体硬件）**：单指绘制；75×55 的 palm 被忽略；荧光笔 alpha≈0.36、宽度 26.4（12×2.2）；激光点按下出现/松手消失且不产生 sidecar 记录；笔压力 0.2–1 被保存；关闭“手指可画”及开启“仅笔模式”均阻止手指而笔照常绘制；笔悬停阻止 touch 湿墨且笔自身照常画；320 ms 内双指手势从 195% 缩到 122% 且取消第一指湿墨，纯平移（距离不变）只滚动视图，第二根手指按同向移动不缩放；全部抬手后单指可继续；错开 430 ms 的两位手指书写者同时得到红 6 px 与蓝 8 px 两笔；两个并发 pen 指针各得紫 5 px 与绿 3 px 两笔；历史绿笔被橡皮擦整笔删除，undo 后像素回来、redo 再次删除。
- **窗口 E2E**：`tests/e2e-window.mjs` 在真实 Electron 窗口点“全屏”，确认进入全屏后窗口变为 1920×1080、标题栏隐藏、按钮文字变为“退出全屏”；再点一次恢复 1600×1000、标题栏重新出现、按钮文字变回“全屏”。截图见 [e2e-fullscreen.png](test-results/e2e-fullscreen.png)。
- **对话框 E2E**：篡改 sidecar 的 docHash 后“忽略批注”（空白层）与“仍然加载”（旧批注重叠）两条分支；损坏 JSON 的“取消打开”（文档保持未打开）与“继续打开（空白批注）”两条分支；未点保存前两种流程都不会覆盖原 sidecar。
- **便携打包验收**：最终 `release/WordAnnotator.exe` 为 **86,716,999 字节**，SHA-256 `e0cd600780f085472e41d4db8ed2d957fa82da019880b01563913c166a7da975`。该 exe 在本轮加入同步起手/增量跟手性、窄工具栏把手（以及既有的性能诊断/HUD、去 blur、工具栏置顶/置底）后重新打包，并重新通过便携启动验收（[portable-check.log](test-results/portable-check.log)）。从全新可写临时目录仅复制该 exe 后启动成功：窗口 1600×1000、浅色主题、**29** 个 `#toolbar button`（默认展开时28个可见+隐藏展开）、`window.wordApp` 可用、未打开文档状态正确；exe 旁生成 `data/`（profile/logs/crashes），日志为 `packaged=true` 且 dataRoot 指向 exe 旁目录；`%APPDATA%\WordAnnotator` 与 `word-annotator` 在启动前后均不存在/未被创建；通过界面请求正常关闭。便携启动还实际写出了 `gpu command switches`、稳定后的硬件 `gpu feature status` 等诊断日志。首次启动截图见 [portable-first-run.png](test-results/portable-first-run.png)，验收日志见 [portable-check.log](test-results/portable-check.log)。

### 未验证 / 已知边界

- **真实触控硬件未实测**：没有用实体触控屏、压感笔、手掌接触、驱动级多点触控验证。触摸/笔测试均为合成 PointerEvent；合成事件不能证明 Windows 驱动上报的 `width/height` 是否会被系统或触摸屏正确归一化。默认 30 px 手掌阈值、320 ms 手势窗口需要在目标白板硬件上校准；可在“防误触”中调整阈值。
- **Windows 系统边缘手势**：全屏切换已做窗口 E2E，但应用内 10 px 边缘 guard 只做了实现，没有在实体白板上做触摸验证。它只能吸收落在窗口内的页面触摸；Windows 的屏幕边缘/bezel 手势由操作系统/触摸驱动在应用之前接管，应用无法保证阻止所有真实边缘滑动。Ctrl+Alt+Del、Win 键、Alt+Tab 等系统级快捷键也不受本应用控制；全屏不是 kiosk/安全锁定模式。
- **没有在实体高 DPI 显示器/触控屏/不同屏幕尺寸上人工校验**：E2E 除 1600×1000、DPR 1 外，还通过只读覆写 `window.devicePixelRatio` 并派发 resize 模拟了 DPR 2 和 DPR 3（最终都钳制到 1.5×；195% 时两层 backing 为 2322×3283），以及 DPR 3 + 300% zoom 时两层 backing 为 3572×5051（仍按 1.5×，该竖版页未触发 4096；更宽页面的硬上限由单元测试验证）。能证明实现公式、上下文映射、层树和实时绘制走通，但这不等同于在真实 4K 屏、Windows 150%/250% 显示缩放、实体压感笔/多指驱动下测得的清晰度与帧率；1.5× 相对 2× 的细节损失也未做实体屏幕主观画质评审，只核对 backing、比例与实际渲染截图，实体设备仍建议现场确认。
- **文档保真度**：只支持 `.docx`，不支持旧 `.doc`、加密/受密码保护文档或损坏包；docx-preview 不是 Microsoft Word 的像素级排版引擎，复杂域、文本框、SmartArt、嵌入对象、特殊字体/分栏等可能与 Word 有差异。已实测的只是 fixture 的标题/段落/表格/列表/图片和分页。
- **性能验收的边界**：已在本机真实 Electron/Chromium 窗口逐帧测量（见上），但驱动 pointermove 的是页面合成 PointerEvent，不是实体触摸屏/数字转换器。上一轮完整套件在同一1.5×配置下的5.25秒长曲线中位14.8 ms（约68 fps），另一个独立终验为14.3 ms；本轮开启扩展诊断/追踪重测基线中位13.6 ms，移除 backdrop 后12.8 ms，加入实时 HUD 的单独复验13.4 ms。各组口径不同（诊断 tracing/HUD 有开销），详见上表；1.75×实验为19.5 ms，2×稳态为23.4 ms。结果有运行间波动，不承诺其他机器/刷新率的固定 fps 或零抖动，也没有在全屏、其他窗口尺寸或更深文档上逐一做性能回归。没有测试数百页、极大图片、300 MB 上限附近的文档或长时间（分钟级）多人并发；±1 页虚拟化与上述 O(新增点数) 设计不构成对所有硬件的硬实时保证。
- **打开其他文档前的不保存/保存分支未单独做 E2E**：代码与关闭流程共用同一确认逻辑和保存路径（已实现并有核心清理逻辑），但本次只实际跑了关闭的三选一和打开路径的 hash/corrupt 对话框；未对“脏状态下打开另一个文档→保存/不保存/取消”逐项跑自动化。
- **无自动保存与崩溃恢复**：只有显式点击“保存”才写 sidecar；没有自动保存、版本历史或从崩溃恢复未保存笔画。
- **未签名**：exe 未代码签名；没有自动更新；未做 Windows 10/11 之外平台或 ARM64 的目标测试。
- **无真实键盘/读屏器人工验收**：无键盘快捷键是设计目标；按钮具备中文标签和 aria 状态，但没有用实体键盘或 NVDA/讲述人做完整无障碍走查。
- **HMR 开发脚本** `pnpm dev` 未纳入 E2E；正式验证走生产构建和便携 exe。

## 项目结构

```text
word-annotator/
├─ src/
│  ├─ main/main.ts                   Electron 主进程：只读读取、sidecar 原子写、窗口/全屏/关闭握手、设置、日志、单实例
│  ├─ main/preload.ts                contextBridge API 与拖放路径桥
│  ├─ shared/contracts.ts            AppSettings、IPC channel 常量、设置严格清理
│  ├─ renderer/annotations.ts        AnnotationStore：增/擦/清屏、撤销重做栈、脏 token、sidecar 解析/序列化、几何命中
│  ├─ renderer/document-view.ts       docx-preview 渲染、页壳/canvas、±1 虚拟化、缩放锚定、输入映射缓存、尺寸防抖/活跃增量写入接入
│  ├─ renderer/canvas-metrics.ts     computeCanvasBacking：DPR≤1.5 钳制、4096 宽度硬上限、有效 DPR 比例
│  ├─ renderer/drawing-controller.ts  Pointer Events 状态机：笔优先、手掌、触摸手势、多指并发、工具/撤销接线
│  ├─ renderer/ink.ts                 整笔平滑（静态）、只画新点的 live 增量、荧光笔半透明、压感线宽
│  ├─ renderer/input-policy.ts        palm 阈值、手指绘制判定、pinch 数学
│  ├─ renderer/toolbar.ts / dialogs.ts / icons.ts
│  ├─ renderer/performance-diagnostics.ts  opt-in 报告 v2：flush/rAF、事件→提交延迟、>20ms丢帧、实时 HUD
│  ├─ main/compositor-trace.ts       仅主进程 CDP Tracing 聚合：legacy/现代阶段耗时
│  ├─ renderer/main.ts               UI 流程：打开/保存/确认、清屏、主题、全屏、工具栏位置、设置、toast
│  └─ renderer/styles.css            触控友好的浅/深主题、响应式工具栏
├─ tests/
│  ├─ unit/                          Vitest 单元测试
│  ├─ smoke.mjs / e2e-core.mjs / e2e-touch.mjs / e2e-live.mjs / e2e-perf.mjs / e2e-dialogs.mjs / e2e-window.mjs / e2e-toolbar-position.mjs / e2e.mjs
│  ├─ portable-check.mjs             便携 exe + CDP 验收
│  └─ e2e-helpers.mjs
├─ fixtures/教学示例.docx             6 页 demo（50,538 字节；sha256 见测试）
├─ scripts/                          开发启动、图标/示例文档生成
├─ build/icon.ico / icon.png         应用图标
├─ release/WordAnnotator.exe         单文件 x64 portable 产物（约 82.7 MiB）
├─ test-results/                     最近验证截图/日志
├─ package.json / pnpm-lock.yaml / tsconfig*.json / vite.config.ts
└─ README.md
```

### 代码中的关键常量

| 名称 | 值/位置 | 含义 |
| --- | --- | --- |
| `DEFAULT_SETTINGS` | `src/shared/contracts.ts` | 浅色、阈值 30、fingerDraw=true、onlyPen=false、最近颜色 []、toolbarPosition='top' |
| `PALM_THRESHOLD_MIN/MAX` | 10 / 80 | 手掌阈值范围，round+clamp |
| `GESTURE_START_WINDOW_MS` | 320 ms | 双指手势 vs 后落指并发书写的分界（见上） |
| `MIN_ZOOM` / `MAX_ZOOM` | 0.5 / 3.0 | 缩放范围；按钮步长 0.1 |
| `HIGHLIGHTER_ALPHA` | 0.36 | 荧光笔不透明度 |
| `highlighter width` | `baseWidth * 2.2` | 荧光笔实际宽度 |
| `MIN_POINT_DISTANCE` | 0.6 px | 同一笔过滤亚像素重复采样的阈值（页面逻辑像素） |
| `MAX_DEVICE_PIXEL_RATIO` | 1.5 | 每页 canvas 的有效 DPR 钳制上限（最终实测取舍；1.75 仍超目标） |
| `MAX_CANVAS_BACKING_WIDTH` | 4096 | 单页 canvas 的 backing 宽度硬上限（高度按有效 DPR 等比） |
| 缩放/resize 防抖 | 120 ms（`document-view.ts` 的 `scheduleSizeSettle`） | 仅 canvas backing 重建尾部防抖；pointermove 不受影响 |
| `MAX_DOCX_BYTES` / `MAX_ANNOTATION_BYTES` | 300 MB / 100 MB | 主进程防御性上限 |
| `electronBuilder.electronLanguages` | zh-CN, en-US | 精简打包语言 |
| DPI/zoom canvas | `computeCanvasBacking(pageWidth,pageHeight,zoom,dpr)` | 每页两层：base（已提交位图）+ live（每 rAF 只追加 `lastPaintedIndex` 之后的新曲线段；不整层清空） |
