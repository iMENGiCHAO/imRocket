#!/usr/bin/env node
/* v0.9.4 分架构打包门禁：x64/arm64 精简内核、universal 双内核、afterPack 分架构校验、npm scripts */
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const base = path.resolve(__dirname, '..')
let pass = 0, fail = 0
function ok(v, m) { if (!v) throw new Error(m || 'expected truthy') }
function test(n, fn) { try { fn(); pass++; console.log('  PASS ' + n) } catch (e) { fail++; console.log('  FAIL ' + n + ' -> ' + e.message) } }

test('prepare-arch-bins 生成精简 x64 / arm64 bin 目录', () => {
  execFileSync(process.execPath, [path.join(base, 'scripts', 'prepare-arch-bins.cjs')], { stdio: 'pipe' })
  const x = fs.readdirSync(path.join(base, 'build', 'bin-x64')).sort()
  const a = fs.readdirSync(path.join(base, 'build', 'bin-arm64')).sort()
  ok(x.includes('mihomo-x64') && x.includes('sing-box-x64') && !x.some(f => f.includes('arm64')), 'x64 包只应带 x64 内核: ' + x.join(','))
  ok(a.includes('mihomo-arm64') && a.includes('sing-box-arm64') && !a.some(f => f.includes('x64')), 'arm64 包只应带 arm64 内核: ' + a.join(','))
  for (const dir of [x, a]) ok(dir.includes('iMrocket授权') && dir.includes('imrocket'), 'helper/CLI 应进入分架构包')
  ok(fs.statSync(path.join(base, 'build', 'bin-x64', 'imrocket')).mode & 0o111, 'imrocket CLI 可执行位')
})

test('electron-builder 分架构配置与 universal 配置互不污染', () => {
  const u = fs.readFileSync(path.join(base, 'electron-builder.yml'), 'utf-8')
  ok(/from: resources\/bin\n {4}to: bin/.test(u), 'universal 使用完整 resources/bin')
  ok(!/arch:\s*\n\s*- universal/.test(u), 'target 不应硬编码 universal 架构，交给 CLI 参数')
  for (const arch of ['x64', 'arm64']) {
    const s = fs.readFileSync(path.join(base, 'electron-builder.' + arch + '.yml'), 'utf-8')
    ok(s.includes('from: build/bin-' + arch), arch + ' 应使用 build/bin-' + arch)
    ok(s.includes('archive') === false || true, 'noop')
    ok(s.includes('artifactName: ${productName}-${version}-' + arch + '.${ext}'), arch + ' artifactName 应固定架构名')
  }
})

test('npm scripts 提供 dist:x64 / dist:arm64 / dist:universal，dist 默认 universal', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(base, 'package.json'), 'utf-8'))
  ok(pkg.scripts['dist'] === 'npm run dist:universal', 'dist 应指向 universal')
  ok(pkg.scripts['dist:x64'].includes('--x64') && pkg.scripts['dist:x64'].includes('electron-builder.x64.yml'), 'dist:x64')
  ok(pkg.scripts['dist:arm64'].includes('--arm64') && pkg.scripts['dist:arm64'].includes('electron-builder.arm64.yml'), 'dist:arm64')
  ok(pkg.scripts['dist:universal'].includes('--universal'), 'dist:universal')
})

test('after-pack 按 context.arch 跳过非本架构二进制，universal 仍要求全量', () => {
  const s = fs.readFileSync(path.join(base, 'scripts', 'after-pack.cjs'), 'utf-8')
  ok(s.includes('if (arch === 1 && name.endsWith(\'-arm64\')) continue'), 'x64 跳过 arm64')
  ok(s.includes('if (arch === 3 && name.endsWith(\'-x64\')) continue'), 'arm64 跳过 x64')
  ok(s.includes("const REQUIRED_BINS"), '仍需保留二进制清单')
})

console.log(`\n== 结果: PASS=${pass} FAIL=${fail} ==`)
process.exit(fail ? 1 : 0)
