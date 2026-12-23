# sidebar/ — 规则层

继承根规则，见 [../../../AGENTS.md](../../../AGENTS.md)。

sidebar/ 特有约束：

- 触发按钮**不许**写 `aria-haspopup`。
  - 理由：已装的 `dsh-usage-statistics-panel` 用 `button[aria-haspopup="dialog"]` 从它自己的按钮往上逐层 `querySelector` 去找设置触发按钮，并假设整条侧栏底部只有一个这样的按钮。
  - 后果：我们与它同在一个槽容器里、注册得又比它晚，那个选择器会先命中我们并 `click()`，表现成「点邻居却弹出我们的浮层」。
  - 替代：用 `aria-expanded` 表达同一个事实，它不会被那条启发式命中；浮层面板自己的 `role="dialog"` 不受影响。
  - 落地位置与完整说明：`SidebarBalance.tsx` 里触发按钮上方的注释。
- 浮层里**不许**放 `<nav>` 包着的按钮。
  - 理由：同一个插件的 MutationObserver 会扫 `[role="dialog"] nav button`。
  - 后果：按钮文字若与它自己的分区名相同，它会摘掉该按钮的第一个 `<svg>` 并塞进自己的图标。
- **存史（2026-09-20）**：上面两条的成因是**当时**邻居插件自己的实现 —— 它不是我们的依赖，
  也不属本工作区。此两条仅存史，解释触发按钮与浮层的形状为什么是这样；
  完整事故见 [postmortem](../../../docs/postmortem/2026-09-17-aria-haspopup-neighbour-collision.md)。
- 折叠与展开**共用同一个 `PercentRing`**，不许出现形态切换。
  - 即：侧栏开合时图标不能从一种图形换成另一种，两态只能相差尺寸。
- 悬停提示的锚**必须是那条触发按钮**，不许挂在图标上，也不许给 `PercentRing` 加 `title`。
  - 理由：原生 `<title>` 的命中面**就是承载它的那个元素** —— 挂在 24px 的 `<svg>` 上时，
    36×36 按钮边缘那圈（有悬浮灰底、看得出可悬停）什么都不弹，同一块悬浮区内圈外圈不一致。
  - 落地：两态都包官方 `Tooltip`（展开 44px 整行 / 折叠 36×36 命中区），只差 `side`；
    `PercentRing` 因此**没有** `title` prop —— 谁都别再把它加回来（那会变成两层提示）。
  - 判据：`test/hover-parity.test.ts` 的两条结构性断言（气泡的直接子元素是 `<button>`；
    两态都不出现 `<title>`），渲真组件跑。
  - 缘由与被否决的改法见[决策记录](../../../.agents/notes/2026-11-14-hover-hit-area-is-the-button.md)。
- 浮层**关闭态必须是卸载**（`{open ? createPortal(...) : null}`），不许留下任何可命中区域。
  - 理由：面板是 `position: fixed` 的大盒子，若留在 DOM 里会参与命中测试并盖住邻居。
- 浮层只经 `createPortal` 挂到 `document.body`，外部点击判定必须传第 4 个参数 `panelRef`。
  - 理由：面板 portal 出去后不再是根元素的 DOM 后代，不传就会被判成「外部」，点浮层内部也会关闭。
- 浮层定位**全在 CSS 里**（CSS Anchor Positioning），不许用 JS 读矩形定位、也不许跟踪滚动/视口重算。
  - 两侧各写一次锚点名：触发区根节点 `anchor-name: --dsb-balance-anchor`（`SidebarBalance.module.css` 的 `.root`），
    面板 `position-anchor: --dsb-balance-anchor`（`BalancePopover.module.css` 的 `section.panel`）。**改名必须同批改两处**，
    漏一边的表现是面板飘到视口左上角。
  - 位置公式：`bottom: calc(anchor(top) + 8px)`（向上展开、间距 8，= 从前的 `side: 'top'` / `gap: 8`）+
    `left: clamp(12px, anchor(left), …)`（左缘对齐并钳进视口 12px，= 从前的 `margin: 12`）+ `max-height` 视口上限
    + `position-try-fallbacks` 兜底。
  - **`anchor()` 进不了 `max-height`**（Chromium 实测：整条声明被算成 `none`，只有 `anchor-size()` 在那里有效），
    所以垂直上限走 `100dvh`、极端情形靠 `position-try-fallbacks` 回退 —— 别试图把 `anchor(top)` 写进去。
  - **滚动在 `.body` 上、不在 `.panel` 上**，且 `.body` 的元素名是 `<section>`：材质层是 `.panel::before` 的
    `inset: 0`，放进滚动容器会跟着内容滚走（滚动后下半截没有填充与磨砂）；而 `<div>` 会被另一个已装插件的
    `[role="dialog"] > div` 那条 `!important` 规则改写。两条都由红线钉着，改元素名或搬滚动位置要同批改断言。
  - **`overflow-y: auto` 会裁掉越界内容 ⇒ 浮层里的控件不许探出自己那一行**：别学宿主文件树那种
    `margin-block: -5px`（28px 控件压进 18px 文字行）—— 那边不纵向滚动，这里会切掉悬停灰底的一条。
    标题行就按 28px 排，多出的 10px 由 `.panel` 顶边距（`11px`）与 `.title` 下边距（`3px`）吸收
    （`11 + 5 = 16`、`3 + 5 = 8`，与官方 stat-dialog 逐值等价，基线不动）。
    判据是 `test/redlines.test.ts` 的「滚动容器里的控件不许用负外边距探出行外」；
    理由与被否决的三种改法 → [决策记录](../../../.agents/notes/2026-11-14-popover-row-height-absorbs-control.md)。
  - **选择器是 `section.panel`、尺寸几条带 `!important`**：另一个已装插件在 ≤520px 用**全局** `[role="dialog"]`
    选择器把页面上每一个对话框撑成整屏。识别靠**那条规则的选择器形状**，仓内不记对方的插件名
    （它会换，也不是我们的依赖）。对方收窄选择器后可退回裸声明 —— 那时同批改红线。
  - 理由：宿主在 RC 线的一个 rc 之间删掉了 `primitives` 的 `useAnchoredPosition`（官方迁移指南
    `docs/upgrade-guide/v0.2.2-alpha.2/css-anchored-menus/guide.zh.md`；被跟的那条线见 `package.json` 的 `engines.dsh`）。
    它在**渲染期**才炸，表现是整条条目被宿主当成坏槽退役，而 `tsc` 与全量测试全绿 —— 只有产物级判据拦得住。
  - 判据：`test/artifacts.test.ts`（产物里不许出现该符号）+ `test/redlines.test.ts` 的「浮层定位（CSS 锚点）」一组。
  - 取舍与那条全局对话框样式表冲突的逐条处置 → [决策记录](../../../.agents/notes/2026-11-13-css-anchored-popover.md)。
- 金额一律按字符串处理，只用 `../model.ts` 的 `formatMoney` / `formatAmount`。
  - 禁止 `parseFloat` 后比较或累加；相等与累加都在后端。
- **形态从处境派生，本目录不做形态判断**：环 / 中心记号 / 文案一次
  `presentationOf(situation, severity)` 全拿到（[../situation.ts](../situation.ts)）。
  组件里不得再出现 `state` / `severity` / `error.code` 的分支。
  - 唯一由 `severity` 决定的是**颜色**（`severity → dotStateOf → RingState → data-state → token`），
    且只对 `gauge` 族（有数字）有意义。
  - 弧长由 `../model.ts` 的 `ringRatioOf` 用 `total` 与 `warn` 阈值算，它是几何不是配色；
    `presentation.arc === 'none'` 的处境不画弧（`checking` 的转弧由 `PercentRing` 内部给，不走它）。
  - **要不要标来源不在这张表里**：判据是「这一份数字真的在屏幕上吗」（组件里判 `shown !== null`）。
    表按**处境**给值，而同一处境下「有没有数字」还会变（`account-unavailable` 上游可能给空列表），
    所以它曾经的那个 `showSource` 开关被删掉了。
- **中心记号两个取值几何同源**：`cross` 与 `plus` 共用 `PercentRing.tsx` 的 `MARK_ARM` 与
  同一条 `.marker` CSS 规则（外接框逐值相等、只差 45° 朝向）。
  - 别给记号分叉出第二个类或第二份半臂 —— 红线「叉与＋取自同一个常量」会红。
  - 它们是**形状通道**，为的是不依赖颜色也能区分处境（同 `critical` / `unavailable` 靠叉区分那条纪律）。
- 样式只写 CSS Modules 类与 `--dsw-alias-*` 语义 token。
  - 禁止字面色值；禁止 `[data-ds-dark-theme]` 与 `prefers-color-scheme` 选择器。
- **引官方 token 一律裸引，不写回落值**：本仓声明的宿主线（RC 线）上
  `--dsw-radius-*` 与 `--dsw-focus-ring-*` 一定存在 —— 回落值永远取不到，是死代码。
  下限上不存在的 token 根本不该引；要用就先抬下限。
  见 [决策记录](../../../.agents/notes/2026-10-01-track-rc-line.md)。
- **`corner-shape` 只给真正的圆点写**：控件圆角（矩形、pill、图标按钮）**不写** —— 它们继承宿主
  `*` 上的全局 `var(--dsw-corner-shape)`（superellipse(1.5)），写 `round` 会掰回 superellipse(1)、与官方不一致。
  只有「必须是真的圆」的元素（5px 状态点、全圆图标按钮）才成对写 `50%` + `corner-shape: round`。
- 中性实线边框统一 `0.5px`。
  - 高程表面写 `border: 0` + `box-shadow: var(--dsw-elevation-*)`，两者不同时用。
- 组件拿不到 `ctx`，数据只走 props。
- 相对导入保留 `.ts` / `.tsx` 后缀。
- 跨插件**只走 Cordis 服务**，不许运行时 import 别的 feature plugin 的值导出。
  - 理由：仓库红线，`bundle-purity gate` 会拒；`ui-plugin-manager` 的 `PANEL_ID` 正是值导出。
  - 替代：面板 id 用本目录的字面量常量（`'plugins'`），注释里带宿主 `文件 + 符号名` 引用 —— 见 `../index.tsx` 的 `PLUGINS_PANEL_ID`，对照 `ui-plugin-manager/src/client/index.ts` 的 `PANEL_ID`。
- 消费宿主的跨插件服务一律**鸭子类型收窄**，不 import 宿主包的类型、不为它新增 npm 依赖。
  - 理由：那些包不在本仓的 `node_modules` 与 `pnpm-lock.yaml` 里，`import type` 也会给声明面添一条边。
  - 先例：`../index.tsx` 的 `LayoutFace`（公开面见宿主 `ui-layout/src/client/service.ts` 的 `ILayout`）。
  - **配置表单不必再走这一手**：`ctx.configForms.get(ENTRY_ID)` 是官方客户端服务，
    类型可以直接引（原先那个 `RawScope` 鸭子类型适配层随被删的客户端作用域服务一起删了）。
- 可选服务**不许塞顶层 `inject`**（缺服务会让整个插件不装载），必须 `ctx.inject([...], …)` 把门并留降级路径。
  - 降级的表现是**不留死入口**，而不是「假装能用」：服务缺席时那枚图标整块不渲染，只留一句可撤销的说明。
- 调宿主**会抛**的接口要**具名 catch**：注释写清抛因与后果，并留一行记录（`console.warn`）。
  - 理由：宿主拒绝不是错误信号，不写清楚下一个人只看到「点了没反应」。
  - 先例：`../index.tsx` 的 `selectPanel` 那处 —— 面板 id 未注册时会抛（宿主 `ui-layout/src/client/service.ts` 的 `selectPanel`），profile 里没装 plugin-manager 时那个面板不存在。
  - 例外：纯粹降级的分支可用带注释的 `catch {}`，但注释要写清退化成什么（`BalancePopover.tsx` 的 `Intl` 退化）。
- 状态值**本身是函数**时，必须走 setter 的 updater 形式（`setX(() => fn)`），不能 `setX(fn)`。
  - 理由：React 见到函数就当更新器，状态恒为它的返回值 —— 本目录踩过一次，图标因此永不渲染 → [决策记录](../../../.agents/notes/2026-09-19-setstate-function-value-updater.md)。
- `footer-stack.module.css` 的选择器不许加类名，改动它必须知道它依赖 `:has()` 与 `data-slot` 锚点属性。
  - 宿主类名是 CSS Modules 哈希、写不出来；锚点是 `display: contents`，所以父元素唯一。
- 时间算术**不许把两个来源混用**：截止时刻是精确的（`Date.now()`），界面里的「现在」是每秒采样一次的 state。
  要拿两者相减就先在同一刻把「现在」拨正 —— 否则 `ceil` 必然多算一秒（5 秒显示成 6 秒），
  而按钮的禁用判据也是那个值，等于真的多禁一秒。判据与实测见 [README.md](README.md) 的「冷却」。
- 浮层向上展开，**打开时会盖住上方邻居那一格**：footer 条目纵向堆叠，`bottom: calc(anchor(top) + 8px)` 的浮层底边正落在邻居底边。
  - 这是既定取舍（与官方 cordis 面板同构），**不许用右侧哨兵之类的办法去「顺便修好」** —— 实机上看位置与触发元素脱节，已回退过。
  - 关键只在于「关闭时点邻居落到邻居身上」，那由触发按钮不写 `aria-haspopup` 保证。
