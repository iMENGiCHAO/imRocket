'use strict'
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), { execFileSync } = require('node:child_process')
let pass = 0, fail = 0
const ok = (cond, msg) => { if (cond) { pass++; console.log('  PASS ' + msg) } else { fail++; console.error('  FAIL ' + msg) } }
const root = path.resolve(__dirname, '..')
const script = path.join(root, 'scripts', 'soak-report.cjs')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhs-soak-'))
try {
  const samples = Array.from({ length: 12 }, (_, i) => ({
    t: 1700000000000 + i * 60000, rssMB: 150 + (i % 3), heapMB: 20 + i * 0.1, handles: 300 + i,
    lagMs: 2 + i * 0.2, core: true, crashBytes: 0
  }))
  const f = path.join(tmp, 'soak.json')
  fs.writeFileSync(f, JSON.stringify({ version: 1, startedAt: samples[0].t, samples }))
  const out = execFileSync(process.execPath, [script, '--file=' + f, '--out=' + path.join(tmp, 'r.json')], { encoding: 'utf-8' })
  ok(/SOAK OK: 12 条样本/.test(out), '输出有效样本摘要')
  ok(/覆盖 0.18h/.test(out), '按首尾时间计算覆盖小时数')
  ok(/峰值|峰/.test(out), '包含内存峰值')
  const r = JSON.parse(fs.readFileSync(path.join(tmp, 'r.json'), 'utf-8'))
  ok(r.summary.samples === 12 && r.summary.rssMax === 152 && r.summary.handlesTrend > 0, 'JSON 摘要字段正确')
  ok(r.summary.leakSuspect === false, '短样本不误判泄漏')
  let code = 0
  try { execFileSync(process.execPath, [script, '--file=' + f, '--require-hours=72'], { stdio: 'pipe' }) } catch (e) { code = e.status }
  ok(code === 2, '未达到 72h 覆盖要求时退出码 2')
  const f2 = path.join(tmp, 'bad.json')
  fs.writeFileSync(f2, '{bad')
  let code2 = 0
  try { execFileSync(process.execPath, [script, '--file=' + f2], { stdio: 'pipe' }) } catch (e) { code2 = e.status }
  ok(code2 === 1, '损坏 JSON 退出码 1')
  ok(/soak-report\.cjs/.test(fs.readFileSync(path.join(root, 'package.json'), 'utf-8')), 'package.json 暴露 soak:report')
} finally { fs.rmSync(tmp, { recursive: true, force: true }) }
console.log(`\nPASS=${pass} FAIL=${fail}`)
process.exit(fail ? 1 : 0)
