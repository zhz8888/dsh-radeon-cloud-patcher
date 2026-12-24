#!/usr/bin/env node
/**
 * 补救脚本 apply-to-profile.mjs 的行为回归测试。
 *
 * 覆盖审查确认的脚本层问题：
 *   - 默认目标优先 DSH_HOME，且在 Windows 没有 HOME 时不再崩溃；
 *   - 四空格缩进的用户配置不再吞掉其它 provider；
 *   - providers 子键间的空行不再导致拒写或重复键；
 *   - CRLF 文件能定位条目，写回时保留 CRLF；
 *   - 同一文件多条 llm-pi-ai 行时更新 DSH 实际生效的最后一条。
 *
 * 用法: node test/apply-script.test.mjs
 */
import { execFileSync } from 'node:child_process'
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadProfile, PROVIDER_KEY } from '../src/index.js'
import { deepEqual } from '../src/merge.js'
import { parsePatchText } from '../src/yaml.js'

/** 本测试文件所在目录。 */
const HERE = path.dirname(fileURLToPath(import.meta.url))
/** 补救脚本路径。 */
const SCRIPT = path.join(HERE, '..', 'scripts', 'apply-to-profile.mjs')
/** 存放临时补丁与子进程输出的目录。 */
const SCRATCH = mkdtempSync(path.join(os.tmpdir(), 'apply-script-'))
/** 本项目真源定义。 */
const profile = loadProfile()

/** 逐项检查结果。 */
const checks = []
/**
 * 登记一项检查。
 * @param {string} label 检查项描述
 * @param {boolean} ok 是否通过
 */
const check = (label, ok) => checks.push([label, ok])

/** 在临时目录写一个补丁文件。 */
function fixture(name, text) {
  const file = path.join(SCRATCH, name)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, text)
  return file
}

/** 子进程运行计数，用于生成独立的输出文件。 */
let runs = 0
/**
 * 运行补救脚本并收集退出码与输出。
 *
 * 输出走文件而不是管道：受限环境禁止创建管道，普通文件重定向仍可用。
 *
 * @param {string[]} args 脚本参数
 * @param {Record<string, string>} env 额外环境变量
 * @returns {{status: number, stdout: string, stderr: string}} 运行结果
 */
function runApply(args, env = {}) {
  const outFile = path.join(SCRATCH, `out-${runs}.txt`)
  const errFile = path.join(SCRATCH, `err-${runs}.txt`)
  runs += 1
  const outFd = openSync(outFile, 'w')
  const errFd = openSync(errFile, 'w')
  let status = 0
  try {
    execFileSync(process.execPath, [SCRIPT, ...args], {
      env: { ...process.env, ...env },
      stdio: ['ignore', outFd, errFd],
      timeout: 20000,
    })
  } catch (error) {
    status = typeof error.status === 'number' ? error.status : 1
  } finally {
    closeSync(outFd)
    closeSync(errFd)
  }
  return { status, stdout: readFileSync(outFile, 'utf8'), stderr: readFileSync(errFile, 'utf8') }
}

/** 解析文件里的 llm-pi-ai 生效行并取出 providers。 */
function effectiveProviders(file) {
  const rows = parsePatchText(readFileSync(file, 'utf8'))
  const target = rows.filter((row) => row?.id === 'llm-pi-ai' && row.config !== undefined).at(-1)
  return target?.config?.providers
}

// ── 默认目标：优先 DSH_HOME，而不是 HOME ──
const homeA = path.join(SCRATCH, 'home-a')
const homeB = path.join(SCRATCH, 'home-b')
/** 两个 home 下的可合并补丁夹具。 */
const MERGEABLE = '- id: llm-pi-ai\n  config:\n    providers:\n      other-corp:\n        api: openai-completions\n'
const decoy = fixture(path.join('home-a', 'profiles', 'desktop', 'cordis.patch.yml'), MERGEABLE)
const realTarget = fixture(path.join('home-b', 'profiles', 'desktop', 'cordis.patch.yml'), MERGEABLE)
check('夹具：HOME 下的诱饵与 DSH_HOME 下的真实目标都存在', existsSync(decoy) && existsSync(realTarget))
const dshHomeRun = runApply(['--dry-run'], { HOME: homeA, DSH_HOME: homeB })
check('默认目标优先 DSH_HOME 且 --dry-run 成功', dshHomeRun.status === 0)
check('输出指向 DSH_HOME 下的目标而不是 HOME 下的诱饵',
  dshHomeRun.stdout.includes(realTarget) && !dshHomeRun.stdout.includes(decoy))
const noHomeRun = runApply(['--dry-run'], { HOME: '', DSH_HOME: homeB })
check('Windows 下 HOME 为空时不再崩溃', noHomeRun.status === 0 && noHomeRun.stdout.includes(realTarget))

// ── 四空格缩进 ──
const fourFile = fixture('four-space.yml', [
  '- id: llm-pi-ai',
  '  config:',
  '    providers:',
  '        my-corp-proxy:',
  '            displayName: 公司内部代理',
  '            api: openai-completions',
  '            models:',
  '                - id: internal-model',
  '',
].join('\n'))
const fourRun = runApply([fourFile])
const fourProviders = effectiveProviders(fourFile)
check('四空格缩进：脚本成功写入', fourRun.status === 0 && /写入完成/.test(fourRun.stdout))
check('四空格缩进：用户 provider 与新增 provider 同时存在',
  deepEqual(Object.keys(fourProviders ?? {}).sort(), ['my-corp-proxy', PROVIDER_KEY].sort()))
check('四空格缩进：用户 provider 的嵌套结构完整保留',
  fourProviders?.['my-corp-proxy']?.displayName === '公司内部代理'
  && fourProviders?.['my-corp-proxy']?.models?.[0]?.id === 'internal-model')
check('四空格缩进：新增定义与真源一致', deepEqual(fourProviders?.[PROVIDER_KEY], profile))
check('四空格缩进：自动生成了备份', /已备份/.test(fourRun.stdout))

// ── providers 子键之间有空行 ──
const blankNewFile = fixture('blank-new.yml', [
  '- id: llm-pi-ai',
  '  config:',
  '    providers:',
  '      my-corp-proxy:',
  '        api: openai-completions',
  '',
  '      zeta:',
  '        api: openai-completions',
  '',
].join('\n'))
const blankNewRun = runApply([blankNewFile])
const blankNewProviders = effectiveProviders(blankNewFile)
check('空行且无既有定义：不再断言失败，成功写入', blankNewRun.status === 0 && /写入完成/.test(blankNewRun.stdout))
check('空行且无既有定义：三个 provider 都在',
  deepEqual(Object.keys(blankNewProviders ?? {}).sort(), ['my-corp-proxy', PROVIDER_KEY, 'zeta'].sort()))

const blankExistingFile = fixture('blank-existing.yml', [
  '- id: llm-pi-ai',
  '  config:',
  '    providers:',
  '      my-corp-proxy:',
  '        api: openai-completions',
  '',
  '      radeon-cloud:',
  '        displayName: old',
  '',
].join('\n'))
const blankExistingRun = runApply(['--force', blankExistingFile])
const blankExistingProviders = effectiveProviders(blankExistingFile)
check('空行且已有旧定义：--force 后成功写入且 YAML 可解析', blankExistingRun.status === 0 && /写入完成/.test(blankExistingRun.stdout))
check('空行且已有旧定义：只有一份 radeon-cloud 且为新定义',
  deepEqual(Object.keys(blankExistingProviders ?? {}).sort(), ['my-corp-proxy', PROVIDER_KEY].sort())
  && deepEqual(blankExistingProviders?.[PROVIDER_KEY], profile))

// ── CRLF 行尾 ──
const crlfFile = fixture('crlf.yml', [
  '- id: llm-pi-ai',
  '  config:',
  '    providers:',
  '      my-corp-proxy:',
  '        api: openai-completions',
  '',
].join('\r\n'))
const crlfRun = runApply([crlfFile])
const crlfRaw = readFileSync(crlfFile, 'utf8')
const crlfProviders = effectiveProviders(crlfFile)
check('CRLF：脚本成功写入', crlfRun.status === 0 && /写入完成/.test(crlfRun.stdout))
check('CRLF：写回后仍是 CRLF，没有混入单独的 LF', crlfRaw.includes('\r\n') && !/(?<!\r)\n/.test(crlfRaw))
check('CRLF：新增 provider 与原有 provider 都在',
  deepEqual(Object.keys(crlfProviders ?? {}).sort(), ['my-corp-proxy', PROVIDER_KEY].sort())
  && deepEqual(crlfProviders?.[PROVIDER_KEY], profile))

// ── 同一文件多条 llm-pi-ai 行 ──
const duplicateFile = fixture('duplicate.yml', [
  '- id: llm-pi-ai',
  '  config:',
  '    providers:',
  '      radeon-cloud:',
  '        displayName: first',
  '- id: llm-pi-ai',
  '  config:',
  '    providers:',
  '      radeon-cloud:',
  '        displayName: last',
  '',
].join('\n'))
const duplicateRun = runApply(['--force', duplicateFile])
const duplicateRows = parsePatchText(readFileSync(duplicateFile, 'utf8'))
check('重复 llm-pi-ai 行：脚本成功写入', duplicateRun.status === 0 && /写入完成/.test(duplicateRun.stdout))
check('重复 llm-pi-ai 行：最后一条（DSH 生效行）已更新为真源定义',
  deepEqual(duplicateRows.at(-1)?.config?.providers?.[PROVIDER_KEY], profile))
check('重复 llm-pi-ai 行：前面的行保持原样',
  duplicateRows[0]?.config?.providers?.[PROVIDER_KEY]?.displayName === 'first')

const tailOnlyFile = fixture('duplicate-tail-only.yml', [
  '- id: llm-pi-ai',
  '  config:',
  '    providers:',
  '      radeon-cloud:',
  '        displayName: first',
  '- id: llm-pi-ai',
  '  config:',
  '    providers:',
  '      other-corp:',
  '        api: openai-completions',
  '',
].join('\n'))
const tailOnlyRun = runApply([tailOnlyFile])
const tailOnlyRows = parsePatchText(readFileSync(tailOnlyFile, 'utf8'))
check('末条只有其它 provider：无需 --force 也能把定义合并进生效行',
  tailOnlyRun.status === 0 && /写入完成/.test(tailOnlyRun.stdout))
check('末条只有其它 provider：其它 provider 保留且本 provider 生效',
  deepEqual(Object.keys(tailOnlyRows.at(-1)?.config?.providers ?? {}).sort(), ['other-corp', PROVIDER_KEY].sort())
  && deepEqual(tailOnlyRows.at(-1)?.config?.providers?.[PROVIDER_KEY], profile))

rmSync(SCRATCH, { recursive: true, force: true })

let failed = 0
for (const [label, ok] of checks) {
  if (!ok) failed++
  console.log(`${ok ? '✓' : '✗'} ${label}`)
}

console.log()
console.log(`共 ${checks.length} 项，未通过 ${failed} 项`)
if (failed > 0) process.exit(1)
console.log('✓ 补救脚本在默认路径、缩进、空行、CRLF 与重复行场景下均按预期工作')
