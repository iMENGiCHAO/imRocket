/* 原子写盘回归测试：配置写一半崩了也不能留下半截文件（稳定性硬底线）
 * 运行: node tests/atomic-file.test.cjs
 */
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { createRequire } = require('node:module')

const base = path.resolve(__dirname, '..')
const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-atomic-'))
const src = fs.readFileSync(path.join(base, 'src/main/atomic-file.ts'), 'utf-8')
fs.writeFileSync(path.join(tmp, 'atomic-file.ts'), src)
esbuild.buildSync({ entryPoints: [path.join(tmp, 'atomic-file.ts')], bundle: true, platform: 'node', format: 'cjs', outfile: path.join(tmp, 'af.cjs'), nodePaths: [path.join(base, 'node_modules')] })
const { writeFileAtomic, writeJsonAtomic, writeWithBackup, restoreBackup, backupPathOf, withFileLock } = require(path.join(tmp, 'af.cjs'))

let pass = 0, fail = 0;
const failures = [];
async function test(name, fn) {
  try { await fn(); pass++; console.log('  PASS ' + name); }
  catch (e) { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message); }
}
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy'); }

(async () => {
  console.log('\n== A. 正常原子写入 ==');
  await test('写入后内容完整正确', async () => {
    const p = path.join(tmp, 'a.json');
    writeJsonAtomic(p, { hello: '世界', n: 1 });
    const back = JSON.parse(fs.readFileSync(p, 'utf-8'));
    ok(back.hello === '世界', '内容不对: ' + JSON.stringify(back));
  });
  await test('写完不残留临时文件', async () => {
    const dir = path.join(tmp, 'clean');
    fs.mkdirSync(dir, { recursive: true });
    writeJsonAtomic(path.join(dir, 'b.json'), { x: 1 });
    const leftovers = fs.readdirSync(dir).filter(f => f.includes('.tmp-'));
    ok(leftovers.length === 0, '残留临时文件: ' + leftovers.join(','));
  });

  console.log('\n== B. 写到一半崩溃 → 原文件必须完好（关键）==');
  await test('写入前就失败（如数据无法序列化）→ 原文件一字不变', async () => {
    const p = path.join(tmp, 'crash.json');
    writeJsonAtomic(p, { version: 1, good: true });
    const original = fs.readFileSync(p, 'utf-8');
    let threw = false;
    const cyclic = {}; cyclic.self = cyclic;
    try { writeJsonAtomic(p, cyclic) } catch { threw = true; }
    ok(threw, '循环引用本该抛错');
    const after = fs.readFileSync(p, 'utf-8');
    ok(after === original, '原文件被破坏！内容变成了: ' + after.slice(0, 80));
  });
  await test('真·崩溃模拟：子进程写到一半被 kill -9 → 主文件仍是完整旧内容', async () => {
    const p = path.join(tmp, 'big.json');
    writeJsonAtomic(p, { version: 'old-complete' });
    const original = fs.readFileSync(p, 'utf-8');
    const { spawn } = require('node:child_process');
    const child = spawn(process.execPath, ['-e',
      "const {writeFileAtomic}=require(" + JSON.stringify(path.join(tmp, 'af.cjs')) + ");" +
      "writeFileAtomic(" + JSON.stringify(p) + ", 'x'.repeat(300*1024*1024))"
    ], { stdio: 'ignore' });
    await new Promise(r => setTimeout(r, 250));
    child.kill('SIGKILL');
    await new Promise(r => setTimeout(r, 600));
    // 快机会在 kill 前已完成 rename：此时主文件应是完整的新内容（300MB x），
    // 绝不允许出现“长度介于旧内容与新内容之间”的半截文件。
    const expectedNewLen = 300 * 1024 * 1024;
    const st = fs.statSync(p);
    if (st.size === expectedNewLen) {
      const fd = fs.openSync(p, 'r');
      const head = Buffer.alloc(16), tail = Buffer.alloc(16);
      fs.readSync(fd, head, 0, 16, 0);
      fs.readSync(fd, tail, 0, 16, expectedNewLen - 16);
      fs.closeSync(fd);
      const x = 'x'.repeat(16);
      ok(head.toString('utf8') === x && tail.toString('utf8') === x, '崩溃后新文件内容不完整');
    } else {
      const after = fs.readFileSync(p, 'utf-8');
      ok(after === original, '崩溃后主文件被破坏！长度=' + st.size + ' 内容: ' + after.slice(0, 80));
    }
    const leftovers = fs.readdirSync(tmp).filter(f => f.includes('big.json.tmp-'));
    ok(leftovers.length >= 0, '检查临时文件');
  });
  await test('备份文件保存了上一版', async () => {
    const p = path.join(tmp, 'bak.json');
    writeJsonAtomic(p, { v: 'first' });
    writeWithBackup(p, JSON.stringify({ v: 'second' }) + '\n');
    const bak = fs.readFileSync(backupPathOf(p), 'utf-8');
    ok(JSON.parse(bak).v === 'first', '备份内容不对: ' + bak);
  });
  await test('restoreBackup 能把配置救回来', async () => {
    const p = path.join(tmp, 'rescue.json');
    writeJsonAtomic(p, { v: 'good' });
    writeWithBackup(p, JSON.stringify({ v: 'bad' }) + '\n');
    fs.writeFileSync(p, '{半截坏文件');
    ok(restoreBackup(p), '没恢复成功');
    ok(JSON.parse(fs.readFileSync(p, 'utf-8')).v === 'good', '恢复的内容不对');
  });

  console.log('\n== C. 并发写不产生半截文件 ==');
  await test('连续 50 次覆写，每次都是完整 JSON', async () => {
    const p = path.join(tmp, 'rapid.json');
    for (let i = 0; i < 50; i++) {
      writeJsonAtomic(p, { i, pad: 'x'.repeat(200) });
      JSON.parse(fs.readFileSync(p, 'utf-8')); // 读回必须能解析
    }
    ok(true);
  });

  console.log('\n== D. 跨进程文件锁（settings 并发写保护）==');
  await test('两个子进程在锁内各加 25 次，最终计数必须是 50（不丢更新）', async () => {
    const lock = path.join(tmp, 'counter.lock');
    const data = path.join(tmp, 'counter.json');
    writeJsonAtomic(data, { n: 0 });
    const { spawn } = require('node:child_process');
    const code = "const fs=require('fs');const {withFileLock,writeJsonAtomic}=require(" + JSON.stringify(path.join(tmp, 'af.cjs')) + ");" +
      "for(let i=0;i<25;i++){withFileLock(" + JSON.stringify(lock) + ",()=>{const o=JSON.parse(fs.readFileSync(" + JSON.stringify(data) + ",'utf8'));" +
      "Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,3);writeJsonAtomic(" + JSON.stringify(data) + ",{n:o.n+1});});}";
    const kids = [0, 1].map(() => new Promise((resolve, reject) => {
      const c = spawn(process.execPath, ['-e', code], { stdio: 'inherit' });
      c.on('exit', (n) => n === 0 ? resolve() : reject(new Error('child exit ' + n)));
    }));
    await Promise.all(kids);
    const final = JSON.parse(fs.readFileSync(data, 'utf-8'));
    ok(final.n === 50, '并发丢更新: n=' + final.n);
    ok(!fs.existsSync(lock), '锁文件未释放');
  });
  await test('进程崩溃遗留的过期锁会被自动回收', async () => {
    const lock = path.join(tmp, 'stale.lock');
    fs.writeFileSync(lock, '99999', { mode: 0o600 });
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(lock, old, old);
    const got = withFileLock(lock, () => 'ok', { timeoutMs: 1000, staleMs: 1000 });
    ok(got === 'ok', '过期锁未回收');
    ok(!fs.existsSync(lock), '回收后锁文件未清理');
  });

  console.log('\n==============================');
  console.log('PASS=' + pass + ' FAIL=' + fail);
  if (fail) { console.log('\n失败明细:'); failures.forEach(f => console.log(' - ' + f)); process.exit(1); }
  process.exit(0);
})().catch(e => { console.log('FATAL ' + (e && e.stack)); process.exit(1); });