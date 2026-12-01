/**
 * 视图模型：把后端契约机械映射成界面需要的形状。
 * 这里不允许出现金额阈值判断 —— 颜色只由 `severity` 决定。
 * @module dsh-ds-balance/client/model
 */

import type { BalanceInfo, BalanceResponse, Severity } from './api-types.ts'

/**
 * StateDot 的五个状态（原生原语取值）。
 *
 * **这是圆环状态的真源**：`PercentRing` 的 `RingState` 就是它（类型别名，不是另抄一份）——
 * 抄一份的代价是两处各自增删取值都能编译通过，而 CSS 的 `data-state` 规则只认其中一个。
 */
export type DotState = 'done' | 'warning' | 'ongoing' | 'error' | 'idle'

/** severity → StateDot 状态。见 .agents/notes 的映射决策。 */
export function dotStateOf(severity: Severity): DotState {
  switch (severity) {
    case 'ok':
      return 'done'
    case 'warn':
      return 'warning'
    case 'critical':
      return 'error'
    case 'unavailable':
      return 'error'
    case 'unknown':
      return 'idle'
  }
}

/** 圆环中心可以画的符号。两者几何同源（同一个 `MARK_ARM`），只差朝向。 */
export type RingMarker = 'cross' | 'plus'

/** 金额定点小数的小数位数，与宿主领域层同源（1e8）。 */
const DECIMAL_SCALE = 100_000_000n

/** 弧长比例算到万分之一就够 —— 再细的差别也画不出来。 */
const ARC_STEPS = 10_000n

/** 定点小数字符串的形状，与 `formatAmount` 认的是同一条。 */
const DECIMAL_PATTERN = /^(-?)(\d+)(?:\.(\d*))?$/

/**
 * warn 阈值不可用时的定性弧长。
 *
 * `ok` 与 `unavailable` 都给满环：前者无需提醒，后者是账户维度的问题、与余额高低无关。
 * `critical` 给 1/4 而不是 0，好让「余额很低」与「读不到数据」在形状上仍分得开。
 */
const QUALITATIVE_ARC: Readonly<Record<Severity, number>> = {
  ok: 1,
  warn: 0.75,
  critical: 0.25,
  unavailable: 1,
  unknown: 0,
}

/** 定点小数字符串 → 放大 1e8 的整数；形状不符给 `null`，小数超过 8 位截断。 */
function scaledOf(value: string): bigint | null {
  const match = DECIMAL_PATTERN.exec(value.trim())
  if (match === null) return null
  const [, sign, whole, fraction = ''] = match
  const magnitude = BigInt(whole) * DECIMAL_SCALE + BigInt((fraction + '00000000').slice(0, 8))
  return sign === '-' ? -magnitude : magnitude
}

/**
 * 圆环的弧长比例：选中币种的余额占它 warn 阈值的几分之几，封顶 1。
 *
 * **阈值在这里只当刻度，不当判据**：颜色仍然完全来自 `severity`，
 * 这个函数只回答「弧画多长」。阈值是用户自己设的，它天然就是「多少算少」的坐标轴，
 * 不必再引入一个「满」的基准。`critical` 不参与这里 —— 它已经在后端决定了 `severity`，
 * 再进一次弧长等于把同一件事算两遍。
 *
 * 金额比较走放大 1e8 的整数，不经过浮点数：`v = w` 必须**恰好**是满环。
 * @param total - 选中币种的余额（定点小数字符串）；`null` 表示没有可展示的币种。
 * @param warnThreshold - 该币种的 warn 阈值；`undefined` 或非正数表示没配。
 * @param severity - 后端给的严重度，仅在阈值不可用时用来定性。
 * @returns 0~1 的弧长比例。
 */
export function ringRatioOf(
  total: string | null,
  warnThreshold: number | undefined,
  severity: Severity,
): number {
  const balance = total === null ? null : scaledOf(total)
  const limit =
    warnThreshold === undefined || !Number.isFinite(warnThreshold)
      ? null
      : scaledOf(String(warnThreshold))
  if (balance === null || limit === null || limit <= 0n) return QUALITATIVE_ARC[severity]
  // 负余额是形状违约，画空环 —— 画成满环会被读成「余额充足」，方向正好反过来。
  if (balance <= 0n) return 0
  if (balance >= limit) return 1
  return Number((balance * ARC_STEPS) / limit) / Number(ARC_STEPS)
}

/** 币种符号。未知币种回落到代码本身。 */
export function currencySymbol(currency: string): string {
  switch (currency.toUpperCase()) {
    case 'CNY':
      return '¥'
    case 'USD':
      return '$'
    case 'EUR':
      return '€'
    default:
      return ''
  }
}

/**
 * 把后端的定点小数字符串裁成两位显示。
 * 全程按字符串处理，不经过浮点数：金额相等比较与累加都在后端。
 */
export function formatAmount(value: string): string {
  const trimmed = value.trim()
  const match = /^(-?)(\d+)(?:\.(\d*))?$/.exec(trimmed)
  if (match === null) return trimmed
  const [, sign, whole, fraction = ''] = match
  const cents = (fraction + '00').slice(0, 2)
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return cents === '00' ? `${sign}${grouped}` : `${sign}${grouped}.${cents}`
}

/** 带币种符号的显示金额。 */
export function formatMoney(amount: string, currency: string): string {
  return `${currencySymbol(currency)}${formatAmount(amount)}`
}

/** 币种选择结果。 */
export interface CurrencySelection {
  /** 实际用于展示的那条余额；`null` 表示后端没有给出可展示的币种。 */
  shown: BalanceInfo | null
  /** 后端选定的币种是否就是设置里选的那个。 */
  matchesPreference: boolean
  /** 是否处于「自动」模式。 */
  auto: boolean
  /** 是否连一条可展示的余额都没有。 */
  empty: boolean
}

/**
 * 从后端给出的 `selected` 读出展示币种。
 *
 * **前端不再自己挑币种**：挑选规则（偏好币种、CNY 优先、余额为 0 时跳过）是
 * 后端的职责，前端只把结果映射成界面。设置里的显示币种作为查询参数传给后端。
 *
 * 读的字段只有两个：`selected.currency`（决定展示哪条）与 `selected` 是否为
 * `null`（决定空态）。金额直接取 `balances` 里同币种那条 —— `selected` 只带
 * `total`，浮层还要 `granted` 与 `toppedUp`。
 *
 * `balances` 里找不到 `selected.currency` 时返回 `shown: null` 而不是硬凑一条：
 * 契约保证它一定在，真出现就是形状违约，宁可显示「暂无余额」也不要编一个金额。
 * @param response - 后端响应。
 * @param preference - 设置里的显示币种；`auto` 表示跟随账户。
 * @returns 展示币种与三个布尔标记。
 */
export function selectionOf(response: BalanceResponse, preference: string): CurrencySelection {
  const auto = preference === 'auto' || preference === ''
  const selected = response.selected
  if (selected === null) {
    return { shown: null, matchesPreference: auto, auto, empty: true }
  }
  const wanted = selected.currency.toUpperCase()
  const shown = response.balances.find((item) => item.currency.toUpperCase() === wanted) ?? null
  return {
    shown,
    matchesPreference: auto || wanted === preference.toUpperCase(),
    auto,
    empty: shown === null,
  }
}

/** 浮层相对时间的档位。 */
export type AgeBucket = 'just-now' | 'seconds' | 'minutes' | 'hours' | 'days' | 'unknown'

/** 把毫秒差归到一档，具体文案交给词典。 */
export function ageBucket(ageMs: number): { bucket: AgeBucket; value: number } {
  if (!Number.isFinite(ageMs) || ageMs < 0) return { bucket: 'unknown', value: 0 }
  const seconds = Math.floor(ageMs / 1000)
  if (seconds < 5) return { bucket: 'just-now', value: seconds }
  if (seconds < 60) return { bucket: 'seconds', value: seconds }
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return { bucket: 'minutes', value: minutes }
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return { bucket: 'hours', value: hours }
  return { bucket: 'days', value: Math.floor(hours / 24) }
}

/**
 * 当前年龄：上一次得知的年龄，加上此后流逝的时间。
 *
 * 基准必须是**收到那份响应的时刻**，不是组件挂载的时刻 ——
 * 拿挂载时刻去换算 `ageMs` 的话，自动轮询带回来的新快照永远拨不回「刚刚」，
 * 只有另记了时刻的手动刷新看起来才会动。
 * @param seenAt - 收到那份响应的本地时刻（毫秒）。
 * @param seenAgeMs - 那份响应里后端算好的年龄（毫秒）。
 * @param now - 当前本地时刻（毫秒）。
 * @returns 毫秒计的当前年龄；基准缺失时按 0 算。
 */
export function currentAgeMs(seenAt: number, seenAgeMs: number, now: number): number {
  const base = Number.isFinite(seenAgeMs) ? Math.max(0, seenAgeMs) : 0
  return Math.max(0, base + (now - seenAt))
}

/** 一秒的毫秒数；冷却换算用。 */
const MS_PER_SECOND = 1000

/**
 * 来源标签的词典键。
 *
 * 只认两条官方取数路：认不出来就回 `null`，界面不标 —— 标错来源比不标更糟。
 * 括号与词本身都在词典里（中文全角、英文半角带空格），这里只回键。
 *
 * 键的形状写在这里而不是从词典模块取 `LocaleKey`：视图模型不该依赖词典模块，
 * 而这两个键是它自己要产出的东西（词典侧由 `Record<LocaleKey, string>` 兜完整性）。
 */
export type SourceLabelKey = 'popover.source.key' | 'popover.source.account'

/**
 * 把来源折成标签键。
 * @param source - 响应里的来源；老宿主或占位视图可能没有。
 * @returns 词典键，或 `null` 表示不标。
 */
export function sourceLabelKeyOf(source: string | undefined | null): SourceLabelKey | null {
  if (source === 'deepseek-http') return 'popover.source.key'
  if (source === 'deepseek-account') return 'popover.source.account'
  return null
}

/**
 * 读响应里那条「这份数字用的是哪一份凭据」（掩码 key / 账号名）。
 *
 * **形状守卫**：这个字段是后加的，而客户端半边由 HMR 立刻换新、宿主半边要重启才换 ——
 * 于是「新客户端 + 旧宿主」是合法中间态，旧宿主根本不回这个字段。
 * 不是非空字符串就当没有（界面退回路名标签），绝不把 `undefined` 漏进渲染。
 * @param response - 余额响应。
 * @returns 身份；没有或形状不对时 `null`。
 */
export function sourceIdentityOf(response: BalanceResponse): string | null {
  const value = response.sourceIdentity
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed === '' ? null : trimmed
}

/**
 * 一次手动刷新之后的冷却截止时刻。
 *
 * **基准是「拿到结果那一刻」**，不是点击那一刻：后端的手动冷却从它收到请求起算，
 * 客户端晚一个往返才起算 ⇒ 客户端永远比后端保守，按钮亮起来时按下去一定真的会抓。
 *
 * 返回的是**精确时刻**；调用方必须把展示用的「现在」与它设成同一刻（见
 * {@link cooldownSecondsOf}）。
 * @param now - 拿到结果那一刻的本地时刻（毫秒）。
 * @param configuredSeconds - 配置里的手动刷新冷却秒数。
 * @param rejectedRemainingMs - 后端拒绝（`triggered: false`）时给出的剩余毫秒；`null` 表示这次真的触发了。
 * @returns 冷却截止的本地时刻（毫秒）。
 */
export function cooldownUntilOf(
  now: number,
  configuredSeconds: number,
  rejectedRemainingMs: number | null,
): number {
  const span =
    rejectedRemainingMs === null
      ? Math.max(0, configuredSeconds) * MS_PER_SECOND
      : Math.max(0, rejectedRemainingMs)
  return now + span
}

/**
 * 冷却剩余秒数，向上取整。
 *
 * **`now` 必须与设定截止时刻时用的是同一刻**：截止是精确时刻，而界面里的「现在」是每秒
 * 采样一次的状态；拿一个最多旧一秒的值去取整，5 秒的冷却会显示成 6 秒 ——
 * 更糟的是按钮的禁用判据也是这个值，等于真的多禁一秒。
 * @param until - 冷却截止的本地时刻（毫秒）；0 表示没有冷却。
 * @param now - 当前本地时刻（毫秒）。
 * @returns 剩余秒数；已过期或没有冷却时为 0。
 */
export function cooldownSecondsOf(until: number, now: number): number {
  return Math.max(0, Math.ceil((until - now) / MS_PER_SECOND))
}

/**
 * 手动刷新的两个出口各自能看到什么。
 *
 * **为什么要有这一层**：刷新这件事有两个互不相干的问题，用户却在同一个浮层里同时追问 ——
 * 「这数字多旧」与「我为什么按不动」。从前两者各由一个 boolean 驱动、在三处渲染
 * （状态行、按钮转圈、按钮 disabled），于是同一个事实说两遍，而真正该说的
 * 「这次没刷成」谁都没说。
 *
 * 现在只有这一处判定，两个出口各读一个字段，谁也不越界：
 * - `button` 回答**按钮为什么按不动**（气泡说；按钮本身不禁用，气泡因此永远有字）；
 * - `status` 回答**这次刷新成没成**（状态行说；`null` 表示没什么要说的）。
 *
 * 优先级是刻意的：正在刷新时不该再报上一次的失败（那是旧消息），而失败之后
 * 冷却仍在走 —— 气泡照样能说出还要等几秒，两个出口因此不重复也不矛盾。
 */
export interface RefreshView {
  /** 按钮气泡的档位。 */
  button: 'idle' | 'refreshing' | 'cooling'
  /** 状态行要不要报一句；`null` 表示不说。 */
  status: 'failed' | null
}

/**
 * 由三个事实推出两个出口的显示。
 * @param refreshing - 这一轮刷新是否在途。
 * @param cooldownSeconds - 冷却剩余秒数（`cooldownSecondsOf` 的结果）；0 表示没有冷却。
 * @param failed - 上一轮刷新是否失败（只由**抛错**置位，后端拒绝不算失败）。
 * @returns 两个出口各自的显示。
 */
export function refreshViewOf(
  refreshing: boolean,
  cooldownSeconds: number,
  failed: boolean,
): RefreshView {
  return {
    button: refreshing ? 'refreshing' : cooldownSeconds > 0 ? 'cooling' : 'idle',
    status: !refreshing && failed ? 'failed' : null,
  }
}
