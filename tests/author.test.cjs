#!/usr/bin/env node
/* 作者信息门禁：应用内关于页、系统关于面板、包元数据、仓库文档与许可证保持一致 */
const fs = require('node:fs')
const path = require('node:path')
const base = path.resolve(__dirname, '..')
let pass = 0, fail = 0
const failures = []
function ok(v, m) { if (!v) throw new Error(m || 'expected truthy') }
function test(n, fn) { try { fn(); pass++; console.log('  PASS ' + n) } catch (e) { fail++; failures.push(n + ': ' + e.message); console.log('  FAIL ' + n + ' -> ' + e.message) } }
const read = (p) => fs.readFileSync(path.join(base, p), 'utf-8')

const pkg = JSON.parse(read('package.json'))
const view = read('src/renderer/src/views/SettingsView.vue')
const css = read('src/renderer/src/style.css')
const main = read('src/main/index.ts')
const builder = read('electron-builder.yml')
const license = read('LICENSE')
const readme = read('README.md')
const dict = read('src/renderer/src/i18n-dict.ts')
const security = read('src/main/security.ts')

console.log('\n== A. 应用内作者信息 ==')
test('设置 → 关于包含作者卡片：梦哥 / GitHub / 邮箱，且外链新窗口打开', () => {
  ok(view.includes('aria-label="作者信息"'), '缺少作者信息卡片')
  ok(view.includes('href="https://github.com/iMENGiCHAO"') && view.includes('target="_blank"') && view.includes('rel="noopener noreferrer"'), '缺少 GitHub 链接或安全属性')
  ok(view.includes('href="mailto:zchaom@gmail.com"'), '缺少邮箱 mailto 链接')
  ok(view.includes('GitHub @iMENGiCHAO') && view.includes('zchaom@gmail.com'), '作者链接文案缺失')
  ok(view.includes('作者 · 独立开发与维护'), '缺少作者角色说明')
  ok(security.includes('mailto:') && security.includes('setWindowOpenHandler'), '外链白名单需允许 mailto 并拦截新窗口')
  ok(view.includes('author-avatar.jpg') && view.includes('<img class="author-avatar"'), '作者头像必须使用图片而非文字占位')
  ok(fs.existsSync(path.join(base, 'src/renderer/src/assets/author-avatar.jpg')), '作者头像资源缺失')
})
test('作者卡片样式走主题 token，有 hover/active/focus-visible 反馈', () => {
  for (const cls of ['.author-row', '.author-avatar', '.author-name', '.author-role', '.author-links', '.author-link']) ok(css.includes(cls), '缺少样式 ' + cls)
  ok(css.includes('.author-link:hover') && css.includes('.author-link:active') && css.includes('.author-link:focus-visible'), '缺少交互反馈')
  ok(css.includes('object-fit: cover') && css.includes('.author-avatar'), '头像需裁切填充')
  ok(css.includes('width: 52px; height: 52px; border-radius: 50%'), '作者头像应为 52px 圆形框')
  ok(css.includes('object-position: 50% 42%'), '作者头像应聚焦头部构图')
})
test('作者头像为 512×512 头肩构图资源，不再是半脸特写', () => {
  const buf = fs.readFileSync(path.join(base, 'src/renderer/src/assets/author-avatar.jpg'))
  ok(buf.length > 50000, '头像文件过小，可能被压糊: ' + buf.length)
  // 解析 JPEG SOF 段获取宽高（不依赖外部工具）
  let i = 2, w = 0, h = 0
  while (i < buf.length - 9) {
    if (buf[i] !== 0xff) { i++; continue }
    const m = buf[i + 1]
    if (m >= 0xc0 && m <= 0xc3) { h = buf.readUInt16BE(i + 5); w = buf.readUInt16BE(i + 7); break }
    const len = buf.readUInt16BE(i + 2)
    if (len < 2) break
    i += 2 + len
  }
  ok(w === 512 && h === 512, '头像分辨率应为 512x512，实际 ' + w + 'x' + h)
})
test('新增作者文案均有英文词条', () => {
  for (const s of ['梦哥', '作者 · 独立开发与维护', '作者信息', '作者 GitHub：iMENGiCHAO', '给作者发邮件：zchaom@gmail.com']) {
    ok(dict.includes(JSON.stringify(s) + ':'), '缺少英文词条: ' + s)
  }
})

console.log('\n== B. 系统关于面板与包元数据 ==')
test('macOS 关于面板展示作者、网站与版权', () => {
  ok(main.includes("authors: ['梦哥 (iMENGiCHAO)']"), '缺少 about panel authors')
  ok(main.includes("website: 'https://github.com/iMENGiCHAO'"), '缺少 about panel website')
  ok(main.includes("copyright: 'Copyright © 2026 梦哥 (iMENGiCHAO)'"), '缺少 about panel copyright')
})
test('package.json / electron-builder / LICENSE 作者信息一致', () => {
  ok(pkg.author && pkg.author.name === '梦哥 (iMENGiCHAO)' && pkg.author.email === 'zchaom@gmail.com' && pkg.author.url === 'https://github.com/iMENGiCHAO', 'package.json author 字段不完整')
  ok(builder.includes('copyright: Copyright © 2026 梦哥 (iMENGiCHAO)'), 'electron-builder copyright 未更新')
  ok(license.includes('Copyright (c) 2026 梦哥 (iMENGiCHAO)'), 'LICENSE 版权行未更新')
})

console.log('\n== C. GitHub 仓库文档 ==')
test('README 作者区包含 GitHub 与邮箱', () => {
  ok(readme.includes('## 作者'), '缺少作者章节')
  ok(readme.includes('梦哥（iMENGiCHAO）'), '缺少作者名')
  ok(readme.includes('https://github.com/iMENGiCHAO') && readme.includes('mailto:zchaom@gmail.com'), '缺少作者 GitHub/邮箱')
})

console.log(`\n== 结果: PASS=${pass} FAIL=${fail} ==`)
if (fail) { console.log('\n失败明细:'); failures.forEach((f) => console.log(' - ' + f)); process.exit(1) }
