#!/usr/bin/env node
/* 全量英文界面门禁：所有模板静态文案、模板表达式字面量、脚本提示与混合动态文本节点
 * 在 en 模式下不得残留中文；并校验动态节点更新后不会回写旧原文。
 * 运行: node tests/i18n-full.test.cjs
 */
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { createRequire } = require('node:module')
const base = path.resolve(__dirname, '..')
const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')
const vc = req('@vue/compiler-sfc')
const cd = req('@vue/compiler-dom')
const ts = req('typescript')
const yaml = req('js-yaml')
let pass = 0, fail = 0
const failures = []
function ok(v, m) { if (!v) throw new Error(m || 'expected truthy') }
function eq(a, b, m) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((m || 'not equal') + ': ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)) }
function test(n, fn) { try { fn(); pass++; console.log('  PASS ' + n) } catch (e) { fail++; failures.push(n + ': ' + e.message); console.log('  FAIL ' + n + ' -> ' + e.message) } }
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-i18n-'))
process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {} })

async function compileI18n() {
  const out = path.join(tmp, 'i18n.cjs')
  await esbuild.build({
    entryPoints: [path.join(base, 'src/renderer/src/i18n.ts')], bundle: true, platform: 'node', format: 'cjs', outfile: out,
    plugins: [{
      name: 'vue-stub',
      setup(b) {
        b.onResolve({ filter: /^vue$/ }, () => ({ path: 'vue', namespace: 'vue-stub' }))
        b.onLoad({ filter: /.*/, namespace: 'vue-stub' }, () => ({ contents: 'const ref=(v)=>({value:v}); exports.ref=ref;' }))
      }
    }]
  })
  return require(out)
}

function walkVue(dir, out = []) {
  for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f)
    if (fs.statSync(p).isDirectory()) walkVue(p, out)
    else if (f.endsWith('.vue')) out.push(p)
  }
  return out
}
const vueFiles = walkVue(path.join(base, 'src/renderer/src'))

function collectStrings() {
  const keys = new Set(), mixed = new Set()
  const add = (s) => { if (s == null) return; s = String(s).replace(/\r/g, '').replace(/\s+/g, ' ').trim(); if (s && /[\u4e00-\u9fff]/.test(s)) keys.add(s) }
  const lit = (code) => {
    if (!code || !/[\u4e00-\u9fff]/.test(code)) return
    const sf = ts.createSourceFile('x.ts', 'const __e = (' + code + ');', ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
    ;(function w(n) {
      if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) add(n.text)
      else if (ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) add(n.text)
      ts.forEachChild(n, w)
    })(sf)
  }
  for (const f of vueFiles) {
    const src = fs.readFileSync(f, 'utf-8'); const { descriptor } = vc.parse(src, { filename: f })
    if (descriptor.template) {
      const ast = cd.parse(descriptor.template.content, { comments: false })
      ;(function w(n) {
        if (n.type === 2) add(n.content)
        else if (n.type === 5) lit(n.content.content)
        else if (n.type === 1) {
          for (const p of n.props || []) {
            if (p.type === 6 && ['placeholder', 'aria-label', 'title'].includes(p.name)) add(p.value?.content)
            else if (p.type === 7) lit(p.exp?.content || '')
          }
          const kids = n.children || []
          if (kids.some((c) => c.type === 2 && /[\u4e00-\u9fff]/.test(c.content)) && kids.some((c) => c.type === 5)) {
            const raw = kids.map((c) => c.type === 5 ? '⟦' + c.content.content.trim() + '⟧' : c.content).join('').replace(/\s+/g, ' ').trim()
            if (/[\u4e00-\u9fff]/.test(raw)) mixed.add(raw)
          }
        }
        for (const c of n.children || []) w(c)
      })(ast)
    }
    for (const sc of [descriptor.scriptSetup?.content, descriptor.script?.content]) {
      if (!sc) continue
      const sf = ts.createSourceFile(f + '.ts', sc, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
      ;(function w(n) {
        if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) add(n.text)
        else if (ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) add(n.text)
        ts.forEachChild(n, w)
      })(sf)
    }
  }
  for (const f of ['state.ts', 'modal.ts', 'api-contract.ts']) {
    const p = path.join(base, 'src/renderer/src', f); if (!fs.existsSync(p)) continue
    const sf = ts.createSourceFile(f, fs.readFileSync(p, 'utf-8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
    ;(function w(n) {
      if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) add(n.text)
      else if (ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) add(n.text)
      ts.forEachChild(n, w)
    })(sf)
  }
  return { keys: [...keys], mixed: [...mixed] }
}

;(async () => {
  const i18n = await compileI18n()
  await i18n.loadEnglishDict()
  i18n.currentLang.value = 'en'
  const { keys, mixed } = collectStrings()
  console.log('\n== 全量英文界面覆盖 ==')
  test('收集到完整界面文案集合（>1000 条静态/脚本中文，>60 个混合动态文本）', () => {
    ok(keys.length > 1000, 'keys=' + keys.length)
    ok(mixed.length > 60, 'mixed=' + mixed.length)
  })
  test('所有静态文案、属性与脚本提示在英文模式下不残留中文', () => {
    const bad = []
    for (const k of keys) {
      const t = i18n.translate(k)
      if (/[\u4e00-\u9fff]/.test(t)) bad.push(k + ' => ' + t)
    }
    ok(bad.length === 0, '未翻译 ' + bad.length + ' 条: ' + bad.slice(0, 6).join(' | '))
  })
  test('所有混合动态模板（数字/名称占位）翻译后不残留中文', () => {
    const bad = []
    for (const raw of mixed) {
      const filled = raw.replace(/⟦[^⟧]*⟧/g, (m) => /length.*|size|count|total|port|skipped|invalid|index|lines/i.test(m) ? '3' : 'HK')
      const t = i18n.translate(filled)
      if (/[\u4e00-\u9fff]/.test(t)) bad.push(filled + ' => ' + t)
    }
    ok(bad.length === 0, '未翻译模板 ' + bad.length + ' 个: ' + bad.slice(0, 6).join(' | '))
  })
  test('订阅流量/到期/兼容模式/温和策略等新增文案翻译正确', () => {
    eq(i18n.translate('已用 300 MB / 1.00 GB（剩余 700 MB）'), 'Used 300 MB / 1.00 GB (700 MB left)')
    eq(i18n.translate('到期 2030-01-01'), 'Expires 2030-01-01')
    eq(i18n.translate('兼容模式'), 'Compatibility Mode')
    eq(i18n.translate('温和策略'), 'Gentle Policy')
    eq(i18n.translate('3 个节点 · 当前 HK'), '3 nodes · Current HK')
    eq(i18n.translate('更新完成：成功 2 个，失败 1 个'), 'Update complete: 2 succeeded, 1 failed')
  })
  test('用户数据容器通过 data-no-i18n 保护', () => {
    const src = fs.readFileSync(path.join(base, 'src/renderer/src/i18n.ts'), 'utf-8')
    ok(src.includes('data-no-i18n'), '缺 data-no-i18n 跳过规则')
    const views = vueFiles.map((f) => fs.readFileSync(f, 'utf-8')).join('\n')
    ok(/data-no-i18n/.test(views), '视图没有给用户数据容器加 data-no-i18n')
  })
  test('原生应用菜单与托盘菜单提供英文文案并随语言切换', () => {
    const menu = fs.readFileSync(path.join(base, 'src/main/app-menu.ts'), 'utf-8')
    const tray = fs.readFileSync(path.join(base, 'src/main/tray.ts'), 'utf-8')
    const main = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
    ok(menu.includes("'Edit'") && menu.includes("'Help'") && menu.includes("'About iMrocket'"), '应用菜单缺英文文案')
    ok(tray.includes("'Disconnect'") && tray.includes("'TUN Mode'") && tray.includes("'Quit iMrocket'"), '托盘菜单缺英文文案')
    ok(/installAppMenu\(\(\) => win, next\.lang === 'en'/.test(main) && /refreshTrayMenu\(\(\) => win\)/.test(main), '语言切换未重建原生菜单/托盘')
  })
  test('动态节点更新时不会回写旧原文（rec.last 跟踪）', () => {
    const src = fs.readFileSync(path.join(base, 'src/renderer/src/i18n.ts'), 'utf-8')
    ok(src.includes('cur !== rec.last') && src.includes('rec.orig = cur'), '动态文本更新未刷新原文')
    ok(src.includes('interface Rec') && src.includes('last: string'), '缺少原文/上次译文记录')
  })
  console.log(`\n==============================\nPASS=${pass} FAIL=${fail}`)
  if (fail) { console.log('\n失败明细:'); failures.forEach((f) => console.log(' - ' + f)); process.exit(1) }
})()
