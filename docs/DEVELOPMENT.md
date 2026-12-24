# 开发与测试

本文承接 [`AGENTS.md`](../AGENTS.md) 的开发细节：完整命令清单、自研测试 runner 的约定，以及改动 `provider/radeon-cloud.yml` 的正确流程。架构原理见 [`ARCHITECTURE.md`](ARCHITECTURE.md)。

## 常用命令

```bash
pnpm test                 # 全量：清单不变式 / 插件页元信息 / 合并语义 / 文本级合并 / 所有权判定 / 启动看护 / 补救脚本 / 补丁一致性 / 客户端补丁 / 探针参数 / PowerShell 对等性 / 真实流解析
pnpm test:manifest        # 三处 DSH 版本声明一致、无上界、清单指向的文件都存在
pnpm test:meta            # 插件页显示名称：locale 文件形状、exports 解析、files 白名单
pnpm test:merge           # 合并语义 + 文本级合并 + 所有权判定（离线、不碰 DSH 运行时）
pnpm test:guard           # 启动看护的四种归属结局 + dynamic 跳过
pnpm test:apply           # 补救脚本：默认路径、缩进、空行、CRLF、重复行
pnpm test:probe           # probe-efforts 的 --interval 参数校验
pnpm test:patch           # 补丁与定义真源一致 + 客户端补丁注入的规则
pnpm test:reasoning       # 用真实 pi-ai 流解析器消费 SSE 夹具（离线）
pnpm test:ps1             # PowerShell 7 助手与 bash 助手的对等性（含行为层，需 pwsh）
pnpm sync:patch           # 把 provider/radeon-cloud.yml 同步进补丁的生成区块
pnpm validate             # 用 llm-pi-ai 真实 schema 校验 provider 定义
pnpm probe                # 实测各模型思考档位（需密钥，会打真实 API）
pnpm install:profile:dry  # 补救路径：演练合并进 profile，只打印不写入
pnpm install:profile      # 补救路径：实际写入（自动备份，冲突时拒绝覆盖）
```

改完代码至少跑 `pnpm test && pnpm validate`；**改了 `provider/radeon-cloud.yml` 还要跑 `pnpm sync:patch`**，否则补丁里的副本会漂。**改了 DSH 兼容范围（`peerDependencies`、`engines.dsh`、`dsh.compatibility.dsh`）要三处同改并跑 `pnpm install` 刷新锁文件**（锁文件里记着 specifier，不同步会让 `--frozen-lockfile` 失败）。`pnpm validate` 用真实 schema 能发现「上游把字段改了名」，**升级 DSH 后务必跑一次**。

## 测试用自研 runner，不是 node:test

`test/` 下的文件全是手写的计数式 runner——逐项检查、累加失败数、结束时
`if (failed > 0) process.exit(1)`。**项目没有引入任何测试框架**：

```bash
grep -rn "node:test\|node:assert" test/   # 无匹配
```

新增测试请沿用现有写法，不要引入 `node:test` 或断言库，否则与既有风格割裂，
且 `pnpm test` 里的退出码约定会失效（CI 依赖非零退出表示失败）。

所有测试都不碰网络：`verify-reasoning.mjs` 用 dsh-llm-pi-ai 依赖的真实 pi-ai 流解析器消费 `test/fixtures/` 里的抓取流，并用假 fetch 拦住请求。
`patch-sync.test.mjs` 与 `client-patch.test.mjs` 里的「不漂」断言是刻意设计的：
前者要求生成器再跑一遍**逐字符**不产生改动，后者用 `node:vm` 在桩环境里真跑一遍客户端补丁。

## 改动 provider/radeon-cloud.yml 的正确流程

模型的 `reasoningEfforts` 档位表**不能从 API 推断**——模型目录接口的
`reasoningEfforts` 字段不可信（2026-12-24 实测 `Muse-Glimmer-1.5-30B` 只列 4 档，
实际七档全收），档位只能逐模型实测：

```bash
pnpm probe --only Qwen3.8-27B   # 单模型实测
pnpm probe                        # 全量实测
./scripts/radeon-api.sh GET /models   # 只拉模型目录（目录里的 reasoningEfforts 不可信，不能替代实测）
./scripts/radeon-api.ps1 GET /models  # 同上，PowerShell 7（Windows 上没有 bash 时用）
```

两个助手脚本遵守同一份输出契约：响应体走标准输出，状态码走标准错误的
`---HTTP <code>---` 标记，非 2xx 也照常返回（退出码 0）。`probe-efforts.mjs`
在 Windows 上会自动改用 `.ps1`，因此**改其中一个必须同步改另一个**；
`pnpm test:ps1` 会断言两个脚本的环境变量、默认端点与标记一致，并在两种实现
都能跑时逐字比对协议输出。

改完定义后跑 `pnpm validate` 确认 schema 合法，**再跑 `pnpm sync:patch` 把定义同步进
`cordis.plugin.patch.yml` 的生成区块**（忘了这一步，装上去的还是旧定义；
`pnpm test:patch` 会拦住这种漂移）。**不要凭模型名推测档位**——
哪些模型接受 `none`（能关闭思考）、哪些不接受、哪些根本不返回分离思考，全是实测结论。
连同一厂商、名字相近的模型也不能互推：`Qwen3.8-27B` 只认
`none/low/medium/xhigh`，`Qwen3.8-Flash-Next` 与 `Qwen4-35B-A3B` 却接受全档；
`Hy4.1-flash` 拒绝 `minimal` 与 `low`，而 `Muse-Glimmer-1.5-30B` 接受全档。
**档位会随上游部署变化**——
`MiniCPM5-2B` 曾实测不返回分离思考（据此声明为非推理模型），
2026-12-15 复测已能返回，于是恢复全档声明。

只有 `200` 是「接受」，`400`/`422` 是「拒绝」。**`429` 与 `5xx` 都不是档位结论**——
前者是限流，后者是上游偶发故障（`504` 被包装成 `500`）。`probe-efforts.mjs` 会自动重测
这两类响应，因此全量实测的真实耗时可能是「模型数 × 档位数 × 间隔」的数倍，
不要因为它跑得久就以为卡住了。

非推理模型写 `reasoningEfforts: false`，不是空对象，也不是省略。
