#!/usr/bin/env node
/*
 * 核心纯逻辑热路径基准（无需启动 Electron / 不触碰系统代理）。
 * 用于对同一份输入比较改动前后的解析、配置生成与智能选优短名单耗时。
 * 用法：node scripts/bench-core-hotpaths.cjs [--root <仓库根>] [--runs 3] [--json]
 */
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { performance } = require('node:perf_hooks')
const repo = path.resolve(__dirname, '..')
const esbuild = require(path.join(repo, 'node_modules', 'esbuild'))
const vm = require('node:vm')

const argv = process.argv.slice(2)
const opt = { root: repo, runs: 3, json: false }
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--root') opt.root = path.resolve(argv[++i])
  else if (argv[i] === '--runs') opt.runs = Math.max(1, Number(argv[++i]) || 1)
  else if (argv[i] === '--json') opt.json = true
}
const ROOT = opt.root
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'imrocket-bench-core-'))
fs.writeFileSync(path.join(TMP, 'settings.json'), JSON.stringify({ mode: 'rule', mixedPort: 7897, controllerPort: 9090, kernel: 'mihomo' }))
process.on('exit', () => { try { fs.rmSync(TMP, { recursive: true, force: true }) } catch { /* ignore */ } })

function loadTs(rel) {
  const out = esbuild.buildSync({
    entryPoints: [path.join(ROOT, rel)], bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent',
    external: ['electron'], absWorkingDir: ROOT
  }).outputFiles[0].text
  const mod = { exports: {} }
  vm.runInThisContext('(function(exports,module,require){' + out + '\n})')(mod.exports, mod, (id) => id === 'electron'
    ? { app: { isPackaged: false, getPath: () => TMP, getAppPath: () => ROOT, getName: () => 'iMrocket' } }
    : require(id))
  return mod.exports
}

const sub = loadTs('src/main/subscription.ts')
const shortlist = loadTs('src/main/node-shortlist.ts')
const median = (arr) => { const s = arr.slice().sort((a, b) => a - b); return s[Math.floor(s.length / 2)] }
const round = (n) => Math.round(n * 100) / 100

function timeOnce(fn) { const t = performance.now(); fn(); return performance.now() - t }

const out = { node: process.version, root: ROOT, runs: opt.runs }
const NODES = 1000, BIG = 5000
const makeNodes = (n) => Array.from({ length: n }, (_, i) => ({
  name: 'Node-' + i, type: 'ss', server: '192.0.2.' + (i % 250 + 1), port: 20000 + (i % 20000), cipher: 'aes-128-gcm', password: 'p'
}))
const settings = { mode: 'rule', mixedPort: 7897, controllerPort: 9090, autoRename: true, groups: [], customRules: [], scenes: [], dns: {}, proxyChains: {} }
const nodes1k = makeNodes(NODES), nodes5k = makeNodes(BIG)
const content1k = nodes1k.map((p) => sub.toNodeUri(p)).join('\n')

// 预热
sub.parseSubscriptionText(content1k)
sub.buildConfig(nodes1k, [], settings, [])
sub.buildSingboxConfig(nodes1k, [], settings, [], { userData: TMP, geoDirs: [] })
shortlist.shortlistPickCandidates(nodes1k.map((p) => p.name), 24, {})

out.parse1000Ms = median(Array.from({ length: opt.runs }, () => timeOnce(() => sub.parseSubscriptionText(content1k))))
out.buildConfig1000Ms = median(Array.from({ length: opt.runs }, () => timeOnce(() => sub.buildConfig(nodes1k, [], settings, []))))
out.buildConfig5000Ms = median(Array.from({ length: opt.runs }, () => timeOnce(() => sub.buildConfig(nodes5k, [], settings, []))))
out.buildSingbox1000Ms = median(Array.from({ length: opt.runs }, () => timeOnce(() => sub.buildSingboxConfig(nodes1k, [], settings, [], { userData: TMP, geoDirs: [] }))))
out.buildSingbox5000Ms = median(Array.from({ length: opt.runs }, () => timeOnce(() => sub.buildSingboxConfig(nodes5k, [], settings, [], { userData: TMP, geoDirs: [] }))))
// 链式配置：所有节点（除最后一个）都通过 detour/dialer-proxy 指向最后一个节点。
// 旧 sing-box 实现对每个节点做 proxies.some 线性查找，目标位于列表末尾时退化为 O(n²)。
const chainSettings = { ...settings, proxyChains: Object.fromEntries(nodes5k.slice(0, -1).map((p) => [p.name, nodes5k[nodes5k.length - 1].name])) }
out.buildConfigChains5000Ms = median(Array.from({ length: opt.runs }, () => timeOnce(() => sub.buildConfig(nodes5k, [], chainSettings, []))))
out.buildSingboxChains5000Ms = median(Array.from({ length: opt.runs }, () => timeOnce(() => sub.buildSingboxConfig(nodes5k, [], chainSettings, [], { userData: TMP, geoDirs: [] }))))
const subs = [{ id: 's1', name: 'bench', content: content1k, nodeCount: NODES }]
out.rebuildAll1000Ms = median(Array.from({ length: opt.runs }, () => timeOnce(() => sub.rebuildAll(subs, settings))))
out.rebuildAllSingbox1000Ms = median(Array.from({ length: opt.runs }, () => timeOnce(() => sub.rebuildAllSingbox(subs, settings, { userData: TMP, geoDirs: [] }))))

const names20k = Array.from({ length: 20000 }, (_, i) => 'N-' + i)
const namesSpeed = names20k.map((n, i) => (i % 100 === 0 ? n + ' 10.5MB/s' : n))
const ITERS = 20
out.shortlist20kMsPerCall = round(timeOnce(() => { for (let i = 0; i < ITERS; i++) shortlist.shortlistPickCandidates(names20k, 24, {}) }) / ITERS)
out.shortlistSpeed20kMsPerCall = round(timeOnce(() => { for (let i = 0; i < ITERS; i++) shortlist.shortlistPickCandidates(namesSpeed, 24, {}) }) / ITERS)
out.shortlistDup = shortlist.shortlistPickCandidates(['a', 'a', 'b'], 10, {})

if (opt.json) console.log(JSON.stringify(out, null, 2))
else {
  console.log('node ' + out.node + '  root ' + ROOT)
  console.log('parse1000=' + round(out.parse1000Ms) + 'ms  buildConfig1000=' + round(out.buildConfig1000Ms) + 'ms  buildConfig5000=' + round(out.buildConfig5000Ms) + 'ms')
  console.log('buildSingbox1000=' + round(out.buildSingbox1000Ms) + 'ms  buildSingbox5000=' + round(out.buildSingbox5000Ms) + 'ms')
  console.log('chains5000: buildConfig=' + round(out.buildConfigChains5000Ms) + 'ms  buildSingbox=' + round(out.buildSingboxChains5000Ms) + 'ms')
  console.log('rebuildAll1000=' + round(out.rebuildAll1000Ms) + 'ms  rebuildAllSingbox1000=' + round(out.rebuildAllSingbox1000Ms) + 'ms')
  console.log('shortlist20k=' + out.shortlist20kMsPerCall + 'ms/call  shortlistSpeed20k=' + out.shortlistSpeed20kMsPerCall + 'ms/call  smallDup=' + JSON.stringify(out.shortlistDup))
}
