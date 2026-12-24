# 发版

本文承接 [`AGENTS.md`](../AGENTS.md) 的发版步骤：GitHub Release、npm 发布与发布后核对。投稿与市场条目见 [`MARKET-SUBMISSION.md`](MARKET-SUBMISSION.md)。

1. 版本号与文档同步后提交，再打 tag（本仓库历史用轻量 tag，指向「版本号升至 X.Y.Z」那条提交）。
2. 创建 GitHub Release：标题用 tag 名，正文按下面这套栏目组织。**各版本保持同一结构**，
   读者才能对照着看；中文、讲清「为什么」，不写营销词。

   ```md
   ## <一句话主题：这一版做了什么>
   <2–4 句讲清动机与后果>

   ### 功能变更（DSH 插件口径）
   **结论：有功能变更 / 无功能变更**

   | 维度 | 与 v<上一版> 相比 |
   | --- | --- |
   | provider 定义（模型、上下文、思考档位） | … |
   | 插件行为（安装、启动看护、设置页表现） | … |
   | 安装方式与 DSH 兼容范围 | … |

   ### 变更 / 修复 / 新增      # 按类型分组，只写能对上代码或实测的事实
   ### 安装与升级              # 安装命令 + npm 版本页链接
   ### 测试                    # 有数字就写，数字来自实跑
   **Full Changelog**：https://github.com/zhz8888/dsh-radeon-cloud-patcher/compare/<上一 tag>...<本 tag>
   ```

   三条硬要求：

   - **「功能变更（DSH 插件口径）」是必备栏目**，三件事分开写清：provider 定义（模型 /
     上下文 / 档位）是否变、插件行为是否变、安装方式与兼容范围是否变。本插件是薄壳，
     「定义没变但插件变了」与「插件没变但定义变了」对用户是两件事，含混会让升级决策失准；
     确实都没变，也要在结论行直说「无功能变更」，再在表里逐项写「未变」。
   - **安装一节不能给出会 404 的命令**：没发布到 npm 的版本（如 `v1.0.0` 用的是无作用域
     包名）要直说，并指向真正可用的版本或安装路径。
   - **compare 链接写之前先验**：`gh api repos/zhz8888/dsh-radeon-cloud-patcher/compare/<a>...<b> --jq .status`
     应为 `ahead`——历史被重排过，旧链接可能失效。补发到 npm 的历史版本要在 npm 链接后
     注明补发日期，别让读者以为发布当天就有。
3. 发布到 npm 前确认目标 registry：npm 可能被全局 `registry` 配置指向镜像源，
   发布前显式指定官方源，避免误发到非预期源。手动步骤与踩坑点见下文「发布到 npm」。

## 发布到 npm

### 手动发布步骤

**前提：本机 npm 的默认源是镜像**（`npm config get registry` 会打印
`https://registry.npmmirror.com`），而**镜像只读、不能发布**。所以下面每条命令都显式带官方源；
更省事的做法是只给这个 scope 固定官方源，其余包继续走镜像：

```bash
npm config set @zhz8888:registry https://registry.npmjs.org
```

**① 发布前自查**（仓库根目录）：

```bash
pnpm test && pnpm validate   # 全量离线测试 + 用 llm-pi-ai 真实 schema 校验定义
pnpm test:manifest           # 三处 DSH 版本声明一致、files 白名单覆盖所有清单指向的文件
npm pack --dry-run --registry https://registry.npmjs.org   # 打印真会传上去的文件清单
```

`files` 白名单决定包里有什么：`src/ client/ provider/ locale/ scripts/
cordis.plugin.patch.yml LICENSE README.md`——**不含** `test/` 与 `docs/`，这是有意的
（用户只需要能跑的代码与说明）。当前实测 20 个文件：1.2.1 是 17 个，1.3.0 的 19 个多出
`locale/` 下两个显示名称文件，1.4.0 又多了 `scripts/radeon-api.ps1`；1.5.0 只改定义内容，
文件数不变；1.6.0 只修改现有源码与脚本、未增删打包文件，仍是 20 个。

> 若自查时报 `EPERM … /Users/zhz/.npm/_cacache/tmp/***` 并附一句「Your cache folder contains
> root-owned files」：**那是 npm 的误报**。本机 `~/.npm` 下没有任何 root 属主文件
> （`find ~/.npm ! -user "$(id -un)"` 为空），真实原因是运行环境不允许写 `~/.npm`
> ——例如在受限沙箱里执行。换一个可写的缓存目录即可，不要照 npm 的提示去 `sudo chown`：
>
> ```bash
> npm pack --dry-run --cache /tmp/npm-cache --registry https://registry.npmjs.org
> ```

**② 登录官方源**（本机当前未登录；只需一次）：

```bash
npm login --registry https://registry.npmjs.org     # 走浏览器授权
npm whoami --registry https://registry.npmjs.org    # 应打印你的 npm 用户名
```

**③ 发布**：

```bash
npm publish --registry https://registry.npmjs.org --access public

# 开了两步验证时追加一次性口令
npm publish --registry https://registry.npmjs.org --access public --otp=123456
```

**④ 发布后核对**：

```bash
npm view @zhz8888/dsh-radeon-cloud-patcher version dist.tarball --registry https://registry.npmjs.org
dsh plugin --profile <profile> add @zhz8888/dsh-radeon-cloud-patcher   # README「安装」一节这条命令现在可用
```

### 发布时容易踩的点

- **scope 必须先归你**：`@zhz8888` 能发布的前提是 npm 用户名就是 `zhz8888`（与用户名同名的
  scope 自动归该账号）。若 `npm whoami` 打印的是别的名字，`publish` 会 403——先在 npm 上建
  同名组织，或改用自己用户名下的 scope（改包名要连带改补丁的 `name`、`export const name`、
  客户端模块的 `id` 与 README，清单见 [`ARCHITECTURE.md`](ARCHITECTURE.md) 的「改包名后要同步的位置」）。
- **scoped 包默认私有**：漏掉 `--access public` 会以失败告终；也可以在 `package.json` 里加
  `"publishConfig": { "access": "public" }` 一劳永逸。
- **版本号不可重发**：同一版本发布过即永久占用。发布前确认 `package.json` 的 `version` 与
  git tag 对齐（发完可用 `git rev-parse <tag>^{commit}` 与 `npm view <包名>@<版本> gitHead` 核对）。
- **发错号就发下一个版本，别删掉重发**：`unpublish` 后再 `publish` 复用同一个版本号是 npm
  明令禁止的；删掉某个版本只会让 `latest` 被重算成剩余版本里最大的那个，那个号也再回不来。
- **从 tag 补发历史版本要在 `git clone` 出来的目录里发，别用 linked worktree**：npm 只在
  `<目录>/.git/HEAD` 是**文件**时才写 `gitHead`（`@npmcli/package-json` 的 normalize 直接读这个
  路径），而 worktree 的 `.git` 本身就是个文件——发出来的版本没有 `gitHead`。版本元数据不可变，
  发完补不回来，核对时只能靠 tarball 内容与 tag 逐文件比对。
- **CI 里发布**用粒度访问令牌，不要用账号口令：

  ```bash
  NODE_AUTH_TOKEN=npm_xxx npm publish --registry https://registry.npmjs.org --access public
  # 或写进 ~/.npmrc：//registry.npmjs.org/:_authToken=npm_xxx
  ```

### 用 gitHead 核对「npm 版本 ↔ git tag」

npm 会把它发布时 HEAD 的提交 SHA 记在版本的 `gitHead` 里，这正是把 npm 版本与 git tag 对齐的
凭据：

```bash
npm view @zhz8888/dsh-radeon-cloud-patcher@1.2.1 gitHead --registry https://registry.npmjs.org
git rev-parse v1.2.1^{commit}        # 两者应完全一致
```
