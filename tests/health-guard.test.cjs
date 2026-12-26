/* 网络自愈看门狗回归测试
 * 大爷诉求：「一定要稳定，经得住各种情况的考验」「不稳自动跳快的」「不要把我断网了」
 * 运行: node tests/health-guard.test.cjs
 */
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { createRequire } = require('node:module')

const base = path.resolve(__dirname, '..')
const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-guard-'))
const src = fs.readFileSync(path.join(base, 'src/main/health-guard.ts'), 'utf-8')
fs.writeFileSync(path.join(tmp, 'health-guard.ts'), src)
esbuild.buildSync({ entryPoints: [path.join(tmp, 'health-guard.ts')], bundle: true, platform: 'node', format: 'cjs', outfile: path.join(tmp, 'guard.cjs'), nodePaths: [path.join(base, 'node_modules')] })
const { guardTick, getGuardStats } = require(path.join(tmp, 'guard.cjs'))

let pass = 0, fail = 0;
const failures = [];
async function test(name, fn) {
  try { await fn(); pass++; console.log('  PASS ' + name); }
  catch (e) { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message); }
}
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy'); }

function mkDeps(over) {
  const calls = [];
  const deps = Object.assign({
    isCoreRunning: () => true,
    restartCore: async () => { calls.push('restartCore'); },
    currentSelection: async () => ({ group: 'PROXY', now: '节点A' }),
    probeNode: async () => 100,
    selectMember: async (g, m) => { calls.push('select:' + g + ':' + m); },
    isProxyOn: () => true,
    restoreProxy: async () => { calls.push('restoreProxy'); },
    applyProxy: async () => { calls.push('applyProxy'); },
    fallbackGroup: 'AUTO',
    intervalMs: 30000,
    failureThreshold: 2,
    log: (m) => { calls.push('log:' + m); }
  }, over || {});
  deps.calls = calls;
  return deps;
}

(async () => {
  console.log('\n== A. 一切正常时完全静默（不打扰用户）==');
  await test('内核正常+节点正常 → 不做任何动作', async () => {
    const d = mkDeps();
    await guardTick(d);
    ok(d.calls.length === 0, '不该有动作，实际: ' + JSON.stringify(d.calls));
  });

  console.log('\n== B. 内核崩溃 → 自动重启 ==');
  await test('内核不在跑 → 调 restartCore', async () => {
    const d = mkDeps({ isCoreRunning: () => false, restartCore: async () => { d.calls.push('restartCore'); } });
    await guardTick(d);
    ok(d.calls.includes('restartCore'), '没重启内核: ' + JSON.stringify(d.calls));
  });
  await test('内核重启不起来 → 还原系统代理保命（不能把人困断网）', async () => {
    let running = false;
    const d = mkDeps({ isCoreRunning: () => running, restartCore: async () => { d.calls.push('restartCore'); } });
    await guardTick(d);
    ok(d.calls.includes('restoreProxy'), '内核起不来却没还原代理: ' + JSON.stringify(d.calls));
  });

  await test('切换/等待授权期间（isBusy）→ 看门狗跳过，不重复拉起内核/弹窗', async () => {
    const d = mkDeps({ isBusy: () => true, isCoreRunning: () => false, restartCore: async () => { d.calls.push('restartCore'); } });
    await guardTick(d);
    ok(!d.calls.includes('restartCore'), 'busy 时仍触发了 restartCore: ' + JSON.stringify(d.calls));
  });

  console.log('\n== C. 节点挂了 → 自动切 AUTO（连续失败达阈值才切，防抖动）==');
  await test('第一次探测失败不切（等阈值）', async () => {
    const d = mkDeps({ probeNode: async () => null });
    await guardTick(d);
    ok(!d.calls.some(c => c.startsWith('select:')), '第一次就切了，抖动会误切: ' + JSON.stringify(d.calls));
  });
  await test('连续失败达阈值 → 切到 AUTO', async () => {
    const d = mkDeps({ probeNode: async () => null });
    await guardTick(d);
    await guardTick(d);
    ok(d.calls.includes('select:PROXY:AUTO'), '没切到 AUTO: ' + JSON.stringify(d.calls));
  });
  await test('节点恢复后不再乱切', async () => {
    const d = mkDeps({ probeNode: async () => null });
    await guardTick(d);
    await guardTick(d);
    const before = d.calls.length;
    d.probeNode = async () => 88;
    await guardTick(d);
    ok(d.calls.length === before, '恢复后还在乱动作: ' + JSON.stringify(d.calls.slice(before)));
  });

  console.log('\n== D. 全部节点都死 → 还原代理保命，绝不把人困在断网 ==');
  await test('已经在 AUTO 组仍不通 → 还原系统代理', async () => {
    const d = mkDeps({ currentSelection: async () => ({ group: 'PROXY', now: 'AUTO' }), probeNode: async () => null });
    await guardTick(d);
    await guardTick(d);
    ok(d.calls.includes('restoreProxy'), '全死却没还原代理: ' + JSON.stringify(d.calls));
  });

  console.log('\n== D2. 智能选速自动组：挂掉自动挑最快活节点 ==');
  await test('自动组节点不可用 → pickFastest 选最快活节点并切换', async () => {
    const d = mkDeps({
      currentSelection: async () => ({ group: 'PROXY', now: '慢节点', auto: true }),
      probeNode: async () => null,
      pickFastest: async (g) => { d.calls.push('pick:' + g); return '快节点' }
    });
    await guardTick(d);
    await guardTick(d);
    ok(d.calls.includes('pick:PROXY'), '没调用 pickFastest: ' + JSON.stringify(d.calls));
    ok(d.calls.includes('select:PROXY:快节点'), '没切到最快节点: ' + JSON.stringify(d.calls));
    ok(!d.calls.includes('restoreProxy'), '还有活节点时不该还原代理: ' + JSON.stringify(d.calls));
  });
  await test('自动组全部不可用 → 还原系统代理保命', async () => {
    const d = mkDeps({
      currentSelection: async () => ({ group: 'PROXY', now: '死节点', auto: true }),
      probeNode: async () => null,
      pickFastest: async () => null
    });
    await guardTick(d);
    await guardTick(d);
    ok(d.calls.includes('restoreProxy'), '全死却没还原代理: ' + JSON.stringify(d.calls));
  });

  console.log('\n== D3. 系统代理漂移自愈（v1.4.2 真机发现：全组死→还原→换活节点后代理没接回来）==');
  await test('节点正常但系统代理被关闭 → 自动重新接管', async () => {
    const d = mkDeps({ sysProxyState: async () => false });
    await guardTick(d);
    ok(d.calls.includes('applyProxy'), '系统代理被关掉却没重新接管: ' + JSON.stringify(d.calls));
    ok(!d.calls.includes('restoreProxy'), '节点正常时不该还原代理');
  });
  await test('系统代理仍由本机接管 → 保持静默', async () => {
    const d = mkDeps({ sysProxyState: async () => true });
    await guardTick(d);
    ok(d.calls.length === 0, '代理正常时不该有动作: ' + JSON.stringify(d.calls));
  });
  await test('外部代理占用（null）→ 不覆盖别人的系统代理', async () => {
    const d = mkDeps({ sysProxyState: async () => null });
    await guardTick(d);
    ok(!d.calls.includes('applyProxy'), '外部代理占用时不该抢回: ' + JSON.stringify(d.calls));
  });
  await test('自动组全死后换到最快活节点 → 顺手把系统代理接回来', async () => {
    let active = false;
    const d = mkDeps({
      currentSelection: async () => ({ group: 'PROXY', now: '死节点', auto: true }),
      probeNode: async () => null,
      pickFastest: async () => '快节点',
      sysProxyState: async () => active,
      applyProxy: async () => { active = true; d.calls.push('applyProxy'); }
    });
    await guardTick(d);
    await guardTick(d);
    ok(d.calls.includes('select:PROXY:快节点'), '没切到最快节点: ' + JSON.stringify(d.calls));
    ok(d.calls.includes('applyProxy'), '切到活节点后没重新接管系统代理: ' + JSON.stringify(d.calls));
    ok(active === true, '系统代理未恢复');
  });

  console.log('\n== E. 统计可观测 ==');
  await test('getGuardStats 记录切换/重启次数', async () => {
    const d = mkDeps({ probeNode: async () => null });
    await guardTick(d);
    await guardTick(d);
    const st = getGuardStats();
    ok(st.nodeSwitches >= 1, '切换次数没记上: ' + JSON.stringify(st));
    ok(st.ticks >= 2, 'tick 次数没记上');
  });

  console.log('\n==============================');
  console.log('PASS=' + pass + ' FAIL=' + fail);
  if (fail) { console.log('\n失败明细:'); failures.forEach(f => console.log(' - ' + f)); process.exit(1); }
  process.exit(0);
})().catch(e => { console.log('FATAL ' + (e && e.stack)); process.exit(1); });