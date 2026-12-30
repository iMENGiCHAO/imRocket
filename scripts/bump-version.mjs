#!/usr/bin/env node
/**
 * 统一升级版本号：package.json 是唯一版本源，其余位置按固定锚点同步。
 * 用法：node scripts/bump-version.mjs patch|minor|major|x.y.z [--dry-run]
 * 所有锚点在内存中校验并替换成功后才会统一落盘；任一锚点缺失则不改任何文件。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const target = args.find((a) => !a.startsWith('--')) || ''

function read(rel) {
  return fs.readFileSync(path.join(root, rel), 'utf8')
}

const pkgPath = 'package.json'
const pkg = JSON.parse(read(pkgPath))
const oldVersion = String(pkg.version || '')
if (!/^\d+\.\d+\.\d+$/.test(oldVersion)) {
  console.error('package.json 当前版本不是 x.y.z：' + oldVersion)
  process.exit(1)
}

function nextVersion(cur, kind) {
  if (/^\d+\.\d+\.\d+$/.test(kind)) return kind
  const [major, minor, patch] = cur.split('.').map(Number)
  if (kind === 'major') return `${major + 1}.0.0`
  if (kind === 'minor') return `${major}.${minor + 1}.0`
  if (kind === 'patch' || kind === '') return `${major}.${minor}.${patch + 1}`
  console.error('未知版本类型：' + kind + '（支持 patch / minor / major / x.y.z）')
  process.exit(1)
}

const newVersion = nextVersion(oldVersion, target)
if (newVersion === oldVersion) {
  console.error('新版本号与当前版本相同：' + newVersion)
  process.exit(1)
}
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const OLD = esc(oldVersion)
const NEW = newVersion
const pending = new Map()
const changed = []

function current(rel) {
  return pending.has(rel) ? pending.get(rel) : read(rel)
}

function replaceExact(rel, from, label) {
  const src = current(rel)
  let hits = 0
  const out = src.replace(from, (m) => {
    hits += 1
    return hits === 1 ? m.replace(oldVersion, NEW) : m
  })
  if (hits === 0) {
    console.error(`[bump] 锚点缺失：${rel} -> ${label}`)
    process.exit(1)
  }
  pending.set(rel, out)
  changed.push(`${rel}: ${label}`)
}


function replaceAll(rel, from, label) {
  const src = current(rel)
  let hits = 0
  const out = src.replace(new RegExp(from.source, 'g'), (m) => {
    hits += 1
    return m.replace(oldVersion, NEW)
  })
  if (hits === 0) {
    console.error(`[bump] 锚点缺失：${rel} -> ${label}`)
    process.exit(1)
  }
  pending.set(rel, out)
  changed.push(`${rel}: ${label} (${hits})`)
}

// 1) package.json / package-lock.json
{
  const src = current(pkgPath)
  pending.set(pkgPath, src.replace(/("version":\s*")[^"]+(")/, `$1${NEW}$2`))
  changed.push(`${pkgPath}: version ${oldVersion} -> ${NEW}`)
}
{
  const rel = 'package-lock.json'
  const lines = current(rel).split('\n')
  let hits = 0
  for (let i = 0; i < lines.length && hits < 2; i++) {
    if (lines[i].includes(`"version": "${oldVersion}"`)) {
      lines[i] = lines[i].replace(oldVersion, NEW)
      hits++
    }
  }
  if (hits < 2) {
    console.error('[bump] package-lock.json 顶层版本锚点不足：' + hits)
    process.exit(1)
  }
  pending.set(rel, lines.join('\n'))
  changed.push(`${rel}: 顶层版本 (${hits})`)
}

// 2) 原生壳 / 本地 MCP 兜底版本
replaceExact('native/shell/AppUI.swift', new RegExp(`(\\?\\? ")${OLD}(")`), 'appVersion 兜底')
replaceExact('native/shell/Engine.swift', new RegExp(`(\\?\\? ")${OLD}(")`), 'currentAppVersion 兜底')
replaceExact('resources/bin/imrocket-mcp.cjs', new RegExp(`(const VERSION = ')${OLD}(')`), 'MCP VERSION')

// 3) 文档与状态徽章
replaceExact('README.md', new RegExp(`(release-v)${OLD}(-)`), 'Release badge')
replaceAll('README.md', new RegExp(`(iMrocket-)${OLD}(-universal\\.dmg)`), 'DMG 文件名')
replaceAll('README.md', new RegExp(`(iMrocket-)${OLD}(-win-x64-setup\\.exe)`), 'Windows 安装包文件名')
replaceAll('README.md', new RegExp(`(iMrocket-)${OLD}(-win-x64\\.zip)`), 'Windows 便携包文件名')
replaceAll('README.md', new RegExp(`(iMrocket-)${OLD}(-linux-x86_64\\.AppImage)`), 'Linux AppImage 文件名')
replaceAll('README.md', new RegExp(`(iMrocket-)${OLD}(-linux-amd64\\.deb)`), 'Linux deb 文件名')
replaceAll('README.md', new RegExp(`(iMrocket-)${OLD}(-linux-x64\\.tar\\.gz)`), 'Linux tar.gz 文件名')
replaceExact('docs/FEATURE-MATRIX.md', new RegExp(`(对应版本：v)${OLD}(（)`), '功能矩阵版本')
replaceExact('docs/USER-GUIDE.md', new RegExp(`(本文对应 \\*\\*v)${OLD}(\\*\\*)`), '用户指南版本')
replaceExact('docs/ARCHITECTURE.md', new RegExp(`(对应版本 \\*\\*v)${OLD}(\\*\\*)`), '架构文档版本')
replaceExact('docs/CROSS-PLATFORM.md', new RegExp(`(现状（v)${OLD}( 基线）)`), '跨平台文档基线')
replaceExact('docs/VERSIONING.md', new RegExp(`(确认当前版本（\`)${OLD}(\`）)`), '版本管理当前基线')
replaceExact('docs/VERSIONING.md', new RegExp(`(fix/)${OLD}(-\\*)`), '版本管理分支模板')
replaceExact('docs/VERSIONING.md', new RegExp(`(feat/)${OLD}(-\\*)`), '版本管理分支模板')
replaceExact('.agents/skills/imrocket-iteration/SKILL.md', new RegExp(`(核对 v)${OLD}( 基线)`), 'Skill 触发描述')
replaceExact('.agents/skills/imrocket-iteration/SKILL.md', new RegExp(`(基线为 \`)${OLD}(\`)`), 'Skill 版本基线')
replaceExact('.agents/skills/imrocket-iteration/SKILL.md', new RegExp(`(fix/)${OLD}(-\\*)`), 'Skill 分支模板')

// 4) 版本相关测试与发布工作流示例
replaceExact('tests/hardening.test.cjs', new RegExp(`(pkg\\.version === ')${OLD}(')`), '版本断言')
replaceExact('.github/workflows/release-dmg.yml', new RegExp(`(default: 'v)${OLD}(')`), '默认 tag')
replaceExact('.github/workflows/release-dmg.yml', new RegExp(`(e\\.g\\. v)${OLD}(\\))`), '示例 tag')
replaceExact('.github/workflows/release-manifest.yml', new RegExp(`(e\\.g\\. v)${OLD}(\\))`), '示例 tag')

if (!dryRun) {
  for (const [rel, text] of pending) fs.writeFileSync(path.join(root, rel), text)
}
console.log(`[bump] ${oldVersion} -> ${NEW}${dryRun ? ' (dry-run)' : ''}`)
for (const c of changed) console.log('  - ' + c)