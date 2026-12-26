/* 构建一次性配置/订阅 worker（在 ELECTRON_RUN_AS_NODE=1 下运行，跑完即退，无常驻进程） */
'use strict'
const path = require('node:path')
const fs = require('node:fs')
const esbuild = require('esbuild')

const ROOT = path.resolve(__dirname, '..')
const outDir = path.join(ROOT, 'resources', 'bin')
fs.mkdirSync(outDir, { recursive: true })
esbuild.buildSync({
  entryPoints: [path.join(ROOT, 'src', 'worker', 'index.ts')],
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  external: ['electron'],
  outfile: path.join(outDir, 'imrocket-worker.cjs'),
  logLevel: 'info'
})
fs.copyFileSync(path.join(ROOT, 'src', 'worker', 'preload.cjs'), path.join(outDir, 'imrocket-worker-preload.cjs'))
fs.chmodSync(path.join(ROOT, 'resources/bin/imrocket-worker.cjs'), 0o644)
fs.chmodSync(path.join(ROOT, 'resources/bin/imrocket-worker-preload.cjs'), 0o644)
console.log('[worker] built resources/bin/imrocket-worker.cjs + preload')
