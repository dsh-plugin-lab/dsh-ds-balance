/**
 * 侧栏左下角的余额条目。
 *
 * 两态共用同一个 `PercentRing`（同为 `RING_SIZE`），点击开浮层，悬停出余额气泡。
 * 数据默认走 `GET /api/v1/balance`，仅 URL 参数 / localStorage 选过场景才走 mock。
 * @module dsh-ds-balance/client/sidebar/SidebarBalance
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type * as React from 'react'
import { createPortal } from 'react-dom'
import {
  IconWarningOutlineRegular,
  Tooltip,
  useDismissOnOutsidePointer,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { BalanceResponse } from '../api-types.ts'
import { interpolate, type LocaleKey } from '../locales.ts'
import {
  cooldownSecondsOf,
  cooldownUntilOf,
  currentAgeMs,
  formatMoney,
  refreshViewOf,
  ringRatioOf,
  selectionOf,
  sourceIdentityOf,
  sourceLabelKeyOf,
  type RingMarker,
} from '../model.ts'
import {
  hoverTextOf,
  presentationOf,
  situationOfResponse,
  type Presentation,
} from '../situation.ts'
import { currentBalance, resolveScenario, subscribeScenario } from '../mock/index.ts'
import { pendingView, requestBalance, requestRefresh, unreachableView } from '../data.ts'
import { CONFIG_SLOT_WARNING, type ConfigSlotProbe, type ConfigSlotState } from '../config-slot.ts'
import type { RouteHint } from '../route-hint.ts'
import { BalancePopover, type PluginsAction } from './BalancePopover.tsx'
import { PercentRing, type RingState } from './PercentRing.tsx'
import css from './SidebarBalance.module.css'

/** 模拟一次刷新的耗时（毫秒）。 */
const REFRESH_SIMULATION_MS = 600

/** 一秒的毫秒数；相对时间与手动刷新冷却都按它换算。 */
const MS_PER_SECOND = 1000

/** 浮层打开时相对时间的刷新间隔。 */
const TICK_MS = MS_PER_SECOND

/** 圆环边长；两态共用，与官方账号行头像同大（CSS `.icon` 窝同值，红线钉着）。 */
const RING_SIZE = 24

/**
 * 订阅配置槽的探测结果。
 *
 * 为什么要订阅而不是读一次：提示**必须可撤销** —— 槽若在提示出现之后才声明
 * （宿主将来改成延迟声明就是这种情形），提示要自己消失。三态见 [config-slot.ts](../config-slot.ts)。
 * @param probe - 探测结果。
 * @returns 当前态。
 */
function useConfigSlotState(probe: ConfigSlotProbe): ConfigSlotState {
  const [state, setState] = useState(() => probe.getSnapshot())
  useEffect(() => {
    setState(probe.getSnapshot())
    return probe.subscribe(() => {
      setState(probe.getSnapshot())
    })
  }, [probe])
  return state
}

/**
 * 「打开本插件配置」这个**可选**入口。宿主没提供 layout 服务时整条链不存在，
 * 浮层右上角的图标因此不渲染 —— 不留按不动的死按钮。
 * 形态与 `configSlotProbe` 一样是个可订阅的小对象：服务可能晚到，图标要能自己出现、也能自己消失。
 * 快照里带**落点**（见 BalancePopover 的 PluginsAction）：深链服务在不在，措辞跟着分档。
 */
export interface PluginsNavigation {
  /** 当前可用的动作与落点；宿主没有 layout 服务时是 undefined。 */
  getSnapshot: () => PluginsAction | undefined
  /**
   * 订阅它的出现与消失。
   * @param listener - 变化回调。
   * @returns 退订函数。
   */
  subscribe: (listener: () => void) => () => void
}

/**
 * 订阅「打开本插件配置」这个入口。
 * @param navigation - 父代理建好的入口；宿主缺 layout 服务时给 undefined。
 * @returns 当前可用的动作与落点，或 undefined。
 */
function usePluginsNavigation(
  navigation: PluginsNavigation | undefined,
): PluginsAction | undefined {
  const [action, setAction] = useState(() => navigation?.getSnapshot())
  useEffect(() => {
    if (navigation === undefined) {
      setAction(undefined)
      return
    }
    setAction(navigation.getSnapshot())
    return navigation.subscribe(() => {
      setAction(navigation.getSnapshot())
    })
  }, [navigation])
  return action
}

/** 条目属性。 */
export interface SidebarBalanceProps {
  /** 侧栏是否展开（false = 56px 轨道）。 */
  wide: boolean
  /** 词典函数。 */
  t: (key: LocaleKey) => string
  /**
   * 配置表单的能力探测结果。宿主拿不出配置表单时（没有 `configForms` 客户端服务，
   * 或这个 profile 里没装 Plugins 页），浮层据此给一条英文 `[WARN]` 提示；
   * 探测本身不影响余额与刷新。
   */
  configSlotProbe: ConfigSlotProbe
  /**
   * 「打开本插件配置」的可选入口：有它才渲染浮层右上角那个图标按钮。
   * 宿主缺 layout 服务时整条链不存在，图标就不出现。
   */
  pluginsNavigation?: PluginsNavigation
  /**
   * 「当前会话在用哪条路由」这条提示；宿主没有相应客户端服务时给 `undefined`。
   *
   * 它只影响**取哪条数据来源**（后端据此选 Key 那条还是账号那条），不影响别的行为；
   * 缺席时后端回落到全局默认路由，界面照常。
   */
  routeHint?: RouteHint
  /**
   * 「改用 X」：把后端实际给的那个币种写进本插件那一行的设置命名空间（`displayCurrency`）。
   *
   * 成败由父代理的 `writeFieldValue` 直接给出（0.1.7 的 `ConfigForm.set` 返回宿主是否接受，
   * 不再需要读回 user 层猜）。本组件不做乐观更新：界面只跟设置快照走，
   * 没落盘就什么都不变，浮层的提示留着让用户重试。
   * @param currency - 后端实际给出的币种代码。
   * @returns 宿主是否接受这次写入。
   */
  onSelectCurrency: (currency: string) => Promise<boolean>
  /** 本组件消费的配置切片。 */
  config: {
    displayCurrency: string
    manualRefreshCooldownSeconds: number
    /** 浏览器来取缓存的节奏（秒）。 */
    clientPollSeconds: number
    /**
     * 配置指纹。任何一项设置改动都会换一个值，用来**立刻**重问一次后端缓存 ——
     * 改了阈值圆环要当场变，不该等下一轮轮询。
     */
    configSignature: string
    /**
     * 读某个币种的 warn 阈值。**只用来定弧长**，颜色不走这里。
     * 没配的币种给 `undefined`，由 `ringRatioOf` 退回按 severity 定性。
     */
    warnThresholdOf: (currency: string) => number | undefined
    /**
     * 设置存储是否接受写入。false 时写入入口（浮层的「改用 X」）disabled ——
     * 点了必被宿主拒绝，不该让用户以为能改。
     */
    writable: boolean
  }
}

/** 形态表的 ring 与圆环状态同取值域，直接透传。 */
function ringSpecFor(presentation: Presentation): { state: RingState; marker: RingMarker | null } {
  return { state: presentation.ring, marker: presentation.marker }
}

/** 订阅当前会话的路由提示；缺席时请求不带 provider。 */
function useRouteProvider(hint: RouteHint | undefined): string | undefined {
  const [provider, setProvider] = useState(() => hint?.getSnapshot())
  useEffect(() => {
    if (hint === undefined) {
      setProvider(undefined)
      return
    }
    setProvider(hint.getSnapshot())
    return hint.subscribe(() => {
      setProvider(hint.getSnapshot())
    })
  }, [hint])
  return provider
}

/**
 * 渲染侧栏左下角的余额条目。
 * @param props - 展开态、词典与配置切片。
 * @returns 条目元素。
 */
export function SidebarBalance({
  wide,
  t,
  config,
  configSlotProbe,
  onSelectCurrency,
  pluginsNavigation,
  routeHint,
}: SidebarBalanceProps): React.JSX.Element | null {
  /** 视图与收到它的时刻合成一份状态，避免「换了响应、没换基准」。 */
  const [view, setView] = useState(() => {
    const response = resolveScenario() === null ? pendingView() : currentBalance()
    return { response, seenAt: Date.now(), seenAgeMs: response.ageMs }
  })
  const response = view.response
  /** 是否走 mock 旁路。默认否 —— 真机上必须显示真实余额。 */
  const [mock, setMock] = useState(() => resolveScenario() !== null)
  /** 是否至少成功取过一次。失败的轮询不该把已显示的数据换成错误态。 */
  const loadedRef = useRef(false)
  const [open, setOpen] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [cooldownUntil, setCooldownUntil] = useState(0)
  /**
   * 上一轮手动刷新是否**抛错**（端点不可达 / 后端 5xx 之外的那类失败）。
   *
   * 只由 `catch` 置位：后端说「还在冷却里」（`triggered: false`）不算失败 ——
   * 那是正常的节流，不是出了事。下一次点击就清掉，失败只反映最近这一次。
   */
  const [refreshFailed, setRefreshFailed] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  // 当前会话的路由提示：一变就带着新提示重问一次后端（切会话、切模型能立刻换来源）。
  const provider = useRouteProvider(routeHint)

  const rootRef = useRef<HTMLDivElement>(null)
  /**
   * 面板在 portal 里，这个 ref 只服务外部点击判定（`useDismissOnOutsidePointer` 的第 4 个参数）——
   * 定位不再读它，坐标与尺寸上限全在 CSS 里（见本文件下方那段锚点注释）。
   */
  const panelRef = useRef<HTMLElement>(null)
  const refreshTimer = useRef<number | undefined>(undefined)
  const lastScenario = useRef<string | null>(null)

  /** 收到一份真实余额视图：视图与年龄基准一起换。 */
  const acceptBalance = useCallback((next: BalanceResponse): void => {
    setView({ response: next, seenAt: Date.now(), seenAgeMs: next.ageMs })
  }, [])

  /** 端点不可达：只换视图，不动年龄基准（没有新快照，不该说「刚刚」）。 */
  const showUnreachable = useCallback((error: unknown): void => {
    const message = error instanceof Error ? error.message : String(error)
    setView((current) => ({ ...current, response: unreachableView(message) }))
  }, [])

  /** mock 旁路的手动「刷新」：没有新响应可收，只能把年龄就地拨回零。 */
  const markFresh = useCallback((): void => {
    setView((current) => ({ ...current, seenAt: Date.now(), seenAgeMs: 0 }))
  }, [])

  // 币种真源是设置作用域的 displayCurrency；「改用 X」直接写设置。
  const preference = config.displayCurrency
  const selection = useMemo(() => selectionOf(response, preference), [response, preference])

  // subscribeScenario 会立刻回调一次，用 key 比对跳过；每次回调重判 mock 来源。
  useEffect(
    () =>
      subscribeScenario((key) => {
        const active = resolveScenario() !== null
        setMock(active)
        if (!active || lastScenario.current === key) return
        lastScenario.current = key
        acceptBalance(currentBalance())
        setRefreshing(false)
        setCooldownUntil(0)
        setOpen(false)
      }),
    [acceptBalance],
  )

  // 首拉一次后按 clientPollSeconds 轮询；缓存不可服务时后端会穿透上游抓一次（已知边界）。
  useEffect(() => {
    if (mock) return
    let cancelled = false
    const load = async (): Promise<void> => {
      try {
        const next = await requestBalance({ currency: preference, provider })
        if (cancelled) return
        loadedRef.current = true
        acceptBalance(next)
      } catch (error) {
        if (cancelled || loadedRef.current) return
        showUnreachable(error)
      }
    }
    void load()
    const id = window.setInterval(
      () => {
        void load()
      },
      Math.max(5, config.clientPollSeconds) * MS_PER_SECOND,
    )
    return () => {
      cancelled = true
      window.clearInterval(id)
    }
    // preference / configSignature 变动时立刻重问后端缓存，不等下一轮轮询。
  }, [
    mock,
    preference,
    provider,
    config.clientPollSeconds,
    config.configSignature,
    acceptBalance,
    showUnreachable,
  ])

  useEffect(
    () => () => {
      if (refreshTimer.current !== undefined) window.clearTimeout(refreshTimer.current)
    },
    [],
  )

  const closeNow = useCallback((): void => {
    setOpen(false)
  }, [])

  // 只挂按钮不挂根 div，免得浮层内部点击冒泡上来把浮层关掉。
  const toggleOpen = useCallback((): void => {
    setOpen((value) => !value)
  }, [])

  // 打开这一帧先拨正「现在」，否则年龄与冷却会闪一下上次关闭时的旧值。
  useLayoutEffect(() => {
    if (!open) return
    setNow(Date.now())
  }, [open])

  useEffect(() => {
    if (!open) return
    const id = window.setInterval(() => {
      setNow(Date.now())
    }, TICK_MS)
    return () => {
      window.clearInterval(id)
    }
  }, [open])

  // 到点精确解禁一次，不靠每秒走钟（后者只保证不晚于 1 秒）。
  useEffect(() => {
    if (cooldownUntil === 0) return
    const remaining = cooldownUntil - Date.now()
    if (remaining <= 0) return
    const id = window.setTimeout(() => {
      setNow(Date.now())
    }, remaining)
    return () => {
      window.clearTimeout(id)
    }
  }, [cooldownUntil])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') closeNow()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open, closeNow])

  // 面板 portal 到 body，必须作为第 4 个参数传入才能识别内部点击。
  useDismissOnOutsidePointer(rootRef, open, setOpen, panelRef)

  const handleRefresh = useCallback((): void => {
    if (refreshing) return
    // 冷却中：不旋转也不发请求；剩余秒数由按钮气泡说（见 refreshViewOf）。
    if (Date.now() < cooldownUntil) return
    // 新的一次尝试从干净状态开始：上一次的失败不该留在屏幕上。
    setRefreshFailed(false)
    setRefreshing(true)
    /** 截止时刻与「现在」必须同一刻设，否则 ceil 会多算一秒（红线钉着）。 */
    const finish = (rejectedRemainingMs: number | null): void => {
      const at = Date.now()
      setRefreshing(false)
      setCooldownUntil(
        cooldownUntilOf(at, config.manualRefreshCooldownSeconds, rejectedRemainingMs),
      )
      setNow(at)
    }
    // mock 旁路没有上游可打，用一次短延迟模拟往返，让刷新态仍然可见。
    if (mock) {
      refreshTimer.current = window.setTimeout(() => {
        refreshTimer.current = undefined
        markFresh()
        finish(null)
      }, REFRESH_SIMULATION_MS)
      return
    }
    void (async () => {
      // 冷却以后端为准：它说没触发就按它给的剩余时间收尾。
      let rejectedRemainingMs: number | null = null
      try {
        const result = await requestRefresh({ reason: 'manual', provider })
        if (!result.triggered) rejectedRemainingMs = Math.max(0, result.cooldownMs)
        // 读回必须带同一个 provider，否则刷新与读回可能不是同一条来源。
        const next = await requestBalance({ currency: preference, provider })
        loadedRef.current = true
        acceptBalance(next)
      } catch (error) {
        setRefreshFailed(true)
        if (!loadedRef.current) showUnreachable(error)
      } finally {
        finish(rejectedRemainingMs)
      }
    })()
  }, [
    cooldownUntil,
    config.manualRefreshCooldownSeconds,
    mock,
    preference,
    provider,
    refreshing,
    acceptBalance,
    showUnreachable,
    markFresh,
  ])

  // 不做乐观更新：界面只跟设置快照走，没落盘就留提示让用户重试。
  const handleUseShown = useCallback((): void => {
    const current = selection.shown
    if (current === null) return
    void onSelectCurrency(current.currency)
  }, [selection, onSelectCurrency])

  // 深链优先、失败退回列表；关浮层由父代理包在 open 里。
  const pluginsAction = usePluginsNavigation(pluginsNavigation)
  // 引用要稳：每次渲染换对象会让浮层那条 Tooltip 白重挂一次。
  const popoverPluginsAction = useMemo(
    () =>
      pluginsAction === undefined
        ? undefined
        : {
            reachesConfig: pluginsAction.reachesConfig,
            open: (): void => {
              closeNow()
              pluginsAction.open()
            },
          },
    [closeNow, pluginsAction],
  )

  // 缺槽才提示；pending 与 available 都不提示（pending 期间不下结论）。
  const configSlotState = useConfigSlotState(configSlotProbe)

  const shown = selection.shown
  // **唯一的分支入口**：处境一次判出，环 / 文案 / 来源标签都从这里取。
  // 组件里不再出现 `response.state` / `response.severity` / `error.code` 的形态判断。
  const situation = situationOfResponse(response)
  const presentation = presentationOf(situation, response.severity)
  const ring = ringSpecFor(presentation)
  // 弧长：只在 gauge 族算（余额占该币种 warn 阈值的几分之几）；其余族没有刻度可画。
  const ringRatio =
    presentation.arc === 'gauge'
      ? ringRatioOf(
          shown === null ? null : shown.total,
          shown === null ? undefined : config.warnThresholdOf(shown.currency),
          response.severity,
        )
      : 0

  // 状态文案。正常时为 null —— 词典里没有「一切正常」这一条，也不该新增。
  const stateKey = presentation.textKey
  const stateText = stateKey === null ? null : t(stateKey)

  let markerLabel: string | null = null
  let markerHint = ''
  if (shown === null) {
    markerLabel = t(stateKey ?? 'situation.emptyWallet')
    markerHint = markerLabel
  } else if (!selection.matchesPreference) {
    markerLabel = t('sidebar.aria.mismatch')
    markerHint = interpolate(t('popover.mismatch'), { wanted: preference, shown: shown.currency })
  }

  // aria-label 盖掉子树名字，金额 / 状态 / 标记含义必须并进来；首段与可见标签逐字一致。
  const ariaParts = [wide ? t('sidebar.label') : t('sidebar.aria.ring')]
  if (shown !== null) ariaParts.push(formatMoney(shown.total, shown.currency))
  if (stateText !== null && stateText !== markerLabel) ariaParts.push(stateText)
  if (markerLabel !== null) ariaParts.push(markerLabel)
  const ariaLabel = ariaParts.join(' ')
  const cooldownSeconds = cooldownSecondsOf(cooldownUntil, now)
  // 气泡读 button（为什么按不动），状态行读 status（这次成没成）。
  const refreshView = refreshViewOf(refreshing, cooldownSeconds, refreshFailed)
  // 判据是「有没有数字在屏幕上」，同处境下这个也会变，所以不能写死在处境表里。
  const sourceKey = shown === null ? null : sourceLabelKeyOf(response.source)
  // 优先报凭据身份（掩码 key / 账号名），报不出来才退回路线名。
  const sourceIdentity = shown === null ? null : sourceIdentityOf(response)
  const sourceLabel =
    shown === null
      ? null
      : sourceIdentity !== null
        ? interpolate(t('popover.source.identity'), { identity: sourceIdentity })
        : sourceKey === null
          ? null
          : t(sourceKey)
  // 后端年龄 + 收到此后流逝的时间；基准随每次响应一起换。
  const ageMs = currentAgeMs(view.seenAt, view.seenAgeMs, now)

  // 数字可信则报金额，否则报处境文案；两态同源、锚是整条按钮（见 hover-parity.test.ts）。
  const hoverText = hoverTextOf(shown, stateText)

  // 不写 aria-haspopup：邻居插件用该属性查找设置按钮，会误命中我们（存史见 sidebar/AGENTS.md）。
  const trigger = (
    <button
      type="button"
      className={css.trigger}
      aria-label={ariaLabel}
      aria-expanded={open}
      onClick={toggleOpen}
    >
      {wide ? (
        <>
          <span className={css.icon}>
            <PercentRing
              state={ring.state}
              marker={ring.marker}
              ratio={ringRatio}
              size={RING_SIZE}
            />
          </span>
          <span className={css.label}>{t('sidebar.label')}</span>
          {markerLabel === null ? null : (
            <Tooltip label={markerHint} side="bottom" delayMs={500}>
              <span className={css.marker} role="img" aria-label={markerLabel}>
                <IconWarningOutlineRegular size={12} />
              </span>
            </Tooltip>
          )}
        </>
      ) : (
        <PercentRing state={ring.state} marker={ring.marker} ratio={ringRatio} size={RING_SIZE} />
      )}
    </button>
  )

  // 两态共用这条 Tooltip，锚是整条按钮；标记那层 Tooltip 嵌在里面，由
  // TooltipSuppression 保证同一时刻只有一个气泡。浮层打开时压掉。
  const hoverableTrigger =
    hoverText === null ? (
      trigger
    ) : (
      <Tooltip label={hoverText} side="right" delayMs={500} disabled={open}>
        {trigger}
      </Tooltip>
    )

  return (
    <div ref={rootRef} className={css.root} data-mode={wide ? 'wide' : 'rail'} tabIndex={-1}>
      {hoverableTrigger}

      {/* 关闭时卸载浮层，避免大盒子参与命中测试盖住邻居。 */}
      {open
        ? createPortal(
            <BalancePopover
              t={t}
              selection={selection}
              displayCurrency={preference}
              ageMs={ageMs}
              sourceLabel={sourceLabel}
              cooldownSeconds={cooldownSeconds}
              refreshView={refreshView}
              configSlotWarning={configSlotState === 'missing' ? CONFIG_SLOT_WARNING : null}
              panelRef={panelRef}
              onRefresh={handleRefresh}
              onUseShown={handleUseShown}
              useShownDisabled={!config.writable}
              pluginsAction={popoverPluginsAction}
            />,
            document.body,
          )
        : null}
    </div>
  )
}
