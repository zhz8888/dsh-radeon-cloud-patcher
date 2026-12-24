# AGENTS.md

本文件为在本仓库工作的智能体与协作者提供指引。这里只保留每次工作都必须遵守的约束、常用命令与文档入口；详细机制和操作流程见文末的[文档导航](#文档导航)。

## 这是什么

`@zhz8888/dsh-radeon-cloud-patcher` —— 一个把 AMD Radeon Cloud 接入 DeepSeek Harness 的 DSH 插件。

**核心认知：本插件不实现任何 provider 逻辑。** 传输、思考字段解析、多轮回传、用量计量全部由 DSH 自带的 `dsh-llm-pi-ai` 承担。本插件只做四件事：分发、**补丁层声明 provider 定义**、版本闸门、启动校验与 id 归属判定。

任何“顺手给 provider 加个功能”的想法都违背本项目的设计前提。

**第二条认知：插件不写用户的 profile。** 定义只活在插件自带的 `cordis.plugin.patch.yml` 里，profile 是用户的文件，本插件对它只读。这不是洁癖，而是三个需求的技术前提——设置页不出现「删除」按钮、卸载插件即删除供应商、删除供应商只能靠卸载插件（机制见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)）。

## 必守约束

- **零运行时依赖**：`package.json` 没有 `dependencies`；源码的静态 import 只用 Node 内置模块，运行时只按需加载宿主提供的 `@deepseek-ai/dsh-llm-pi-ai` schema 与 `yaml`。引入任何 npm 依赖前先问：是否破坏了「零依赖、可审计、无供应链风险」这三个卖点？
- **所有定位走 `import.meta.url`**：没有任何按包名自我解析的代码；不要引入 `require('本插件包名')` 之类的自引用。
- **provider 定义只在插件补丁层**：`provider/radeon-cloud.yml` 是唯一真源，补丁里的副本由 `pnpm sync:patch` 生成。不要往用户 profile 写 provider 定义，不要用补丁整体替换 `llm-pi-ai` 的 config，也不要统一补丁的 `id` 与 `name`（它们故意不同）。
- **版本闸门**：DSH 安装器优先读 `engines.dsh`，有它时忽略 `peerDependencies`，没有才回退检查 `@deepseek-ai/dsh` / `@deepseek-ai/dsh-*` 的 peer 范围。三处声明（`peerDependencies`、`engines.dsh`、`dsh.compatibility.dsh`）必须逐字一致；改范围后跑 `pnpm install` 刷新锁文件。
- **校验用 DSH 真实 schema**：`pnpm validate` 依次尝试 `DSH_MODULES` → 仓库 `node_modules` → macOS 桌面版应用包；插件启动时也会尝试加载真实 schema（拿不到只告警）。不要跳过校验或内联 schema 快照。
- **不手工编辑 `node_modules` 或 profile 里的文件**；上游问题从源码改。

## 常用命令

```bash
pnpm test                 # 全量离线测试
pnpm validate             # 用 llm-pi-ai 真实 schema 校验 provider 定义（升级 DSH 后必跑）
pnpm sync:patch           # 把 provider/radeon-cloud.yml 同步进补丁生成区块
pnpm probe --only <模型>  # 实测单个模型的思考档位（需密钥）
```

改完代码至少跑 `pnpm test && pnpm validate`；改了 `provider/radeon-cloud.yml` 还要跑 `pnpm sync:patch`，否则补丁里的副本会漂。分项测试、安装补救、dry-run 与 PowerShell 对等性等完整命令见 [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)。

## 改动规则

- **测试用自研 runner**：`test/` 下全是手写计数式 runner，项目没有测试框架。新增测试沿用现有写法，不要引入 `node:test` 或断言库。
- **改 provider 定义**：`reasoningEfforts` 只能实测（模型目录的该字段不可信，也不能凭模型名互推）；非推理模型写 `reasoningEfforts: false`。流程：改定义 → `pnpm validate` → `pnpm sync:patch`。详见 [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)。

## 代码风格

- 注释用中文，说明「为什么」而非「做了什么」
- 不引入抽象层：`src/` 与 `client/` 合计约 950 行，薄壳的价值在于可读完
- 错误信息要可操作——告诉用户下一步做什么，而不是描述失败原因
- 新增依赖、新增外部服务、新增平台特定逻辑，都需要先质疑其必要性
- **行尾由 `.gitattributes` 固化**：文本文件一律 LF，只有 `*.ps1` 检出为 CRLF。这不是风格洁癖——`.sh` 一旦带 CRLF，bash 会把 `\r` 当成 token 的一部分直接报语法错误；新增文件不要手工改行尾，也不要在编辑器里关掉自动识别
- 客户端补丁只做「隐藏一个标签」这种量级的事；一旦需要在浏览器里做逻辑，
  先回头质疑需求本身，而不是把 `client/client.js` 养大

## 提交规范

Conventional Commits：type 与 scope 用英文，subject 与 body 用中文。**本仓库历史不使用 scope**（见 `git log`）。

一次提交一个逻辑改动。用户可见的错误修复（`fix`）与文档同步（`docs`）分开提交，便于日后区分真实缺陷与文档维护。

## 发版

版本号与文档同步后提交，再打轻量 tag、创建 GitHub Release；各版本保持固定的 Release 栏目结构，正文用中文讲清「为什么」。发布 npm 前确认目标 registry。步骤、模板与 npm 发布见 [docs/RELEASING.md](docs/RELEASING.md)，投稿到插件市场见 [docs/MARKET-SUBMISSION.md](docs/MARKET-SUBMISSION.md)。

## 不要做的事

- ❌ 给 provider 加功能（越界，由 `dsh-llm-pi-ai` 负责）
- ❌ 往用户 profile 里写 provider 定义（定义归插件的补丁层；补救路径要用户显式执行）
- ❌ 用补丁整体替换 `llm-pi-ai` 的 config（会抹掉用户配置；插件层声明会被它盖掉，这正是启动看护要抓的情况）
- ❌ 改了 `provider/radeon-cloud.yml` 却忘了 `pnpm sync:patch`（补丁里的副本会与真源脱节）
- ❌ 在插件启动时写用户 profile（有竞态风险，故设计为只读判定 + 响亮失败）
- ❌ 让「一致即放行」的判定退化成「有声明就失败」（设置页每保存一次都会物化一份副本，那会让插件在正常操作后起不来）
- ❌ 统一 `id` 与 `name`（它们故意不同）
- ❌ 删掉 `exports` 里的 `./locale/*.json`、或往 `locale/` 放非语言文件的 JSON（插件页会静默回落成 npm 包名，没有任何报错）
- ❌ 给 `@deepseek-ai/cordis` 加上界（它不参与闸门，却是 pnpm 的 peer——写死上界会在 cordis 升大版本时卡住安装，和 DSH 范围当初的问题一模一样）
- ❌ 手工编辑 `node_modules` 或 profile 里的文件（改上游要从源码改）

## 文档导航

仓库只留必要的当前状态文档，过程叙述、实测记录、决策依据与外部实现分析不进仓库。所有文档都必须与代码一致；描述历史或过程的段落一旦与现状冲突，直接改写成现状。

- [README.md](README.md) —— 用户入口：安装、使用、已知限制与归属判定
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) —— 架构约束、补丁层设计、版本闸门、客户端与 locale 约束、schema 校验、allowBuilds、改包名同步点与代码地图
- [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) —— 完整命令清单、自研测试 runner、改动 `provider/radeon-cloud.yml` 的流程
- [docs/RELEASING.md](docs/RELEASING.md) —— 发版步骤、npm 发布、GitHub Release 模板与 gitHead 核对
- [docs/MARKET-SUBMISSION.md](docs/MARKET-SUBMISSION.md) —— 投稿到 awesome-dsh-plugin 的照做流程：条目格式、收录要求、可选展示项、投稿前自查与评审关注点
