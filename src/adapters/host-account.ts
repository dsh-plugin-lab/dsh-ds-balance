/**
 * 宿主账号服务 → {@link AccountSource}。
 *
 * 这是**可选**接缝：`apply` 里由 `ctx.inject(['deepseekAccount'], …)` 把门，服务缺席时整个对象
 * 不存在，插件退回只看 API Key。
 *
 * 服务面**直接引宿主 `@deepseek-ai/dsh-deepseek-account` 的真类型**，不手抄一份：
 * 那个包本来就在 `peerDependencies` + `devDependencies` 里（我们消费它提供的服务，见根
 * `AGENTS.md` 的「依赖写在 peer 还是 dev」），所以引类型**不新增任何依赖边**；
 * 而手抄的那份在宿主改字段时**不会**编译报错，只会静默漂 —— 真类型的价值正在这里。
 *
 * 这里仍有一层**运行期**收窄：`ctx.inject` 只保证「服务到了」，服务对象本身从 `unknown` 收成
 * {@link HostAccountFace}，方法是否真在由 `apply` 那边的形状守卫兜住。
 * @module dsh-ds-balance/adapters/host-account
 */

import type {
  AccountClientMetadata,
  AccountDetails,
  DeepSeekAccount,
} from '@deepseek-ai/dsh-deepseek-account'
import type { AccountBalance } from '../domain/account.js'
import { UpstreamError, describeError } from '../domain/errors.js'
import type { AccountIdentity, AccountSource } from '../ports/account.js'
import type { Logger } from '../ports/logger.js'

/** 宿主单次余额查询的结果形状（`AccountDetails['balance']`）。 */
export type HostAccountBalance = AccountDetails['balance']

/** 宿主为这次调用要的客户端标识（`AccountClientMetadata`）。 */
export type HostAccountClient = AccountClientMetadata

/** 宿主账号资料查询的结果形状（`AccountDetails['profile']`）。 */
export type HostAccountProfile = AccountDetails['profile']

/**
 * 宿主账号服务的最小面：只取本插件真的会调的那四个方法。
 *
 * 用 `Pick` 而不是整个 `DeepSeekAccount`：那是个带登录流程、通知流、配置的完整服务类，
 * 整个引进来会让人以为我们也消费那些面。四个方法的语义逐字对齐宿主；`null` 一律表示
 * **此刻没有可用账号**（未登录，或凭据在查询途中被换掉），不是「余额为零」。
 *
 * **`getProfile` 每次都会真打 Platform**（宿主实现里只有「上一次失败」才用同一 grant 的
 * 缓存兜底），所以调用方必须缓存它的结果 —— 界面渲染一次问一次是不行的。
 */
export type HostAccountFace = Pick<
  DeepSeekAccount,
  'getState' | 'getProfile' | 'getBalance' | 'getPlatformSession'
>

/** 构造参数。 */
export interface HostAccountOptions {
  service: HostAccountFace
  /** 上报给 Platform 的客户端版本；用插件版本，与响应里回传的那个同源。 */
  version: string
  /** 上报给 Platform 的语言；只选服务端文案，界面文案由本插件自己的词典给。 */
  locale?: string
  /** 上报给 Platform 的时区偏移（秒，东为正）。 */
  timezoneOffsetSeconds?: () => number
  logger?: Logger | undefined
}

/**
 * 把宿主账号服务收窄成 {@link AccountSource}。
 *
 * `readBalance` 的三种结果各有去处，**不合并**：
 * - `null` → 回 `null`，上层回落另一条取数路；
 * - `failed` → 抛 `UpstreamError`，**不回落**（回落只会把真因换成更难懂的 `NO_KEY`）；
 * - `ready` → 原样交出去。
 * @param options - 宿主服务与客户端标识。
 * @returns 端口实现。
 */
export function createAccountSource(options: HostAccountOptions): AccountSource {
  const { service } = options
  const client = (): HostAccountClient => ({
    version: options.version,
    locale: options.locale ?? 'zh-CN',
    timezoneOffsetSeconds: options.timezoneOffsetSeconds?.() ?? 0,
  })

  return {
    async signedIn() {
      try {
        const state = await service.getState()
        return state?.status === 'credential-stored'
      } catch (error) {
        options.logger?.debug('ds-balance: account state unreadable', {
          error: describeError(error),
        })
        return false
      }
    },

    async accountId() {
      try {
        const session = await service.getPlatformSession()
        const id = session?.userId
        return typeof id === 'string' && id !== '' ? id : null
      } catch (error) {
        options.logger?.debug('ds-balance: account identity unreadable', {
          error: describeError(error),
        })
        return null
      }
    },

    async profile(): Promise<AccountIdentity | null> {
      const result = await service.getProfile(client())
      // `null` = 未登录或查询途中换了凭据；`failed` = 上游读不到。
      // 两者在界面上是**同一件事**（「资料暂不可用」），所以都不抛，只回 null。
      if (result === null || result.status !== 'ready') return null
      const { name, avatarUrl, contact } = result.value
      return {
        name: typeof name === 'string' && name !== '' ? name : null,
        avatarUrl: typeof avatarUrl === 'string' && avatarUrl !== '' ? avatarUrl : null,
        contact: typeof contact === 'string' && contact !== '' ? contact : null,
      }
    },

    async readBalance(): Promise<AccountBalance | null> {
      const result = await service.getBalance(client())
      if (result === null) return null
      if (result.status === 'failed') {
        // 502 只是给分类用的：账号服务的查询失败属于上游不可用，不是「没有额度」。
        throw new UpstreamError(502, 'account balance query failed')
      }
      return { wallets: result.value, bonusWallets: result.bonusWallets }
    },
  }
}
