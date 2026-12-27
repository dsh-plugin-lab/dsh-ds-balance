import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import YAML from 'yaml'

/**
 * 红线：把口头约定变成断言。
 *
 * 每条都对应一次真实事故或一次已裁决的决定；改红线等于改约定，要单独说明理由。
 */

const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as {
  name: string
  private?: boolean
  files: string[]
  dependencies: Record<string, string>
  peerDependencies: Record<string, string>
  devDependencies: Record<string, string>
  engines: { dsh: string; node: string }
  exports?: Record<string, { default?: string }>
  dsh?: {
    bundle?: { patch?: string }
    client?: { platform?: string; inject?: string[] }
  }
}

/** 去掉块注释与行注释，避免注释里的字样触发守卫。 */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

/**
 * 声明面对外承诺的宿主族 —— **唯一一处**。
 *
 * 2026-11-13 从四族收成一族：宿主的 0.2.2 rc 线删掉了本仓依赖的符号
 * `useAnchoredPosition`，旧的三条族承诺随之跑不起来 —— 承诺了却跑不了，
 * 比缩窄更不诚实。
 *
 * 2026-12-13 仍是**一族**，只是那一族从 `0.2.2-rc` 换到 `0.3.0-rc`：宿主的承诺线整体
 * 前移，而 0.2.x 上本插件本来就跑不起来（同上那条理由），所以这是**替换**、不是加族。
 *
 * 2026-12-23 加回第二族：0.4.0-alpha.1 上源码零改动、类型与全套测试实测通过，
 * 按「不破坏 → 保留旧族 + 加新族」的裁定，声明面成为两族并集。
 */
const PROMISED_FAMILIES = ['^0.3.0-rc.1', '^0.4.0-alpha.1'] as const

/**
 * 判断 `dev` 这一条 `^` / `~` 单值区间是否整体落在 `branch` 这一条单值区间里。
 *
 * 为什么在测试里自己写一小份而不是引 `semver`：`semver` 不是本仓的（直接）依赖，
 * 引传递包会让测试依赖装树的偶然结果；这里只需要 `^` / `~` 两种算子 + 预发布次序。
 * 规则与 npm semver 对齐：预发布版本只被「同 major.minor.patch 且也带预发布段」的
 * 比较子匹配（所以 `~4.2.2-alpha.3` 落在 `^4.2.0` 之外，落在 `~4.2.2-alpha.3` 之内）。
 */
type SimpleRange = { op: string; version: string }
const VERSION_PARTS = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/
function parseVersion(text: string): { core: [number, number, number]; pre: string[] } {
  const match = VERSION_PARTS.exec(text)
  if (match === null) throw new Error(`版本号读不出：${text}`)
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    pre: match[4] === undefined ? [] : match[4].split('.'),
  }
}
function comparePre(a: string[], b: string[]): number {
  if (a.length === 0 && b.length === 0) return 0
  if (a.length === 0) return 1
  if (b.length === 0) return -1
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const x = a[i]
    const y = b[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    const xn = /^\d+$/.test(x)
    const yn = /^\d+$/.test(y)
    if (xn && yn) {
      if (Number(x) !== Number(y)) return Number(x) - Number(y)
    } else if (xn !== yn) {
      return xn ? -1 : 1
    } else if (x !== y) {
      return x < y ? -1 : 1
    }
  }
  return 0
}
function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a)
  const pb = parseVersion(b)
  for (let i = 0; i < 3; i += 1) if (pa.core[i] !== pb.core[i]) return pa.core[i]! - pb.core[i]!
  return comparePre(pa.pre, pb.pre)
}
/** `^` / `~` 单值区间展开成 [lower, upper) 两个版本字符串。 */
function boundsOf(range: SimpleRange): { lower: string; upper: string } {
  const { core, pre } = parseVersion(range.version)
  const [x, y, z] = core
  const text = `${x}.${y}.${z}${pre.length === 0 ? '' : `-${pre.join('.')}`}`
  if (range.op === '~') return { lower: text, upper: `${x}.${y + 1}.0-0` }
  if (range.op === '^') {
    if (x > 0) return { lower: text, upper: `${x + 1}.0.0-0` }
    if (y > 0) return { lower: text, upper: `0.${y + 1}.0-0` }
    return { lower: text, upper: `0.0.${z + 1}-0` }
  }
  if (range.op === '' || range.op === '=') return { lower: text, upper: `${x}.${y}.${z + 1}-0` }
  throw new Error(`不认识的算子：${range.op}`)
}
function rangeCoveredBy(dev: SimpleRange, branch: SimpleRange): boolean {
  try {
    const d = boundsOf(dev)
    const b = boundsOf(branch)
    // 预发布匹配规则：dev 的下限带预发布段时，branch 的下限必须带同一元组的预发布段。
    const devPre = parseVersion(dev.version).pre
    const branchPre = parseVersion(branch.version).pre
    if (devPre.length > 0) {
      if (branchPre.length === 0) return false
      if (!dev.version.startsWith(branch.version.split('-')[0] ?? '')) return false
    }
    return compareVersions(b.lower, d.lower) <= 0 && compareVersions(d.upper, b.upper) <= 0
  } catch {
    return false
  }
}

describe('依赖分层', () => {
  it('@deepseek-ai/* 绝不进 dependencies', () => {
    const runtime = Object.keys(pkg.dependencies ?? {})
    const official = runtime.filter((name) => name.startsWith('@deepseek-ai/'))
    expect(official).toEqual([])
  })

  it('每个 @deepseek-ai/* 平台包都同时在 peer 与 dev：dsh-* 逐字相同，伴随基础包 dev 单值且被 peer 并集恰好一族满足', () => {
    // 版本相等不是洁癖：peer 与 dev 一旦漂开，本地类型检查通过的版本与
    // 声明给使用者的版本就不是同一个，红线会假绿。2026-09-20 起从「存在」升级为「相等」。
    // 例外：只做类型面依赖、不需要宿主在运行时提供的包可以只留 dev ——
    // 目前只有 @deepseek-ai/dsh-client-ui-plugin-manager（它只提供 module augmentation，
    // 且运行时关系由 dsh.client.inject 表达）。见 .agents/notes/2026-09-20-plugin-manager-dependency-kind.md。
    //
    // 有意的例外（2026-12-23，0.4 适配；Lead 裁决 A）—— 只针对非 `dsh-` 前缀的官方基础包
    // （cordis / schemastery）：peer 是跨宿主线的兼容承诺（并集）；dev 是本仓当前验证的那条线，
    // 由 `compat-swap.mjs swap` 按目标宿主版本 `dependencies` 里声明的配套区间改钉
    // （0.4 → `~4.2.2-alpha.3`、0.3 → `~4.2.1`；peer 不随 swap 动 —— 见 pinDevCompanions）。
    // pnpm 对并集总选稳定版，写并集就装不到 0.4 所需的 alpha 线；所以判据是「dev 是单值区间，
    // 且其版本被 peer 并集里恰好一族满足」，**不再要求** dev 与 peer 字面相等。
    // 宿主门那一族（`@deepseek-ai/dsh-*`）继续逐字相同。
    const peers = Object.keys(pkg.peerDependencies ?? {}).filter((name) =>
      name.startsWith('@deepseek-ai/'),
    )
    const devs = pkg.devDependencies ?? {}
    for (const name of peers) {
      expect(devs[name], `${name} 缺 devDependency，本地类型检查会挂`).toBeTruthy()
      if (name.startsWith('@deepseek-ai/dsh-')) {
        expect(devs[name], `${name} 的 peer 与 dev 版本不一致`).toBe(pkg.peerDependencies[name])
        continue
      }
      const branches = pkg.peerDependencies[name]!.split('||')
        .map((branch) => branch.trim())
        .filter((branch) => branch !== '')
      expect(branches.length, `${name} 的 peer 应是并集（跨宿主线的兼容承诺）`).toBeGreaterThan(1)
      expect(devs[name]!.includes('||'), `${name} 的 dev 应单值钉到本仓验证的线，不写并集`).toBe(
        false,
      )
      const versionOf = (range: string): { op: string; version: string } => {
        const match = /^(>=|<=|>|<|=|\^|~)?\s*(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(range)
        expect(match, `${name} 的区间形状不认识（应只含 ^ / ~ / 精确版）：${range}`).not.toBeNull()
        return { op: match?.[1] ?? '', version: match?.[2] ?? '' }
      }
      const devRange = versionOf(devs[name]!)
      expect(devRange.op === '^' || devRange.op === '~', `${name} 的 dev 应写成 ^ 或 ~ 区间`).toBe(
        true,
      )
      const hits = branches.filter((branch) => {
        const declared = versionOf(branch)
        return rangeCoveredBy(devRange, declared)
      })
      expect(hits.length, `${name} 的 dev ${devs[name]} 应被 peer 并集恰好一族满足`).toBe(1)
    }
    // 只声明在 dev 里的官方基础包（如 cordis-plugin-loader）没有 peer 并集可对齐；
    // 它同样是本仓验证的那条线，必须是单值（不写并集，否则 pnpm 会挑稳定版）。
    for (const [name, range] of Object.entries(devs)) {
      if (!name.startsWith('@deepseek-ai/') || name.startsWith('@deepseek-ai/dsh-')) continue
      if (name in (pkg.peerDependencies ?? {})) continue
      expect(range.includes('||'), `${name} 只在 dev 里，应单值钉到本仓验证的线，不写并集`).toBe(
        false,
      )
    }
  })

  it('运行时依赖只有普通 npm 库', () => {
    for (const name of Object.keys(pkg.dependencies ?? {})) {
      expect(name.startsWith('@deepseek-ai/'), `${name} 是官方包，应走 peer`).toBe(false)
    }
  })
})

describe('锁文件', () => {
  it('resolved 必须指向官方源', () => {
    // 镜像生成的锁文件会让 CI 去镜像取包（供应链隐患）。这条以前只写在 docs/PUBLISHING.md 的散文里 ——
    // 规则住在文字里就没人执行，所以 2026-09-20 落成断言（当时 balance 实测 129/131 条走
    // registry.npmmirror.com）。
    //
    // 迁到 pnpm 之后判据的**形状变了但口径没变**：pnpm-lock 把 tarball 的完整性摘要放在
    // `resolution: {integrity: …}`，不再有 `resolved: <url>` 这一层。所以这里查的是**文件里出现的
    // 每一个 http(s) URL**：pnpm 锁定的是 integrity 而非来源地址，因此只要出现地址就该是官方源，
    // 出现别处就是有人在镜像上生成过这个锁文件。
    const lock = readFileSync('pnpm-lock.yaml', 'utf8')
    const hosts = [
      ...new Set(
        [...lock.matchAll(/https?:\/\/[^\s'"<>\\)\]]+/g)].map((match) => {
          try {
            return new URL(match[0]).host
          } catch {
            return match[0]
          }
        }),
      ),
    ].filter((host) => !host.startsWith('registry.npmjs.org'))
    expect(hosts, `锁文件里出现了非官方源的地址：\n${hosts.join('\n')}`).toEqual([])
  })

  it('pnpm-lock.yaml 是唯一的锁文件', () => {
    // 跨仓判据：全族只有 pnpm 一条路。两份锁文件同时存在时，CI 装的那棵与本机装的那棵可以不是同一棵，
    // 而「装出来能跑」不会报错 —— 那正是要在这里拦的情况。
    //
    // ⚠️ 这里刻意**拼出**那个名字而不是写进 package.json / .gitignore 的替换表里：本文件刚被一次
    // 批量改名扫过（package-lock.json → pnpm-lock.yaml），把它写成字面量的话，这条断言会被改成
    // 「pnpm-lock.yaml 不该存在」而永远红 —— 一个自我否定的守卫比没有守卫更坏。
    const npmLock = ['package', 'lock.json'].join('-')
    expect(existsSync(npmLock), `${npmLock} 与 pnpm-lock.yaml 不能共存`).toBe(false)
    expect(existsSync('pnpm-lock.yaml'), 'pnpm-lock.yaml 必须入库').toBe(true)
  })
})

describe('插件清单', () => {
  it('声明宿主兼容范围', () => {
    expect(typeof pkg.engines?.dsh).toBe('string')
    expect(typeof pkg.engines?.node).toBe('string')
  })

  it('客户端入口是 exports["./client"]', () => {
    expect(pkg.exports?.['./client']?.default).toBe('./lib/client.js')
    expect(pkg.dsh?.client?.platform).toBe('web')
  })

  it('dsh.client.inject 只列真实客户端图行', () => {
    const inject: string[] = pkg.dsh?.client?.inject ?? []
    // 这两个是 staticLinked 平台模块，列进去会被运行期静默跳过。
    expect(inject).not.toContain('@deepseek-ai/dsh-client-ui-slots')
    expect(inject).not.toContain('@deepseek-ai/dsh-client-ui-primitives')
  })

  it('发布产物含 bundle 清单要用的文件', () => {
    expect(pkg.files).toContain('lib')
    expect(pkg.files).toContain('cordis.patch.yml')
    expect(pkg.files).toContain('LICENSE')
  })

  it('dsh.bundle 的有无必须与 private 一致（否则被 dsh plugin 回填成双挂载）', () => {
    // 声明了它的已装包会被写回 profile 的 dsh.profile.bundles，与 patch 层的 insert 行
    // 形成双挂载 —— bundles 只在启动时读，所以下次重启才炸。
    // 所以这条不变量跟着 private 走：开发期（private）不许有，发布态必须有。
    // 两态各自的完整断言在 scripts/check-release.mjs 里。
    if (pkg.private === true) {
      expect(pkg.dsh?.bundle).toBeUndefined()
      return
    }
    expect(pkg.dsh?.bundle?.patch).toBe('./cordis.patch.yml')
  })
})

/**
 * 发布流程。
 *
 * 顺序是**死**的：先 bump 并提交 → 需要截图就先拍 → 最后发布。
 * 为什么：界面上的版本 tag 是**截图的判废项**，而它显示的就是 `package.json` 里那个号。
 * 只要发布流程自己 bump，工作树就永远停在「上一个已发布版本」，截图必然拍出旧号。
 * 界面出的错比 CI 出的错贵 —— 所以要红在测试里，而不是红在门面图上。
 */
describe('发布流程', () => {
  /**
   * 判据：**发布链是共享的**，本仓的 `release.yml` 只是薄壳（组织判据 `release-caller-intact`）。
   *
   * 为什么行为断言搬走了：两个入口、tag 形状、草稿的读与删、守卫基线排除、事件守卫、不改版本号 ——
   * 这些判的本来是**真正执行的那份文件**。薄壳里没有那些步骤，同样的断言留在这里就变成
   * 「因为没有东西可读所以绿」，比红更坏。它们现在在组织仓的 `scripts/lib/release-flow.mjs`，
   * 由 `check-criteria.mjs` 对着 `release-publish.yml` 核。
   *
   * 这里只判薄壳自己必须保住的东西：那次调用，以及 npm 认的两个字面量。
   */
  const source = () => readFileSync('.github/workflows/release.yml', 'utf8')

  it('调用组织仓的共享发布链，而不是自带一份副本', () => {
    expect(source(), '没有调用共享发布链').toContain(
      'uses: dsh-plugin-lab/.github/.github/workflows/release-publish.yml@',
    )
  })

  it('保住 npm 认的那三个字面量：文件名、id-token、environment 名', () => {
    // 三者任一不符，registry 都只回一个 404，且不说原因 —— 实测三次：TP 不存在、文件名差、
    // 环境名差，报的是同一句话。所以它们必须被钉住，不能靠改的时候记得。
    const workflow = source()
    expect(workflow, '没有为被调用的 job 转发 id-token').toMatch(/id-token:\s*write/)
    expect(workflow, 'environment 名必须与 npm 上的 Trusted Publisher 逐字一致').toMatch(
      /environment:\s*release\b/,
    )
    expect(workflow, '两个入口必须留在本仓，否则这个 workflow 永远不会被触发').toMatch(
      /workflow_dispatch:/,
    )
    expect(workflow, '没有 tag 触发入口').toMatch(/tags:\s*\n\s*-\s*'v\[0-9\]\*'/)
  })

  it('薄壳自己也不得改写版本号', () => {
    const writes = source()
      .split('\n')
      .filter((line) => !/^\s*#/.test(line))
      .filter((line) => /(npm|pnpm)\s+version\b|npm\s+pkg\s+set\b/.test(line))
    expect(writes, '发布流程里出现了会改版本的命令').toEqual([])
  })

  it('上面三条有牙齿（自带整份副本、写死环境名之外的写法必须不满足）', () => {
    const localCopy = 'name: Release\non:\n  push:\n    tags:\n      - "v[0-9]*"\n'
    expect(localCopy).not.toContain('release-publish.yml@')
    expect('      environment: github-release\n').not.toMatch(/environment:\s*release\b/)
    expect('      - run: npm version patch\n').toMatch(/(npm|pnpm)\s+version\b/)
  })
})

/**
 * 插件展示元数据（插件页上的标题与描述）。
 *
 * 宿主**直读**包内的 `locale/*.json` 与 `package.json`，我们的代码一个字节都不读它 ——
 * 所以这两份文件坏了不会有任何编译期或运行期信号，宿主只会**静默回落**成包名与
 * `package.json` 的 `description`。发布面的覆盖（`exports` / `files`）由
 * `scripts/check-release.mjs` 守；这里守两份语言文件之间、以及门面与它们之间的一致性。
 * 规则与回落链见 locale/AGENTS.md。
 */
/**
 * workflow 文件必须是合法 YAML（重复键、缩进、结构错都在解析这一步现形）。
 *
 * 2026-11-13：把兼容巡检矩阵从三族收窄成单族时，只删掉了那两条 `- line:` 腿，
 * 三行 `blocking:` 留在了同一个映射里。GitHub 的解析器拒绝重复键，于是整份 workflow
 * **秒退、零个 job**，`gh run view` 连步骤都拿不到，在 `gh run list` 里它的名字还退化成路径。
 * 而 `pnpm run check` / typecheck / 测试都不看 `.github/`，本地一路绿 —— 缺陷只以「红」出现，
 * 没有任何指向原因的信号。
 */
describe('workflow 文件必须是合法 YAML', () => {
  const dir = '.github/workflows'
  const names = existsSync(dir) ? readdirSync(dir).filter((name) => /\.ya?ml$/.test(name)) : []

  it('扫描器真的看到了 workflow 文件', () => {
    expect(names.length).toBeGreaterThan(0)
  })

  it.each(names)('%s 能被解析，且没有重复键', (name) => {
    // yaml 默认就把重复键当错误。**别传 `uniqueKeys: false`** ——
    // 那正好关掉本条唯一要看的东西。
    expect(() => YAML.parse(readFileSync(`${dir}/${name}`, 'utf8'))).not.toThrow()
  })

  it('上面那条检测器有牙齿（反向控制）', () => {
    expect(() => YAML.parse('jobs:\n  a:\n    b: 1\n    b: 2\n')).toThrow(/unique/)
  })
})

describe('插件展示元数据', () => {
  /** 一份语言文件的 `meta`。断言失败要好读，所以这里不吞异常。 */
  const meta = (file: string): { title?: unknown; description?: unknown } =>
    (JSON.parse(readFileSync(file, 'utf8')) as { meta: { title?: unknown; description?: unknown } })
      .meta

  it('中英两份的键集逐字相同，且只有 title / description', () => {
    // 少一个字段只会在那种语言下露出另一种语言（宿主逐字段回落），界面上不报错；
    // 字段名拼错（titel）等于没写，同样只在界面上静默降级。
    const en = meta('locale/en.json')
    const zh = meta('locale/zh.json')
    expect(Object.keys(en).sort()).toEqual(['description', 'title'])
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort())
    for (const [file, fields] of [
      ['locale/en.json', en],
      ['locale/zh.json', zh],
    ] as const) {
      for (const [field, value] of Object.entries(fields)) {
        expect(typeof value, `${file} 的 meta.${field} 必须是字符串`).toBe('string')
        expect((value as string).trim(), `${file} 的 meta.${field} 不允许为空`).not.toBe('')
      }
    }
  })

  it('门面点名的插件显示名与 locale 的标题逐字一致', () => {
    // 门面按名字喊这个插件（「点进 DeepSeek 余额 的详情页」），而那个名字的真源在这两份 JSON 里。
    // 改名要同批改门面，否则安装者照 README 找不到那一格 —— 与「含版本的那一行必须与
    // package.json 同行」是同一类判据。
    const zh = meta('locale/zh.json').title
    const en = meta('locale/en.json').title
    expect(typeof zh === 'string' && zh !== '', 'locale/zh.json 的 meta.title 不是非空字符串').toBe(
      true,
    )
    expect(typeof en === 'string' && en !== '', 'locale/en.json 的 meta.title 不是非空字符串').toBe(
      true,
    )
    expect(readFileSync('README_zh.md', 'utf8')).toContain(zh as string)
    expect(readFileSync('README.md', 'utf8')).toContain(en as string)
  })
})

describe('构建链守卫', () => {
  it('不存在与 lib/client.js 抢路径的源码', () => {
    expect(existsSync('src/client.ts')).toBe(false)
    expect(existsSync('src/client.tsx')).toBe(false)
  })

  const buildScript = readFileSync('scripts/build-client.mjs', 'utf8')

  it('CSS Modules 必须显式开 local-css（否则类名全是 undefined）', () => {
    expect(buildScript).toContain("'.css': 'local-css'")
  })

  it('样式必须内联回 factory（DSH 不加载 lib/client.css）', () => {
    expect(buildScript).toContain('data-plugin-css')
    expect(buildScript).toContain('__DSB_STYLE_INJECTION__')
  })

  it('信封 id 必须从 package.json 的 name 读（不手抄包名）', () => {
    expect(buildScript).toContain("readFileSync('package.json'")
    expect(buildScript).toMatch(/const BUNDLE_ID = .*\.name/)
  })
})

describe('宿主半边写法', () => {
  const entry = stripComments(readFileSync('src/index.ts', 'utf8'))

  it('不许用 ctx.get 取服务（绕过 inject 门禁，跨挂载位置不可靠）', () => {
    expect(entry).not.toMatch(/ctx\.get\(/)
  })

  it('inject 里列出 credentials（凭据继承官方）', () => {
    expect(entry).toMatch(/inject = \[[^\]]*'credentials'/)
  })
})

describe('类型检查开关', () => {
  const tsconfig = JSON.parse(stripComments(readFileSync('tsconfig.json', 'utf8'))) as {
    compilerOptions?: Record<string, unknown>
  }

  it('四个「通用 lint 那一档」的开关都在', () => {
    // 它们是「类型与死代码」这一档的守卫（与 ESLint 的分工见 2026-09-27-adopt-eslint-prettier.md）：
    // 缺任何一个，覆盖面就不再成立。
    const flags = [
      'noUnusedLocals',
      'noUnusedParameters',
      'noImplicitReturns',
      'noFallthroughCasesInSwitch',
    ]
    for (const flag of flags) {
      expect(tsconfig.compilerOptions?.[flag], flag).toBe(true)
    }
  })
})

describe('文档不抄实测值', () => {
  /**
   * 记录类：写的就是当时的事实，**故意**带着会漂的值，所以不在约束范围内。
   * 判据是「它写的是此刻还是当时」—— 被当现状读的才算活文档；层的登记表在 docs/README.md。
   */
  const RECORDS = [
    /^\.agents\/notes\//,
    /^docs\/postmortem\//,
    // `UI-HANDOFF.md` 曾在这张表里（当「依据」冻结），本轮改归**活文档** ——
    // 它写的是当前界面契约（处境表 / 通道映射 / 来源标签规则 / mock 覆盖），
    // 必须与代码一致。层的登记表也同步改了，见 docs/README.md。
    // 于是「不写会漂的值」这条红线现在**也管它**。
    //
    // 原先这里还有 `/^docs\/recon-/` 与
    // `/^docs\/(model-integration-assessment|backend-architecture-review)\.md$/` 两条 ——
    // 那三份（勘察 / 评估 / 审查）已移入 `.agents/notes/` 作**依据类**，
    // 被上面第一条前缀正则接住，所以删掉这两条。**不是放宽**：豁免面没变，
    // 只是跟着文件换了路径。
  ]

  /** 门面双件：装之前必须看得见兼容范围，所以允许留值 —— 但必须与真源同行。 */
  const FACADE = ['README.md', 'README_zh.md']

  /** 真源。留值的那一行必须自己写出处。 */
  const HOME = 'package.json'

  /**
   * 会漂的宿主版本字面量。
   * 形状跟着宿主主版本走：宿主换主版本号时下面那条「守卫跟着宿主线走」会红，来改这里。
   */
  const HOST_VERSION = /\b0\.\d+\.\d+(?:-[a-z]+\.\d+)?\b/g

  /** 仓库里会被当文档读的 markdown；跳过依赖、产物与版本库目录。 */
  function liveDocs(dir = '.'): string[] {
    const found: string[] = []
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = dir === '.' ? entry.name : `${dir}/${entry.name}`
      if (entry.isDirectory()) {
        if (['node_modules', 'lib', '.git'].includes(entry.name)) continue
        found.push(...liveDocs(path))
        continue
      }
      if (!entry.name.endsWith('.md')) continue
      if (RECORDS.some((pattern) => pattern.test(path))) continue
      found.push(path)
    }
    return found
  }

  it('活文档里不写会漂的宿主版本；门面要留就得与真源同行', () => {
    const files = [
      ...liveDocs(),
      ...readdirSync('.github/workflows').map((name) => `.github/workflows/${name}`),
    ]
    // 扫不到文件说明walk的路径规则坏了，先红这个，别让它静默变成一条永不触发的守卫。
    expect(files.length).toBeGreaterThan(10)

    for (const file of files) {
      const isWorkflow = file.startsWith('.github/workflows/')
      const lines = readFileSync(file, 'utf8').split('\n')
      lines.forEach((line, index) => {
        // workflow 里只扫**注释行**：那里的文字是给人读的用法说明（会漂、该指真源）。
        // 非注释行是**机器消费的输入** —— 矩阵值、步骤名、run 命令 —— 与 package.json 同一类
        // （声明面本身就是真源，它当然含版本号）。本仓确实需要一处：compat.yml 的矩阵用
        // **版本前缀**定位一个没有 dist-tag 的族，那是配置而非散文。
        if (isWorkflow && !line.trimStart().startsWith('#')) return
        for (const value of line.match(HOST_VERSION) ?? []) {
          if (FACADE.includes(file) && line.includes(HOME)) continue
          throw new Error(
            `${file}:${index + 1} 抄了会漂的宿主版本 ${value}` +
              ` —— 改成指向 ${HOME} 的指针，或现查 node scripts/compat-swap.mjs check`,
          )
        }
      })
    }
  })

  it('守卫跟着宿主线走：宿主换主版本号时这条会红，来改 HOST_VERSION', () => {
    // 形状是「可选运算符 + 0.」：声明面统一写成 `>=<线起点>`（如 `>=0.2.0-rc.1`），
    // 所以这里必须收 >。改回 [~^]? 会让这条在 >= 上必红。
    expect(pkg.engines?.dsh, '宿主已不在 0.x 线上，HOST_VERSION 的形状要跟着改').toMatch(
      /^[~^>]*=?0\./,
    )
  })

  it('README 让用户装的那条线，必须与 TRACKED_LINE 同名', () => {
    // 这两处漂开过一次（README 指 `@alpha` 而声明线已经换掉），
    // 而漂开的后果是用户照着 README 装到一个**落在声明范围之外**的宿主 —— 不报错、只是不支持。
    // 判据只比「线名」：README 那条命令是本仓唯一告诉用户去哪儿装的地方。
    //
    // **从脚本源码里读那个常量，不 import**：`scripts/` 是 `.mjs`、没有类型声明，
    // 而 tsconfig 的测试项目要求类型完整（同 compat-swap.test.ts 走进程调用而非 import 的原因）。
    // 读不到就报错，不会静默放过。
    const tracked = /export const TRACKED_LINE = '([a-z]+)'/.exec(
      readFileSync('scripts/check-declaration.mjs', 'utf8'),
    )?.[1]
    expect(tracked, 'scripts/check-declaration.mjs 里读不出 TRACKED_LINE').toBeDefined()

    const readmes = ['README.md', 'README_zh.md'].map((file) => readFileSync(file, 'utf8'))
    let seen = 0
    for (const text of readmes) {
      for (const match of text.matchAll(/npm install -g @deepseek-ai\/dsh@([a-z]+)/g)) {
        seen += 1
        expect(match[1], `README 让用户装 @${match[1]}，而 TRACKED_LINE 是 ${tracked}`).toBe(
          tracked,
        )
      }
    }
    // 反向控制：README 里必须真的有这条命令（否则上面是空转的假绿）。
    expect(seen, 'README 里 `npm install -g @deepseek-ai/dsh@<线>` 的出现次数').toBeGreaterThan(1)
  })
})

/** src/ 下的全部 TypeScript 源文件。 */
function sourceFiles(dir = 'src'): string[] {
  const found: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = `${dir}/${entry.name}`
    if (entry.isDirectory()) {
      found.push(...sourceFiles(path))
      continue
    }
    if (/\.tsx?$/.test(entry.name)) found.push(path)
  }
  return found
}

/**
 * 读一个源文件里 export const <name> = '<字面量>' 的值。
 * 拿不到就抛 —— 悄悄返回空串会让下面的对账静默变成「两个空串相等」。
 */
function exportedLiteral(file: string, name: string): string {
  const match = new RegExp(`export const ${name} = '([^']*)'`).exec(readFileSync(file, 'utf8'))
  expect(match, `${file} 里找不到 export const ${name}`).not.toBeNull()
  return match?.[1] ?? ''
}

/**
 * 设置接缝（0.1.7 迁移）。
 *
 * 这几条守的是同一件事：**接缝换了名字与语义**（旧作用域服务 → configForms、
 * 设置命名空间 ds-balance → dsh-ds-balance）。
 * 它们的共同症状是**静默失效** —— cordis 的 inject 是激活门禁，少一个服务名
 * apply 根本不执行，界面上什么都不报。
 *
 * 配置卡片的落点**往返过一次**（bundle 槽 → row 槽 → bundle 槽）；理由与判据见
 * .agents/notes/2026-09-22-config-entry-back-to-bundle-config.md。
 * 所以下面守的不是「哪个槽名」，而是**两条今天同串、却各管一件事的 id**。
 */
describe('设置接缝', () => {
  const hostEntryId = exportedLiteral('src/config.ts', 'ENTRY_ID')
  const clientEntryId = exportedLiteral('src/client/index.tsx', 'ENTRY_ID')

  it('两半体的 ENTRY_ID 字面量逐字相等，且等于包名', () => {
    // 两半不许值导入（src/AGENTS.md），所以它是故意抄的两份；这条就是那份抄写的对账表。
    // 0.1.7 起它同时是设置命名空间：客户端按它取表单，宿主半边按它写设置。
    expect(clientEntryId).toBe(hostEntryId)
    expect(hostEntryId).toBe(pkg.name)
  })

  it('左下角条目的 slot id 两半体一致，且与 ENTRY_ID 不同', () => {
    // 它是 UI 身份标识，不是命名空间；一旦被顺手改成 ENTRY_ID，那一条目的 key 就换了。
    const host = exportedLiteral('src/config.ts', 'SIDEBAR_ENTRY_ID')
    const client = exportedLiteral('src/client/index.tsx', 'SIDEBAR_ENTRY_ID')
    expect(client).toBe(host)
    expect(client).not.toBe(hostEntryId)
  })

  it('BUNDLE_CONFIG_KEY 字面量逐字等于 package.json 的 name（槽 key 取包名）', () => {
    // 宿主按包名索引这一格（slot-contract 对该槽的说明 + config-ledger.ts 的
    // keysOf('plugins.bundle.config') + PluginManagerPage.tsx 的
    // configured={ledger.bundles.has(openPkg.name)}）。
    // 客户端把它写成字面量（产物里要能照字面找到这个键，见 artifacts.test.ts；
    // 浏览器半体不 import package.json），所以真源对账在这里做。
    //
    // **与 ENTRY_ID 是两个概念**：槽 key 取包名、ctx.configForms.get() 取 Loader
    // 条目 id，两者今天同串。漂开的表现是「卡片在、表单永远只读」，不报错。
    const match = /export const BUNDLE_CONFIG_KEY = '([^']*)'/.exec(
      readFileSync('src/client/index.tsx', 'utf8'),
    )
    expect(match, 'src/client/index.tsx 里找不到 export const BUNDLE_CONFIG_KEY').not.toBeNull()
    expect(match?.[1]).toBe(pkg.name)
    // 今天它还等于 ENTRY_ID（设置命名空间）—— 这是约定，不是宿主要求；两条都钉住。
    expect(match?.[1]).toBe(clientEntryId)
  })

  it('卡片注册项用的就是 CONFIG_SLOT 与 BUNDLE_CONFIG_KEY', () => {
    // 产物级的断言只能看到「这串键在不在」（esbuild 把键落成具名常量），
    // 所以「注册项真的用了它们」在这里对账。
    expect(readFileSync('src/client/index.tsx', 'utf8')).toContain(
      '{ name: CONFIG_SLOT, key: BUNDLE_CONFIG_KEY, locale: NS }',
    )
  })

  it('configForms.get() 的实参是 ENTRY_ID（设置命名空间，不是槽 key）', () => {
    // 宿主 formFor 只认 describe 镜像里存在的设置命名空间（PluginManagerPage.tsx 的
    // `if (!configurations?.some(view => view.ns === id)) return undefined`），
    // 传成槽 key 就是「拿不到 form」—— 两者今天同串，靠这条钉住它用的是哪个常量。
    expect(readFileSync('src/client/index.tsx', 'utf8')).toContain(
      'configForms.get<Record<string, unknown>>(ENTRY_ID)',
    )
  })

  it('能力探测盯 configForms 服务，不再盯槽名', () => {
    // 旧的探测盯槽名，而 plugins.bundle.config 在 0.1.6 与 0.1.7 都存在、且两版渲染它
    // 都不传 form ⇒ 那条信号恒为真，等于一个说谎的探测。现在 markDeclared 必须挂在
    // 那次 inject 的回调里 —— 位置写错就等于把探测退回旧语义。
    const entry = readFileSync('src/client/index.tsx', 'utf8')
    const injectAt = entry.indexOf("ctx.inject(['configForms']")
    const markAt = entry.indexOf('configSlotProbe.markDeclared()')
    expect(injectAt, "src/client/index.tsx 里找不到 ctx.inject(['configForms'])").toBeGreaterThan(
      -1,
    )
    expect(markAt, '探测没有挂在 configForms 服务到位的那一刻').toBeGreaterThan(injectAt)
  })

  it('loader/volatile-update 的事件声明在位', () => {
    // 不引它，ctx.on 拿不到那个事件键（TS2345）；而运行时它表达的是「配置变了」这件事，
    // 少了它调度就再也不会按新频率重排。
    expect(readFileSync('src/index.ts', 'utf8')).toContain(
      "import type {} from '@deepseek-ai/cordis-plugin-loader'",
    )
  })

  it('源码里不再出现宿主已删的旧接缝', () => {
    // 表里**只放真的被删掉的东西**。上一轮把 'plugins.bundle.config' 也列了进来，
    // 那是误分类：它在 0.1.6 与 0.1.7 都活着（宿主 slot-contract.ts 两个槽都在），
    // 而且本轮卡片正落回那一格 —— 留着这一条会与 CONFIG_SLOT 的断言互相打架。
    const files = sourceFiles()
    expect(files.length).toBeGreaterThan(10)
    const offenders: string[] = []
    for (const file of files) {
      const body = stripComments(readFileSync(file, 'utf8'))
      for (const token of [
        'settingsScope',
        'SettingsScope',
        'ctx.settings.register',
        'installSection',
      ]) {
        if (body.includes(token)) offenders.push(`${file} → ${token}`)
      }
    }
    expect(offenders, `这些文件还在用 0.1.7 已删的接缝：\n${offenders.join('\n')}`).toEqual([])
  })

  it('每个 @deepseek-ai/dsh-* 区间与 engines.dsh 逐字相同', () => {
    // 契约是「engines.dsh 与所有 dsh-* 同形状」：不一致时使用者按我们给的区间装不出可用的宿主。
    // 形状也算 —— 一条写成 ^、另一条写成 >= 就是漂。
    const ranges = new Set<string>()
    for (const field of ['dependencies', 'devDependencies', 'peerDependencies'] as const) {
      for (const [name, range] of Object.entries(pkg[field] ?? {})) {
        if (name.startsWith('@deepseek-ai/dsh-')) ranges.add(range as string)
      }
    }
    expect([...ranges]).toEqual([pkg.engines?.dsh])
  })

  it('engines.dsh 的族与 PROMISED_FAMILIES 一致，增删一族等于改对外承诺', () => {
    // 原先这条断言的是「承诺四族 + 稳住 0.1.7」，读的是**已提交**的声明
    // （`git show HEAD:package.json`，因为 compat 巡检的 `swap --only` 会把工作区
    // 临时收窄成单族去测低族，判工作区会把测量误报成「声明面缩窄」）。
    //
    // 那组断言的问题在于：它把「几族」写成了字面量，于是**每当声明面真的需要变**，
    // 改的必是断言本身 —— 而一条「因为改了实现所以必须改」的判据，判不出
    // 「这是不是有意的」。改成对着 `PROMISED_FAMILIES` 逐项比：族清单只写一处，
    // 增删一族当场红，逼人回来确认。
    const committed = (() => {
      try {
        const r = spawnSync('git', ['show', 'HEAD:package.json'], { encoding: 'utf8' })
        if (r.status !== 0 || typeof r.stdout !== 'string') return undefined
        return JSON.parse(r.stdout) as { engines?: { dsh?: string } }
      } catch {
        return undefined
      }
    })()
    if (committed === undefined) return
    const engine = committed.engines?.dsh ?? ''
    const families = engine
      .split('||')
      .map((branch) => branch.trim())
      .filter((branch) => branch !== '')
    expect(families, `已提交的 engines.dsh 与 PROMISED_FAMILIES 不一致：${engine}`).toEqual([
      ...PROMISED_FAMILIES,
    ])
  })
})

describe('UI 约定', () => {
  it('侧栏底部按钮不写 aria-haspopup（邻居的 DOM 遍历会先命中我们）', () => {
    const files = ['src/client/sidebar/SidebarBalance.tsx', 'src/client/sidebar/BalancePopover.tsx']
    for (const file of files) {
      expect(stripComments(readFileSync(file, 'utf8'))).not.toContain('aria-haspopup')
    }
  })
})

/** 一条扁平化后的 CSS 规则：逗号分隔的选择器 + 按源码顺序的声明。 */
interface CssRule {
  selectors: string[]
  declarations: [property: string, value: string][]
}

/**
 * 把一张样式表摊平成规则。
 *
 * **与宿主那份同形、故意不合并**：判据是上游的，抄形状不抄文件（宿主
 * `ui-theme/tests/stylesheet-scan.ts` 的 `parseRules`）。不处理嵌套 —— 本仓的
 * `@supports` 块里是单层规则，外层会作为「无声明的前奏」被跳过。
 * @param css - 样式表文本。
 * @returns 每条规则一项，按源码顺序。
 */
function parseCssRules(css: string): CssRule[] {
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, ' ')
  const rules: CssRule[] = []
  for (const [, selector = '', body = ''] of withoutComments.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const declarations = body
      .split(';')
      .map((part) => part.trim())
      .filter((part) => part.includes(':'))
      .map((part): [string, string] => {
        const colon = part.indexOf(':')
        return [part.slice(0, colon).trim(), part.slice(colon + 1).trim()]
      })
    rules.push({ selectors: selector.split(',').map((part) => part.trim()), declarations })
  }
  return rules
}

/** 高程式表面的投影 token（宿主那句 ELEVATED_SHADOW 的等价物）。 */
const ELEVATED_SHADOW = /--dsw-(?:shadow-lv|elevation-)/

/**
 * 画了菜单填充、却没在同一条规则里配 backdrop-filter 的那些规则。
 *
 * 判据与宿主 `ui-theme/tests/elevation-styles.client.spec.ts` 的
 * `translucentMenusWithoutBackdrop()` **逐条同形**（那条也是本仓要复刻的东西）。
 * @param css - 样式表文本。
 * @returns 违规规则的选择器。
 */
function translucentMenusWithoutBackdrop(css: string): string[] {
  return parseCssRules(css)
    .filter((rule) =>
      rule.declarations.some(
        ([property, value]) =>
          (property === 'background' || property === 'background-color') &&
          value === 'var(--dsw-specific-menu)',
      ),
    )
    .filter(
      (rule) =>
        rule.declarations.some(
          ([property, value]) => property === 'box-shadow' && ELEVATED_SHADOW.test(value),
        ) || rule.selectors.some((selector) => /::(?:before|after)$/.test(selector)),
    )
    .filter(
      (rule) =>
        !rule.declarations.some(
          ([property, value]) =>
            property === 'backdrop-filter' && value === 'var(--dsw-menu-backdrop-filter)',
        ),
    )
    .map((rule) => rule.selectors.join(', '))
}

/**
 * 圆环的几何口径。
 *
 * 断言**从源码文本里读常量**、不从被测模块 import：`tsconfig.test.json` 把 `src/client` 排除在外
 * （它由客户端那份 tsconfig 管），import 进来会把整个浏览器半边拖进测试项目的类型检查。
 */
describe('圆环几何', () => {
  const ring = readFileSync('src/client/sidebar/PercentRing.tsx', 'utf8')
  const ringCss = readFileSync('src/client/sidebar/PercentRing.module.css', 'utf8')
  /** 读一个 `const <name> = <字面量>` 的数字值。 */
  const numberOf = (name: string): number => {
    const match = new RegExp(`const ${name} = ([0-9.]+)\\b`).exec(ring)
    expect(match, `PercentRing.tsx 里找不到 const ${name} = <数字>`).not.toBeNull()
    return Number(match?.[1])
  }

  it('网格与笔画等于官方图标的那两条（viewBox 16 / ICON_REGULAR_STROKE = 1）', () => {
    // 口径的出处是宿主源码，不是我们自己定的数：
    // ui-primitives/src/icons/index.tsx 的 ICON_REGULAR_STROKE = 1，
    // 且每个 Icon*Artwork 都写 viewBox="0 0 16 16"。官方改网格时这条会红 —— 那正是要的。
    expect(numberOf('VIEW'), 'viewBox 边长').toBe(16)
    expect(numberOf('STROKE'), '笔画（viewBox 单位）').toBe(1)
  })

  it('环在网格里的比例与官方 ContextMeter 同构，外径落在字形跨度里', () => {
    // 官方那套（宿主 ui-conversation/.../ContextMeter.tsx）：viewBox 14、RADIUS 5.5、
    // stroke 2 ⇒ 半径 = 边长/2 − 圆留白 − 笔画/2 = 7 − 0.5 − 1 = 5.5，墨迹外径 13 落在 14 的格里。
    // 本仓换到 16 的官方图标网格后必须**用同一个公式**，否则「同网格」只是嘴上说说：
    // 漏掉 − 笔画/2 那一项，墨迹就会比邻居的框粗出去一圈（这条断言就是为它写的）。
    const view = numberOf('VIEW')
    const stroke = numberOf('STROKE')
    const inset = numberOf('RING_INSET')
    const radius = view / 2 - inset - stroke / 2
    expect(radius, '半径（VIEW / 2 − RING_INSET − STROKE / 2）').toBe(6.5)
    const diameter = 2 * radius + stroke
    expect(diameter, '墨迹外径').toBe(14)
    expect(diameter).toBeGreaterThanOrEqual(12)
    expect(diameter).toBeLessThanOrEqual(13.75 + 1)
    // 四周留白必须为正：撑满整格就是旧写法那个「比邻居大一圈」。
    expect(inset).toBeGreaterThan(0)
    // 交叉校验官方那一侧的形状：同一个公式代进它的数应当得到 5.5。
    expect(14 / 2 - 0.5 - 2 / 2).toBe(5.5)
  })

  it('两条 stroke-width 都是 STROKE，叉号与环同宽', () => {
    // svg 上的 stroke-width 由 CSS 写（组件里没有 strokeWidth 属性），所以这两条常量之外
    // 还有一份真源 —— 靠这条对账：漏改一处就是「环 1px、叉号 1.5px」或反过来。
    // 中心记号两个取值共用 `css.marker` 一条规则，所以条数仍是 3（track / fill / marker）。
    const stroke = numberOf('STROKE')
    const widths = [...ringCss.matchAll(/stroke-width: ([0-9.]+);/g)].map((match) =>
      Number(match[1]),
    )
    expect(widths.length, 'PercentRing.module.css 里的 stroke-width 条数').toBe(3)
    for (const width of widths) expect(width).toBe(stroke)
  })

  /**
   * 中心记号的半臂长：**求值源码里那条表达式**，而不是读一个数字字面量。
   *
   * 为什么必须求值：`MARK_ARM` 是 `INNER_RADIUS / 2 / Math.SQRT2` 这种派生表达式，
   * 现有的 `numberOf()` 只认 `const X = <数字>`，读不到它 —— 于是表达式写错了也没有任何信号。
   * 这个坑真实发生过：注释写着「取内径 50% 作对角线」，表达式却写成 `(2 * RADIUS - STROKE) / 2 / √2`
   * （= **内径** / 2 / √2，正是注释里那条错公式），算出 4.2426 而不是 2.1213，
   * 于是叉号端点顶到环内壁，「约内径一半」变成「占满内圆」，漂了整整 2 倍且无人发现。
   *
   * 实现方式：把表达式原文交给 `Function` 求值，喂进从源码读出的真实常量。
   * 表达式里出现的标识符必须先声明，所以下面按依赖顺序逐个解析。
   */
  const evaluate = (expression: string, scope: Record<string, number>): number => {
    const names = Object.keys(scope)
    const values = names.map((name) => scope[name])
    // 表达式只该用到我们喂进去的名字与全局 Math；`Function` 比 eval 少一层作用域污染。
    return (Function(...names, `return (${expression})`) as (...args: number[]) => number)(
      ...values,
    )
  }

  /** 读 `const <name> = <表达式到行尾>` 的表达式原文。 */
  const expressionOf = (name: string): string => {
    const match = new RegExp(`const ${name} = (.+)$`, 'm').exec(ring)
    expect(match, `PercentRing.tsx 里找不到 const ${name} = <表达式>`).not.toBeNull()
    return (match?.[1] ?? '').replace(/\/\/.*$/, '').trim()
  }

  /** 按依赖顺序求值几何常量；`numberOf` 只认字面量，这里连表达式一起认。 */
  const geometry = (): {
    view: number
    stroke: number
    inset: number
    radius: number
    innerRadius: number
    markArm: number
  } => {
    const view = numberOf('VIEW')
    const stroke = numberOf('STROKE')
    const inset = numberOf('RING_INSET')
    const scope: Record<string, number> = { VIEW: view, STROKE: stroke, RING_INSET: inset }
    for (const name of ['RADIUS', 'CENTER', 'CIRCUMFERENCE', 'INNER_RADIUS', 'MARK_ARM']) {
      scope[name] = evaluate(expressionOf(name), scope)
    }
    return {
      view,
      stroke,
      inset,
      radius: scope.RADIUS,
      innerRadius: scope.INNER_RADIUS,
      markArm: scope.MARK_ARM,
    }
  }

  it('记号半臂落在「内径 50% 作对角线」上，且实现与注释同源（防 2 倍漂移）', () => {
    const { innerRadius, markArm } = geometry()
    // 内径 = 2 × 内半径；整条对角线取它的 50%，于是半臂 = 对角线 / 2 / √2。
    const innerDiameter = innerRadius * 2
    const armFromHalfDiagonal = (innerDiameter * 0.5) / 2 / Math.SQRT2
    expect(markArm, 'MARK_ARM 与「内径 50% 作对角线」的口径').toBeCloseTo(armFromHalfDiagonal, 10)
    // 钉住绝对值：这条就是当年漂掉的那个数（写成 4.2426 时它会红）。
    expect(markArm).toBeCloseTo(2.1213, 4)
    // 端点必须留在环内：叉的端点半径是 arm×√2，＋ 的是 arm，两者都小于内半径。
    expect(markArm * Math.SQRT2).toBeLessThan(innerRadius)
    expect(markArm).toBeLessThan(innerRadius)
    // 反向控制：当年那条错公式（内径 / 2 / √2）必须**不**等于现在这个值，
    // 否则这条断言在实现退回旧写法时仍会通过。
    const wrongFormula = innerDiameter / 2 / Math.SQRT2
    expect(markArm).not.toBeCloseTo(wrongFormula, 6)
  })

  it('叉与＋取自同一个常量、共用同一条 CSS 规则（两者同大）', () => {
    // 「两者同大」的唯一实现方式：只有一个半臂常量，两个记号都引它。
    const armDefinitions = [...ring.matchAll(/const MARK_ARM =/g)].length
    expect(armDefinitions, 'MARK_ARM 的定义处数（必须恰好一处）').toBe(1)
    // 两个取值各自的 <line> 都只能用 MARK_ARM，不许出现第二个硬编码半臂。
    for (const axis of ['CENTER - MARK_ARM', 'CENTER + MARK_ARM']) {
      expect(ring, `记号坐标必须由 MARK_ARM 派生：${axis}`).toContain(axis)
    }
    // 旧常量不该再被引用（改名之后留一处就是两条几何各走各的）。
    expect(ring, 'CROSS_ARM 已更名 MARK_ARM，不该再出现').not.toContain('CROSS_ARM')
    // 两个记号共用一条 CSS 规则：分叉成两个类就会各自漂各自的 stroke-width。
    expect(ringCss, '中心记号只该有一个类').not.toContain('.cross')
    expect((ringCss.match(/\.marker\s*\{/g) ?? []).length, '.marker 规则条数').toBe(1)
  })
})

/**
 * 注释里声称「照官方」的值，必须真的等于官方那个值。
 *
 * **这条守的是一类安静的错误**：注释说「取值照抄官方 LanguageRow」，实际值与官方不一致 ——
 * 代码能跑、界面也好看，只有「与官方一致」这个**承诺**是假的。它比不写注释更坏：
 * 后来的人会相信这句话，于是不再去核。
 *
 * **为什么这条一度误报过（先说清楚，免得再踩）**：一次核对里拿 `ui-primitives/Pill.module.css`
 * 去比 `fields.module.css` 的 `.selector` —— 而 `.selector` 注释里点名的是
 * `locale/LanguageRow.module.css`。**比错了文件**，于是得出「官方 12px、我们 18px」的假结论；
 * 真相是 LanguageRow 在 0.1.7-rc.1 及以前写的就是 `18px`。
 * 教训：**判据必须绑到注释点名的那份官方文件**，所以下面按「源文件 + 选择器」显式配对，
 * 不做「随便找个同名组件比一比」。
 *
 * **换承诺线之后（2026-10-01）判据简化了**：以前官方在两条宿主线上写法不同
 * （老线写字面量 `18px`、新线写 token），所以本仓得写「token + 老线回落」两个值并各自核对。
 * 现在声明的是 RC 线，官方在那条线上写的就是 token，于是判据只剩一条：
 * **我们引的 token 必须与官方在声明线上写的逐字相同，且同样不写回落值**。
 */
describe('注释声称「照官方」的值必须与官方一致', () => {
  /** 从 CSS 文本里读一个类规则体内某个属性的值（第一个匹配）。 */
  const propertyOf = (text: string, selector: string, property: string): string => {
    const rule = new RegExp(`\\${selector}\\s*\\{([^}]*)\\}`).exec(text)
    expect(rule, `官方 CSS 里找不到规则 ${selector}`).not.toBeNull()
    const declaration = new RegExp(`(?:^|;)\\s*${property}:\\s*([^;]+)`).exec(rule?.[1] ?? '')
    expect(declaration, `规则 ${selector} 里找不到属性 ${property}`).not.toBeNull()
    return (declaration?.[1] ?? '').trim()
  }

  /**
   * 官方圆角刻度（`packages/client/ui-theme/src/styles/base.css` 的 `:root`）。
   *
   * **为什么把这张表抄进测试**：`ui-theme` 不是本仓依赖（只用它的运行时输出），
   * 所以 node_modules 里没有那份 base.css 可读。表本身是官方常量，改它的概率极低。
   */
  const RADIUS_SCALE: Record<string, string> = {
    '--dsw-radius-xs': '4px',
    '--dsw-radius-sm': '8px',
    '--dsw-radius-md': '12px',
    '--dsw-radius-lg': '16px',
    '--dsw-radius-xl': '20px',
    '--dsw-radius-panel': '28px',
  }

  /** 把声明拆成「token 名 + 回落值」；没有 token 时 token 为 null。 */
  const parseRadius = (value: string): { token: string | null; fallback: string | null } => {
    const match = /var\(\s*(--dsw-radius-[a-z]+)\s*(?:,\s*([^)]+))?\)/.exec(value)
    if (match === null) return { token: null, fallback: value.trim() }
    return { token: match[1] ?? null, fallback: match[2]?.trim() ?? null }
  }

  const ourFields = readFileSync('src/client/settings/fields.module.css', 'utf8')

  it('选择器 pill：圆角必须与官方在声明线上写的逐字相同（同一个 token，同样不写回落）', () => {
    // 官方真源 = **注释里点名的那份文件的那个选择器**：locale/LanguageRow 的 .selector。
    // 装好的 dsh-client-locale 把原始 CSS 内联进了 lib/client.js，所以从那里读。
    const installed = readFileSync(
      'node_modules/@deepseek-ai/dsh-client-locale/lib/client.js',
      'utf8',
    )
    const officialRaw = /\.\w+_selector\{[^}]*?border-radius:([^;}]+)/.exec(installed)?.[1] ?? ''
    const official = parseRadius(officialRaw)
    // 声明线（RC）上官方写的就是 token，且**不带回落**。
    expect(official.token, '官方在声明线上该引语义 token').toBe('--dsw-radius-md')
    expect(official.fallback, '官方在声明线上不写回落值').toBeNull()
    expect(RADIUS_SCALE[official.token ?? ''], 'token 指向的官方值').toBe('12px')

    const ours = parseRadius(propertyOf(ourFields, '.selector', 'border-radius'))
    // 逐字相同：同一个 token，同样不写回落（下限那条线上该 token 一定存在 → 回落是死代码）。
    expect(ours.token, '本仓 .selector 该引与官方同一个 token').toBe(official.token)
    expect(ours.fallback, '本仓也不该写回落值').toBeNull()
  })

  it('引这几族 token 时必须**裸引**（不许写回落值 —— 回落是死代码）', () => {
    // 换线之前反过来：那时声明的是 alpha 线，这几族 token 在那一档不存在，
    // 裸引会让圆角退化成 0、`outline-width` 退化成 0（焦点环整条消失，不报错），所以必须带回落。
    // 现在声明的是 RC 线，token 在声明范围内一定存在 —— 带回落只是留一段永远取不到的代码，
    // 而且会让「声明什么就支持什么」这句话变含糊。判据随之反转。
    const tokens = [
      '--dsw-radius-xs',
      '--dsw-radius-sm',
      '--dsw-radius-md',
      '--dsw-radius-lg',
      '--dsw-radius-xl',
      '--dsw-radius-panel',
      '--dsw-focus-ring-width',
      '--dsw-focus-ring-color',
    ]
    const cssFiles = [
      'src/client/sidebar/BalancePopover.module.css',
      'src/client/sidebar/SidebarBalance.module.css',
      'src/client/settings/fields.module.css',
      'src/client/settings/BalanceSettingsCard.module.css',
    ]
    /** 命中即算「带了回落」：token 后面跟逗号。 */
    let checked = 0
    for (const file of cssFiles) {
      const text = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
      for (const token of tokens) {
        const withFallback = text.match(new RegExp(`var\\(\\s*${token}\\s*,`, 'g')) ?? []
        expect(
          withFallback.length,
          `${file} 里 ${token} 带了回落值（声明线上取不到，是死代码）`,
        ).toBe(0)
        checked += (text.match(new RegExp(`var\\(\\s*${token}\\s*\\)`, 'g')) ?? []).length
      }
    }
    // 反向控制：这条断言必须真的看到了那些裸引的使用处，否则它是空转的假绿。
    expect(checked, '裸引了这些 token 的次数').toBeGreaterThan(0)
  })

  it('声明下限与安装面必须同类（否则上面两条是在错的版本上核的）', () => {
    // 这条不是形式主义：换线之前本仓 node_modules 装的还是 alpha 档，而**在跑的宿主**已经是 RC，
    // 两边的官方 CSS 写法不同（字面量 vs token）——「官方真源」这句话那时是错位的。
    // 版本对不上时判据本身就没了意义，所以先把它变成可查的信号。
    const declared = /"@deepseek-ai\/dsh-client-ui-primitives":\s*"([^"]+)"/.exec(
      readFileSync('package.json', 'utf8'),
    )?.[1]
    const installed = JSON.parse(
      readFileSync('node_modules/@deepseek-ai/dsh-client-ui-primitives/package.json', 'utf8'),
    ) as { version: string }
    expect(declared, 'package.json 里 ui-primitives 的声明区间').toBeDefined()
    const floor = /(\d+\.\d+\.\d+(?:-[a-z.\d]+)?)/.exec(declared ?? '')?.[1]
    expect(floor, '声明区间里读不出下限').toBeDefined()
    const cmp = (a: string, b: string): number => {
      const parse = (v: string): number[] =>
        v
          .split('-')[0]!
          .split('.')
          .map((n) => Number(n))
      const [av, bv] = [parse(a), parse(b)]
      for (let i = 0; i < 3; i += 1) if (av[i] !== bv[i]) return (av[i] ?? 0) - (bv[i] ?? 0)
      return 0
    }
    expect(
      cmp(installed.version, floor ?? '0.0.0'),
      `安装的 ui-primitives ${installed.version} 低于声明下限 ${floor}`,
    ).toBeGreaterThanOrEqual(0)
  })

  /**
   * 分组折叠头是**自绘**的，取值必须与官方那份 CSS 逐值相同。
   *
   * 为什么自绘、为什么这条红线必需：原语 `DisclosureRow` 在**展开**时无条件把图标换成
   * 上箭头（它的 `previewChevron` 只管收起那一支），而我们要的是「常态图标、悬浮才换箭头、
   * 展开收起都保持」。自绘之后**没有任何编译期信号**能发现我们与官方漂开 ——
   * 官方把行高从 24 改成 26、字距从 6 改成 8，我们的头只会继续长着旧样子。
   *
   * 判据绑到注释点名的那份官方文件（装好的 `ui-primitives`），按「官方选择器 + 属性」显式配对。
   */
  it('自绘的分组折叠头：取值与官方 DisclosureRow.module.css 逐值相同', () => {
    // **取哪一份是按顺序找的，判据不变**：宿主的打包布局在 0.3.0 变了 ——
    // `ui-primitives` 不再把构建后的 `.module.css` 放进 `lib/`，而是连同源码一起发
    // `src/client/*.module.css`（0.2.2 两个位置都在）。判据仍是「取值与官方逐值相同」，
    // 换的只是这份官方文件的**位置**。两个候选都不在时下面那条断言会红，
    // 不会静默跳过 —— 宿主再改布局，来更新这张候选表。
    const officialPath = [
      'node_modules/@deepseek-ai/dsh-client-ui-primitives/lib/DisclosureRow.module.css',
      'node_modules/@deepseek-ai/dsh-client-ui-primitives/src/client/DisclosureRow.module.css',
    ].find((candidate) => existsSync(candidate))
    expect(
      officialPath,
      '官方 DisclosureRow 样式表两个候选路径都不存在 —— 宿主又改了打包布局，来更新这张表',
    ).toBeDefined()
    const official = readFileSync(officialPath as string, 'utf8')
    /**
     * 读一个规则体内某个属性的值。
     *
     * 不复用本组上面那个 `propertyOf`：它只转义选择器的第一个字符，
     * 遇到 `.leading svg:not([data-state])` 这种带 `:` `(` `[` 的选择器会构造出非法正则；
     * 而且它假设选择器独占一行，**选择器列表**（`.a,\n.b { }`）读不到。
     * 这里逐字符转义，并允许选择器出现在列表的任意位置。
     */
    const escaped = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const readProp = (text: string, selector: string, property: string): string => {
      const rule = new RegExp(
        `(?:^|[},])\\s*${escaped(selector)}\\s*(?:,[^{}]*)?\\{([^}]*)\\}`,
        'm',
      ).exec(text)
      expect(rule, `CSS 里找不到规则 ${selector}`).not.toBeNull()
      const declaration = new RegExp(`(?:^|;)\\s*${property}:\\s*([^;]+)`).exec(rule?.[1] ?? '')
      expect(declaration, `规则 ${selector} 里找不到属性 ${property}`).not.toBeNull()
      // 压成单空格：官方那份有换行与缩进，我们这边夹着注释。
      return (declaration?.[1] ?? '').replace(/\s+/g, ' ').trim()
    }

    const pairs: ReadonlyArray<readonly [string, string, string]> = [
      // 折叠头的行高与文字色（悬浮换色那一条单独比，见下）。
      ['.groupHead', '.row', 'height'],
      ['.groupHead', '.row', 'color'],
      ['.groupHead', '.row', 'transition'],
      // 图标框：16px 的方框 + 6px 间距。
      ['.groupLeading', '.leading', 'width'],
      ['.groupLeading', '.leading', 'height'],
      ['.groupLeading', '.leading', 'margin-right'],
      // 框里的字形是 14px（官方用后代选择器把 svg 的 width/height 一起改掉）。
      // 官方选择器在 0.3.0 去掉了 `:not([data-state])` 限定 —— 那一版起 `.leading svg`
      // 就是全部 svg，`DisclosureRow.module.css` 里 `data-state` 零命中（我们这边本来就是
      // 裸的 `.groupLeading svg`，所以是判据的映射跟着改，取值没变）。
      ['.groupLeading svg', '.leading svg', 'width'],
      ['.groupLeading svg', '.leading svg', 'height'],
      // 图标与箭头叠在一起，靠透明度换。
      ['.groupIcon', '.iconIdle', 'opacity'],
      ['.groupChevronClosed', '.chevronHover', 'position'],
      ['.groupChevronClosed', '.chevronHover', 'opacity'],
      // 标题：字号跟着宿主下发的正文字号档走。
      ['.groupTitle', '.title', 'font-size'],
      ['.groupTitle', '.title', 'line-height'],
    ]
    for (const [ours, theirs, property] of pairs) {
      expect(
        readProp(ourFields, ours, property),
        `${ours} 的 ${property} 与官方 ${theirs} 不一致`,
      ).toBe(readProp(official, theirs, property))
    }
    // 悬浮换色：官方那两句话（行的 color、图标的 opacity）必须都在我们这边出现。
    expect(readProp(ourFields, '.groupHead:hover', 'color')).toBe(
      readProp(official, '.row:hover', 'color'),
    )
    expect(readProp(ourFields, '.groupHead:hover .groupIcon', 'opacity')).toBe(
      readProp(official, '.row:hover .iconIdle', 'opacity'),
    )
    expect(readProp(official, '.row:hover', 'color')).toBe('var(--dsw-alias-label-secondary)')
    expect(readProp(official, '.row:hover .iconIdle', 'opacity')).toBe('0')
  })

  /**
   * 折叠头**不退回原语**。
   *
   * 退回就等于把那件事重新弄坏：原语展开时必然显示上箭头，而组图标（「这是哪一组」的
   * 唯一视觉线索）会在展开态消失。这条不是形式主义 —— 本轮修的正是它。
   */
  it('折叠头不退回原语，且保留它那套无障碍契约', () => {
    const code = readFileSync('src/client/settings/fields.tsx', 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '')
    expect(code, 'DisclosureRow 又回到了折叠头（展开态会退回上箭头）').not.toContain(
      'DisclosureRow',
    )
    // 自绘就得自己把那套契约带上：可聚焦、可读的展开态、键盘能开关。
    expect(code).toContain('aria-expanded')
    expect(code).toContain('tabIndex')
    expect(code, '折叠头要能被读屏当成按钮').toContain('role="button"')
    // 两个箭头都常驻 DOM（互换靠 CSS），不按 open 条件渲染 —— 否则悬浮时会闪。
    expect(code).toContain('HEADER_CHEVRONS.closed')
    expect(code).toContain('HEADER_CHEVRONS.open')
  })
})

/**
 * 插件图标（插件页卡片、详情页与行上那个环）。
 *
 * 宿主按**图片**渲染它（读过 `package.json` 的 `icon` 之后编成 base64 data URL），所以
 * `currentColor` 不起作用、颜色只能写死 —— 那正是它最容易悄悄漂开的地方：环改了半径或笔画、
 * 或者换了那一档的颜色，图标不会有任何编译期或运行期信号，只会在插件页上继续长着旧样子。
 */
describe('插件图标', () => {
  /** 说明文字里也写着几何，剥掉注释再解析，免得匹配到注释。 */
  const icon = readFileSync('icon.svg', 'utf8').replace(/<!--[\s\S]*?-->/g, '')
  const ring = readFileSync('src/client/sidebar/PercentRing.tsx', 'utf8')
  /** 读 `const <name> = <字面量>` 的数字值。 */
  const numberOf = (name: string): number => {
    const match = new RegExp(`const ${name} = ([0-9.]+)\\b`).exec(ring)
    expect(match, `PercentRing.tsx 里找不到 const ${name} = <数字>`).not.toBeNull()
    return Number(match?.[1])
  }
  /** 一个属性在整份文件里的全部数字值（图标有两个圆：轨道与弧，几何要逐值相同）。 */
  const attributes = (name: string): number[] =>
    [...icon.matchAll(new RegExp(`\\s${name}="([0-9.]+)"`, 'g'))].map((match) => Number(match[1]))

  /**
   * 极简 XML 良构检查 —— 够拦住「浏览器把 SVG 当图片解析时直接失败」那一类。
   * 真源是 XML 规范；这里只实现这种文件会踩到的三条：**注释里不许出现连续两个连字符**、
   * 标签必须成对、属性值必须带引号。
   */
  function xmlProblems(source: string): string[] {
    const problems: string[] = []
    const body = source.replace(/<!--([\s\S]*?)-->/g, (comment, inner: string) => {
      if (inner.includes('--') || inner.endsWith('-'))
        problems.push(`注释里有连续连字符：${comment.slice(0, 40)}…`)
      return ''
    })
    const stack: string[] = []
    let cursor = 0
    for (const match of body.matchAll(/<(\/?)([A-Za-z][\w:.-]*)((?:"[^"]*"|[^>"])*?)(\/?)>/g)) {
      if (body.slice(cursor, match.index).includes('<')) problems.push('标签外还有裸的 <')
      cursor = (match.index ?? 0) + match[0].length
      const [, closing, name, attributes, selfClosing] = match
      if (/(?:^|\s)[A-Za-z][\w:.-]*=(?!")/.test(attributes))
        problems.push(`${name} 有没带引号的属性`)
      if (closing === '/') {
        if (stack.pop() !== name) problems.push(`</${name}> 与开标签不对应`)
      } else if (selfClosing !== '/') {
        stack.push(name)
      }
    }
    if (body.slice(cursor).includes('<')) problems.push('末尾还有裸的 <')
    if (stack.length > 0) problems.push(`没有闭合的标签：${stack.join(', ')}`)
    return problems
  }

  it('是良构 XML —— 解析失败等于浏览器直接不画，插件页静默回落成默认图', () => {
    // 这条是**踩出来的**：第一版把宿主那几条 token 的原名（以两个连字符开头）写进了 XML 注释，
    // 而规范不许注释里出现连续连字符 —— 浏览器当图片解析直接失败，界面上一声不响地用回默认图形。
    // 宿主不校验它（`iconOf()` 只把字节编成 data URL、按图片交给浏览器），所以只能我们自己守。
    const source = readFileSync('icon.svg', 'utf8')
    expect(xmlProblems(source)).toEqual([])
    // 反向控制：判据本身要有牙齿。
    expect(xmlProblems('<svg><!-- a -- b --></svg>')).not.toEqual([])
    expect(xmlProblems('<svg><circle r="1"></svg>')).not.toEqual([])
    expect(xmlProblems('<svg><circle r=1 /></svg>')).not.toEqual([])
  })

  it('就是那个环的等比放大：墨迹外径 18，四周各留 9', () => {
    // 官方配方的量：36 画布 + 四周留 8–9（agent-team-profile/icon.svg 的图形正好 18.0 见方）。
    const view = numberOf('VIEW')
    const stroke = numberOf('STROKE')
    const radius = view / 2 - numberOf('RING_INSET') - stroke / 2
    // 两个圆（轨道 + 弧）几何逐值相同：图标是那条环，不是另画的一圈。
    expect((icon.match(/<circle/g) ?? []).length, 'icon.svg 里的圆数（轨道 + 弧）').toBe(2)
    expect(attributes('r'), '两个圆的半径都必须等于环的半径').toEqual([radius, radius])
    expect(attributes('stroke-width'), '两个圆的笔画都必须等于环的笔画').toEqual([stroke, stroke])
    expect(icon, '接缝必须在 12 点（照环的 rotate(-90 <center> <center>)）').toContain(
      `rotate(-90 ${view / 2} ${view / 2})`,
    )
    const scale = Number(/scale\(([0-9.]+)\)/.exec(icon)?.[1])
    expect(Number.isFinite(scale), 'icon.svg 里找不到 scale(<数字>)').toBe(true)
    const ink = (radius + stroke / 2) * scale
    expect(ink, '放大后的墨迹外半径（36 画布上四周留的就是它）').toBeCloseTo(9, 6)
    expect(36 - 2 * ink, '图形本体').toBeCloseTo(18, 6)
  })

  it('弧长 70%，写的就是组件在 ratio=0.7 时算出来的那两个数', () => {
    const radius = numberOf('VIEW') / 2 - numberOf('RING_INSET') - numberOf('STROKE') / 2
    const circumference = 2 * Math.PI * radius
    const round3 = (value: number): number => Math.round(value * 1000) / 1000
    expect(icon).toContain(
      `stroke-dasharray="${round3(circumference * 0.7)} ${round3(circumference)}"`,
    )
    expect(icon, '线帽与环一致（圆头）').toContain('stroke-linecap="round"')
  })

  it('轨道圈在：底色是中性灰加四成半不透明度（跟随主题的那条 token 烘不进来）', () => {
    // 环的轨道用的是「跟随主题的半透明色」——亮 12% 黑、暗 16% 白；静态资源烘不了主题，
    // 所以这里取中性的 neutral-500（亮暗同值）加 45%：落在白底上 ≈ rgb(197,199,201)、
    // 落在深色底上 ≈ rgb(86,88,92)，与两种主题各自的轨道观感同一档，又明显比弧轻。
    expect(icon, '轨道那一圈没有 dasharray（整圈），弧才有').toMatch(
      /<circle[^>]*stroke="#7F8287"[^>]*\/>/,
    )
    expect(icon).toContain('stroke-opacity="0.45"')
    expect((icon.match(/stroke-dasharray/g) ?? []).length, '只有弧带 dasharray').toBe(1)
  })

  it('颜色写死的是环在 warning 档用的那个值', () => {
    // --dsw-alias-state-warn-primary = --dsw-static-amber-500 = rgb(245, 158, 11)，宿主
    // design-platform.css 的亮、暗两块表里逐字相同 —— 所以「亮暗都成立」是官方定的，不是我们挑的。
    expect(icon).toContain('stroke="#F59E0B"')
    expect(icon).not.toContain('currentColor')
  })
})

describe('菜单材质成对', () => {
  /** 本仓的全部 CSS Module 源文件。 */
  function moduleStylesheets(dir = 'src/client'): string[] {
    const found: string[] = []
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = `${dir}/${entry.name}`
      if (entry.isDirectory()) found.push(...moduleStylesheets(path))
      else if (entry.name.endsWith('.css')) found.push(path)
    }
    return found
  }

  it('写了 --dsw-specific-menu 的表面必须同规则配 --dsw-menu-backdrop-filter', () => {
    // 0.1.7 把菜单材质拆成了两条 token：填充（--dsw-specific-menu，变成半透明）与
    // 模糊（--dsw-menu-backdrop-filter，新加的）。只写前者就是「透光但不磨砂」——
    // 浮层看着像掉了一层底色，而不是官方那种玻璃。
    //
    // **为什么这条得由我们自己写**：宿主那条门禁（ui-theme/tests/elevation-styles
    // .client.spec.ts）只扫官方仓的 packages/，插件仓不在它的覆盖里 ——
    // 本轮反馈 1 就是这么漏掉的（官方门禁绿着，我们的浮层没有模糊）。
    const missing = moduleStylesheets().flatMap((file) =>
      translucentMenusWithoutBackdrop(readFileSync(file, 'utf8')).map(
        (selectors) => `${file} ${selectors}`,
      ),
    )
    expect(missing, `这些规则画了菜单填充却没有 backdrop-filter：\n${missing.join('\n')}`).toEqual(
      [],
    )
  })

  it('扫描器真的看到了那个菜单表面（否则上一条是永不触发的假绿）', () => {
    // 与「活文档」那条同一个道理：walk 坏掉、或者唯一的消费者被改了命名，
    // 上一条会静默变成一条永远为真的守卫。这条钉住「扫到了什么」。
    const css = readFileSync('src/client/sidebar/BalancePopover.module.css', 'utf8')
    expect(translucentMenusWithoutBackdrop(css)).toEqual([])
    expect(parseCssRules(css).some((rule) => rule.selectors.includes('.panel::before'))).toBe(true)
    expect(
      parseCssRules(css)
        .find((rule) => rule.selectors.includes('.panel::before'))
        ?.declarations.find(([property]) => property === 'background')?.[1],
    ).toBe('var(--dsw-specific-menu)')
    // 反向控制：把滤镜删掉必须被抓出来（判据本身有牙齿）。
    expect(
      translucentMenusWithoutBackdrop('.a::before { background: var(--dsw-specific-menu); }'),
    ).toEqual(['.a::before'])
  })
})

/**
 * 浮层定位只用 CSS 锚点：**锚点名在两侧各写一次，必须同名**。
 *
 * 这是宿主 0.2.2-rc.2 删掉 `useAnchoredPosition` 之后的唯一落点
 * （为什么不用钩子、为什么不上 vendored 一份 → [决策记录](../.agents/notes/2026-11-13-css-anchored-popover.md)）。
 *
 * **为什么要一条红线盯着这两个字符串**：名字写在两份样式表里，改名只改一边时
 * 类型检查、ESLint、构建全绿，界面上的表现却是面板飘到视口左上角（锚点解析不到，
 * `anchor()` 退化成 0）。而且这条失败**只在打开浮层时**才看得见 —— 平时界面上一切正常。
 * 判据同形于 [artifacts.test.ts](artifacts.test.ts) 那条产物级守卫：两边一个守符号、一个守配对。
 */
describe('浮层定位（CSS 锚点）', () => {
  const anchorCss = readFileSync('src/client/sidebar/SidebarBalance.module.css', 'utf8')
  const panelCss = readFileSync('src/client/sidebar/BalancePopover.module.css', 'utf8')
  /** 面板那条规则的选择器：比 `.panel` 多一个 `section`（特异性理由见该规则上方的注释）。 */
  const PANEL_SELECTOR = 'section.panel'

  /** 读一条规则里某个属性的值（压成单空格）。 */
  const valueOf = (css: string, selector: string, property: string): string | undefined =>
    parseCssRules(css)
      .find((rule) => rule.selectors.includes(selector))
      ?.declarations.find(([name]) => name === property)?.[1]

  /** 触发区根节点声明的锚点名（`anchor-name: --x`）。 */
  const anchorName = valueOf(anchorCss, '.root', 'anchor-name')

  it('触发区根节点声明了锚点，面板用 position-anchor 指同一个名字', () => {
    expect(anchorName, '.root 该写 anchor-name').toBe('--dsb-balance-anchor')
    // 同一个名字：改名只改一边就是「面板飘到视口左上角」，而编译与其它测试都绿。
    expect(valueOf(panelCss, PANEL_SELECTOR, 'position-anchor')).toBe(anchorName)
  })

  it('尺寸几条必须能压过「另一个插件全局改写 [role="dialog"]」的那条规则（它是 !important 的）', () => {
    // 某个已装第三方插件会注入一张「手机版」样式表：
    // `@media (max-width: 520px) { [role="dialog"] { width: 100vw !important;
    // height: 100vh !important; max-width: none !important; max-height: none !important; … } }`
    // —— 命中的是页面上**每一个** dialog（`role="dialog"` 是别人的无障碍语义，谁都会用），
    // 于是 ≤520px 宽时我们的浮层被撑成整屏、锚点定位被顶出视口
    // （480×800 实测 rect = [12, -297, 480, 800]）。
    // 带 `!important` 的声明只与同样带 `!important` 的比，再比特异性：`.panel` (0,1,0)
    // 与 `[role="dialog"]` 同分，同级只看源码顺序（归模块加载与 HMR 管，靠不住），
    // 所以两条一起用：`section.panel` 抬特异性 + 尺寸几条自己带 `!important`。
    // 谁把 `!important` 当噪音删掉，这条会红 —— 那是别家缺陷的绕行，不是我们的洁癖。
    // **只认选择器形状，不记对方的名字**（它会换，也不是我们的依赖）。
    for (const [property, expected] of [
      ['width', 'max-content'],
      ['height', 'auto'],
      ['max-width', 'min(440px, calc(100vw - 24px))'],
      // 顶部 11px：标题行被那个 28px 图标按钮撑成 28px，比官方的 18px 文字行高 10px，
      // 那 5px 从面板顶边距里让出来（11 + 5 = 16，基线因此与官方 stat-dialog 同位）。
      // 改回 16px 会把整行下推 5px，同批要看「标题行里控件不许探出」那一条。
      ['padding', '11px 16px 16px'],
    ] as const) {
      expect(valueOf(panelCss, PANEL_SELECTOR, property), property).toBe(`${expected} !important`)
    }
    // 特异性那一半也要在（少了它，同分的 `!important` 就退回看源码顺序）。
    expect(parseCssRules(panelCss).some((rule) => rule.selectors.includes(PANEL_SELECTOR))).toBe(
      true,
    )
  })

  it('位置与尺寸上限写在面板那条规则里：向上展开、间距 8px、视口边距 12px', () => {
    const panel = parseCssRules(panelCss).find((rule) => rule.selectors.includes(PANEL_SELECTOR))
    const decl = (name: string): string | undefined =>
      panel?.declarations.find(([property]) => property === name)?.[1]
    // `position: fixed` 仍是必需的：面板 portal 到 document.body，锚点定位也要求它脱离文档流。
    expect(decl('position')).toBe('fixed')
    // 向上展开 = 底边贴锚点上缘 + 8px（从前 useAnchoredPosition 的 side: 'top' / gap: 8）。
    expect(decl('bottom')).toBe('calc(anchor(top) + 8px)')
    // 左缘跟随锚点并钳进视口 12px（从前那个 hook 的 margin: 12）。
    const left = decl('left') ?? ''
    expect(left.startsWith('clamp(12px, anchor(left), ')).toBe(true)
    // 高度必须收紧，否则极端视口下面板会顶出视口上沿。
    expect(decl('max-height')).toBeDefined()
    // 溢出时的退路要在，否则 max-height 只是把内容切掉。
    expect(decl('position-try-fallbacks')).toBe('--dsb-balance-window')
  })

  it('面板自己不滚（材质层会被滚走），滚动落在 .body 上', () => {
    // `.panel::before` 是 `position: absolute; inset: 0` 的材质层，而滚动容器里的这种
    // 伪元素会跟着内容滚走 —— 一旦面板滚动，下半截就没有填充、没有磨砂（Chromium 实测）。
    expect(valueOf(panelCss, PANEL_SELECTOR, 'overflow-y')).toBeUndefined()
    expect(valueOf(panelCss, '.body', 'overflow-y')).toBe('auto')
    expect(valueOf(panelCss, '.body', 'min-height')).toBe('0')
  })

  /**
   * `.body` 是滚动容器，所以它里面的控件**不许用负外边距探出自己那一行**。
   *
   * 为什么单列一条：`overflow-y: auto` 的盒子会裁掉越界内容，而这一族控件天生诱人用负外边距 ——
   * 28px 的图标按钮放进 18px 的文字行，最顺手的写法就是 `margin-block: -5px`（宿主自己在文件树
   * 里就这么写，因为那边**不纵向滚动**）。搬进浮层就变成「悬停时灰底顶部缺一条」：按钮盒探到
   * `.body` 之上 5px，被裁掉的正好是那段灰底。编译、类型检查、别的测试全绿，只有真人悬停看得见。
   *
   * 现在的解法是把那 5px 从面板顶边距（`11px`）与 `.title` 的下边距（`3px`）里让出来：
   * 11 + 5 = 16、3 + 5 = 8，与官方 stat-dialog 的 16 / 8 逐值等价。
   */
  it('滚动容器里的控件不许用负外边距探出行外（那 5px 会被裁掉）', () => {
    /** `.body` 里可能被塞进高控件的那些行。 */
    const inner = [
      '.title',
      '.titleMain',
      '.titleLabel',
      '.sourceLabel',
      '.iconButton',
      '.details',
      '.footer',
      '.refresh',
    ]
    const blockMargins = ['margin', 'margin-block', 'margin-block-start', 'margin-top']
    const offenders: string[] = []
    for (const rule of parseCssRules(panelCss)) {
      const selector = rule.selectors.find((one) => inner.includes(one))
      if (selector === undefined) continue
      for (const [property, value] of rule.declarations) {
        if (!blockMargins.includes(property)) continue
        if (/(^|\s)-[\d.]/.test(value)) offenders.push(`${selector} { ${property}: ${value} }`)
      }
    }
    expect(
      offenders,
      `这些控件探出了自己那一行，越界部分会被 .body 裁掉：\n${offenders.join('\n')}`,
    ).toEqual([])
    // 反向控制：这一族控件确实在、确实是「28px 控件 + 18px 行高」这个诱人的比例，
    // 否则上一条会退化成「文件里根本没有这两条规则」式的假绿。
    expect(valueOf(panelCss, '.iconButton', 'height')).toBe('28px')
    expect(valueOf(panelCss, '.refresh', 'height')).toBe('28px')
    expect(valueOf(panelCss, PANEL_SELECTOR, 'font-size')).toBe('12px')
    expect(valueOf(panelCss, PANEL_SELECTOR, 'line-height')).toBe('18px')
    // 那 5px 的落点也钉住：顶 11 + 行内 5 = 16、下 3 + 行内 5 = 8。
    expect(valueOf(panelCss, '.title', 'margin-bottom')).toBe('3px')
  })

  /**
   * 提示气泡的排版由**它落进去的那一行**决定，不由它自己决定。
   *
   * `Tooltip` 原语把气泡渲染在锚点按钮的**同级**（不是按钮内部），而气泡只自带字号 / 行高 / 颜色，
   * **从不声明字重**（`ui-primitives` 的 `Tooltip.module.css`）。于是「按钮所在的那一行」声明的
   * 字号与字重会漏进气泡：把 500 挂在整行 `.title` 上，右上角那枚 Plugins 按钮的气泡就比
   * 右下角刷新按钮的粗一档 —— 同一个浮层、两枚同形按钮、两个提示一粗一细（活宿主实测：
   * 唯一差异就是 `font-weight` 500 vs 400，其余逐值相同）。
   *
   * 判据是**结构性**的：装着按钮的那几行不许声明排版，排版只准落在其中的文字元素上。
   * 这不是洁癖 —— 它是唯一能保证「气泡继承到的那份排版是设计过的」的写法。
   */
  it('装着提示气泡控件的那几行不许声明排版（会漏进气泡）', () => {
    /** 直接包着图标按钮的行：它们声明的字号 / 颜色 / 字重会被气泡继承。 */
    const rows = ['.title', '.footer']
    /** `.bubble` 自己声明的那几样之外，其余都会被继承。 */
    const typography = ['font-weight', 'font-size', 'color', 'line-height', 'letter-spacing']
    const offenders: string[] = []
    for (const rule of parseCssRules(panelCss)) {
      // 只查**这一行自己**（不含它的后代选择器，如 `.titleMain` / `.footer .x`）。
      const selector = rule.selectors.find((one) => rows.includes(one))
      if (selector === undefined) continue
      for (const [property] of rule.declarations) {
        if (typography.includes(property)) offenders.push(`${selector} { ${property} }`)
      }
    }
    expect(
      offenders,
      `这些声明会被提示气泡继承，挪到行里的文字元素上：\n${offenders.join('\n')}`,
    ).toEqual([])
    // 反向控制：排版确实在，只是落在文字元素（或面板自己）上 ——
    // 否则上一条会退化成「这几处什么都不写」式的假绿。
    for (const [selector, property, expected] of [
      [PANEL_SELECTOR, 'font-size', '12px'],
      ['.titleLabel', 'font-weight', '500'],
      ['.titleLabel', 'color', 'var(--dsw-alias-label-primary)'],
      ['.sourceLabel', 'font-weight', '400'],
      ['.sourceLabel', 'font-size', '12px'],
      ['.updated', 'font-size', '12px'],
      ['.status', 'font-size', '12px'],
    ] as const) {
      expect(valueOf(panelCss, selector, property), `${selector} 的 ${property}`).toBe(expected)
    }
  })

  it('组件侧不许自己量矩形算坐标（定位是 CSS 的事）', () => {
    // 规矩的原文在 [sidebar/AGENTS.md](../src/client/sidebar/AGENTS.md)：CSS 锚点接管之后
    // 「手写 getBoundingClientRect 定位」这条路仍然是禁的 —— 它会绕过标题栏留白与钳制。
    for (const file of [
      'src/client/sidebar/SidebarBalance.tsx',
      'src/client/sidebar/BalancePopover.tsx',
    ]) {
      const source = stripComments(readFileSync(file, 'utf8'))
      expect(source, `${file} 不该读矩形来定位`).not.toContain('getBoundingClientRect')
      // 被删掉的钩子也不许回来：宿主上它已经不存在了，import 它就是渲染期崩溃。
      expect(source, `${file} 不该引用 useAnchoredPosition`).not.toContain('useAnchoredPosition')
    }
  })
})

/**
 * 条目几何对齐的是**正下方那一行**：官方账号行（头像 + 名字）。
 *
 * **为什么单列一组**：这条约束的判据是**跨仓的、看得见的对齐**，而它没有任何编译期信号 ——
 * 行高改 2px、图标窝从 24 缩回 16、把 ±2px 外扩那套写回来，界面照常渲染，
 * 只是「和正下方那行不是一套」（维护者实机一眼看出来的正是这个）。
 * 基准值是**真机实测 + 宿主 CSS** 双份对齐过的（宿主 `ui-settings-account/src/client/AccountMenu.module.css`
 * 的 `.trigger` / `.avatar`，rc.2）：行高 44、内边距 6、间距 8、`margin-inline` 2、
 * 头像 24×24 ⇒ 标签左缘 x=48。
 *
 * **限制说清楚**：那个官方包不在本仓的依赖里（`node_modules` 没有它），所以这条**读不到官方 CSS**
 * 来做逐值比对，钉的是「我们这边必须是这组值 + 出处写在注释里」。改官方值时要人工回宿主源码核。
 */
describe('条目几何（对齐官方账号行）', () => {
  const css = readFileSync('src/client/sidebar/SidebarBalance.module.css', 'utf8')
  const tsx = readFileSync('src/client/sidebar/SidebarBalance.tsx', 'utf8')
  const decl = (selector: string, property: string): string | undefined =>
    parseCssRules(css)
      .find((rule) => rule.selectors.includes(selector))
      ?.declarations.find(([name]) => name === property)?.[1]

  it('展开态：行高 44 / 内边距 6 / 间距 8 / 左右内缩 2px', () => {
    // 四项都与官方账号行逐值相同；行宽靠父容器 stretch + 2px 外边距得到（账号行也是内缩 2px，
    // 不是外扩），所以这里**不许**再出现 `calc(100% + 4px)` 那套外扩。
    expect(decl(".root[data-mode='wide'] .trigger", 'height')).toBe('44px')
    expect(decl(".root[data-mode='wide'] .trigger", 'padding')).toBe('6px')
    expect(decl(".root[data-mode='wide'] .trigger", 'gap')).toBe('8px')
    expect(decl(".root[data-mode='wide']", 'margin')).toBe('4px 2px 0')
    // 注释里还留着「已装第三方插件的 .entry 是 calc(100% + 4px)」这句实情，所以先剥注释再判。
    expect(stripComments(css), '不许退回 ±2px 外扩').not.toContain('calc(100% + 4px)')
  })

  it('图标窝与环径都是 24（= 官方头像边长），两态同一个窝', () => {
    expect(decl('.icon', 'width')).toBe('24px')
    expect(decl('.icon', 'height')).toBe('24px')
    // 两态共用 RING_SIZE，且它必须等于 .icon 的窝：窝是 24 而环径还留 16/18 时，
    // 环会在窝里偏小，标签左缘也跟着漂。
    const size = /const RING_SIZE = (\d+)/.exec(tsx)?.[1]
    expect(size, 'SidebarBalance.tsx 该定义 RING_SIZE').toBe('24')
    expect([...tsx.matchAll(/size=\{RING_SIZE\}/g)], '两态都该用 RING_SIZE').toHaveLength(2)
    expect(stripComments(tsx)).not.toMatch(/<PercentRing[\s\S]{0,400}?size=\{\d+\}/)
  })

  it('折叠态命中区仍是 36×36（官方折叠态同值），环径不随形态变', () => {
    expect(decl(".root[data-mode='rail'] .trigger", 'width')).toBe('36px')
    expect(decl(".root[data-mode='rail'] .trigger", 'height')).toBe('36px')
  })
})

/**
 * 文档内的相对链接必须指向真实存在的文件。
 *
 * 这条把 [docs/AGENTS.md](../docs/AGENTS.md) 那句「改完跑一次链接校验」变成**机器执行**的 ——
 * 从前它在根 AGENTS.md 的「常用命令」里找不到对应命令，是一句没有落点的要求，
 * 于是重命名文件、搬目录、删章节时链接会静默烂掉（本轮对账就修了几处）。
 *
 * **决策与依据记录（`.agents/notes/`）与复盘不查**：它们写死当时的事实、按规则不追改，
 * 里面的链接指向当年的路径是正常的 —— 让红线去逼改冻结记录，是拿规矩打规矩。
 */
describe('文档链接', () => {
  /** 仓库里会被当文档读的 markdown；跳过依赖与产物。 */
  function docs(dir = '.'): string[] {
    const found: string[] = []
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = dir === '.' ? entry.name : `${dir}/${entry.name}`
      if (entry.isDirectory()) {
        if (['node_modules', 'lib', '.git', '.pre-commit'].includes(entry.name)) continue
        found.push(...docs(path))
        continue
      }
      if (!entry.name.endsWith('.md')) continue
      if (path.startsWith('.agents/') || path.startsWith('docs/postmortem/')) continue
      found.push(path)
    }
    return found
  }

  /**
   * 取一条相对链接的目标（相对本文件所在目录解析）。
   *
   * 跳过：外链（scheme）、纯锚点、以及 `<...>` 包起来的占位写法（那种本来就指不到文件）。
   */
  function offlineTargets(source: string): string[] {
    const targets: string[] = []
    for (const match of source.matchAll(/\]\(([^)\s]+)\)/g)) {
      const raw = match[1]
      if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) continue // http: / mailto: / …
      if (raw.startsWith('#')) continue
      if (raw.startsWith('<')) continue
      targets.push(raw.split('#')[0])
    }
    return targets.filter((target) => target !== '')
  }

  it('每一条相对链接都指得到文件', () => {
    const broken: string[] = []
    const files = docs()
    // 反向控制：这条守卫必须真的扫到了东西，否则「没坏链」是空转的假绿。
    expect(files.length, '被扫描的 markdown 数量').toBeGreaterThan(30)
    for (const file of files) {
      const dir = file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : '.'
      for (const target of offlineTargets(readFileSync(file, 'utf8'))) {
        const resolved = target.startsWith('/') ? `.${target}` : `${dir}/${target}`
        if (!existsSync(resolved)) broken.push(`${file} → ${target}`)
      }
    }
    expect(broken, `这些相对链接指不到文件：\n${broken.join('\n')}`).toEqual([])
  })

  it('判据本身有牙齿（假链接必须被抓出来）', () => {
    expect(offlineTargets('[x](./no-such-file-xyz.md)')).toEqual(['./no-such-file-xyz.md'])
    // 外链、纯锚点、中文全角括号里的锚点都不该被当成待解析路径。
    expect(offlineTargets('[a](https://example.com/x.md)')).toEqual([])
    expect(offlineTargets('[b](#某节)')).toEqual([])
    expect(offlineTargets('[c](docs/ARCHITECTURE.md#关键决策)')).toEqual(['docs/ARCHITECTURE.md'])
  })
})

/**
 * 核心活文档的**首行标题**必须还是它自己。
 *
 * **为什么需要这条**：上面两条文档红线只查「链接指不指得到」与「有没有抄实测值」，
 * 而**整份文件被别的文档覆盖**时两者都仍然成立 —— 文件还在、格式合法、链接可解析、
 * 没有会漂的值，于是 `pnpm test` 全绿，而那份文档的**职责内容已经消失**。
 * 本轮真发生过一次：`docs/UI-HANDOFF.md` 被整份换成了另一个文件的内容（193 行 → 734 行），
 * 三条红线一条都没响，靠人眼看行数才发现。标题是这类损坏最廉价、最稳定的指纹。
 *
 * 标题口径按命名策略：子目录文档用 `# <目录>/ — <职责>` 或主题名；
 * 根文档用裸项目名（门面允许 HTML 居中 h1，所以根 README 的标题是首屏里的 `<h1 align="center">`，
 * 不在 Markdown 标题位置上，判据取前 8 行）。
 */
describe('核心活文档的首行标题', () => {
  /** 首行即标题：`# <对象> — <一句话说明>`。 */
  const TITLED = [
    ['AGENTS.md', '# ds-balance — 维护索引'],
    ['docs/README.md', '# docs/ — 活文档'],
    ['docs/ARCHITECTURE.md', '# ds-balance 架构说明'],
    ['docs/UI-HANDOFF.md', '# UI 侧契约与移交'],
    ['docs/BACKEND-CONTRACTS.md', '# 后端契约'],
  ] as const

  for (const [file, title] of TITLED) {
    it(`${file} 的首行标题仍是它自己`, () => {
      const first = readFileSync(file, 'utf8').split('\n')[0]?.trim()
      expect(first, `${file} 的首行不再是它自己的标题 —— 整份文件可能被覆盖了`).toBe(title)
    })
  }

  it('根 README 的标题仍是裸项目名（门面用 HTML 居中 h1）', () => {
    // 门面首屏是展示层：图标 `<p align="center">` + `<h1 align="center">项目名</h1>`。
    // **h1 不套在 `<p>` 里**：HTML 的 `<p>` 只允许短语内容，`<h1>` 是流内容，
    // 套起来解析器会在 `<h1>` 前自动闭合 `<p>`，留下两个空段落（无效嵌套）。
    // 标题文字本身仍须符合「裸项目名」，不因居中而变形。
    const head = readFileSync('README.md', 'utf8').split('\n').slice(0, 8).join('\n')
    expect(head).toContain('<h1 align="center">dsh-ds-balance</h1>')
    // 反向控制 + 无效嵌套守卫：`<p>` 里放 `<h1>` 会被解析器自动闭合，留下两个空段落。
    // 两份门面都必须裸写 h1（首屏三段：图标 / 标题 / 徽章与语言）。
    const wrappedInParagraph = (source: string): boolean => /<p[^>]*>\s*<h1/.test(source)
    expect(wrappedInParagraph(head), 'h1 被套进了 <p>（HTML 不允许，会解析出空段落）').toBe(false)
    expect(wrappedInParagraph('<p align="center">\n  <h1 align="center">x</h1>\n</p>')).toBe(true)
  })

  /**
   * 门面双件的**结构**对齐。
   *
   * 「逐条对齐」以前只写在散文里（根 AGENTS.md 的「改根 README 必同改 README_zh」），
   * 于是英文那份漂过两次都没人发现：一次是安装节里多出整段 compat 巡检、
   * 一次是 h1 被套进 `<p>`（无效嵌套，只有中文那份裸写着）。文字可以各说各的语言，
   * **节序、表块、图序必须同形** —— 那是「逐条对齐」这句话的可执行判据。
   */
  it('两份门面的结构逐条对齐（节序 / 表块 / 图序）', () => {
    /** 只取骨架、不取文案：标题层级、表行、图、代码围栏、引用块、步骤与 bullet。 */
    const shape = (file: string): string[] =>
      readFileSync(file, 'utf8')
        .split('\n')
        .flatMap((line): string[] => {
          const heading = /^(#{2,3}) /.exec(line)
          if (heading !== null) return [`heading:${heading[1] ?? ''}`]
          if (line.startsWith('|')) return [line.includes('---') ? 'table:rule' : 'table:row']
          const image = /^\s*<img src="(assets\/[^"]+)"/.exec(line)
          if (image !== null) return [`image:${image[1]?.replace(/_en(?=\.)/, '') ?? ''}`]
          if (/^\s*```/.test(line)) return ['fence']
          if (line.startsWith('> ')) return ['quote']
          if (/^\d+\. /.test(line)) return ['step']
          if (line.startsWith('- ')) return ['bullet']
          return []
        })

    const en = shape('README.md')
    // 反向控制：结构指纹必须真的看到了东西，否则下面那条是空转的假绿。
    expect(en.length, '结构指纹的长度').toBeGreaterThan(30)
    // **图片必须在指纹里**：图行是缩进过的（`  <img …`），锚定 `^<img` 会让它一条都取不到 ——
    // 那样「图序对齐」这句就是空话。这条同时是那条正则的行锚定控制。
    expect(
      en.filter((item) => item.startsWith('image:')),
      '结构指纹里必须取到两张门面图（去掉 `_en` 后缀后两侧同名）',
    ).toEqual(['image:assets/sidebar-popover.png', 'image:assets/settings-card.png'])
    expect(shape('README_zh.md'), '中文门面的节序 / 表块 / 图序必须与英文门面逐条对齐').toEqual(en)
    // 反向控制：删掉一节，指纹必须变得不相等。
    const withoutConfig = shape('README.md').filter((item) => item !== 'bullet')
    expect(withoutConfig).not.toEqual(en)
  })

  it('判据本身有牙齿（被覆盖的标题必须被抓出来）', () => {
    // 反向控制：拿一份真实文件的首行去比对**另一个**文件的标题，必须不相等。
    const handoff = readFileSync('docs/UI-HANDOFF.md', 'utf8').split('\n')[0]?.trim()
    const readme = readFileSync('docs/README.md', 'utf8').split('\n')[0]?.trim()
    expect(handoff).not.toBe(readme)
    // 而本轮那次事故的特征正是「ui-handoff 的首行变成了别的文档的 frontmatter」。
    expect(handoff?.startsWith('# '), '首行应当是一级标题').toBe(true)
  })
})

/**
 * 红线 6：门面图**不住在包里**，README 用**相对路径**引用它们。
 *
 * 两件独立的事合成一条判据（缺一面就是另一种坏法）：
 *
 * **① 体积**：索引每小时从 npm 抓每个插件包，只为读包里的 `locale/` 与图标。只给 README 看的
 * 门面图若跟着包发出去，安装者就要为它们付流量，索引那一轮构建也得把它们下下来。
 * 本仓 `assets/` 本来就不在 `files` 里，这一面是**断言现状** —— 防止哪天有人把 `assets`
 * 加进 `files`（一旦加上，侧栏图与配置卡片图会静默进包，没有别的守卫会发现）。
 *
 * **② 写法**：README 一律用**相对路径**。npm 会把 README 的相对图片路径解析到仓库的 raw 文件
 * （维护者 2026-10-20 在 npm 页面上实地确认；同一事实在 `dsh-zhihu-search/assets/README.md`
 * 早有记录），所以「不进包 + 相对引用」成立且统一 —— 四个插件仓都这么写。
 * 绝对 URL 是**例外形态**：它把 owner/repo/分支硬编码进散文，仓改名或转移就静默破图，
 * 旧版本页面还会跟着 `main` 漂。只有「图确实在别的仓」时才该用，本仓没有这种图。
 *
 * 四面：
 *   1. 两份门面里的图都是**相对路径**，且没有 `raw.githubusercontent.com` 形态；
 *   2. 相对路径指向的文件**在仓里存在**（写错或删了文件没有任何报错，图静默不显示）；
 *   3. `assets/` 下的门面图**不被 `files` 覆盖**；
 *   4. 反向面：**代码有没有按包内路径引用 `assets/`** —— 本仓没有运行期资产，见该面的说明。
 */
describe('红线 6：门面图不进包，README 用相对路径引用', () => {
  /** 门面双件。 */
  const FACADE = ['README.md', 'README_zh.md']

  /** 只有 `assets/` 下的图是「只给 README 看」的；`icon.svg` 随包，不在本判据的对象里。 */
  const README_ONLY = /^assets\//

  /** 读出某份门面里所有 `<img src>` 及其行号。 */
  function imageRefs(file: string): { src: string; line: number }[] {
    const out: { src: string; line: number }[] = []
    readFileSync(file, 'utf8')
      .split('\n')
      .forEach((line, index) => {
        for (const m of line.matchAll(/<img\s+src="([^"]+)"/g)) {
          out.push({ src: m[1], line: index + 1 })
        }
      })
    return out
  }

  /** 某条 `files` 正向条目能不能覆盖目标（只认本仓用到的形态：裸目录、显式路径、`**`）。 */
  function covers(entry: string, target: string): boolean {
    if (entry.startsWith('!')) return false
    const clean = entry.replace(/^\.\//, '').replace(/\/+$/, '')
    if (clean === '') return false
    if (clean === target) return true
    if (clean.endsWith('/**')) return target.startsWith(clean.slice(0, -3) + '/')
    return target.startsWith(clean + '/')
  }

  /** 某条取反条目能不能命中目标（同上，只认本仓用到的形态）。 */
  function negatedEntry(entry: string, target: string): boolean {
    const pattern = entry.slice(1).replace(/^\.\//, '')
    if (pattern === '') return false
    if (pattern.endsWith('/**')) return target.startsWith(pattern.slice(0, -3) + '/')
    const clean = pattern.replace(/\/+$/, '')
    return target === clean || target.startsWith(clean + '/')
  }

  /** 这个路径会不会真的进包：被某条正向条目覆盖、且没被任何取反条目命中。 */
  function shipped(target: string): boolean {
    return (
      pkg.files.filter((e) => !e.startsWith('!')).some((e) => covers(e, target)) &&
      !pkg.files.filter((e) => e.startsWith('!')).some((e) => negatedEntry(e, target))
    )
  }

  /**
   * 判据本体：给定一份门面正文与一个「是否进包」的判定，返回违规描述。
   *
   * 抽成函数是为了**否证能真的跑起来**（把变异后的文本喂回来），而不是只断言「现在通过」。
   *
   * @param readme - 门面文件名，只用于报错文案。
   * @param body - 门面正文。
   * @param isShipped - 路径是否进包；注入是为了变异时能换掉判定而不动磁盘。
   * @returns 违规描述；空数组表示通过。
   */
  function facadeImageOffenders(
    readme: string,
    body: string,
    isShipped: (target: string) => boolean,
  ): string[] {
    const offenders: string[] = []
    body.split('\n').forEach((line, index) => {
      for (const m of line.matchAll(/<img\s+src="([^"]+)"/g)) {
        const src = m[1]
        const where = `${readme}:${index + 1}`
        // 面 1：绝对 raw 形态一律不算通过，哪怕目标当前可取（见上方「② 写法」）。
        if (/raw\.githubusercontent\.com/.test(src)) {
          offenders.push(`${where} 用绝对 raw URL 引用图（家族统一用相对路径）：${src}`)
          continue
        }
        // 徽章类外链不在本判据范围内。
        if (/^https?:\/\//.test(src)) continue
        // 面 2：相对引用必须真的指到仓里的文件。
        if (!existsSync(src)) offenders.push(`${where} 相对引用的文件在仓里不存在：${src}`)
        // 面 3：只给 README 看的图不许进包。
        if (README_ONLY.test(src) && isShipped(src)) {
          offenders.push(`${where} 门面图跟着包发出去了（应留在仓里）：${src}`)
        }
      }
    })
    return offenders
  }

  it('两份门面的图都是相对路径，且没有绝对 raw 形态', () => {
    for (const readme of FACADE) {
      const offenders = facadeImageOffenders(readme, readFileSync(readme, 'utf8'), shipped)
      expect(offenders, offenders.join('\n')).toEqual([])
    }
  })

  it('扫描器确实看到了图（否则上面那条是假绿）', () => {
    const total = FACADE.reduce((n, file) => n + imageRefs(file).length, 0)
    expect(total, '两份门面里一张 <img> 都没扫到 —— 扫描器坏了').toBeGreaterThan(4)
    const readmeOnly = FACADE.flatMap(imageRefs).filter((ref) => README_ONLY.test(ref.src))
    expect(readmeOnly.length, '`assets/` 门面图一张都没扫到 —— 正则或路径规则坏了').toBeGreaterThan(
      2,
    )
  })

  it('这些门面图确实不在包里（`files` 里没有 `assets`）', () => {
    const targets = FACADE.flatMap(imageRefs)
      .map((ref) => ref.src)
      .filter((src) => README_ONLY.test(src))
    expect(targets.length, '一张 `assets/` 门面图都没取到').toBeGreaterThan(2)
    // 这一面在本仓是**断言现状**：`files` 本来就不含 `assets`。
    // 若哪天有人把它加进去，这条与上面那条会一起红 —— 那正是要的效果。
    for (const target of targets) expect(shipped(target), `${target} 竟然进包了`).toBe(false)
  })

  it('面 4 不适用：本仓 `assets/` 里没有运行期资产（代码不按包内路径找它）', () => {
    // `dsh-plugin-debugging` 的 `assets/` 含 `launcher.js` / `*.vbs` / `stop-window.ps1` 等
    // 运行期资产，那一面在那里断言「必须仍在包里」。**本仓没有这类文件**（`assets/` 全是
    // 为 README 与截图说明服务的图），所以这一面没有对象 —— 但**不静默删掉**：
    // 这里反过来断言「代码里一条对 `assets/` 的包内路径引用都没有」。
    // 将来真加了运行期资产，这条会红，来把它改写成「这些路径必须仍在包里」的那一面。
    const codeRefs: string[] = []
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir === '' ? '.' : dir, { withFileTypes: true })) {
        const path = dir === '' ? entry.name : dir + '/' + entry.name
        if (entry.isDirectory()) {
          if (['node_modules', 'lib', '.git', 'docs', 'assets', 'test'].includes(entry.name)) {
            continue
          }
          walk(path)
          continue
        }
        if (!/\.(ts|tsx|mts|js|mjs|cjs)$/.test(entry.name)) continue
        if (readFileSync(path, 'utf8').includes('assets/')) codeRefs.push(path)
      }
    }
    walk('src')
    expect(
      codeRefs,
      '代码开始按包内路径引用 assets/ 了 —— 这一面不再是「不适用」，请改写成「必须仍在包里」',
    ).toEqual([])
  })

  it('判据可被否证：改成绝对 URL / 塞进 files / 指到不存在的文件，都会红', () => {
    const body = readFileSync('README.md', 'utf8')
    expect(body, 'README.md 里没有相对引用的门面图 —— 变异的前提没了').toContain(
      'src="assets/sidebar-popover_en.png"',
    )

    // 变异 1：一张图改成绝对 raw URL。
    const absolute = body.replace(
      'src="assets/sidebar-popover_en.png"',
      'src="https://raw.githubusercontent.com/dsh-plugin-lab/dsh-ds-balance/main/assets/sidebar-popover_en.png"',
    )
    expect(absolute, '变异没落地').not.toBe(body)
    expect(facadeImageOffenders('README.md', absolute, shipped).length).toBeGreaterThan(0)

    // 变异 2：把 `assets` 塞进 files —— 门面图会被算成随包。
    expect(
      facadeImageOffenders('README.md', body, (target) => target.startsWith('assets/')).length,
    ).toBeGreaterThan(0)

    // 变异 3：指到一个不存在的文件。
    const missing = body.replace(
      'src="assets/sidebar-popover_en.png"',
      'src="assets/not-there.png"',
    )
    expect(missing, '变异没落地').not.toBe(body)
    expect(facadeImageOffenders('README.md', missing, shipped).length).toBeGreaterThan(0)
  })
})
