#!/usr/bin/env node
/**
 * 集成回归测试：用 dsh-llm-pi-ai 依赖的真实 pi-ai 流解析器消费 Radeon 的 SSE 夹具。
 *
 * Radeon 的流里，思考文本放在 delta.reasoning，但首个分片还会带一个
 * delta.reasoning_content 为 null 的占位；同一流里两个字段名并存。这里不再
 * 在测试里复刻字段选择逻辑，而是直接调用上游 stream()，验证真实解析结果：
 *   - 思考块取回了完整的 reasoning 文本，没有被 null 占位挡住或重复；
 *   - 回答文本与 finish_reason 正确；
 *   - usage.reasoning 被计量；
 *   - 请求体按 provider 定义发出（模型名、reasoning_effort）。
 *
 * 用法: node test/verify-reasoning.mjs
 */
import { readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { loadProfile, PROVIDER_KEY } from '../src/index.js'

/** 本测试文件所在目录。 */
const HERE = path.dirname(fileURLToPath(import.meta.url))

/**
 * 加载 dsh-llm-pi-ai 实际使用的 pi-ai 流解析器。
 *
 * 优先按包名解析；在 pnpm 没有把传递依赖提升到仓库根时，退回到 dsh-llm-pi-ai
 * 真实安装位置旁边的依赖目录。
 *
 * @returns {Promise<Function>} pi-ai 的 stream 函数
 */
async function loadUpstreamStream() {
  try {
    const mod = await import('@earendil-works/pi-ai/api/openai-completions')
    return mod.stream
  } catch (first) {
    const entry = realpathSync(fileURLToPath(import.meta.resolve('@deepseek-ai/dsh-llm-pi-ai')))
    const fallback = path.resolve(path.dirname(entry), '../../../@earendil-works/pi-ai/dist/api/openai-completions.js')
    const mod = await import(pathToFileURL(fallback).href)
    return mod.stream
  }
}

/** 真实抓取的 SSE 流内容，含思考文本与 null 占位分片。 */
const fixture = readFileSync(path.join(HERE, 'fixtures', 'stream-reasoning.sse'), 'utf8')

/** 待检查的断言项。 */
const checks = []
/**
 * 登记一项检查。
 * @param {string} label 检查项描述
 * @param {boolean} ok 是否通过
 */
const check = (label, ok) => checks.push([label, ok])

// ── 先确认夹具本身覆盖了问题形态，并从原始增量算出期望文本 ──
let expectedThinking = ''
let expectedAnswer = ''
let sawNullPlaceholder = false
let sawDone = false
for (const line of fixture.split('\n')) {
  if (!line.startsWith('data: ')) continue
  const payload = line.slice(6).trim()
  if (payload === '[DONE]') { sawDone = true; continue }
  let frame
  try { frame = JSON.parse(payload) } catch { continue }
  const delta = frame.choices?.[0]?.delta
  if (!delta) continue
  if (delta.reasoning_content === null) sawNullPlaceholder = true
  if (typeof delta.reasoning === 'string') expectedThinking += delta.reasoning
  if (typeof delta.content === 'string') expectedAnswer += delta.content
}
check('夹具以 [DONE] 正常终止', sawDone)
check('夹具存在 reasoning_content:null 占位分片（问题前提）', sawNullPlaceholder)
check('夹具含非空思考增量', expectedThinking.length > 0)
check('夹具含非空回答增量', expectedAnswer.length > 0)

// ── 用 provider 真源里的模型字段构造 pi-ai 模型 ──
let stream
try {
  stream = await loadUpstreamStream()
} catch (error) {
  console.error('✗ 无法加载 dsh-llm-pi-ai 依赖的真实 pi-ai 流解析器：' + error.message)
  process.exit(1)
}
const provider = loadProfile()
const declared = provider.models.find((model) => model.id === 'DeepSeek-V4.1-Flash')
check('provider 真源里存在夹具对应的模型', declared !== undefined)

/** 传给真实 pi-ai 的模型描述，字段取自 provider 真源。 */
const model = {
  id: declared.id,
  name: declared.name ?? declared.id,
  api: provider.api,
  provider: PROVIDER_KEY,
  baseUrl: provider.baseURL,
  reasoning: declared.reasoningEfforts !== undefined && declared.reasoningEfforts !== false,
  input: declared.input ?? ['text'],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: declared.contextWindow ?? 128000,
  maxTokens: provider.defaultMaxTokens ?? 32768,
  compat: provider.compat,
}

/** 假 fetch 捕获请求体并返回夹具 SSE，不访问网络。 */
let captured = null
const fakeFetch = async (url, init) => {
  captured = { url: String(url), body: typeof init?.body === 'string' ? init.body : '' }
  return new Response(fixture, { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

/** 上游事件流；先迭代到结束，再取最终消息。 */
const result = stream(model, { messages: [{ role: 'user', content: 'hi' }] }, {
  apiKey: 'rc-test',
  fetch: fakeFetch,
  reasoningEffort: 'medium',
  maxRetries: 0,
})
const events = []
for await (const event of result) events.push(event)
const message = await result.result()

/** 从最终消息里取出的思考文本。 */
const thinking = message.content.filter((block) => block.type === 'thinking').map((block) => block.thinking).join('')
/** 从最终消息里取出的回答文本。 */
const answer = message.content.filter((block) => block.type === 'text').map((block) => block.text).join('')

check('真实流解析没有进入 error 状态', message.stopReason === 'stop' && message.errorMessage === undefined)
check('真实流解析产生了 thinking 增量事件', events.some((event) => event.type === 'thinking_delta'))
check('思考文本与夹具里的 reasoning 增量逐字一致（未被 null 占位挡住或重复）', thinking === expectedThinking)
check('回答文本与夹具里的 content 增量逐字一致', answer === expectedAnswer)
check('usage 计入了 reasoning_tokens', typeof message.usage?.reasoning === 'number' && message.usage.reasoning > 0)

/** 发往假 fetch 的请求体。 */
let sent = null
try { sent = JSON.parse(captured?.body ?? '') } catch { sent = null }
check('请求发往 provider 的 /chat/completions', typeof captured?.url === 'string' && captured.url.endsWith('/chat/completions'))
check('请求体使用真源里的模型 id', sent?.model === declared.id)
check('请求体按 provider 配置带上 reasoning_effort', sent?.reasoning_effort === 'medium')

let failed = 0
for (const [label, ok] of checks) {
  if (!ok) failed++
  console.log(`${ok ? '✓' : '✗'} ${label}`)
}

console.log()
console.log(`事件 ${events.length} 个 | 思考 ${thinking.length} 字 | 回答 ${JSON.stringify(answer)} | reasoning_tokens ${message.usage?.reasoning}`)
if (failed > 0) {
  console.error(`\n✗ ${failed} 项未通过`)
  process.exit(1)
}
console.log('\n✓ 全部通过 —— 真实 pi-ai 解析器从 Radeon 流中取回了思考文本')
