'use strict'
// 文档数字一致性门禁：MCP 工具/资源/提示词数量必须与源码目录一致，防止手写数字漂移
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
let pass = 0, fail = 0
function ok(v, label) { if (v) { pass++; console.log('  PASS ' + label) } else { fail++; console.log('  FAIL ' + label) } }
function countBetween(src, startMark, endMark) {
  const a = src.indexOf(startMark), b = src.indexOf(endMark)
  if (a < 0 || b < 0 || b <= a) return -1
  return (src.slice(a, b).match(/\b(?:name|id|uri):\s*'/g) || []).length
}
const bridge = read('src/main/agent-bridge.ts')
const tools = countBetween(bridge, 'export const AGENT_TOOL_CATALOG', 'export const AGENT_RESOURCE_CATALOG')
const resources = countBetween(bridge, 'export const AGENT_RESOURCE_CATALOG', 'export const AGENT_PROMPT_CATALOG')
const prompts = countBetween(bridge, 'export const AGENT_PROMPT_CATALOG', 'export const AGENT_CLIENTS')
console.log('catalog:', { tools, resources, prompts })
ok(tools === 19 && resources === 2 && prompts === 5, '源码目录数量为 19/2/5')
const expected = `${tools} 工具 / ${resources} 资源 / ${prompts} 提示词`
for (const f of ['README.md', 'docs/FEATURE-MATRIX.md', 'docs/USER-GUIDE.md']) {
  const doc = read(f)
  ok(doc.includes(expected), f + ' 写明 ' + expected)
  ok(!/\b15 工具（?/.test(doc) && !doc.includes('15 工具 /') && !doc.includes('10 工具 /'), f + ' 不再残留旧工具数')
}
const pkg = JSON.parse(read('package.json'))
const fm = read('docs/FEATURE-MATRIX.md')
ok(fm.includes(`v${pkg.version}`), '功能矩阵版本与 package.json 一致（v' + pkg.version + '）')
const readme = read('README.md')
const dlVersions = Array.from(readme.matchAll(/releases\/latest\/download\/iMrocket-([0-9.]+)-/g)).map(m => m[1])
ok(dlVersions.length === 6 && dlVersions.every(v => v === pkg.version), 'README 三平台下载链接版本必须全部等于 package.json（' + pkg.version + '）')
console.log(`\nPASS=${pass} FAIL=${fail}`)
process.exit(fail ? 1 : 0)
