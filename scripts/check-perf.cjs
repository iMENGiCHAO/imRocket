#!/usr/bin/env node
/**
 * 性能回归门禁（读取 bench-startup.cjs 输出 JSON）。
 * 共享 CI 机器噪声大，阈值故意宽松，用来拦住「首屏/内存翻倍」这类灾难性回退；
 * 产品目标（≤2s 首屏、≤300MB 内存）在发布前用真实安装包另行验收。
 * 用法：node scripts/check-perf.cjs [--file=docs/benchmarks/ci-startup-bench.json] [--max-ready=15000] [--max-rss=600] [--max-dcl=5000]
 */
const fs = require('node:fs')
const path = require('node:path')
const root = path.resolve(__dirname, '..')
const arg = (name, def) => {
  const hit = process.argv.find(a => a === '--' + name || a.startsWith('--' + name + '='))
  if (!hit) return def
  return hit === '--' + name ? true : hit.slice(name.length + 3)
}
const file = path.resolve(root, String(arg('file', 'docs/benchmarks/ci-startup-bench.json')))
const maxReady = Number(arg('max-ready', 15000))
const maxRss = Number(arg('max-rss', 600))
const maxDcl = Number(arg('max-dcl', 5000))
let data
try { data = JSON.parse(fs.readFileSync(file, 'utf-8')) } catch (e) {
  console.error('PERF FAIL: 无法读取基准文件 ' + file + ' — ' + e.message)
  process.exit(1)
}
const a = data.avg || {}
const problems = []
if (!(a.readyMs > 0)) problems.push('readyMs 缺失')
else if (a.readyMs > maxReady) problems.push(`readyMs ${a.readyMs} > ${maxReady}`)
if (!(a.processTreeRssMB > 0)) problems.push('processTreeRssMB 缺失')
else if (a.processTreeRssMB > maxRss) problems.push(`processTreeRssMB ${a.processTreeRssMB} > ${maxRss}`)
if (a.pageDclMs > maxDcl) problems.push(`pageDclMs ${a.pageDclMs} > ${maxDcl}`)
console.log(`PERF ${problems.length ? 'FAIL' : 'PASS'}: ready=${a.readyMs}ms dcl=${a.pageDclMs}ms rss=${a.processTreeRssMB}MB footprint=${a.processTreeFootprintMB}MB procs=${a.processCount} file=${path.relative(root, file)}`)
if (problems.length) {
  for (const p of problems) console.error('  - ' + p)
  process.exit(1)
}
