/**
 * 宿主半边入口。
 *
 * 组装点（Layer 5）：把 Loader 的配置引用接成配置端口，接上端口实现，交出生命周期。
 * **业务逻辑一律不在本文件** —— 它只做「谁实现哪个端口」这一个决定。
 *
 * 注意：宿主半边**没有模块热更**，改了这里要重建并让插件行重新挂载才生效。
 * @module dsh-ds-balance
 */

import { randomBytes } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
// 类型导入即声明：下面 `loader/volatile-update` 的事件键由 loader 包做模块增强，
// 不引它这一行，`ctx.on` 拿不到那个键（TS2345）。
import type {} from '@deepseek-ai/cordis-plugin-loader'
import { credentialRef, type CredentialProvider } from '@deepseek-ai/dsh-credentials'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import type { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import type {} from '@deepseek-ai/dsh-settings'
import {
  ENTRY_ID,
  THRESHOLD_PAIRS,
  readConfig,
  resolveThresholdPairs,
  type Config as ConfigShape,
  type ConfigRefs,
} from './config.js'
import {
  DomainCoreStore,
  type DomainLike,
  type DomainOpener,
} from './adapters/domain-core-store.js'
import { HttpDeepSeekClient } from './adapters/http-deepseek-client.js'
import { SALT_BYTES, SALT_ENCODING, loadOrCreateSalt } from './adapters/salt-file.js'
import { createConsoleLogger } from './adapters/console-logger.js'
import { MemoryMetrics } from './adapters/memory-metrics.js'
import { describeError } from './domain/errors.js'
import { registerHttpRoutes } from './http/routes.js'
import type { Clock } from './ports/clock.js'
import type { Credentials } from './ports/credentials.js'
import type { Logger } from './ports/logger.js'
import { BalanceService } from './services/balance-service.js'
import { ConfigService, type ConfigSource } from './services/config-service.js'
import { KeyResolver } from './services/key-resolver.js'
import { Scheduler } from './services/scheduler.js'
import { SourcesService } from './services/sources-service.js'
import { createAccountSource, type HostAccountFace } from './adapters/host-account.js'
import type { BalanceSource } from './domain/balance.js'
import type { AccountSource } from './ports/account.js'
import { SourceLedger } from './services/balance-source.js'
import { accountReader, keyReader } from './services/source-readers.js'
import { PLUGIN_VERSION } from './version.js'

export { Config, ENTRY_ID } from './config.js'
export { CURRENCY_AUTO } from './config.js'

/** 插件名，loader 诊断用。 */
export const name = 'ds-balance'

/**
 * 运行时服务门禁。**删任何一项都会让 `apply` 静默不跑。**
 *
 * - `settings`：把配置写回我们自己那一行（`ctx.settings.mutate(ENTRY_ID, ops)`）。
 *   0.1.7 起它是**写入口**而不是登记处 —— `register` 连同 `SettingsScope` 一起没了。
 * - `credentials`：复用官方模型页配好的 DeepSeek 凭据（阶段 0 已实测命中）。
 *
 * `connection` **不列在这里**：缺了它只该丢掉 HTTP 半边，不该让设置与调度一起消失。
 * 它由 `apply` 内部的 `ctx.inject` 单独把门。
 */
export const inject = ['settings', 'credentials']

/** 服务端盐的文件名。与契约 §6.1 / §10.5 一致，落在 DSH home 下。 */
export const SALT_FILE_NAME = '.salt'

/**
 * 这些字段变了才需要重排调度。
 *
 * **阈值与展示币种不在里面**：它们不改变上游取数节奏，而 severity 是后端按缓存快照
 * 现算的。把它们也算进去，用户改一次阈值就会顺带打一次官方接口 ——
 * 界面只要重新读一次缓存就够了。
 *
 * **`apiKey` 已随字段一起删（3.0）**：它曾是「用户显式覆盖密钥」的逃生舱，
 * 现在解析链只剩引用名与环境变量，所以改引用名才是需要重排的那件事。
 */
const SCHEDULE_FIELDS = ['serverRefreshSeconds', 'apiKeyRef'] as const

/** 系统时钟。 */
const systemClock: Clock = {
  now: () => Date.now(),
  timezone: () => 'Asia/Shanghai',
}

/**
 * 读服务端盐；读不出来就退回一份进程内临时盐。
 *
 * **临时盐意味着重启后 `accountTag` 全变、旧快照读不回来** —— 降级但不致命，
 * 所以只记 error 不抛。契约 §19 第 5 条把这件事的后果写进了文档。
 * @param logger - 日志端口。
 * @returns 十六进制盐。
 */
async function resolveSalt(logger: Logger): Promise<string> {
  try {
    return await loadOrCreateSalt({ path: dshHomePath(SALT_FILE_NAME) })
  } catch (error) {
    logger.error('ds-balance: salt file unavailable, using an ephemeral salt', {
      error: describeError(error),
    })
    return randomBytes(SALT_BYTES).toString(SALT_ENCODING)
  }
}

/**
 * 把 Loader 的配置引用接成配置端口。**每次现读**，不在构造期缓存。
 *
 * 0.1.7 起没有「设置作用域」这个对象了：值活在 `apply` 收到的 `Volatile` 引用里，
 * 变更由实例局部的 `loader/volatile-update` 事件告知（宿主
 * `vendor/loader/src/config/entry.ts` 的 `_commitVolatile`）。事件给的是
 * **真的变了的路径**，所以原来那个「全量 diff 猜要不要重排」的 `affectsSchedule` 退役了。
 *
 * 消费侧守卫在这里把非法阈值对回落成默认值：宿主侧已经没有跨字段钩子，
 * 详情见 [config.ts](config.ts) 的 `validateThresholds` 与 `resolveThresholdPairs`。
 * @param ctx - 宿主上下文。
 * @param refs - `apply` 收到的引用面。
 * @param logger - 日志端口。
 * @returns 配置端口。
 */
function createConfigSource(ctx: Context, refs: ConfigRefs, logger: Logger): ConfigSource {
  /** 已经报过违规的币种。同一币种不刷屏；恢复正常后再违规会重新报。 */
  const warned = new Set<string>()
  const read = (): ConfigShape => {
    const { config, violations } = resolveThresholdPairs(readConfig(refs))
    for (const pair of THRESHOLD_PAIRS) {
      if (!violations.includes(pair.currency)) {
        warned.delete(pair.currency)
        continue
      }
      if (warned.has(pair.currency)) continue
      warned.add(pair.currency)
      logger.warn(
        'ds-balance: ' +
          pair.currency +
          ' critical must stay below warn; this pair fell back to its defaults',
        {
          warn: pair.defaultWarn,
          critical: pair.defaultCritical,
        },
      )
    }
    return config
  }
  return {
    get: read,
    watch: (listener) => {
      let previous = read()
      return ctx.on('loader/volatile-update', () => {
        const next = read()
        const before = previous
        previous = next
        listener(next, before)
      })
    },
    // 写回走宿主的设置域：path 操作按 Loader 条目 id 寻址 —— 0.1.7 起它**就是**设置命名空间。
    update: async (patch) => {
      await ctx.settings.mutate(
        ENTRY_ID,
        Object.entries(patch).map(([key, value]) => ({ op: 'set' as const, path: [key], value })),
      )
    },
  }
}

/**
 * 把官方凭据服务收窄成 {@link Credentials}。
 *
 * 真实签名要 `CredentialRef`（带 brand 的字符串），端口只认普通 `string`；
 * 这里用 `credentialRef()` 补上 brand。引用名形状已由 KeyResolver 先校验过。
 * @param ctx - 宿主上下文。
 * @returns 端口实现；服务缺席时返回 `undefined`。
 */
function credentialsPort(ctx: Context): Credentials | undefined {
  let service: CredentialProvider | undefined
  try {
    service = ctx.credentials
  } catch {
    return undefined
  }
  if (service === undefined) return undefined
  return {
    async resolve(ref) {
      const resolved = await service.resolve(credentialRef(ref))
      // 未配置时官方回 `undefined`；端口的约定是「值可能为空串」，交给上游判空。
      return resolved === undefined
        ? { value: '', source: 'unset' }
        : { value: resolved.value, source: resolved.source }
    },
    describe: (ref) => service.describe(credentialRef(ref)),
  }
}

/**
 * 接上 `storageDomain` 并交出打开域的函数。
 *
 * 它是**可选服务**，而 cordis 不许读没 `inject` 过的服务（直接访问会抛
 * 「cannot get property ... without inject」），所以必须由 `ctx.inject` 把门；
 * 服务缺席时句柄保持 `undefined`，存储层据此降级，插件其余部分照常跑。
 *
 * 官方 `Domain<S>.table()` 的键类型由 spec 推导，而 {@link DomainLike} 只声明
 * 「按字符串取表」这一件事；运行时行为一致，所以在这里收窄一次，
 * 而不是把官方泛型签名抄进端口。
 * @param ctx - 宿主上下文。
 * @returns 打开域的函数；服务缺席时抛错，由存储适配器吸收成降级。
 */
function connectStorage(ctx: Context): DomainOpener {
  const handle: { facility?: DomainFacility } = {}
  ctx.inject(['storageDomain'], (storageCtx) => {
    storageCtx.effect(() => {
      handle.facility = storageCtx.storageDomain
      return () => {
        handle.facility = undefined
      }
    }, 'ds-balance: storage facility')
  })
  return async (spec) => {
    const facility = handle.facility
    if (facility === undefined) throw new Error('storageDomain service is unavailable')
    return (await facility.open(spec)) as unknown as DomainLike
  }
}
/**
 * 接上账号登录态这条可选接缝。
 *
 * 与 `connectStorage` 同一套把门方式：`deepseekAccount` 可能在插件装载之后才就绪，
 * 所以句柄是可变的、缺席时读回 `undefined`（账号那条账本据此判「这条路此刻不可用」）。
 *
 * 服务面引宿主的真类型，运行期再从 `unknown` 收成那四个方法（见
 * [host-account.ts](adapters/host-account.ts) 的说明）。
 * @param ctx - 宿主上下文。
 * @param logger - 日志端口。
 * @returns 取当前端口实现的函数。
 */
function connectAccount(
  ctx: Context,
  logger: Logger,
): { current: () => AccountSource | undefined; onReady: (handler: () => void) => void } {
  const handle: { source?: AccountSource } = {}
  const handlers = new Set<() => void>()
  ctx.inject(['deepseekAccount'], (accountCtx) => {
    accountCtx.effect(() => {
      const service = (accountCtx as unknown as { deepseekAccount: HostAccountFace })
        .deepseekAccount
      handle.source = createAccountSource({
        service,
        version: PLUGIN_VERSION,
        // 只选 Platform 那边的服务端文案；界面文案由本插件自己的词典给。
        locale: 'zh-CN',
        timezoneOffsetSeconds: () => -new Date().getTimezoneOffset() * 60,
        logger,
      })
      for (const handler of [...handlers]) handler()
      return () => {
        handle.source = undefined
      }
    }, 'ds-balance: account source')
  })
  return {
    current: () => handle.source,
    onReady: (handler) => {
      handlers.add(handler)
      // 服务可能早就到位（inject 回调同步跑过），那就当场通知一次。
      if (handle.source !== undefined) handler()
    },
  }
}

/**
 * 接上「当前默认模型走哪条路由」这条可选接缝。
 *
 * 只用来定**全局默认来源**；会话级的来源由客户端当提示带上来（见 `GetViewOptions.providerHint`）。
 * 服务缺席时读回 `null`，选源就只按「Key 优先，账号兜底」走。
 * @param ctx - 宿主上下文。
 * @returns 读当前 provider id 的函数。
 */
function connectRoute(ctx: Context): {
  current: () => string | null
  onReady: (handler: () => void) => void
} {
  const handle: { read?: () => string | null } = {}
  const handlers = new Set<() => void>()
  ctx.inject(['agentDefaultModel'], (routeCtx) => {
    routeCtx.effect(() => {
      const model = (
        routeCtx as unknown as { agentDefaultModel: { currentSelection(): { provider?: string } } }
      ).agentDefaultModel
      // 现读：宿主的这个服务每次都从它自己的配置引用里取，不做缓存。
      handle.read = () => model.currentSelection().provider ?? null
      for (const handler of [...handlers]) handler()
      return () => {
        handle.read = undefined
      }
    }, 'ds-balance: model route')
  })
  return {
    current: () => handle.read?.() ?? null,
    onReady: (handler) => {
      handlers.add(handler)
      if (handle.read !== undefined) handler()
    },
  }
}

/**
 * 组装并交出生命周期。
 *
 * 异步是因为盐要从磁盘读；读失败会降级，不阻断挂载。
 *
 * `refs` 是**引用面**不是值：schema 里 9 个字段全是 `.volatile()` 的，Loader 把
 * 值提交进这些引用而不重挂本插件，所以 `apply` 只跑一次，读值一律走
 * `createConfigSource` 的现读路径。
 * @param ctx - 宿主上下文。
 * @param refs - Loader 交出的配置引用面。
 */
export async function apply(ctx: Context, refs: ConfigRefs): Promise<void> {
  const logger = createConsoleLogger()
  const salt = await resolveSalt(logger)

  const configService = new ConfigService({ source: createConfigSource(ctx, refs, logger) })
  // 端口只建一次：KeyResolver 与 HTTP 端点读的是同一份「可不可写」的事实。
  const credentials = credentialsPort(ctx)
  const keys = new KeyResolver({
    readConfig: () => ({ apiKeyRef: configService.current().apiKeyRef }),
    credentials,
    logger,
  })
  const client = new HttpDeepSeekClient()
  const store = new DomainCoreStore({ open: connectStorage(ctx), logger })
  // 默认组合没有指标 sink，所以用内存登记表把聚合值留下来，
  // 由 healthz 的 metrics 段暴露（见 .agents/notes 的决策）。
  const metrics = new MemoryMetrics()
  // 两条取数路各持一份账本；选源由门面按四层回落决定。
  const account = connectAccount(ctx, logger)
  const route = connectRoute(ctx)
  const ledgers = new Map<BalanceSource, SourceLedger>([
    [
      'deepseek-http',
      new SourceLedger({
        source: 'deepseek-http',
        reader: keyReader({ keys, client, config: configService, salt }),
        store,
        config: configService,
        clock: systemClock,
        logger,
        metrics,
      }),
    ],
    [
      'deepseek-account',
      new SourceLedger({
        source: 'deepseek-account',
        reader: accountReader({ account: () => account.current(), salt, logger }),
        store,
        config: configService,
        clock: systemClock,
        logger,
        metrics,
      }),
    ],
  ])
  const service = new BalanceService({
    ledgers,
    routeProvider: () => route.current(),
    logger,
    metrics,
  })
  // 两条取数途径的状态：界面「连接」组的唯一事实出口。
  const sources = new SourcesService({
    keys,
    credentials,
    account: () => account.current(),
    salt,
    logger,
  })
  const scheduler = new Scheduler({ target: service, logger })
  /**
   * 可选服务到位时把来源判据重定一次。
   *
   * 宿主刚起来时账号与默认模型可能都还没就绪，那一次解析只能按兜底走；服务到齐后
   * 作废「已定」并立刻重排一轮，免得首屏那一分钟一直在刷错的那条账本。
   */
  const reselectSource = (): void => {
    service.invalidateSource()
    scheduler.reset()
  }
  account.onReady(reselectSource)
  route.onReady(reselectSource)

  ctx.effect(() => {
    // 排程只看这几项。事件给的是「真的变了的路径」，比原来的全量 diff 更准，
    // 所以改阈值、改展示币种都不会顺带打一次官方接口。
    const stopWatching = ctx.on('loader/volatile-update', (paths) => {
      if (
        paths.some((path) => path.length > 0 && SCHEDULE_FIELDS.some((field) => field === path[0]))
      ) {
        // 引用名改了 = 换了另一份凭据：两条途径的状态要重读，缓存也失效。
        sources.invalidate()
        scheduler.reset()
      }
    })
    /**
     * 凭据库变了就作废状态缓存。
     *
     * **这是对 [2026-09-30 那条决策](../../.agents/notes/2026-09-30-credential-change-refresh-boundary.md)
     * 的有意反转**，理由写在新记录里：那一轮「不订阅」是因为订阅只买到「把等一个周期压到秒级」，
     * 而现在界面要**展示**凭据状态 —— 不订阅的话，在官方模型页换了 key 之后，
     * 卡片会一直显示旧的那把（同一个引用名，值换了），那是**说假话**，不是「慢一点」。
     *
     * 只作废缓存，不重排调度：取数节奏仍由 `SCHEDULE_FIELDS` 与轮询决定，
     * 免得同一引用名重写成同一个值也白抓一次上游。
     */
    const stopCredentialWatch = ctx.on('credentials/reference-updated', (ref) => {
      if (ref === sources.keyRef()) sources.invalidate()
    })
    let stopped = false
    // 先恢复落盘快照再起调度，否则首拉之前的窗口里界面会闪一次空态。
    void service.restore().then(() => {
      if (!stopped) scheduler.start()
    })
    return () => {
      stopped = true
      stopWatching()
      stopCredentialWatch()
      scheduler.stop()
      // 句柄由调用方关闭：facility 不绑消费方 fiber（契约 §10.0）。
      void store.close()
    }
  }, 'ds-balance: lifecycle')

  ctx.inject(['connection'], (connectionCtx) => {
    connectionCtx.effect(() => {
      const disposeRoutes = registerHttpRoutes(connectionCtx, {
        service,
        config: configService,
        keys,
        client,
        store,
        scheduler,
        logger,
        metrics,
        credentials,
        sources,
        account: () => account.current(),
      })
      return () => {
        void disposeRoutes()
      }
    }, 'ds-balance: http routes')
  })
}
