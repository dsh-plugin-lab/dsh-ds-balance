# 决策：声明面随宿主换到 0.3.0-rc.1，账号包改名为 dsh-deepseek-account（2026-12-13）

状态：生效

**类型**：决策。

**缘起**：宿主的承诺线整体前移，`0.3.0-rc.1` 把本仓拒在门外。判据本身没错，错的是区间形状 ——
`^0.2.2-rc.1` 展开成 `>=0.2.2-rc.1 <0.3.0-0`，而 `<0.3.0-0` 排除一切 `0.3.0-*`。

## 问题

三件事同时挡路，各要一个决定：

1. **声明面换族**：宿主的 RC 线从 `0.2.2-rc` 换到 `0.3.0-rc`，本仓声明还停在旧族。
2. **账号包改名**：`@deepseek-ai/dsh-deepseek-account-platform` 在 0.3.0-rc.1 的宿主树里
   **不存在**（逐包核过 388 个包），npm 上也停在 `0.2.2-rc.1`；新世界里它叫
   `@deepseek-ai/dsh-deepseek-account`。
3. **手写类型还要不要留**：`src/adapters/host-account.ts` 有一层手抄的宿主类型，
   当初的理由是「引类型要多挂一个包」—— 而那个包（改名后的）反正必须进 peer + dev，理由已过期。

## 事实（本轮现查与实测，不抄进文档）

1. **`^0.3.0-rc.1` 两边都成立**：宿主门判据走 `semver.satisfies(v, range, { includePrerelease: true })`
   （`dsh-app-boot/lib/index.js` 的 `unmetRequirements()`），npm 的 peer 解析不带这个开关。
   同一条声明在两个语义下可以给出相反结论 —— 把上界抬到 `<0.4.0-0` 这种修法在 npm 严格语义下
   **装不上**。`^0.3.0-rc.1` 安全，是因为区间里含同元组的预发布。
2. **服务名与四个方法逐字保留**：`ctx.deepseekAccount` 的 `getState` / `getProfile` / `getBalance` /
   `getPlatformSession` 在改名前后**同名同签名** —— 所以本仓适配层的**运行期零改动**。
3. **手写类型确实可以删**：把三处手抄形状换成 `AccountDetails['balance']` / `AccountClientMetadata` /
   `AccountDetails['profile']` 与 `Pick<DeepSeekAccount, …>` 之后，三面 typecheck 绿、585/585 测试绿、
   lint / format / release / declaration 全绿。原先那「三处字段出入」（`name`/`contact` 我们写成可选、
   没声明 `id`、钱包 `currency` 用 `string` 而非 `'CNY' | 'USD'`）**不构成本仓编译或运行的问题** ——
   它们只说明手抄的那份**比真类型松**，而松的那份在宿主改字段时不会报错。

## 决策

1. `engines.dsh` 与全部 23 条 `@deepseek-ai/dsh-*` 声明 → **`^0.3.0-rc.1`**（24 处逐字相同）。
   红线里的 `PROMISED_FAMILIES` 同批改成单族，`check-declaration.mjs` 的 `TRACKED_LINES` 只留 `next`。
2. **账号包改名**，服务名与四方法逐字保留。
3. **手写类型删掉，引真类型**（`import type`，包已在 peer + dev，不新增依赖边）。
4. **`compat.yml` 删掉「`-platform` 没跟到承诺线最新 rc」那段陈旧注记** —— 换成 `-account` 后整段前提消失。
5. **React 19**：3 处 `JSX.Element` → `React.JSX.Element`、`RefObject<HTMLElement>` →
   `RefObject<HTMLElement | null>`（19 起 `current` 不再自带 `null`），清单抬到 19.3。
   理由：宿主已提供 19.3，声明 `peer ^18.3.1` 而实际跑在 19 上 = 一条说得出口的谎；代价极低。

## 代价：放弃 0.2.x 宿主

**这是替换，不是并集。** 0.2.x 上本插件本来就跑不起来 —— 2026-11-13 已因同一条理由
（`useAnchoredPosition` 在 0.2.2 rc 线被删）从四族收成一族，并写下「承诺了却跑不了，比缩窄更不诚实」。
留一族只是多一份没人验的承诺。

具体后果：**仍在 0.2.x 上的使用者装不上新版本**，只能留在旧版插件或先升宿主。这是一次有意的断代。

## 替代方案（试过，为什么不选）

- **保留 `0.2.2-rc` 族、加一族 `0.3.0-rc`（并集）**：不选 —— 那一族在我们手里跑不起来，
  留下来就是「声明了却没验」，正是 2026-11-13 那条提交否掉的形态。
- **把上界改成 `<0.4.0-0` 让旧区间继续罩住**：不选 —— 见「事实 1」，宿主门放行而 npm 严格语义装不上，
  是「过门 ≠ 能装」的双语义陷阱。
- **`^0.3.0`（不带 `-rc.1`）**：不选 —— 对 `0.3.0-rc.1` 是 **REFUSE**，下界必须连预发布段一起抄。
- **保留手写类型**：不选 —— 理由（多挂一个包）已随改名过期，而真类型能在宿主改字段时编译报错；
  实测替换后全绿，没有留下任何代价。

## 影响

- **使用者侧**：0.2.x 上装不上新版（见「代价」）；0.3.0-rc.1 上恢复可用。
- **CI**：`pnpm-workspace.yaml` 必须带 `minimumReleaseAgeExclude` 白名单 —— 0.3.0-rc.1 发布不满
  pnpm 默认的最小年龄（1440 分钟），缺它 `pnpm install --frozen-lockfile` 会以
  `ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION` 失败。它是**门禁的必需输入**，与 lockfile 同一个提交。
- **`schemastery` / `cordis` 必须跟着抬**（`^3.20.0` / `^4.2.0`）：不抬会装出第二份，宿主半边报
  TS2742。这正是本仓 AGENTS 里「写死在旧版会装出两份同名包」那条坑的现场。
- **红线换了两处宿主侧取值**：`ui-primitives` 在 0.3.0 不再发 `lib/*.module.css`
  （改发 `src/client/*.module.css`），官方 `.leading svg` 去掉了 `:not([data-state])` 限定。
  判据本身没动，只改「读哪一份、配哪条选择器」；找不到文件时仍会红。
- **没证明的事**：真机未验 —— 本机 devDeps 现在与宿主同源，但「插件在活宿主上真的能跑」
  仍要装回 profile 才算数。
