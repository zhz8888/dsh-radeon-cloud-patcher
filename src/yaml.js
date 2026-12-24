/**
 * 定位 YAML 解析器。
 *
 * `yaml` 不在本插件自己的依赖声明里，装进 DSH profile 后由宿主环境提供，
 * 可直接解析。但在以下场景下按包名解析会失败，此时依次回退到显式路径：
 *   - 在未执行 pnpm install 的干净检出里直接运行脚本与测试；
 *   - 某些裁剪过的宿主环境没有把 yaml 提升到包名可解析的位置。
 *
 * 回退路径可用环境变量 DSH_MODULES 覆盖，指向一个 node_modules 目录。
 */
import { createRequire } from 'node:module'

/** 依次尝试的 yaml 模块位置。 */
const CANDIDATES = [
  'yaml',
  process.env.DSH_MODULES ? `${process.env.DSH_MODULES}/yaml` : undefined,
  '/Applications/DSH Desktop.app/Contents/Resources/app/node_modules/yaml',
].filter(Boolean)

/**
 * 解析出一个可用的 yaml 模块。
 *
 * @returns {{ parse: (text: string) => any, stringify: (value: any) => string }} yaml 模块
 * @throws {Error} 所有候选位置都不可用时抛出
 */
export function loadYaml() {
  const require = createRequire(import.meta.url)
  for (const candidate of CANDIDATES) {
    try {
      return require(candidate)
    } catch {
      // 换下一个候选位置
    }
  }
  throw new Error(
    '@zhz8888/dsh-radeon-cloud-patcher: 找不到 yaml 模块。请确认本插件已装进 DSH profile，' +
    '或用环境变量 DSH_MODULES 指向一个包含 yaml 的 node_modules 目录。',
  )
}

/** DSH 补丁文件里的 JavaScript 表达式标签。 */
const JS_TAG = 'tag:yaml.org,2002:js'

/**
 * 按 DSH 的补丁方言解析 YAML 文本。
 *
 * 普通 yaml.parse 会把 !!js 当成未知标签：轻则解析成字符串，重则直接报语法错。
 * DSH 自己用 customTags 把它解析为 { __jsExpr: source }，这里必须使用同一方言，
 * 否则所有权判定里的 dynamic 分支永远看不到表达式。
 *
 * @param {string} text YAML 文本
 * @returns {any} 解析结果
 * @throws {Error} 语法错误、未知标签等解析告警时抛出
 */
export function parsePatchText(text) {
  const { parseDocument } = loadYaml()
  const document = parseDocument(text, {
    schema: 'core',
    customTags: [{
      tag: JS_TAG,
      resolve: (source) => ({ __jsExpr: source }),
    }],
  })
  const problem = document.errors[0] ?? document.warnings[0]
  if (problem !== undefined) throw problem
  return document.toJS()
}
