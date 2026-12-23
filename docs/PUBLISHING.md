# 发布手册

面向维护者。本文件讲**流程与判据**；「发布态该有什么」由
[scripts/check-release.mjs](../scripts/check-release.mjs) 的断言集合定义。两者互补，不互相抄。

## 发版前确认

逐条跑，全绿才继续。任何一条红了就停下，不要绕过。

- `pnpm run check:release` —— 发布态不变量：`dsh.bundle` 加回来了吗、`private` 去掉了吗。
- `pnpm run typecheck` 与 `pnpm test`。
- `node scripts/acceptance.mjs` —— 打真实上游的端到端验收，需要环境里有 `DEEPSEEK_API_KEY`（**插件日常继承的那把**，不是契约巡检的专用 key）。
- **`git rev-parse origin/main` 必须等于 `git rev-parse HEAD`** —— 工作流跑的是**远端**那份代码。
  **没 push 就没有可发的东西**：守卫判的是「上个 tag 到远端 HEAD 之间有没有改动」，而远端上那个区间是空的，
  它会以「没有可发的」红掉（2026-09-22 就是这么撞的：本地领先 11 个提交、远端还停在 `v2.0.0-alpha.1` 那个提交上）。
  **先 push，再 dispatch。**
- `git diff --name-only <上个 tag>..HEAD | node scripts/release-guard.mjs` —— 产物到底变没变。
- 按下面的判定链定档，然后 `pnpm version <patch|minor|major>`。
  这一步会同时改 `package.json` 与 `pnpm-lock.yaml`。
  **版本号其实写在两处**：还有 [src/version.ts](../src/version.ts) 的 `PLUGIN_VERSION`（响应里逐条回传的线上版本常量）。
  `pnpm version` **不会碰它** —— 忘了改会被 `test/version.test.ts` 拦下；本机 `pnpm test` 能提前发现，别等 CI 红。

## 发版流程

入口是 [release.yml](../.github/workflows/release.yml)：**手动触发或推 `v<版本>` tag，两条等价**，
进的是同一个 job。

tag 触发带一道自己的闸：**tag 名必须等于 `v` + `package.json` 里的版本号**，不一致直接红 ——
否则会出现「tag 是 v2.3.0、发出去的是 2.2.0」，而 npm 的版本号不可覆盖。手动触发没有这道闸
（它的语义是「发清单里那个号」，tag 由流程补建）。

### bump 是发布**之前**的独立一步，workflow 不 bump

顺序是死的：**先 bump 并提交 → 需要截图就先拍 → 最后发布**。

为什么不能把 bump 塞进 workflow：界面上的**版本 tag 是截图的判废项**，而它显示的就是 `package.json` 里那个号。
只要发布流程自己改版本，工作树就永远停在「上一个已发布版本」—— 截图必然拍出旧号
（2026-09-22 zhihu 那一轮就是这么翻的车）。所以：

- bump 在维护者机器上跑（`pnpm version <tier>`，见上一节），**提交之后**才谈截图与发布；
- `release.yml` **只发不 bump**：它读现成的版本号、按结果版本推导 dist-tag（带预发布段 → 同名 dist-tag，`latest` 不动）；
- 这条不变量**已落成红线**：`release.yml` 里不得出现 `pnpm version <tier>` 这类调用（带反向控制），
  见 [test/redlines.test.ts](../test/redlines.test.ts) 的「发布流程」一组。

推论：**发一个版本 = 一次 bump 提交 + 一次 workflow 运行**，两件事分开看；workflow 重跑不会改任何版本号。

它按固定顺序跑，前面任何一步红了都走不到发布：

1. tag 触发时先验 tag 名与清单版本一致（手动触发没有这一步）。
2. typecheck。
3. 测试。
4. `pnpm run check:release`。
5. release-guard。产物没变就中止 —— 发了等于制造一个内容相同的新版本号。
   首次发版还没有任何 tag，这一步自动跳过。
   **tag 触发时基线要排除正在发的那个 tag**，否则 HEAD 就是被 tag 的提交、区间恒空，
   一次完全正常的发布会被判成「没有可发布的内容」。
6. 探该版本在不在 npm 上。在就跳过发布，补跑一条流水线不会撞 403。
7. `npm publish --provenance`。认证走 OIDC，仓库里没有任何长期凭据。
8. 打 `v<version>` tag 并推送；tag 已存在则跳过。
9. 建 GitHub Release：正文**读 Release Drafter 草稿**（tag `next`），读不到或读空才回落
   `--generate-notes`，且读不到会发 `warning` —— 那是配置坏了，与「本轮没有带标签的 PR」不是一回事。
10. 读走正文后**删掉草稿**（只删 tag 不以 `v` 开头的那一个，且 `--cleanup-tag=false`）。
   不删的后果不是「草稿空白」而是**草稿停在旧分界**：下一版读到上一批的正文，而草稿看着有内容。

   形状由 [test/redlines.test.ts](../test/redlines.test.ts) 的「发布流程」一组钉住（含反向控制）。

**git 侧的两样产物（tag 与 Release）都由流程产出 —— 不靠人记得去补。**
2026-09-22 之前建 Release 那一步不存在：1.0.0 与 1.1.0 的 Release 都是发完之后**手工补建**的，
于是「每发一次版都要有人想起这件事」。**同一个动作每轮都要人提醒 = 该把它并进流程** ——
现在那条只作为**兜底**（例如手动发布，或某次 Release 建漏了）：
`gh release create v<version> --title v<version> --prerelease --generate-notes`（正式版去掉 `--prerelease`）。

**正文来源是两级：草稿 → `--generate-notes` 回落。**
仓里有一份 Release Drafter 维护的**草稿** Release（tag 滚动名 `next`，与 `v<版本>` 互不撞，
所以那个「Release 已存在」的判断不会命中它）：它按 PR 标签汇总合并内容。
流程先读草稿，读到且**有条目**就用它作正文；草稿为空（本版没有带标签的 PR）时回落
GitHub 自动生成。两条路都在 [release.yml](../.github/workflows/release.yml) 的
`Pick the release body` 步骤里，日志会打出实际用了哪一路。

**关键：读不到草稿 ≠ 草稿为空。** 前者是**配置坏了**（tag 改名、action 没跑、权限不足），
后者是**正常情况**（本版没有带标签的 PR，或只有 admin bypass 直提）。两者都会走回落，所以流程在
「读不到」时**发一条 `::warning::`** —— 否则「发版成功但正文其实走了回落」就是**静默失败**：
结果看着对，实际少了一层。看到那条 warning 就去查配置，别当成正常。

**读完必须删草稿。** Release Drafter 以「最新的正式版」作分界线，它自己不认哪个草稿被消费过。
不删的后果不是「草稿空白」而是**草稿停在旧分界** —— 下一版读到的是**上一批**的正文，
而草稿看上去「有内容」。只删 tag 不以 `v` 开头的那一个，且 `--cleanup-tag=false`：
`gh release delete` 默认连带删 tag，而 tag 是守卫 `git describe --match 'v[0-9]*'` 读的东西。

机制、标签映射与本仓适配情况见 [RELEASE-DRAFTER.md](RELEASE-DRAFTER.md)。

**「发布成功」以 registry 为准，而且它有几分钟延迟。** CLI 打出 `+ <包名>@<号>`、provenance 也进了
透明度日志之后，registry 那一刻**可能还查不到这个号** —— 日志里会明写
*Your package is being processed and may take a few minutes to become available*。
2026-09-22 实测：约 **2 分钟**后 `dist-tags` 才切过去。
**别在这一刻判失败，更别重发**（重发撞的是「版本已存在」）；轮询 `npm view <包名> dist-tags`，
等那个号出现再核对 shasum 与 integrity。它与上面那条「先核远端」是同一个家族：
**动作在远端，判据也要落在远端，而且要给它时间。**

`dry-run` 输入只做检查与打包，不发布也不打 tag。

### 手动发布（本机直接 `npm publish`）

`release.yml` 是常规入口，但不是唯一可行的路径。首次发布（或 OIDC 还没配好时）可以在本机直接发 ——
代价与必须补的动作写在下面。**1.0.0 就是这么发的**：当时 Trusted Publisher 刚配好，
本机发布走通之后，tag 与 GitHub Release 是补建的。

它比流水线少四件事：

- **没有 provenance 证明**。`--provenance` 要 CI 的 OIDC 身份，本机拿不到。
- **不会打 tag**。tag 由 workflow 打；手动发完要自己补，否则 `release-guard` 永远没有「上个 tag」这个基准。
- **不会建 GitHub Release**。同上，按上面第 9 步的判据（`v` 前缀 + 预发布标 `--prerelease`）手工补一个。
- **不会自动跑前置检查**。上面 1~4 步要自己逐条跑。

手动发的顺序：

1. 跑「发版前确认」那一节的全部条目（`pnpm test` 会顺带 `pnpm run build`）。
2. 确认 `lib/` 是**刚构建过**的：`files` 里写着 `lib`，而它被 `.gitignore` 忽略 ——
   干净检出上直接 `npm publish` 会发出去一个没有产物的包，且 npm 不会报错。
3. `npm publish`。
4. `git tag v<version> && git push origin v<version>` —— 补上 workflow 本该打的那个 tag。
5. 以后再走 `release.yml` 时不必担心重复发：它的幂等探测会认出这个版本已发布并跳过。

## 发布后缺陷处理

**不发 unpublish。** 已经有人装过的版本一旦撤下，他们的 lockfile 就指向一个不存在的版本，
下一次 `pnpm install --frozen-lockfile --config.node-linker=hoisted` 直接失败。正确动作是四步固定：

1. `npm deprecate <name>@<version> "原因与替代版本"` —— 装过的人会在安装时看到这句话。
2. 修。
3. 按判定链定档，发新版本。
4. 在 tag 说明里写清影响范围与升级动作。

只有「发布后 72 小时内、且确认无人依赖」才考虑 unpublish；
走这条例外要在提交信息里写明依据，备查。

**deprecate 只留给真实缺陷。** 宿主侧的搬家（配置界面换了一格槽、或设置接缝换代导致旧版本在当前宿主上
不再显示配置区）不算插件缺陷，不给那些旧版本加 deprecate：喊狼来了会稀释真正的那几条警告。
代价是明确的取舍 —— 停在旧宿主（或装着旧版本）的用户在安装时**收不到任何提示**，
分水岭只由 [README.md](../README.md) 的「版本兼容」一节传达。

## 版本号判定链

按顺序问，第一个答「是」的档位就是它。
**问的是使用者的处境，不是代码 diff 的大小。**

- **Q0：使用者能观察到任何变化吗？**（行为、界面、输出、配置项、包内容）
  答「否」→ **不发版**。纯文档、纯测试、纯 CI、行为等价的重构全在这一档，搭下一次发布的车。
- **Q1：会让使用者现有的配置、数据或习惯失效吗？** 答「是」→ **major**。
- **Q2：有没有新增或改变对外可见的能力？**（新端点、新配置项、界面行为变化）答「是」→ **minor**。
- **Q3：以上都不是，只是把坏掉的东西修回它承诺的样子？** → **patch**。

Q0 是这道链上最常被跳过的一问：一个几百行的内部重构，答案仍然是「否」。

### 预发布线（`alpha`）上的定档

版本号带预发布段时（`2.0.0-alpha.N`），**Q1–Q3 判出来的仍是那个 major/minor/patch 档**，
只是它落在已经抬高的那个号上，再往预发布计数上加一位。三个后果：

- **已发布的预发布版本无法被替换**：npm 不许覆盖同一个版本号，所以「改完之后应该和 alpha.0 一样」
  这种说法不成立 —— 入口曾经不同，那条历史就在 npm 上。要发就只能是 `alpha.(N+1)`。
- **预发布计数只是通道内的序号**，不表达兼容性承诺；承诺由它前面那个 major 号承担。
- 因此**「已发布的 alpha 是什么样」要当既有事实读**（`npm view <包名> versions`），
  而不是当草稿：定档与写「版本兼容」一节时都要先查它。

### 判例库

判例取自本仓库真实历史，不是编的。

| 提交 | 内容 | 定档 | 为什么 |
|---|---|---|---|
| `9e2840c` | 后端第 1~3 步：领域层、端口、HTTP 客户端 | 不发版 | 代码量很大，但当时一个端点都还没注册，使用者观察不到 |
| `4edffe5` | 采纳工程规范：补产物级测试与 CI 细节 | 不发版 | 纯校验层，产物内容一字未变 |
| `022c186` | 后端第 7~11 步：注册 HTTP 端点、UI 接真实数据 | minor | Q2：对外可见的能力第一次出现 |
| `71389e1` | 设置卡片四组默认全收起 | minor | Q2：界面默认行为变了 |
| `06dd713` | 修回按钮到卡片下缘的留白 | patch | Q3：把样式修回它承诺的样子 |
| `eb9fbd8` | 改用 clsx、补齐 `engines.dsh`、修正失效引用 | patch | 无行为变化；`engines.dsh` 只是把已成立的约束写出来（注：宿主的兼容性门现在读 `engines.dsh` —— 加它会改变**可装性**，本条定档只对当时成立；判据在宿主 `packages/boot/app-boot/src/plugin-compatibility.ts`） |
| `712aafc` | 剪规格文档、补英文门面、挂起六项发布面 | 不发版 | 门面结构尚未定稿，此时没有可发的版本 |
| `0251a1c` | CI 修复：产物级测试移出类型检查项目 | 不发版 | Q0 答否：使用者观察不到，这条只影响我们自己的 CI |
| `dba1e19` | 补仓库元数据、`files` 加 `README_en.md` | 不发版 | 打包内容确实变了，但多发一个门面文件不是升级理由，搭下次车 |
| `f9917a2` | 发布态就位：加回 `dsh.bundle.patch`、去掉 `private` | 不发版 | 还没有任何已发布版本；这次改的是「准备发」的状态，不是内容 |
| `9cbcbd2` | 文档分层：docs/ 与 .agents/notes/ 各加一份索引，门面去掉实测版本号 | 不发版 | Q0 答否：只动文档、CI 注释与仓库内的截图；与 `dba1e19` 同档 |
| `5e3eb20` | 浮层时效：年龄基准跟着响应走 | patch | Q3：把「数据新鲜度」修回它承诺的样子 —— 没有新能力、不动配置与数据 |
| `d1e3b8f` | 凭据行文案照官方、只读框改常态空框 | patch | Q3：把「凭据字段长什么样」修回它承诺的样子（照官方卡片） |
| `4f9c878` | 接口地址默认留空（留空即官方端点）+ 徽章收成两态 | minor | Q2：界面默认值变了 —— 地址那格从写死官方地址变成空串 |
| `1120892` | 去掉卡片里可填的 API Key | minor | Q2：界面不再暴露覆盖入口；老配置与 schema 都没动 |
| `b2f3e57` | 只读凭据框不再响应悬停 / 指针 / 焦点 | patch | Q3：把「只读格看着像静态文本」修回它承诺的样子 |
| 配置入口回退那一次（2.0.0-alpha.2 的内容） | 配置入口回 `plugins.bundle.config`（不再多一次 Configure）+ 浮层磨砂 + 圆环同官方网格 | patch 档，发到 `2.0.0-alpha.2` | Q0 答「是」（界面变了）；Q1 答「否」——**入口是回到 1.1.0 那条直接页面**，配置值与键名一字未改，没有谁的配置或数据因此失效；Q2 答「否」——能力一条没加；Q3 答「是」。**已发布的 `2.0.0-alpha.1` 不可覆盖**，所以台阶加在预发布位上（见[「预发布线」](#预发布线alpha上的定档)） |
| 插件展示元数据那一次（同属 `2.0.0-alpha.2` 的内容） | 加 `locale/en.json` + `locale/zh.json`（插件页上的标题与描述），并把 `exports` / `files` 的覆盖补上 | patch 档，台阶落在**已就位**的 `2.0.0-alpha.2` 上，不再加一位 | Q0 答「是」（插件页的卡片与详情页都画它，标题从包名换成显示名，描述第一次出现）；Q1 答「否」——配置值与键名一字未改，包名、槽 key、Loader 条目 id 都没动；Q2 答「否」——能力一条没加，动的是**既有的展示面**换文案；Q3 答「是」——把插件在插件页上的显示名修回它**已经用着的**那个名字（左边栏条目本来就叫「DeepSeek 余额」）。没占新计数位是因为 `2.0.0-alpha.2` **尚未发布**（现查 `npm view dsh-ds-balance versions`） |
| 刷新计时那三个 fix 提交（`7d8df96` + `fe4833e` + `48bb735`） | 倒计时一秒不差、手动刷新冷却锚在上一次手动刷新、健康态单边抖动 | patch | Q0 答「是」（浮层上的秒数与按钮解禁时刻都变了）；Q1 答「否」——配置项、键名、账本与快照一字未动；Q2 答「否」——能力一条没加，动的是既有控件**计时准不准**；Q3 答「是」——把「冷却 5 秒」修回它承诺的 5 秒（此前恒从 6 开始、且真的多禁一秒），顺手把「点刷新一定真的抓」修回来 |

倒数第二条最微妙：**打包内容变化确实可被观察到**，但「包里多一个 README」
不是使用者会为之升级的东西 —— 它跟着下一个有实质内容的版本一起发就够。

**首次发版不适用这道链**：第一版没有「上一版」，Q0-Q3 无从问起，档位由维护者定。
本仓库选 `1.0.0` —— 对外接口按稳定版看待，而不是先挂一个 `0.x` 再等它长大。

## 打包内容

[package.json](../package.json) 的 `files` 是唯一来源，别处不再抄一份清单。
当前打包：`lib/`（去掉 sourcemap）、`cordis.patch.yml`、`locale/*.json`（插件展示元数据的中英两份）、
`icon.svg`（插件图标）、`README.md`（英文门面）、`README_zh.md`（中文门面）、`LICENSE`。`package.json` 由 npm 强制包含。

`assets/`、`docs/`、`test/`、`scripts/`、`.github/`、`.agents/` 都不进包；`locale/AGENTS.md` 也不进 ——
那是有意的：宿主只枚举 `locale/` 下的 `*.json`，规则文档留在仓库里，不跟着包出去。

**展示面**（`files` 覆盖到每个语言文件、`exports` 暴露 `./locale/*.json` 与 `./package.json`、字段是非空字符串，
以及图标那条：相对路径 / 扩展名 / 留在清单目录内 / 普通文件 / ≤256 KiB / 进包）由
[check-release.mjs](../scripts/check-release.mjs) 断言 —— 任何一条不满足都只会**静默**回落成包名、
`package.json` 的 `description` 或宿主的默认图形，界面上不报错。规则见 [locale 规则层](../locale/AGENTS.md)。

要确认实际打进去的是什么，跑 `pnpm pack --dry-run` 看清单，不要靠读 `files` 推断。

## 构建链事实

- `pnpm run build` 三步缺一不可：宿主 `tsc`、客户端 `tsc`（只出声明）、esbuild 打浏览器信封。
- `lib/` 不在版本控制里，所以发布前必须先构建，别指望 checkout 出来就有产物。
- 本仓库**不声明 `prepare`**：安装会执行它，从而在 typecheck 之前先产出 `lib/`，
  遮住「类型检查偷偷依赖构建产物」这类缺陷。理由见
  [决策记录](../.agents/notes/2026-09-17-prepare-script-decision.md)。
- **esbuild 的安装脚本必须放行**：pnpm 11 默认拦掉依赖的构建脚本，而 esbuild 的 postinstall
  正是放置平台二进制的那一步。放行声明在 [pnpm-workspace.yaml](../pnpm-workspace.yaml) 的
  `allowBuilds`（不是 `package.json` 的 `pnpm` 字段 —— pnpm 11 已不读那个字段，会带警告忽略它）。
  被拦时的症状是构建那一步报「找不到二进制」，而不是报真正的原因。

## 认证与发布

用 npm Trusted Publishing（OIDC），不需要 `NPM_TOKEN`。一次性配置：

1. 在 npmjs.com 打开本包 → Settings → Trusted Publisher。
2. 选 GitHub Actions，填仓库与工作流文件名 `release.yml`，环境填 `release`。
3. 在 GitHub 仓库设置里建同名 environment `release`，可以给它挂人工审批。
4. 确认该包的 publishing access 允许 trusted publisher。

另外两件一次性配置，与 npm 无关，但同属「跑起来之前要手动做」：

1. 仓库 secret `DSH_CI_API_KEY` —— 契约巡检的专用 key，见 [CI 说明](#ci-说明)。
2. 本地环境变量 `DEEPSEEK_API_KEY` —— 插件日常继承的那把；跑 `acceptance.mjs` 时要它在环境里。
   本机跑 `pnpm run test:contract` 时，缺 `DSH_CI_API_KEY` 也会回落用它，所以不必为本地另配一把。

**两把 key 不要混用**：前者每周打一次真上游，混进主 key 的调用记录里就分不清是谁在调。

配好之后不必再动凭据。仓库里不该出现任何 npm token；出现了就说明配置没生效。

## CI 说明

| 工作流 | 触发 | 跑什么 |
|---|---|---|
| [ci.yml](../.github/workflows/ci.yml) | 每次推 main 与每个 PR | 锁文件版本校验、typecheck、测试 |
| [compat.yml](../.github/workflows/compat.yml) | 每周一 02:00 UTC | 声明面先单独判一次（`declaration`，不装任何依赖），再按矩阵把 `@deepseek-ai/dsh-*` 换到每条承诺族上重跑（矩阵见该文件，不在这里抄） |
| [contract.yml](../.github/workflows/contract.yml) | 每周一 01:00 UTC | 打真实上游，核对响应指纹 |
| [release.yml](../.github/workflows/release.yml) | 手动 | 上面那条发版流程 |

契约巡检要仓库 secret `DSH_CI_API_KEY`（专用 key，与插件继承的 `DEEPSEEK_API_KEY` 是两把）；没配会红，并直说是缺 secret。
`release.yml` 的 OIDC 认证不需要任何 secret。

compat 巡检**不阻断任何 PR**（它根本不在 PR 上跑），但**失败必须可见**：两个作业各自在 `if: failure()` 里开或更新
**一条固定标题的跟踪 issue**（打固定标签，同一处失败只追一条评论，已关闭的先重开）。这需要 workflow 上的
`issues: write`。定时任务的失败邮件只发给最后改过 cron 的人，不能当主通知。

## 兼容性

`@deepseek-ai/dsh-*` 的 dist-tag 语义与常规认知不同：

- **哪条线被承诺**只看 `package.json` 的 `engines.dsh`（并集里的每一族）；`next` / `alpha` 当前各指向什么见
  `node scripts/compat-swap.mjs check`。npm 上**没有 `rc` 这个 tag**。
- `latest` —— 逐包看指向很旧的版本（**不要照它装**；即使某时恰好与别的 tag 同值也是巧合）。

**具体版本号不写在这里**：它会漂，抄一次就得手动跟一次。要现查就跑：

```bash
node scripts/compat-swap.mjs check
```

推论：**装依赖必须点名版本线**（跟着 `latest` 走会装到很久以前的版本）。历史决策见
[2026-10-01-track-rc-line.md](../.agents/notes/2026-10-01-track-rc-line.md) 与
[2026-12-13-host-line-forward.md](../.agents/notes/2026-12-13-host-line-forward.md)。

compat 巡检红了怎么办：

**矩阵 = 声明面承诺哪些族就测哪些族**，不是宿主发过就自动全测（这是这套流程最容易误解的一点）；
具体有哪几条腿看 [compat.yml](../.github/workflows/compat.yml)。每条腿都 `blocking: true`：哪一族红了
就红、就修 —— 并集里每一族都是对外承诺，声明了却不阻断就是假绿。

想**加承诺一个新族**（宿主推出新的 `major.minor.patch` 预发布，我们决定也支持）→ 这是一次
**手动**动作：① 在 `package.json` 的声明面并集里加一族；② 在 `compat.yml` 的矩阵里加一行（`blocking: true`）；
③ 在 [scripts/check-declaration.mjs](../scripts/check-declaration.mjs) 的 `TRACKED_LINES` 加对应目标线。
之后 CI 自动跑那一族。反过来，宿主发了新族但不加进声明面 → 那一族就不测。
矩阵**不是**宿主的发布日历。

这不算取消守卫：`swap` 内部的 `verify` 会拦「装到旧版本还报绿」。

换线前先跑 `compat-swap check`。`verify` 报「假绿」时，那一轮的测试结果不能信。
**换版会连伴随基础包一起钉**：`compat-swap.mjs swap` 对 dev 里的 `@deepseek-ai/cordis` / `schemastery` /
`cordis-plugin-loader` 按目标宿主版本 `dependencies` 的声明改钉（peer 并集不动），否则两族混装会
typecheck 报两份同名包（TS2742）。为什么这么定见 [2026-12-13-host-line-forward.md](../.agents/notes/2026-12-13-host-line-forward.md)
的「影响」与 AGENTS 活跃坑。

### 声明面单独判

`declaration` 作业只读 `package.json` 的声明区间（`engines.dsh` 与三个依赖段里的 `@deepseek-ai/dsh-*`）
+ 问 npm `TRACKED_LINES` 里每条目标线指向什么版本，判**声明还罩不罩得住每条线**。它不装任何依赖，几十秒出结果 ——
与「换到那条线上还构不构得出来」是两件事，混在一起会互相遮蔽（见 [scripts/README.md](../scripts/README.md)）。
判据：有任何一条声明罩不住任何一条目标线就是红；README 的「版本兼容」节点名的那条线由红线对齐 `TRACKED_LINE`。

声明是**窄**的：每一族的下限是**我们实测过的那一版**，写成 `>=<下限>`，**不设上限**。
- 声明面是**若干个族（`||`）的并集**（承诺几族、每族区间一律见
  [package.json](../package.json) 的 `engines.dsh`，本文不抄值、也不写族数）。
  要同时承诺多族，单区间**罩不住** —— npm 只在同一 `major.minor.patch` 的预发布之间匹配，
  所以必须显式枚举成并集。**每加一族就必须在 [compat.yml](../.github/workflows/compat.yml) 的矩阵里加一条腿，
  并在 [scripts/check-declaration.mjs](../scripts/check-declaration.mjs) 的目标线里加一条** ——
  「声明了却没验」等于假绿（2026-10-19 的教训）。
- 为什么每一族都写 `>=` 而不是 `^<下限>`：`^` 在预发布段上的语义是「同一个 `major.minor.patch` 内的预发布版本」，
  所以宿主推一个新的 alpha（补丁位不变、预发布计数变）就可能罩不住 —— 那会变成**每周都红**的巡检，
  而长期必红的任务正是「噪音掩盖真问题」。`>=` 表达的是我们真正想说的话：从这一版起，之后由使用者自担。
- 代价：不再排掉「下一个可能不兼容的大版本」。这是**有意的**取舍 —— 声明本该是一句我们验证过的话，
  而不是一个假装能预测未来的区间。
- **换版脚本必须保形**：声明面是并集时，`compat-swap` 把区间拆成族、按「元组相同」定位要换的那一族，
  **其余族原样保留**（单族区间跨元组换线仍合法；多族缺目标族报错停下，不静默新增承诺）。
  运算符与上界原样保留 —— 它曾经无条件写回 `^`，那会把这里的 `>=` 静默改回去。
  `selftest` 子命令把这些做成可执行的断言。
- **测低族要 `--only`**：并集区间会被 npm 解析成「装匹配集里最高的那族」，不临时收窄就测不到低族
  （实测：保留两族换到低族时装到的仍是最高族，`verify` 全红）。收窄后的清单是一次性测量、不提交。
两件事是耦合的：把范围写宽能省掉红，但会让「声明」变成一句没人验证过的话。
