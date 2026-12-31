/* Electron 智能选优短名单（node-shortlist.ts）真实模块单测 */
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { execFileSync } = require('node:child_process')
const base = path.resolve(__dirname, '..')
let pass = 0, fail = 0
function ok(c, m) { if (c) { pass++; console.log('  PASS ' + m) } else { fail++; console.log('  FAIL ' + m) } }
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'imrocket-shortlist-'))
const out = path.join(tmp, 'node-shortlist.cjs')
execFileSync(path.join(base, 'node_modules/.bin/esbuild'), [path.join(base, 'src/main/node-shortlist.ts'), '--bundle', '--platform=node', '--format=cjs', '--outfile=' + out], { stdio: ['ignore', 'pipe', 'pipe'] })
const mod = require(out)
process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {} })

const names = Array.from({ length: 120 }, (_, i) => 'node-' + i)
names[95] = 'node-95 10.0MB/s'
const quality = {}
for (let i = 0; i < 8; i++) quality[names[i]] = { samples: 3, ewmaSuccess: 0.9, ewmaDelayMs: 500 + i * 10 }
// 让健康节点位于列表末尾也能被优先选入（模拟历史上千节点中后段可用节点）
for (const i of [100, 101, 102]) quality[names[i]] = { samples: 2, ewmaSuccess: 0.8, ewmaDelayMs: 300 + i }
const picked = mod.shortlistPickCandidates(names, 12, quality)
ok(picked.length === 12, '短名单长度应为 12，实际 ' + picked.length)
ok(new Set(picked).size === picked.length, '短名单不得重复')
ok(picked.includes(names[100]) && picked.includes(names[101]), '近期健康节点应优先入围（即使位于列表末尾）')
ok(picked.includes(names[95]), '名称带速度标注的节点应优先补入')
ok(picked.some((n) => names.indexOf(n) >= 100), '等距抽样应覆盖节点池后半段')
ok(mod.embeddedSpeedKB('HK 1.5MB/s') === 1536 && mod.embeddedSpeedKB('JP 690KB/s') === 690 && mod.embeddedSpeedKB('plain') === 0, '速度标注解析正确')
const small = ['a', 'b']
const copy = mod.shortlistPickCandidates(small, 12, {})
ok(copy.length === 2 && copy !== small, '不超过上限时返回等长副本')
const noQuality = mod.shortlistPickCandidates(Array.from({ length: 50 }, (_, i) => 'n' + i), 12, {})
ok(noQuality.length === 12 && noQuality.includes('n0') && noQuality.some((n) => Number(n.slice(1)) >= 35), '无质量数据时等距覆盖首尾')
console.log('PASS=' + pass + ' FAIL=' + fail)
process.exit(fail ? 1 : 0)
