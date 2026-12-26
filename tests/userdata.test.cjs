// 升级迁移门禁：产品名变更后旧用户数据目录必须迁入新目录，且不碰 Chromium 缓存/已有新数据
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')

const BASE = path.resolve(__dirname, '..')
let pass = 0, fail = 0
function ok(cond, msg) {
  if (cond) { pass++; console.log('  PASS ' + msg) }
  else { fail++; console.log('  FAIL ' + msg) }
}

function rmrf(p) { try { fs.rmSync(p, { recursive: true, force: true }) } catch {} }
function write(p, text) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text) }
function read(p) { return fs.existsSync(p) ? fs.readFileSync(p, 'utf-8') : null }

async function main() {
  const { migrateLegacyUserData } = await import('file://' + path.join(BASE, 'src/main/userdata.ts'))
  ok(typeof migrateLegacyUserData === 'function', '导出 migrateLegacyUserData')

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-userdata-'))
  try {
    // 1) 首次升级：旧 xiaohuojian 有设置/订阅/规则集/缓存，新「iMrocket」目录不存在
    const appData = path.join(root, 'Application Support')
    const userData = path.join(appData, 'iMrocket')
    const legacy = path.join(appData, 'xiaohuojian')
    write(path.join(legacy, 'settings.json'), JSON.stringify({ mixedPort: 7897, sysProxyOn: true }))
    write(path.join(legacy, 'subscriptions.json'), JSON.stringify([{ id: 's1', content: 'x' }]))
    write(path.join(legacy, 'profiles.json'), JSON.stringify({ profiles: [] }))
    write(path.join(legacy, 'ruleset', 'my.yaml'), 'payload: []\n')
    write(path.join(legacy, 'Cache', 'data_0'), 'big-cache')
    write(path.join(legacy, 'Cookies'), 'cookie-db')
    write(path.join(legacy, 'Preferences'), '{}')

    const migrated = migrateLegacyUserData({ userData, appData, appName: 'iMrocket' })
    ok(migrated === legacy, '首次升级返回被迁移的旧目录')
    ok(read(path.join(userData, 'settings.json')) === read(path.join(legacy, 'settings.json')), 'settings.json 已迁入')
    ok(read(path.join(userData, 'subscriptions.json')) === read(path.join(legacy, 'subscriptions.json')), 'subscriptions.json 已迁入')
    ok(read(path.join(userData, 'profiles.json')) === read(path.join(legacy, 'profiles.json')), 'profiles.json 已迁入')
    ok(read(path.join(userData, 'ruleset', 'my.yaml')) === 'payload: []\n', '子目录（规则集）已迁入')
    ok(!fs.existsSync(path.join(userData, 'Cache')), 'Chromium Cache 未迁入')
    ok(!fs.existsSync(path.join(userData, 'Cookies')) && !fs.existsSync(path.join(userData, 'Preferences')), 'Cookies/Preferences 未迁入')

    // 1b) 从上一版书面品牌目录「梦火箭」升级：即使旧 xiaohuojian 也有数据，优先迁入最近的「梦火箭」
    const appDataOld = path.join(root, 'Application Support Old')
    write(path.join(appDataOld, 'xiaohuojian', 'settings.json'), '{"from":"xiaohuojian"}')
    write(path.join(appDataOld, '梦火箭', 'settings.json'), '{"from":"mengrocket"}')
    const targetOld = path.join(appDataOld, 'iMrocket')
    const gotOld = migrateLegacyUserData({ userData: targetOld, appData: appDataOld, appName: 'iMrocket' })
    ok(gotOld === path.join(appDataOld, '梦火箭') && read(path.join(targetOld, 'settings.json')) === '{"from":"mengrocket"}', '优先迁入上一版「梦火箭」数据目录')

    // 2) 幂等：再次启动不再迁移，也不覆盖现有数据
    ok(migrateLegacyUserData({ userData, appData, appName: 'iMrocket' }) === '', '已有用户数据时不再迁移（幂等）')
    write(path.join(userData, 'settings.json'), '{"new":1}')
    ok(migrateLegacyUserData({ userData, appData, appName: 'iMrocket' }) === '' && read(path.join(userData, 'settings.json')) === '{"new":1}', '不覆盖新版本已写入的数据')

    // 3) 非正式应用名（隔离测试实例）不得触发迁移
    const auditData = path.join(appData, 'xhj-audit')
    ok(migrateLegacyUserData({ userData: auditData, appData, appName: 'xhj-audit' }) === '', '非正式 appName 不触发迁移')
    ok(!fs.existsSync(auditData), '隔离实例不会生成迁移目录')

    // 4) 旧目录没有用户数据时不迁；按优先级寻找下一个旧目录（macOS 大小写不敏感，imrocket 与 iMrocket 是同一目录，改用梦小火箭）
    const appData2 = path.join(root, 'Application Support 2')
    const target2 = path.join(appData2, 'iMrocket')
    write(path.join(appData2, 'xiaohuojian', 'Cache', 'only-cache'), 'x')
    const legacy2 = path.join(appData2, '梦小火箭')
    write(path.join(legacy2, 'settings.json'), '{"from":"legacy"}')
    const got2 = migrateLegacyUserData({ userData: target2, appData: appData2, appName: 'iMrocket' })
    ok(got2 === legacy2, '跳过无用户数据的旧目录，命中梦小火箭旧目录')
    ok(read(path.join(target2, 'settings.json')) === '{"from":"legacy"}', '梦小火箭旧设置成功迁入')

    // 5) 空/异常输入不抛错
    ok(migrateLegacyUserData({ userData: '', appData: '', appName: 'iMrocket' }) === '', '空路径安全返回')
  } finally {
    rmrf(root)
  }

  console.log('\n==============================')
  console.log('PASS=' + pass + ' FAIL=' + fail)
  if (fail) process.exit(1)
}
main().catch((e) => { console.error(e); process.exit(1) })