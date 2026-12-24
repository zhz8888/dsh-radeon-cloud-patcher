#!/usr/bin/env node
/**
 * probe-efforts.mjs 的参数校验回归测试。
 *
 * --interval 是请求之间的节流间隔；非数字、零、负数或缺少取值如果被当成
 * NaN/0 放过去，throttle() 就不再等待，探针会突发请求并触发大量 429。
 * 这些非法参数必须在访问模型目录之前报错退出。
 *
 * 用法: node test/probe-args.test.mjs
 */
import { execFileSync } from 'node:child_process'
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** 本测试文件所在目录。 */
const HERE = path.dirname(fileURLToPath(import.meta.url))
/** 待测脚本。 */
const SCRIPT = path.join(HERE, '..', 'scripts', 'probe-efforts.mjs')
/** 存放子进程 stdout/stderr 的临时目录。 */
const SCRATCH = mkdtempSync(path.join(os.tmpdir(), 'probe-args-'))

/** 逐项检查结果。 */
const checks = []
/**
 * 登记一项检查。
 * @param {string} label 检查项描述
 * @param {boolean} ok 是否通过
 */
const check = (label, ok) => checks.push([label, ok])

/** 非法 --interval 用例。 */
const CASES = [
  ['非数字', ['--interval', 'abc']],
  ['零', ['--interval', '0']],
  ['负数', ['--interval', '-100']],
  ['缺少取值', ['--interval']],
  ['后面紧跟另一个选项', ['--interval', '--only', 'DeepSeek-V4.1-Flash']],
]

for (const [index, [name, args]] of CASES.entries()) {
  const outFile = path.join(SCRATCH, `out-${index}.txt`)
  const errFile = path.join(SCRATCH, `err-${index}.txt`)
  const outFd = openSync(outFile, 'w')
  const errFd = openSync(errFile, 'w')
  let status = 0
  try {
    // 输出走文件而不是管道：部分受限环境禁止创建管道，但普通文件重定向仍可用。
    execFileSync(process.execPath, [SCRIPT, ...args], { stdio: ['ignore', outFd, errFd], timeout: 10000 })
  } catch (error) {
    status = typeof error.status === 'number' ? error.status : 1
  } finally {
    closeSync(outFd)
    closeSync(errFd)
  }
  const stdout = readFileSync(outFile, 'utf8')
  const stderr = readFileSync(errFile, 'utf8')
  check(`${name}：退出码为 1`, status === 1)
  check(`${name}：错误信息指明 --interval 需要大于 0 的毫秒数`,
    /--interval/.test(stderr) && /大于 0 的毫秒数/.test(stderr))
  check(`${name}：在访问模型目录前就退出`, !/探测/.test(stderr) && !/探测/.test(stdout))
}

rmSync(SCRATCH, { recursive: true, force: true })

let failed = 0
for (const [label, ok] of checks) {
  if (!ok) failed++
  console.log(`${ok ? '✓' : '✗'} ${label}`)
}

console.log()
console.log(`共 ${checks.length} 项，未通过 ${failed} 项`)
if (failed > 0) process.exit(1)
console.log('✓ probe-efforts 的 --interval 非法参数会在访问网络前被拒绝')
