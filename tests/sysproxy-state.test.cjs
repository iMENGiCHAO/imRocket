/* 系统代理回归测试：快照 / 全服务设置 / 精确还原 / 冲突检测
 * 大爷诉求：「不要改系统的设置」「不能和 v2rayN 一起用」「别把网搞断」
 * 运行: node tests/sysproxy-state.test.cjs
 */
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const net = require('node:net')
const { createRequire } = require('node:module')

const base = path.resolve(__dirname, '..')
const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-spx-'))
const statePath = path.join(tmp, 'state.txt')
const logPath = path.join(tmp, 'calls.log')
// 测试替身拷到临时目录（本地盘）再执行：仓库在慢速外置卷上，每次 execFile 跨卷读脚本会把门禁拖到数分钟
const stub = path.join(tmp, 'networksetup-stub.sh')
fs.copyFileSync(path.join(base, 'tests/fixtures/networksetup-stub.sh'), stub)
fs.chmodSync(stub, 0o755)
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
fs.copyFileSync(path.join(base, 'src/main/lifecycle-guard.ts'), path.join(tmp, 'lifecycle-guard.ts'))
fs.copyFileSync(path.join(base, 'src/main/defaults.ts'), path.join(tmp, 'defaults.ts'))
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
function listenLocal(port = 0) {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.once('error', reject)
    srv.listen(port, '127.0.0.1', () => resolve(srv))
  })
}
function closeLocal(srv) { return new Promise((resolve) => srv.close(() => resolve())) }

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

  console.log('\n== B. 关闭：清空本机代理（绝不还原失效的 127.0.0.1:10808 快照）==');
  await test('restoreServices 把本机回环快照清空为关闭+空白，避免退出后指向死端口断网', async () => {
    const snap = await spx.snapshotServices();
    await spx.applyProxyAll(7897);
    await spx.restoreServices(snap);
    for (const svc of ['Ethernet', 'Wi-Fi']) for (const k of ['http', 'https', 'socks']) {
      const p = get(svc, k);
      ok(p.enabled === false, svc + ' ' + k + ' 应关闭');
      ok(p.server === '' && p.port === 0, svc + ' ' + k + ' 应清空地址端口，实际 ' + JSON.stringify(p));
    }
  });

  console.log('\n== C. 冲突检测：别的代理软件在用时能发现 ==');
  await test('detectForeignProxy 发现指向运行中本机代理的其他代理（端口在监听）', async () => {
    const srv = await listenLocal(0);
    const port = srv.address().port;
    try {
      fs.writeFileSync(statePath, INITIAL.map(x => x.replace('|10808', '|' + port)).join('\n') + '\n');
      const f = await spx.detectForeignProxy(7897);
      ok(f !== null, '没检测出冲突');
      ok(f.port === port, '冲突端口不对: ' + (f && f.port));
    } finally { await closeLocal(srv); }
  });
  await test('自己设的端口不算冲突', async () => {
    await spx.applyProxyAll(7897);
    const f = await spx.detectForeignProxy(7897);
    ok(f === null, '自己的端口被误报为冲突: ' + JSON.stringify(f));
  });
  await test('死代理残留：本机无监听的 17901 不误判为外来冲突，并可归一化为空白', async () => {
    fs.writeFileSync(statePath, [
      'Ethernet|http|1|127.0.0.1|17901',
      'Ethernet|https|1|127.0.0.1|17901',
      'Ethernet|socks|1|127.0.0.1|17901',
      'Thunderbolt Bridge|http|0|127.0.0.1|17901',
      'Thunderbolt Bridge|https|1|127.0.0.1|17901',
      'Thunderbolt Bridge|socks|0|127.0.0.1|17901',
      'Wi-Fi|http|0||0',
      'Wi-Fi|https|0||0',
      'Wi-Fi|socks|0||0'
    ].join('\n') + '\n');
    const snap = await spx.snapshotServices();
    const scan = await spx.detectForeignProxyInServices(snap, 7897);
    ok(scan.foreign === null, '死代理不应被当作外来冲突: ' + JSON.stringify(scan.foreign));
    ok(scan.stale.length === 4 && scan.stale.every(x => x.port === 17901), '应识别 4 条死代理残留: ' + JSON.stringify(scan.stale));
    const base = spx.normalizeBaselineSnapshot(snap, 7897, scan.stale);
    for (const svc of base) for (const k of ['http', 'https', 'socks']) {
      ok(svc[k].enabled === false && svc[k].server === '' && svc[k].port === 0, '死代理残留应归一化为空白: ' + svc.service + ' ' + k);
    }
  });
  await test('远端地址代理即使无监听仍视为外来冲突（不能误清公司/远程代理）', async () => {
    fs.writeFileSync(statePath, [
      'Ethernet|http|1|10.0.0.8|8080',
      'Ethernet|https|0||0',
      'Ethernet|socks|0||0',
      'Wi-Fi|http|0||0',
      'Wi-Fi|https|0||0',
      'Wi-Fi|socks|0||0'
    ].join('\n') + '\n');
    const scan = await spx.detectForeignProxyInServices(await spx.snapshotServices(), 7897);
    ok(scan.foreign && scan.foreign.server === '10.0.0.8' && scan.foreign.port === 8080, '远端代理未识别为冲突: ' + JSON.stringify(scan));
    ok(scan.stale.length === 0, '远端代理不应归为可清理死代理');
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

  await test('远端地址代理即使端口与本应用相同仍视为外来冲突', async () => {
    fs.writeFileSync(statePath, [
      'Ethernet|http|1|10.0.0.8|7897',
      'Ethernet|https|0||0',
      'Ethernet|socks|0||0',
      'Wi-Fi|http|0||0',
      'Wi-Fi|https|0||0',
      'Wi-Fi|socks|0||0'
    ].join('\n') + '\n');
    const scan = await spx.detectForeignProxyInServices(await spx.snapshotServices(), 7897);
    ok(scan.foreign && scan.foreign.server === '10.0.0.8' && scan.foreign.port === 7897, '远端同端口代理被误当成自己的: ' + JSON.stringify(scan));
  });

  console.log('\n== E. 基线归一化 / 清残留 / 不覆盖其他程序 ==');
  await test('normalizeBaselineSnapshot：本应用端口（含关闭残留）归一化为空白，其他代理保留', async () => {
    const snap = [
      { service: 'Wi-Fi', http: { enabled: true, server: '127.0.0.1', port: 7897 }, https: { enabled: false, server: 'localhost', port: 7897 }, socks: { enabled: true, server: '127.0.0.1', port: 10808 } },
      { service: 'Ethernet', http: { enabled: false, server: '127.0.0.1', port: 7897 }, https: { enabled: true, server: '127.0.0.1', port: 7897 }, socks: { enabled: false, server: '', port: 0 } }
    ];
    const out = spx.normalizeBaselineSnapshot(snap, 7897);
    ok(out[0].http.enabled === false && out[0].http.server === '' && out[0].http.port === 0, '本应用启用项未归一化');
    ok(out[0].https.enabled === false && out[0].https.server === '' && out[0].https.port === 0, '本应用关闭残留未清空');
    ok(out[0].socks.enabled === false && out[0].socks.server === '' && out[0].socks.port === 0, '其他本机回环代理也应清空');
    ok(out[1].http.port === 0 && out[1].https.port === 0, 'Ethernet 本应用残留未清空');
    ok(out[1].https.enabled === false, 'Ethernet 本应用启用项应归一化为关闭');
    ok(snap[0].http.enabled === true, 'normalize 不应修改入参');
    // 关闭态的本机残留（真实的 v2rayN 残留 127.0.0.1:10808）也必须清空，避免退出还原时瞬断
    const residue = spx.normalizeBaselineSnapshot([
      { service: 'Wi-Fi', http: { enabled: false, server: '127.0.0.1', port: 10808 }, https: { enabled: false, server: 'localhost', port: 10808 }, socks: { enabled: false, server: '', port: 0 } },
      { service: 'Ethernet', http: { enabled: false, server: '10.0.0.8', port: 8080 }, https: { enabled: false, server: '', port: 0 }, socks: { enabled: false, server: '', port: 0 } }
    ], 7897);
    ok(residue[0].http.server === '' && residue[0].http.port === 0 && residue[0].https.port === 0, '关闭态本机残留未清空: ' + JSON.stringify(residue[0]));
    ok(residue[1].http.server === '10.0.0.8' && residue[1].http.port === 8080, '关闭态远端配置不应被误清');
  });
  await test('关闭还原：原始为关闭+空白时，退出后系统设置里不残留 127.0.0.1:7897', async () => {
    fs.writeFileSync(statePath, ['Ethernet|http|0||0','Ethernet|https|0||0','Ethernet|socks|0||0','Wi-Fi|http|0||0','Wi-Fi|https|0||0','Wi-Fi|socks|0||0'].join('\n') + '\n');
    const snap = spx.normalizeBaselineSnapshot(await spx.snapshotServices(), 7897);
    spx.saveSnapshot(snap);
    await spx.applyProxyAll(7897);
    await spx.restoreServices(undefined, { ourPort: 7897 });
    for (const svc of ['Ethernet', 'Wi-Fi']) for (const k of ['http', 'https', 'socks']) {
      const p = get(svc, k);
      ok(p.enabled === false, svc + ' ' + k + ' 应关闭');
      ok(p.server === '' && p.port === 0, svc + ' ' + k + ' 仍残留地址端口: ' + JSON.stringify(p));
    }
    ok(spx.loadSnapshot() === null, '还原成功后快照应清理');
  });
  await test('退出还原不覆盖用户后来启用的其他代理（v2rayN 等）', async () => {
    fs.writeFileSync(statePath, INITIAL.join('\n') + '\n');
    const snap = await spx.snapshotServices();
    spx.saveSnapshot(snap);
    await spx.applyProxyAll(7897);
    // 模拟用户在iMrocket运行/崩溃期间把 Wi-Fi http 切到了别的代理
    const lines = readState().map(x => x.startsWith('Wi-Fi|http|') ? 'Wi-Fi|http|1|127.0.0.1|10809' : x);
    fs.writeFileSync(statePath, lines.join('\n') + '\n');
    await spx.restoreServices(undefined, { ourPort: 7897 });
    const wifiHttp = get('Wi-Fi', 'http');
    ok(wifiHttp.enabled === true && wifiHttp.port === 10809, '其他程序当前启用的代理被覆盖: ' + JSON.stringify(wifiHttp));
    const ethHttps = get('Ethernet', 'https');
    ok(ethHttps.enabled === false && ethHttps.server === '' && ethHttps.port === 0, '快照里的本机回环代理应清空而不是还原: ' + JSON.stringify(ethHttps));
  });
  await test('快照之后新增的网络服务只清本应用残留，不碰其他设置', async () => {
    fs.writeFileSync(statePath, INITIAL.join('\n') + '\n');
    const snapE = await spx.snapshotServices(['Ethernet']);
    spx.saveSnapshot(snapE);
    await spx.applyProxyAll(7897);
    await spx.restoreServices(undefined, { ourPort: 7897 });
    for (const k of ['http', 'https', 'socks']) {
      const p = get('Wi-Fi', k);
      ok(p.enabled === false && p.server === '' && p.port === 0, '快照外服务 Wi-Fi ' + k + ' 的本应用残留未清: ' + JSON.stringify(p));
    }
    ok(get('Ethernet', 'https').enabled === false && get('Ethernet', 'https').port === 0, '快照内的本机回环代理应清空');
  });
  await test('快照里的远端公司代理（非回环）退出时仍然精确还原', async () => {
    fs.writeFileSync(statePath, [
      'Ethernet|http|1|10.0.0.8|8080',
      'Ethernet|https|0||0',
      'Ethernet|socks|0||0',
      'Wi-Fi|http|0||0',
      'Wi-Fi|https|0||0',
      'Wi-Fi|socks|0||0'
    ].join('\n') + '\n');
    const snap = await spx.snapshotServices();
    spx.saveSnapshot(snap);
    await spx.applyProxyAll(7897);
    await spx.restoreServices(undefined, { ourPort: 7897 });
    const http = get('Ethernet', 'http');
    ok(http.enabled === true && http.server === '10.0.0.8' && http.port === 8080, '远端公司代理应还原: ' + JSON.stringify(http));
    for (const k of ['http', 'https', 'socks']) {
      const p = get('Wi-Fi', k);
      ok(p.enabled === false && p.server === '' && p.port === 0, 'Wi-Fi 本应用代理应清空: ' + JSON.stringify(p));
    }
  });
  await test('显式快照还原（崩溃瞬时）不删磁盘基线快照', async () => {
    fs.writeFileSync(statePath, INITIAL.join('\n') + '\n');
    const snap = await spx.snapshotServices();
    spx.saveSnapshot(snap);
    await spx.applyProxyAll(7897);
    const persisted = spx.loadSnapshot();
    await spx.restoreServices(persisted, { ourPort: 7897 });
    ok(spx.loadSnapshot() !== null, '显式快照还原时不应删除磁盘快照（否则重启后退出无法还原）');
    await spx.restoreServices(undefined, { ourPort: 7897 });
    ok(spx.loadSnapshot() === null, '无参还原后应清理快照');
  });

  console.log('\n==============================');
  console.log('PASS=' + pass + ' FAIL=' + fail);
  if (fail) { console.log('\n失败明细:'); failures.forEach(f => console.log(' - ' + f)); process.exit(1); }
  process.exit(0);
})().catch(e => { console.log('FATAL ' + (e && e.stack)); process.exit(1); });