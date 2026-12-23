# sidebar/ — 侧栏左下角条目的实现

- 职责：向宿主槽 `sidebar.footer.action` 提供余额条目（状态圆环 + 标签，点击展开信息浮层），并修正宿主 footer 容器的排版遗漏。
- 变更影响路由：改这里的可见行为 → 同步根 [README.md](../../../README.md) 与 [docs/ARCHITECTURE.md](../../../docs/ARCHITECTURE.md) 的界面小节；改 `footer-stack.module.css` → 同步 [docs/ARCHITECTURE.md](../../../docs/ARCHITECTURE.md) 的宿主覆盖说明。
- 使用约束与工作偏好 → 见 [AGENTS.md](AGENTS.md)。
- 上层手册 → [../README.md](../README.md)。
- 回根 → [../../../AGENTS.md](../../../AGENTS.md)。

## 坐标

- 入口是 [../index.tsx](../index.tsx)：它 import 本目录的 `SidebarBalance`，并以副作用导入 `footer-stack.module.css`。
- 槽位声明、owner props 与渲染点都不在本目录，见根 [活跃坑](../../../AGENTS.md#活跃坑) 与 [决策记录](../../../.agents/notes/2026-09-17-footer-stack-override.md)。
- 宿主容器 `.footerActions` 的实情：不换行的 row flex、没有 `flex-direction`、没有 `gap`、没有 `flex-wrap`。

## 文件

### SidebarBalance.tsx

- 职责：条目全部行为 —— 场景订阅、**币种选择**（浮层的「改用 X」直接写设置作用域的 `displayCurrency`，与设置卡片共用同一条写路径，见 [决策记录](../../../.agents/notes/2026-09-19-currency-single-source.md)）、点击开关浮层、**展开态悬浮条目报出余额金额**、刷新模拟与冷却、Escape 与外部点击关闭。
- 关键导出：`SidebarBalance`（本目录唯一对外组件）、`SidebarBalanceProps`（`wide` / `t` / `config` / `configSlotProbe`）。
- `configSlotProbe` 由 [../index.tsx](../index.tsx) 建好后经 props 传进来，本目录只订阅它的三态（`useConfigSlotState`）；**提示必须可撤销**，所以订阅而不是读一次。
- **悬浮气泡两态都挂，锚是整条按钮**：整条触发按钮包一层官方 `Tooltip`，内容是 `../situation.ts` 的 `hoverTextOf`（数字可信报金额，否则报这个处境自己的文案），标题 / 赠送充值拆分 / 状态解释都不加；底色用原语自带的 `--dsw-alias-tooltip-bg`，**不许自绘黑底**（字面色值红线，自绘也会跟主题脱节）。`hoverText` 为空时不包这一层 —— 不留空气泡。
  **命中区跟着按钮走，不是跟着图形走**：展开态 44px 整行、折叠态 36×36 命中区，悬浮灰底覆盖到哪里就弹到哪里。
  折叠态从前挂的是 `PercentRing` 的 24px SVG 原生 `title` —— 原生 title 的命中面**就是那个 `<svg>`**，
  于是按钮边缘那圈有灰底却不弹，同一块悬浮区内圈外圈不一致（见 [决策记录](../../../.agents/notes/2026-11-14-hover-hit-area-is-the-button.md)）。
- **同一时刻只允许一个气泡**：标记（感叹号）那层 `Tooltip` 嵌在外层里，原语用 `TooltipSuppression` 上下文让内层可见时压掉祖先；**浮层已打开时外层 `disabled`**（面板里就有这份数据，且指针通常还停在条目上）。动这两层包装要实机复核。
- 被谁依赖：[../index.tsx](../index.tsx) 的 `SidebarSeatComponent`。
- 改后必测什么：展开态（圆环 + 标签）与折叠态（36×36 圆环）都可见；**折叠态的悬浮背景与上方官方条目同为 12px 圆角（不是正圆）**；点条目开浮层、Escape 与外部点击关；`aria-expanded` 跟随开合；**点上方邻居条目要落到邻居身上**；两态悬浮出**同一句话**的气泡、**指针停在感叹号上只有一个气泡**、浮层打开时不出气泡；**折叠态停在按钮边缘（圆环之外、命中区之内）也要出气泡**，且两态 DOM 里都没有 SVG 原生 `<title>`（`test/hover-parity.test.ts` 两条结构性断言）。

### SidebarBalance.module.css

- 职责：条目几何 —— 展开态是**与官方账号行逐值相同**的整行条目（行高 44 / 内边距 6 / 间距 8 / 左右各内缩 2px / 12px 圆角），折叠态是 36×36 命中区，**悬浮背景是 12px 圆角矩形**（与官方 `.collapsed .iconButton` 同款；圆角形状由全局 `--dsw-corner-shape` 的 `superellipse(1.5)` 决定，本处**不写** `corner-shape: round`），两者各自的上外边距。
- **对齐的基准是「正下方那一行」= 官方账号行**（头像 + 名字），不是面板行那一族：真机实测账号行 `x=10 / w=260 / h=44 / padding 6 / gap 8`、头像 24×24、标签左缘 `x=48`。我们照同一组值写，于是**图标列同宽、两行文字左缘逐像素对齐**（实测 `labelXDelta = 0`）。从前那套 `width: calc(100% + 4px)` + 负外边距（±2px 外扩）对齐的是面板行，与头像行差 4px。
- **圆环的窝是 24×24，环径也是 24** —— 与官方头像同大；两态同一个窝（官方折叠态头像也是 24px），所以环径不再随形态变。环的**墨迹**外径 = 24 × 14/16 = 21px：那条 1 格的留白是圆环几何的一部分（见 [PercentRing.tsx](PercentRing.tsx) 的 `RING_INSET`），与官方字形在 16 格里的留白同族，**别为了「看起来一样大」把 svg 撑大** —— 撑大会让标签与图标列的左缘一起漂。
- 关键导出：CSS Module 类 `root` / `trigger` / `icon` / `label` / `marker`。
- **`.marker` 的 1.5px 相对位移是墨迹对齐，不是布局修正**：三个盒子（按钮 44 / 标签 22 / 标记 12）的中心逐值相同，偏的是**墨迹** —— 图标墨迹就在它自己的盒中心，文字墨迹比 22px 行盒中心低（实测中文标签 +1.25px、英文 +2.00px），所以图标看着**偏高**。补偿只写这一格（`position: relative; top: 1.63px`，两种标签的残差 0.25 / 0.50px），**不动 `.label`、不动行高** —— 那会改到整行几何与邻居。
- 被谁依赖：`SidebarBalance.tsx`。
- 改后必测什么：展开态在侧栏 264~420px 全区间都不塌；折叠态与上方条目保持 8px 间距；根节点在纵向堆叠容器里仍占满一行；**与正下方账号行并排看**：两行等宽等高、圆环与头像同大、两行文字左缘齐平（真机判据：`labelXDelta = 0`、`ringW = avatarW = 24`、两行 `height` 都是 44）；**`.marker` 的 1.63px 还在**（删掉它就回到「图标偏高」）。

### BalancePopover.tsx

- 职责：浮层表面 —— 标题行（**左端图标与文字是一个外链**、**右端一个无文字的 Plugins 图标按钮**，见下）、余额/赠送/充值三行、币种不匹配的说明与**只剩一个**的动作（「改用 X」）、缺配置槽的诊断行、底部刷新时间与刷新按钮。
- 关键导出：`BalancePopover`、`BalancePopoverProps`（除 `configSlotWarning` 外，还有 `useShownDisabled` 与 `pluginsAction`；`onOpenPlugins` / `onOpenSettings` 已随落点改档与「去设置」删掉）、`PluginsAction`（动作 + 落点，见下）、`BALANCE_PLACEHOLDER`。
- `configSlotWarning` 非 null 时复用既有的 `notice` / `noticeText` 渲染一行英文 `[WARN]`（无动作按钮、无新增样式）。
- 标题行是外链：`https://platform.deepseek.com/usage`，`target="_blank"` + `rel="noopener noreferrer"`，新标签页打开官网用量页；文字带下划线但**颜色 `inherit`**（宿主没有「链接色」这类语义 token，硬套会破配色纪律），图标是 svg、不吃 `text-decoration`。
- **标题行右端的 Plugins 图标按钮**：无可见文字，`aria-label` 与 tooltip **逐字同源**（同一个 `pluginsLabel`）；图标 `IconPluginPinwheelOutlineRegular` 与宿主侧栏 Plugins 条目同字形（图标按**笔画粗细**分 `Regular` / `Medium`，尺寸走 `size` prop），样式逐值照抄宿主 `.iconButton`（28×28、圆角 `var(--dsw-radius-sm)` —— **裸引，不写回落**：声明的那条线上该 token 一定存在，换线前它才带 `50%` 回落；不写 `corner-shape`，继承宿主全局 superellipse；hover 用 `--dsw-alias-interactive-bg-hover`），并显式 `cursor: pointer`（浮层面板自己写了 `cursor: default`）。点它跳转并**关闭浮层**。
  - **一处有意不分道的地方：不给它负外边距**。宿主那处（`sidebar-files` 的信息按钮）用 `margin-block: -2px` 把 28px 控件压回 18px 文字行，**因为那边不纵向滚动**；浮层的标题行在 `.body` 里，而 `.body` 是 `overflow-y: auto` —— 负外边距会把控件顶到行盒之外、被裁掉，表现是悬停时灰底顶部缺一条。所以这里让行就是 28px，多出的 10px 由 `.panel` 顶边距（11px）与 `.title` 下边距（3px）吸收，见 [BalancePopover.module.css](#balancepopovermodulecss)。
- **落点是两档，措辞跟着分档**（`PluginsAction.reachesConfig`，由 [../index.tsx](../index.tsx) 的 `createPluginsNavigation` 按**服务在不在**给出）：
  ① 宿主 provide 了跨插件深链服务 `pluginNavigation.openBundle(包名)` 时**直达本插件的配置格**，话术是「打开插件配置页」；
  ② 服务缺席（更早的宿主线）或深链抛错时退回 `ctx.layout.selectPanel('plugins')` 的 **Plugins 列表页**，话术跟着退回「打开插件页」。
  **不许用一句话盖住两种落点** —— 说了去哪就得去哪，这与「不留按不动的死按钮」是同一条纪律。
  两条链各自 `ctx.inject`、各有挂载点（谁先到都不影响另一个）；`layout` 服务缺席时**整块不渲染**，深链与 `selectPanel` 的抛错各有具名 catch，都只 `console.warn` 一笔。
  面板 id 与包名都用字面量（`'plugins'` / `BUNDLE_CONFIG_KEY`），**不 import 别的 feature plugin 的值导出**。宿主侧的缝：`ui-plugin-manager/src/client/index.ts` 的 `ctx.reflect.provide('pluginNavigation', …)` 与 `ui-layout/src/client/service.ts` 的 `selectPanel`。
  **判据是服务在不在，不是版本号**：同一份产物在不同宿主线上落点不同 —— 装到没有那条服务的宿主上，深链这一档整条不存在（本机踩过，见[本轮记录](../../../.agents/notes/2026-09-25-deep-link-needs-host-service.md)）。
- 被谁依赖：`SidebarBalance.tsx`，经 `createPortal` 挂到 `document.body`。
- 改后必测什么：面板 `role="dialog"` 与 `aria-label` 仍在；三行金额与时间文案随场景变化；**刷新按钮三档都有气泡**（静止 / 正在刷新 / 冷却，冷却中悬停灰按钮也必须出字）；**状态行只在失败时开口**，冷却与刷新中都不借它说话；点浮层内部不关闭浮层；点标题确认新标签页打开官网用量页、当前页不跳转、浮层不关、文字颜色与改动前一致；**右上角图标的悬浮文字与它真正的落点一致**（有深链服务 ⇒「打开插件配置页」且落在本插件的配置格；没有 ⇒「打开插件页」且落在列表页）且点击后浮层关闭；宿主无 `layout` 服务时该图标不出现；币种不匹配那段只有一个按钮。

### BalancePopover.module.css

- 职责：浮层皮肤与**定位** —— **容器句**逐条对齐官方 `ui-chat` 的 `stat-dialog.module.css`（StatsPills 与 TurnUsagePanel 共用那套），**材质句**照同槽邻居的官方 cordis 面板 `packages/extensions/ui-cordis/src/client/CordisPanel.module.css`。
- 关键导出：CSS Module 类 `panel` / `panel::before` / `body` / `title` / `titleLabel` / `titleRule` / `iconButton` / `details` / `notice` / `noticeText` / `noticeActions` / `footer` / `updated` / `status` / `refresh`，以及 `@position-try --dsb-balance-window`。
- **定位全在这份样式表里**（CSS Anchor Positioning）：`.panel` 用 `position-anchor: --dsb-balance-anchor` 挂到触发区根节点（`SidebarBalance.module.css` 的 `.root` 写的 `anchor-name`）上，`bottom: calc(anchor(top) + 8px)` 向上展开、`left: clamp(12px, anchor(left), …)` 左缘对齐并钳进视口 12px、`max-height` 走视口、`position-try-fallbacks` 兜回极端情形。**JS 既不量尺寸也不传坐标**（宿主 rc.2 删掉了 `useAnchoredPosition`，见 [决策记录](../../../.agents/notes/2026-11-13-css-anchored-popover.md)）。
  - 选择器是 `section.panel`、尺寸几条带 `!important`：为了压过**另一个已装插件**注入的那张 ≤520px「手机版」样式表（它用全局 `[role="dialog"]` 选择器，把页面上**每一个**对话框都撑成整屏）。识别判据是**那条规则的选择器形状**，仓内不记对方的插件名。
  - **`.body` 是 `<section>` 不是 `<div>`**：同一张样式表对 `[role="dialog"] > div` 写了一串 `!important`（overflow hidden、最末一个 div 自己滚），换成非 div 就一条都不命中。
- **滚动在 `.body` 上、不在 `.panel` 上**：材质层是 `.panel::before` 的 `inset: 0` 绝对定位伪元素，放进滚动容器会跟着内容滚走，滚动后下半截就没有填充与磨砂。官方 `Menu` 同一结构（卡片不滚、内部 `.viewport` 滚）。
- **`.body` 是滚动容器 ⇒ 它里面的控件不许探出自己那一行**：`overflow-y: auto` 会裁掉越界内容，负外边距在这里不是「压缩行高」而是「被切掉一截」。标题行因此是 28px（右端那个图标按钮撑的），多出的 10px 由 `.panel` 顶边距 `11px` 与 `.title` 下边距 `3px` 吸收 —— `11 + 5 = 16`、`3 + 5 = 8`，与官方 stat-dialog 的 16 / 8 逐值等价，基线不动。
  - 判据：`test/redlines.test.ts` 的「滚动容器里的控件不许用负外边距探出行外」一条（含反向控制：那两个控件确为 28px、面板字号基准确为 12px / 行高 18px）。
- **提示气泡的排版由它落进去的那一行决定**：`Tooltip` 原语把气泡渲染在锚点按钮的**同级**，而气泡只自带 13px / 20px / 颜色，**从不声明字重**。所以 `.title` 与 `.footer` 这两行**不声明排版**（字号 / 字重 / 颜色），需要的文字各自声明；字号基准只在 `.panel` 上写一次。
  - 从前把 `font-weight: 500` 挂在整行 `.title` 上，加粗的意图漏进右上角那枚 Plugins 按钮的气泡，而右下角刷新按钮的气泡仍是 400 —— 同一个浮层里两个提示一粗一细（活宿主实测：唯一差异就是字重，其余逐值相同）。
  - 判据：`test/redlines.test.ts` 的「装着提示气泡控件的那几行不许声明排版」（含反向控制）。
- **材质分两层，别合回一层**：`.panel` 只留 `isolation: isolate` / `z-index` / 圆角 / `box-shadow` 与描边重绑；半透明填充与 `backdrop-filter: var(--dsw-menu-backdrop-filter)` 画在 `.panel::before` 上。理由两层：
  ① 官方规范要求写 `--dsw-specific-menu` 的表面在同一条规则里配那条滤镜（官方把菜单材质拆成了这两条 token）；
  ② 滤镜非 `none` 的元素会成为 fixed 后代的包含块，而本面板内部有两个**非 portal** 的 Tooltip 气泡（Plugins 图标与刷新按钮）——写在 `.panel` 上会让它们按视口算好的坐标变成相对面板的偏移，气泡直接跑出屏幕。
- 被谁依赖：`BalancePopover.tsx`。
- 改后必测什么：宽度三行（`max-content` + 上下界都随视口收缩）在窄窗口下不溢出；**360 / 480 / 600 / 700 / 721 五个宽度下面板 rect 都落在视口 12px 内边距里**（真机量，见 [决策记录](../../../.agents/notes/2026-11-13-css-anchored-popover.md)）；浮层底边与触发行上缘正好差 8px；标题与明细之间只有一条分隔线；亮暗两色下文字仍可读；**悬停右上角 Plugins 图标与右下角刷新按钮时，气泡仍紧贴各自的按钮**（材质层回归判据，它同时证明 `.panel` 上没有滤镜）；**面板背后有内容时看得出模糊**；**悬停那两个图标按钮时灰底四边完整**（顶部不缺一条 —— 那是控件探出行外被 `.body` 裁掉的形态，见上一条）；标题文字与分隔线的间距与官方 stat-dialog 看起来一致。

### PercentRing.tsx

- 职责：折叠与展开**共用**的状态圆环；弧长是「余额 / `warn` 阈值」的比例，颜色只表达状态。
- 关键导出：`PercentRing`、`PercentRingProps`（`state` / `marker` / `ratio` / `size`）、`RingState`、`RingMarker`。
- `marker` 是中心记号，两个取值：`'cross'`（斜交 —— 读不到）与 `'plus'`（正交 —— 待配置）。
  两者**几何同源**：同一个 `MARK_ARM`（= 内半径 / 2 / √2）、外接框逐值相等，只差 45° 朝向，
  所以灰度 / 色盲 / 12px 下都分得开，不靠颜色。改了记号必须同批改红线里那两条几何断言。
- 被谁依赖：`SidebarBalance.tsx`，两个形态都用它；形态由 [../situation.ts](../situation.ts) 的
  形态表给出，弧长由 [../model.ts](../model.ts) 的 `ringRatioOf` 给出。
- **几何分两处照官方，不是整份照抄同一个文件**：网格与笔画照左栏那批图标（`viewBox="0 0 16 16"`、笔画 1 = 宿主 `ui-primitives/src/icons/index.tsx` 的 `ICON_REGULAR_STROKE`），弧的读法照官方 `ContextMeter`（宿主 `packages/client/ui-conversation/src/client/skeleton/ContextMeter.tsx` 的 `ContextMeter`）。圆心 (8,8)、`r=6.5`（与官方 `ContextMeter` 同一个公式：边长/2 − 圆留白 − 笔画/2）：墨迹外径 14 落在 16 的格里、四周各留 1，与官方字形 12–13.75 的墨迹跨度同档（另加一格容差，见红线）。
- **不带悬停提示**：提示挂在外面那条触发按钮上（`SidebarBalance` 的官方 `Tooltip`），锚是按钮的命中区而不是这个 24px 图形 —— 环若自己挂 SVG 原生 `<title>`，按钮边缘那圈有悬浮灰底却没有提示。
- 改后必测什么：四档 `state` 各自的颜色；`ratio` 为 0 时 svg 里没有 `.fill` 那条弧、为 1 时是满环；`cross` 与 `plus` 各恰好两条 `<line>`；svg 自身的 `aria-hidden` 仍在（语义由外层 `aria-label` 承担）；**弧的接缝仍在 12 点** —— 靠 `transform="rotate(-90 8 8)"`（圆心跟着 `VIEW` 走），**不是 `stroke-dashoffset`**（换成 dashoffset 会把接缝挪回 3 点）。

### PercentRing.module.css

- 职责：圆环几何（轨道 + 进度环 + 中心记号）与按 `data-state` 的配色。
- 关键导出：CSS Module 类 `ring` / `track` / `fill` / `marker`。
- **颜色只在 `.ring[data-state='...']` 上定一次**（赋给 `color`），弧与中心记号都取 `currentColor`；别在两处各写一份 token。
- **中心记号只有一条规则**（`.marker`）：叉（斜交）与＋（正交）几何同源、共用同一个类 ——
  分叉成两个类就会各自漂各自的 `stroke-width`，红线会红。
- 被谁依赖：`PercentRing.tsx`。
- 改后必测什么：轨道与环线宽一致（都是 1）；**四档 `data-state` 全部命中，含 `idle` 走 `--dsw-alias-state-idle-primary`**；两个记号与环同宽（都是 1）且随 viewBox 缩放；圆角线帽只加在环与记号上、轨道保持平头。

### footer-stack.module.css

- 职责：修正宿主 `.footerActions` 的排版遗漏 —— 它被写成不换行的 row flex 且没有 `flex-direction`。
- 关键导出：没有类名，只有一条全局规则 `div:has(> [data-slot='sidebar.footer.action']) { flex-direction: column }`。
- 为什么存在：两个真实占用者（官方 cordis 面板、已装第三方用量面板）都把根节点写成满宽且 `flex: none`，横排下后一个条目会被挤到 0 宽、彻底不可见。
- 关键机制：宿主类名是 CSS Modules 哈希、写不出来，只能用槽锚点反选它的父元素。
- **依赖面：这条规则依赖浏览器支持 `:has()`，并依赖框架统一添加且始终存在的 `data-slot="sidebar.footer.action"` 锚点属性。**
- 锚点为什么唯一：那个锚点是 `display: contents`，所以它的父元素有且只有一个，就是 `.footerActions`。
- 被谁依赖：[../index.tsx](../index.tsx) 的副作用导入。
- 改后必测什么：footer 里多个条目纵向堆叠、每条都完整可见；宿主若以后自行补上 `flex-direction`，本规则与之一致、不冲突。

## 时效

- 后端只说「这份快照到现在多久」（`ageMs`），本地年龄由前端自己推。
- **基准是「收到那份响应的时刻」**，不是组件挂载时刻。基准不跟着响应走的话，
  自动轮询带回来的新快照永远拨不回「刚刚」，只有手动刷新看起来才会动 —— 那是一条真实缺陷。
- 判据只有一处：[../model.ts](../model.ts) 的 `currentAgeMs`（已知年龄 + 此后流逝的时间）。
- 视图与基准在 `SidebarBalance.tsx` 里合成同一份状态（`view`）：两者必须一起换。
- **端点不可达时不动基准**：那条路上没有新快照，说「刚刚」是假话。
- 浮层只收一个算好的 `ageMs`，自己不做时间算术；年龄只在浮层打开时按秒推进。

## 刷新与冷却

- **两个出口，各说一件事**：`model.ts` 的 `refreshViewOf(refreshing, cooldownSeconds, failed)`
  一次判出两样东西，组件不再有并列分支 ——
  `button`（`idle` / `refreshing` / `cooling`）进**按钮气泡**，回答「这按钮为什么按不动」；
  `status`（`failed` / `null`）进**状态行**，回答「这次成没成」。
- **按钮气泡永不被掐掉**：从前 `disabled={refreshing || cooling}` 让用户在「按不动、最想知道为什么」
  的那一刻得到沉默。气泡现在三档都有话，按钮自己的 `disabled` 语义不变
  （Chromium 在 `disabled` 按钮上仍派发 `pointerenter`，实测气泡照常出现）。
- **冷却只在气泡里报秒数**，状态行不再重复；刷新中由按钮转圈表达。
- **失败要说出来**：`refreshFailed` 只由 `catch` 置位（后端说「还在冷却里」不算失败），下一次点击清掉。
  从前它只在「一次都没成功过」时换成错误视图，于是「已有数据 + 这次没刷成」这条最常走的路径
  一句反馈都没有。

- **权威在后端**：`POST /api/v1/balance/refresh` 回的 `{ triggered, cooldownMs }` 决定还要等多久。
  被拒绝（`triggered: false`）时按它给的剩余毫秒收尾，不拿配置值重新数一遍 —— 否则后端只剩 1 秒，界面又从满格倒数。
- **客户端的截止时刻从「拿到结果那一刻」起算**（[../model.ts](../model.ts) 的 `cooldownUntilOf`），
  比后端的窗口晚一个往返 ⇒ 按钮亮起来时按下去一定真的会抓。
- **截止时刻与展示用的「现在」必须同一刻设**：`cooldownSecondsOf` 拿两者相减再 `ceil`，
  用上一秒留下的旧值去算，5 秒会显示成 6 秒 —— 而按钮的禁用判据也是那个值，等于真的多禁一秒。
- 解禁落在截止时刻上（一条一次性定时器），不靠每秒走钟：走钟只保证「不晚于 1 秒」。
- 「现在」只在浮层打开时推进；打开那一帧用 layout 效果先拨正，否则会先画出一帧旧值。

## 来源标签

- 浮层标题（左上角那枚链到官网用量页的链接）**右边**跟一个括号标签。
  **优先报「哪一份凭据」**：`（sk-c08d*****3b84）` 或 `（张三）`；
  身份读不到时才退回**「哪条路」**：`（API Key）` / `（账号登录）`。
  两类问题不同 —— 路名回答「官方端点还是账号」，身份回答「具体是哪一把」，
  而后者正是用户换完 key 想确认的东西。
  **它在链接外面**：标签说的是这个数字的来路，不是官网用量页的入口 —— 放进链接里会跟着下划线，读起来像标题的一部分。
- 标签文本**连括号一起来自词典**（中文全角、英文半角带前置空格），本目录只拼接。
  身份那档是 `popover.source.identity`（`（{identity}）`），由 `interpolate` 填。
- **身份跟数字一起来**（`BalanceResponse.sourceIdentity`，契约 §8.3），**不是另外去读 `/sources`**：
  两个端点各有缓存、各自刷新，换 key 那一刻标签会先跳、数字还停在旧的 —— 那就是标错来源。
  **形状守卫**在 `../model.ts` 的 `sourceIdentityOf`（旧宿主没有这个字段 → `null`）。
- **标签会被省略号截断**（浮层只有 300px，这一行还要留鲸鱼图标与右端按钮），
  完整值挂在 `title` 属性上。所以 CSS 那条`.sourceLabel` 必须能收缩 —— `flex: none` 会把标题挤出面板。
- 路名那档的判据：`../model.ts` 的 `sourceLabelKeyOf`（认不出来回 `null`，**不标**）。
- **出现条件是「这一份数字真的在屏幕上」**（组件里判 `shown !== null`）：**没有数字就不标**。
  曾经它是一个写死在处境形态表里的开关（`showSource`），已删除 —— 表按**处境**给值，
  而同一处境下「有没有数字」还会变：`account-unavailable`（账户停用）上游可能给空的
  余额列表，那时 `shown === null`，按表标就会在一份空浮层里写「（API Key）」。
  判 `shown` 之后这条路径自动正确，也不需要为每个处境各想一遍。
  从前那条判据是 `state === 'empty'`，漏掉了「插件端点不可达」—— 那一路上本来一个数字都没有，
  却会标出「（API Key）」。现在它由 `gauge` 族统一决定，不会再有例外路径。
- **标题与标签合成一组**（`.titleMain`）占住左端：这一行是 space-between 的两端布局，
  三个并列子元素会把标签推到行中间；标签要紧贴标题右侧，右端仍归那个图标按钮。
  这一层是官方结构里没有的（官方 `.titleLabel` 只有图标 + 文字），代价是**居中要自己声明**。

## 处境与形态

- **本目录不做形态判断**：环、文案、中心符号、要不要标来源，全部读 `../situation.ts` 的形态表
  （一次 `presentationOf`）。组件里不再出现 `state` / `severity` / `error.code` 的分支 ——
  从前那三样各拼各的，会出现「环说 A、文案说 B」。
- 表格（处境 → 环 / 文案）见 [docs/UI-HANDOFF.md](../../../docs/UI-HANDOFF.md) 的 §四；
  合并意图与「为什么是 5 个族」写在 [../situation.ts](../situation.ts) 的注释里。
- **五个族对应五种「用户此刻要做什么」**：看数字（`gauge`）/ 等（`pending`，转动的弧）/
  去配置（`needs-credential`，＋）/ 什么都不用做（`empty`，空环）/ 去查（`unreadable`，叉）。
  **任何两族都不许同形** —— 同形就是「用户要做的两件事在屏幕上分不出来」，
  这条不变量由 `test/render-matrix.test.ts` **渲真组件**钉住（不是读形态表：
  表里写 `arc: 'gauge'`，余额为 0 时其实不画弧，只看表会漏掉这种同形）。
- 两条与用户直接相关的差异：
  - **「没接入」与「接入了但读不到」**：前者是灰环 + 中心**＋** +「尚未配置凭据」（要你去配置），
    后者是红环 + **叉** +「读不到余额」（去查）。两个记号几何同源、只差 45° 朝向。
    叉的语义是「**这里没有可用的数字**」—— 读不到**或用不了**（账户停用）都算。
  - **「加载中」与「账户没钱」**：都曾经是灰空环，逐像素相同。现在前者多一条
    **不完整的转弧**（照官方 `StateDot` 的 `ongoing`；整圈转等于没转，圆是对称的）。
- 有旧快照就显示旧快照**（处境 `stale`）**：数字照常显示、来源照常标，只在文案上说它旧。
- 首帧是 `checking`（「正在获取」），**不再**先说「尚未配置」—— 那会儿只是还没问到。

## 路由提示

- 「当前会话在用哪条路由」由父代理建好当 prop 传进来（`routeHint`），本组件只订阅它，
  把它交给 `requestBalance` / `requestRefresh`；**本组件不判断该用哪条来源**。
- 提示一变（切会话、同一会话内换模型）就带着新提示重问一次后端 —— 那两条更新路径在
  [../route-hint.ts](../route-hint.ts) 里，读不到宿主服务时整条提示缺席，后端回落全局默认路由。
- 后端拒绝认这条提示时按固定顺序兜底（Key 优先），所以「切到非官方供应商」不会让界面空掉。

## 与外部插件的隐式契约

- 已装第三方插件 `dsh-usage-statistics-panel` 用 `button[aria-haspopup="dialog"]` 从它自己的按钮往上逐层查找设置触发按钮，所以我们的触发按钮不带这个属性。
- 同一个插件还扫 `[role="dialog"] nav button` 并按文字匹配注入图标，所以本目录的浮层里不放 `<nav>` 包着的按钮。
- 详情与后果见 [AGENTS.md](AGENTS.md)。
- **存史**：上面两条的依据是**当时**邻居插件自己的实现 —— 它不是我们的依赖；记下来是为了解释这两个"不做"为什么存在，完整事故见 [postmortem](../../../docs/postmortem/2026-09-17-aria-haspopup-neighbour-collision.md)。
