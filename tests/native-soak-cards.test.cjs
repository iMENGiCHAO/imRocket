'use strict'
/**
 * 首页双卡等高 + 原生壳长稳采样接线回归测试
 * 运行: node tests/native-soak-cards.test.cjs
 */
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
let pass = 0, fail = 0
function ok(cond, msg) { if (cond) { pass++; console.log('  PASS ' + msg) } else { fail++; console.log('  FAIL ' + msg) } }

const ui = read('native/shell/AppUI.swift')
const cardStart = ui.indexOf('智能工具双卡')
const cardEnd = ui.indexOf('if !healNote.isEmpty', cardStart)
const cards = cardStart >= 0 && cardEnd > cardStart ? ui.slice(cardStart, cardEnd) : ''

ok(cards.includes('HStack(alignment: .top, spacing: 12)'), '双卡容器按顶部对齐')
ok((cards.match(/\.frame\(minHeight: 30, alignment: \.topLeading\)/g) || []).length === 2, '两张卡说明文字统一预留两行最小高度')
ok((cards.match(/maxHeight: \.infinity, alignment: \.topLeading\)\.cardSurface\(\)/g) || []).length === 2, '两张卡均填满同一行高度')
ok(cards.includes('自动测速并切换到最快节点') && cards.includes('健康自愈'), '智能选优 / 健康自愈两张卡仍存在')

const support = read('native/shell/Support.swift')
const engine = read('native/shell/Engine.swift')
ok(support.includes('enum SoakStore') && support.includes('static func appendSample') && support.includes('static func currentRSSMB'), '原生壳包含 SoakStore 采样实现')
ok(support.includes('maxSamples = 4320') && support.includes('72 * 3600 * 1000'), '采样窗口上限与 72h 保留策略与 soak.ts 对齐')
ok(/repeating:\s*60/.test(engine) && engine.includes('soakTick()') && engine.includes('SoakStore.appendSample'), '原生壳 bootstrap 启动 60s 长稳采样定时器')
ok(engine.includes('soakTimer?.cancel()'), '退出时取消长稳定时器')

const soakDoc = read('docs/SOAK-72H-STATUS.md')
ok(!soakDoc.includes('原生壳未接入采样器') && soakDoc.includes('原生壳'), '长稳状态文档已更新原生壳接线说明')

console.log('\nPASS=' + pass + ' FAIL=' + fail)
process.exit(fail ? 1 : 0)
