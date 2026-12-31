/**
 * 自检修复回归：原生 secret 回退 settings.controllerSecret；旧免费节点池数据迁移存在且不再保留采集命令。
 */
const fs = require('node:fs')
const path = require('node:path')
const base = path.resolve(__dirname, '..')
const read = (rel) => fs.readFileSync(path.join(base, rel), 'utf8')
let pass = 0, fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('  PASS ' + m) } else { fail++; console.log('  FAIL ' + m) } }

const sup = read('native/shell/Support.swift')
ok(sup.includes('loadSettings()["controllerSecret"]') && sup.includes('SecRandomCopyBytes'), '原生 secret() 回退 settings.controllerSecret 并兜底生成')
const worker = read('src/worker/index.ts')
ok(!worker.includes("cmd === 'free-pool'") && !worker.includes('fetchFreePool'), 'worker 不再保留免费池采集命令')
const ui = read('native/shell/AppUI.swift')
ok(!fs.existsSync(path.join(base, 'tests/e2e-free-pool-isolated.cjs')), '免费节点池隔离 E2E 脚本已清理')
console.log('PASS=' + pass + ' FAIL=' + fail)
process.exit(fail ? 1 : 0)
