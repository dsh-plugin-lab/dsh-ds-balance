/**
 * 状态圆环：条目在展开态与折叠态共用的唯一图标。
 *
 * 网格与笔画照官方图标（16×16 / 笔画 1），弧的读法照官方 `ContextMeter`：
 * 用 strokeDasharray 画弧，起点旋转到 12 点。
 * 弧长表达比例（由 `model.ts` 的 `ringRatioOf` 算好），颜色只由 `state` 映射；
 * 中心记号用形状区分：`cross` = 读不到，`plus` = 待配置。
 * @module dsh-ds-balance/client/sidebar/PercentRing
 */

import type * as React from 'react'
import type { DotState, RingMarker } from '../model.ts'
import css from './PercentRing.module.css'

/** viewBox 边长，与官方 `Icon*Artwork` 的网格一致。 */
const VIEW = 16

/** 描边宽度，取官方 `ICON_REGULAR_STROKE`（viewBox 单位）。 */
const STROKE = 1

/** 圆在网格里四周留白（不含笔画），照 `ContextMeter` 的比例反推。 */
const RING_INSET = 1

/** 半径，与官方 `ContextMeter` 同一公式。 */
const RADIUS = VIEW / 2 - RING_INSET - STROKE / 2

/** 圆心。 */
const CENTER = VIEW / 2

/** 周长。满环时 dasharray 的两个值都取它。 */
const CIRCUMFERENCE = 2 * Math.PI * RADIUS

/** 内半径（不含笔画）。 */
const INNER_RADIUS = RADIUS - STROKE / 2

/** 中心记号半臂：对角线取内径 50%，两个记号共用（红线求值该表达式）。 */
const MARK_ARM = INNER_RADIUS / 2 / Math.SQRT2

/** 保留三位小数。 */
function round3(value: number): number {
  return Math.round(value * 1000) / 1000
}

/** 转弧占圆周的比例，照官方 StateDot 的 `ongoing`。 */
const SPIN_ARC_RATIO = 12 / (2 * Math.PI * 9.5)

/** 转弧的 dasharray：弧长 + 整周长（gap 取周长 ⇒ 只画一条弧）。 */
const SPIN_ARC = round3(CIRCUMFERENCE * SPIN_ARC_RATIO)

/** 圆环状态，与原生 StateDot 的 `data-state` 同源。 */
export type RingState = DotState

/** 圆环属性。 */
export interface PercentRingProps {
  /** 状态，决定环的颜色；语义与原生 StateDot 的同一套枚举一致。 */
  state: RingState
  /** 中心符号；`null` 或省略时不画。 */
  marker?: RingMarker | null
  /** 弧长比例 0~1；省略即满环。越界与非数都夹回 [0, 1]。 */
  ratio?: number
  /** 渲染边长（px），默认 18。 */
  size?: number
}

/** 圆环自身不挂悬停提示：提示锚在触发按钮上，命中区才是整块按钮。 */
export function PercentRing({
  state,
  marker = null,
  ratio = 1,
  size = 18,
}: PercentRingProps): React.JSX.Element {
  const clamped = Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : 1
  return (
    <svg
      className={css.ring}
      data-state={state}
      viewBox={`0 0 ${VIEW} ${VIEW}`}
      width={size}
      height={size}
      aria-hidden="true"
      focusable="false"
    >
      {/* 轨道永远画、且**永不参与动画**：它是「这一格有个环」的底，
          转起来的是上面那条弧（见下）。 */}
      <circle className={css.track} cx={CENTER} cy={CENTER} r={RADIUS} />
      {/* 进行中：一条**不完整**的弧绕圆心转。
          为什么必须不完整：圆是对称的，整圈转等于没转 —— 只有缺口在动才看得出来。
          rotate(-90) 只定相位（接缝落在 12 点，与其余弧同源），转的是外层 <g>；
          两者分属不同元素，所以减动效停掉 <g> 的动画时，这条弧仍停在 12 点。
          弧共用 `css.fill`（同色、同宽、同圆头），只多一层旋转 —— 不新增 stroke-width。 */}
      {state === 'ongoing' ? (
        <g className={css.spin}>
          <circle
            className={css.fill}
            cx={CENTER}
            cy={CENTER}
            r={RADIUS}
            strokeDasharray={`${SPIN_ARC} ${round3(CIRCUMFERENCE)}`}
            transform={`rotate(-90 ${CENTER} ${CENTER})`}
          />
        </g>
      ) : /* dash 取弧长、gap 取整周长，于是只画出一条弧；rotate 让接缝落在 12 点而不是 3 点
             （中心跟着 VIEW 走，16 格时是 rotate(-90 8 8)）。
             比例为 0 时整条弧不画：dash 长度为 0 配上圆头线帽会在 12 点留下一个点。 */
      clamped === 0 ? null : (
        <circle
          className={css.fill}
          cx={CENTER}
          cy={CENTER}
          r={RADIUS}
          strokeDasharray={`${round3(CIRCUMFERENCE * clamped)} ${round3(CIRCUMFERENCE)}`}
          transform={`rotate(-90 ${CENTER} ${CENTER})`}
        />
      )}
      {/* 中心记号：两条短线，颜色跟弧走（currentColor）。没有动画。
          两条分支取自**同一个 MARK_ARM**，所以两者外接框逐值相等（4.2426 见方）——
          「同大」就是这么保证的，不是靠两处各写一个数。
          墨量不同是几何必然：叉的每一笔走对角线，比正交的 ＋ 长 √2 倍；
          视觉轻重由「笔画宽度 + 外接框」决定，两者都相同。
          两者的 <g> 共用 css.marker 一个类（同宽、同圆头、同无填充），
          少一个类就少一处 stroke-width，红线「笔画条数」那条也就少一份对账。 */}
      {marker === null ? null : (
        <g className={css.marker}>
          {marker === 'cross' ? (
            <>
              <line
                x1={CENTER - MARK_ARM}
                y1={CENTER - MARK_ARM}
                x2={CENTER + MARK_ARM}
                y2={CENTER + MARK_ARM}
              />
              <line
                x1={CENTER + MARK_ARM}
                y1={CENTER - MARK_ARM}
                x2={CENTER - MARK_ARM}
                y2={CENTER + MARK_ARM}
              />
            </>
          ) : (
            <>
              <line x1={CENTER} y1={CENTER - MARK_ARM} x2={CENTER} y2={CENTER + MARK_ARM} />
              <line x1={CENTER - MARK_ARM} y1={CENTER} x2={CENTER + MARK_ARM} y2={CENTER} />
            </>
          )}
        </g>
      )}
    </svg>
  )
}
