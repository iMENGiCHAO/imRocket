/* 系统代理回归测试：快照 / 全服务设置 / 精确还原 / 冲突检测
 * 大爷诉求：「不要改系统的设置」「不能和 v2rayN 一起用」「别把网搞断」
 * 运行: node tests/sysproxy-state.test.cjs
 */
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { createRequire } = require('node:module')

const base = path.resolve(__dirname, '..')
const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-spx-'))
const statePath = path.join(tmp, 'state.txt')
const logPath = path.join(tmp, 'calls.log')
const stub = path.join(base, 'tests/fixtures/networksetup-stub.sh')
const INITIAL = [
  'Ethernet|http|0|127.0.0.1|10808',
  'Ethernet|https|1|127.0.0.1|10808',
  'Ethernet|socks|1|127.0.0.1|10808',
  'Wi-Fi|http|0|127.0.0.1|10808',
  'Wi-Fi|https|0|127.0.0.1|10808',
  'Wi-Fi|socks|0|127.0.0.1|10808'
];
fs.writeFileSync(statePath, INITIAL.join('\n') + '\n')

let src = fs.readFileSync(path.join(base, 'src/main/sysproxy.ts'), 'utf-8')
src = src.split("'/usr/sbin/networksetup'").join("'" + stub + "'");
src = src.replace("import { app } from 'electron'", 'const app = { getPath: () => ' + JSON.stringify(tmp) + ' }')
const srcPath = path.join(tmp, 'sysproxy.ts')
fs.writeFileSync(srcPath, src)
esbuild.buildSync({ entryPoints: [srcPath], bundle: true, platform: 'node', format: 'cjs', outfile: path.join(tmp, 'spx.cjs') })

process.env.FAKE_STATE = statePath
process.env.FAKE_LOG = logPath
const spx = require(path.join(tmp, 'spx.cjs'))
const readState = () => fs.readFileSync(statePath, 'utf-8').trim().split('\n')
const get = (svc, proto) => {
  const l = readState().find(x => x.startsWith(svc + '|' + proto + '|'))
  if (!l) return null
  const p = l.split('|')
  return { enabled: p[2] === '1', server: p[3], port: parseInt(p[4], 10) }
};

let pass = 0, fail = 0;
const failures = [];
async function test(name, fn) {
  // 每组测试独立状态：避免上一组改完代理后污染下一组的快照基准
  fs.writeFileSync(statePath, INITIAL.join('\n') + '\n');
  try { await fn(); pass++; console.log('  PASS ' + name); }
  catch (e) { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message); }
}
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy'); }

(async () => {
  console.log('\n== A. 开启：所有网络服务都要设上（走哪块网卡都通）==');
  await test('applyProxyAll 给每个服务都设了三项代理', async () => {
    const done = await spx.applyProxyAll(7897);
    ok(done.length === 2, '服务数不对: ' + done.length);
    for (const svc of ['Ethernet', 'Wi-Fi']) {
      for (const k of ['http', 'https', 'socks']) {
        const p = get(svc, k);
        ok(p && p.enabled === true, svc + ' 的 ' + k + ' 没启用');
        ok(p && p.port === 7897, svc + ' 的 ' + k + ' 端口不是 7897: ' + (p && p.port));
      }
    }
  });

  console.log('\n== B. 关闭：精确还原原值（不能把 v2rayN 的 10808 清成 off）==');
  await test('restoreServices 把开关/地址/端口还原成快照时的样子', async () => {
    const snap = await spx.snapshotServices();
    await spx.applyProxyAll(7897);
    await spx.restoreServices(snap);
    const eh = get('Ethernet', 'https');
    ok(eh.enabled === true, 'Ethernet https 应恢复为启用');
    ok(eh.port === 10808, 'Ethernet https 端口应还原成 10808，实际 ' + eh.port);
    ok(get('Ethernet', 'http').enabled === false, 'Ethernet http 应恢复为关闭');
    ok(get('Wi-Fi', 'https').enabled === false, 'Wi-Fi https 应恢复为关闭');
  });

  console.log('\n== C. 冲突检测：别的代理软件在用时能发现 ==');
  await test('detectForeignProxy 发现指向 10808 的其他代理', async () => {
    const f = await spx.detectForeignProxy(7897);
    ok(f !== null, '没检测出冲突');
    ok(f.port === 10808, '冲突端口不对: ' + (f && f.port));
  });
  await test('自己设的端口不算冲突', async () => {
    await spx.applyProxyAll(7897);
    const f = await spx.detectForeignProxy(7897);
    ok(f === null, '自己的端口被误报为冲突: ' + JSON.stringify(f));
  });

  console.log('\n== D. 快照持久化（退出后还能还原）==');
  await test('saveSnapshot 后 loadSnapshot 能读回', async () => {
    fs.writeFileSync(statePath, INITIAL.join('\n') + '\n');
    const s = await spx.snapshotServices();
    spx.saveSnapshot(s);
    const back = spx.loadSnapshot();
    ok(back !== null, '快照读不到');
    ok(back.length === 2, '快照服务数不对: ' + (back && back.length));
    ok(back[0].https.port === 10808, '快照内容不对');
  });

  console.log('\n==============================');
  console.log('PASS=' + pass + ' FAIL=' + fail);
  if (fail) { console.log('\n失败明细:'); failures.forEach(f => console.log(' - ' + f)); process.exit(1); }
  process.exit(0);
})().catch(e => { console.log('FATAL ' + (e && e.stack)); process.exit(1); });