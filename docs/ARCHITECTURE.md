# 架构与实现约束

本文承接 [`AGENTS.md`](../AGENTS.md) 的架构细节：为什么 provider 定义必须落在补丁层、客户端补丁与 locale 约束、DSH 版本闸门、真实 schema 校验、allowBuilds、改包名时的同步点，以及代码地图。日常操作见 [`DEVELOPMENT.md`](DEVELOPMENT.md)，发版见 [`RELEASING.md`](RELEASING.md)。

## 架构约束

### 零运行时依赖

`package.json` 没有 `dependencies`。源码的静态 import 只用 Node 内置模块：

```
node:child_process  node:fs  node:http  node:module  node:os  node:path  node:url  node:util  node:vm
```

运行时还会按需加载宿主提供的模块：`src/index.js` 动态 `import('@deepseek-ai/dsh-llm-pi-ai')` 取真实 schema（拿不到时只告警），`src/yaml.js` 用 `createRequire(import.meta.url)` 加载 `yaml`。`@deepseek-ai/*` 全部声明为 `peerDependencies`，由 DSH 宿主提供。**引入任何 npm 依赖前先问：这是否破坏了「零依赖、可审计、无供应链风险」这三个卖点？** 同类第三方 provider 插件的常规形态是两万行量级的宿主代码加浏览器卡片，本插件的卖点恰恰是反着来。

### 所有定位都走 import.meta.url

`src/index.js` 与 `scripts/` 下的脚本用

```js
const HERE = path.dirname(fileURLToPath(import.meta.url))
```

推导自身位置；`src/yaml.js` 用 `createRequire(import.meta.url)` 作为解析基准。**没有任何按包名自我解析的代码**。这正是本插件能安全改包名与加作用域的原因；改动时不要引入 `require('本插件包名')` 之类的自引用。

### 定义为什么必须落在补丁层

DSH 的非 `insert` 补丁是**整体替换**：同一 id 的 config 会整份盖掉它之前所有层给的 config（bundle 层按 `dsh.profile.bundles` 顺序，然后是 profile 的 `cordis.patch.yml`，最后是 home 与命令行 overlay）。

设置页的「删除」按钮判据是 `dsh-client-ui-settings-models` 里的：

```js
removable = settingsPath.length > 0 && hasPath(namespace.user, path) && !hasPath(namespace.base, path)
```

也就是说：**该 provider 路径只要出现在 base 层，按钮就永不渲染**。定义写在 profile（用户层）就必然带按钮，写在插件的 bundle 层则永远没有——而卸载插件就等于删除供应商，因为 profile 里没有副本。这就是 `cordis.plugin.patch.yml` 里那段生成区块存在的全部理由。

代价与配套：

- 定义在补丁文件里只能是文本副本，真源仍是 `provider/radeon-cloud.yml`，靠 `scripts/sync-bundle-patch.mjs` 渲染、`test/patch-sync.test.mjs` 断言一致——**改完真源必须跑 `pnpm sync:patch`**；
- profile 里一旦出现 `llm-pi-ai` 的 config（用户自己加过 provider），插件层会被整份盖掉。`src/index.js` 启动时静态读 profile / home / 命令行 overlay（`profileContext.overlayPaths`）三层判定，`src/ownership.js` 给出四种归属结局：`plugin-layer`（正常）、`materialized`（同 id 且与本插件一致，视为设置页物化的副本，放行）、`shadowed`（被盖掉 → 启动失败 + 针对实际覆盖层的合并命令）、`conflict`（同 id 但不一致 → 启动失败 + 第一处差异），另有哨兵 `dynamic`（`config`、`providers` 或本 provider 条目是 `!!js` 表达式、或本次运行拿不到 profile 目录时跳过判定，只告警）；
- 判定之所以是「一致即放行」而不是「有声明就失败」：设置页每保存一次都会把有效配置物化进用户层（录入 API Key 也会），严格判定会让插件在用户正常操作后无法启动；
- `scripts/apply-to-profile.mjs` 是补救路径（`shadowed` 时把定义按键合并进造成遮蔽的那一层：profile、home 或 overlay 文件），它同样拒绝覆盖不一致的同 id 定义，除非 `--force`；不传路径时优先 `DSH_HOME`，否则取用户主目录下的 `.dsh`。

`src/merge.js` 里写死两个常量，改动它们要极度谨慎：

```js
export const PROVIDER_KEY    = 'radeon-cloud'
export const TARGET_ENTRY_ID = 'llm-pi-ai'
```

`TARGET_ENTRY_ID` 是 DSH 自己的条目 id，与本插件无关。

### 客户端补丁用 DSH 的模块格式，不是 ESM

`client/client.js` 是设置页里隐藏「自定义」标签的那条 CSS，它**必须**是 DSH 客户端模块的包装格式：

```js
window.__ModuleLoader__.load({ id: '@zhz8888/dsh-radeon-cloud-patcher', factory: (require) => { … } })
```

- `id` 必须等于 `package.json` 的 `name`——DSH 按包名给客户端模块建表，写错会「加载了却没注册」而失败；
- 该文件**不是 ESM**，不要 `import` 进任何 Node 代码（测试用 `node:vm` 在桩环境里跑它）；
- `package.json` 里 `exports["./client"]` 指向它，`dsh.client.platform` 声明为 `web`；
- 客户端补丁不修改 DSH 的页面节点，只向 document.head 注入一条样式规则，判据是 DSH 自己拼的 `aria-label`（含 provider 路由名，与语言无关）。它依赖 DSH 的 DOM 结构，改版后可能静默失效——这是已知代价，写进了 README 的「归属与删除」。

### 「插件」页显示名称来自包内 locale，缺了会静默回落成包名

插件页那一行的标题由 `dsh-app-boot` 的 `readPluginMeta` 决定，判据写在
`dsh-client-ui-plugin-manager` 里：

```js
title: pkg.meta?.title === void 0 ? pkg.name : resolveText(pkg.meta.title)
```

也就是说：**读不到元信息就把整个 npm 包名原样显示出来**，全程没有任何报错。
本插件用 `locale/en.json` + `locale/zh.json` 提供 `meta.title` / `meta.description`，
前端再按当前语言取值（`dsh-client-locale` 的 `LOCALE_IDS` 只是类型词典要求的基线 `zh`/`en`；DSH 0.3 还随包提供 ja/es/fr/de/ru/pt 等界面语言，本插件只提供 en 与 zh 两份文案）。

三条硬要求，缺任何一条都会静默回落，只有肉眼能发现：

- **`locale/en.json` 必须存在**：`readPluginMeta` 只在 en 能解析时才去扫同目录的其它
  语言文件，所以 zh 写得再好，没有 en 就完全不生效（不只是「英文回落到包名」）；
- **`exports` 里必须有 `./locale/*.json` 模式**：DSH 走的是 Node 的真实模块解析
  （`loader.resolveSync`），缺了模式会抛 `ERR_PACKAGE_PATH_NOT_EXPORTED`，
  而 `optionalResourcePath` 把这个错**当成「没有元信息」吞掉**；
- **`files` 里必须有 `locale`**：漏了则本地开发全绿，发到 npm 的包里却没有这些文件。

同目录下的每个 `*.json` 都会被当作语言文件读取，因此**不要往 `locale/` 里放别的 JSON**
（文件名必须是语言 id，否则整个元信息读取抛错）；`meta.title`、`meta.description`
若存在就必须是非空字符串。

`test/plugin-meta.test.mjs` 钉住上述全部约束：解析那一层走 Node 真实的 `exports`
（包自引用），与 DSH 是同一条路径；语言取值那一层是按 `localizedText` / `resolveText`
语义复刻的模拟。改动 `locale/` 或 `exports` 后跑 `pnpm test:meta`。

### 补丁文件的 id 与 name 故意不同

```yaml
- id: radeon-cloud-patcher                      # profile 内唯一键，不带作用域
  name: "@zhz8888/dsh-radeon-cloud-patcher"     # 安装解析用，必须完整且带引号
```

**这两个值不一样是对的，不要"顺手统一"：**

- `id` 按 DSH 现有惯例取无作用域短名（对照 `llm-pi-ai`、`llm-deepseek`）。它只作唯一键，不承担包名职责。改名会让已装用户无法平滑升级。
- `name` 必须等于 profile `node_modules` 里的完整包标识符。裸写包名会解析失败，**且必须加引号**——YAML 中以 `@` 开头的标量会被当作指令符。

## 版本闸门

**DSH 的安装闸门优先读 `engines.dsh`：有它时单独决定，`peerDependencies` 被忽略；没有它时才回退检查 `@deepseek-ai/dsh` / `@deepseek-ai/dsh-*` 的 peer 范围。** 实测代码（`@deepseek-ai/dsh-app-boot` 的 `unmetRequirements`）：

```js
if (Object.hasOwn(engines, "dsh")) {
  const range = engines.dsh
  return satisfies(runtimeVersion, range) ? {} : { "engines.dsh": range }
}
// 没有 engines.dsh 时，才逐个检查 @deepseek-ai/dsh 与 @deepseek-ai/dsh-* 的 peerDependencies
```

三条推论：

1. `engines.dsh` 存在时它单独决定能否安装（`satisfies` 对预发布用 `includePrerelease: true`）；没有 `engines.dsh` 时才回退到 `@deepseek-ai/dsh` 与 `@deepseek-ai/dsh-*` 的 `peerDependencies`。`@deepseek-ai/cordis` 被该循环跳过、不参与判定——它仍要留在 `peerDependencies` 里（源码只在 JSDoc 类型注释里引用它，没有运行时 import），并且**同样只有下界**：`>=4.0.2`。它不卡闸门，却会在 pnpm 那一步卡 peer 解析——将来 cordis 5.x 落地时不该为它再发一版插件。
2. 三处声明（`peerDependencies`、`engines.dsh`、`dsh.compatibility.dsh`）必须逐字一致：`engines.dsh` 是 DSH 真正读的门槛，`peerDependencies` 还要满足 pnpm 的 peer 解析，`dsh.compatibility.dsh` 不参与运行时判定。改兼容范围时三处同改。
3. 预检发生在 `pnpm install` **之前**，读的是我们自己写的 `package.json` 声明。

不匹配时是**硬拒装**（`rejected(preflight, "nothing was installed")`），一个包都不装，所以别声明自己都满足不了的范围。

### 范围形态：只有下界 `>=0.3.0-rc.1`

当前范围是 `>=0.3.0-rc.1`——**故意不写上界**：写死上界意味着 DSH 每升一个大版本都要重发一版插件放宽范围，代价大于收益。

代价与边界，改范围前先看这张实测表（用 DSH 自带的 semver 跑过）：

| 运行时版本 | DSH 闸门（`includePrerelease: true`） | npm/pnpm 默认规则 |
|---|---|---|
| `0.3.0-rc.1` | ✅ | ✅ |
| `0.3.0` / `0.3.1` / `0.4.0` / `1.0.0` | ✅ | ✅ |
| `0.3.1-alpha.1`、`0.4.0-beta.1` 等**新元组的预发布** | ✅ | ❌ |

node-semver 规定：带预发布标签的版本，只有在范围里存在「元组相同、且自身也带预发布标签」的比较符时才被放行。`>=0.3.0-rc.1` 只覆盖 `0.3.0` 这一元组的预发布，于是新元组的预发布（如 `0.3.1-alpha.1`）会卡在 pnpm 那一步（`ERESOLVE`），而 DSH 的闸门因为带 `includePrerelease` 会放行——**两者判定不一致时，失败的是 pnpm**。

真遇到时二选一，别去猜：

```bash
# ① 给该元组补一条分支（例：要支持 0.3.1 的预发布）
#    ">=0.3.0-rc.1 <0.3.1-0 || >=0.3.1-0"
# ② 或让 pnpm 放宽 peer 校验（dsh plugin 的参数原样转发给 pnpm）
dsh plugin --profile <profile> add @zhz8888/dsh-radeon-cloud-patcher \
  --config.strict-peer-dependencies=false
```

分支里的上限写 `<0.3.1-0` 而非 `<0.3.1`，这样 `0.3.1` 本身仍在范围内。

范围无上界的另一半代价：**失去「未来版本被挡住」这层保护**（更早带界的范围本来能挡住未来大版本）。因此插件自身必须继续在启动时响亮失败——定义校验、id 归属判定、收尾核验路由是否注册，三者都不能退化。

三处声明（`peerDependencies`、`engines.dsh`、`dsh.compatibility.dsh`）由 `pnpm test:manifest` 断言逐字一致，改一处必须三处同改。

## 实现约束

### 校验依赖 DSH 的真实 schema

`pnpm validate`、测试与插件启动时的 schema 校验都依赖 DSH 的**真实** schema，而不是本项目的副本——这是它们能发现「上游把字段改名」的唯一原因，也是无法用假 schema 替代的原因。

`pnpm validate` 的脚本会依次尝试 `DSH_MODULES`、仓库自己的 `node_modules`（`pnpm install` 已按 peerDependencies 装好官方包）和 macOS 桌面版应用包路径；测试与插件运行时走 `src/index.js` 的 `import('@deepseek-ai/dsh-llm-pi-ai')`；`yaml` 的候选见 `src/yaml.js`。候选顺序与 `DSH_MODULES` 的用法以这两个文件的代码为准，不在文档中重复。

若因环境原因跑不了，**不要改成跳过校验或内联 schema 快照**：那会让「升级 DSH 后跑一次 validate」这条失效防线失效。

### pnpm-workspace.yaml 的 allowBuilds

```yaml
allowBuilds:
  '@google/genai': false
  protobufjs: false
```

pnpm v10+ 默认拦截依赖的安装期构建脚本，命中时以 `ERR_PNPM_IGNORED_BUILDS` 让 `pnpm install` **非零退出**，会打断 CI。这两个包是 `@deepseek-ai/dsh-llm-pi-ai` 的传递依赖，其安装期脚本（`@google/genai` 的 `prepare`、`protobufjs` 的 `postinstall`）对本项目无用，故显式设为 `false` 而非放行。

**引入真需要构建的依赖时（如 esbuild），在这里追加 `pkg: true`，不要关闭这项保护。**

注意：**本仓库的这个文件只影响仓库自身开发**。用户安装插件时的构建授权，由 DSH profile 自己的 `pnpm-workspace.yaml` 管理，是另一个文件——不要试图在本仓库配置用户端的授权。

### 改包名后要同步的位置

改 `package.json` 的 `name` 时，以下位置必须一起改，否则装上去解析失败或排查方向错误：

- `cordis.plugin.patch.yml` 的 `name`（带引号的完整 scoped 名）
- `client/client.js` 里 `__ModuleLoader__.load` 的 `id`（DSH 按包名给客户端模块建表）
- `src/index.js` 的 `export const name`
- `src/yaml.js` 的错误信息前缀
- `README.md` 的包名说明与 `dsh plugin add` 命令
- `docs/` 下提到包名的地方（`patch` 的 `id` **不要**改）

`test/patch-sync.test.mjs` 与 `test/client-patch.test.mjs` 会断言这两个 `name`/`id` 与
包名一致，改漏了会红灯。

## 代码地图

```
src/index.js       插件入口：启动校验、所有权判定、收尾核验路由是否注册
src/ownership.js   所有权判定的纯函数（四种归属结局 + dynamic 哨兵、差异定位、子集比较）
src/merge.js       键级合并的纯函数（补救路径使用；PROVIDER_KEY / TARGET_ENTRY_ID 在此定义）
src/patch-text.js  文本级编辑：按行定位与替换，以保住用户注释、缩进与键序
src/validate.js    provider 定义的结构校验（不依赖 DSH）
src/yaml.js        定位 YAML 解析器，含回退路径
client/client.js   客户端补丁：隐藏本行的「自定义」标签（DSH 客户端模块格式，非 ESM）
locale/            en.json / zh.json —— 「插件」页显示名称与一句话简介（约束见上文「插件」页显示名称一节）
provider/          radeon-cloud.yml —— 定义的唯一真源，副本由 sync-bundle-patch.mjs 生成
scripts/           sync-bundle-patch.mjs（生成副本）、apply-to-profile.mjs（补救合并）、
                   validate-config.mjs、probe-efforts.mjs、
                   radeon-api.sh / radeon-api.ps1（同一份输出契约的两个平台版本）
```

`patch-text.js` 的存在理由值得单说：DSH 补丁是整体替换，走序列化再写回会丢掉
用户在该文件里的注释与格式。文本级编辑是补救路径"不破坏用户配置"这一卖点的实现基础，
改它等于改这个卖点。
