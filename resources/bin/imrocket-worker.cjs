var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __esm = (fn, res) => function __init() {
  return fn && (res = (0, fn[__getOwnPropNames(fn)[0]])(fn = 0)), res;
};
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// src/main/proxy-http.ts
function normalizeHeaders(h) {
  const out = {};
  for (const k of Object.keys(h)) out[k.toLowerCase()] = h[k];
  return out;
}
function proxyAuthHeader(proxy) {
  if (!proxy.username && !proxy.password) return {};
  const raw = decodeURIComponent(proxy.username) + ":" + decodeURIComponent(proxy.password);
  return { "Proxy-Authorization": "Basic " + Buffer.from(raw).toString("base64") };
}
function requestThroughProxy(target, opts) {
  return new Promise((resolve, reject) => {
    let proxy;
    try {
      proxy = new URL(opts.proxyUrl);
      if (proxy.protocol !== "http:") throw new Error("\u4EC5\u652F\u6301\u672C\u673A HTTP \u4EE3\u7406");
      if (target.protocol !== "http:" && target.protocol !== "https:") throw new Error("\u4EC5\u652F\u6301 HTTP/HTTPS \u5730\u5740");
    } catch (e) {
      reject(new Error("\u4EE3\u7406\u5730\u5740\u65E0\u6548\uFF1A" + String(e?.message || e)));
      return;
    }
    const timeout = Math.max(1e3, Number(opts.idleTimeoutMs) || Number(opts.timeoutMs) || 15e3);
    const isHttps = target.protocol === "https:";
    const targetPort = Number(target.port || (isHttps ? 443 : 80));
    const headers = {
      Host: target.host,
      "User-Agent": "iRocket-Updater",
      Accept: "*/*",
      Connection: "close",
      ...opts.headers || {}
    };
    const proxyHeaders = proxyAuthHeader(proxy);
    let settled = false;
    const succeed = (res) => {
      if (!settled) {
        settled = true;
        resolve(res);
      }
    };
    const fail = (e) => {
      if (settled) return;
      settled = true;
      reject(e instanceof Error ? e : new Error(String(e?.message || e || "\u4EE3\u7406\u8BF7\u6C42\u5931\u8D25")));
    };
    try {
      if (!isHttps) {
        const req = import_node_http4.default.request({
          host: proxy.hostname,
          port: Number(proxy.port || 80),
          method: "GET",
          path: target.href,
          headers: { ...headers, ...proxyHeaders }
        }, (res) => succeed(res));
        req.on("error", fail);
        req.setTimeout(timeout, () => req.destroy(new Error("\u8BF7\u6C42\u8D85\u65F6")));
        req.end();
        return;
      }
      const conn = import_node_http4.default.request({
        host: proxy.hostname,
        port: Number(proxy.port || 80),
        method: "CONNECT",
        path: target.hostname + ":" + targetPort,
        headers: { Host: target.hostname + ":" + targetPort, ...proxyHeaders }
      });
      conn.on("connect", (res, socket, head) => {
        if (res.statusCode !== 200) {
          socket.destroy();
          fail(new Error("\u4EE3\u7406 CONNECT \u8FD4\u56DE HTTP " + res.statusCode));
          return;
        }
        if (head && head.length) socket.unshift(head);
        const tlsSocket = import_node_tls2.default.connect({
          socket,
          servername: target.hostname,
          ALPNProtocols: ["http/1.1"],
          ...opts.ca ? { ca: opts.ca } : {}
        });
        tlsSocket.on("error", fail);
        tlsSocket.setTimeout(timeout, () => tlsSocket.destroy(new Error("\u8BF7\u6C42\u8D85\u65F6")));
        const agent = new import_node_http4.default.Agent({ keepAlive: false });
        agent.createConnection = () => tlsSocket;
        const req = import_node_http4.default.request({
          host: target.hostname,
          port: targetPort,
          path: target.pathname + target.search,
          method: "GET",
          headers,
          agent
        }, (innerRes) => succeed(innerRes));
        req.on("error", fail);
        req.setTimeout(timeout, () => req.destroy(new Error("\u8BF7\u6C42\u8D85\u65F6")));
        req.end();
      });
      conn.on("error", fail);
      conn.setTimeout(timeout, () => conn.destroy(new Error("\u8BF7\u6C42\u8D85\u65F6")));
      conn.end();
    } catch (e) {
      fail(e);
    }
  });
}
function isRedirect(status) {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}
async function followRedirect(url, opts, onResponse) {
  const maxRedirects = Math.min(10, Math.max(0, Number(opts.maxRedirects) || 5));
  let current = url;
  for (let i = 0; i <= maxRedirects; i++) {
    const target = new URL(current);
    const res = await requestThroughProxy(target, opts);
    const status = Number(res.statusCode || 0);
    if (isRedirect(status) && res.headers.location) {
      res.resume();
      if (i === maxRedirects) throw new Error("\u91CD\u5B9A\u5411\u6B21\u6570\u8FC7\u591A");
      current = new URL(String(res.headers.location), current).toString();
      continue;
    }
    return await onResponse(res, current);
  }
  throw new Error("\u91CD\u5B9A\u5411\u6B21\u6570\u8FC7\u591A");
}
async function proxyFetchBuffer(url, opts) {
  const maxBytes = Math.max(1024, Number(opts.maxBytes) || 8 * 1024 * 1024);
  return followRedirect(url, opts, async (res, finalUrl) => {
    const status = Number(res.statusCode || 0);
    const chunks = [];
    let total = 0;
    for await (const chunk of res) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        res.destroy();
        throw new Error("\u54CD\u5E94\u5185\u5BB9\u8FC7\u5927");
      }
      chunks.push(buf);
    }
    return { status, headers: normalizeHeaders(res.headers), body: Buffer.concat(chunks), finalUrl };
  });
}
async function downloadViaProxy(url, destPath, opts) {
  try {
    return await followRedirect(url, opts, async (res, finalUrl) => {
      const status = Number(res.statusCode || 0);
      if (status < 200 || status >= 300) {
        res.resume();
        throw new Error("\u4E0B\u8F7D\u5931\u8D25 HTTP " + status);
      }
      const lenHeader = Number(res.headers["content-length"] || 0);
      const maxBytes = Number(opts.maxBytes) || 0;
      if (maxBytes > 0 && lenHeader > maxBytes) {
        res.destroy();
        throw new Error("\u66F4\u65B0\u5305\u8FC7\u5927");
      }
      let received = 0;
      let lastReport = 0;
      const total = lenHeader || 0;
      const counter = new import_node_stream.Transform({
        transform(chunk, _enc, cb) {
          received += chunk.length;
          const now = Date.now();
          if (opts.onProgress && now - lastReport >= 120) {
            lastReport = now;
            opts.onProgress(received, total);
          }
          cb(null, chunk);
        },
        flush(cb) {
          if (opts.onProgress) opts.onProgress(received, total);
          cb();
        }
      });
      await (0, import_promises.pipeline)(res, counter, import_node_fs11.default.createWriteStream(destPath));
      const bytes = import_node_fs11.default.statSync(destPath).size;
      if (maxBytes > 0 && bytes > maxBytes) throw new Error("\u66F4\u65B0\u5305\u8FC7\u5927");
      return { status, headers: normalizeHeaders(res.headers), bytes, finalUrl };
    });
  } catch (e) {
    try {
      if (import_node_fs11.default.existsSync(destPath)) import_node_fs11.default.unlinkSync(destPath);
    } catch {
    }
    throw e;
  }
}
var import_node_fs11, import_node_http4, import_node_tls2, import_promises, import_node_stream;
var init_proxy_http = __esm({
  "src/main/proxy-http.ts"() {
    import_node_fs11 = __toESM(require("node:fs"));
    import_node_http4 = __toESM(require("node:http"));
    import_node_tls2 = __toESM(require("node:tls"));
    import_promises = require("node:stream/promises");
    import_node_stream = require("node:stream");
  }
});

// src/main/core-updater.ts
var core_updater_exports = {};
__export(core_updater_exports, {
  CORE_REPO: () => CORE_REPO,
  SINGBOX_REPO: () => SINGBOX_REPO,
  coreRepoFor: () => coreRepoFor,
  detectPlatform: () => detectPlatform,
  downloadCoreAsset: () => downloadCoreAsset,
  fetchLatestCoreRelease: () => fetchLatestCoreRelease,
  installCoreBinary: () => installCoreBinary,
  parseCoreVersion: () => parseCoreVersion,
  parseGhRelease: () => parseGhRelease,
  rollbackCoreBinary: () => rollbackCoreBinary
});
function coreRepoFor(kernel = "mihomo") {
  return kernel === "singbox" ? SINGBOX_REPO : CORE_REPO;
}
function detectPlatform(platform = process.platform, arch = process.arch) {
  const os = platform === "win32" ? "windows" : platform === "darwin" ? "darwin" : platform;
  const a = arch === "x64" ? "amd64" : arch === "arm64" ? "arm64" : arch;
  return os + "-" + a;
}
function parseGhRelease(raw, platform = detectPlatform(), kernel = "mihomo") {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw;
  const tag = typeof o.tag_name === "string" ? o.tag_name : "";
  if (!tag) return null;
  const assets = Array.isArray(o.assets) ? o.assets : [];
  const isStandardMihomoAsset = (name) => (
    // mihomo 发布同时提供 compatible（老 CPU）与 v1/v2/v3 指令集变体；默认应选标准构建，避免把兼容版当常规内核装给现代机器
    !/compatible|go\d+|-v[123]-/i.test(name)
  );
  const hit = kernel === "singbox" ? assets.find(
    (a) => a && typeof a.name === "string" && a.name.includes(platform) && a.name.endsWith(".tar.gz") && !/legacy/i.test(a.name)
  ) : (() => {
    const candidates = assets.filter(
      (a) => a && typeof a.name === "string" && a.name.includes(platform) && (a.name.endsWith(".gz") || a.name.endsWith(".zip"))
    );
    return candidates.find((a) => isStandardMihomoAsset(a.name)) || candidates[0];
  })();
  if (!hit) return null;
  if (typeof hit.browser_download_url !== "string" || !/^https:\/\//i.test(hit.browser_download_url)) return null;
  const info = {
    version: tag.replace(/^v/i, ""),
    assetName: String(hit.name),
    url: String(hit.browser_download_url)
  };
  if (typeof hit.digest === "string" && /^sha256:[0-9a-f]{64}$/i.test(hit.digest.trim())) {
    info.sha256 = hit.digest.trim().slice(7).toLowerCase();
  }
  if (typeof hit.size === "number") info.size = hit.size;
  if (typeof o.published_at === "string") info.publishedAt = o.published_at;
  if (typeof o.body === "string") info.notes = o.body.slice(0, 2e3);
  return info;
}
async function fetchLatestCoreRelease(repo = CORE_REPO, platform = detectPlatform(), timeoutMs = 2e4, opts = {}, kernel = repo === SINGBOX_REPO ? "singbox" : "mihomo") {
  const url = "https://api.github.com/repos/" + repo + "/releases/latest";
  const headers = { "User-Agent": "iMrocket-desktop", "Accept": "application/vnd.github+json" };
  const parse = (json2) => {
    const info = parseGhRelease(json2, platform, kernel);
    if (!info) throw new Error("\u8BE5 release \u6CA1\u6709\u9002\u914D " + platform + " \u7684\u8D44\u4EA7");
    return info;
  };
  const direct = async () => {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const res = await fetch(url, { signal: ac.signal, headers });
      if (!res.ok) throw new Error("GitHub \u8FD4\u56DE HTTP " + res.status);
      return parse(await res.json());
    } finally {
      clearTimeout(timer);
    }
  };
  if (!opts.proxyUrl) return direct();
  try {
    const r = await proxyFetchBuffer(url, { proxyUrl: opts.proxyUrl, timeoutMs, maxBytes: 2 * 1024 * 1024, headers });
    if (r.status < 200 || r.status >= 300) throw new Error("GitHub \u8FD4\u56DE HTTP " + r.status);
    return parse(JSON.parse(r.body.toString("utf8")));
  } catch (proxyErr) {
    if (opts.directFallback === false) throw proxyErr;
    try {
      return await direct();
    } catch (directErr) {
      throw new Error("\u901A\u8FC7\u4EE3\u7406\u68C0\u67E5\u5185\u6838\u66F4\u65B0\u5931\u8D25\uFF08" + String(proxyErr?.message || proxyErr) + "\uFF09\uFF1B\u76F4\u8FDE\u4E5F\u5931\u8D25\uFF08" + String(directErr?.message || directErr) + "\uFF09");
    }
  }
}
function parseCoreVersion(text) {
  const m = String(text || "").match(/v?(\d+\.\d+\.\d+[\w.+-]*)/);
  return m ? m[1] : "";
}
function findFileRecursive(root, match, depth = 0) {
  if (depth > 4) return "";
  let entries = [];
  try {
    entries = import_node_fs12.default.readdirSync(root, { withFileTypes: true });
  } catch {
    return "";
  }
  for (const ent of entries) {
    const full = import_node_path12.default.join(root, ent.name);
    if (ent.isFile() && match(ent.name, full)) return full;
  }
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const hit = findFileRecursive(import_node_path12.default.join(root, ent.name), match, depth + 1);
    if (hit) return hit;
  }
  return "";
}
async function downloadCoreAsset(info, destDir, timeoutMs = 6e5, opts = {}, kernel = info.assetName.endsWith(".tar.gz") ? "singbox" : "mihomo", onProgress) {
  import_node_fs12.default.mkdirSync(destDir, { recursive: true });
  const isSingbox = kernel === "singbox" || info.assetName.endsWith(".tar.gz");
  const outPath = import_node_path12.default.join(destDir, isSingbox ? "sing-box-new" : "mihomo-new");
  const gzPath = import_node_path12.default.join(destDir, isSingbox ? "sing-box-new.tar.gz" : "mihomo-new.gz");
  const attempt = async (via) => {
    try {
      if (import_node_fs12.default.existsSync(gzPath)) import_node_fs12.default.unlinkSync(gzPath);
    } catch {
    }
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      if (via === "proxy") {
        if (!opts.proxyUrl) throw new Error("\u672A\u914D\u7F6E\u4EE3\u7406");
        await downloadViaProxy(info.url, gzPath, { proxyUrl: opts.proxyUrl, timeoutMs, idleTimeoutMs: Math.min(timeoutMs, 3e4), onProgress: onProgress ? (r, t) => onProgress({ received: r, total: t }) : void 0 });
      } else {
        const res = await fetch(info.url, { signal: ac.signal, redirect: "follow", headers: { "User-Agent": "iMrocket-desktop" } });
        if (!res.ok) throw new Error("\u4E0B\u8F7D\u5931\u8D25 HTTP " + res.status);
        const total = Number(res.headers.get("content-length") || 0) || 0;
        if (res.body && typeof res.body.getReader === "function") {
          const reader = res.body.getReader();
          const chunks = [];
          let received = 0;
          let lastReport = 0;
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value && value.byteLength) {
              const b = Buffer.from(value);
              chunks.push(b);
              received += b.length;
              const now = Date.now();
              if (onProgress && now - lastReport >= 120) {
                lastReport = now;
                onProgress({ received, total });
              }
            }
          }
          if (onProgress) onProgress({ received, total });
          if (!received) throw new Error("\u4E0B\u8F7D\u5185\u5BB9\u4E3A\u7A7A");
          import_node_fs12.default.writeFileSync(gzPath, Buffer.concat(chunks));
        } else {
          const buf2 = Buffer.from(await res.arrayBuffer());
          if (!buf2.length) throw new Error("\u4E0B\u8F7D\u5185\u5BB9\u4E3A\u7A7A");
          import_node_fs12.default.writeFileSync(gzPath, buf2);
          if (onProgress) onProgress({ received: buf2.length, total: buf2.length });
        }
      }
      const buf = import_node_fs12.default.readFileSync(gzPath);
      if (!buf.length) throw new Error("\u4E0B\u8F7D\u5185\u5BB9\u4E3A\u7A7A");
      if (isSingbox) {
        const archiveSha2 = import_node_crypto4.default.createHash("sha256").update(buf).digest("hex");
        if (info.sha256 && archiveSha2 !== info.sha256.toLowerCase()) {
          return { ok: false, sha256: archiveSha2, reason: "SHA-256 \u4E0D\u5339\u914D\uFF08\u671F\u671B " + info.sha256.slice(0, 12) + "\u2026\uFF0C\u5B9E\u9645 " + archiveSha2.slice(0, 12) + "\u2026\uFF09", via };
        }
        const extractDir = import_node_path12.default.join(destDir, "sing-box-extract");
        try {
          import_node_fs12.default.rmSync(extractDir, { recursive: true, force: true });
        } catch {
        }
        import_node_fs12.default.mkdirSync(extractDir, { recursive: true });
        (0, import_node_child_process5.execFileSync)("/usr/bin/tar", ["-xzf", gzPath, "-C", extractDir], { stdio: "ignore", timeout: 6e4 });
        const inner = findFileRecursive(extractDir, (name, full) => name === "sing-box" && import_node_fs12.default.statSync(full).isFile());
        if (!inner) return { ok: false, reason: "sing-box \u538B\u7F29\u5305\u5185\u672A\u627E\u5230 sing-box \u53EF\u6267\u884C\u6587\u4EF6", via };
        const raw2 = import_node_fs12.default.readFileSync(inner);
        const sha2 = import_node_crypto4.default.createHash("sha256").update(raw2).digest("hex");
        import_node_fs12.default.writeFileSync(outPath, raw2);
        import_node_fs12.default.chmodSync(outPath, 493);
        try {
          import_node_fs12.default.rmSync(extractDir, { recursive: true, force: true });
        } catch {
        }
        return { ok: true, file: outPath, sha256: sha2, bytes: raw2.length, via };
      }
      const archiveSha = import_node_crypto4.default.createHash("sha256").update(buf).digest("hex");
      if (info.sha256 && archiveSha !== info.sha256.toLowerCase()) {
        return { ok: false, sha256: archiveSha, reason: "SHA-256 \u4E0D\u5339\u914D\uFF08\u671F\u671B " + info.sha256.slice(0, 12) + "\u2026\uFF0C\u5B9E\u9645 " + archiveSha.slice(0, 12) + "\u2026\uFF09", via };
      }
      const raw = info.assetName.endsWith(".gz") ? import_node_zlib.default.gunzipSync(buf) : buf;
      const sha = import_node_crypto4.default.createHash("sha256").update(raw).digest("hex");
      import_node_fs12.default.writeFileSync(outPath, raw);
      import_node_fs12.default.chmodSync(outPath, 493);
      return { ok: true, file: outPath, sha256: sha, bytes: raw.length, via };
    } catch (e) {
      return { ok: false, reason: String(e?.message || e), via };
    } finally {
      clearTimeout(timer);
      try {
        if (import_node_fs12.default.existsSync(gzPath)) import_node_fs12.default.unlinkSync(gzPath);
      } catch {
      }
    }
  };
  if (!opts.proxyUrl) return attempt("direct");
  const viaProxy = await attempt("proxy");
  if (viaProxy.ok) return viaProxy;
  if (opts.directFallback === false) return viaProxy;
  const viaDirect = await attempt("direct");
  if (viaDirect.ok) return viaDirect;
  return { ok: false, reason: "\u4EE3\u7406\u4E0B\u8F7D\u5931\u8D25\uFF08" + String(viaProxy.reason || "\u672A\u77E5\u9519\u8BEF") + "\uFF09\uFF1B\u76F4\u8FDE\u4E5F\u5931\u8D25\uFF08" + String(viaDirect.reason || "\u672A\u77E5\u9519\u8BEF") + "\uFF09" };
}
function adhocSign(file2) {
  if (process.platform !== "darwin") return;
  try {
    (0, import_node_child_process5.execFileSync)("/usr/bin/codesign", ["--force", "--sign", "-", file2], { stdio: "ignore", timeout: 2e4 });
  } catch {
  }
}
function installCoreBinary(targetPath, newBinaryPath) {
  if (!import_node_fs12.default.existsSync(newBinaryPath)) return { ok: false, reason: "\u65B0\u5185\u6838\u6587\u4EF6\u4E0D\u5B58\u5728" };
  const backupPath = targetPath + ".bak-" + Date.now();
  let moved = false;
  try {
    if (import_node_fs12.default.existsSync(targetPath)) {
      import_node_fs12.default.renameSync(targetPath, backupPath);
      moved = true;
    }
    import_node_fs12.default.copyFileSync(newBinaryPath, targetPath);
    import_node_fs12.default.chmodSync(targetPath, 493);
    adhocSign(targetPath);
    return { ok: true, backupPath };
  } catch (e) {
    try {
      if (import_node_fs12.default.existsSync(targetPath)) import_node_fs12.default.unlinkSync(targetPath);
    } catch {
    }
    if (moved) {
      try {
        import_node_fs12.default.renameSync(backupPath, targetPath);
      } catch {
      }
    }
    return { ok: false, reason: String(e?.message || e) };
  }
}
function rollbackCoreBinary(targetPath, backupPath) {
  try {
    if (!import_node_fs12.default.existsSync(backupPath)) return false;
    if (import_node_fs12.default.existsSync(targetPath)) import_node_fs12.default.unlinkSync(targetPath);
    import_node_fs12.default.renameSync(backupPath, targetPath);
    import_node_fs12.default.chmodSync(targetPath, 493);
    return true;
  } catch {
    return false;
  }
}
var import_node_fs12, import_node_path12, import_node_zlib, import_node_crypto4, import_node_child_process5, CORE_REPO, SINGBOX_REPO;
var init_core_updater = __esm({
  "src/main/core-updater.ts"() {
    import_node_fs12 = __toESM(require("node:fs"));
    import_node_path12 = __toESM(require("node:path"));
    import_node_zlib = __toESM(require("node:zlib"));
    import_node_crypto4 = __toESM(require("node:crypto"));
    import_node_child_process5 = require("node:child_process");
    init_proxy_http();
    CORE_REPO = "MetaCubeX/mihomo";
    SINGBOX_REPO = "SagerNet/sing-box";
  }
});

// src/worker/index.ts
var import_node_fs13 = __toESM(require("node:fs"));
var import_node_path13 = __toESM(require("node:path"));

// src/main/store.ts
var import_electron = require("electron");
var import_node_fs3 = __toESM(require("node:fs"));

// src/main/atomic-file.ts
var import_node_fs = __toESM(require("node:fs"));
var import_node_path = __toESM(require("node:path"));
function writeFileAtomic(filePath, data) {
  const dir = import_node_path.default.dirname(filePath);
  import_node_fs.default.mkdirSync(dir, { recursive: true });
  const tmp = import_node_path.default.join(dir, "." + import_node_path.default.basename(filePath) + ".tmp-" + process.pid + "-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8));
  let fd = null;
  try {
    fd = import_node_fs.default.openSync(tmp, "wx", 384);
    import_node_fs.default.writeFileSync(fd, data, "utf-8");
    try {
      import_node_fs.default.fsyncSync(fd);
    } catch {
    }
    import_node_fs.default.closeSync(fd);
    fd = null;
    try {
      import_node_fs.default.chmodSync(tmp, 384);
    } catch {
    }
    import_node_fs.default.renameSync(tmp, filePath);
    try {
      import_node_fs.default.chmodSync(filePath, 384);
    } catch {
    }
  } catch (e) {
    if (fd !== null) {
      try {
        import_node_fs.default.closeSync(fd);
      } catch {
      }
    }
    try {
      if (import_node_fs.default.existsSync(tmp)) import_node_fs.default.unlinkSync(tmp);
    } catch {
    }
    throw e;
  }
}
function backupPathOf(filePath) {
  return filePath + ".bak";
}
function writeWithBackup(filePath, data) {
  const bak = backupPathOf(filePath);
  let hadOld = false;
  let oldData = null;
  try {
    if (import_node_fs.default.existsSync(filePath)) {
      oldData = import_node_fs.default.readFileSync(filePath, "utf-8");
      hadOld = true;
      import_node_fs.default.writeFileSync(bak, oldData, { encoding: "utf-8", mode: 384 });
      try {
        import_node_fs.default.chmodSync(bak, 384);
      } catch {
      }
    }
  } catch {
  }
  try {
    writeFileAtomic(filePath, data);
    const back = import_node_fs.default.readFileSync(filePath, "utf-8");
    if (back !== data) throw new Error("\u5199\u540E\u6821\u9A8C\u4E0D\u4E00\u81F4\uFF1A\u6587\u4EF6\u5185\u5BB9\u4E0E\u9884\u671F\u4E0D\u540C");
  } catch (e) {
    if (hadOld && oldData !== null) {
      try {
        writeFileAtomic(filePath, oldData);
      } catch {
      }
    }
    throw e;
  }
}

// src/main/settings-migrate.ts
var SETTINGS_SCHEMA_VERSION = 7;
function v1ToV2(s) {
  const next = { ...s };
  delete next.themeTokens;
  next.theme = "system";
  return next;
}
function v2ToV3(s) {
  const next = { ...s };
  if (!next.autoUpdateMin || !Number.isFinite(Number(next.autoUpdateMin)) || Number(next.autoUpdateMin) < 5) next.autoUpdateMin = 360;
  if (next.simpleMode === false || next.simpleMode === void 0) next.simpleMode = true;
  return next;
}
function v3ToV4(s) {
  const next = { ...s };
  next.tun = { ...next.tun && typeof next.tun === "object" ? next.tun : {}, enable: false };
  return next;
}
function v4ToV5(s) {
  const next = { ...s };
  next.closeToTray = false;
  next.sysProxyMode = next.sysProxyMode === "clear" ? "clear" : "auto";
  return next;
}
function v5ToV6(s) {
  const next = { ...s };
  const d = next.dns;
  const eqArr = (a, b) => Array.isArray(a) && a.length === b.length && a.every((x, i) => String(x) === b[i]);
  const legacyDefault = d && typeof d === "object" && !Array.isArray(d) && d.enable !== false && d.enhancedMode === "fake-ip" && eqArr(d.nameserver, ["223.5.5.5", "119.29.29.29"]) && eqArr(d.fallback, ["8.8.8.8", "1.1.1.1"]) && d.respectRules === void 0 && d.defaultNameserver === void 0 && d.proxyServerNameserver === void 0 && d.preset === void 0;
  if (legacyDefault) {
    next.dns = {
      ...d,
      nameserver: ["https://dns.alidns.com/dns-query", "https://doh.pub/dns-query"],
      fallback: ["https://cloudflare-dns.com/dns-query", "https://dns.google/dns-query"],
      defaultNameserver: ["223.5.5.5", "119.29.29.29"],
      proxyServerNameserver: ["223.5.5.5", "119.29.29.29"],
      respectRules: true,
      fallbackFilterGeoip: true,
      fallbackFilterGeoipCode: "CN",
      ipv6: false,
      preset: "encrypted"
    };
  }
  return next;
}
function v6ToV7(s) {
  const next = { ...s };
  next.dnsLog = true;
  return next;
}
var MIGRATIONS = {
  1: v1ToV2,
  2: v2ToV3,
  3: v3ToV4,
  4: v4ToV5,
  5: v5ToV6,
  6: v6ToV7
};
function migrateSettings(raw) {
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? { ...raw } : {};
  const from = typeof src.schemaVersion === "number" && Number.isFinite(src.schemaVersion) ? src.schemaVersion : 1;
  if (from >= SETTINGS_SCHEMA_VERSION) {
    return { settings: src, changed: false, from, to: SETTINGS_SCHEMA_VERSION };
  }
  let cur = src;
  for (let v = from; v < SETTINGS_SCHEMA_VERSION; v++) {
    const step = MIGRATIONS[v];
    if (!step) break;
    cur = step(cur);
  }
  cur.schemaVersion = SETTINGS_SCHEMA_VERSION;
  return { settings: cur, changed: true, from, to: SETTINGS_SCHEMA_VERSION };
}

// src/main/request-options.ts
var MAX_SUB_HEADERS = 20;
var MAX_HEADER_VALUE_LEN = 4096;
var HEADER_NAME_RE = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
var CONTROL_RE = /[\x00-\x08\x0a-\x1f\x7f]/;
var FORBIDDEN_HEADERS = /* @__PURE__ */ new Set([
  "host",
  "connection",
  "content-length",
  "transfer-encoding",
  "upgrade",
  "proxy-authorization",
  "proxy-connection",
  "user-agent",
  "te",
  "trailer",
  "keep-alive"
]);
function rawEntries(input) {
  if (input == null) return [];
  if (Array.isArray(input)) {
    return input.map((item, i) => ({
      name: String(item && typeof item === "object" ? item.name ?? item.key ?? "" : ""),
      value: item && typeof item === "object" ? item.value ?? item.val ?? "" : "",
      index: i + 1
    }));
  }
  if (typeof input === "object") {
    return Object.keys(input).map((k, i) => ({ name: k, value: input[k], index: i + 1 }));
  }
  return [{ name: "", value: input, index: 1 }];
}
function normalizeSubHeaders(input) {
  const errors = [];
  const headers = {};
  const byLower = /* @__PURE__ */ new Map();
  const entries = rawEntries(input);
  if (entries.length > MAX_SUB_HEADERS) errors.push("\u81EA\u5B9A\u4E49\u8BF7\u6C42\u5934\u6700\u591A " + MAX_SUB_HEADERS + " \u9879");
  for (const ent of entries) {
    const name = String(ent.name ?? "").trim();
    const value = String(ent.value ?? "").trim();
    if (!name) {
      errors.push("\u7B2C " + ent.index + " \u9879\u7F3A\u5C11\u8BF7\u6C42\u5934\u540D\u79F0");
      continue;
    }
    if (!HEADER_NAME_RE.test(name)) {
      errors.push("\u8BF7\u6C42\u5934\u540D\u79F0\u4E0D\u5408\u6CD5\uFF1A" + name.slice(0, 40));
      continue;
    }
    if (name.length > 64) {
      errors.push("\u8BF7\u6C42\u5934\u540D\u79F0\u8FC7\u957F\uFF1A" + name.slice(0, 40));
      continue;
    }
    const lower = name.toLowerCase();
    if (FORBIDDEN_HEADERS.has(lower)) {
      errors.push("\u4E0D\u652F\u6301\u81EA\u5B9A\u4E49\u8BF7\u6C42\u5934\uFF1A" + name);
      continue;
    }
    if (!value) {
      errors.push("\u8BF7\u6C42\u5934\u300C" + name + "\u300D\u7684\u503C\u4E0D\u80FD\u4E3A\u7A7A");
      continue;
    }
    if (value.length > MAX_HEADER_VALUE_LEN) {
      errors.push("\u8BF7\u6C42\u5934\u300C" + name + "\u300D\u7684\u503C\u8FC7\u957F");
      continue;
    }
    if (CONTROL_RE.test(value)) {
      errors.push("\u8BF7\u6C42\u5934\u300C" + name + "\u300D\u7684\u503C\u5305\u542B\u975E\u6CD5\u63A7\u5236\u5B57\u7B26");
      continue;
    }
    const prev = byLower.get(lower);
    if (prev && prev !== name) delete headers[prev];
    byLower.set(lower, name);
    headers[name] = value;
  }
  return { ok: errors.length === 0, headers, errors };
}
function sanitizeUserAgent(raw) {
  const s = String(raw ?? "").trim();
  if (!s || CONTROL_RE.test(s)) return "";
  return s.slice(0, 256);
}
function resolveSubRequest(sub, settings) {
  const subUa = sanitizeUserAgent(sub && sub.userAgent);
  const globalUa = sanitizeUserAgent(settings && settings.subUserAgent);
  const subHeaders = normalizeSubHeaders(sub && sub.headers);
  const globalHeaders = normalizeSubHeaders(settings && settings.subHeaders);
  const useSub = !!(sub && sub.headers && typeof sub.headers === "object" && Object.keys(sub.headers).length > 0);
  return {
    userAgent: subUa || globalUa,
    headers: useSub ? subHeaders.headers : globalHeaders.headers
  };
}
var MUX_PROTOCOLS = ["smux", "yamux", "h2mux"];
var DEFAULT_MUX_SETTINGS = {
  enable: false,
  protocol: "smux",
  maxConnections: 8,
  minStreams: 8,
  padding: false,
  statistic: false
};
var SMUX_PROTOCOLS = /* @__PURE__ */ new Set(["ss", "vmess", "vless", "trojan", "socks5", "http"]);
function clampInt(v, min, max, def) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return def;
  return Math.max(min, Math.min(max, n));
}
function normalizeMuxSettings(input) {
  const o = input && typeof input === "object" ? input : {};
  const proto = String(o.protocol ?? "").toLowerCase();
  return {
    enable: o.enable === true,
    protocol: MUX_PROTOCOLS.includes(proto) ? proto : DEFAULT_MUX_SETTINGS.protocol,
    maxConnections: clampInt(o.maxConnections, 1, 128, DEFAULT_MUX_SETTINGS.maxConnections),
    minStreams: clampInt(o.minStreams, 1, 64, DEFAULT_MUX_SETTINGS.minStreams),
    padding: o.padding === true,
    statistic: o.statistic === true
  };
}
function applyMuxToProxies(proxies, input) {
  const cfg = normalizeMuxSettings(input);
  for (const p of proxies) {
    if (!p || typeof p !== "object" || !SMUX_PROTOCOLS.has(String(p.type || "").toLowerCase())) continue;
    const raw = p.smux && typeof p.smux === "object" ? { ...p.smux } : null;
    if (!raw && !cfg.enable) continue;
    const ex = raw || {};
    if (ex.enabled === void 0 && ex.enable !== void 0) ex.enabled = !!ex.enable;
    delete ex.enable;
    const on = ex.enabled === true || ex.enabled !== false && cfg.enable;
    if (!on) {
      if (raw) p.smux = { ...ex, enabled: false };
      continue;
    }
    if (!cfg.enable) {
      const out = { ...ex, enabled: true };
      if (out.protocol !== void 0) {
        const proto2 = String(out.protocol).toLowerCase();
        out.protocol = MUX_PROTOCOLS.includes(proto2) ? proto2 : "smux";
      }
      if (out["max-connections"] !== void 0) out["max-connections"] = clampInt(out["max-connections"], 1, 128, 8);
      if (out["min-streams"] !== void 0) out["min-streams"] = clampInt(out["min-streams"], 1, 64, 8);
      if (out.padding !== void 0) out.padding = out.padding === true;
      if (out.statistic !== void 0) out.statistic = out.statistic === true;
      p.smux = out;
      continue;
    }
    const proto = String(ex.protocol || cfg.protocol).toLowerCase();
    p.smux = {
      enabled: true,
      protocol: MUX_PROTOCOLS.includes(proto) ? proto : cfg.protocol,
      "max-connections": clampInt(ex["max-connections"], 1, 128, cfg.maxConnections),
      "min-streams": clampInt(ex["min-streams"], 1, 64, cfg.minStreams),
      padding: typeof ex.padding === "boolean" ? ex.padding : cfg.padding,
      statistic: typeof ex.statistic === "boolean" ? ex.statistic : cfg.statistic
    };
  }
}

// src/main/kill-switch.ts
var DEFAULT_KILL_SWITCH = { enable: false };
function normalizeKillSwitch(input) {
  if (input === true) return { enable: true };
  if (input === false) return { enable: false };
  if (input && typeof input === "object" && "enable" in input) {
    return { enable: input.enable === true };
  }
  return { enable: false };
}

// src/main/shortcuts.ts
var SHORTCUT_ACTIONS = [
  "showWindow",
  "toggleConnection",
  "toggleSysProxy",
  "toggleMode",
  "runLeakDrill"
];
var SHORTCUT_LABELS = {
  showWindow: "\u663E\u793A\u4E3B\u7A97\u53E3",
  toggleConnection: "\u8FDE\u63A5\u6216\u65AD\u5F00",
  toggleSysProxy: "\u5F00\u5173\u7CFB\u7EDF\u4EE3\u7406",
  toggleMode: "\u5207\u6362\u89C4\u5219\u4E0E\u5168\u5C40",
  runLeakDrill: "\u7ACB\u5373\u6CC4\u6F0F\u6F14\u7EC3"
};
var DEFAULT_SHORTCUTS = {
  enable: false,
  showWindow: "Option+Command+R",
  toggleConnection: "Option+Command+C",
  toggleSysProxy: "Option+Command+P",
  toggleMode: "Option+Command+M",
  runLeakDrill: "Option+Command+L"
};
var MODIFIER_ORDER = ["Command", "CommandOrControl", "Control", "Option", "Shift"];
var MODIFIER_ALIASES = {
  cmd: "Command",
  command: "Command",
  super: "Command",
  meta: "Command",
  ctrl: "Control",
  control: "Control",
  alt: "Option",
  option: "Option",
  commandorcontrol: "CommandOrControl",
  shift: "Shift"
};
var NAMED_KEYS = [
  "Space",
  "Tab",
  "Enter",
  "Escape",
  "Backspace",
  "Delete",
  "Left",
  "Right",
  "Up",
  "Down",
  "Plus",
  "Comma",
  "Period",
  "Slash",
  "Backslash",
  "Semicolon",
  "Quote",
  "BracketLeft",
  "BracketRight",
  "Minus",
  "Equal",
  "Backquote"
];
var NAMED_KEY_MAP = Object.fromEntries(
  NAMED_KEYS.map((k) => [k.toLowerCase(), k])
);
var MAX_ACCEL_LENGTH = 64;
function normalizeMainKey(token) {
  const t = token.trim();
  if (/^[A-Za-z]$/.test(t)) return t.toUpperCase();
  if (/^[0-9]$/.test(t)) return t;
  const fMatch = /^F([1-9]|1[0-9]|2[0-4])$/i.exec(t);
  if (fMatch) return "F" + Number(fMatch[1]);
  const named = NAMED_KEY_MAP[t.toLowerCase()];
  return named || null;
}
function validateAccelerator(input) {
  const raw = typeof input === "string" ? input.trim() : "";
  if (raw === "") return { ok: true, value: "" };
  const modifiers = [];
  const mains = [];
  const unknown = [];
  for (const seg of raw.split("+")) {
    const token = seg.trim();
    if (token === "") {
      unknown.push("+");
      continue;
    }
    const modCanon = MODIFIER_ALIASES[token.toLowerCase()];
    if (modCanon) {
      modifiers.push(modCanon);
      continue;
    }
    const main = normalizeMainKey(token);
    if (main) {
      mains.push(main);
      continue;
    }
    unknown.push(token);
  }
  if (unknown.length > 0) return { ok: false, value: "", error: `\u672A\u77E5\u6309\u952E\uFF1A${unknown.join("\u3001")}` };
  if (mains.length === 0) return { ok: false, value: "", error: "\u7F3A\u5C11\u4E3B\u952E\uFF08\u4FEE\u9970\u952E\u9700\u642D\u914D\u4E00\u4E2A\u53EF\u8BC6\u522B\u6309\u952E\uFF09" };
  if (mains.length > 1) return { ok: false, value: "", error: `\u5B58\u5728\u591A\u4E2A\u4E3B\u952E\uFF1A${mains.join("\u3001")}` };
  if (modifiers.length === 0) return { ok: false, value: "", error: "\u7F3A\u5C11\u4FEE\u9970\u952E\uFF08\u9700\u7EC4\u5408 Command/Control/Option/Shift \u4E4B\u4E00\uFF09" };
  const orderIndex = new Map(MODIFIER_ORDER.map((m, i) => [m, i]));
  const dedupMods = Array.from(new Set(modifiers)).sort(
    (a, b) => (orderIndex.get(a) ?? 99) - (orderIndex.get(b) ?? 99)
  );
  const value = [...dedupMods, mains[0]].join("+");
  if (value.length > MAX_ACCEL_LENGTH) return { ok: false, value: "", error: `\u52A0\u901F\u952E\u8FC7\u957F\uFF08\u6700\u591A ${MAX_ACCEL_LENGTH} \u5B57\u7B26\uFF09` };
  return { ok: true, value };
}
function normalizeShortcutSettings(input) {
  const src = input && typeof input === "object" ? input : {};
  const settings = {
    enable: src.enable === true,
    showWindow: DEFAULT_SHORTCUTS.showWindow,
    toggleConnection: DEFAULT_SHORTCUTS.toggleConnection,
    toggleSysProxy: DEFAULT_SHORTCUTS.toggleSysProxy,
    toggleMode: DEFAULT_SHORTCUTS.toggleMode,
    runLeakDrill: DEFAULT_SHORTCUTS.runLeakDrill
  };
  const errors = [];
  const cleared = [];
  const taken = /* @__PURE__ */ new Map();
  for (const action of SHORTCUT_ACTIONS) {
    const raw = src[action];
    if (raw === void 0 || raw === null) {
      taken.set(DEFAULT_SHORTCUTS[action], action);
      continue;
    }
    const label = SHORTCUT_LABELS[action];
    const rawStr = typeof raw === "string" ? raw : "";
    const v = validateAccelerator(rawStr);
    if (!v.ok) {
      settings[action] = "";
      cleared.push(label);
      errors.push(`${label}\uFF1A${v.error}`);
      continue;
    }
    if (v.value === "") {
      settings[action] = "";
      continue;
    }
    const dup = taken.get(v.value);
    if (dup) {
      settings[action] = "";
      cleared.push(label);
      errors.push(`\u5FEB\u6377\u952E\u51B2\u7A81\uFF1A${label} \u4E0E\u300C${SHORTCUT_LABELS[dup]}\u300D\u5DF2\u5360\u7528 ${v.value}`);
      continue;
    }
    taken.set(v.value, action);
    settings[action] = v.value;
  }
  return { settings, errors, cleared };
}

// src/main/tray-format.ts
var M = 1024 * 1024;
var G = 1024 * 1024 * 1024;
function normalizeTraySpeed(input) {
  if (input === false || input === 0 || input === "0" || input === "false") return false;
  return true;
}

// src/main/flow-ledger.ts
var import_node_fs2 = __toESM(require("node:fs"));
var import_node_path2 = __toESM(require("node:path"));
var DEFAULT_FLOW_CONFIG = { enabled: true, retentionDays: 30 };
function normalizeFlowConfig(input) {
  const src = input && typeof input === "object" ? input : {};
  const enabled = src.enabled === void 0 ? true : !!src.enabled;
  let days = Number(src.retentionDays);
  if (!Number.isFinite(days) || days <= 0) days = DEFAULT_FLOW_CONFIG.retentionDays;
  days = Math.max(1, Math.min(365, Math.round(days)));
  return { enabled, retentionDays: days };
}
function localDayKey(ts) {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function parseTime(v) {
  if (typeof v === "number" && Number.isFinite(v) && v > 0) return v;
  if (typeof v === "string" && v.trim()) {
    const t = Date.parse(v);
    if (Number.isFinite(t) && t > 0) return t;
  }
  return null;
}
function cleanIp(raw) {
  let ip = String(raw || "").trim();
  const m = /^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/.exec(ip);
  if (m) ip = m[1];
  return ip;
}
function nonNeg(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}
function buildFlowRecord(conn, opts) {
  const md = conn && conn.metadata || {};
  const chains = Array.isArray(conn?.chains) ? conn.chains.map((x) => String(x || "").trim()).filter(Boolean) : [];
  const nodeName = chains.length ? chains[0] : "";
  const outbound = chains.length ? chains[chains.length - 1] : "";
  const ip = cleanIp(md.destinationIP || md.remoteDestination || "");
  const host = String(md.host || md.sniffHost || ip || "").trim();
  const port = Math.max(0, Math.round(nonNeg(md.destinationPort)));
  const endAt = opts.endAt;
  let startAt = parseTime(conn?.start);
  if (startAt === null) startAt = parseTime(opts.firstSeenAt) ?? endAt;
  if (startAt > endAt) startAt = endAt;
  const sub = nodeName && opts.subLookup ? opts.subLookup(nodeName) : null;
  return {
    id: String(conn?.id || ""),
    host,
    ip,
    port,
    network: String(md.network || ""),
    startAt,
    endAt,
    durationMs: Math.max(0, endAt - startAt),
    up: nonNeg(conn?.upload),
    down: nonNeg(conn?.download),
    rule: String(conn?.rule || ""),
    rulePayload: String(conn?.rulePayload || ""),
    chains,
    subId: sub?.id || "",
    subName: sub?.name || "",
    nodeName,
    process: String(md.process || md.processPath || ""),
    outbound
  };
}
var FlowTracker = class {
  pending = /* @__PURE__ */ new Map();
  seq = 0;
  keyOf(conn) {
    const id = conn && typeof conn.id === "string" ? conn.id : "";
    if (id) return id;
    const md = conn && conn.metadata || {};
    const k = [md.host || md.sniffHost || md.destinationIP || "", md.destinationPort || "", conn?.start || ""].join("|");
    if (k !== "||") return "anon:" + k;
    return "anon:#" + ++this.seq;
  }
  ingest(list, now) {
    const arr = Array.isArray(list) ? list : [];
    const nextIds = /* @__PURE__ */ new Set();
    const closed = [];
    for (const raw of arr) {
      if (!raw || typeof raw !== "object") continue;
      const conn = raw.id ? raw : { ...raw, id: this.keyOf(raw) };
      const id = String(conn.id);
      nextIds.add(id);
      const cur = this.pending.get(id);
      if (cur) cur.conn = conn;
      else this.pending.set(id, { conn, firstSeenAt: now });
    }
    for (const [id, cur] of Array.from(this.pending.entries())) {
      if (nextIds.has(id)) continue;
      this.pending.delete(id);
      closed.push({ conn: cur.conn, firstSeenAt: cur.firstSeenAt, endAt: now });
    }
    return closed;
  }
  /** 给在表连接补进程归因（例如内核 process 为空、由 lsof 源端口映射稍后补齐） */
  enrichPendingProcess(resolve) {
    for (const cur of this.pending.values()) {
      const md = cur.conn && cur.conn.metadata;
      if (!md || md.process || md.processPath) continue;
      const name = resolve(cur.conn);
      if (name) md.process = name;
    }
  }
  /** 盲结算全部在表连接（流停止 / 应用退出 / 内核重启时调用） */
  flush(now) {
    const out = [];
    for (const cur of this.pending.values()) out.push({ conn: cur.conn, firstSeenAt: cur.firstSeenAt, endAt: now });
    this.pending.clear();
    return out;
  }
  size() {
    return this.pending.size;
  }
  activeIds() {
    return Array.from(this.pending.keys());
  }
};
function parseFlowLine(line) {
  const s = String(line || "").trim();
  if (!s) return null;
  try {
    const o = JSON.parse(s);
    if (!o || typeof o !== "object" || !o.id) return null;
    return {
      id: String(o.id),
      host: String(o.host || ""),
      ip: String(o.ip || ""),
      port: nonNeg(o.port),
      network: String(o.network || ""),
      startAt: parseTime(o.startAt) ?? 0,
      endAt: parseTime(o.endAt) ?? 0,
      durationMs: nonNeg(o.durationMs),
      up: nonNeg(o.up),
      down: nonNeg(o.down),
      rule: String(o.rule || ""),
      rulePayload: String(o.rulePayload || ""),
      chains: Array.isArray(o.chains) ? o.chains.map(String) : [],
      subId: String(o.subId || ""),
      subName: String(o.subName || ""),
      nodeName: String(o.nodeName || ""),
      process: String(o.process || ""),
      outbound: String(o.outbound || "")
    };
  } catch {
    return null;
  }
}
function summaryOf(records) {
  const s = { connections: records.length, up: 0, down: 0, bytes: 0, firstAt: 0, lastAt: 0 };
  for (const r of records) {
    s.up += r.up;
    s.down += r.down;
    s.bytes += r.up + r.down;
    if (!s.firstAt || r.startAt < s.firstAt) s.firstAt = r.startAt;
    if (r.endAt > s.lastAt) s.lastAt = r.endAt;
  }
  return s;
}
function hasText(hay, needle) {
  if (!needle) return true;
  return hay.toLowerCase().includes(String(needle).toLowerCase());
}
function filterRecords(records, q = {}) {
  const out = [];
  for (const r of records) {
    if (q.since !== void 0 && r.endAt < q.since) continue;
    if (q.until !== void 0 && r.endAt > q.until) continue;
    if (!hasText(r.host, q.host) && !hasText(r.ip, q.host)) continue;
    if (!hasText(r.rule, q.rule) && !hasText(r.rule + " " + r.rulePayload, q.rule)) continue;
    if (q.ruleType && !hasText(r.rule, q.ruleType)) continue;
    if (q.sub && !hasText(r.subName, q.sub) && !hasText(r.subId, q.sub)) continue;
    if (!hasText(r.nodeName, q.node)) continue;
    if (!hasText(r.process, q.process)) continue;
    out.push(r);
  }
  return out.sort((a, b) => b.endAt - a.endAt || b.startAt - a.startAt);
}
function queryRecords(all, q = {}) {
  const filtered = filterRecords(all, q);
  const limitRaw = Number(q.limit);
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(5e3, Math.floor(limitRaw)) : 200;
  const offset = Number.isFinite(Number(q.offset)) && Number(q.offset) > 0 ? Math.floor(Number(q.offset)) : 0;
  return {
    total: all.length,
    matched: filtered.length,
    records: filtered.slice(offset, offset + limit),
    summary: summaryOf(filtered)
  };
}
function flowGroupKey(r, by) {
  switch (by) {
    case "domain":
      return (r.host || "(\u672A\u77E5\u57DF\u540D)").toLowerCase();
    case "rule":
      return (r.rule || "(\u672A\u77E5\u89C4\u5219)") + (r.rulePayload ? " " + r.rulePayload : "");
    case "sub":
      return r.subName || r.subId || "(\u672A\u5F52\u5C5E\u8BA2\u9605)";
    case "node":
      return r.nodeName || "(\u672A\u77E5\u8282\u70B9)";
    case "process":
      return r.process || "(\u672A\u77E5\u8FDB\u7A0B)";
    default:
      return "(\u672A\u77E5)";
  }
}
function aggregateRecords(records, by) {
  const map2 = /* @__PURE__ */ new Map();
  let grand = 0;
  for (const r of records) {
    const key = flowGroupKey(r, by);
    const total = r.up + r.down;
    grand += total;
    let row = map2.get(key);
    if (!row) {
      row = { key, connections: 0, up: 0, down: 0, total: 0, share: 0, lastAt: 0 };
      map2.set(key, row);
    }
    row.connections += 1;
    row.up += r.up;
    row.down += r.down;
    row.total += total;
    if (r.endAt > row.lastAt) row.lastAt = r.endAt;
  }
  const rows = Array.from(map2.values());
  for (const row of rows) row.share = grand > 0 ? Math.round(row.total / grand * 1e3) / 10 : 0;
  rows.sort((a, b) => b.total - a.total || b.connections - a.connections || a.key.localeCompare(b.key));
  return rows;
}
var FlowLedger = class {
  dir;
  retentionDays;
  cache = /* @__PURE__ */ new Map();
  ids = /* @__PURE__ */ new Set();
  loaded = false;
  lastPruneDay = "";
  constructor(dir, opts = {}) {
    this.dir = dir;
    this.retentionDays = normalizeFlowConfig({ retentionDays: opts.retentionDays }).retentionDays;
  }
  setRetentionDays(days) {
    this.retentionDays = normalizeFlowConfig({ retentionDays: days }).retentionDays;
  }
  getRetentionDays() {
    return this.retentionDays;
  }
  cutoffDay(now) {
    return localDayKey(now - (this.retentionDays - 1) * 864e5);
  }
  shardNames() {
    try {
      return import_node_fs2.default.readdirSync(this.dir).filter((n) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(n)).sort();
    } catch {
      return [];
    }
  }
  loadShard(name) {
    const out = [];
    try {
      const text = import_node_fs2.default.readFileSync(import_node_path2.default.join(this.dir, name), "utf-8");
      for (const line of text.split("\n")) {
        const rec = parseFlowLine(line);
        if (rec) out.push(rec);
      }
    } catch {
    }
    return out;
  }
  ensureLoaded() {
    if (this.loaded) return;
    this.loaded = true;
    const cutoff = this.cutoffDay(Date.now());
    for (const name of this.shardNames()) {
      const day = name.slice(0, 10);
      if (day < cutoff) continue;
      const recs = this.loadShard(name);
      this.cache.set(day, recs);
      for (const r of recs) this.ids.add(r.id);
    }
  }
  /** 记一条已结束连接；返回是否真正写入（重复 id 返回 false） */
  record(rec) {
    if (!rec || !rec.id) return false;
    this.ensureLoaded();
    if (this.ids.has(rec.id)) return false;
    const day = localDayKey(rec.endAt);
    try {
      import_node_fs2.default.mkdirSync(this.dir, { recursive: true });
      import_node_fs2.default.appendFileSync(import_node_path2.default.join(this.dir, day + ".jsonl"), JSON.stringify(rec) + "\n", "utf-8");
    } catch {
      return false;
    }
    this.ids.add(rec.id);
    const list = this.cache.get(day);
    if (list) list.push(rec);
    else this.cache.set(day, [rec]);
    const today = localDayKey(Date.now());
    if (this.lastPruneDay !== today) {
      this.lastPruneDay = today;
      try {
        this.prune(Date.now());
      } catch {
      }
    }
    return true;
  }
  allRecords() {
    this.ensureLoaded();
    const out = [];
    for (const list of this.cache.values()) for (const r of list) out.push(r);
    return out;
  }
  query(q = {}) {
    return queryRecords(this.allRecords(), q);
  }
  aggregate(by, q = {}) {
    return aggregateRecords(filterRecords(this.allRecords(), q), by);
  }
  exportRecords(q = {}) {
    return filterRecords(this.allRecords(), q);
  }
  /** 删除保留窗口之外的分片文件；返回删除的文件数 */
  prune(now = Date.now()) {
    const cutoff = this.cutoffDay(now);
    let removed = 0;
    for (const name of this.shardNames()) {
      const day = name.slice(0, 10);
      if (day < cutoff) {
        try {
          import_node_fs2.default.unlinkSync(import_node_path2.default.join(this.dir, name));
          removed++;
          this.cache.delete(day);
        } catch {
        }
      }
    }
    if (removed && this.loaded) this.rebuildIds();
    return removed;
  }
  rebuildIds() {
    this.ids = /* @__PURE__ */ new Set();
    for (const list of this.cache.values()) for (const r of list) this.ids.add(r.id);
  }
  stats(now = Date.now()) {
    this.ensureLoaded();
    const all = this.allRecords();
    const st = { records: all.length, days: this.cache.size, up: 0, down: 0, bytes: 0, oldest: 0, newest: 0 };
    for (const r of all) {
      st.up += r.up;
      st.down += r.down;
      st.bytes += r.up + r.down;
      if (!st.oldest || r.endAt < st.oldest) st.oldest = r.endAt;
      if (r.endAt > st.newest) st.newest = r.endAt;
    }
    return st;
  }
  clear() {
    for (const name of this.shardNames()) {
      try {
        import_node_fs2.default.unlinkSync(import_node_path2.default.join(this.dir, name));
      } catch {
      }
    }
    this.cache.clear();
    this.ids.clear();
    this.loaded = true;
  }
};
var flowRuntime = {
  config: { ...DEFAULT_FLOW_CONFIG },
  subLookup: null
};

// src/main/kernel.ts
function normalizeKernel(v) {
  const s = String(v ?? "").trim().toLowerCase().replace(/[\s_-]+/g, "");
  return s === "singbox" ? "singbox" : "mihomo";
}
function kernelBinaryNames(kernel, arch, platform = process.platform) {
  const a = arch === "arm64" ? "arm64" : "x64";
  const base = kernel === "singbox" ? "sing-box" : "mihomo";
  const ext = platform === "win32" ? ".exe" : "";
  return [base + "-" + a + ext, base + ext];
}
function kernelConfigFileName(kernel) {
  return kernel === "singbox" ? "config.json" : "config.yaml";
}
function kernelCheckArgs(kernel, home, config) {
  return kernel === "singbox" ? ["check", "-D", home, "-c", config] : ["-t", "-d", home, "-f", config];
}

// src/main/store.ts
var import_node_path3 = __toESM(require("node:path"));

// src/main/defaults.ts
var DEFAULT_DELAY_TEST_URL = "https://www.gstatic.com/generate_204";
var DEFAULT_SUB_USER_AGENT = "clash-verge/1.6.6";
var DEFAULT_MIXED_PORT = 7897;
var DEFAULT_CONTROLLER_PORT = 9090;
var DEFAULT_MITM_PORT = 7898;

// src/main/store.ts
var DEFAULTS = {
  kernel: "mihomo",
  tlsFingerprint: "",
  wideLayout: true,
  lang: "zh",
  menubarEnabled: false,
  remoteLink: { enabled: false, port: 47821, token: "" },
  mode: "rule",
  netScenes: [],
  sysProxyOn: false,
  sysProxyMode: "auto",
  mixedPort: DEFAULT_MIXED_PORT,
  controllerPort: DEFAULT_CONTROLLER_PORT,
  allowLan: false,
  autoStart: false,
  autoUpdateMin: 360,
  logLevel: "info",
  dns: {
    enable: true,
    enhancedMode: "fake-ip",
    // 默认即加密 DNS：国内 DoH 主解析 + 国外 DoH 备用，避免明文 DNS 泄漏
    nameserver: ["https://dns.alidns.com/dns-query", "https://doh.pub/dns-query"],
    fallback: ["https://cloudflare-dns.com/dns-query", "https://dns.google/dns-query"],
    defaultNameserver: ["223.5.5.5", "119.29.29.29"],
    proxyServerNameserver: ["223.5.5.5", "119.29.29.29"],
    respectRules: true,
    fallbackFilterGeoip: true,
    fallbackFilterGeoipCode: "CN",
    ipv6: false,
    preset: "encrypted",
    fakeIpRange: "198.18.0.1/16"
  },
  tun: { enable: false, stack: "mixed" },
  customRules: [],
  bypass: ["127.0.0.1", "localhost", "*.local"],
  delayTestUrl: DEFAULT_DELAY_TEST_URL,
  delayTestInterval: 300,
  delayTestTolerance: 50,
  delayTestTimeout: 5,
  pickFastest: false,
  sortMode: "default",
  sortByPing: false,
  folders: [],
  subUserAgent: DEFAULT_SUB_USER_AGENT,
  subHeaders: {},
  mux: { ...DEFAULT_MUX_SETTINGS },
  closeToTray: false,
  overwriteExisting: false,
  autoRename: true,
  delayMethod: "CONNECT",
  autoClearLogs: false,
  simpleMode: true,
  routeCompat: true,
  gentlePolicy: true,
  hiddenGroups: [],
  disableStun: false,
  frontProxy: { enable: false, type: "socks5", server: "", port: 1080, username: "", password: "" },
  proxyChains: {},
  dnsLog: true,
  flowLedger: { enabled: true, retentionDays: 30 },
  tcpConcurrent: true,
  ipv6: false,
  groups: [],
  enableFallback: false,
  scenes: [
    {
      id: "daily",
      name: "\u65E5\u5E38",
      desc: "\u56FD\u5185\u76F4\u8FDE\uFF0C\u5176\u4F59\u8D70\u4EE3\u7406",
      mode: "rule",
      rules: ["GEOIP,CN,DIRECT", "MATCH,PROXY"]
    },
    {
      id: "global",
      name: "\u5168\u7F51\u4EE3\u7406",
      desc: "\u6240\u6709\u6D41\u91CF\u90FD\u8D70\u4EE3\u7406",
      mode: "rule",
      rules: ["MATCH,PROXY"]
    },
    {
      id: "dev",
      name: "\u5F00\u53D1\u8005",
      desc: "\u4EC5\u5F00\u53D1\u7AD9\u70B9\u8D70\u4EE3\u7406\uFF0C\u5176\u4F59\u76F4\u8FDE",
      mode: "rule",
      rules: [
        "DOMAIN-SUFFIX,github.com,PROXY",
        "DOMAIN-SUFFIX,githubusercontent.com,PROXY",
        "DOMAIN-SUFFIX,npmjs.com,PROXY",
        "DOMAIN-SUFFIX,registry.npmjs.org,PROXY",
        "DOMAIN-SUFFIX,pypi.org,PROXY",
        "DOMAIN-SUFFIX,crates.io,PROXY",
        "MATCH,DIRECT"
      ]
    }
  ],
  currentScene: "daily",
  ruleProviders: [],
  policyReplacements: [],
  notify: true,
  theme: "system",
  themeTokens: {},
  mitm: { enable: false, port: DEFAULT_MITM_PORT, hostnames: [] },
  rewrites: { urlRewrites: [], headerRewrites: [], bodyRewrites: [], mapLocals: [] },
  hosts: [],
  scripts: [],
  modules: [],
  killSwitch: { ...DEFAULT_KILL_SWITCH },
  shortcuts: { ...DEFAULT_SHORTCUTS },
  traySpeed: true
};
var file = () => import_node_path3.default.join(import_electron.app.getPath("userData"), "settings.json");
function loadSettings() {
  try {
    const raw = JSON.parse(import_node_fs3.default.readFileSync(file(), "utf-8"));
    const mig = migrateSettings(raw);
    if (mig.changed) {
      try {
        saveSettings({ ...DEFAULTS, ...mig.settings });
      } catch {
      }
    }
    const dns = { ...DEFAULTS.dns, ...mig.settings.dns || {} };
    const tun = { ...DEFAULTS.tun, ...mig.settings.tun || {} };
    const mitm = { ...DEFAULTS.mitm, ...mig.settings.mitm || {} };
    const frontProxy = { ...DEFAULTS.frontProxy, ...mig.settings.frontProxy || {} };
    const merged = { ...DEFAULTS, ...mig.settings, dns, tun, mitm, frontProxy };
    merged.kernel = normalizeKernel(merged.kernel);
    if (!Array.isArray(merged.hiddenGroups)) merged.hiddenGroups = [];
    if (!merged.proxyChains || typeof merged.proxyChains !== "object") merged.proxyChains = {};
    if (!Array.isArray(merged.customRules)) merged.customRules = [];
    if (!Array.isArray(merged.bypass)) merged.bypass = DEFAULTS.bypass;
    if (!Array.isArray(merged.scenes) || !merged.scenes.length) merged.scenes = DEFAULTS.scenes;
    if (!Array.isArray(merged.ruleProviders)) merged.ruleProviders = [];
    const rw = merged.rewrites;
    merged.rewrites = {
      urlRewrites: Array.isArray(rw?.urlRewrites) ? rw.urlRewrites : [],
      headerRewrites: Array.isArray(rw?.headerRewrites) ? rw.headerRewrites : [],
      bodyRewrites: Array.isArray(rw?.bodyRewrites) ? rw.bodyRewrites : [],
      mapLocals: Array.isArray(rw?.mapLocals) ? rw.mapLocals : []
    };
    if (!Array.isArray(merged.policyReplacements)) merged.policyReplacements = [];
    else merged.policyReplacements = merged.policyReplacements.filter((r) => r && String(r.from || "").trim() && String(r.to || "").trim()).map((r) => ({ id: String(r.id || ""), from: String(r.from).trim(), to: String(r.to).trim() }));
    if (!Array.isArray(merged.hosts)) merged.hosts = [];
    merged.subUserAgent = sanitizeUserAgent(merged.subUserAgent) || DEFAULT_SUB_USER_AGENT;
    const subHeaders = normalizeSubHeaders(mig.settings.subHeaders);
    merged.subHeaders = subHeaders.ok ? subHeaders.headers : {};
    merged.mux = normalizeMuxSettings(mig.settings.mux);
    merged.killSwitch = normalizeKillSwitch(mig.settings.killSwitch);
    merged.flowLedger = normalizeFlowConfig(mig.settings.flowLedger !== void 0 ? mig.settings.flowLedger : DEFAULTS.flowLedger);
    merged.shortcuts = normalizeShortcutSettings(mig.settings.shortcuts).settings;
    merged.traySpeed = normalizeTraySpeed(mig.settings.traySpeed);
    const rl = merged.remoteLink || {};
    const rlPort = Number(rl.port);
    merged.remoteLink = {
      enabled: !!rl.enabled,
      port: Number.isInteger(rlPort) && rlPort >= 1024 && rlPort <= 65535 ? rlPort : 47821,
      token: typeof rl.token === "string" && /^[A-Za-z0-9_-]{16,128}$/.test(rl.token) ? rl.token : ""
    };
    if (!Array.isArray(merged.scripts)) merged.scripts = [];
    if (!Array.isArray(merged.modules)) merged.modules = [];
    if (!Array.isArray(merged.folders)) merged.folders = [];
    if (!Array.isArray(merged.netScenes)) merged.netScenes = [];
    if (merged.mode !== "rule" && merged.mode !== "global" && merged.mode !== "direct" && merged.mode !== "scene") merged.mode = "rule";
    if (typeof merged.currentScene !== "string" || !merged.scenes.some((x) => x.id === merged.currentScene)) merged.currentScene = DEFAULTS.currentScene;
    return merged;
  } catch {
    return JSON.parse(JSON.stringify(DEFAULTS));
  }
}
function saveSettings(s) {
  import_node_fs3.default.mkdirSync(import_node_path3.default.dirname(file()), { recursive: true });
  writeWithBackup(file(), JSON.stringify(s, null, 2) + "\n");
}

// node_modules/js-yaml/dist/js-yaml.mjs
function getDefaultExportFromCjs(x) {
  return x && x.__esModule && Object.prototype.hasOwnProperty.call(x, "default") ? x["default"] : x;
}
var jsYaml = {};
var loader = {};
var common = {};
var hasRequiredCommon;
function requireCommon() {
  if (hasRequiredCommon) return common;
  hasRequiredCommon = 1;
  function isNothing(subject) {
    return typeof subject === "undefined" || subject === null;
  }
  function isObject(subject) {
    return typeof subject === "object" && subject !== null;
  }
  function toArray(sequence) {
    if (Array.isArray(sequence)) return sequence;
    else if (isNothing(sequence)) return [];
    return [sequence];
  }
  function extend(target, source) {
    if (source) {
      const sourceKeys = Object.keys(source);
      for (let index = 0, length = sourceKeys.length; index < length; index += 1) {
        const key = sourceKeys[index];
        target[key] = source[key];
      }
    }
    return target;
  }
  function repeat(string, count) {
    let result = "";
    for (let cycle = 0; cycle < count; cycle += 1) {
      result += string;
    }
    return result;
  }
  function isNegativeZero(number) {
    return number === 0 && Number.NEGATIVE_INFINITY === 1 / number;
  }
  common.isNothing = isNothing;
  common.isObject = isObject;
  common.toArray = toArray;
  common.repeat = repeat;
  common.isNegativeZero = isNegativeZero;
  common.extend = extend;
  return common;
}
var exception;
var hasRequiredException;
function requireException() {
  if (hasRequiredException) return exception;
  hasRequiredException = 1;
  function formatError(exception2, compact) {
    let where = "";
    const message = exception2.reason || "(unknown reason)";
    if (!exception2.mark) return message;
    if (exception2.mark.name) {
      where += 'in "' + exception2.mark.name + '" ';
    }
    where += "(" + (exception2.mark.line + 1) + ":" + (exception2.mark.column + 1) + ")";
    if (!compact && exception2.mark.snippet) {
      where += "\n\n" + exception2.mark.snippet;
    }
    return message + " " + where;
  }
  function YAMLException2(reason, mark) {
    Error.call(this);
    this.name = "YAMLException";
    this.reason = reason;
    this.mark = mark;
    this.message = formatError(this, false);
    if (Error.captureStackTrace) {
      Error.captureStackTrace(this, this.constructor);
    } else {
      this.stack = new Error().stack || "";
    }
  }
  YAMLException2.prototype = Object.create(Error.prototype);
  YAMLException2.prototype.constructor = YAMLException2;
  YAMLException2.prototype.toString = function toString(compact) {
    return this.name + ": " + formatError(this, compact);
  };
  exception = YAMLException2;
  return exception;
}
var snippet;
var hasRequiredSnippet;
function requireSnippet() {
  if (hasRequiredSnippet) return snippet;
  hasRequiredSnippet = 1;
  const common2 = requireCommon();
  function getLine(buffer, lineStart, lineEnd, position, maxLineLength) {
    let head = "";
    let tail = "";
    const maxHalfLength = Math.floor(maxLineLength / 2) - 1;
    if (position - lineStart > maxHalfLength) {
      head = " ... ";
      lineStart = position - maxHalfLength + head.length;
    }
    if (lineEnd - position > maxHalfLength) {
      tail = " ...";
      lineEnd = position + maxHalfLength - tail.length;
    }
    return {
      str: head + buffer.slice(lineStart, lineEnd).replace(/\t/g, "\u2192") + tail,
      pos: position - lineStart + head.length
      // relative position
    };
  }
  function padStart(string, max) {
    return common2.repeat(" ", max - string.length) + string;
  }
  function makeSnippet(mark, options) {
    options = Object.create(options || null);
    if (!mark.buffer) return null;
    if (!options.maxLength) options.maxLength = 79;
    if (typeof options.indent !== "number") options.indent = 1;
    if (typeof options.linesBefore !== "number") options.linesBefore = 3;
    if (typeof options.linesAfter !== "number") options.linesAfter = 2;
    const re = /\r?\n|\r|\0/g;
    const lineStarts = [0];
    const lineEnds = [];
    let match;
    let foundLineNo = -1;
    while (match = re.exec(mark.buffer)) {
      lineEnds.push(match.index);
      lineStarts.push(match.index + match[0].length);
      if (mark.position <= match.index && foundLineNo < 0) {
        foundLineNo = lineStarts.length - 2;
      }
    }
    if (foundLineNo < 0) foundLineNo = lineStarts.length - 1;
    let result = "";
    const lineNoLength = Math.min(mark.line + options.linesAfter, lineEnds.length).toString().length;
    const maxLineLength = options.maxLength - (options.indent + lineNoLength + 3);
    for (let i = 1; i <= options.linesBefore; i++) {
      if (foundLineNo - i < 0) break;
      const line2 = getLine(
        mark.buffer,
        lineStarts[foundLineNo - i],
        lineEnds[foundLineNo - i],
        mark.position - (lineStarts[foundLineNo] - lineStarts[foundLineNo - i]),
        maxLineLength
      );
      result = common2.repeat(" ", options.indent) + padStart((mark.line - i + 1).toString(), lineNoLength) + " | " + line2.str + "\n" + result;
    }
    const line = getLine(mark.buffer, lineStarts[foundLineNo], lineEnds[foundLineNo], mark.position, maxLineLength);
    result += common2.repeat(" ", options.indent) + padStart((mark.line + 1).toString(), lineNoLength) + " | " + line.str + "\n";
    result += common2.repeat("-", options.indent + lineNoLength + 3 + line.pos) + "^\n";
    for (let i = 1; i <= options.linesAfter; i++) {
      if (foundLineNo + i >= lineEnds.length) break;
      const line2 = getLine(
        mark.buffer,
        lineStarts[foundLineNo + i],
        lineEnds[foundLineNo + i],
        mark.position - (lineStarts[foundLineNo] - lineStarts[foundLineNo + i]),
        maxLineLength
      );
      result += common2.repeat(" ", options.indent) + padStart((mark.line + i + 1).toString(), lineNoLength) + " | " + line2.str + "\n";
    }
    return result.replace(/\n$/, "");
  }
  snippet = makeSnippet;
  return snippet;
}
var type;
var hasRequiredType;
function requireType() {
  if (hasRequiredType) return type;
  hasRequiredType = 1;
  const YAMLException2 = requireException();
  const TYPE_CONSTRUCTOR_OPTIONS = [
    "kind",
    "multi",
    "resolve",
    "construct",
    "instanceOf",
    "predicate",
    "represent",
    "representName",
    "defaultStyle",
    "styleAliases"
  ];
  const YAML_NODE_KINDS = [
    "scalar",
    "sequence",
    "mapping"
  ];
  function compileStyleAliases(map2) {
    const result = {};
    if (map2 !== null) {
      Object.keys(map2).forEach(function(style) {
        map2[style].forEach(function(alias) {
          result[String(alias)] = style;
        });
      });
    }
    return result;
  }
  function Type2(tag, options) {
    options = options || {};
    Object.keys(options).forEach(function(name) {
      if (TYPE_CONSTRUCTOR_OPTIONS.indexOf(name) === -1) {
        throw new YAMLException2('Unknown option "' + name + '" is met in definition of "' + tag + '" YAML type.');
      }
    });
    this.options = options;
    this.tag = tag;
    this.kind = options["kind"] || null;
    this.resolve = options["resolve"] || function() {
      return true;
    };
    this.construct = options["construct"] || function(data) {
      return data;
    };
    this.instanceOf = options["instanceOf"] || null;
    this.predicate = options["predicate"] || null;
    this.represent = options["represent"] || null;
    this.representName = options["representName"] || null;
    this.defaultStyle = options["defaultStyle"] || null;
    this.multi = options["multi"] || false;
    this.styleAliases = compileStyleAliases(options["styleAliases"] || null);
    if (YAML_NODE_KINDS.indexOf(this.kind) === -1) {
      throw new YAMLException2('Unknown kind "' + this.kind + '" is specified for "' + tag + '" YAML type.');
    }
  }
  type = Type2;
  return type;
}
var schema;
var hasRequiredSchema;
function requireSchema() {
  if (hasRequiredSchema) return schema;
  hasRequiredSchema = 1;
  const YAMLException2 = requireException();
  const Type2 = requireType();
  function compileList(schema2, name) {
    const result = [];
    schema2[name].forEach(function(currentType) {
      let newIndex = result.length;
      result.forEach(function(previousType, previousIndex) {
        if (previousType.tag === currentType.tag && previousType.kind === currentType.kind && previousType.multi === currentType.multi) {
          newIndex = previousIndex;
        }
      });
      result[newIndex] = currentType;
    });
    return result;
  }
  function compileMap() {
    const result = {
      scalar: {},
      sequence: {},
      mapping: {},
      fallback: {},
      multi: {
        scalar: [],
        sequence: [],
        mapping: [],
        fallback: []
      }
    };
    function collectType(type2) {
      if (type2.multi) {
        result.multi[type2.kind].push(type2);
        result.multi["fallback"].push(type2);
      } else {
        result[type2.kind][type2.tag] = result["fallback"][type2.tag] = type2;
      }
    }
    for (let index = 0, length = arguments.length; index < length; index += 1) {
      arguments[index].forEach(collectType);
    }
    return result;
  }
  function Schema2(definition) {
    return this.extend(definition);
  }
  Schema2.prototype.extend = function extend(definition) {
    let implicit = [];
    let explicit = [];
    if (definition instanceof Type2) {
      explicit.push(definition);
    } else if (Array.isArray(definition)) {
      explicit = explicit.concat(definition);
    } else if (definition && (Array.isArray(definition.implicit) || Array.isArray(definition.explicit))) {
      if (definition.implicit) implicit = implicit.concat(definition.implicit);
      if (definition.explicit) explicit = explicit.concat(definition.explicit);
    } else {
      throw new YAMLException2("Schema.extend argument should be a Type, [ Type ], or a schema definition ({ implicit: [...], explicit: [...] })");
    }
    implicit.forEach(function(type2) {
      if (!(type2 instanceof Type2)) {
        throw new YAMLException2("Specified list of YAML types (or a single Type object) contains a non-Type object.");
      }
      if (type2.loadKind && type2.loadKind !== "scalar") {
        throw new YAMLException2("There is a non-scalar type in the implicit list of a schema. Implicit resolving of such types is not supported.");
      }
      if (type2.multi) {
        throw new YAMLException2("There is a multi type in the implicit list of a schema. Multi tags can only be listed as explicit.");
      }
    });
    explicit.forEach(function(type2) {
      if (!(type2 instanceof Type2)) {
        throw new YAMLException2("Specified list of YAML types (or a single Type object) contains a non-Type object.");
      }
    });
    const result = Object.create(Schema2.prototype);
    result.implicit = (this.implicit || []).concat(implicit);
    result.explicit = (this.explicit || []).concat(explicit);
    result.compiledImplicit = compileList(result, "implicit");
    result.compiledExplicit = compileList(result, "explicit");
    result.compiledTypeMap = compileMap(result.compiledImplicit, result.compiledExplicit);
    return result;
  };
  schema = Schema2;
  return schema;
}
var str;
var hasRequiredStr;
function requireStr() {
  if (hasRequiredStr) return str;
  hasRequiredStr = 1;
  const Type2 = requireType();
  str = new Type2("tag:yaml.org,2002:str", {
    kind: "scalar",
    construct: function(data) {
      return data !== null ? data : "";
    }
  });
  return str;
}
var seq;
var hasRequiredSeq;
function requireSeq() {
  if (hasRequiredSeq) return seq;
  hasRequiredSeq = 1;
  const Type2 = requireType();
  seq = new Type2("tag:yaml.org,2002:seq", {
    kind: "sequence",
    construct: function(data) {
      return data !== null ? data : [];
    }
  });
  return seq;
}
var map;
var hasRequiredMap;
function requireMap() {
  if (hasRequiredMap) return map;
  hasRequiredMap = 1;
  const Type2 = requireType();
  map = new Type2("tag:yaml.org,2002:map", {
    kind: "mapping",
    construct: function(data) {
      return data !== null ? data : {};
    }
  });
  return map;
}
var failsafe;
var hasRequiredFailsafe;
function requireFailsafe() {
  if (hasRequiredFailsafe) return failsafe;
  hasRequiredFailsafe = 1;
  const Schema2 = requireSchema();
  failsafe = new Schema2({
    explicit: [
      requireStr(),
      requireSeq(),
      requireMap()
    ]
  });
  return failsafe;
}
var _null;
var hasRequired_null;
function require_null() {
  if (hasRequired_null) return _null;
  hasRequired_null = 1;
  const Type2 = requireType();
  function resolveYamlNull(data) {
    if (data === null) return true;
    const max = data.length;
    return max === 1 && data === "~" || max === 4 && (data === "null" || data === "Null" || data === "NULL");
  }
  function constructYamlNull() {
    return null;
  }
  function isNull(object) {
    return object === null;
  }
  _null = new Type2("tag:yaml.org,2002:null", {
    kind: "scalar",
    resolve: resolveYamlNull,
    construct: constructYamlNull,
    predicate: isNull,
    represent: {
      canonical: function() {
        return "~";
      },
      lowercase: function() {
        return "null";
      },
      uppercase: function() {
        return "NULL";
      },
      camelcase: function() {
        return "Null";
      },
      empty: function() {
        return "";
      }
    },
    defaultStyle: "lowercase"
  });
  return _null;
}
var bool;
var hasRequiredBool;
function requireBool() {
  if (hasRequiredBool) return bool;
  hasRequiredBool = 1;
  const Type2 = requireType();
  function resolveYamlBoolean(data) {
    if (data === null) return false;
    const max = data.length;
    return max === 4 && (data === "true" || data === "True" || data === "TRUE") || max === 5 && (data === "false" || data === "False" || data === "FALSE");
  }
  function constructYamlBoolean(data) {
    return data === "true" || data === "True" || data === "TRUE";
  }
  function isBoolean(object) {
    return Object.prototype.toString.call(object) === "[object Boolean]";
  }
  bool = new Type2("tag:yaml.org,2002:bool", {
    kind: "scalar",
    resolve: resolveYamlBoolean,
    construct: constructYamlBoolean,
    predicate: isBoolean,
    represent: {
      lowercase: function(object) {
        return object ? "true" : "false";
      },
      uppercase: function(object) {
        return object ? "TRUE" : "FALSE";
      },
      camelcase: function(object) {
        return object ? "True" : "False";
      }
    },
    defaultStyle: "lowercase"
  });
  return bool;
}
var int;
var hasRequiredInt;
function requireInt() {
  if (hasRequiredInt) return int;
  hasRequiredInt = 1;
  const common2 = requireCommon();
  const Type2 = requireType();
  function isHexCode(c) {
    return c >= 48 && c <= 57 || c >= 65 && c <= 70 || c >= 97 && c <= 102;
  }
  function isOctCode(c) {
    return c >= 48 && c <= 55;
  }
  function isDecCode(c) {
    return c >= 48 && c <= 57;
  }
  function resolveYamlInteger(data) {
    if (data === null) return false;
    const max = data.length;
    let index = 0;
    let hasDigits = false;
    if (!max) return false;
    let ch = data[index];
    if (ch === "-" || ch === "+") {
      ch = data[++index];
    }
    if (ch === "0") {
      if (index + 1 === max) return true;
      ch = data[++index];
      if (ch === "b") {
        index++;
        for (; index < max; index++) {
          ch = data[index];
          if (ch !== "0" && ch !== "1") return false;
          hasDigits = true;
        }
        return hasDigits && isFinite(parseYamlInteger(data));
      }
      if (ch === "x") {
        index++;
        for (; index < max; index++) {
          if (!isHexCode(data.charCodeAt(index))) return false;
          hasDigits = true;
        }
        return hasDigits && isFinite(parseYamlInteger(data));
      }
      if (ch === "o") {
        index++;
        for (; index < max; index++) {
          if (!isOctCode(data.charCodeAt(index))) return false;
          hasDigits = true;
        }
        return hasDigits && isFinite(parseYamlInteger(data));
      }
    }
    for (; index < max; index++) {
      if (!isDecCode(data.charCodeAt(index))) {
        return false;
      }
      hasDigits = true;
    }
    if (!hasDigits) return false;
    return isFinite(parseYamlInteger(data));
  }
  function parseYamlInteger(data) {
    let value = data;
    let sign = 1;
    let ch = value[0];
    if (ch === "-" || ch === "+") {
      if (ch === "-") sign = -1;
      value = value.slice(1);
      ch = value[0];
    }
    if (value === "0") return 0;
    if (ch === "0") {
      if (value[1] === "b") return sign * parseInt(value.slice(2), 2);
      if (value[1] === "x") return sign * parseInt(value.slice(2), 16);
      if (value[1] === "o") return sign * parseInt(value.slice(2), 8);
    }
    return sign * parseInt(value, 10);
  }
  function constructYamlInteger(data) {
    return parseYamlInteger(data);
  }
  function isInteger(object) {
    return Object.prototype.toString.call(object) === "[object Number]" && (object % 1 === 0 && !common2.isNegativeZero(object));
  }
  int = new Type2("tag:yaml.org,2002:int", {
    kind: "scalar",
    resolve: resolveYamlInteger,
    construct: constructYamlInteger,
    predicate: isInteger,
    represent: {
      binary: function(obj) {
        return obj >= 0 ? "0b" + obj.toString(2) : "-0b" + obj.toString(2).slice(1);
      },
      octal: function(obj) {
        return obj >= 0 ? "0o" + obj.toString(8) : "-0o" + obj.toString(8).slice(1);
      },
      decimal: function(obj) {
        return obj.toString(10);
      },
      hexadecimal: function(obj) {
        return obj >= 0 ? "0x" + obj.toString(16).toUpperCase() : "-0x" + obj.toString(16).toUpperCase().slice(1);
      }
    },
    defaultStyle: "decimal",
    styleAliases: {
      binary: [2, "bin"],
      octal: [8, "oct"],
      decimal: [10, "dec"],
      hexadecimal: [16, "hex"]
    }
  });
  return int;
}
var float;
var hasRequiredFloat;
function requireFloat() {
  if (hasRequiredFloat) return float;
  hasRequiredFloat = 1;
  const common2 = requireCommon();
  const Type2 = requireType();
  const YAML_FLOAT_PATTERN = new RegExp(
    // 2.5e4, 2.5 and integers
    "^(?:[-+]?(?:[0-9]+)(?:\\.[0-9]*)?(?:[eE][-+]?[0-9]+)?|\\.[0-9]+(?:[eE][-+]?[0-9]+)?|[-+]?\\.(?:inf|Inf|INF)|\\.(?:nan|NaN|NAN))$"
  );
  const YAML_FLOAT_SPECIAL_PATTERN = new RegExp(
    "^(?:[-+]?\\.(?:inf|Inf|INF)|\\.(?:nan|NaN|NAN))$"
  );
  function resolveYamlFloat(data) {
    if (data === null) return false;
    if (!YAML_FLOAT_PATTERN.test(data)) {
      return false;
    }
    if (isFinite(parseFloat(data, 10))) {
      return true;
    }
    return YAML_FLOAT_SPECIAL_PATTERN.test(data);
  }
  function constructYamlFloat(data) {
    let value = data.toLowerCase();
    const sign = value[0] === "-" ? -1 : 1;
    if ("+-".indexOf(value[0]) >= 0) {
      value = value.slice(1);
    }
    if (value === ".inf") {
      return sign === 1 ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY;
    } else if (value === ".nan") {
      return NaN;
    }
    return sign * parseFloat(value, 10);
  }
  const SCIENTIFIC_WITHOUT_DOT = /^[-+]?[0-9]+e/;
  function representYamlFloat(object, style) {
    if (isNaN(object)) {
      switch (style) {
        case "lowercase":
          return ".nan";
        case "uppercase":
          return ".NAN";
        case "camelcase":
          return ".NaN";
      }
    } else if (Number.POSITIVE_INFINITY === object) {
      switch (style) {
        case "lowercase":
          return ".inf";
        case "uppercase":
          return ".INF";
        case "camelcase":
          return ".Inf";
      }
    } else if (Number.NEGATIVE_INFINITY === object) {
      switch (style) {
        case "lowercase":
          return "-.inf";
        case "uppercase":
          return "-.INF";
        case "camelcase":
          return "-.Inf";
      }
    } else if (common2.isNegativeZero(object)) {
      return "-0.0";
    }
    const res = object.toString(10);
    return SCIENTIFIC_WITHOUT_DOT.test(res) ? res.replace("e", ".e") : res;
  }
  function isFloat(object) {
    return Object.prototype.toString.call(object) === "[object Number]" && (object % 1 !== 0 || common2.isNegativeZero(object));
  }
  float = new Type2("tag:yaml.org,2002:float", {
    kind: "scalar",
    resolve: resolveYamlFloat,
    construct: constructYamlFloat,
    predicate: isFloat,
    represent: representYamlFloat,
    defaultStyle: "lowercase"
  });
  return float;
}
var json;
var hasRequiredJson;
function requireJson() {
  if (hasRequiredJson) return json;
  hasRequiredJson = 1;
  json = requireFailsafe().extend({
    implicit: [
      require_null(),
      requireBool(),
      requireInt(),
      requireFloat()
    ]
  });
  return json;
}
var core;
var hasRequiredCore;
function requireCore() {
  if (hasRequiredCore) return core;
  hasRequiredCore = 1;
  core = requireJson();
  return core;
}
var timestamp;
var hasRequiredTimestamp;
function requireTimestamp() {
  if (hasRequiredTimestamp) return timestamp;
  hasRequiredTimestamp = 1;
  const Type2 = requireType();
  const YAML_DATE_REGEXP = new RegExp(
    "^([0-9][0-9][0-9][0-9])-([0-9][0-9])-([0-9][0-9])$"
  );
  const YAML_TIMESTAMP_REGEXP = new RegExp(
    "^([0-9][0-9][0-9][0-9])-([0-9][0-9]?)-([0-9][0-9]?)(?:[Tt]|[ \\t]+)([0-9][0-9]?):([0-9][0-9]):([0-9][0-9])(?:\\.([0-9]*))?(?:[ \\t]*(Z|([-+])([0-9][0-9]?)(?::([0-9][0-9]))?))?$"
  );
  function resolveYamlTimestamp(data) {
    if (data === null) return false;
    if (YAML_DATE_REGEXP.exec(data) !== null) return true;
    if (YAML_TIMESTAMP_REGEXP.exec(data) !== null) return true;
    return false;
  }
  function constructYamlTimestamp(data) {
    let fraction = 0;
    let delta = null;
    let match = YAML_DATE_REGEXP.exec(data);
    if (match === null) match = YAML_TIMESTAMP_REGEXP.exec(data);
    if (match === null) throw new Error("Date resolve error");
    const year = +match[1];
    const month = +match[2] - 1;
    const day = +match[3];
    if (!match[4]) {
      return new Date(Date.UTC(year, month, day));
    }
    const hour = +match[4];
    const minute = +match[5];
    const second = +match[6];
    if (match[7]) {
      fraction = match[7].slice(0, 3);
      while (fraction.length < 3) {
        fraction += "0";
      }
      fraction = +fraction;
    }
    if (match[9]) {
      const tzHour = +match[10];
      const tzMinute = +(match[11] || 0);
      delta = (tzHour * 60 + tzMinute) * 6e4;
      if (match[9] === "-") delta = -delta;
    }
    const date = new Date(Date.UTC(year, month, day, hour, minute, second, fraction));
    if (delta) date.setTime(date.getTime() - delta);
    return date;
  }
  function representYamlTimestamp(object) {
    return object.toISOString();
  }
  timestamp = new Type2("tag:yaml.org,2002:timestamp", {
    kind: "scalar",
    resolve: resolveYamlTimestamp,
    construct: constructYamlTimestamp,
    instanceOf: Date,
    represent: representYamlTimestamp
  });
  return timestamp;
}
var merge;
var hasRequiredMerge;
function requireMerge() {
  if (hasRequiredMerge) return merge;
  hasRequiredMerge = 1;
  const Type2 = requireType();
  function resolveYamlMerge(data) {
    return data === "<<" || data === null;
  }
  merge = new Type2("tag:yaml.org,2002:merge", {
    kind: "scalar",
    resolve: resolveYamlMerge
  });
  return merge;
}
var binary;
var hasRequiredBinary;
function requireBinary() {
  if (hasRequiredBinary) return binary;
  hasRequiredBinary = 1;
  const Type2 = requireType();
  const BASE64_MAP = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=\n\r";
  function resolveYamlBinary(data) {
    if (data === null) return false;
    let bitlen = 0;
    const max = data.length;
    const map2 = BASE64_MAP;
    for (let idx = 0; idx < max; idx++) {
      const code = map2.indexOf(data.charAt(idx));
      if (code > 64) continue;
      if (code < 0) return false;
      bitlen += 6;
    }
    return bitlen % 8 === 0;
  }
  function constructYamlBinary(data) {
    const input = data.replace(/[\r\n=]/g, "");
    const max = input.length;
    const map2 = BASE64_MAP;
    let bits = 0;
    const result = [];
    for (let idx = 0; idx < max; idx++) {
      if (idx % 4 === 0 && idx) {
        result.push(bits >> 16 & 255);
        result.push(bits >> 8 & 255);
        result.push(bits & 255);
      }
      bits = bits << 6 | map2.indexOf(input.charAt(idx));
    }
    const tailbits = max % 4 * 6;
    if (tailbits === 0) {
      result.push(bits >> 16 & 255);
      result.push(bits >> 8 & 255);
      result.push(bits & 255);
    } else if (tailbits === 18) {
      result.push(bits >> 10 & 255);
      result.push(bits >> 2 & 255);
    } else if (tailbits === 12) {
      result.push(bits >> 4 & 255);
    }
    return new Uint8Array(result);
  }
  function representYamlBinary(object) {
    let result = "";
    let bits = 0;
    const max = object.length;
    const map2 = BASE64_MAP;
    for (let idx = 0; idx < max; idx++) {
      if (idx % 3 === 0 && idx) {
        result += map2[bits >> 18 & 63];
        result += map2[bits >> 12 & 63];
        result += map2[bits >> 6 & 63];
        result += map2[bits & 63];
      }
      bits = (bits << 8) + object[idx];
    }
    const tail = max % 3;
    if (tail === 0) {
      result += map2[bits >> 18 & 63];
      result += map2[bits >> 12 & 63];
      result += map2[bits >> 6 & 63];
      result += map2[bits & 63];
    } else if (tail === 2) {
      result += map2[bits >> 10 & 63];
      result += map2[bits >> 4 & 63];
      result += map2[bits << 2 & 63];
      result += map2[64];
    } else if (tail === 1) {
      result += map2[bits >> 2 & 63];
      result += map2[bits << 4 & 63];
      result += map2[64];
      result += map2[64];
    }
    return result;
  }
  function isBinary(obj) {
    return Object.prototype.toString.call(obj) === "[object Uint8Array]";
  }
  binary = new Type2("tag:yaml.org,2002:binary", {
    kind: "scalar",
    resolve: resolveYamlBinary,
    construct: constructYamlBinary,
    predicate: isBinary,
    represent: representYamlBinary
  });
  return binary;
}
var omap;
var hasRequiredOmap;
function requireOmap() {
  if (hasRequiredOmap) return omap;
  hasRequiredOmap = 1;
  const Type2 = requireType();
  const _hasOwnProperty = Object.prototype.hasOwnProperty;
  const _toString = Object.prototype.toString;
  function resolveYamlOmap(data) {
    if (data === null) return true;
    const objectKeys = {};
    const object = data;
    for (let index = 0, length = object.length; index < length; index += 1) {
      const pair = object[index];
      let pairHasKey = false;
      if (_toString.call(pair) !== "[object Object]") return false;
      let pairKey;
      for (pairKey in pair) {
        if (_hasOwnProperty.call(pair, pairKey)) {
          if (!pairHasKey) pairHasKey = true;
          else return false;
        }
      }
      if (!pairHasKey) return false;
      if (_hasOwnProperty.call(objectKeys, pairKey)) return false;
      Object.defineProperty(objectKeys, pairKey, { value: true });
    }
    return true;
  }
  function constructYamlOmap(data) {
    return data !== null ? data : [];
  }
  omap = new Type2("tag:yaml.org,2002:omap", {
    kind: "sequence",
    resolve: resolveYamlOmap,
    construct: constructYamlOmap
  });
  return omap;
}
var pairs;
var hasRequiredPairs;
function requirePairs() {
  if (hasRequiredPairs) return pairs;
  hasRequiredPairs = 1;
  const Type2 = requireType();
  const _toString = Object.prototype.toString;
  function resolveYamlPairs(data) {
    if (data === null) return true;
    const object = data;
    const result = new Array(object.length);
    for (let index = 0, length = object.length; index < length; index += 1) {
      const pair = object[index];
      if (_toString.call(pair) !== "[object Object]") return false;
      const keys = Object.keys(pair);
      if (keys.length !== 1) return false;
      result[index] = [keys[0], pair[keys[0]]];
    }
    return true;
  }
  function constructYamlPairs(data) {
    if (data === null) return [];
    const object = data;
    const result = new Array(object.length);
    for (let index = 0, length = object.length; index < length; index += 1) {
      const pair = object[index];
      const keys = Object.keys(pair);
      result[index] = [keys[0], pair[keys[0]]];
    }
    return result;
  }
  pairs = new Type2("tag:yaml.org,2002:pairs", {
    kind: "sequence",
    resolve: resolveYamlPairs,
    construct: constructYamlPairs
  });
  return pairs;
}
var set;
var hasRequiredSet;
function requireSet() {
  if (hasRequiredSet) return set;
  hasRequiredSet = 1;
  const Type2 = requireType();
  const _hasOwnProperty = Object.prototype.hasOwnProperty;
  function resolveYamlSet(data) {
    if (data === null) return true;
    const object = data;
    for (const key in object) {
      if (_hasOwnProperty.call(object, key)) {
        if (object[key] !== null) return false;
      }
    }
    return true;
  }
  function constructYamlSet(data) {
    return data !== null ? data : {};
  }
  set = new Type2("tag:yaml.org,2002:set", {
    kind: "mapping",
    resolve: resolveYamlSet,
    construct: constructYamlSet
  });
  return set;
}
var _default;
var hasRequired_default;
function require_default() {
  if (hasRequired_default) return _default;
  hasRequired_default = 1;
  _default = requireCore().extend({
    implicit: [
      requireTimestamp(),
      requireMerge()
    ],
    explicit: [
      requireBinary(),
      requireOmap(),
      requirePairs(),
      requireSet()
    ]
  });
  return _default;
}
var hasRequiredLoader;
function requireLoader() {
  if (hasRequiredLoader) return loader;
  hasRequiredLoader = 1;
  const common2 = requireCommon();
  const YAMLException2 = requireException();
  const makeSnippet = requireSnippet();
  const DEFAULT_SCHEMA2 = require_default();
  const _hasOwnProperty = Object.prototype.hasOwnProperty;
  const CONTEXT_FLOW_IN = 1;
  const CONTEXT_FLOW_OUT = 2;
  const CONTEXT_BLOCK_IN = 3;
  const CONTEXT_BLOCK_OUT = 4;
  const CHOMPING_CLIP = 1;
  const CHOMPING_STRIP = 2;
  const CHOMPING_KEEP = 3;
  const MAX_SEQ_KEY_ITEMS = 20;
  const MAX_SEQ_KEY_LENGTH = 256;
  const PATTERN_NON_PRINTABLE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x84\x86-\x9F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:[^\uD800-\uDBFF]|^)[\uDC00-\uDFFF]/;
  const PATTERN_NON_ASCII_LINE_BREAKS = /[\x85\u2028\u2029]/;
  const PATTERN_FLOW_INDICATORS = /[,\[\]{}]/;
  const PATTERN_TAG_HANDLE = /^(?:!|!!|![0-9A-Za-z-]+!)$/;
  const PATTERN_TAG_URI = /^(?:!|[^,\[\]{}])(?:%[0-9a-f]{2}|[0-9a-z\-#;/?:@&=+$,_.!~*'()\[\]])*$/i;
  function _class(obj) {
    return Object.prototype.toString.call(obj);
  }
  function isEol(c) {
    return c === 10 || c === 13;
  }
  function isWhiteSpace(c) {
    return c === 9 || c === 32;
  }
  function isWsOrEol(c) {
    return c === 9 || c === 32 || c === 10 || c === 13;
  }
  function isFlowIndicator(c) {
    return c === 44 || c === 91 || c === 93 || c === 123 || c === 125;
  }
  function fromHexCode(c) {
    if (c >= 48 && c <= 57) {
      return c - 48;
    }
    const lc = c | 32;
    if (lc >= 97 && lc <= 102) {
      return lc - 97 + 10;
    }
    return -1;
  }
  function escapedHexLen(c) {
    if (c === 120) {
      return 2;
    }
    if (c === 117) {
      return 4;
    }
    if (c === 85) {
      return 8;
    }
    return 0;
  }
  function fromDecimalCode(c) {
    if (c >= 48 && c <= 57) {
      return c - 48;
    }
    return -1;
  }
  function simpleEscapeSequence(c) {
    switch (c) {
      case 48:
        return "\0";
      case 97:
        return "\x07";
      case 98:
        return "\b";
      case 116:
        return "	";
      case 9:
        return "	";
      case 110:
        return "\n";
      case 118:
        return "\v";
      case 102:
        return "\f";
      case 114:
        return "\r";
      case 101:
        return "\x1B";
      case 32:
        return " ";
      case 34:
        return '"';
      case 47:
        return "/";
      case 92:
        return "\\";
      case 78:
        return "\x85";
      case 95:
        return "\xA0";
      case 76:
        return "\u2028";
      case 80:
        return "\u2029";
      default:
        return "";
    }
  }
  function charFromCodepoint(c) {
    if (c <= 65535) {
      return String.fromCharCode(c);
    }
    return String.fromCharCode(
      (c - 65536 >> 10) + 55296,
      (c - 65536 & 1023) + 56320
    );
  }
  function setProperty(object, key, value) {
    if (key === "__proto__") {
      Object.defineProperty(object, key, {
        configurable: true,
        enumerable: true,
        writable: true,
        value
      });
    } else {
      object[key] = value;
    }
  }
  const simpleEscapeCheck = new Array(256);
  const simpleEscapeMap = new Array(256);
  for (let i = 0; i < 256; i++) {
    simpleEscapeCheck[i] = simpleEscapeSequence(i) ? 1 : 0;
    simpleEscapeMap[i] = simpleEscapeSequence(i);
  }
  function State(input, options) {
    this.input = input;
    this.filename = options["filename"] || null;
    this.schema = options["schema"] || DEFAULT_SCHEMA2;
    this.onWarning = options["onWarning"] || null;
    this.legacy = options["legacy"] || false;
    this.json = options["json"] || false;
    this.listener = options["listener"] || null;
    this.maxDepth = typeof options["maxDepth"] === "number" ? options["maxDepth"] : 100;
    this.maxTotalMergeKeys = typeof options["maxTotalMergeKeys"] === "number" ? options["maxTotalMergeKeys"] : 1e4;
    this.implicitTypes = this.schema.compiledImplicit;
    this.typeMap = this.schema.compiledTypeMap;
    this.length = input.length;
    this.position = 0;
    this.line = 0;
    this.lineStart = 0;
    this.lineIndent = 0;
    this.depth = 0;
    this.totalMergeKeys = 0;
    this.firstTabInLine = -1;
    this.documents = [];
    this.anchorMapTransactions = [];
  }
  function generateError(state, message) {
    const mark = {
      name: state.filename,
      buffer: state.input.slice(0, -1),
      // omit trailing \0
      position: state.position,
      line: state.line,
      column: state.position - state.lineStart
    };
    mark.snippet = makeSnippet(mark);
    return new YAMLException2(message, mark);
  }
  function throwError(state, message) {
    throw generateError(state, message);
  }
  function throwWarning(state, message) {
    if (state.onWarning) {
      state.onWarning.call(null, generateError(state, message));
    }
  }
  function storeAnchor(state, name, value) {
    const transactions = state.anchorMapTransactions;
    if (transactions.length !== 0) {
      const transaction = transactions[transactions.length - 1];
      if (!_hasOwnProperty.call(transaction, name)) {
        transaction[name] = {
          existed: _hasOwnProperty.call(state.anchorMap, name),
          value: state.anchorMap[name]
        };
      }
    }
    state.anchorMap[name] = value;
  }
  function beginAnchorTransaction(state) {
    state.anchorMapTransactions.push(/* @__PURE__ */ Object.create(null));
  }
  function commitAnchorTransaction(state) {
    const transaction = state.anchorMapTransactions.pop();
    const transactions = state.anchorMapTransactions;
    if (transactions.length === 0) return;
    const parent = transactions[transactions.length - 1];
    const names = Object.keys(transaction);
    for (let index = 0, length = names.length; index < length; index += 1) {
      const name = names[index];
      if (!_hasOwnProperty.call(parent, name)) {
        parent[name] = transaction[name];
      }
    }
  }
  function rollbackAnchorTransaction(state) {
    const transaction = state.anchorMapTransactions.pop();
    const names = Object.keys(transaction);
    for (let index = names.length - 1; index >= 0; index -= 1) {
      const entry = transaction[names[index]];
      if (entry.existed) {
        state.anchorMap[names[index]] = entry.value;
      } else {
        delete state.anchorMap[names[index]];
      }
    }
  }
  function snapshotState(state) {
    return {
      position: state.position,
      line: state.line,
      lineStart: state.lineStart,
      lineIndent: state.lineIndent,
      firstTabInLine: state.firstTabInLine,
      tag: state.tag,
      anchor: state.anchor,
      kind: state.kind,
      result: state.result
    };
  }
  function restoreState(state, snapshot) {
    state.position = snapshot.position;
    state.line = snapshot.line;
    state.lineStart = snapshot.lineStart;
    state.lineIndent = snapshot.lineIndent;
    state.firstTabInLine = snapshot.firstTabInLine;
    state.tag = snapshot.tag;
    state.anchor = snapshot.anchor;
    state.kind = snapshot.kind;
    state.result = snapshot.result;
  }
  const directiveHandlers = {
    YAML: function handleYamlDirective(state, name, args) {
      if (state.version !== null) {
        throwError(state, "duplication of %YAML directive");
      }
      if (args.length !== 1) {
        throwError(state, "YAML directive accepts exactly one argument");
      }
      const match = /^([0-9]+)\.([0-9]+)$/.exec(args[0]);
      if (match === null) {
        throwError(state, "ill-formed argument of the YAML directive");
      }
      const major = parseInt(match[1], 10);
      const minor = parseInt(match[2], 10);
      if (major !== 1) {
        throwError(state, "unacceptable YAML version of the document");
      }
      state.version = args[0];
      state.checkLineBreaks = minor < 2;
      if (minor !== 1 && minor !== 2) {
        throwWarning(state, "unsupported YAML version of the document");
      }
    },
    TAG: function handleTagDirective(state, name, args) {
      let prefix;
      if (args.length !== 2) {
        throwError(state, "TAG directive accepts exactly two arguments");
      }
      const handle = args[0];
      prefix = args[1];
      if (!PATTERN_TAG_HANDLE.test(handle)) {
        throwError(state, "ill-formed tag handle (first argument) of the TAG directive");
      }
      if (_hasOwnProperty.call(state.tagMap, handle)) {
        throwError(state, 'there is a previously declared suffix for "' + handle + '" tag handle');
      }
      if (!PATTERN_TAG_URI.test(prefix)) {
        throwError(state, "ill-formed tag prefix (second argument) of the TAG directive");
      }
      try {
        prefix = decodeURIComponent(prefix);
      } catch (err2) {
        throwError(state, "tag prefix is malformed: " + prefix);
      }
      state.tagMap[handle] = prefix;
    }
  };
  function captureSegment(state, start, end, checkJson) {
    if (start < end) {
      const _result = state.input.slice(start, end);
      if (checkJson) {
        for (let _position = 0, _length = _result.length; _position < _length; _position += 1) {
          const _character = _result.charCodeAt(_position);
          if (!(_character === 9 || _character >= 32 && _character <= 1114111)) {
            throwError(state, "expected valid JSON character");
          }
        }
      } else if (PATTERN_NON_PRINTABLE.test(_result)) {
        throwError(state, "the stream contains non-printable characters");
      }
      state.result += _result;
    }
  }
  function chargeMergeWork(state) {
    state.totalMergeKeys++;
    if (state.maxTotalMergeKeys !== -1 && state.totalMergeKeys > state.maxTotalMergeKeys) {
      throwError(state, "merge keys exceeded maxTotalMergeKeys (" + state.maxTotalMergeKeys + ")");
    }
  }
  function mergeMappings(state, destination, source, overridableKeys) {
    if (!common2.isObject(source)) {
      throwError(state, "cannot merge mappings; the provided source object is unacceptable");
    }
    chargeMergeWork(state);
    const sourceKeys = Object.keys(source);
    for (let index = 0, quantity = sourceKeys.length; index < quantity; index += 1) {
      const key = sourceKeys[index];
      chargeMergeWork(state);
      if (!_hasOwnProperty.call(destination, key)) {
        setProperty(destination, key, source[key]);
        overridableKeys[key] = true;
      }
    }
  }
  function normalizeKey(key) {
    if (Array.isArray(key)) {
      let result = "";
      for (let index = 0; index < key.length; index++) {
        if (index === MAX_SEQ_KEY_ITEMS || result.length === MAX_SEQ_KEY_LENGTH) return result + "...";
        let item = key[index];
        if (Array.isArray(item)) return null;
        if (index > 0) result += ",";
        const remaining = MAX_SEQ_KEY_LENGTH - result.length;
        if (item === null || item === void 0) {
          item = "";
        } else if (typeof item === "object") {
          const cls = _class(item);
          if (cls === "[object Object]") item = "[object Object]";
          else if (cls === "[object Uint8Array]") item = "[Binary]";
        }
        const part = String(item);
        if (part.length > remaining) return result + part.slice(0, remaining) + "...";
        result += part;
      }
      return result;
    }
    if (typeof key === "object" && key !== null) {
      const cls = _class(key);
      if (cls === "[object Object]") return "[object Object]";
      if (cls === "[object Uint8Array]") return null;
    }
    return String(key);
  }
  function storeMappingPair(state, _result, overridableKeys, keyTag, keyNode, valueNode, startLine, startLineStart, startPos) {
    const normalizedKey = normalizeKey(keyNode);
    if (normalizedKey === null) {
      throwError(state, Array.isArray(keyNode) ? "nested arrays are not supported inside keys" : "binary keys are not supported");
    }
    keyNode = normalizedKey;
    if (_result === null) {
      _result = {};
    }
    if (keyTag === "tag:yaml.org,2002:merge") {
      if (Array.isArray(valueNode)) {
        if (valueNode.length > 100) {
          throwError(state, "abnormal merge sequence size");
        }
        for (let index = 0, quantity = valueNode.length; index < quantity; index += 1) {
          mergeMappings(state, _result, valueNode[index], overridableKeys);
        }
      } else {
        mergeMappings(state, _result, valueNode, overridableKeys);
      }
    } else {
      if (!state.json && !_hasOwnProperty.call(overridableKeys, keyNode) && _hasOwnProperty.call(_result, keyNode)) {
        state.line = startLine || state.line;
        state.lineStart = startLineStart || state.lineStart;
        state.position = startPos || state.position;
        throwError(state, "duplicated mapping key");
      }
      setProperty(_result, keyNode, valueNode);
      delete overridableKeys[keyNode];
    }
    return _result;
  }
  function readLineBreak(state) {
    const ch = state.input.charCodeAt(state.position);
    if (ch === 10) {
      state.position++;
    } else if (ch === 13) {
      state.position++;
      if (state.input.charCodeAt(state.position) === 10) {
        state.position++;
      }
    } else {
      throwError(state, "a line break is expected");
    }
    state.line += 1;
    state.lineStart = state.position;
    state.firstTabInLine = -1;
  }
  function skipSeparationSpace(state, allowComments, checkIndent) {
    let lineBreaks = 0;
    let ch = state.input.charCodeAt(state.position);
    while (ch !== 0) {
      while (isWhiteSpace(ch)) {
        if (ch === 9 && state.firstTabInLine === -1) {
          state.firstTabInLine = state.position;
        }
        ch = state.input.charCodeAt(++state.position);
      }
      if (allowComments && ch === 35) {
        do {
          ch = state.input.charCodeAt(++state.position);
        } while (ch !== 10 && ch !== 13 && ch !== 0);
      }
      if (isEol(ch)) {
        readLineBreak(state);
        ch = state.input.charCodeAt(state.position);
        lineBreaks++;
        state.lineIndent = 0;
        while (ch === 32) {
          state.lineIndent++;
          ch = state.input.charCodeAt(++state.position);
        }
      } else {
        break;
      }
    }
    if (checkIndent !== -1 && lineBreaks !== 0 && state.lineIndent < checkIndent) {
      throwWarning(state, "deficient indentation");
    }
    return lineBreaks;
  }
  function testDocumentSeparator(state) {
    let _position = state.position;
    let ch = state.input.charCodeAt(_position);
    if ((ch === 45 || ch === 46) && ch === state.input.charCodeAt(_position + 1) && ch === state.input.charCodeAt(_position + 2)) {
      _position += 3;
      ch = state.input.charCodeAt(_position);
      if (ch === 0 || isWsOrEol(ch)) {
        return true;
      }
    }
    return false;
  }
  function writeFoldedLines(state, count) {
    if (count === 1) {
      state.result += " ";
    } else if (count > 1) {
      state.result += common2.repeat("\n", count - 1);
    }
  }
  function readPlainScalar(state, nodeIndent, withinFlowCollection) {
    let captureStart;
    let captureEnd;
    let hasPendingContent;
    let _line;
    let _lineStart;
    let _lineIndent;
    const _kind = state.kind;
    const _result = state.result;
    let ch = state.input.charCodeAt(state.position);
    if (isWsOrEol(ch) || isFlowIndicator(ch) || ch === 35 || ch === 38 || ch === 42 || ch === 33 || ch === 124 || ch === 62 || ch === 39 || ch === 34 || ch === 37 || ch === 64 || ch === 96) {
      return false;
    }
    if (ch === 63 || ch === 45) {
      const following = state.input.charCodeAt(state.position + 1);
      if (isWsOrEol(following) || withinFlowCollection && isFlowIndicator(following)) {
        return false;
      }
    }
    state.kind = "scalar";
    state.result = "";
    captureStart = captureEnd = state.position;
    hasPendingContent = false;
    while (ch !== 0) {
      if (ch === 58) {
        const following = state.input.charCodeAt(state.position + 1);
        if (isWsOrEol(following) || withinFlowCollection && isFlowIndicator(following)) {
          break;
        }
      } else if (ch === 35) {
        const preceding = state.input.charCodeAt(state.position - 1);
        if (isWsOrEol(preceding)) {
          break;
        }
      } else if (state.position === state.lineStart && testDocumentSeparator(state) || withinFlowCollection && isFlowIndicator(ch)) {
        break;
      } else if (isEol(ch)) {
        _line = state.line;
        _lineStart = state.lineStart;
        _lineIndent = state.lineIndent;
        skipSeparationSpace(state, false, -1);
        if (state.lineIndent >= nodeIndent) {
          hasPendingContent = true;
          ch = state.input.charCodeAt(state.position);
          continue;
        } else {
          state.position = captureEnd;
          state.line = _line;
          state.lineStart = _lineStart;
          state.lineIndent = _lineIndent;
          break;
        }
      }
      if (hasPendingContent) {
        captureSegment(state, captureStart, captureEnd, false);
        writeFoldedLines(state, state.line - _line);
        captureStart = captureEnd = state.position;
        hasPendingContent = false;
      }
      if (!isWhiteSpace(ch)) {
        captureEnd = state.position + 1;
      }
      ch = state.input.charCodeAt(++state.position);
    }
    captureSegment(state, captureStart, captureEnd, false);
    if (state.result) {
      return true;
    }
    state.kind = _kind;
    state.result = _result;
    return false;
  }
  function readSingleQuotedScalar(state, nodeIndent) {
    let captureStart;
    let captureEnd;
    let ch = state.input.charCodeAt(state.position);
    if (ch !== 39) {
      return false;
    }
    state.kind = "scalar";
    state.result = "";
    state.position++;
    captureStart = captureEnd = state.position;
    while ((ch = state.input.charCodeAt(state.position)) !== 0) {
      if (ch === 39) {
        captureSegment(state, captureStart, state.position, true);
        ch = state.input.charCodeAt(++state.position);
        if (ch === 39) {
          captureStart = state.position;
          state.position++;
          captureEnd = state.position;
        } else {
          return true;
        }
      } else if (isEol(ch)) {
        captureSegment(state, captureStart, captureEnd, true);
        writeFoldedLines(state, skipSeparationSpace(state, false, nodeIndent));
        captureStart = captureEnd = state.position;
      } else if (state.position === state.lineStart && testDocumentSeparator(state)) {
        throwError(state, "unexpected end of the document within a single quoted scalar");
      } else {
        state.position++;
        if (!isWhiteSpace(ch)) {
          captureEnd = state.position;
        }
      }
    }
    throwError(state, "unexpected end of the stream within a single quoted scalar");
  }
  function readDoubleQuotedScalar(state, nodeIndent) {
    let captureStart;
    let captureEnd;
    let tmp;
    let ch = state.input.charCodeAt(state.position);
    if (ch !== 34) {
      return false;
    }
    state.kind = "scalar";
    state.result = "";
    state.position++;
    captureStart = captureEnd = state.position;
    while ((ch = state.input.charCodeAt(state.position)) !== 0) {
      if (ch === 34) {
        captureSegment(state, captureStart, state.position, true);
        state.position++;
        return true;
      } else if (ch === 92) {
        captureSegment(state, captureStart, state.position, true);
        ch = state.input.charCodeAt(++state.position);
        if (isEol(ch)) {
          skipSeparationSpace(state, false, nodeIndent);
        } else if (ch < 256 && simpleEscapeCheck[ch]) {
          state.result += simpleEscapeMap[ch];
          state.position++;
        } else if ((tmp = escapedHexLen(ch)) > 0) {
          let hexLength = tmp;
          let hexResult = 0;
          for (; hexLength > 0; hexLength--) {
            ch = state.input.charCodeAt(++state.position);
            if ((tmp = fromHexCode(ch)) >= 0) {
              hexResult = (hexResult << 4) + tmp;
            } else {
              throwError(state, "expected hexadecimal character");
            }
          }
          state.result += charFromCodepoint(hexResult);
          state.position++;
        } else {
          throwError(state, "unknown escape sequence");
        }
        captureStart = captureEnd = state.position;
      } else if (isEol(ch)) {
        captureSegment(state, captureStart, captureEnd, true);
        writeFoldedLines(state, skipSeparationSpace(state, false, nodeIndent));
        captureStart = captureEnd = state.position;
      } else if (state.position === state.lineStart && testDocumentSeparator(state)) {
        throwError(state, "unexpected end of the document within a double quoted scalar");
      } else {
        state.position++;
        if (!isWhiteSpace(ch)) {
          captureEnd = state.position;
        }
      }
    }
    throwError(state, "unexpected end of the stream within a double quoted scalar");
  }
  function readFlowCollection(state, nodeIndent) {
    let readNext = true;
    let _line;
    let _lineStart;
    let _pos;
    const _tag = state.tag;
    let _result;
    const _anchor = state.anchor;
    let terminator;
    let isPair;
    let isExplicitPair;
    let isMapping;
    const overridableKeys = /* @__PURE__ */ Object.create(null);
    let keyNode;
    let keyTag;
    let valueNode;
    let ch = state.input.charCodeAt(state.position);
    if (ch === 91) {
      terminator = 93;
      isMapping = false;
      _result = [];
    } else if (ch === 123) {
      terminator = 125;
      isMapping = true;
      _result = {};
    } else {
      return false;
    }
    if (state.anchor !== null) {
      storeAnchor(state, state.anchor, _result);
    }
    ch = state.input.charCodeAt(++state.position);
    while (ch !== 0) {
      skipSeparationSpace(state, true, nodeIndent);
      ch = state.input.charCodeAt(state.position);
      if (ch === terminator) {
        state.position++;
        state.tag = _tag;
        state.anchor = _anchor;
        state.kind = isMapping ? "mapping" : "sequence";
        state.result = _result;
        return true;
      } else if (!readNext) {
        throwError(state, "missed comma between flow collection entries");
      } else if (ch === 44) {
        throwError(state, "expected the node content, but found ','");
      }
      keyTag = keyNode = valueNode = null;
      isPair = isExplicitPair = false;
      if (ch === 63) {
        const following = state.input.charCodeAt(state.position + 1);
        if (isWsOrEol(following)) {
          isPair = isExplicitPair = true;
          state.position++;
          skipSeparationSpace(state, true, nodeIndent);
        }
      }
      _line = state.line;
      _lineStart = state.lineStart;
      _pos = state.position;
      composeNode(state, nodeIndent, CONTEXT_FLOW_IN, false, true);
      keyTag = state.tag;
      keyNode = state.result;
      skipSeparationSpace(state, true, nodeIndent);
      ch = state.input.charCodeAt(state.position);
      if ((isExplicitPair || state.line === _line) && ch === 58) {
        isPair = true;
        ch = state.input.charCodeAt(++state.position);
        skipSeparationSpace(state, true, nodeIndent);
        composeNode(state, nodeIndent, CONTEXT_FLOW_IN, false, true);
        valueNode = state.result;
      }
      if (isMapping) {
        storeMappingPair(state, _result, overridableKeys, keyTag, keyNode, valueNode, _line, _lineStart, _pos);
      } else if (isPair) {
        _result.push(storeMappingPair(state, null, overridableKeys, keyTag, keyNode, valueNode, _line, _lineStart, _pos));
      } else {
        _result.push(keyNode);
      }
      skipSeparationSpace(state, true, nodeIndent);
      ch = state.input.charCodeAt(state.position);
      if (ch === 44) {
        readNext = true;
        ch = state.input.charCodeAt(++state.position);
      } else {
        readNext = false;
      }
    }
    throwError(state, "unexpected end of the stream within a flow collection");
  }
  function readBlockScalar(state, nodeIndent) {
    let folding;
    let chomping = CHOMPING_CLIP;
    let didReadContent = false;
    let detectedIndent = false;
    let textIndent = nodeIndent;
    let emptyLines = 0;
    let atMoreIndented = false;
    let tmp;
    let ch = state.input.charCodeAt(state.position);
    if (ch === 124) {
      folding = false;
    } else if (ch === 62) {
      folding = true;
    } else {
      return false;
    }
    state.kind = "scalar";
    state.result = "";
    while (ch !== 0) {
      ch = state.input.charCodeAt(++state.position);
      if (ch === 43 || ch === 45) {
        if (CHOMPING_CLIP === chomping) {
          chomping = ch === 43 ? CHOMPING_KEEP : CHOMPING_STRIP;
        } else {
          throwError(state, "repeat of a chomping mode identifier");
        }
      } else if ((tmp = fromDecimalCode(ch)) >= 0) {
        if (tmp === 0) {
          throwError(state, "bad explicit indentation width of a block scalar; it cannot be less than one");
        } else if (!detectedIndent) {
          textIndent = nodeIndent + tmp - 1;
          detectedIndent = true;
        } else {
          throwError(state, "repeat of an indentation width identifier");
        }
      } else {
        break;
      }
    }
    if (isWhiteSpace(ch)) {
      do {
        ch = state.input.charCodeAt(++state.position);
      } while (isWhiteSpace(ch));
      if (ch === 35) {
        do {
          ch = state.input.charCodeAt(++state.position);
        } while (!isEol(ch) && ch !== 0);
      }
    }
    while (ch !== 0) {
      readLineBreak(state);
      state.lineIndent = 0;
      ch = state.input.charCodeAt(state.position);
      while ((!detectedIndent || state.lineIndent < textIndent) && ch === 32) {
        state.lineIndent++;
        ch = state.input.charCodeAt(++state.position);
      }
      if (!detectedIndent && state.lineIndent > textIndent) {
        textIndent = state.lineIndent;
      }
      if (isEol(ch)) {
        emptyLines++;
        continue;
      }
      if (!detectedIndent && textIndent === 0) {
        throwError(state, "missing indentation for block scalar");
      }
      if (state.lineIndent < textIndent) {
        if (chomping === CHOMPING_KEEP) {
          state.result += common2.repeat("\n", didReadContent ? 1 + emptyLines : emptyLines);
        } else if (chomping === CHOMPING_CLIP) {
          if (didReadContent) {
            state.result += "\n";
          }
        }
        break;
      }
      if (folding) {
        if (isWhiteSpace(ch)) {
          atMoreIndented = true;
          state.result += common2.repeat("\n", didReadContent ? 1 + emptyLines : emptyLines);
        } else if (atMoreIndented) {
          atMoreIndented = false;
          state.result += common2.repeat("\n", emptyLines + 1);
        } else if (emptyLines === 0) {
          if (didReadContent) {
            state.result += " ";
          }
        } else {
          state.result += common2.repeat("\n", emptyLines);
        }
      } else {
        state.result += common2.repeat("\n", didReadContent ? 1 + emptyLines : emptyLines);
      }
      didReadContent = true;
      detectedIndent = true;
      emptyLines = 0;
      const captureStart = state.position;
      while (!isEol(ch) && ch !== 0) {
        ch = state.input.charCodeAt(++state.position);
      }
      captureSegment(state, captureStart, state.position, false);
    }
    return true;
  }
  function readBlockSequence(state, nodeIndent) {
    const _tag = state.tag;
    const _anchor = state.anchor;
    const _result = [];
    let detected = false;
    if (state.firstTabInLine !== -1) return false;
    if (state.anchor !== null) {
      storeAnchor(state, state.anchor, _result);
    }
    let ch = state.input.charCodeAt(state.position);
    while (ch !== 0) {
      if (state.firstTabInLine !== -1) {
        state.position = state.firstTabInLine;
        throwError(state, "tab characters must not be used in indentation");
      }
      if (ch !== 45) {
        break;
      }
      const following = state.input.charCodeAt(state.position + 1);
      if (!isWsOrEol(following)) {
        break;
      }
      detected = true;
      state.position++;
      if (skipSeparationSpace(state, true, -1)) {
        if (state.lineIndent <= nodeIndent) {
          _result.push(null);
          ch = state.input.charCodeAt(state.position);
          continue;
        }
      }
      const _line = state.line;
      composeNode(state, nodeIndent, CONTEXT_BLOCK_IN, false, true);
      _result.push(state.result);
      skipSeparationSpace(state, true, -1);
      ch = state.input.charCodeAt(state.position);
      if ((state.line === _line || state.lineIndent > nodeIndent) && ch !== 0) {
        throwError(state, "bad indentation of a sequence entry");
      } else if (state.lineIndent < nodeIndent) {
        break;
      }
    }
    if (detected) {
      state.tag = _tag;
      state.anchor = _anchor;
      state.kind = "sequence";
      state.result = _result;
      return true;
    }
    return false;
  }
  function readBlockMapping(state, nodeIndent, flowIndent) {
    let allowCompact;
    let _keyLine;
    let _keyLineStart;
    let _keyPos;
    const _tag = state.tag;
    const _anchor = state.anchor;
    const _result = {};
    const overridableKeys = /* @__PURE__ */ Object.create(null);
    let keyTag = null;
    let keyNode = null;
    let valueNode = null;
    let atExplicitKey = false;
    let detected = false;
    if (state.firstTabInLine !== -1) return false;
    if (state.anchor !== null) {
      storeAnchor(state, state.anchor, _result);
    }
    let ch = state.input.charCodeAt(state.position);
    while (ch !== 0) {
      if (!atExplicitKey && state.firstTabInLine !== -1) {
        state.position = state.firstTabInLine;
        throwError(state, "tab characters must not be used in indentation");
      }
      const following = state.input.charCodeAt(state.position + 1);
      const _line = state.line;
      if ((ch === 63 || ch === 58) && isWsOrEol(following)) {
        if (ch === 63) {
          if (atExplicitKey) {
            storeMappingPair(state, _result, overridableKeys, keyTag, keyNode, null, _keyLine, _keyLineStart, _keyPos);
            keyTag = keyNode = valueNode = null;
          }
          detected = true;
          atExplicitKey = true;
          allowCompact = true;
        } else if (atExplicitKey) {
          atExplicitKey = false;
          allowCompact = true;
        } else {
          throwError(state, "incomplete explicit mapping pair; a key node is missed; or followed by a non-tabulated empty line");
        }
        state.position += 1;
        ch = following;
      } else {
        _keyLine = state.line;
        _keyLineStart = state.lineStart;
        _keyPos = state.position;
        if (!composeNode(state, flowIndent, CONTEXT_FLOW_OUT, false, true)) {
          break;
        }
        if (state.line === _line) {
          ch = state.input.charCodeAt(state.position);
          while (isWhiteSpace(ch)) {
            ch = state.input.charCodeAt(++state.position);
          }
          if (ch === 58) {
            ch = state.input.charCodeAt(++state.position);
            if (!isWsOrEol(ch)) {
              throwError(state, "a whitespace character is expected after the key-value separator within a block mapping");
            }
            if (atExplicitKey) {
              storeMappingPair(state, _result, overridableKeys, keyTag, keyNode, null, _keyLine, _keyLineStart, _keyPos);
              keyTag = keyNode = valueNode = null;
            }
            detected = true;
            atExplicitKey = false;
            allowCompact = false;
            keyTag = state.tag;
            keyNode = state.result;
          } else if (detected) {
            throwError(state, "can not read an implicit mapping pair; a colon is missed");
          } else {
            state.tag = _tag;
            state.anchor = _anchor;
            return true;
          }
        } else if (detected) {
          throwError(state, "can not read a block mapping entry; a multiline key may not be an implicit key");
        } else {
          state.tag = _tag;
          state.anchor = _anchor;
          return true;
        }
      }
      if (state.line === _line || state.lineIndent > nodeIndent) {
        if (atExplicitKey) {
          _keyLine = state.line;
          _keyLineStart = state.lineStart;
          _keyPos = state.position;
        }
        if (composeNode(state, nodeIndent, CONTEXT_BLOCK_OUT, true, allowCompact)) {
          if (atExplicitKey) {
            keyNode = state.result;
          } else {
            valueNode = state.result;
          }
        }
        if (!atExplicitKey) {
          storeMappingPair(state, _result, overridableKeys, keyTag, keyNode, valueNode, _keyLine, _keyLineStart, _keyPos);
          keyTag = keyNode = valueNode = null;
        }
        skipSeparationSpace(state, true, -1);
        ch = state.input.charCodeAt(state.position);
      }
      if ((state.line === _line || state.lineIndent > nodeIndent) && ch !== 0) {
        throwError(state, "bad indentation of a mapping entry");
      } else if (state.lineIndent < nodeIndent) {
        break;
      }
    }
    if (atExplicitKey) {
      storeMappingPair(state, _result, overridableKeys, keyTag, keyNode, null, _keyLine, _keyLineStart, _keyPos);
    }
    if (detected) {
      state.tag = _tag;
      state.anchor = _anchor;
      state.kind = "mapping";
      state.result = _result;
    }
    return detected;
  }
  function readTagProperty(state) {
    let isVerbatim = false;
    let isNamed = false;
    let tagHandle;
    let tagName;
    let ch = state.input.charCodeAt(state.position);
    if (ch !== 33) return false;
    if (state.tag !== null) {
      throwError(state, "duplication of a tag property");
    }
    ch = state.input.charCodeAt(++state.position);
    if (ch === 60) {
      isVerbatim = true;
      ch = state.input.charCodeAt(++state.position);
    } else if (ch === 33) {
      isNamed = true;
      tagHandle = "!!";
      ch = state.input.charCodeAt(++state.position);
    } else {
      tagHandle = "!";
    }
    let _position = state.position;
    if (isVerbatim) {
      do {
        ch = state.input.charCodeAt(++state.position);
      } while (ch !== 0 && ch !== 62);
      if (state.position < state.length) {
        tagName = state.input.slice(_position, state.position);
        ch = state.input.charCodeAt(++state.position);
      } else {
        throwError(state, "unexpected end of the stream within a verbatim tag");
      }
    } else {
      while (ch !== 0 && !isWsOrEol(ch)) {
        if (ch === 33) {
          if (!isNamed) {
            tagHandle = state.input.slice(_position - 1, state.position + 1);
            if (!PATTERN_TAG_HANDLE.test(tagHandle)) {
              throwError(state, "named tag handle cannot contain such characters");
            }
            isNamed = true;
            _position = state.position + 1;
          } else {
            throwError(state, "tag suffix cannot contain exclamation marks");
          }
        }
        ch = state.input.charCodeAt(++state.position);
      }
      tagName = state.input.slice(_position, state.position);
      if (PATTERN_FLOW_INDICATORS.test(tagName)) {
        throwError(state, "tag suffix cannot contain flow indicator characters");
      }
    }
    if (tagName && !PATTERN_TAG_URI.test(tagName)) {
      throwError(state, "tag name cannot contain such characters: " + tagName);
    }
    try {
      tagName = decodeURIComponent(tagName);
    } catch (err2) {
      throwError(state, "tag name is malformed: " + tagName);
    }
    if (isVerbatim) {
      state.tag = tagName;
    } else if (_hasOwnProperty.call(state.tagMap, tagHandle)) {
      state.tag = state.tagMap[tagHandle] + tagName;
    } else if (tagHandle === "!") {
      state.tag = "!" + tagName;
    } else if (tagHandle === "!!") {
      state.tag = "tag:yaml.org,2002:" + tagName;
    } else {
      throwError(state, 'undeclared tag handle "' + tagHandle + '"');
    }
    return true;
  }
  function readAnchorProperty(state) {
    let ch = state.input.charCodeAt(state.position);
    if (ch !== 38) return false;
    if (state.anchor !== null) {
      throwError(state, "duplication of an anchor property");
    }
    ch = state.input.charCodeAt(++state.position);
    const _position = state.position;
    while (ch !== 0 && !isWsOrEol(ch) && !isFlowIndicator(ch)) {
      ch = state.input.charCodeAt(++state.position);
    }
    if (state.position === _position) {
      throwError(state, "name of an anchor node must contain at least one character");
    }
    state.anchor = state.input.slice(_position, state.position);
    return true;
  }
  function readAlias(state) {
    let ch = state.input.charCodeAt(state.position);
    if (ch !== 42) return false;
    ch = state.input.charCodeAt(++state.position);
    const _position = state.position;
    while (ch !== 0 && !isWsOrEol(ch) && !isFlowIndicator(ch)) {
      ch = state.input.charCodeAt(++state.position);
    }
    if (state.position === _position) {
      throwError(state, "name of an alias node must contain at least one character");
    }
    const alias = state.input.slice(_position, state.position);
    if (!_hasOwnProperty.call(state.anchorMap, alias)) {
      throwError(state, 'unidentified alias "' + alias + '"');
    }
    state.result = state.anchorMap[alias];
    skipSeparationSpace(state, true, -1);
    return true;
  }
  function tryReadBlockMappingFromProperty(state, propertyStart, nodeIndent, flowIndent) {
    const fallbackState = snapshotState(state);
    beginAnchorTransaction(state);
    restoreState(state, propertyStart);
    state.tag = null;
    state.anchor = null;
    state.kind = null;
    state.result = null;
    if (readBlockMapping(state, nodeIndent, flowIndent) && state.kind === "mapping") {
      commitAnchorTransaction(state);
      return true;
    }
    rollbackAnchorTransaction(state);
    restoreState(state, fallbackState);
    return false;
  }
  function composeNode(state, parentIndent, nodeContext, allowToSeek, allowCompact) {
    let allowBlockScalars;
    let allowBlockCollections;
    let indentStatus = 1;
    let atNewLine = false;
    let hasContent = false;
    let propertyStart = null;
    let type2;
    let flowIndent;
    let blockIndent;
    if (state.depth >= state.maxDepth) {
      throwError(state, "nesting exceeded maxDepth (" + state.maxDepth + ")");
    }
    state.depth += 1;
    if (state.listener !== null) {
      state.listener("open", state);
    }
    state.tag = null;
    state.anchor = null;
    state.kind = null;
    state.result = null;
    const allowBlockStyles = allowBlockScalars = allowBlockCollections = CONTEXT_BLOCK_OUT === nodeContext || CONTEXT_BLOCK_IN === nodeContext;
    if (allowToSeek) {
      if (skipSeparationSpace(state, true, -1)) {
        atNewLine = true;
        if (state.lineIndent > parentIndent) {
          indentStatus = 1;
        } else if (state.lineIndent === parentIndent) {
          indentStatus = 0;
        } else if (state.lineIndent < parentIndent) {
          indentStatus = -1;
        }
      }
    }
    if (indentStatus === 1) {
      while (true) {
        const ch = state.input.charCodeAt(state.position);
        const propertyState = snapshotState(state);
        if (atNewLine && (ch === 33 && state.tag !== null || ch === 38 && state.anchor !== null)) {
          break;
        }
        if (!readTagProperty(state) && !readAnchorProperty(state)) {
          break;
        }
        if (propertyStart === null) {
          propertyStart = propertyState;
        }
        if (skipSeparationSpace(state, true, -1)) {
          atNewLine = true;
          allowBlockCollections = allowBlockStyles;
          if (state.lineIndent > parentIndent) {
            indentStatus = 1;
          } else if (state.lineIndent === parentIndent) {
            indentStatus = 0;
          } else if (state.lineIndent < parentIndent) {
            indentStatus = -1;
          }
        } else {
          allowBlockCollections = false;
        }
      }
    }
    if (allowBlockCollections) {
      allowBlockCollections = atNewLine || allowCompact;
    }
    if (indentStatus === 1 || CONTEXT_BLOCK_OUT === nodeContext) {
      if (CONTEXT_FLOW_IN === nodeContext || CONTEXT_FLOW_OUT === nodeContext) {
        flowIndent = parentIndent;
      } else {
        flowIndent = parentIndent + 1;
      }
      blockIndent = state.position - state.lineStart;
      if (indentStatus === 1) {
        if (allowBlockCollections && (readBlockSequence(state, blockIndent) || readBlockMapping(state, blockIndent, flowIndent)) || readFlowCollection(state, flowIndent)) {
          hasContent = true;
        } else {
          const ch = state.input.charCodeAt(state.position);
          if (propertyStart !== null && allowBlockStyles && !allowBlockCollections && ch !== 124 && ch !== 62 && tryReadBlockMappingFromProperty(
            state,
            propertyStart,
            propertyStart.position - propertyStart.lineStart,
            flowIndent
          )) {
            hasContent = true;
          } else if (allowBlockScalars && readBlockScalar(state, flowIndent) || readSingleQuotedScalar(state, flowIndent) || readDoubleQuotedScalar(state, flowIndent)) {
            hasContent = true;
          } else if (readAlias(state)) {
            hasContent = true;
            if (state.tag !== null || state.anchor !== null) {
              throwError(state, "alias node should not have any properties");
            }
          } else if (readPlainScalar(state, flowIndent, CONTEXT_FLOW_IN === nodeContext)) {
            hasContent = true;
            if (state.tag === null) {
              state.tag = "?";
            }
          }
          if (state.anchor !== null) {
            storeAnchor(state, state.anchor, state.result);
          }
        }
      } else if (indentStatus === 0) {
        hasContent = allowBlockCollections && readBlockSequence(state, blockIndent);
      }
    }
    if (state.tag === null) {
      if (state.anchor !== null) {
        storeAnchor(state, state.anchor, state.result);
      }
    } else if (state.tag === "?") {
      if (state.result !== null && state.kind !== "scalar") {
        throwError(state, 'unacceptable node kind for !<?> tag; it should be "scalar", not "' + state.kind + '"');
      }
      for (let typeIndex = 0, typeQuantity = state.implicitTypes.length; typeIndex < typeQuantity; typeIndex += 1) {
        type2 = state.implicitTypes[typeIndex];
        if (type2.resolve(state.result)) {
          state.result = type2.construct(state.result);
          state.tag = type2.tag;
          if (state.anchor !== null) {
            storeAnchor(state, state.anchor, state.result);
          }
          break;
        }
      }
    } else if (state.tag !== "!") {
      if (_hasOwnProperty.call(state.typeMap[state.kind || "fallback"], state.tag)) {
        type2 = state.typeMap[state.kind || "fallback"][state.tag];
      } else {
        type2 = null;
        const typeList = state.typeMap.multi[state.kind || "fallback"];
        for (let typeIndex = 0, typeQuantity = typeList.length; typeIndex < typeQuantity; typeIndex += 1) {
          if (state.tag.slice(0, typeList[typeIndex].tag.length) === typeList[typeIndex].tag) {
            type2 = typeList[typeIndex];
            break;
          }
        }
      }
      if (!type2) {
        throwError(state, "unknown tag !<" + state.tag + ">");
      }
      if (state.result !== null && type2.kind !== state.kind) {
        throwError(state, "unacceptable node kind for !<" + state.tag + '> tag; it should be "' + type2.kind + '", not "' + state.kind + '"');
      }
      if (!type2.resolve(state.result, state.tag)) {
        throwError(state, "cannot resolve a node with !<" + state.tag + "> explicit tag");
      } else {
        state.result = type2.construct(state.result, state.tag);
        if (state.anchor !== null) {
          storeAnchor(state, state.anchor, state.result);
        }
      }
    }
    if (state.listener !== null) {
      state.listener("close", state);
    }
    state.depth -= 1;
    return state.tag !== null || state.anchor !== null || hasContent;
  }
  function readDocument(state) {
    const documentStart = state.position;
    let hasDirectives = false;
    let ch;
    state.version = null;
    state.checkLineBreaks = state.legacy;
    state.tagMap = /* @__PURE__ */ Object.create(null);
    state.anchorMap = /* @__PURE__ */ Object.create(null);
    while ((ch = state.input.charCodeAt(state.position)) !== 0) {
      skipSeparationSpace(state, true, -1);
      ch = state.input.charCodeAt(state.position);
      if (state.lineIndent > 0 || ch !== 37) {
        break;
      }
      hasDirectives = true;
      ch = state.input.charCodeAt(++state.position);
      let _position = state.position;
      while (ch !== 0 && !isWsOrEol(ch)) {
        ch = state.input.charCodeAt(++state.position);
      }
      const directiveName = state.input.slice(_position, state.position);
      const directiveArgs = [];
      if (directiveName.length < 1) {
        throwError(state, "directive name must not be less than one character in length");
      }
      while (ch !== 0) {
        while (isWhiteSpace(ch)) {
          ch = state.input.charCodeAt(++state.position);
        }
        if (ch === 35) {
          do {
            ch = state.input.charCodeAt(++state.position);
          } while (ch !== 0 && !isEol(ch));
          break;
        }
        if (isEol(ch)) break;
        _position = state.position;
        while (ch !== 0 && !isWsOrEol(ch)) {
          ch = state.input.charCodeAt(++state.position);
        }
        directiveArgs.push(state.input.slice(_position, state.position));
      }
      if (ch !== 0) readLineBreak(state);
      if (_hasOwnProperty.call(directiveHandlers, directiveName)) {
        directiveHandlers[directiveName](state, directiveName, directiveArgs);
      } else {
        throwWarning(state, 'unknown document directive "' + directiveName + '"');
      }
    }
    skipSeparationSpace(state, true, -1);
    if (state.lineIndent === 0 && state.input.charCodeAt(state.position) === 45 && state.input.charCodeAt(state.position + 1) === 45 && state.input.charCodeAt(state.position + 2) === 45) {
      state.position += 3;
      skipSeparationSpace(state, true, -1);
    } else if (hasDirectives) {
      throwError(state, "directives end mark is expected");
    }
    composeNode(state, state.lineIndent - 1, CONTEXT_BLOCK_OUT, false, true);
    skipSeparationSpace(state, true, -1);
    if (state.checkLineBreaks && PATTERN_NON_ASCII_LINE_BREAKS.test(state.input.slice(documentStart, state.position))) {
      throwWarning(state, "non-ASCII line breaks are interpreted as content");
    }
    state.documents.push(state.result);
    if (state.position === state.lineStart && testDocumentSeparator(state)) {
      if (state.input.charCodeAt(state.position) === 46) {
        state.position += 3;
        skipSeparationSpace(state, true, -1);
      }
      return;
    }
    if (state.position < state.length - 1) {
      throwError(state, "end of the stream or a document separator is expected");
    }
  }
  function loadDocuments(input, options) {
    input = String(input);
    options = options || {};
    if (input.length !== 0) {
      if (input.charCodeAt(input.length - 1) !== 10 && input.charCodeAt(input.length - 1) !== 13) {
        input += "\n";
      }
      if (input.charCodeAt(0) === 65279) {
        input = input.slice(1);
      }
    }
    const state = new State(input, options);
    const nullpos = input.indexOf("\0");
    if (nullpos !== -1) {
      state.position = nullpos;
      throwError(state, "null byte is not allowed in input");
    }
    state.input += "\0";
    while (state.input.charCodeAt(state.position) === 32) {
      state.lineIndent += 1;
      state.position += 1;
    }
    while (state.position < state.length - 1) {
      readDocument(state);
    }
    return state.documents;
  }
  function loadAll2(input, iterator, options) {
    if (iterator !== null && typeof iterator === "object" && typeof options === "undefined") {
      options = iterator;
      iterator = null;
    }
    const documents = loadDocuments(input, options);
    if (typeof iterator !== "function") {
      return documents;
    }
    for (let index = 0, length = documents.length; index < length; index += 1) {
      iterator(documents[index]);
    }
  }
  function load2(input, options) {
    const documents = loadDocuments(input, options);
    if (documents.length === 0) {
      return void 0;
    } else if (documents.length === 1) {
      return documents[0];
    }
    throw new YAMLException2("expected a single document in the stream, but found more");
  }
  loader.loadAll = loadAll2;
  loader.load = load2;
  return loader;
}
var dumper = {};
var hasRequiredDumper;
function requireDumper() {
  if (hasRequiredDumper) return dumper;
  hasRequiredDumper = 1;
  const common2 = requireCommon();
  const YAMLException2 = requireException();
  const DEFAULT_SCHEMA2 = require_default();
  const _toString = Object.prototype.toString;
  const _hasOwnProperty = Object.prototype.hasOwnProperty;
  const CHAR_BOM = 65279;
  const CHAR_TAB = 9;
  const CHAR_LINE_FEED = 10;
  const CHAR_CARRIAGE_RETURN = 13;
  const CHAR_SPACE = 32;
  const CHAR_EXCLAMATION = 33;
  const CHAR_DOUBLE_QUOTE = 34;
  const CHAR_SHARP = 35;
  const CHAR_PERCENT = 37;
  const CHAR_AMPERSAND = 38;
  const CHAR_SINGLE_QUOTE = 39;
  const CHAR_ASTERISK = 42;
  const CHAR_COMMA = 44;
  const CHAR_MINUS = 45;
  const CHAR_COLON = 58;
  const CHAR_EQUALS = 61;
  const CHAR_GREATER_THAN = 62;
  const CHAR_QUESTION = 63;
  const CHAR_COMMERCIAL_AT = 64;
  const CHAR_LEFT_SQUARE_BRACKET = 91;
  const CHAR_RIGHT_SQUARE_BRACKET = 93;
  const CHAR_GRAVE_ACCENT = 96;
  const CHAR_LEFT_CURLY_BRACKET = 123;
  const CHAR_VERTICAL_LINE = 124;
  const CHAR_RIGHT_CURLY_BRACKET = 125;
  const ESCAPE_SEQUENCES = {};
  ESCAPE_SEQUENCES[0] = "\\0";
  ESCAPE_SEQUENCES[7] = "\\a";
  ESCAPE_SEQUENCES[8] = "\\b";
  ESCAPE_SEQUENCES[9] = "\\t";
  ESCAPE_SEQUENCES[10] = "\\n";
  ESCAPE_SEQUENCES[11] = "\\v";
  ESCAPE_SEQUENCES[12] = "\\f";
  ESCAPE_SEQUENCES[13] = "\\r";
  ESCAPE_SEQUENCES[27] = "\\e";
  ESCAPE_SEQUENCES[34] = '\\"';
  ESCAPE_SEQUENCES[92] = "\\\\";
  ESCAPE_SEQUENCES[133] = "\\N";
  ESCAPE_SEQUENCES[160] = "\\_";
  ESCAPE_SEQUENCES[8232] = "\\L";
  ESCAPE_SEQUENCES[8233] = "\\P";
  const DEPRECATED_BOOLEANS_SYNTAX = [
    "y",
    "Y",
    "yes",
    "Yes",
    "YES",
    "on",
    "On",
    "ON",
    "n",
    "N",
    "no",
    "No",
    "NO",
    "off",
    "Off",
    "OFF"
  ];
  const DEPRECATED_BASE60_SYNTAX = /^[-+]?[0-9_]+(?::[0-9_]+)+(?:\.[0-9_]*)?$/;
  function compileStyleMap(schema2, map2) {
    if (map2 === null) return {};
    const result = {};
    const keys = Object.keys(map2);
    for (let index = 0, length = keys.length; index < length; index += 1) {
      let tag = keys[index];
      let style = String(map2[tag]);
      if (tag.slice(0, 2) === "!!") {
        tag = "tag:yaml.org,2002:" + tag.slice(2);
      }
      const type2 = schema2.compiledTypeMap["fallback"][tag];
      if (type2 && _hasOwnProperty.call(type2.styleAliases, style)) {
        style = type2.styleAliases[style];
      }
      result[tag] = style;
    }
    return result;
  }
  function encodeHex(character) {
    let handle;
    let length;
    const string = character.toString(16).toUpperCase();
    if (character <= 255) {
      handle = "x";
      length = 2;
    } else if (character <= 65535) {
      handle = "u";
      length = 4;
    } else if (character <= 4294967295) {
      handle = "U";
      length = 8;
    } else {
      throw new YAMLException2("code point within a string may not be greater than 0xFFFFFFFF");
    }
    return "\\" + handle + common2.repeat("0", length - string.length) + string;
  }
  const QUOTING_TYPE_SINGLE = 1;
  const QUOTING_TYPE_DOUBLE = 2;
  function State(options) {
    this.schema = options["schema"] || DEFAULT_SCHEMA2;
    this.indent = Math.max(1, options["indent"] || 2);
    this.noArrayIndent = options["noArrayIndent"] || false;
    this.skipInvalid = options["skipInvalid"] || false;
    this.flowLevel = common2.isNothing(options["flowLevel"]) ? -1 : options["flowLevel"];
    this.styleMap = compileStyleMap(this.schema, options["styles"] || null);
    this.sortKeys = options["sortKeys"] || false;
    this.lineWidth = options["lineWidth"] || 80;
    this.noRefs = options["noRefs"] || false;
    this.noCompatMode = options["noCompatMode"] || false;
    this.condenseFlow = options["condenseFlow"] || false;
    this.quotingType = options["quotingType"] === '"' ? QUOTING_TYPE_DOUBLE : QUOTING_TYPE_SINGLE;
    this.forceQuotes = options["forceQuotes"] || false;
    this.replacer = typeof options["replacer"] === "function" ? options["replacer"] : null;
    this.implicitTypes = this.schema.compiledImplicit;
    this.explicitTypes = this.schema.compiledExplicit;
    this.tag = null;
    this.result = "";
    this.duplicates = [];
    this.usedDuplicates = null;
  }
  function indentString(string, spaces) {
    const ind = common2.repeat(" ", spaces);
    let position = 0;
    let result = "";
    const length = string.length;
    while (position < length) {
      let line;
      const next = string.indexOf("\n", position);
      if (next === -1) {
        line = string.slice(position);
        position = length;
      } else {
        line = string.slice(position, next + 1);
        position = next + 1;
      }
      if (line.length && line !== "\n") result += ind;
      result += line;
    }
    return result;
  }
  function generateNextLine(state, level) {
    return "\n" + common2.repeat(" ", state.indent * level);
  }
  function testImplicitResolving(state, str2) {
    for (let index = 0, length = state.implicitTypes.length; index < length; index += 1) {
      const type2 = state.implicitTypes[index];
      if (type2.resolve(str2)) {
        return true;
      }
    }
    return false;
  }
  function isWhitespace(c) {
    return c === CHAR_SPACE || c === CHAR_TAB;
  }
  function isPrintable(c) {
    return c >= 32 && c <= 126 || c >= 161 && c <= 55295 && c !== 8232 && c !== 8233 || c >= 57344 && c <= 65533 && c !== CHAR_BOM || c >= 65536 && c <= 1114111;
  }
  function isNsCharOrWhitespace(c) {
    return isPrintable(c) && c !== CHAR_BOM && // - b-char
    c !== CHAR_CARRIAGE_RETURN && c !== CHAR_LINE_FEED;
  }
  function isPlainSafe(c, prev, inblock) {
    const cIsNsCharOrWhitespace = isNsCharOrWhitespace(c);
    const cIsNsChar = cIsNsCharOrWhitespace && !isWhitespace(c);
    return (
      // ns-plain-safe
      (inblock ? cIsNsCharOrWhitespace : cIsNsCharOrWhitespace && // - c-flow-indicator
      c !== CHAR_COMMA && c !== CHAR_LEFT_SQUARE_BRACKET && c !== CHAR_RIGHT_SQUARE_BRACKET && c !== CHAR_LEFT_CURLY_BRACKET && c !== CHAR_RIGHT_CURLY_BRACKET) && // ns-plain-char
      c !== CHAR_SHARP && // false on '#'
      !(prev === CHAR_COLON && !cIsNsChar) || // false on ': '
      isNsCharOrWhitespace(prev) && !isWhitespace(prev) && c === CHAR_SHARP || // change to true on '[^ ]#'
      prev === CHAR_COLON && cIsNsChar
    );
  }
  function isPlainSafeFirst(c) {
    return isPrintable(c) && c !== CHAR_BOM && !isWhitespace(c) && // - s-white
    // - (c-indicator ::=
    // “-” | “?” | “:” | “,” | “[” | “]” | “{” | “}”
    c !== CHAR_MINUS && c !== CHAR_QUESTION && c !== CHAR_COLON && c !== CHAR_COMMA && c !== CHAR_LEFT_SQUARE_BRACKET && c !== CHAR_RIGHT_SQUARE_BRACKET && c !== CHAR_LEFT_CURLY_BRACKET && c !== CHAR_RIGHT_CURLY_BRACKET && // | “#” | “&” | “*” | “!” | “|” | “=” | “>” | “'” | “"”
    c !== CHAR_SHARP && c !== CHAR_AMPERSAND && c !== CHAR_ASTERISK && c !== CHAR_EXCLAMATION && c !== CHAR_VERTICAL_LINE && c !== CHAR_EQUALS && c !== CHAR_GREATER_THAN && c !== CHAR_SINGLE_QUOTE && c !== CHAR_DOUBLE_QUOTE && // | “%” | “@” | “`”)
    c !== CHAR_PERCENT && c !== CHAR_COMMERCIAL_AT && c !== CHAR_GRAVE_ACCENT;
  }
  function isPlainSafeLast(c) {
    return !isWhitespace(c) && c !== CHAR_COLON;
  }
  function codePointAt(string, pos) {
    const first = string.charCodeAt(pos);
    let second;
    if (first >= 55296 && first <= 56319 && pos + 1 < string.length) {
      second = string.charCodeAt(pos + 1);
      if (second >= 56320 && second <= 57343) {
        return (first - 55296) * 1024 + second - 56320 + 65536;
      }
    }
    return first;
  }
  function needIndentIndicator(string) {
    const leadingSpaceRe = /^\n* /;
    return leadingSpaceRe.test(string);
  }
  const STYLE_PLAIN = 1;
  const STYLE_SINGLE = 2;
  const STYLE_LITERAL = 3;
  const STYLE_FOLDED = 4;
  const STYLE_DOUBLE = 5;
  function chooseScalarStyle(string, singleLineOnly, indentPerLevel, lineWidth, testAmbiguousType, quotingType, forceQuotes, inblock) {
    let i;
    let char = 0;
    let prevChar = null;
    let hasLineBreak = false;
    let hasFoldableLine = false;
    const shouldTrackWidth = lineWidth !== -1;
    let previousLineBreak = -1;
    let plain = isPlainSafeFirst(codePointAt(string, 0)) && isPlainSafeLast(codePointAt(string, string.length - 1));
    if (singleLineOnly || forceQuotes) {
      for (i = 0; i < string.length; char >= 65536 ? i += 2 : i++) {
        char = codePointAt(string, i);
        if (!isPrintable(char)) {
          return STYLE_DOUBLE;
        }
        plain = plain && isPlainSafe(char, prevChar, inblock);
        prevChar = char;
      }
    } else {
      for (i = 0; i < string.length; char >= 65536 ? i += 2 : i++) {
        char = codePointAt(string, i);
        if (char === CHAR_LINE_FEED) {
          hasLineBreak = true;
          if (shouldTrackWidth) {
            hasFoldableLine = hasFoldableLine || // Foldable line = too long, and not more-indented.
            i - previousLineBreak - 1 > lineWidth && string[previousLineBreak + 1] !== " ";
            previousLineBreak = i;
          }
        } else if (!isPrintable(char)) {
          return STYLE_DOUBLE;
        }
        plain = plain && isPlainSafe(char, prevChar, inblock);
        prevChar = char;
      }
      hasFoldableLine = hasFoldableLine || shouldTrackWidth && (i - previousLineBreak - 1 > lineWidth && string[previousLineBreak + 1] !== " ");
    }
    if (!hasLineBreak && !hasFoldableLine) {
      if (plain && !forceQuotes && !testAmbiguousType(string)) {
        return STYLE_PLAIN;
      }
      return quotingType === QUOTING_TYPE_DOUBLE ? STYLE_DOUBLE : STYLE_SINGLE;
    }
    if (indentPerLevel > 9 && needIndentIndicator(string)) {
      return STYLE_DOUBLE;
    }
    if (!forceQuotes) {
      return hasFoldableLine ? STYLE_FOLDED : STYLE_LITERAL;
    }
    return quotingType === QUOTING_TYPE_DOUBLE ? STYLE_DOUBLE : STYLE_SINGLE;
  }
  function writeScalar(state, string, level, iskey, inblock) {
    state.dump = function() {
      if (string.length === 0) {
        return state.quotingType === QUOTING_TYPE_DOUBLE ? '""' : "''";
      }
      if (!state.noCompatMode) {
        if (DEPRECATED_BOOLEANS_SYNTAX.indexOf(string) !== -1 || DEPRECATED_BASE60_SYNTAX.test(string)) {
          return state.quotingType === QUOTING_TYPE_DOUBLE ? '"' + string + '"' : "'" + string + "'";
        }
      }
      const indent = state.indent * Math.max(1, level);
      const lineWidth = state.lineWidth === -1 ? -1 : Math.max(Math.min(state.lineWidth, 40), state.lineWidth - indent);
      const singleLineOnly = iskey || // No block styles in flow mode.
      state.flowLevel > -1 && level >= state.flowLevel;
      function testAmbiguity(string2) {
        return testImplicitResolving(state, string2);
      }
      switch (chooseScalarStyle(
        string,
        singleLineOnly,
        state.indent,
        lineWidth,
        testAmbiguity,
        state.quotingType,
        state.forceQuotes && !iskey,
        inblock
      )) {
        case STYLE_PLAIN:
          return string;
        case STYLE_SINGLE:
          return "'" + string.replace(/'/g, "''") + "'";
        case STYLE_LITERAL:
          return "|" + blockHeader(string, state.indent) + dropEndingNewline(indentString(string, indent));
        case STYLE_FOLDED:
          return ">" + blockHeader(string, state.indent) + dropEndingNewline(indentString(foldString(string, lineWidth), indent));
        case STYLE_DOUBLE:
          return '"' + escapeString(string) + '"';
        default:
          throw new YAMLException2("impossible error: invalid scalar style");
      }
    }();
  }
  function blockHeader(string, indentPerLevel) {
    const indentIndicator = needIndentIndicator(string) ? String(indentPerLevel) : "";
    const clip = string[string.length - 1] === "\n";
    const keep = clip && (string[string.length - 2] === "\n" || string === "\n");
    const chomp = keep ? "+" : clip ? "" : "-";
    return indentIndicator + chomp + "\n";
  }
  function dropEndingNewline(string) {
    return string[string.length - 1] === "\n" ? string.slice(0, -1) : string;
  }
  function foldString(string, width) {
    const lineRe = /(\n+)([^\n]*)/g;
    let result = function() {
      let nextLF = string.indexOf("\n");
      nextLF = nextLF !== -1 ? nextLF : string.length;
      lineRe.lastIndex = nextLF;
      return foldLine(string.slice(0, nextLF), width);
    }();
    let prevMoreIndented = string[0] === "\n" || string[0] === " ";
    let moreIndented;
    let match;
    while (match = lineRe.exec(string)) {
      const prefix = match[1];
      const line = match[2];
      moreIndented = line[0] === " ";
      result += prefix + (!prevMoreIndented && !moreIndented && line !== "" ? "\n" : "") + foldLine(line, width);
      prevMoreIndented = moreIndented;
    }
    return result;
  }
  function foldLine(line, width) {
    if (line === "" || line[0] === " ") return line;
    const breakRe = / [^ ]/g;
    let match;
    let start = 0;
    let end;
    let curr = 0;
    let next = 0;
    let result = "";
    while (match = breakRe.exec(line)) {
      next = match.index;
      if (next - start > width) {
        end = curr > start ? curr : next;
        result += "\n" + line.slice(start, end);
        start = end + 1;
      }
      curr = next;
    }
    result += "\n";
    if (line.length - start > width && curr > start) {
      result += line.slice(start, curr) + "\n" + line.slice(curr + 1);
    } else {
      result += line.slice(start);
    }
    return result.slice(1);
  }
  function escapeString(string) {
    let result = "";
    let char = 0;
    for (let i = 0; i < string.length; char >= 65536 ? i += 2 : i++) {
      char = codePointAt(string, i);
      const escapeSeq = ESCAPE_SEQUENCES[char];
      if (!escapeSeq && isPrintable(char)) {
        result += string[i];
        if (char >= 65536) result += string[i + 1];
      } else {
        result += escapeSeq || encodeHex(char);
      }
    }
    return result;
  }
  function writeFlowSequence(state, level, object) {
    let _result = "";
    const _tag = state.tag;
    for (let index = 0, length = object.length; index < length; index += 1) {
      let value = object[index];
      if (state.replacer) {
        value = state.replacer.call(object, String(index), value);
      }
      if (writeNode(state, level, value, false, false) || typeof value === "undefined" && writeNode(state, level, null, false, false)) {
        if (_result !== "") _result += "," + (!state.condenseFlow ? " " : "");
        _result += state.dump;
      }
    }
    state.tag = _tag;
    state.dump = "[" + _result + "]";
  }
  function writeBlockSequence(state, level, object, compact) {
    let _result = "";
    const _tag = state.tag;
    for (let index = 0, length = object.length; index < length; index += 1) {
      let value = object[index];
      if (state.replacer) {
        value = state.replacer.call(object, String(index), value);
      }
      if (writeNode(state, level + 1, value, true, true, false, true) || typeof value === "undefined" && writeNode(state, level + 1, null, true, true, false, true)) {
        if (!compact || _result !== "") {
          _result += generateNextLine(state, level);
        }
        if (state.dump && CHAR_LINE_FEED === state.dump.charCodeAt(0)) {
          _result += "-";
        } else {
          _result += "- ";
        }
        _result += state.dump;
      }
    }
    state.tag = _tag;
    state.dump = _result || "[]";
  }
  function writeFlowMapping(state, level, object) {
    let _result = "";
    const _tag = state.tag;
    const objectKeyList = Object.keys(object);
    for (let index = 0, length = objectKeyList.length; index < length; index += 1) {
      let pairBuffer = "";
      if (_result !== "") pairBuffer += ", ";
      if (state.condenseFlow) pairBuffer += '"';
      const objectKey = objectKeyList[index];
      let objectValue = object[objectKey];
      if (state.replacer) {
        objectValue = state.replacer.call(object, objectKey, objectValue);
      }
      if (!writeNode(state, level, objectKey, false, false)) {
        continue;
      }
      if (state.dump.length > 1024) pairBuffer += "? ";
      pairBuffer += state.dump + (state.condenseFlow ? '"' : "") + ":" + (state.condenseFlow ? "" : " ");
      if (!writeNode(state, level, objectValue, false, false)) {
        continue;
      }
      pairBuffer += state.dump;
      _result += pairBuffer;
    }
    state.tag = _tag;
    state.dump = "{" + _result + "}";
  }
  function writeBlockMapping(state, level, object, compact) {
    let _result = "";
    const _tag = state.tag;
    const objectKeyList = Object.keys(object);
    if (state.sortKeys === true) {
      objectKeyList.sort();
    } else if (typeof state.sortKeys === "function") {
      objectKeyList.sort(state.sortKeys);
    } else if (state.sortKeys) {
      throw new YAMLException2("sortKeys must be a boolean or a function");
    }
    for (let index = 0, length = objectKeyList.length; index < length; index += 1) {
      let pairBuffer = "";
      if (!compact || _result !== "") {
        pairBuffer += generateNextLine(state, level);
      }
      const objectKey = objectKeyList[index];
      let objectValue = object[objectKey];
      if (state.replacer) {
        objectValue = state.replacer.call(object, objectKey, objectValue);
      }
      if (!writeNode(state, level + 1, objectKey, true, true, true)) {
        continue;
      }
      const explicitPair = state.tag !== null && state.tag !== "?" || state.dump && state.dump.length > 1024;
      if (explicitPair) {
        if (state.dump && CHAR_LINE_FEED === state.dump.charCodeAt(0)) {
          pairBuffer += "?";
        } else {
          pairBuffer += "? ";
        }
      }
      pairBuffer += state.dump;
      if (explicitPair) {
        pairBuffer += generateNextLine(state, level);
      }
      if (!writeNode(state, level + 1, objectValue, true, explicitPair)) {
        continue;
      }
      if (state.dump && CHAR_LINE_FEED === state.dump.charCodeAt(0)) {
        pairBuffer += ":";
      } else {
        pairBuffer += ": ";
      }
      pairBuffer += state.dump;
      _result += pairBuffer;
    }
    state.tag = _tag;
    state.dump = _result || "{}";
  }
  function detectType(state, object, explicit) {
    const typeList = explicit ? state.explicitTypes : state.implicitTypes;
    for (let index = 0, length = typeList.length; index < length; index += 1) {
      const type2 = typeList[index];
      if ((type2.instanceOf || type2.predicate) && (!type2.instanceOf || typeof object === "object" && object instanceof type2.instanceOf) && (!type2.predicate || type2.predicate(object))) {
        if (explicit) {
          if (type2.multi && type2.representName) {
            state.tag = type2.representName(object);
          } else {
            state.tag = type2.tag;
          }
        } else {
          state.tag = "?";
        }
        if (type2.represent) {
          const style = state.styleMap[type2.tag] || type2.defaultStyle;
          let _result;
          if (_toString.call(type2.represent) === "[object Function]") {
            _result = type2.represent(object, style);
          } else if (_hasOwnProperty.call(type2.represent, style)) {
            _result = type2.represent[style](object, style);
          } else {
            throw new YAMLException2("!<" + type2.tag + '> tag resolver accepts not "' + style + '" style');
          }
          state.dump = _result;
        }
        return true;
      }
    }
    return false;
  }
  function writeNode(state, level, object, block, compact, iskey, isblockseq) {
    state.tag = null;
    state.dump = object;
    if (!detectType(state, object, false)) {
      detectType(state, object, true);
    }
    const type2 = _toString.call(state.dump);
    const inblock = block;
    if (block) {
      block = state.flowLevel < 0 || state.flowLevel > level;
    }
    const objectOrArray = type2 === "[object Object]" || type2 === "[object Array]";
    let duplicateIndex;
    let duplicate;
    if (objectOrArray) {
      duplicateIndex = state.duplicates.indexOf(object);
      duplicate = duplicateIndex !== -1;
    }
    if (state.tag !== null && state.tag !== "?" || duplicate || state.indent !== 2 && level > 0) {
      compact = false;
    }
    if (duplicate && state.usedDuplicates[duplicateIndex]) {
      state.dump = "*ref_" + duplicateIndex;
    } else {
      if (objectOrArray && duplicate && !state.usedDuplicates[duplicateIndex]) {
        state.usedDuplicates[duplicateIndex] = true;
      }
      if (type2 === "[object Object]") {
        if (block && Object.keys(state.dump).length !== 0) {
          writeBlockMapping(state, level, state.dump, compact);
          if (duplicate) {
            state.dump = "&ref_" + duplicateIndex + state.dump;
          }
        } else {
          writeFlowMapping(state, level, state.dump);
          if (duplicate) {
            state.dump = "&ref_" + duplicateIndex + " " + state.dump;
          }
        }
      } else if (type2 === "[object Array]") {
        if (block && state.dump.length !== 0) {
          if (state.noArrayIndent && !isblockseq && level > 0) {
            writeBlockSequence(state, level - 1, state.dump, compact);
          } else {
            writeBlockSequence(state, level, state.dump, compact);
          }
          if (duplicate) {
            state.dump = "&ref_" + duplicateIndex + state.dump;
          }
        } else {
          writeFlowSequence(state, level, state.dump);
          if (duplicate) {
            state.dump = "&ref_" + duplicateIndex + " " + state.dump;
          }
        }
      } else if (type2 === "[object String]") {
        if (state.tag !== "?") {
          writeScalar(state, state.dump, level, iskey, inblock);
        }
      } else if (type2 === "[object Undefined]") {
        return false;
      } else {
        if (state.skipInvalid) return false;
        throw new YAMLException2("unacceptable kind of an object to dump " + type2);
      }
      if (state.tag !== null && state.tag !== "?") {
        let tagStr = encodeURI(
          state.tag[0] === "!" ? state.tag.slice(1) : state.tag
        ).replace(/!/g, "%21");
        if (state.tag[0] === "!") {
          tagStr = "!" + tagStr;
        } else if (tagStr.slice(0, 18) === "tag:yaml.org,2002:") {
          tagStr = "!!" + tagStr.slice(18);
        } else {
          tagStr = "!<" + tagStr + ">";
        }
        state.dump = tagStr + " " + state.dump;
      }
    }
    return true;
  }
  function getDuplicateReferences(object, state) {
    const objects = [];
    const duplicatesIndexes = [];
    inspectNode(object, objects, duplicatesIndexes);
    const length = duplicatesIndexes.length;
    for (let index = 0; index < length; index += 1) {
      state.duplicates.push(objects[duplicatesIndexes[index]]);
    }
    state.usedDuplicates = new Array(length);
  }
  function inspectNode(object, objects, duplicatesIndexes) {
    if (object !== null && typeof object === "object") {
      const index = objects.indexOf(object);
      if (index !== -1) {
        if (duplicatesIndexes.indexOf(index) === -1) {
          duplicatesIndexes.push(index);
        }
      } else {
        objects.push(object);
        if (Array.isArray(object)) {
          for (let i = 0, length = object.length; i < length; i += 1) {
            inspectNode(object[i], objects, duplicatesIndexes);
          }
        } else {
          const objectKeyList = Object.keys(object);
          for (let i = 0, length = objectKeyList.length; i < length; i += 1) {
            inspectNode(object[objectKeyList[i]], objects, duplicatesIndexes);
          }
        }
      }
    }
  }
  function dump2(input, options) {
    options = options || {};
    const state = new State(options);
    if (!state.noRefs) getDuplicateReferences(input, state);
    let value = input;
    if (state.replacer) {
      value = state.replacer.call({ "": value }, "", value);
    }
    if (writeNode(state, 0, value, true, true)) return state.dump + "\n";
    return "";
  }
  dumper.dump = dump2;
  return dumper;
}
var hasRequiredJsYaml;
function requireJsYaml() {
  if (hasRequiredJsYaml) return jsYaml;
  hasRequiredJsYaml = 1;
  const loader2 = requireLoader();
  const dumper2 = requireDumper();
  function renamed(from, to) {
    return function() {
      throw new Error("Function yaml." + from + " is removed in js-yaml 4. Use yaml." + to + " instead, which is now safe by default.");
    };
  }
  jsYaml.Type = requireType();
  jsYaml.Schema = requireSchema();
  jsYaml.FAILSAFE_SCHEMA = requireFailsafe();
  jsYaml.JSON_SCHEMA = requireJson();
  jsYaml.CORE_SCHEMA = requireCore();
  jsYaml.DEFAULT_SCHEMA = require_default();
  jsYaml.load = loader2.load;
  jsYaml.loadAll = loader2.loadAll;
  jsYaml.dump = dumper2.dump;
  jsYaml.YAMLException = requireException();
  jsYaml.types = {
    binary: requireBinary(),
    float: requireFloat(),
    map: requireMap(),
    null: require_null(),
    pairs: requirePairs(),
    set: requireSet(),
    timestamp: requireTimestamp(),
    bool: requireBool(),
    int: requireInt(),
    merge: requireMerge(),
    omap: requireOmap(),
    seq: requireSeq(),
    str: requireStr()
  };
  jsYaml.safeLoad = renamed("safeLoad", "load");
  jsYaml.safeLoadAll = renamed("safeLoadAll", "loadAll");
  jsYaml.safeDump = renamed("safeDump", "dump");
  return jsYaml;
}
var jsYamlExports = requireJsYaml();
var yaml = /* @__PURE__ */ getDefaultExportFromCjs(jsYamlExports);
var {
  Type,
  Schema,
  FAILSAFE_SCHEMA,
  JSON_SCHEMA,
  CORE_SCHEMA,
  DEFAULT_SCHEMA,
  load,
  loadAll,
  dump,
  YAMLException,
  types,
  safeLoad,
  safeLoadAll,
  safeDump
} = yaml;

// src/main/tls-fingerprint.ts
var TLS_FINGERPRINTS = ["chrome", "firefox", "safari", "ios", "android", "edge", "360", "qq", "random", "randomized"];
function normalizeTlsFingerprint(v) {
  const s = String(v ?? "").trim().toLowerCase();
  return TLS_FINGERPRINTS.includes(s) ? s : "";
}

// src/main/hosts.ts
function parseHostLine(line) {
  const t = (line || "").trim();
  if (!t || t.startsWith("#")) return null;
  const i = t.indexOf("=");
  if (i < 0) return null;
  const domain = t.slice(0, i).trim();
  const value = t.slice(i + 1).trim();
  if (!domain || !value) return null;
  if (/^server:/i.test(value)) return { domain, server: value.slice(7).trim() };
  return { domain, ip: value };
}
function parseHosts(lines) {
  const out = [];
  for (const l of lines || []) {
    const e = parseHostLine(l);
    if (e) out.push(e);
  }
  return out;
}
function toMihomoHosts(entries) {
  const hosts = {};
  const skipped = [];
  for (const e of entries) {
    if (e.ip) hosts[e.domain] = e.ip;
    else if (e.server) skipped.push(e.domain + "=server:" + e.server);
  }
  return { hosts, skipped };
}

// src/main/module.ts
function parseModuleMeta(content) {
  let name = "", desc = "", args = "", argsDesc = "";
  for (const line of String(content || "").split("\n")) {
    const t = line.trim();
    if (t.startsWith("#!name=")) name = t.slice(7).trim();
    else if (t.startsWith("#!desc=")) desc = t.slice(7).trim();
    else if (t.startsWith("#!arguments=")) args = t.slice(12).trim();
    else if (t.startsWith("#!arguments-desc=")) argsDesc = t.slice(17).trim();
  }
  return { name, desc, args, argsDesc };
}
function parseModuleArguments(spec) {
  const out = {};
  const s = String(spec || "").trim();
  if (!s) return out;
  const re = /(?:^|,)\s*([^:,=]+?)\s*:\s*([^,]*)/g;
  let m;
  while (m = re.exec(s)) {
    const k = m[1].trim();
    if (k) out[k] = m[2].trim();
  }
  return out;
}
function applyModuleArguments(content, args = {}) {
  const out = [];
  for (const raw of String(content || "").split("\n")) {
    if (!raw.includes("{{{")) {
      out.push(raw);
      continue;
    }
    let line = raw;
    for (const [k, v] of Object.entries(args || {})) {
      const re = new RegExp("\\{\\{\\{\\s*" + k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\s*\\}\\}\\}", "g");
      line = line.replace(re, () => String(v ?? ""));
    }
    if (/\{\{\{[^}]*\}\}\}/.test(line)) continue;
    out.push(line);
  }
  return out.join("\n");
}
function splitSections(content) {
  const out = {};
  let cur = "";
  for (const line of String(content || "").split("\n")) {
    const t = line.trim();
    const m = /^\[([^\]]+)\]\s*$/.exec(t);
    if (m) {
      cur = m[1].trim().toLowerCase();
      out[cur] = out[cur] || [];
      continue;
    }
    if (!cur || !t || t.startsWith("#") || t.startsWith("//")) continue;
    out[cur].push(t);
  }
  return out;
}
function parseModule(content, overrideArgs) {
  const meta = parseModuleMeta(content);
  const defaults = parseModuleArguments(meta.args);
  const userArgs = overrideArgs || {};
  const args = { ...defaults };
  for (const [k, v] of Object.entries(userArgs)) if (v !== void 0 && v !== null) args[k] = String(v);
  const effective = applyModuleArguments(content, args);
  const secs = splitSections(effective);
  const mitm = secs["mitm"] || [];
  let mitmEnable = false;
  let mitmAppend = false;
  let mitmCaP12 = "";
  let mitmCaPassphrase = "";
  const mitmHostnames = [];
  for (const l of mitm) {
    const i = l.indexOf("=");
    if (i < 0) continue;
    const k = l.slice(0, i).trim().toLowerCase();
    const v = l.slice(i + 1).trim();
    if (k === "enable") mitmEnable = /true/i.test(v);
    if (k === "ca-p12") mitmCaP12 = v;
    if (k === "ca-passphrase") mitmCaPassphrase = v;
    if (k === "hostname") {
      if (/%APPEND%/i.test(v)) mitmAppend = true;
      const list = v.replace(/%APPEND%/ig, "").split(",").map((s) => s.trim()).filter(Boolean);
      mitmHostnames.push(...list);
    }
  }
  const parseList = (k) => (secs[k] || []).filter((l) => l.trim());
  const scripts = (secs["script"] || []).filter((l) => l.includes("script-path="));
  return {
    name: meta.name || "\u672A\u547D\u540D\u6A21\u5757",
    desc: meta.desc || "",
    mitmHostnames,
    mitmAppend,
    mitmEnable,
    mitmCaP12,
    mitmCaPassphrase,
    rules: parseList("rule"),
    urlRewrites: parseList("url rewrite"),
    headerRewrites: parseList("header rewrite"),
    bodyRewrites: parseList("body rewrite"),
    mapLocals: parseList("map local"),
    scripts,
    hosts: parseList("host"),
    arguments: args
  };
}
function parsedOf(m) {
  return parseModule(m.content, m.args);
}
function moduleRules(mods) {
  const out = [];
  for (const m of (mods || []).filter((x) => x.enabled)) {
    out.push(...parsedOf(m).rules);
  }
  return out;
}
function moduleHosts(mods) {
  const out = [];
  for (const m of (mods || []).filter((x) => x.enabled)) {
    out.push(...parsedOf(m).hosts);
  }
  return out;
}

// src/main/ruletypes.ts
var NATIVE_RULE_TYPES = [
  "DOMAIN",
  "DOMAIN-SUFFIX",
  "DOMAIN-KEYWORD",
  "DOMAIN-WILDCARD",
  "DOMAIN-REGEX",
  "GEOSITE",
  "GEOIP",
  "IP-CIDR",
  "IP-CIDR6",
  "IP-ASN",
  "DST-PORT",
  "SRC-PORT",
  "AND",
  "OR",
  "NOT",
  "PROCESS-NAME",
  "PROCESS-PATH",
  "IN-TYPE",
  "RULE-SET",
  "MATCH",
  "NETWORK"
];
var CONTENT_TYPE_POLICIES = ["REJECT-IMG", "REJECT-VIDEO", "REJECT-TINYGIF"];
var REQUEST_PHASE_POLICIES = ["REJECT-DICT", "REJECT-ARRAY", "REJECT-200", "REJECT-NO-DROP"];
var MITM_REJECT_POLICIES = [...CONTENT_TYPE_POLICIES, ...REQUEST_PHASE_POLICIES];
var MITM_MATCHABLE_TYPES = ["DOMAIN", "DOMAIN-SUFFIX", "DOMAIN-KEYWORD", "DOMAIN-WILDCARD", "DOMAIN-REGEX"];
var REJECT_TARGETS = /* @__PURE__ */ new Set(["REJECT", "REJECT-DROP", "REJECT-200", "REJECT-NO-DROP"]);
function splitRuleArgs(line) {
  const s = String(line || "").trim();
  const out = [];
  let depth = 0;
  let cur = "";
  for (const ch of s) {
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    if (ch === "," && depth === 0) {
      out.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  out.push(cur.trim());
  return out;
}
function parseRuleLine(line) {
  const raw = String(line || "").trim();
  if (!raw || raw.startsWith("#") || raw.startsWith("//") || raw.startsWith(";")) return null;
  const args = splitRuleArgs(raw);
  const typeRaw = (args[0] || "").toUpperCase();
  const type2 = typeRaw === "FINAL" ? "MATCH" : typeRaw;
  if (!type2) return null;
  if (type2 === "MATCH") {
    if (args.length < 2 || !args[1]) return null;
    return { type: type2, payload: "", target: args[1] };
  }
  if (type2 === "AND" || type2 === "OR" || type2 === "NOT") {
    if (args.length < 3 || !args[1] || !args[2]) return null;
    return { type: type2, payload: args[1], target: args[2] };
  }
  if (args.length < 3 || !args[1] || !args[2]) return null;
  return { type: type2, payload: args[1], target: args[2] };
}
function looksLikeRegex(p) {
  return p.length > 0;
}
function tryRegExp(pattern, flags = "i") {
  try {
    return new RegExp(pattern, flags);
  } catch {
    return null;
  }
}
function wildcardToRegExp(pattern) {
  const p = String(pattern || "").trim();
  if (!p) return null;
  const body = p.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  return tryRegExp("^" + body + "$", "i");
}
function analyzeRule(line) {
  const raw = String(line || "").trim();
  const parsed = parseRuleLine(raw);
  if (!parsed) return { line: raw, kind: "invalid", reason: "\u65E0\u6CD5\u89E3\u6790\uFF1A\u9700\u8981\u300C\u7C7B\u578B,\u5185\u5BB9,\u7B56\u7565\u300D\u683C\u5F0F" };
  const { type: type2, payload, target } = parsed;
  if (type2 === "PROTOCOL") {
    return { line: raw, kind: "invalid", reason: "PROTOCOL \u4E0D\u80FD\u5355\u72EC\u4F7F\u7528\uFF0C\u53EA\u80FD\u5D4C\u5957\u5728 AND/OR/NOT \u91CC\uFF08\u5982 AND,((PROTOCOL,UDP),(DST-PORT,443)),REJECT\uFF09" };
  }
  if (type2 === "USER-AGENT" || type2 === "URL-REGEX") {
    if (!REJECT_TARGETS.has(target)) {
      return { line: raw, kind: "invalid", reason: `${type2} \u89C4\u5219 mihomo \u4E0D\u652F\u6301\uFF0CMITM \u7B49\u6548\u8DEF\u5F84\u76EE\u524D\u53EA\u652F\u6301 REJECT \u76EE\u6807\uFF08\u5F53\u524D\u76EE\u6807\uFF1A${target}\uFF09` };
    }
    if (!looksLikeRegex(payload)) return { line: raw, kind: "invalid", reason: `${type2} \u89C4\u5219\u7F3A\u5C11\u5339\u914D\u5185\u5BB9` };
    if (type2 === "URL-REGEX" && !tryRegExp(payload)) return { line: raw, kind: "invalid", reason: `URL-REGEX \u6B63\u5219\u975E\u6CD5\uFF1A${payload}` };
    return {
      line: raw,
      kind: "mitm",
      mitmRule: { id: "", kind: type2 === "USER-AGENT" ? "user-agent" : "url-regex", matchType: type2, pattern: payload, policy: target, source: raw }
    };
  }
  if (MITM_REJECT_POLICIES.includes(target)) {
    if (!MITM_MATCHABLE_TYPES.includes(type2)) {
      return { line: raw, kind: "invalid", reason: `\u7B56\u7565 ${target} \u8D70 MITM \u5C42\u6309 Content-Type \u5904\u7406\uFF0C\u4EC5\u652F\u6301 ${MITM_MATCHABLE_TYPES.join("/")} \u5339\u914D\u7C7B\u578B\uFF08\u5F53\u524D\uFF1A${type2}\uFF09` };
    }
    if (!payload) return { line: raw, kind: "invalid", reason: `\u89C4\u5219\u7F3A\u5C11\u5339\u914D\u5185\u5BB9` };
    if (type2 === "DOMAIN-REGEX" && !tryRegExp(payload)) return { line: raw, kind: "invalid", reason: `DOMAIN-REGEX \u6B63\u5219\u975E\u6CD5\uFF1A${payload}` };
    return {
      line: raw,
      kind: "mitm",
      mitmRule: { id: "", kind: "reject-type", matchType: type2, pattern: payload, policy: target, source: raw }
    };
  }
  if (NATIVE_RULE_TYPES.includes(type2)) {
    if (type2 === "MATCH") return { line: raw, kind: "native" };
    if (type2 === "AND" || type2 === "OR" || type2 === "NOT") {
      if (!/^\(.*\)$/.test(payload)) return { line: raw, kind: "invalid", reason: `${type2} \u89C4\u5219\u7684\u5B50\u89C4\u5219\u9700\u5199\u6210 ((\u7C7B\u578B,\u5185\u5BB9),(\u7C7B\u578B,\u5185\u5BB9)) \u5F62\u5F0F` };
    }
    if (type2 === "DOMAIN-WILDCARD" && !wildcardToRegExp(payload)) return { line: raw, kind: "invalid", reason: "DOMAIN-WILDCARD \u7F3A\u5C11\u901A\u914D\u5185\u5BB9" };
    if (type2 === "DOMAIN-REGEX" && !tryRegExp(payload)) return { line: raw, kind: "invalid", reason: `DOMAIN-REGEX \u6B63\u5219\u975E\u6CD5\uFF1A${payload}` };
    return { line: raw, kind: "native" };
  }
  return { line: raw, kind: "invalid", reason: `mihomo \u4E0D\u652F\u6301\u89C4\u5219\u7C7B\u578B ${type2}` };
}
function splitRulesForMihomo(rules) {
  const native = [];
  const mitm = [];
  const invalid = [];
  const seen = /* @__PURE__ */ new Set();
  for (const r of rules || []) {
    const raw = String(r || "").trim();
    if (!raw) continue;
    if (seen.has(raw)) continue;
    seen.add(raw);
    const a = analyzeRule(raw);
    if (a.kind === "native") {
      native.push(raw.replace(/^FINAL\s*,/i, "MATCH,"));
    } else if (a.kind === "mitm" && a.mitmRule) {
      const mr = { ...a.mitmRule, id: "mitm-" + mitm.length + "-" + a.mitmRule.kind };
      mitm.push(mr);
    } else {
      invalid.push({ line: raw, reason: a.reason || "\u4E0D\u652F\u6301\u7684\u89C4\u5219" });
    }
  }
  return { native, mitm, invalid };
}
var TINY_GIF = Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64");
var BLANK_MP4 = Buffer.from("00000018667479706d703432000000006d70343269736f6d", "hex");

// src/main/dns-advanced.ts
var ok = (value) => ({ ok: true, value });
var err = (error) => ({ ok: false, error });
var POLICY_MAX_KEYS = 200;
var POLICY_MAX_SERVERS = 16;
var FAKE_FILTER_MAX = 500;
var FALLBACK_IPCIDR_MAX = 100;
var INVALID_CHARS = /[\s,|<>"'\\]/;
var CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
function isIPv4(raw) {
  const s = String(raw || "");
  const parts = s.split(".");
  if (parts.length !== 4) return false;
  return parts.every((p) => /^\d{1,3}$/.test(p) && (p === "0" || !p.startsWith("0")) && Number(p) <= 255);
}
function isIPv6(raw) {
  const s = String(raw || "");
  if (!s || !s.includes(":") || !/^[0-9a-fA-F:.]+$/.test(s)) return false;
  const parseGroups = (part, allowV4Tail) => {
    if (!part) return 0;
    const pieces = part.split(":");
    let count = 0;
    for (let i = 0; i < pieces.length; i++) {
      const p = pieces[i];
      if (!p) return null;
      if (p.includes(".")) {
        if (!allowV4Tail || i !== pieces.length - 1 || !isIPv4(p)) return null;
        count += 2;
      } else if (/^[0-9a-fA-F]{1,4}$/.test(p)) {
        count += 1;
      } else return null;
    }
    return count;
  };
  const halves = s.split("::");
  if (halves.length > 2) return false;
  if (halves.length === 2) {
    const left = parseGroups(halves[0], false);
    const right = parseGroups(halves[1], true);
    return left != null && right != null && left + right < 8;
  }
  return parseGroups(s, true) === 8;
}
function normalizeHostname(raw) {
  const s = String(raw || "").toLowerCase().replace(/\.$/, "");
  if (!s || s.length > 253) return null;
  const labels = s.split(".");
  if (labels.some((l) => !l || l.length > 63 || !/^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/.test(l))) return null;
  return s;
}
function parsePort(raw) {
  if (!/^\d{1,5}$/.test(raw)) return null;
  const n = Number(raw);
  return n >= 1 && n <= 65535 ? n : null;
}
function validateDnsServer(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return err("DNS \u5730\u5740\u4E0D\u80FD\u4E3A\u7A7A");
  if (s.length > 512) return err("DNS \u5730\u5740\u8FC7\u957F");
  if (CONTROL_CHARS.test(s) || INVALID_CHARS.test(s) || s.includes("@")) return err("DNS \u5730\u5740\u5305\u542B\u975E\u6CD5\u5B57\u7B26");
  if (s.toLowerCase() === "system") return ok("system");
  const firstHash = s.indexOf("#");
  if (firstHash >= 0 && (firstHash === s.length - 1 || s.indexOf("#", firstHash + 1) >= 0)) return err("DNS \u5730\u5740\u5305\u542B\u975E\u6CD5\u5B57\u7B26");
  const schemeMatch = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/(.*)$/.exec(s);
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    const rest = schemeMatch[2];
    if (!["udp", "tcp", "tls", "quic", "h3", "http", "https", "dhcp"].includes(scheme)) {
      return err(`\u4E0D\u652F\u6301\u7684 DNS \u534F\u8BAE\uFF1A${scheme}`);
    }
    if (scheme === "dhcp") {
      const iface = rest.split("#")[0];
      if (!iface || !/^[A-Za-z0-9_.:-]{1,32}$/.test(iface)) return err("DHCP \u7F51\u5361\u540D\u79F0\u683C\u5F0F\u65E0\u6548");
      return ok("dhcp://" + iface);
    }
    try {
      const u = new URL(s);
      if (!u.hostname) return err("DNS \u5730\u5740\u683C\u5F0F\u65E0\u6548");
    } catch {
      return err("DNS \u5730\u5740\u683C\u5F0F\u65E0\u6548");
    }
    return ok(scheme + "://" + rest);
  }
  let base = s;
  let suffix = "";
  const hashAt = s.indexOf("#");
  if (hashAt >= 0) {
    base = s.slice(0, hashAt);
    suffix = s.slice(hashAt + 1);
    if (!suffix || suffix.includes("#") || suffix.length > 80) return err("DNS \u5730\u5740\u683C\u5F0F\u65E0\u6548");
  }
  if (!base) return err("DNS \u5730\u5740\u683C\u5F0F\u65E0\u6548");
  const bracket = /^\[([0-9a-fA-F:.]+)\](?::([^:]+))?$/.exec(base);
  if (bracket) {
    if (!isIPv6(bracket[1])) return err("DNS \u5730\u5740\u683C\u5F0F\u65E0\u6548");
    if (bracket[2] !== void 0 && parsePort(bracket[2]) == null) return err("DNS \u7AEF\u53E3\u65E0\u6548");
    return ok(`[${bracket[1]}]${bracket[2] ? ":" + bracket[2] : ""}${suffix ? "#" + suffix : ""}`);
  }
  if (isIPv6(base)) return ok(base + (suffix ? "#" + suffix : ""));
  if (base.includes("[") || base.includes("]")) return err("DNS \u5730\u5740\u683C\u5F0F\u65E0\u6548");
  const parts = base.split(":");
  if (parts.length > 2) return err("DNS \u5730\u5740\u683C\u5F0F\u65E0\u6548");
  const host = parts[0];
  let hostNorm = "";
  if (isIPv4(host)) hostNorm = host;
  else {
    const hn = normalizeHostname(host);
    if (!hn) return err("DNS \u5730\u5740\u683C\u5F0F\u65E0\u6548");
    hostNorm = hn;
  }
  let portPart = "";
  if (parts.length === 2) {
    const port = parsePort(parts[1]);
    if (port == null) return err("DNS \u7AEF\u53E3\u65E0\u6548");
    portPart = ":" + port;
  }
  return ok(hostNorm + portPart + (suffix ? "#" + suffix : ""));
}
function validateDnsMatcher(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return err("\u5339\u914D\u89C4\u5219\u4E0D\u80FD\u4E3A\u7A7A");
  if (s.length > 253) return err("\u5339\u914D\u89C4\u5219\u8FC7\u957F");
  if (CONTROL_CHARS.test(s) || INVALID_CHARS.test(s)) return err("\u5339\u914D\u89C4\u5219\u5305\u542B\u975E\u6CD5\u5B57\u7B26");
  const low = s.toLowerCase().replace(/\.$/, "");
  const special = /^(geosite|rule-set|domain):(.*)$/.exec(low);
  if (special) {
    const kind = special[1];
    const name = special[2];
    if (!name) return err("\u5339\u914D\u89C4\u5219\u683C\u5F0F\u65E0\u6548");
    if (kind === "domain") {
      const hn = name.includes("*") ? null : normalizeHostname(name);
      if (!hn) return err("\u5339\u914D\u89C4\u5219\u683C\u5F0F\u65E0\u6548");
      return ok("domain:" + hn);
    }
    if (!/^[a-z0-9](?:[a-z0-9_.-]{0,62}[a-z0-9])?$/.test(name) || name.includes("..")) return err("\u5339\u914D\u89C4\u5219\u683C\u5F0F\u65E0\u6548");
    return ok(kind + ":" + name);
  }
  const plus = low.startsWith("+.");
  const body = plus ? low.slice(2) : low;
  if (!body) return err("\u5339\u914D\u89C4\u5219\u683C\u5F0F\u65E0\u6548");
  const labels = body.split(".");
  if (labels.length > 20) return err("\u5339\u914D\u89C4\u5219\u683C\u5F0F\u65E0\u6548");
  for (const label of labels) {
    if (!label) return err("\u5339\u914D\u89C4\u5219\u683C\u5F0F\u65E0\u6548");
    if (label === "*") continue;
    if (!/^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/.test(label)) return err(`\u57DF\u540D\u6807\u7B7E\u300C${label}\u300D\u683C\u5F0F\u65E0\u6548`);
  }
  if (labels.length === 1 && labels[0] === "*") return err("\u5339\u914D\u89C4\u5219\u683C\u5F0F\u65E0\u6548");
  return ok((plus ? "+." : "") + labels.join("."));
}
function isCidr(raw) {
  const s = String(raw ?? "").trim();
  if (!s || s.length > 80 || CONTROL_CHARS.test(s) || INVALID_CHARS.test(s)) return err("CIDR \u683C\u5F0F\u65E0\u6548");
  const parts = s.split("/");
  if (parts.length !== 2) return err("CIDR \u683C\u5F0F\u65E0\u6548\uFF08\u793A\u4F8B 240.0.0.0/4\uFF09");
  const [addr, prefixStr] = parts;
  if (!/^\d{1,3}$/.test(prefixStr)) return err("CIDR \u524D\u7F00\u65E0\u6548");
  const prefix = Number(prefixStr);
  if (isIPv4(addr)) {
    if (prefix > 32) return err("CIDR \u524D\u7F00\u65E0\u6548");
    return ok(addr + "/" + prefix);
  }
  if (isIPv6(addr)) {
    if (prefix > 128) return err("CIDR \u524D\u7F00\u65E0\u6548");
    return ok(addr + "/" + prefix);
  }
  return err("CIDR \u683C\u5F0F\u65E0\u6548\uFF08\u793A\u4F8B 240.0.0.0/4\uFF09");
}
function validateFakeIpRange(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return err("fake-ip \u5730\u5740\u6BB5\u4E0D\u80FD\u4E3A\u7A7A");
  const r = isCidr(s);
  if (!r.ok) return err("fake-ip \u5730\u5740\u6BB5\u683C\u5F0F\u65E0\u6548\uFF08\u793A\u4F8B 198.18.0.1/16\uFF09");
  return r;
}
function splitListInput(input) {
  if (input == null) return [];
  if (Array.isArray(input)) return input.map((x) => String(x ?? "").trim()).filter(Boolean);
  if (typeof input === "string") return input.split(/[,\n，|]/).map((x) => x.trim()).filter(Boolean);
  return null;
}
function normalizeNameserverPolicy(input) {
  if (input == null) return ok({});
  if (typeof input !== "object" || Array.isArray(input)) return err("\u57DF\u540D\u7B56\u7565\u683C\u5F0F\u65E0\u6548");
  const entries = Object.entries(input);
  if (entries.length > POLICY_MAX_KEYS) return err(`\u57DF\u540D\u7B56\u7565\u6700\u591A ${POLICY_MAX_KEYS} \u6761`);
  const out = {};
  for (const [rawKey, rawVal] of entries) {
    const keyRes = validateDnsMatcher(rawKey);
    if (!keyRes.ok) return err(`\u57DF\u540D\u7B56\u7565\u300C${String(rawKey).slice(0, 60)}\u300D\uFF1A${keyRes.error}`);
    const key = keyRes.value;
    const servers = splitListInput(rawVal);
    if (!servers || !servers.length) return err(`\u57DF\u540D\u7B56\u7565\u300C${key}\u300D\uFF1A\u81F3\u5C11\u586B\u5199\u4E00\u4E2A DNS \u5730\u5740`);
    if (servers.length > POLICY_MAX_SERVERS) return err(`\u57DF\u540D\u7B56\u7565\u300C${key}\u300D\u6700\u591A ${POLICY_MAX_SERVERS} \u4E2A DNS \u5730\u5740`);
    const list = out[key] || [];
    for (const rawServer of servers) {
      const sRes = validateDnsServer(rawServer);
      if (!sRes.ok) return err(`\u57DF\u540D\u7B56\u7565\u300C${key}\u300D\uFF1A${sRes.error}`);
      if (!list.includes(sRes.value)) list.push(sRes.value);
    }
    if (list.length > POLICY_MAX_SERVERS) return err(`\u57DF\u540D\u7B56\u7565\u300C${key}\u300D\u6700\u591A ${POLICY_MAX_SERVERS} \u4E2A DNS \u5730\u5740`);
    out[key] = list;
  }
  return ok(out);
}
function normalizeFakeIpFilter(input) {
  const list = splitListInput(input);
  if (!list) return err("fake-ip \u8FC7\u6EE4\u5217\u8868\u683C\u5F0F\u65E0\u6548");
  if (list.length > FAKE_FILTER_MAX) return err(`fake-ip \u8FC7\u6EE4\u5217\u8868\u6700\u591A ${FAKE_FILTER_MAX} \u6761`);
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const r = validateDnsMatcher(list[i]);
    if (!r.ok) return err(`fake-ip \u8FC7\u6EE4\u89C4\u5219\u7B2C ${i + 1} \u6761\uFF1A${r.error}`);
    if (!out.includes(r.value)) out.push(r.value);
  }
  return ok(out);
}
function normalizeFallbackIpcidr(input) {
  const list = splitListInput(input);
  if (!list) return err("\u56DE\u9000 IP \u6BB5\u5217\u8868\u683C\u5F0F\u65E0\u6548");
  if (list.length > FALLBACK_IPCIDR_MAX) return err(`\u56DE\u9000 IP \u6BB5\u6700\u591A ${FALLBACK_IPCIDR_MAX} \u6761`);
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const r = isCidr(list[i]);
    if (!r.ok) return err(`\u56DE\u9000 IP \u6BB5\u7B2C ${i + 1} \u6761\uFF1A${r.error}`);
    if (!out.includes(r.value)) out.push(r.value);
  }
  return ok(out);
}

// src/main/subscription.ts
var import_electron2 = require("electron");
var import_node_fs4 = __toESM(require("node:fs"));
var import_node_path5 = __toESM(require("node:path"));
var import_node_vm = __toESM(require("node:vm"));
var import_node_http = __toESM(require("node:http"));
var import_node_https = __toESM(require("node:https"));
var import_node_tls = __toESM(require("node:tls"));
var import_node_net = __toESM(require("node:net"));

// src/main/rule-provider.ts
var import_node_path4 = __toESM(require("node:path"));
var RULESET_MAX_BYTES = 4 * 1024 * 1024;
var RULESET_MAX_ENTRIES = 2e5;
function ruleSetDir(userData) {
  return import_node_path4.default.join(userData, "ruleset");
}
function ruleSetPath(userData, name) {
  return import_node_path4.default.join(ruleSetDir(userData), name + ".yaml");
}
function extractRuleProviderEntries(text) {
  const src = String(text || "").replace(/^\uFEFF/, "");
  if (!src.trim()) throw new Error("\u89C4\u5219\u96C6\u5185\u5BB9\u4E3A\u7A7A");
  if (src.includes("\0")) throw new Error("\u89C4\u5219\u96C6\u5305\u542B\u4E8C\u8FDB\u5236\u5185\u5BB9");
  let doc;
  try {
    doc = yaml.load(src);
  } catch (e) {
    throw new Error("\u4E0D\u662F\u6709\u6548\u7684 YAML\uFF1A" + String(e && e.message || e));
  }
  let list;
  if (Array.isArray(doc)) list = doc;
  else if (doc && typeof doc === "object" && Array.isArray(doc.payload)) list = doc.payload;
  else throw new Error("\u7F3A\u5C11 payload \u5217\u8868");
  if (list.length > RULESET_MAX_ENTRIES) throw new Error("\u89C4\u5219\u6761\u76EE\u6570\u91CF\u8D85\u8FC7\u4E0A\u9650 " + RULESET_MAX_ENTRIES);
  const out = [];
  for (const item of list) {
    if (typeof item !== "string") throw new Error("\u89C4\u5219\u6761\u76EE\u5FC5\u987B\u662F\u5B57\u7B26\u4E32");
    const s = item.trim();
    if (!s || s.startsWith("#")) continue;
    if (/[\u0000-\u001f]/.test(s)) throw new Error("\u89C4\u5219\u6761\u76EE\u5305\u542B\u63A7\u5236\u5B57\u7B26");
    out.push(s);
  }
  if (!out.length) throw new Error("\u89C4\u5219\u96C6\u6761\u76EE\u4E3A\u7A7A");
  return out;
}

// src/main/share-protocols.ts
var PROTO_URI_RE = /^(vmess|vless|ss|ssr|trojan|hysteria2?|hy2?|tuic|anytls|snell|socks5h?|socks|https?|wireguard|awg|amneziawg|ssh|mieru):\/\//im;
function b64DecodeLoose(s) {
  let x = String(s || "").replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
  while (x.length % 4) x += "=";
  return Buffer.from(x, "base64").toString("utf-8");
}
function b64uDecode(s) {
  return b64DecodeLoose(s);
}
function safeDecodeText(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
function boolParam(q, ...keys) {
  for (const k of keys) {
    const v = q.get(k);
    if (v === "1" || v === "true" || v === "yes") return true;
  }
  return false;
}
function mbpsNum(v) {
  const m = String(v ?? "").trim().match(/^(\d+(?:\.\d+)?)/);
  return m && Number(m[1]) > 0 ? m[1] : "";
}
function splitAlpn(v) {
  if (!v) return void 0;
  const arr = v.split(",").map((s) => s.trim()).filter(Boolean);
  return arr.length ? arr : void 0;
}
var WG_B64_32 = /^[A-Za-z0-9+/=_-]{43,44}$/;
function wgNormKey(raw) {
  let k = String(raw || "").trim();
  try {
    k = decodeURIComponent(k);
  } catch {
  }
  k = k.replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
  while (k.length % 4) k += "=";
  return k;
}
function wgKeyOk(raw) {
  const k = wgNormKey(raw);
  if (!WG_B64_32.test(k)) return false;
  try {
    return Buffer.from(k, "base64").length === 32;
  } catch {
    return false;
  }
}
function wgPairList(q) {
  const out = {};
  for (const seg of String(q || "").split("&")) {
    if (!seg) continue;
    const i = seg.indexOf("=");
    const rawK = i >= 0 ? seg.slice(0, i) : seg;
    let v = i >= 0 ? seg.slice(i + 1) : "";
    try {
      v = decodeURIComponent(v);
    } catch {
    }
    let k = rawK;
    try {
      k = decodeURIComponent(rawK);
    } catch {
    }
    if (k) out[k.toLowerCase()] = v;
  }
  return out;
}
function wgIpVersion(addr) {
  const a = String(addr || "").trim().replace(/^\[|\]$/g, "").split("/")[0];
  if (!a) return 0;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(a)) return a.split(".").every((x) => Number(x) >= 0 && Number(x) <= 255) ? 4 : 0;
  if (a.includes(":")) return 6;
  return 0;
}
function wgCidr(addr) {
  const a = String(addr || "").trim();
  if (!a) return "";
  const bare = a.replace(/^\[|\]$/g, "");
  if (bare.includes("/")) return bare;
  return bare + (wgIpVersion(bare) === 6 ? "/128" : "/32");
}
function parseWireguardUri(uri) {
  const m = String(uri || "").trim().match(/^(wireguard|awg|amneziawg):\/\//i);
  if (!m) return null;
  const scheme = m[1].toLowerCase();
  let rest = String(uri).trim().slice(m[0].length);
  let name = "";
  const hi = rest.indexOf("#");
  if (hi >= 0) {
    name = rest.slice(hi + 1);
    rest = rest.slice(0, hi);
  }
  try {
    name = decodeURIComponent(name);
  } catch {
  }
  let query = "";
  const qi = rest.indexOf("?");
  if (qi >= 0) {
    query = rest.slice(qi + 1);
    rest = rest.slice(0, qi);
  }
  rest = rest.replace(/\/+$/, "");
  const q = wgPairList(query);
  const at = rest.lastIndexOf("@");
  const privRaw = at >= 0 ? rest.slice(0, at) : q["privatekey"] || q["private-key"] || q["private_key"] || "";
  const hostPart = at >= 0 ? rest.slice(at + 1) : q["server"] ? q["server"] + ":" + (q["port"] || "51820") : "";
  if (!hostPart) return null;
  let server = "", port = 51820;
  if (hostPart.startsWith("[")) {
    const mm = hostPart.match(/^\[(.+?)\](?::(\d+))?$/);
    if (!mm) return null;
    server = mm[1];
    port = Number(mm[2] || 51820);
  } else {
    const ci = hostPart.lastIndexOf(":");
    server = ci >= 0 ? hostPart.slice(0, ci) : hostPart;
    port = Number(ci >= 0 ? hostPart.slice(ci + 1).replace(/\/.*/, "") : 51820);
  }
  if (!server || !Number.isFinite(port) || port <= 0 || port > 65535) return null;
  const priv = wgNormKey(privRaw);
  const pub = wgNormKey(q["publickey"] || q["public-key"] || q["peer_public_key"] || q["peer-public-key"] || "");
  if (!wgKeyOk(priv) || !wgKeyOk(pub)) return null;
  const addrs = String(q["address"] || q["ip"] || q["local_address"] || q["local-address"] || "").split(/[,\s]+/).map(wgCidr).filter(Boolean);
  const ip4 = addrs.find((a) => wgIpVersion(a) === 4) || "";
  const ip6 = addrs.find((a) => wgIpVersion(a) === 6) || "";
  if (!ip4 && !ip6) return null;
  const proxy = {
    name: name || (scheme === "wireguard" ? "wireguard-node" : "amneziawg-node"),
    type: "wireguard",
    server,
    port,
    "private-key": priv,
    "public-key": pub,
    udp: true,
    ...ip4 ? { ip: ip4 } : {},
    ...ip6 ? { ipv6: ip6 } : {}
  };
  const psk = q["presharedkey"] || q["preshared-key"] || q["pre-shared-key"] || "";
  if (psk && wgKeyOk(psk)) proxy["pre-shared-key"] = wgNormKey(psk);
  const mtu = Number(q["mtu"]);
  if (Number.isFinite(mtu) && mtu >= 576 && mtu <= 9e3) proxy.mtu = Math.round(mtu);
  const ka = Number(q["persistent-keepalive"] || q["keepalive"]);
  if (Number.isFinite(ka) && ka > 0) proxy["persistent-keepalive"] = Math.round(ka);
  const awg = {};
  for (const k of ["version", "jc", "jmin", "jmax", "s1", "s2", "s3", "s4", "itime"]) {
    if (q[k] !== void 0 && q[k] !== "") {
      const n = Number(q[k]);
      if (Number.isFinite(n) && n >= 0) awg[k] = Math.round(n);
    }
  }
  for (const k of ["h1", "h2", "h3", "h4", "i1", "i2", "i3", "i4", "i5", "j1", "j2", "j3", "header-protection-key", "content-padding-addition", "rekey-after-time", "rekey-timeout", "reject-after-time", "keepalive-timeout", "max-handshake-attempts"]) {
    if (q[k] !== void 0 && q[k] !== "") awg[k] = q[k];
  }
  for (const k of ["random-trailers", "disable-cookies"]) {
    if (q[k] !== void 0 && q[k] !== "") awg[k] = boolParam(new URLSearchParams(q[k] === "1" || q[k] === "true" ? "x=1" : ""), "x");
  }
  if (scheme !== "wireguard" || Object.keys(awg).length || q["amnezia"] === "1" || q["amnezia"] === "true") proxy["amnezia-wg-option"] = awg;
  return proxy;
}
function parseExtraUri(uri) {
  const u0 = uri.trim();
  try {
    if (/^(wireguard|awg|amneziawg):\/\//i.test(u0)) return parseWireguardUri(u0);
    if (u0.startsWith("hysteria://")) {
      const u = new URL(u0);
      const q = u.searchParams;
      const auth = q.get("auth") || decodeURIComponent(u.username || "");
      const proxy = {
        name: decodeURIComponent(u.hash.slice(1)) || "hysteria-node",
        type: "hysteria",
        server: u.hostname,
        port: Number(u.port || 443),
        "auth-str": auth,
        udp: true
      };
      const sni = q.get("peer") || q.get("sni");
      if (sni) proxy.sni = sni;
      const up = q.get("upmbps") || q.get("up");
      const down = q.get("downmbps") || q.get("down");
      if (up && Number(up) > 0) proxy.up = String(up);
      if (down && Number(down) > 0) proxy.down = String(down);
      const obfs = q.get("obfs");
      if (obfs && obfs !== "none") proxy.obfs = obfs;
      const proto = q.get("protocol");
      if (proto) proxy.protocol = proto;
      if (boolParam(q, "insecure", "allowInsecure", "allow_insecure", "skip-cert-verify")) proxy["skip-cert-verify"] = true;
      const alpn = splitAlpn(q.get("alpn"));
      if (alpn) proxy.alpn = alpn;
      return proxy;
    }
    if (u0.startsWith("hysteria2://") || u0.startsWith("hy2://")) {
      const u = new URL(u0.replace(/^hy2:\/\//, "hysteria2://"));
      const q = u.searchParams;
      const proxy = {
        name: decodeURIComponent(u.hash.slice(1)) || "hysteria2-node",
        type: "hysteria2",
        server: u.hostname,
        port: Number(u.port || 443),
        password: decodeURIComponent(u.username || "") || q.get("password") || q.get("auth") || "",
        udp: true
      };
      const sni = q.get("sni") || q.get("peer") || q.get("peer");
      if (sni) proxy.sni = sni;
      if (boolParam(q, "insecure", "allowInsecure", "allow_insecure", "skip-cert-verify")) proxy["skip-cert-verify"] = true;
      const obfs = q.get("obfs");
      if (obfs && obfs !== "none") {
        proxy.obfs = obfs;
        const op = q.get("obfs-password");
        if (op) proxy["obfs-password"] = op;
      }
      const ports = q.get("mport") || q.get("ports");
      if (ports) proxy.ports = ports;
      const alpn = splitAlpn(q.get("alpn"));
      if (alpn) proxy.alpn = alpn;
      const pin = q.get("pinSHA256") || q.get("pin-sha256");
      if (pin && /^[0-9a-fA-F]{64}$/.test(pin)) proxy.fingerprint = pin;
      const up = mbpsNum(q.get("up") || q.get("upmbps"));
      if (up) proxy.up = up;
      const down = mbpsNum(q.get("down") || q.get("downmbps"));
      if (down) proxy.down = down;
      const hop = Number(q.get("hop-interval") || q.get("hop_interval"));
      if (Number.isFinite(hop) && hop > 0) proxy["hop-interval"] = Math.round(hop);
      const fp = q.get("fp") || q.get("fingerprint");
      if (fp) proxy["client-fingerprint"] = fp;
      return proxy;
    }
    if (u0.startsWith("tuic://")) {
      const u = new URL(u0);
      const q = u.searchParams;
      const user = decodeURIComponent(u.username || "");
      const pass = decodeURIComponent(u.password || "");
      const proxy = {
        name: decodeURIComponent(u.hash.slice(1)) || "tuic-node",
        type: "tuic",
        server: u.hostname,
        port: Number(u.port || 443),
        udp: true
      };
      const token = q.get("token");
      if (token && !pass) {
        proxy.token = token;
      } else if (user && pass) {
        proxy.uuid = user;
        proxy.password = pass;
      } else if (user) {
        proxy.token = user;
      } else if (q.get("uuid") && (q.get("password") || pass)) {
        proxy.uuid = q.get("uuid") || "";
        proxy.password = q.get("password") || pass;
      } else {
        proxy.uuid = user;
        proxy.password = pass;
      }
      const sni = q.get("sni");
      if (sni) proxy.sni = sni;
      const alpn = splitAlpn(q.get("alpn"));
      if (alpn) proxy.alpn = alpn;
      const cc = q.get("congestion_control") || q.get("congestion-controller");
      if (cc) proxy["congestion-controller"] = cc;
      const um = q.get("udp_relay_mode") || q.get("udp-relay-mode");
      if (um) proxy["udp-relay-mode"] = um;
      if (boolParam(q, "allow_insecure", "insecure", "skip-cert-verify")) proxy["skip-cert-verify"] = true;
      if (boolParam(q, "disable_sni", "disable-sni")) proxy["disable-sni"] = true;
      if (boolParam(q, "reduce_rtt", "reduce-rtt")) proxy["reduce-rtt"] = true;
      if (boolParam(q, "udp_over_stream", "udp-over-stream")) proxy["udp-over-stream"] = true;
      if (q.get("heartbeat") && Number(q.get("heartbeat")) > 0) proxy.heartbeat = Number(q.get("heartbeat"));
      return proxy;
    }
    if (u0.startsWith("anytls://")) {
      const u = new URL(u0);
      const q = u.searchParams;
      const proxy = {
        name: decodeURIComponent(u.hash.slice(1)) || "anytls-node",
        type: "anytls",
        server: u.hostname,
        port: Number(u.port || 443),
        password: decodeURIComponent(u.username || "") || q.get("password") || "",
        udp: true
      };
      const sni = q.get("sni");
      if (sni) proxy.sni = sni;
      const alpn = splitAlpn(q.get("alpn"));
      if (alpn) proxy.alpn = alpn;
      const fp = q.get("fp") || q.get("fingerprint");
      if (fp) proxy["client-fingerprint"] = fp;
      if (boolParam(q, "insecure", "allowInsecure", "skip-cert-verify")) proxy["skip-cert-verify"] = true;
      return proxy;
    }
    if (u0.startsWith("snell://")) {
      const u = new URL(u0);
      const q = u.searchParams;
      const proxy = {
        name: decodeURIComponent(u.hash.slice(1)) || "snell-node",
        type: "snell",
        server: u.hostname,
        port: Number(u.port || 443),
        psk: decodeURIComponent(u.username || "") || q.get("psk") || ""
      };
      const ver = q.get("version");
      if (ver) proxy.version = Number(ver);
      const obfs = q.get("obfs");
      if (obfs) {
        const oo = { mode: obfs };
        const oh = q.get("obfs-host");
        if (oh) oo.host = oh;
        proxy["obfs-opts"] = oo;
      }
      return proxy;
    }
    if (u0.startsWith("ssr://")) {
      const body = u0.slice("ssr://".length).split("#")[0];
      let qIdx = body.indexOf("/?");
      let main = qIdx >= 0 ? body.slice(0, qIdx) : body;
      if (qIdx < 0) {
        const qi = body.indexOf("?");
        if (qi >= 0) {
          qIdx = qi - 1;
          main = body.slice(0, qi);
        }
      }
      main = main.replace(/\/+$/, "");
      const dec = b64uDecode(safeDecodeText(main));
      const parts = dec.split(":");
      if (parts.length < 6) return null;
      const proxy = {
        name: "ssr-node",
        type: "ssr",
        server: parts[0],
        port: Number(parts[1]),
        protocol: parts[2] || "origin",
        cipher: parts[3] || "aes-128-cfb",
        obfs: parts[4] || "plain",
        password: b64uDecode(parts.slice(5).join(":")),
        udp: true
      };
      if (qIdx >= 0) {
        const qsStart = body.indexOf("?", qIdx >= 0 ? qIdx : 0);
        const params = new URLSearchParams(body.slice(qsStart + 1));
        const remarks = params.get("remarks");
        if (remarks) proxy.name = b64uDecode(remarks);
        const op = params.get("obfsparam");
        if (op) proxy["obfs-param"] = b64uDecode(op);
        const pp = params.get("protoparam");
        if (pp) proxy["protocol-param"] = b64uDecode(pp);
      }
      return proxy;
    }
    if (/^mieru:\/\//i.test(u0)) {
      const u = new URL(u0);
      const q = u.searchParams;
      const transport = String(q.get("transport") || q.get("protocol") || "TCP").toUpperCase();
      const range = String(q.get("port-range") || q.get("portRange") || q.get("range") || "").replace(":", "-");
      const proxy = {
        name: decodeURIComponent(u.hash.slice(1)) || "mieru-node",
        type: "mieru",
        server: u.hostname,
        transport: transport === "UDP" ? "UDP" : "TCP",
        username: decodeURIComponent(u.username || ""),
        password: decodeURIComponent(u.password || "")
      };
      const port = Number(u.port) || 0;
      if (range) proxy["port-range"] = range;
      else proxy.port = port > 0 ? port : 443;
      return proxy;
    }
    if (/^ssh:\/\//i.test(u0)) {
      const u = new URL(u0);
      const proxy = {
        name: decodeURIComponent(u.hash.slice(1)) || "ssh-node",
        type: "ssh",
        server: u.hostname,
        port: Number(u.port || 22),
        username: decodeURIComponent(u.username || ""),
        password: decodeURIComponent(u.password || "")
      };
      const q = u.searchParams;
      const pk = q.get("privateKey") || q.get("private-key") || q.get("key");
      if (pk) proxy["private-key"] = pk;
      if (q.get("hostKeyAlgorithms") || q.get("host-key-algorithms")) proxy["host-key-algorithms"] = q.get("hostKeyAlgorithms") || q.get("host-key-algorithms");
      return proxy;
    }
    if (u0.startsWith("socks5://") || u0.startsWith("socks://") || u0.startsWith("socks5h://")) {
      let raw = u0.replace(/^socks5h:\/\//, "socks5://").replace(/^socks:\/\//, "socks5://");
      if (!raw.includes("@")) {
        const body = raw.slice("socks5://".length).split("#")[0];
        const dec = b64DecodeLoose(body);
        if (dec && dec.includes("@")) raw = "socks5://" + dec;
      }
      let u;
      try {
        u = new URL(raw);
      } catch {
        const at = raw.lastIndexOf("@");
        if (at < 0) return null;
        const ui = raw.slice("socks5://".length, at);
        if (!ui.includes(":")) {
          const dec = b64DecodeLoose(ui);
          if (dec.includes(":")) raw = "socks5://" + dec + raw.slice(at);
        }
        u = new URL(raw);
      }
      if (u.username && !u.password && !u.username.includes(":")) {
        const dec = b64DecodeLoose(u.username);
        if (dec.includes(":")) {
          const i = dec.indexOf(":");
          const rebuilt = new URL(raw);
          rebuilt.username = dec.slice(0, i);
          rebuilt.password = dec.slice(i + 1);
          u = rebuilt;
        }
      }
      const q = u.searchParams;
      const proxy = {
        name: decodeURIComponent(u.hash.slice(1)) || "socks5-node",
        type: "socks5",
        server: u.hostname,
        port: Number(u.port || 1080),
        udp: true
      };
      if (u.username) proxy.username = decodeURIComponent(u.username);
      if (u.password) proxy.password = decodeURIComponent(u.password);
      if (boolParam(q, "socks5-tls", "tls", "tls1")) proxy.tls = true;
      const sni = q.get("sni");
      if (sni) proxy.sni = sni;
      if (boolParam(q, "insecure", "allowInsecure", "skip-cert-verify")) proxy["skip-cert-verify"] = true;
      return proxy;
    }
    if (u0.startsWith("http://") || u0.startsWith("https://")) {
      const u = new URL(u0);
      const q = u.searchParams;
      const secure = u.protocol === "https:";
      const proxy = {
        name: decodeURIComponent(u.hash.slice(1)) || "http-node",
        type: "http",
        server: u.hostname,
        port: Number(u.port || (secure ? 443 : 8080))
      };
      if (secure) proxy.tls = true;
      if (u.username) proxy.username = decodeURIComponent(u.username);
      if (u.password) proxy.password = decodeURIComponent(u.password);
      const sni = q.get("sni") || q.get("peer");
      if (sni) proxy.sni = sni;
      const alpn = splitAlpn(q.get("alpn"));
      if (alpn) proxy.alpn = alpn;
      if (boolParam(q, "insecure", "allowInsecure", "skip-cert-verify")) proxy["skip-cert-verify"] = true;
      return proxy;
    }
  } catch {
    return null;
  }
  return null;
}

// src/main/subscription.ts
function subscriptionRetryDelayMs(failCount, baseMin = 5, maxMin = 360) {
  const n = Math.max(1, Math.floor(Number(failCount) || 1));
  const base = Math.max(1, Number(baseMin) || 5);
  const cap = Math.max(base, Number(maxMin) || 360);
  return Math.min(cap, base * Math.pow(2, Math.min(10, n - 1))) * 60 * 1e3;
}
function isSubscriptionAutoDue(sub, nowMs, intervalMin) {
  if (!sub || !sub.url) return false;
  const mins = Number(intervalMin) || 0;
  if (mins < 5) return false;
  const time = (v) => {
    const t = v ? Date.parse(v) : 0;
    return Number.isFinite(t) && t > 0 ? t : 0;
  };
  const fails = Math.max(0, Math.floor(Number(sub.failCount) || 0));
  if (fails > 0) {
    const lastAttempt = time(sub.lastAttemptAt);
    if (!lastAttempt) return true;
    return nowMs - lastAttempt >= subscriptionRetryDelayMs(fails, Math.min(5, mins));
  }
  const updated = time(sub.updatedAt);
  if (!updated) return true;
  return nowMs - updated >= mins * 60 * 1e3;
}
function markSubscriptionSuccess(sub, nowMs = Date.now()) {
  const iso = new Date(nowMs).toISOString();
  sub.updatedAt = iso;
  sub.lastAttemptAt = iso;
  sub.failCount = 0;
  delete sub.lastError;
}
function markSubscriptionFailure(sub, error, nowMs = Date.now()) {
  sub.lastAttemptAt = new Date(nowMs).toISOString();
  sub.failCount = Math.max(0, Math.floor(Number(sub.failCount) || 0)) + 1;
  sub.lastError = String(error?.message || error || "\u672A\u77E5\u9519\u8BEF").slice(0, 200);
}
function parseUserInfo(raw) {
  if (!raw || typeof raw !== "string") return null;
  const out = { upload: 0, download: 0, total: 0, expire: 0 };
  let seen = false;
  for (const part of raw.split(";")) {
    const m = part.trim().match(/^([a-zA-Z]+)\s*=\s*(-?[0-9.]+)$/);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const n = Number(m[2]);
    if (!Number.isFinite(n) || n < 0) continue;
    const v = Math.floor(n);
    if (key === "upload") {
      out.upload = v;
      seen = true;
    } else if (key === "download") {
      out.download = v;
      seen = true;
    } else if (key === "total") {
      out.total = v;
      seen = true;
    } else if (key === "expire") {
      out.expire = v;
      seen = true;
    }
  }
  return seen ? out : null;
}
function userInfoHeader(headers) {
  if (!headers) return "";
  for (const k of Object.keys(headers)) {
    if (k.toLowerCase() === "subscription-userinfo") {
      const v = headers[k];
      return Array.isArray(v) ? String(v[0] || "") : String(v || "");
    }
  }
  return "";
}
var subFile = () => import_node_path5.default.join(import_electron2.app.getPath("userData"), "subscriptions.json");
function loadSubs() {
  try {
    return JSON.parse(import_node_fs4.default.readFileSync(subFile(), "utf-8"));
  } catch {
    return [];
  }
}
function saveSubs(s) {
  writeWithBackup(subFile(), JSON.stringify(s, null, 2) + "\n");
}
function fetchErrorMessage(e) {
  const msg = String(e && e.message || e || "");
  const cause = String(e && e.cause && (e.cause.code || e.cause.message) || "");
  const all = (msg + " " + cause).toLowerCase();
  if (all.includes("timeout") || all.includes("aborted") || e && e.name === "TimeoutError") return "\u4E0B\u8F7D\u8D85\u65F6\uFF0820 \u79D2\uFF09\uFF0C\u8BF7\u68C0\u67E5\u7F51\u7EDC\u6216\u7A0D\u540E\u91CD\u8BD5";
  if (all.includes("enotfound") || all.includes("eai_again") || all.includes("getaddrinfo")) return "\u57DF\u540D\u89E3\u6790\u5931\u8D25\uFF0C\u8BF7\u68C0\u67E5\u7F51\u7EDC\u6216\u94FE\u63A5\u662F\u5426\u6B63\u786E";
  if (all.includes("econnrefused")) return "\u8FDE\u63A5\u88AB\u62D2\u7EDD\uFF0C\u76EE\u6807\u670D\u52A1\u5668\u672A\u54CD\u5E94";
  if (all.includes("econnreset")) return "\u8FDE\u63A5\u88AB\u91CD\u7F6E\uFF0C\u8BF7\u68C0\u67E5\u7F51\u7EDC\u6216\u7A0D\u540E\u91CD\u8BD5";
  if (all.includes("certificate") || all.includes("ssl") || all.includes("tls")) return "\u8BC1\u4E66\u6821\u9A8C\u5931\u8D25\uFF1A" + (cause || msg).slice(0, 80);
  if (all.includes("fetch failed") || all.includes("network")) return "\u7F51\u7EDC\u8BF7\u6C42\u5931\u8D25\uFF0C\u8BF7\u68C0\u67E5\u7F51\u7EDC\u8FDE\u63A5";
  return (msg || cause || "\u672A\u77E5\u7F51\u7EDC\u9519\u8BEF").slice(0, 160);
}
function httpStatusError(status) {
  return new Error("\u8BA2\u9605\u4E0B\u8F7D\u5931\u8D25\uFF1AHTTP " + status + (status === 404 ? "\uFF08\u94FE\u63A5\u4E0D\u5B58\u5728\u6216\u5DF2\u5931\u6548\uFF09" : status === 403 ? "\uFF08\u88AB\u670D\u52A1\u5668\u62D2\u7EDD\uFF0C\u94FE\u63A5\u53EF\u80FD\u5DF2\u5931\u6548\uFF09" : ""));
}
var SENSITIVE_HEADERS = /* @__PURE__ */ new Set(["authorization", "cookie", "proxy-authorization"]);
function dropSensitiveHeaders(headers) {
  const out = {};
  for (const k of Object.keys(headers)) if (!SENSITIVE_HEADERS.has(k.toLowerCase())) out[k] = headers[k];
  return out;
}
function fetchViaProxyOnce(url, proxyUrl, userAgent, timeoutMs, redirects, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const proxy = new URL(proxyUrl);
    const isHttps = target.protocol === "https:";
    const targetPort = Number(target.port || (isHttps ? 443 : 80));
    const headers = { Host: target.host, Accept: "*/*", ...extraHeaders, "User-Agent": userAgent, Connection: "close" };
    const proxyAuth = proxy.username || proxy.password ? "Basic " + Buffer.from(decodeURIComponent(proxy.username) + ":" + decodeURIComponent(proxy.password)).toString("base64") : "";
    let settled = false;
    const fail = (e) => {
      if (!settled) {
        settled = true;
        reject(e);
      }
    };
    const succeed = (text, hdrs) => {
      if (!settled) {
        settled = true;
        resolve({ text, headers: { "subscription-userinfo": userInfoHeader(hdrs) } });
      }
    };
    const handleResponse = (res) => {
      const status = Number(res.statusCode || 0);
      if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
        res.resume();
        if (redirects >= 5) return fail(new Error("\u8BA2\u9605\u4E0B\u8F7D\u5931\u8D25\uFF1A\u91CD\u5B9A\u5411\u6B21\u6570\u8FC7\u591A"));
        try {
          const next = new URL(String(res.headers.location), target);
          const nextExtra = next.origin === target.origin ? extraHeaders : dropSensitiveHeaders(extraHeaders);
          fetchViaProxyOnce(next.toString(), proxyUrl, userAgent, timeoutMs, redirects + 1, nextExtra).then((r) => succeed(r.text, r.headers), fail);
        } catch (e) {
          fail(e);
        }
        return;
      }
      if (status < 200 || status >= 300) {
        res.resume();
        return fail(httpStatusError(status));
      }
      const chunks = [];
      let total = 0;
      res.on("data", (c) => {
        total += c.length;
        if (total > 32 * 1024 * 1024) {
          res.destroy();
          return fail(new Error("\u8BA2\u9605\u4E0B\u8F7D\u5931\u8D25\uFF1A\u54CD\u5E94\u5185\u5BB9\u8FC7\u5927"));
        }
        chunks.push(c);
      });
      res.on("end", () => succeed(Buffer.concat(chunks).toString("utf8"), res.headers));
      res.on("error", (e) => fail(new Error("\u8BA2\u9605\u4E0B\u8F7D\u5931\u8D25\uFF1A\u8BFB\u53D6\u54CD\u5E94\u5185\u5BB9\u5931\u8D25\uFF08" + fetchErrorMessage(e) + "\uFF09")));
    };
    try {
      if (!isHttps) {
        const req = import_node_http.default.request({
          host: proxy.hostname,
          port: Number(proxy.port || 80),
          method: "GET",
          path: target.href,
          headers: proxyAuth ? { ...headers, "Proxy-Authorization": proxyAuth } : headers
        }, handleResponse);
        req.on("error", (e) => fail(new Error("\u8BA2\u9605\u4E0B\u8F7D\u5931\u8D25\uFF08\u901A\u8FC7\u4EE3\u7406\uFF09\uFF1A" + fetchErrorMessage(e))));
        req.setTimeout(timeoutMs, () => req.destroy(new Error("timeout")));
        req.end();
        return;
      }
      const conn = import_node_http.default.request({
        host: proxy.hostname,
        port: Number(proxy.port || 80),
        method: "CONNECT",
        path: target.hostname + ":" + targetPort,
        headers: proxyAuth ? { Host: target.hostname + ":" + targetPort, "Proxy-Authorization": proxyAuth } : { Host: target.hostname + ":" + targetPort }
      });
      conn.on("connect", (res, socket, head) => {
        if (res.statusCode !== 200) {
          socket.destroy();
          return fail(new Error("\u8BA2\u9605\u4E0B\u8F7D\u5931\u8D25\uFF08\u901A\u8FC7\u4EE3\u7406\uFF09\uFF1A\u4EE3\u7406 CONNECT \u8FD4\u56DE HTTP " + res.statusCode));
        }
        if (head && head.length) socket.unshift(head);
        const tlsSocket = import_node_tls.default.connect({ socket, servername: target.hostname, ALPNProtocols: ["http/1.1"] });
        const req = import_node_https.default.request({
          host: target.hostname,
          port: targetPort,
          path: target.pathname + target.search,
          method: "GET",
          headers,
          createConnection: () => tlsSocket
        }, handleResponse);
        req.on("error", (e) => fail(new Error("\u8BA2\u9605\u4E0B\u8F7D\u5931\u8D25\uFF08\u901A\u8FC7\u4EE3\u7406\uFF09\uFF1A" + fetchErrorMessage(e))));
        req.setTimeout(timeoutMs, () => req.destroy(new Error("timeout")));
        req.end();
      });
      conn.on("error", (e) => fail(new Error("\u8BA2\u9605\u4E0B\u8F7D\u5931\u8D25\uFF08\u901A\u8FC7\u4EE3\u7406\uFF09\uFF1A" + fetchErrorMessage(e))));
      conn.setTimeout(timeoutMs, () => conn.destroy(new Error("timeout")));
      conn.end();
    } catch (e) {
      fail(new Error("\u8BA2\u9605\u4E0B\u8F7D\u5931\u8D25\uFF08\u901A\u8FC7\u4EE3\u7406\uFF09\uFF1A" + fetchErrorMessage(e)));
    }
  });
}
async function fetchUrlWithMeta(url, userAgent, opts) {
  const ua = userAgent || DEFAULT_SUB_USER_AGENT;
  const extraHeaders = normalizeSubHeaders(opts?.headers).headers;
  if (opts && opts.proxyUrl) {
    return fetchViaProxyOnce(url, opts.proxyUrl, ua, Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 2e4, 0, extraHeaders);
  }
  const timeoutMs = Number(opts?.timeoutMs) > 0 ? Number(opts?.timeoutMs) : 2e4;
  const deadline = Date.now() + timeoutMs;
  let current = url;
  let curHeaders = extraHeaders;
  let res = null;
  for (let redirects = 0; redirects <= 5; redirects++) {
    const remain = deadline - Date.now();
    if (remain <= 0) throw new Error("\u8BA2\u9605\u4E0B\u8F7D\u5931\u8D25\uFF1A\u8BF7\u6C42\u8D85\u65F6");
    try {
      res = await fetch(current, { headers: { ...curHeaders, "User-Agent": ua }, redirect: "manual", signal: AbortSignal.timeout(remain) });
    } catch (e) {
      throw new Error("\u8BA2\u9605\u4E0B\u8F7D\u5931\u8D25\uFF1A" + fetchErrorMessage(e));
    }
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const loc = res.headers.get("location");
      if (!loc) throw httpStatusError(res.status);
      if (redirects >= 5) throw new Error("\u8BA2\u9605\u4E0B\u8F7D\u5931\u8D25\uFF1A\u91CD\u5B9A\u5411\u6B21\u6570\u8FC7\u591A");
      try {
        const from = new URL(current);
        const next = new URL(loc, from);
        if (next.origin !== from.origin) curHeaders = dropSensitiveHeaders(curHeaders);
        current = next.toString();
      } catch (e) {
        throw new Error("\u8BA2\u9605\u4E0B\u8F7D\u5931\u8D25\uFF1A" + fetchErrorMessage(e));
      }
      try {
        await res.arrayBuffer();
      } catch {
      }
      res = null;
      continue;
    }
    break;
  }
  if (!res) throw new Error("\u8BA2\u9605\u4E0B\u8F7D\u5931\u8D25\uFF1A\u91CD\u5B9A\u5411\u6B21\u6570\u8FC7\u591A");
  if (!res.ok) throw httpStatusError(res.status);
  const hdrs = { "subscription-userinfo": res.headers.get("subscription-userinfo") || "" };
  try {
    return { text: await res.text(), headers: hdrs };
  } catch (e) {
    throw new Error("\u8BA2\u9605\u4E0B\u8F7D\u5931\u8D25\uFF1A\u8BFB\u53D6\u54CD\u5E94\u5185\u5BB9\u5931\u8D25\uFF08" + fetchErrorMessage(e) + "\uFF09");
  }
}
function detectImportInput(raw) {
  const text = String(raw ?? "").replace(/^\uFEFF/, "").trim();
  if (!text) return { kind: "content", value: "" };
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length === 1 && /^https?:\/\//i.test(text) && !looksLikeHttpProxyUri(text)) {
    return { kind: "url", value: text };
  }
  return { kind: "content", value: text };
}
function looksLikeHttpProxyUri(uri) {
  try {
    const u = new URL(uri);
    if (!u.hostname) return false;
    const pathname = u.pathname || "/";
    const hasPath = pathname !== "/" && pathname !== "";
    if (hasPath || u.search || u.hash) return false;
    const hasCred = !!u.username || !!u.password;
    if (hasCred) return true;
    const host = u.hostname.replace(/^\[|\]$/g, "");
    const isIP = /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":");
    return u.protocol === "http:" && isIP && !!u.port;
  } catch {
    return false;
  }
}
function safeDecode(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
function applySsPlugin(proxy, raw) {
  const toks = String(raw || "").split(";").map((s) => s.trim()).filter(Boolean);
  if (!toks.length) return;
  const name = toks[0].toLowerCase();
  const kv = {};
  const flags = /* @__PURE__ */ new Set();
  for (const tok of toks.slice(1)) {
    const i = tok.indexOf("=");
    if (i > 0) kv[tok.slice(0, i).trim().toLowerCase()] = tok.slice(i + 1).trim();
    else flags.add(tok.toLowerCase());
  }
  if (name === "obfs-local" || name === "simple-obfs" || name === "obfs") {
    const opts = { mode: kv.obfs || kv.mode || "http" };
    const host = kv["obfs-host"] || kv.host;
    if (host) opts.host = host;
    proxy.plugin = "obfs";
    proxy["plugin-opts"] = opts;
  } else if (name === "v2ray-plugin") {
    const opts = { mode: kv.mode || "websocket" };
    if (flags.has("tls") || kv.tls === "1" || kv.tls === "true") opts.tls = true;
    if (kv.host) opts.host = kv.host;
    if (kv.path) opts.path = kv.path;
    if (kv.mux !== void 0) opts.mux = kv.mux === "1" || kv.mux === "true";
    proxy.plugin = "v2ray-plugin";
    proxy["plugin-opts"] = opts;
  }
}
function parseSsd(uri) {
  try {
    const j = JSON.parse(b64DecodeLoose(uri.trim().slice("ssd://".length)));
    const defPort = Number(j.port || 443);
    const defCipher = j.encryption || "aes-256-cfb";
    const defPw = j.password || "";
    const out = [];
    for (const s of Array.isArray(j.servers) ? j.servers : []) {
      if (!s || !s.server) continue;
      const cipher = s.encryption || defCipher;
      const password = s.password || defPw;
      if (!cipher || !password) continue;
      const p = {
        name: s.remarks || String(s.server),
        type: "ss",
        server: String(s.server),
        port: Number(s.port || defPort),
        cipher,
        password,
        udp: true
      };
      if (s.plugin) applySsPlugin(p, s.plugin + ";" + (s.plugin_opts || s.plugin_options || ""));
      out.push(p);
    }
    return out;
  } catch {
    return [];
  }
}
function sbDurationSeconds(v, def) {
  if (typeof v === "number" && Number.isFinite(v) && v > 0) return Math.round(v);
  const m = String(v || "").trim().toLowerCase().match(/^(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)?$/);
  if (!m) return def;
  const n = Number(m[1]);
  const unit = m[2] || "s";
  const mul = unit === "ms" ? 1e-3 : unit === "s" ? 1 : unit === "m" ? 60 : unit === "h" ? 3600 : 86400;
  const out = Math.round(n * mul);
  return out > 0 ? out : def;
}
function sbDurationMs(v, def) {
  const sec = sbDurationSeconds(v, 0);
  return sec > 0 ? sec * 1e3 : def;
}
function sbBase64Key32(raw) {
  try {
    const k = String(raw || "").trim().replace(/-/g, "+").replace(/_/g, "/");
    return !!k && Buffer.from(k, "base64").length === 32;
  } catch {
    return false;
  }
}
function sbValidRealityKey(pbk) {
  return sbBase64Key32(pbk);
}
function sbUtlsFp(tls3) {
  return tls3 && tls3.utls && tls3.utls.enabled && tls3.utls.fingerprint ? String(tls3.utls.fingerprint) : "";
}
function sbPortRanges(input) {
  const raw = [];
  const push = (v) => {
    if (Array.isArray(v)) v.forEach(push);
    else if (typeof v === "number") raw.push(String(v));
    else if (typeof v === "string") for (const part of v.split(",")) raw.push(part.trim());
  };
  push(input);
  const out = [];
  for (const item of raw) {
    if (!item) continue;
    const m = item.match(/^(\d{1,5})(?:\s*[:-]\s*(\d{1,5}))?$/);
    if (!m) continue;
    const a = Number(m[1]);
    const b = m[2] !== void 0 ? Number(m[2]) : a;
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < 1 || b > 65535 || a > b) continue;
    out.push(a === b ? String(a) : a + "-" + b);
  }
  return out.join(",");
}
function sbFirstPort(ranges) {
  const m = String(ranges || "").match(/^(\d{1,5})/);
  return m ? Number(m[1]) : 0;
}
function sbPortRangesToSingbox(input) {
  const ranges = sbPortRanges(input);
  if (!ranges) return [];
  return ranges.split(",").map((x) => x.trim()).filter(Boolean).map((x) => x.replace("-", ":"));
}
function sbDurationToSeconds(v) {
  return sbDurationSeconds(v, 0);
}
function sbMbpsNumber(v) {
  const m = String(v ?? "").trim().match(/(\d+(?:\.\d+)?)/);
  const n = m ? Number(m[1]) : 0;
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}
function sbUnsupportedTransport(o) {
  const tr = o && o.transport;
  if (!tr || typeof tr !== "object" || !tr.type) return "";
  const type2 = String(tr.type).toLowerCase();
  if (["ws", "httpupgrade", "grpc", "http"].includes(type2)) return "";
  return "\u4E0D\u652F\u6301\u7684\u4F20\u8F93\u5C42 " + type2;
}
function sbTransport(o) {
  const tr = o && o.transport;
  if (!tr || typeof tr !== "object" || !tr.type) return null;
  const type2 = String(tr.type).toLowerCase();
  const headerMap = () => {
    const out = {};
    const hs = tr.headers;
    if (!hs || typeof hs !== "object") return out;
    for (const k of Object.keys(hs)) {
      const raw = hs[k];
      const v = Array.isArray(raw) ? String(raw[0] || "") : String(raw || "");
      if (!v) continue;
      if (k.toLowerCase() === "host") out.Host = v;
      else out[k] = v;
    }
    return out;
  };
  if (type2 === "ws" || type2 === "httpupgrade") {
    const ws = { path: tr.path || "/" };
    const hdrs = headerMap();
    if (Object.keys(hdrs).length) ws.headers = hdrs;
    if (tr.max_early_data) {
      ws["max-early-data"] = Number(tr.max_early_data) || 0;
      ws["early-data-header-name"] = tr.early_data_header_name || "Sec-WebSocket-Protocol";
    }
    if (type2 === "httpupgrade") ws["v2ray-http-upgrade"] = true;
    return { network: "ws", "ws-opts": ws };
  }
  if (type2 === "grpc") {
    return { network: "grpc", "grpc-opts": { "grpc-service-name": tr.service_name || "" } };
  }
  if (type2 === "http") {
    const hosts = Array.isArray(tr.host) ? tr.host.filter(Boolean).map(String) : tr.host ? [String(tr.host)] : [];
    const h2 = { path: tr.path || "/" };
    if (hosts.length) h2.host = hosts;
    return { network: "h2", "h2-opts": h2 };
  }
  return null;
}
function sbTlsFields(o, opts) {
  const tls3 = o && o.tls && typeof o.tls === "object" ? o.tls : {};
  const reality = tls3.reality && typeof tls3.reality === "object" ? tls3.reality : null;
  const enabled = tls3.enabled === true || reality && reality.enabled === true;
  if (!enabled) return {};
  const out = { tls: true };
  const sni = tls3.server_name || o && o.server || "";
  if (sni) out[opts?.trojan ? "sni" : "servername"] = String(sni);
  if (tls3.insecure === true) out["skip-cert-verify"] = true;
  if (Array.isArray(tls3.alpn) && tls3.alpn.length) out.alpn = tls3.alpn.map(String);
  const fp = sbUtlsFp(tls3);
  if (fp) out["client-fingerprint"] = fp;
  if (reality && reality.enabled && sbValidRealityKey(reality.public_key)) {
    out["reality-opts"] = {
      "public-key": String(reality.public_key || ""),
      ...reality.short_id ? { "short-id": String(reality.short_id) } : {}
    };
    if (!out["client-fingerprint"]) out["client-fingerprint"] = "chrome";
  }
  return out;
}
function sbMultiplex(o) {
  const m = o && o.multiplex;
  if (!m || m.enabled !== true) return null;
  const proto = String(m.protocol || "smux").toLowerCase();
  return {
    smux: {
      enabled: true,
      protocol: ["smux", "yamux", "h2mux"].includes(proto) ? proto : "smux",
      ...Number(m.max_connections) > 0 ? { "max-connections": Math.min(128, Math.round(Number(m.max_connections))) } : {},
      ...Number(m.min_streams) > 0 ? { "min-streams": Math.min(64, Math.round(Number(m.min_streams))) } : {},
      ...m.padding === true ? { padding: true } : {},
      ...m.statistic === true ? { statistic: true } : {}
    }
  };
}
function singBoxOutboundToProxy(o, name) {
  const type2 = String(o && o.type || "").toLowerCase();
  const server = String(o.server || "").trim();
  const rawPort = Number(o.server_port ?? o.port ?? 0);
  const portOk = Number.isFinite(rawPort) && rawPort > 0 && rawPort <= 65535;
  const base = { name, type: type2, server, port: rawPort };
  const tls3 = o.tls && typeof o.tls === "object" ? o.tls : {};
  if (!server) return null;
  if (sbUnsupportedTransport(o)) return null;
  if (type2 === "shadowsocks") {
    if (!portOk) return null;
    const p = { ...base, type: "ss", cipher: String(o.method || ""), password: String(o.password || ""), udp: true, ...sbMultiplex(o) || {} };
    if (o.plugin) applySsPlugin(p, String(o.plugin) + ";" + String(o.plugin_opts || ""));
    if (!p.cipher || !p.password) return null;
    return p;
  }
  if (type2 === "vmess") {
    if (!portOk) return null;
    const p = {
      ...base,
      type: "vmess",
      uuid: String(o.uuid || ""),
      alterId: Number(o.alter_id || 0),
      cipher: String(o.security || "auto"),
      udp: true,
      ...o.packet_encoding ? { "packet-encoding": String(o.packet_encoding) } : {},
      ...sbTlsFields(o),
      ...sbTransport(o) || {},
      ...sbMultiplex(o) || {}
    };
    if (!p.uuid) return null;
    return p;
  }
  if (type2 === "vless") {
    if (!portOk) return null;
    const p = {
      ...base,
      type: "vless",
      uuid: String(o.uuid || ""),
      udp: true,
      ...o.flow ? { flow: String(o.flow) } : {},
      ...o.packet_encoding ? { "packet-encoding": String(o.packet_encoding) } : {},
      ...sbTlsFields(o),
      ...sbTransport(o) || {},
      ...sbMultiplex(o) || {}
    };
    if (!p.uuid) return null;
    return p;
  }
  if (type2 === "trojan") {
    if (!portOk) return null;
    const p = {
      ...base,
      type: "trojan",
      password: String(o.password || ""),
      udp: true,
      ...o.packet_encoding ? { "packet-encoding": String(o.packet_encoding) } : {},
      ...sbTlsFields(o, { trojan: true }),
      ...sbTransport(o) || {},
      ...sbMultiplex(o) || {}
    };
    if (!p.password) return null;
    delete p.tls;
    if (!p.sni) p.sni = server;
    return p;
  }
  if (type2 === "hysteria2") {
    const ports = sbPortRanges(o.server_ports ?? o.ports);
    const port = portOk ? rawPort : sbFirstPort(ports);
    if (!port) return null;
    const p = {
      ...base,
      port,
      type: "hysteria2",
      password: String(o.password || ""),
      ...o.obfs && o.obfs.type ? { obfs: String(o.obfs.type), "obfs-password": String(o.obfs.password || "") } : {}
    };
    if (!p.password) return null;
    if (tls3.server_name) p.sni = String(tls3.server_name);
    if (tls3.insecure === true) p["skip-cert-verify"] = true;
    if (Array.isArray(tls3.alpn) && tls3.alpn.length) p.alpn = tls3.alpn.map(String);
    const fp = sbUtlsFp(tls3);
    if (fp) p["client-fingerprint"] = fp;
    if (Number(o.up_mbps) > 0) p.up = String(o.up_mbps) + " Mbps";
    if (Number(o.down_mbps) > 0) p.down = String(o.down_mbps) + " Mbps";
    if (ports) p.ports = ports;
    const hop = sbDurationSeconds(o.hop_interval, 0);
    if (hop > 0) p["hop-interval"] = hop;
    return p;
  }
  if (type2 === "hysteria") {
    if (!portOk) return null;
    const p = {
      ...base,
      type: "hysteria",
      "auth-str": String(o.auth_str ?? o.auth ?? ""),
      ...o.obfs ? { obfs: String(o.obfs) } : {},
      ...o.protocol ? { protocol: String(o.protocol) } : {}
    };
    if (!p["auth-str"]) return null;
    if (Number(o.up_mbps) > 0) p.up = String(o.up_mbps) + " Mbps";
    if (Number(o.down_mbps) > 0) p.down = String(o.down_mbps) + " Mbps";
    if (tls3.server_name) p.sni = String(tls3.server_name);
    if (tls3.insecure === true) p["skip-cert-verify"] = true;
    if (Array.isArray(tls3.alpn) && tls3.alpn.length) p.alpn = tls3.alpn.map(String);
    return p;
  }
  if (type2 === "tuic") {
    if (!portOk) return null;
    const p = {
      ...base,
      type: "tuic",
      uuid: String(o.uuid || ""),
      password: String(o.password || ""),
      "congestion-controller": String(o.congestion_control || "bbr"),
      "udp-relay-mode": String(o.udp_relay_mode || "native"),
      ...o.disable_sni === true ? { "disable-sni": true } : {},
      ...o.reduce_rtt === true || o.zero_rtt_handshake === true ? { "reduce-rtt": true } : {},
      ...o.udp_over_stream === true ? { "udp-over-stream": true } : {}
    };
    if (!p.uuid || !p.password) return null;
    const hb = sbDurationMs(o.heartbeat, 0);
    if (hb > 0) p["heartbeat-interval"] = hb;
    p.sni = String(tls3.server_name || server);
    p.alpn = Array.isArray(tls3.alpn) && tls3.alpn.length ? tls3.alpn.map(String) : ["h3"];
    if (tls3.insecure === true) p["skip-cert-verify"] = true;
    const fp = sbUtlsFp(tls3);
    if (fp) p["client-fingerprint"] = fp;
    return p;
  }
  if (type2 === "anytls") {
    if (!portOk) return null;
    const p = { ...base, type: "anytls", password: String(o.password || ""), udp: true };
    if (!p.password) return null;
    if (tls3.server_name) p.sni = String(tls3.server_name);
    if (tls3.insecure === true) p["skip-cert-verify"] = true;
    if (Array.isArray(tls3.alpn) && tls3.alpn.length) p.alpn = tls3.alpn.map(String);
    const fp = sbUtlsFp(tls3);
    if (fp) p["client-fingerprint"] = fp;
    return p;
  }
  if (type2 === "wireguard") {
    if (!portOk) return null;
    const rawAddr = o.local_address ?? o.address;
    const addrs = Array.isArray(rawAddr) ? rawAddr.map(String).filter(Boolean) : rawAddr ? [String(rawAddr)] : [];
    const pub = String(o.public_key || o.peer_public_key || "");
    const ip4 = addrs.find((a) => !a.includes(":")) || "";
    const ip6 = addrs.find((a) => a.includes(":")) || "";
    const p = {
      ...base,
      type: "wireguard",
      "private-key": String(o.private_key || ""),
      "public-key": pub,
      ...ip4 ? { ip: ip4 } : {},
      ...ip6 ? { ipv6: ip6 } : {},
      ...Number(o.mtu) > 0 ? { mtu: Number(o.mtu) } : {},
      ...o.pre_shared_key && sbBase64Key32(o.pre_shared_key) ? { "pre-shared-key": String(o.pre_shared_key) } : {},
      udp: true
    };
    if (!sbBase64Key32(p["private-key"]) || !sbBase64Key32(p["public-key"]) || !p.ip && !p.ipv6) return null;
    return p;
  }
  const proxyTls = () => {
    const t = sbTlsFields(o);
    if (t.servername !== void 0) {
      t.sni = t.servername;
      delete t.servername;
    }
    return t;
  };
  if (type2 === "socks") {
    if (!portOk) return null;
    const ver = String(o.version ?? "5").toLowerCase();
    if (ver === "4" || ver === "4a") return null;
    return {
      ...base,
      type: "socks5",
      udp: true,
      ...o.username ? { username: String(o.username) } : {},
      ...o.password ? { password: String(o.password) } : {},
      ...proxyTls(),
      ...sbMultiplex(o) || {}
    };
  }
  if (type2 === "http") {
    if (!portOk) return null;
    return {
      ...base,
      type: "http",
      ...o.username ? { username: String(o.username) } : {},
      ...o.password ? { password: String(o.password) } : {},
      ...proxyTls(),
      ...sbMultiplex(o) || {}
    };
  }
  return null;
}
function explainSingBoxSkip(o) {
  const type2 = String(o && o.type || "").toLowerCase();
  const server = String(o.server || "").trim();
  const rawPort = Number(o.server_port ?? o.port ?? 0);
  const portOk = Number.isFinite(rawPort) && rawPort > 0 && rawPort <= 65535;
  if (!server) return "\u7F3A\u5C11 server";
  const badTr = sbUnsupportedTransport(o);
  if (badTr) return badTr;
  if (!["shadowsocks", "vmess", "vless", "trojan", "hysteria2", "hysteria", "tuic", "anytls", "wireguard", "socks", "http"].includes(type2)) return "\u4E0D\u652F\u6301\u7684\u534F\u8BAE\u7C7B\u578B: " + (type2 || "\u7A7A");
  if (type2 !== "hysteria2" && !portOk) return "\u7AEF\u53E3\u65E0\u6548";
  if (type2 === "shadowsocks" && (!o.method || !o.password)) return "\u7F3A\u5C11\u52A0\u5BC6\u65B9\u5F0F\u6216\u5BC6\u7801";
  if ((type2 === "vmess" || type2 === "vless") && !o.uuid) return "\u7F3A\u5C11 uuid";
  if (type2 === "trojan" && !o.password) return "\u7F3A\u5C11\u5BC6\u7801";
  if (type2 === "hysteria2" && (!o.password || !portOk && !sbFirstPort(sbPortRanges(o.server_ports ?? o.ports)))) return "\u7F3A\u5C11\u5BC6\u7801\u6216\u7AEF\u53E3\u65E0\u6548";
  if (type2 === "hysteria" && !(o.auth_str ?? o.auth)) return "\u7F3A\u5C11 auth_str";
  if (type2 === "tuic" && (!o.uuid || !o.password)) return "\u7F3A\u5C11 uuid \u6216\u5BC6\u7801";
  if (type2 === "anytls" && !o.password) return "\u7F3A\u5C11\u5BC6\u7801";
  const rawAddr = o.local_address ?? o.address;
  const addrs = Array.isArray(rawAddr) ? rawAddr.filter(Boolean) : rawAddr ? [rawAddr] : [];
  if (type2 === "wireguard" && (!o.private_key || !(o.public_key || o.peer_public_key) || !addrs.length)) return "\u7F3A\u5C11 wireguard \u5BC6\u94A5\u6216\u672C\u5730\u5730\u5740";
  if (type2 === "wireguard" && (!sbBase64Key32(o.private_key) || !sbBase64Key32(o.public_key || o.peer_public_key))) return "WireGuard \u5BC6\u94A5\u5FC5\u987B\u662F 32 \u5B57\u8282 base64";
  if (type2 === "socks" && ["4", "4a"].includes(String(o.version ?? "5").toLowerCase())) return "\u4E0D\u652F\u6301 SOCKS4\uFF0C\u4EC5\u652F\u6301 SOCKS5";
  return "\u5B57\u6BB5\u7F3A\u5931\u6216\u65E0\u6548";
}
function parseSingBoxConfig(input, report) {
  let doc = input;
  if (typeof input === "string") {
    try {
      doc = JSON.parse(input);
    } catch {
      doc = yaml.load(input);
    }
  }
  const rawOuts = doc && Array.isArray(doc.outbounds) ? doc.outbounds : [];
  if (report) {
    report.outbounds = rawOuts.length;
    report.skipped = [];
  }
  for (const raw of rawOuts) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) report?.skipped.push({ tag: "", type: "", reason: "\u51FA\u7AD9\u914D\u7F6E\u4E0D\u662F\u5BF9\u8C61" });
  }
  const outs = rawOuts.filter((x) => x && typeof x === "object" && !Array.isArray(x));
  if (!outs.length) return { proxies: [], rules: [], groups: [] };
  const RESERVED = /* @__PURE__ */ new Set(["DIRECT", "REJECT", "REJECT-DROP", "PASS", "COMPATIBLE", "PROXY", "AUTO", "GLOBAL"]);
  const used = new Set(RESERVED);
  const uniqueName = (raw) => {
    const baseName = String(raw || "").trim() || "\u8282\u70B9";
    let name = baseName;
    let i = 2;
    while (used.has(name)) name = baseName + "-" + i++;
    used.add(name);
    return name;
  };
  const GROUP_TYPES = /* @__PURE__ */ new Set(["selector", "urltest"]);
  const SPECIAL = { direct: "DIRECT", block: "REJECT", reject: "REJECT" };
  const proxies = [];
  const nameByObj = /* @__PURE__ */ new Map();
  const specialTag = /* @__PURE__ */ new Map();
  for (const o of outs) {
    const type2 = String(o.type || "").toLowerCase();
    const tag = String(o.tag || "");
    if (type2 === "selector" || type2 === "urltest") {
      const name = uniqueName(tag || (type2 === "selector" ? "\u8282\u70B9\u9009\u62E9" : "\u81EA\u52A8\u9009\u62E9"));
      nameByObj.set(o, name);
      if (tag && !specialTag.has(tag)) specialTag.set(tag, name);
      continue;
    }
    if (SPECIAL[type2] || type2 === "dns") {
      if (tag) specialTag.set(tag, SPECIAL[type2] || "");
      continue;
    }
    const proxy = singBoxOutboundToProxy(o, uniqueName(tag || o.server || "\u8282\u70B9"));
    if (!proxy) {
      report?.skipped.push({ tag, type: String(o.type || ""), reason: explainSingBoxSkip(o) });
      continue;
    }
    proxies.push(proxy);
    nameByObj.set(o, proxy.name);
    if (tag && !specialTag.has(tag)) specialTag.set(tag, proxy.name);
  }
  const proxyNames = new Set(proxies.map((p) => p.name));
  const resolveRef = (ref) => {
    const r = String(ref || "");
    if (!r) return "";
    if (specialTag.has(r)) return specialTag.get(r) || "";
    const lower = SPECIAL[r.toLowerCase()];
    if (lower) return lower;
    return r;
  };
  const candidates = [];
  const allGroupNames = new Set(outs.filter((x) => GROUP_TYPES.has(String(x.type || "").toLowerCase())).map((x) => nameByObj.get(x)).filter(Boolean));
  for (const o of outs) {
    const type2 = String(o.type || "").toLowerCase();
    if (!GROUP_TYPES.has(type2)) continue;
    const name = nameByObj.get(o);
    if (!name) continue;
    const order = Array.isArray(o.outbounds) ? o.outbounds : [];
    let members = order.map(resolveRef).filter((m) => !!m && (proxyNames.has(m) || allGroupNames.has(m) || m === "DIRECT" || m === "REJECT" || m === "REJECT-DROP") && m !== name);
    members = Array.from(new Set(members));
    const def = resolveRef(o.default);
    if (def && members.includes(def)) members = [def, ...members.filter((m) => m !== def)];
    if (!members.length) continue;
    if (type2 === "selector") {
      candidates.push({ name, type: "select", proxies: members });
    } else {
      candidates.push({
        name,
        type: "url-test",
        proxies: members,
        url: o.url ? String(o.url) : DEFAULT_DELAY_TEST_URL,
        interval: sbDurationSeconds(o.interval, 300),
        ...Number.isFinite(Number(o.tolerance)) ? { tolerance: Number(o.tolerance) } : {}
      });
    }
  }
  const isLeafMember = (m) => proxyNames.has(m) || m === "DIRECT" || m === "REJECT" || m === "REJECT-DROP";
  const isUsableGroup = (m) => m !== "" && allGroupNames.has(m);
  for (const g of candidates) g.proxies = g.proxies.filter((m) => m !== g.name);
  const usable = /* @__PURE__ */ new Set();
  for (const g of candidates) {
    if (g.proxies.some(isLeafMember)) usable.add(g.name);
  }
  let changed = true;
  for (let pass = 0; changed && pass < 16; pass++) {
    changed = false;
    for (const g of candidates) {
      if (usable.has(g.name)) continue;
      if (g.proxies.some((m) => isUsableGroup(m) && usable.has(m))) {
        usable.add(g.name);
        changed = true;
      }
    }
  }
  const candidatesByName = new Map(candidates.map((g) => [g.name, g]));
  for (const g of candidates) {
    g.proxies = g.proxies.filter((m) => isLeafMember(m) || isUsableGroup(m) && usable.has(m) && m !== g.name);
  }
  const dfsState = /* @__PURE__ */ new Map();
  const visitGroup = (name) => {
    dfsState.set(name, 1);
    const g = candidatesByName.get(name);
    if (g) {
      for (const m of [...g.proxies]) {
        if (!isUsableGroup(m) || !candidatesByName.has(m)) continue;
        const st = dfsState.get(m) || 0;
        if (st === 1) {
          g.proxies = g.proxies.filter((x) => x !== m);
        } else if (st === 0) {
          visitGroup(m);
        }
      }
    }
    dfsState.set(name, 2);
  };
  for (const g of candidates) if (!dfsState.get(g.name)) visitGroup(g.name);
  const finalUsable = /* @__PURE__ */ new Set();
  for (const g of candidates) {
    if (g.proxies.some(isLeafMember)) finalUsable.add(g.name);
  }
  changed = true;
  for (let pass = 0; changed && pass < 16; pass++) {
    changed = false;
    for (const g of candidates) {
      if (finalUsable.has(g.name)) continue;
      if (g.proxies.some((m) => isUsableGroup(m) && finalUsable.has(m))) {
        finalUsable.add(g.name);
        changed = true;
      }
    }
  }
  const groups = candidates.filter((g) => finalUsable.has(g.name)).map((g) => {
    const members = g.proxies.filter((m) => isLeafMember(m) || isUsableGroup(m) && finalUsable.has(m) && m !== g.name);
    const out = { name: g.name, type: g.type, proxies: Array.from(new Set(members)) };
    if (g.type === "url-test") {
      out.url = g.url;
      out.interval = g.interval;
      if (typeof g.tolerance === "number") out.tolerance = g.tolerance;
    }
    return out;
  }).filter((g) => g.proxies.length > 0);
  return { proxies, rules: [], groups };
}
function normalizeWireguardShape(raw) {
  if (!raw || typeof raw !== "object") return raw;
  const t = String(raw.type || "").toLowerCase();
  if (t !== "wireguard" && t !== "amneziawg" && t !== "awg") return raw;
  const p = { ...raw };
  if (t !== "wireguard") p.type = "wireguard";
  if (!p["private-key"]) {
    const pk = p.private_key ?? p.privateKey ?? p["private_key"];
    if (pk) p["private-key"] = String(pk);
  }
  if (!p["public-key"]) {
    const qk = p.public_key ?? p.peer_public_key ?? p.peerPublicKey ?? p["peer-public-key"];
    if (qk) p["public-key"] = String(qk);
  }
  if (!p["amnezia-wg-option"]) {
    const ao = p.amnezia_wg_option ?? p.amneziaWgOption ?? p["amnezia_wg_option"];
    if (ao && typeof ao === "object") p["amnezia-wg-option"] = ao;
  }
  if (Array.isArray(p.peers) && p.peers.length === 1 && typeof p.peers[0] === "object") {
    const q = p.peers[0];
    if (!p.server && q.server) p.server = String(q.server);
    if (!p.port && q.port) p.port = Number(q.port);
    if (!p["public-key"]) {
      const x = q["public-key"] ?? q.public_key ?? q.peer_public_key;
      if (x) p["public-key"] = String(x);
    }
    if (!p["pre-shared-key"]) {
      const x = q["pre-shared-key"] ?? q.preshared_key ?? q.presharedkey;
      if (x) p["pre-shared-key"] = String(x);
    }
    if (!p["allowed-ips"] && Array.isArray(q["allowed-ips"])) p["allowed-ips"] = q["allowed-ips"];
    if (!p.reserved && Array.isArray(q.reserved)) p.reserved = q.reserved;
    delete p.peers;
  }
  const rawAddr = p.address ?? p.ip ?? p.ipv6;
  const list = Array.isArray(rawAddr) ? rawAddr.map(String) : rawAddr !== void 0 && rawAddr !== null && String(rawAddr).trim() ? String(rawAddr).split(/[,\s]+/) : [];
  if (list.length) {
    const v4 = list.find((a) => !a.includes(":"));
    const v6 = list.find((a) => a.includes(":"));
    if (v4) p.ip = v4;
    if (v6) p.ipv6 = v6;
  }
  delete p.address;
  return p;
}
function _subStripText(raw) {
  return String(raw || "").replace(/^\uFEFF/, "").replace(/[\u200B-\u200D\u2060]/g, "").trim();
}
function _subDecodePercent(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
function _subSplitCsv(s) {
  const out = [];
  let cur = "", quote = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      cur += c;
      if (c === quote) quote = "";
    } else if (c === '"' || c === "'") {
      quote = c;
      cur += c;
    } else if (c === ",") {
      out.push(cur.trim());
      cur = "";
    } else cur += c;
  }
  if (cur.trim() || out.length) out.push(cur.trim());
  return out;
}
function _subUnquote(s) {
  return String(s ?? "").trim().replace(/^["']|["']$/g, "").trim();
}
function _subSplitHostPort(hp) {
  const x = _subUnquote(hp).replace(/^https?:\/\//i, "").replace(/\/.*$/, "");
  if (x.startsWith("[")) {
    const m = x.match(/^\[([^\]]+)\]:(\d+)$/);
    if (m) return { server: m[1], port: Number(m[2]) };
  }
  const i = x.lastIndexOf(":");
  if (i <= 0) return { server: "", port: 0 };
  return { server: x.slice(0, i).replace(/^\[|\]$/g, ""), port: Number(x.slice(i + 1)) };
}
function _subIsTruthy(v) {
  return ["1", "true", "yes", "on"].includes(String(v ?? "").trim().toLowerCase());
}
function _subNormalizeList(list) {
  return (Array.isArray(list) ? list : []).filter((x) => x && typeof x === "object").map(normalizeWireguardShape).map(normalizeAdvancedShape).filter(isValidProxy);
}
function _subProviderProxies(doc) {
  const out = [];
  if (!doc || typeof doc !== "object") return out;
  const prov = doc["proxy-providers"] || doc.proxyProviders;
  if (!prov || typeof prov !== "object" || Array.isArray(prov)) return out;
  for (const key of Object.keys(prov)) {
    const p = prov[key];
    if (!p || typeof p !== "object") continue;
    if (Array.isArray(p.payload)) out.push(...p.payload);
    if (Array.isArray(p.proxies)) out.push(...p.proxies);
    if (p.payload && typeof p.payload === "object" && Array.isArray(p.payload.proxies)) out.push(...p.payload.proxies);
    if (p.payload && typeof p.payload === "string") {
      try {
        const d = yaml.load(p.payload);
        if (Array.isArray(d)) out.push(...d);
        else if (d && Array.isArray(d.proxies)) out.push(...d.proxies);
      } catch {
      }
    }
  }
  return out;
}
function _subXrayApplyStream(proxy, stream) {
  if (!stream || typeof stream !== "object") return;
  const security = String(stream.security || "").trim().toLowerCase();
  const network = String(stream.network || "tcp").trim().toLowerCase();
  if (security === "tls" || security === "reality") {
    proxy.tls = true;
    const ts = security === "reality" ? stream.realitySettings || stream.reality || {} : stream.tlsSettings || stream.tls || {};
    const names = ts.serverNames || ts.serverName || ts.sni || ts.peekSni;
    const sni = Array.isArray(names) ? names[0] : names;
    if (sni) proxy.servername = String(sni);
    if (Array.isArray(ts.alpn) && ts.alpn.length) proxy.alpn = ts.alpn.map(String);
    const fp = ts.fingerprint || ts.fp;
    if (fp) proxy["client-fingerprint"] = String(fp);
    if (ts.allowInsecure === true || ts.allowInsecure === "true" || ts.skipCertVerify === true) proxy["skip-cert-verify"] = true;
    if (security === "reality") {
      const pbk = ts.publicKey || ts.public_key || ts.pbk || "";
      const sid = ts.shortId || ts.short_id || ts.sid || "";
      if (pbk && /^[A-Za-z0-9+/_=-]{40,}$/.test(String(pbk))) {
        proxy["reality-opts"] = { "public-key": String(pbk), "short-id": String(sid) };
      }
    }
  }
  if (network === "ws" || network === "websocket") {
    const w = stream.wsSettings || stream.ws || {};
    const ws = { path: w.path || "/" };
    const host = w.host || w.headers && (w.headers.Host || w.headers.host || w.headers.hostname);
    if (host) ws.headers = { Host: Array.isArray(host) ? host.join(",") : String(host) };
    if (w.maxEarlyData > 0) {
      ws["max-early-data"] = Number(w.maxEarlyData);
      ws["early-data-header-name"] = "Sec-WebSocket-Protocol";
    }
    proxy.network = "ws";
    proxy["ws-opts"] = ws;
  } else if (network === "grpc") {
    const g = stream.grpcSettings || stream.grpc || {};
    proxy.network = "grpc";
    proxy["grpc-opts"] = { "grpc-service-name": String(g.serviceName || g.service_name || "") };
  } else if (network === "httpupgrade") {
    const h = stream.httpupgradeSettings || stream.httpupgrade || {};
    const ws = { path: h.path || "/", "v2ray-http-upgrade": true };
    const host = h.host || h.headers && (h.headers.Host || h.headers.host);
    if (host) ws.headers = { Host: Array.isArray(host) ? host.join(",") : String(host) };
    proxy.network = "ws";
    proxy["ws-opts"] = ws;
  } else if (network === "xhttp" || network === "splithttp") {
    const x = stream.xhttpSettings || stream.splithttpSettings || stream.xhttp || {};
    const xo = { path: x.path || "/" };
    const host = x.host || x.headers && (x.headers.Host || x.headers.host);
    if (host) xo.host = Array.isArray(host) ? host.join(",") : String(host);
    if (x.mode) xo.mode = String(x.mode);
    proxy.network = "xhttp";
    proxy["xhttp-opts"] = xo;
  } else if (network === "h2" || network === "http") {
    const hp = stream.httpSettings || stream.http || stream.h2Settings || {};
    const host = hp.host || hp.headers && (hp.headers.Host || hp.headers.host);
    const hosts = Array.isArray(host) ? host.map(String) : host ? String(host).split(",").map((v) => v.trim()).filter(Boolean) : [];
    if (network === "h2") {
      const h2 = { path: hp.path || "/" };
      if (hosts.length) h2.host = hosts;
      proxy.network = "h2";
      proxy["h2-opts"] = h2;
    } else {
      const ho = { path: [hp.path || "/"] };
      if (hosts.length) ho.headers = { Host: hosts };
      proxy.network = "http";
      proxy["http-opts"] = ho;
    }
  } else if (network === "tcp" || network === "raw") {
    const tcp = stream.rawSettings || stream.tcpSettings || {};
    const hdr = tcp.header || {};
    if (String(hdr.type || "").toLowerCase() === "http") {
      const req = hdr.request || {};
      const hp = { path: Array.isArray(req.path) && req.path.length ? req.path.map(String) : [req.path || "/"] };
      const host = req.headers && (req.headers.Host || req.headers.host);
      if (host) hp.headers = { Host: Array.isArray(host) ? host.map(String) : [String(host)] };
      proxy.network = "http";
      proxy["http-opts"] = hp;
    }
  } else if (network && network !== "tcp" && network !== "none") {
    proxy.network = network;
  }
}
function parseXrayConfig(input) {
  const doc = input && typeof input === "object" ? input : {};
  const outbounds = Array.isArray(doc.outbounds) ? doc.outbounds : [];
  const out = [];
  for (const o of outbounds) {
    if (!o || typeof o !== "object") continue;
    const protocol = String(o.protocol || "").trim().toLowerCase();
    if (!protocol || o.type) continue;
    if (["freedom", "blackhole", "dns", "loopback", "selector", "urltest", "loadbalance"].includes(protocol)) continue;
    const st = o.settings && typeof o.settings === "object" ? o.settings : {};
    const stream = o.streamSettings && typeof o.streamSettings === "object" ? o.streamSettings : {};
    const tag = String(o.tag || "").trim();
    let p = null;
    if (protocol === "vmess" || protocol === "vless") {
      const vnext = Array.isArray(st.vnext) && st.vnext[0] ? st.vnext[0] : null;
      const user = vnext && Array.isArray(vnext.users) && vnext.users[0] ? vnext.users[0] : st.user || {};
      const server = String(vnext && vnext.address || st.address || "").trim();
      const port = Number(vnext && vnext.port || st.port || 0);
      if (!server || !port) continue;
      if (protocol === "vmess") {
        const scy = String(user.security || "auto").toLowerCase();
        p = {
          name: tag || "vmess-" + (out.length + 1),
          type: "vmess",
          server,
          port,
          uuid: String(user.id || user.uuid || ""),
          alterId: Number(user.alterId || 0),
          cipher: /^(aes-128-gcm|chacha20-poly1305|none|zero)$/.test(scy) ? scy : "auto",
          udp: true
        };
      } else {
        p = {
          name: tag || "vless-" + (out.length + 1),
          type: "vless",
          server,
          port,
          uuid: String(user.id || user.uuid || ""),
          udp: true
        };
        if (user.flow) p.flow = String(user.flow);
        if (user.encryption && String(user.encryption).toLowerCase() !== "none") p.encryption = String(user.encryption);
      }
      _subXrayApplyStream(p, stream);
    } else if (protocol === "trojan") {
      const srv = Array.isArray(st.servers) && st.servers[0] ? st.servers[0] : st;
      const server = String(srv.address || srv.server || "").trim();
      const port = Number(srv.port || 0);
      const password = String(srv.password || "");
      if (!server || !port || !password) continue;
      p = { name: tag || "trojan-" + (out.length + 1), type: "trojan", server, port, password, udp: true };
      _subXrayApplyStream(p, stream);
    } else if (protocol === "shadowsocks") {
      const srv = Array.isArray(st.servers) && st.servers[0] ? st.servers[0] : st;
      const server = String(srv.address || srv.server || "").trim();
      const port = Number(srv.port || 0);
      const method = String(srv.method || srv.cipher || "");
      const password = String(srv.password || "");
      if (!server || !port || !method || !password) continue;
      p = { name: tag || "ss-" + (out.length + 1), type: "ss", server, port, cipher: method, password, udp: true };
    } else if (protocol === "socks" || protocol === "http") {
      const srv = Array.isArray(st.servers) && st.servers[0] ? st.servers[0] : st;
      const users = Array.isArray(srv.users) && srv.users[0] ? srv.users : Array.isArray(st.users) && st.users[0] ? st.users : [];
      const user0 = users[0] || {};
      const server = String(srv.address || srv.server || st.address || "").trim();
      const port = Number(srv.port || st.port || 0);
      const username = String(user0.user || user0.username || srv.username || st.username || "");
      const password = String(user0.pass || user0.password || srv.password || st.password || "");
      if (!server || !port || protocol === "socks" && !username && !password) continue;
      p = {
        name: tag || protocol + "-" + (out.length + 1),
        type: protocol === "socks" ? "socks5" : "http",
        server,
        port,
        udp: protocol === "socks"
      };
      if (username) p.username = username;
      if (password) p.password = password;
      if (protocol === "http") {
        _subXrayApplyStream(p, stream);
        if (p.tls && !p.sni) p.sni = p.servername || "";
      } else if (String(stream.security || "").toLowerCase() === "tls") {
        p.tls = true;
      }
      if (p.sni === "") delete p.sni;
    } else if (protocol === "wireguard") {
      const peer = Array.isArray(st.peers) && st.peers[0] ? st.peers[0] : null;
      const secret = st.secretKey || st.secret_key || st.privateKey || "";
      if (!peer || !secret || !peer.publicKey) continue;
      const ep = _subSplitHostPort(String(peer.endpoint || ""));
      if (!ep.server || !ep.port) continue;
      p = {
        name: tag || "wireguard-" + (out.length + 1),
        type: "wireguard",
        server: ep.server,
        port: ep.port,
        "private-key": String(secret),
        "public-key": String(peer.publicKey),
        udp: true
      };
      const addrs = Array.isArray(st.address) ? st.address.map(String) : st.address ? [String(st.address)] : [];
      const v4 = addrs.find((a) => !a.includes(":"));
      const v6 = addrs.find((a) => a.includes(":"));
      if (v4) p.ip = v4.replace(/\/\d+$/, "");
      if (v6) p.ipv6 = v6.replace(/\/\d+$/, "");
      if (st.mtu) p.mtu = Number(st.mtu);
      const reserved = Array.isArray(peer.reserved) && peer.reserved.length === 3 ? peer.reserved.map(Number) : null;
      if (reserved && reserved.every((n) => Number.isFinite(n))) p.reserved = reserved;
    }
    if (p && p.server) out.push(p);
  }
  return _subNormalizeList(out);
}
function _subParseSurgeLine(line) {
  const eq = line.indexOf("=");
  if (eq <= 0) return null;
  const name = line.slice(0, eq).trim();
  if (!name || name.startsWith("#") || name.startsWith(";") || name.startsWith("//")) return null;
  const parts = _subSplitCsv(line.slice(eq + 1).trim());
  if (parts.length < 3) return null;
  const typeRaw = _subUnquote(parts[0]).toLowerCase();
  const typeMap = {
    shadowsocks: "ss",
    shadowsocksr: "ssr",
    socks: "socks5",
    socks5: "socks5",
    http: "http",
    https: "http",
    vmess: "vmess",
    vless: "vless",
    trojan: "trojan",
    hysteria: "hysteria",
    hysteria2: "hysteria2",
    hy2: "hysteria2",
    tuic: "tuic",
    snell: "snell",
    anytls: "anytls",
    wireguard: "wireguard"
  };
  const type2 = typeMap[typeRaw] || typeRaw;
  const server = _subUnquote(parts[1]);
  const port = Number(_subUnquote(parts[2]));
  if (!server || !Number.isFinite(port) || port <= 0 || port > 65535) return null;
  const kv = {};
  const flags = /* @__PURE__ */ new Set();
  let posCipher = "", posPassword = "";
  for (let i = 3; i < parts.length; i++) {
    const r = parts[i];
    const j = r.indexOf("=");
    if (j > 0) kv[r.slice(0, j).trim().toLowerCase()] = _subUnquote(r.slice(j + 1));
    else if (r) {
      flags.add(_subUnquote(r).toLowerCase());
      if (i === 3 && !posCipher) posCipher = _subUnquote(r);
      else if (i === 4 && !posPassword) posPassword = _subUnquote(r);
    }
  }
  const val = (...keys) => {
    for (const k of keys) {
      if (kv[k] !== void 0 && kv[k] !== "") return kv[k];
    }
    return "";
  };
  const truthy = (k) => _subIsTruthy(kv[k]) || flags.has(k);
  const p = { name, type: type2, server, port, udp: true };
  if (typeRaw === "https") p.tls = true;
  if (type2 === "ss") {
    p.cipher = val("encrypt-method", "method", "cipher") || posCipher;
    p.password = val("password") || posPassword;
    if (!p.cipher || !p.password) return null;
    const obfs2 = val("obfs");
    if (obfs2 && obfs2 !== "plain" && obfs2 !== "none") {
      p.plugin = "obfs";
      p["plugin-opts"] = { mode: obfs2 === "tls" ? "tls" : "http" };
      if (val("obfs-host")) p["plugin-opts"].host = val("obfs-host");
    }
  } else if (type2 === "ssr") {
    p.cipher = val("encrypt-method", "method", "cipher") || posCipher;
    p.password = val("password") || posPassword;
    p.protocol = val("protocol") || "origin";
    p.obfs = val("obfs") || "plain";
    if (!p.cipher || !p.password) return null;
    if (val("protocol-param", "protoparam")) p["protocol-param"] = val("protocol-param", "protoparam");
    if (val("obfs-param", "obfsparam")) p["obfs-param"] = val("obfs-param", "obfsparam");
  } else if (type2 === "vmess") {
    p.uuid = val("username", "uuid", "id");
    if (!p.uuid) return null;
    p.alterId = Number(val("vmess-aeid", "alterid", "aid") || 0) || 0;
    const c = val("encrypt-method", "method", "cipher");
    p.cipher = /^(auto|aes-128-gcm|chacha20-poly1305|none|zero)$/i.test(c) ? c.toLowerCase() : "auto";
  } else if (type2 === "vless") {
    p.uuid = val("username", "uuid", "id");
    if (!p.uuid) return null;
    if (val("flow")) p.flow = val("flow");
  } else if (type2 === "trojan") {
    p.password = val("password");
    if (!p.password) return null;
    p.tls = true;
  } else if (type2 === "hysteria") {
    p["auth-str"] = val("auth", "auth-str", "password");
    if (!p["auth-str"]) return null;
    if (val("upmbps", "up")) p.up = val("upmbps", "up");
    if (val("downmbps", "down")) p.down = val("downmbps", "down");
    if (val("protocol")) p.protocol = val("protocol");
    if (val("obfs") && val("obfs") !== "none") p.obfs = val("obfs");
  } else if (type2 === "hysteria2") {
    p.password = val("password", "auth");
    if (!p.password) return null;
    p.tls = true;
    if (val("obfs") && val("obfs") !== "none") {
      p.obfs = val("obfs");
      if (val("obfs-password")) p["obfs-password"] = val("obfs-password");
    }
    if (val("ports", "mport")) p.ports = val("ports", "mport");
    if (Number(val("up")) > 0) p.up = Number(val("up"));
    if (Number(val("down")) > 0) p.down = Number(val("down"));
  } else if (type2 === "tuic") {
    const token = val("token");
    const uuid = val("uuid", "username");
    const pw = val("password");
    if (uuid && pw) {
      p.uuid = uuid;
      p.password = pw;
    } else if (token) p.token = token;
    else return null;
    p.tls = true;
    if (val("congestion-controller", "congestion_control")) p["congestion-controller"] = val("congestion-controller", "congestion_control");
    if (val("udp-relay-mode", "udp_relay_mode")) p["udp-relay-mode"] = val("udp-relay-mode", "udp_relay_mode");
  } else if (type2 === "snell") {
    p.psk = val("psk", "password");
    if (!p.psk) return null;
    const v = Number(val("version"));
    if (Number.isFinite(v) && v > 0) p.version = v;
    const obfs2 = val("obfs");
    if (obfs2) {
      const oo = { mode: obfs2 };
      if (val("obfs-host")) oo.host = val("obfs-host");
      p["obfs-opts"] = oo;
    }
  } else if (type2 === "socks5" || type2 === "http") {
    if (val("username", "user")) p.username = val("username", "user");
    if (val("password")) p.password = val("password");
  } else if (type2 === "anytls") {
    p.password = val("password");
    if (!p.password) return null;
    p.tls = true;
  } else {
    return null;
  }
  const obfs = String(val("obfs")).toLowerCase();
  const netStr = String(val("network", "net")).toLowerCase();
  const ws = truthy("ws") || truthy("websocket") || netStr === "ws" || netStr === "wss" || obfs === "ws" || obfs === "wss";
  const tls3 = truthy("tls") || obfs === "wss" || obfs === "over-tls" || p.tls === true || type2 === "trojan" && !truthy("notls");
  if (tls3) p.tls = true;
  if (type2 === "http" && truthy("tls")) p.tls = true;
  if (ws) {
    const wpath = val("ws-path", "path", "obfs-uri") || "/";
    let hostHeader = val("ws-headers-host", "ws-host", "obfs-host", "ws-host");
    const wsh = val("ws-headers");
    if (wsh) {
      const hm = wsh.match(/host\s*:\s*([^|,;]+)/i);
      if (hm) hostHeader = hm[1].trim();
      else if (!hostHeader) hostHeader = wsh.trim();
    }
    if (!hostHeader) hostHeader = val("host");
    const wso = { path: wpath };
    if (hostHeader) wso.headers = { Host: hostHeader };
    p.network = "ws";
    p["ws-opts"] = wso;
  } else if (netStr === "grpc") {
    p.network = "grpc";
    p["grpc-opts"] = { "grpc-service-name": val("grpc-service-name", "service-name") || "" };
  } else if (netStr === "h2") {
    const h2 = { path: val("path") || "/" };
    const hh = val("host", "ws-host");
    if (hh) h2.host = hh.split(",").map((x) => x.trim()).filter(Boolean);
    p.network = "h2";
    p["h2-opts"] = h2;
  }
  const sni = val("sni", "tls-host", "peer", "servername");
  if (sni) {
    if (["trojan", "hysteria2", "anytls", "tuic", "snell", "hysteria"].includes(type2)) p.sni = sni;
    else p.servername = sni;
  }
  const tlsVerify = kv["tls-verification"];
  if (truthy("skip-cert-verify") || tlsVerify !== void 0 && ["0", "false", "no"].includes(tlsVerify.toLowerCase())) p["skip-cert-verify"] = true;
  const alpn = val("alpn");
  if (alpn) p.alpn = alpn.split(",").map((x) => x.trim()).filter(Boolean);
  const fp = val("fingerprint", "client-fingerprint");
  if (fp) p["client-fingerprint"] = fp;
  const pbk = val("public-key", "pbk", "reality-opts-public-key");
  if (pbk && type2 === "vless") p["reality-opts"] = { "public-key": pbk, "short-id": val("short-id", "sid", "reality-opts-short-id") };
  if (truthy("udp-relay") || truthy("udp")) p.udp = true;
  return p;
}
function _subParseQuantumultLine(line) {
  const m = line.match(/^\s*(shadowsocksr|shadowsocks|vmess|vless|trojan|hysteria2|hysteria|tuic|anytls|snell|socks5|socks|https?)\s*=\s*(.+)$/i);
  if (!m) return null;
  const typeRaw = m[1].toLowerCase();
  const typeMap = {
    shadowsocks: "ss",
    shadowsocksr: "ssr",
    socks: "socks5",
    socks5: "socks5",
    http: "http",
    https: "http",
    vmess: "vmess",
    vless: "vless",
    trojan: "trojan",
    hysteria: "hysteria",
    hysteria2: "hysteria2",
    tuic: "tuic",
    anytls: "anytls",
    snell: "snell"
  };
  const type2 = typeMap[typeRaw] || typeRaw;
  const parts = _subSplitCsv(m[2]);
  if (!parts.length) return null;
  const hp = _subSplitHostPort(parts[0]);
  if (!hp.server || !hp.port) return null;
  const kv = {};
  for (const r of parts.slice(1)) {
    const j = r.indexOf("=");
    if (j > 0) kv[r.slice(0, j).trim().toLowerCase()] = _subUnquote(r.slice(j + 1));
  }
  const val = (...keys) => {
    for (const k of keys) {
      if (kv[k] !== void 0 && kv[k] !== "") return kv[k];
    }
    return "";
  };
  const tag = val("tag") || "qx-node";
  const p = { name: tag, type: type2, server: hp.server, port: hp.port, udp: true };
  if (typeRaw === "https") p.tls = true;
  if (type2 === "ss") {
    p.cipher = val("method", "encrypt-method", "cipher");
    p.password = val("password");
    if (!p.cipher || !p.password) return null;
    const obfs2 = val("obfs");
    if (obfs2 && obfs2 !== "plain" && obfs2 !== "none") {
      p.plugin = "obfs";
      p["plugin-opts"] = { mode: /tls/i.test(obfs2) ? "tls" : "http" };
      if (val("obfs-host")) p["plugin-opts"].host = val("obfs-host");
    }
  } else if (type2 === "ssr") {
    p.cipher = val("method", "encrypt-method", "cipher");
    p.password = val("password");
    if (!p.cipher || !p.password) return null;
    p.protocol = val("ssr-protocol", "protocol") || "origin";
    p.obfs = val("obfs") || "plain";
    if (val("ssr-protocol-param", "protocol-param")) p["protocol-param"] = val("ssr-protocol-param", "protocol-param");
    if (val("obfs-host", "obfs-param")) p["obfs-param"] = val("obfs-host", "obfs-param");
  } else if (type2 === "vmess") {
    p.uuid = val("password", "username", "uuid", "id");
    if (!p.uuid) return null;
    p.alterId = Number(val("aeid", "alterid", "aid") || 0) || 0;
    const c = val("method", "encrypt-method", "cipher", "security");
    p.cipher = /^(auto|aes-128-gcm|chacha20-poly1305|none|zero)$/i.test(c) ? c.toLowerCase() : "auto";
  } else if (type2 === "vless") {
    p.uuid = val("password", "username", "uuid", "id");
    if (!p.uuid) return null;
    if (val("flow")) p.flow = val("flow");
  } else if (type2 === "trojan") {
    p.password = val("password");
    if (!p.password) return null;
    p.tls = true;
  } else if (type2 === "hysteria") {
    p["auth-str"] = val("auth", "auth-str", "password");
    if (!p["auth-str"]) return null;
    if (val("upmbps", "up")) p.up = val("upmbps", "up");
    if (val("downmbps", "down")) p.down = val("downmbps", "down");
  } else if (type2 === "hysteria2") {
    p.password = val("password", "auth");
    if (!p.password) return null;
    p.tls = true;
    if (val("obfs") && val("obfs") !== "none") {
      p.obfs = val("obfs");
      if (val("obfs-password")) p["obfs-password"] = val("obfs-password");
    }
    if (Number(val("up")) > 0) p.up = Number(val("up"));
    if (Number(val("down")) > 0) p.down = Number(val("down"));
  } else if (type2 === "tuic") {
    const token = val("token");
    const uuid = val("uuid", "username");
    const pw = val("password");
    if (uuid && pw) {
      p.uuid = uuid;
      p.password = pw;
    } else if (token) p.token = token;
    else return null;
    p.tls = true;
  } else if (type2 === "snell") {
    p.psk = val("psk", "password");
    if (!p.psk) return null;
    const v = Number(val("version"));
    if (Number.isFinite(v) && v > 0) p.version = v;
    if (val("obfs")) {
      p["obfs-opts"] = { mode: val("obfs") };
      if (val("obfs-host")) p["obfs-opts"].host = val("obfs-host");
    }
  } else if (type2 === "anytls") {
    p.password = val("password");
    if (!p.password) return null;
    p.tls = true;
  } else if (type2 === "socks5" || type2 === "http") {
    if (val("username", "user")) p.username = val("username", "user");
    if (val("password")) p.password = val("password");
    if (val("over-tls") === "true" || val("tls") === "true") p.tls = true;
  } else return null;
  const obfs = val("obfs").toLowerCase();
  const ws = obfs === "ws" || obfs === "wss" || val("network").toLowerCase() === "ws";
  const tls3 = p.tls === true || obfs === "over-tls" || obfs === "wss" || val("tls") === "true";
  if (tls3) p.tls = true;
  if (ws) {
    const wso = { path: val("obfs-uri", "ws-path", "path") || "/" };
    const wh = val("obfs-host", "ws-host", "host", "tls-host");
    if (wh) wso.headers = { Host: wh };
    p.network = "ws";
    p["ws-opts"] = wso;
  }
  if (["trojan", "hysteria2", "anytls", "tuic", "snell", "hysteria"].includes(type2)) {
    const sni = val("tls-host", "sni", "peer");
    if (sni) p.sni = sni;
  } else {
    const sni = val("tls-host", "sni", "peer");
    if (sni) p.servername = sni;
  }
  const tv = val("tls-verification");
  if (tv && ["0", "false", "no"].includes(tv.toLowerCase())) p["skip-cert-verify"] = true;
  const alpn = val("alpn");
  if (alpn) p.alpn = alpn.split(",").map((x) => x.trim()).filter(Boolean);
  return p;
}
function _subIniProxies(text) {
  const out = [];
  let inProxy = false;
  const lines = text.split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || line.startsWith(";") || line.startsWith("//")) continue;
    if (/^\[.+\]$/.test(line)) {
      const sec = line.toLowerCase();
      inProxy = /^\[(proxy|proxies|server_local|servers)\]$/.test(sec) || /\bproxy\b/.test(sec);
      continue;
    }
    if (/^(shadowsocksr?|vmess|vless|trojan|hysteria2?|tuic|anytls|snell|socks5?|https?)\s*=/i.test(line)) {
      const q = _subParseQuantumultLine(line);
      if (q) out.push(q);
      continue;
    }
    if (inProxy || /^\s*[^=[]+\s*=\s*(?:ss|ssr|vmess|vless|trojan|hysteria2?|tuic|snell|socks5|https?|shadowsocks|shadowsocksr)\s*,/i.test(line)) {
      const g = _subParseSurgeLine(line);
      if (g) out.push(g);
    }
  }
  return _subNormalizeList(out);
}
function _subUriLines(text) {
  const out = [];
  const findRe = /(?:^|\s)((?:vmess|vless|ss|ssr|trojan|hysteria2?|hy2?|tuic|anytls|snell|socks5h?|socks|https?|wireguard|awg|amneziawg|ssh|mieru):\/\/[^\s]+)/i;
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.trim().replace(/^\uFEFF/, "");
    if (!line || line.startsWith("#") || line.startsWith(";") || line.startsWith("//")) continue;
    if (/\s/.test(line)) {
      const m = line.match(findRe);
      if (m) line = m[1];
    }
    if (!PROTO_URI_RE.test(line) && /%3A%2F%2F/i.test(line)) line = _subDecodePercent(line);
    if (!PROTO_URI_RE.test(line)) continue;
    if (/^ssd:\/\//i.test(line)) {
      out.push(...parseSsd(line));
      continue;
    }
    const p = parseNodeUri(line);
    if (p) out.push(p);
  }
  return out;
}
function _subLooksLikeDecoded(d, depth = 0) {
  const t = _subStripText(d);
  if (!t) return false;
  if (PROTO_URI_RE.test(t) || /^ssd:\/\//i.test(t)) return true;
  const flat = t.replace(/\s+/g, "");
  if (depth < 2 && /^[A-Za-z0-9+/_=-]{8,}$/.test(flat)) {
    try {
      const inner = _subStripText(b64DecodeLoose(flat));
      if (inner && inner !== t) return _subLooksLikeDecoded(inner, depth + 1);
    } catch {
    }
  }
  if (/^\s*(proxies|outbounds|proxy-providers|Proxy|Proxy Group|Server)\s*:/mi.test(t)) return true;
  if (/^\s*[[{]/.test(t)) return true;
  if (/^\s*\[(Proxy|server_local|Proxy Group|Rule)\]/mi.test(t)) return true;
  if (/^\s*(shadowsocksr?|vmess|vless|trojan|hysteria2?|tuic|anytls|snell|socks5?|https?)\s*=/mi.test(t)) return true;
  if (/^\s*[^=\n]+\s*=\s*(ss|ssr|vmess|vless|trojan|hysteria2?|tuic|snell|socks5|https?|shadowsocks|shadowsocksr)\s*,/mi.test(t)) return true;
  return false;
}
function _subDecodeB64Candidate(text) {
  const raw = text.trim();
  const cands = [raw];
  const pct = _subDecodePercent(raw);
  if (pct !== raw) cands.push(pct);
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const b64LineRe = /^[A-Za-z0-9+/_=-]+$/;
  const b64Lines = lines.filter((l) => b64LineRe.test(l) && l.length >= 8);
  if (b64Lines.length > 1) cands.push(b64Lines.join(""));
  const tokens = raw.match(/[A-Za-z0-9+/_=-]{24,}/g) || [];
  for (const tok of Array.from(new Set(tokens)).sort((a, b) => b.length - a.length).slice(0, 4)) cands.push(tok);
  const seen = /* @__PURE__ */ new Set();
  for (const c of cands) {
    const clean = c.replace(/\s+/g, "");
    if (!clean || clean.length < 8 || seen.has(clean)) continue;
    seen.add(clean);
    if (!/^[A-Za-z0-9+/_=-]+$/.test(clean)) continue;
    let dec = "";
    try {
      dec = b64DecodeLoose(clean);
    } catch {
      continue;
    }
    const d = _subStripText(dec);
    if (!d || d === raw) continue;
    if (_subLooksLikeDecoded(d)) return d;
  }
  return null;
}
function _subParseInner(text, depth) {
  const t = _subStripText(text);
  if (!t || depth > 3) return null;
  let yamlDoc = null;
  try {
    yamlDoc = yaml.load(t, { json: true });
  } catch {
  }
  if (yamlDoc && typeof yamlDoc === "object") {
    if (Array.isArray(yamlDoc)) {
      const valid = _subNormalizeList(yamlDoc);
      if (valid.length) return { proxies: valid, rules: [], groups: [] };
    } else {
      if (Array.isArray(yamlDoc.proxies) && yamlDoc.proxies.length) {
        const rawProxies = yamlDoc.proxies.map(normalizeWireguardShape).map(normalizeAdvancedShape);
        const valid = rawProxies.filter(isValidProxy);
        if (valid.length) {
          return {
            proxies: valid,
            rules: Array.isArray(yamlDoc.rules) ? yamlDoc.rules : [],
            groups: Array.isArray(yamlDoc["proxy-groups"]) ? yamlDoc["proxy-groups"] : []
          };
        }
        const rawTypes = Array.from(new Set(rawProxies.map((x) => normalizeProxyType(x && x.type)).filter(Boolean)));
        const badTypes = rawTypes.filter((x) => !MIHOMO_PROXY_TYPES.has(String(x)));
        if (badTypes.length) {
          throw new Error("\u8BA2\u9605\u4E2D\u7684\u8282\u70B9\u534F\u8BAE\u6682\u4E0D\u652F\u6301\uFF1A" + badTypes.join("\u3001") + "\uFF08\u5F53\u524D\u5185\u6838\u652F\u6301 " + Array.from(MIHOMO_PROXY_TYPES).join(" / ") + "\uFF09");
        }
        throw new Error("\u8BA2\u9605\u4E2D\u7684\u8282\u70B9\u7F3A\u5C11\u5FC5\u8981\u5B57\u6BB5\uFF08\u670D\u52A1\u5668 / \u7AEF\u53E3 / \u51ED\u636E\u7B49\uFF09\uFF0C\u65E0\u6CD5\u751F\u6210\u53EF\u7528\u914D\u7F6E");
      }
      const provProxies = _subProviderProxies(yamlDoc);
      if (provProxies.length) {
        const valid = _subNormalizeList(provProxies);
        if (valid.length) {
          return {
            proxies: valid,
            rules: Array.isArray(yamlDoc.rules) ? yamlDoc.rules : [],
            groups: Array.isArray(yamlDoc["proxy-groups"]) ? yamlDoc["proxy-groups"] : []
          };
        }
      }
      if (Array.isArray(yamlDoc.outbounds) && yamlDoc.outbounds.length) {
        const hasType = yamlDoc.outbounds.some((o) => o && typeof o === "object" && o.type);
        if (hasType) {
          const sb = parseSingBoxConfig(yamlDoc);
          if (sb.proxies.length) return sb;
        }
        const xr = parseXrayConfig(yamlDoc);
        if (xr.length) return { proxies: xr, rules: Array.isArray(yamlDoc.rules) ? yamlDoc.rules : [], groups: [] };
        if (!hasType) {
          const sb = parseSingBoxConfig(yamlDoc);
          if (sb.proxies.length) return sb;
        }
      }
    }
  } else if (yamlDoc === null || typeof yamlDoc !== "object") {
    try {
      const j = JSON.parse(t);
      if (j && typeof j === "object") {
        if (Array.isArray(j)) {
          const v = _subNormalizeList(j);
          if (v.length) return { proxies: v, rules: [], groups: [] };
        }
        if (Array.isArray(j.proxies) && j.proxies.length) {
          const v = _subNormalizeList(j.proxies);
          if (v.length) return { proxies: v, rules: Array.isArray(j.rules) ? j.rules : [], groups: Array.isArray(j["proxy-groups"]) ? j["proxy-groups"] : [] };
        }
        if (Array.isArray(j.outbounds) && j.outbounds.length) {
          const sb = parseSingBoxConfig(j);
          if (sb.proxies.length) return sb;
          const xr = parseXrayConfig(j);
          if (xr.length) return { proxies: xr, rules: Array.isArray(j.rules) ? j.rules : [], groups: [] };
        }
        const pv = _subProviderProxies(j);
        if (pv.length) {
          const v = _subNormalizeList(pv);
          if (v.length) return { proxies: v, rules: Array.isArray(j.rules) ? j.rules : [], groups: Array.isArray(j["proxy-groups"]) ? j["proxy-groups"] : [] };
        }
      }
    } catch {
    }
  }
  if (/%[0-9a-f]{2}/i.test(t) && (/%3A%2F%2F/i.test(t) || /%0D|%0A/i.test(t) || /%2F%2F/i.test(t))) {
    const dec = _subStripText(_subDecodePercent(t));
    if (dec && dec !== t) {
      const r = _subParseInner(dec, depth + 1);
      if (r && r.proxies.length) return r;
    }
  }
  if (/^ssd:\/\//i.test(t)) {
    const proxies = parseSsd(t);
    if (proxies.length) return { proxies, rules: [], groups: [] };
  }
  const uris = _subUriLines(t);
  if (uris.length) return { proxies: uris, rules: [], groups: [] };
  const ini = _subIniProxies(t);
  if (ini.length) return { proxies: ini, rules: [], groups: [] };
  if (depth < 3) {
    const dec = _subDecodeB64Candidate(t);
    if (dec) {
      const r = _subParseInner(dec, depth + 1);
      if (r && r.proxies.length) return r;
    }
  }
  return null;
}
function parseSubscriptionText(text) {
  const t = _subStripText(text);
  if (!t) return { proxies: [], rules: [], groups: [] };
  try {
    const r = _subParseInner(t, 0);
    if (r && r.proxies.length) return r;
  } catch (e) {
    if (e && typeof e.message === "string" && /^订阅/.test(e.message)) throw e;
  }
  throw new Error("\u65E0\u6CD5\u8BC6\u522B\u7684\u8BA2\u9605\u683C\u5F0F\uFF08\u652F\u6301 Clash / mihomo YAML\u3001sing-box / V2Ray / Xray JSON\u3001Surge / Quantumult X \u914D\u7F6E\u3001base64 \u5217\u8868\u3001SSD\u3001\u88F8 URI\uFF1AVMess/VLESS/SS/SSR/Trojan/Hysteria/Hysteria2/TUIC/AnyTLS/Snell/SOCKS5/HTTP/WireGuard/AmneziaWG/SSH\uFF09");
}
var MIHOMO_PROXY_TYPES = /* @__PURE__ */ new Set([
  "ss",
  "ssr",
  "vmess",
  "vless",
  "trojan",
  "hysteria",
  "hysteria2",
  "tuic",
  "anytls",
  "snell",
  "wireguard",
  "http",
  "socks5",
  "mieru",
  "zerotier",
  "ssh",
  "masque",
  "openvpn"
]);
function normalizeProxyType(rawType) {
  let t = String(rawType || "").trim().toLowerCase();
  if (t === "shadowsocks") t = "ss";
  else if (t === "shadowsocksr") t = "ssr";
  else if (t === "socks") t = "socks5";
  else if (t === "amneziawg" || t === "awg") t = "wireguard";
  else if (t === "zero-tier" || t === "zerotier-one") t = "zerotier";
  return t;
}
function normalizeAdvancedShape(raw) {
  if (!raw || typeof raw !== "object") return raw;
  const origType = String(raw.type || "").trim();
  const t = normalizeProxyType(origType);
  if (!t) return raw;
  if (t !== "zerotier" && t !== "mieru") {
    return origType === t ? raw : { ...raw, type: t };
  }
  const p = { ...raw, type: t };
  if (t === "zerotier") {
    p.network = String(p.network ?? p.networkId ?? p.network_id ?? "").trim().toLowerCase();
    if (p["identity-secret"] === void 0) {
      const sec = p.identity_secret ?? p.identitySecret;
      if (sec) p["identity-secret"] = String(sec);
    }
    delete p.networkId;
    delete p.network_id;
    delete p.identity_secret;
    delete p.identitySecret;
    if (!p.mtu && p.physicalMTU) p.mtu = Number(p.physicalMTU);
    return p;
  }
  const tr = String(p.transport ?? "").trim().toUpperCase();
  if (tr) p.transport = tr;
  if (p["port-range"] === void 0) {
    const pr = p.portRange ?? p.port_range;
    if (pr !== void 0 && String(pr).trim() !== "") p["port-range"] = String(pr).trim();
  }
  delete p.portRange;
  delete p.port_range;
  if (p["port-range"] !== void 0 && String(p["port-range"]).trim() !== "") {
    p["port-range"] = String(p["port-range"]).trim().replace(/\s*[:~～]\s*/g, "-").replace(/\s+/g, "").replace(/-+/g, "-");
    delete p.port;
  } else delete p["port-range"];
  if (!p["handshake-mode"] && p.handshakeMode) p["handshake-mode"] = String(p.handshakeMode);
  if (!p["traffic-pattern"] && p.trafficPattern) p["traffic-pattern"] = String(p.trafficPattern);
  delete p.handshakeMode;
  delete p.trafficPattern;
  delete p.portRange;
  delete p.port_range;
  return p;
}
function zerotierNetworkOk(net3) {
  return /^[0-9a-f]{16}$/.test(String(net3 || "").trim().toLowerCase());
}
function mieruPortRangeOk(raw) {
  const v = String(raw ?? "").trim();
  if (!v) return true;
  const m = v.match(/^(\d{1,5})\s*[-:]\s*(\d{1,5})$/);
  if (!m) return false;
  const a = Number(m[1]), b = Number(m[2]);
  return a >= 1 && a <= 65535 && b >= 1 && b <= 65535 && a <= b;
}
function isValidProxy(p) {
  if (!p || typeof p !== "object") return false;
  const q = normalizeAdvancedShape(p);
  if (!q.type) return false;
  if (!MIHOMO_PROXY_TYPES.has(String(q.type))) return false;
  if (q.type === "zerotier") return zerotierNetworkOk(q.network);
  if (!q.server || typeof q.server !== "string") return false;
  if (q.type === "mieru") {
    if (!q.username || !q.password) return false;
    if (q.transport !== "TCP" && q.transport !== "UDP") return false;
    const pr = String(q["port-range"] ?? "").trim();
    if (pr) return mieruPortRangeOk(pr);
    const mp = Number(q.port);
    if (!Number.isFinite(mp) || mp <= 0 || mp > 65535) return false;
    return true;
  }
  const port = Number(q.port);
  if (!Number.isFinite(port) || port <= 0 || port > 65535) return false;
  p = q;
  if (p.type === "ss" && (!p.cipher || !p.password)) return false;
  if (p.type === "vmess" && !p.uuid) return false;
  if (p.type === "vless" && !p.uuid) return false;
  if (p.type === "trojan" && !p.password) return false;
  if (p.type === "hysteria" && !p["auth-str"]) return false;
  if ((p.type === "hysteria2" || p.type === "anytls") && !p.password) return false;
  if (p.type === "wireguard") {
    const w = normalizeWireguardShape(p);
    if (!sbBase64Key32(w["private-key"]) || !(w.ip || w.ipv6 || w.address) || !sbBase64Key32(w["public-key"] || w["peer-public-key"])) return false;
  }
  if (p.type === "ssr" && (!p.cipher || !p.password)) return false;
  if (p.type === "tuic" && ((!p.uuid || !p.password) && !p.token)) return false;
  if (p.type === "snell" && !p.psk) return false;
  if (p.type === "masque") {
    if (!p["private-key"] || !p["public-key"] || !p.ip) return false;
  }
  if (p.type === "openvpn") {
    if (!p.ca) return false;
    const hasCert = !!p.cert, hasKey = !!p.key;
    if (hasCert !== hasKey) return false;
    if (p.proto && !["tcp", "udp"].includes(String(p.proto).toLowerCase())) return false;
  }
  const net3 = String(p.network || "").toLowerCase();
  if (p.type === "masque") {
    if (net3 && !["h2", "h3", "http", "https"].includes(net3)) return false;
  } else if (net3 && !["tcp", "ws", "grpc", "h2", "http", "xhttp"].includes(net3)) return false;
  return true;
}
function parseNodeUri(uri) {
  try {
    const raw = (uri || "").trim();
    const low = raw.toLowerCase();
    let p = null;
    if (low.startsWith("vmess://")) p = parseVmess(raw);
    else if (low.startsWith("ss://")) p = parseSS(raw);
    else if (low.startsWith("trojan://")) p = parseTrojan(raw);
    else if (low.startsWith("vless://")) p = parseVless(raw);
    else p = parseExtraUri(raw);
    return isValidProxy(p) ? p : null;
  } catch {
    return null;
  }
}
function boolParam2(q, ...keys) {
  for (const k of keys) {
    const v = q.get(k);
    if (v === "1" || v === "true" || v === "yes") return true;
  }
  return false;
}
function alpnList(v) {
  if (!v) return void 0;
  const arr = v.split(",").map((s) => s.trim()).filter(Boolean);
  return arr.length ? arr : void 0;
}
function applyTransport(proxy, q, defaultHost) {
  const net3 = (q.get("type") || q.get("network") || q.get("net") || "tcp").toLowerCase();
  const host = q.get("host") || defaultHost || "";
  if (net3 === "ws") {
    const ws = { path: q.get("path") || "/" };
    if (host) ws.headers = { Host: host };
    proxy.network = "ws";
    proxy["ws-opts"] = ws;
  } else if (net3 === "httpupgrade") {
    const ws = { path: q.get("path") || "/", "v2ray-http-upgrade": true };
    if (host) ws.headers = { Host: host };
    proxy.network = "ws";
    proxy["ws-opts"] = ws;
  } else if (net3 === "grpc") {
    proxy.network = "grpc";
    proxy["grpc-opts"] = { "grpc-service-name": q.get("serviceName") || q.get("path") || "" };
  } else if (net3 === "h2") {
    const h2 = { path: q.get("path") || "/" };
    if (host) h2.host = host.split(",").map((s) => s.trim()).filter(Boolean);
    proxy.network = "h2";
    proxy["h2-opts"] = h2;
  } else if (net3 === "http") {
    const hp = { path: [q.get("path") || "/"] };
    if (host) hp.headers = { Host: host.split(",").map((s) => s.trim()).filter(Boolean) };
    proxy.network = "http";
    proxy["http-opts"] = hp;
  } else if (net3 === "xhttp" || net3 === "splithttp") {
    const xo = { path: q.get("path") || "/" };
    if (host) xo.host = host;
    if (q.get("mode")) xo.mode = q.get("mode");
    proxy.network = "xhttp";
    proxy["xhttp-opts"] = xo;
  } else if (net3 !== "tcp" && net3 !== "none") {
    proxy.network = net3;
  }
}
function parseVmess(uri) {
  const raw = uri.slice("vmess://".length).trim();
  let json2 = null;
  const vmessBody = raw.split("#")[0];
  try {
    json2 = JSON.parse(b64DecodeLoose(vmessBody));
  } catch {
    try {
      json2 = JSON.parse(b64DecodeLoose(safeDecode(vmessBody)));
    } catch {
    }
  }
  if (json2 && typeof json2 === "object" && json2.add) {
    const proxy = {
      name: json2.ps || `${json2.add}:${json2.port}`,
      type: "vmess",
      server: String(json2.add).trim(),
      port: Number(json2.port),
      uuid: json2.id,
      alterId: Number(json2.aid || 0),
      cipher: json2.scy || "auto",
      udp: true
    };
    if (json2.tls && json2.tls !== "none") {
      proxy.tls = true;
      const sni = json2.sni || json2.host;
      if (sni) proxy.servername = sni;
      const alpn = alpnList(json2.alpn ? String(json2.alpn) : null);
      if (alpn) proxy.alpn = alpn;
      if (json2.fp) proxy["client-fingerprint"] = json2.fp;
      if (json2["skip-cert-verify"] || json2.allowInsecure) proxy["skip-cert-verify"] = true;
    }
    const net3 = String(json2.net || "tcp").toLowerCase();
    if (net3 === "ws" || net3 === "httpupgrade") {
      const ws = { path: json2.path || "/" };
      if (json2.host) ws.headers = { Host: json2.host };
      if (net3 === "httpupgrade") ws["v2ray-http-upgrade"] = true;
      proxy.network = "ws";
      proxy["ws-opts"] = ws;
    } else if (net3 === "grpc") {
      proxy.network = "grpc";
      proxy["grpc-opts"] = { "grpc-service-name": json2.path || json2.serviceName || "" };
    } else if (net3 === "h2") {
      const h2 = { path: json2.path || "/" };
      if (json2.host) h2.host = [json2.host];
      proxy.network = "h2";
      proxy["h2-opts"] = h2;
    } else if (net3 === "http") {
      const hp = { path: [json2.path || "/"] };
      if (json2.host) hp.headers = { Host: [json2.host] };
      proxy.network = "http";
      proxy["http-opts"] = hp;
    } else if (net3 && net3 !== "tcp") {
      proxy.network = net3;
    }
    return proxy;
  }
  if (raw.includes("@")) {
    const u = new URL("vmess://" + raw);
    const q = u.searchParams;
    const proxy = {
      name: safeDecode(u.hash.slice(1)) || "vmess-node",
      type: "vmess",
      server: u.hostname,
      port: Number(u.port || 443),
      uuid: safeDecode(u.username || ""),
      alterId: Number(q.get("aid") || q.get("alterId") || 0) || 0,
      cipher: /^(auto|aes-128-gcm|chacha20-poly1305|none|zero)$/i.test(String(q.get("scy") || q.get("encryption") || q.get("cipher") || "auto")) ? String(q.get("scy") || q.get("encryption") || q.get("cipher") || "auto").toLowerCase() : "auto",
      udp: true
    };
    const sec = (q.get("security") || "").toLowerCase();
    if (sec === "tls" || sec === "reality" || boolParam2(q, "tls")) {
      proxy.tls = true;
      const sni = q.get("sni") || q.get("peer") || q.get("host");
      if (sni) proxy.servername = sni;
      const alpn = alpnList(q.get("alpn"));
      if (alpn) proxy.alpn = alpn;
      if (q.get("fp")) proxy["client-fingerprint"] = q.get("fp");
      if (boolParam2(q, "allowInsecure", "insecure", "skip-cert-verify")) proxy["skip-cert-verify"] = true;
    }
    applyTransport(proxy, q, q.get("host") || void 0);
    return proxy;
  }
  throw new Error("bad vmess uri");
}
function parseSS(uri) {
  const rest = uri.slice("ss://".length);
  const hashIdx = rest.indexOf("#");
  const name = hashIdx >= 0 ? safeDecode(rest.slice(hashIdx + 1)) : "ss-node";
  let main = hashIdx >= 0 ? rest.slice(0, hashIdx) : rest;
  let query = "";
  const qIdx = main.indexOf("?");
  if (qIdx >= 0) {
    query = main.slice(qIdx + 1);
    main = main.slice(0, qIdx);
  }
  main = main.replace(/\/+$/, "");
  let method = "", password = "", server = "", port = "";
  if (main.includes("@")) {
    const at = main.lastIndexOf("@");
    const userinfo = main.slice(0, at);
    const hostpart = main.slice(at + 1);
    let dec = "";
    const plain = safeDecode(userinfo);
    const pci = plain.indexOf(":");
    if (pci > 0) {
      method = plain.slice(0, pci);
      password = plain.slice(pci + 1);
    }
    if (!method) {
      dec = b64DecodeLoose(plain);
      const ci = dec.indexOf(":");
      if (ci > 0) {
        method = dec.slice(0, ci);
        password = dec.slice(ci + 1);
      }
    }
    if (hostpart.startsWith("[")) {
      const m = hostpart.match(/^\[(.+)\]:(\d+)$/);
      if (!m) throw new Error("bad ss ipv6");
      server = m[1];
      port = m[2];
    } else {
      const hi = hostpart.lastIndexOf(":");
      if (hi < 0) throw new Error("bad ss host");
      server = hostpart.slice(0, hi);
      port = hostpart.slice(hi + 1).replace(/\/.*/, "");
    }
  } else {
    const dec = b64DecodeLoose(main);
    const m = dec.match(/^(.+?):(.+)@(.+):(\d+)$/);
    if (!m) throw new Error("bad ss uri");
    method = m[1];
    password = m[2];
    server = m[3];
    port = m[4];
  }
  if (!method || !password || !server || !port) throw new Error("bad ss uri");
  const proxy = { name: name || "ss-node", type: "ss", server, port: Number(port), cipher: method, password, udp: true };
  if (query) {
    const q = new URLSearchParams(query);
    const plugin = q.get("plugin");
    if (plugin) applySsPlugin(proxy, plugin);
  }
  return proxy;
}
function parseTrojan(uri) {
  const u = new URL(uri);
  const q = u.searchParams;
  const name = safeDecode(u.hash.slice(1)) || "trojan-node";
  const proxy = { name, type: "trojan", server: u.hostname, port: Number(u.port || 443), password: safeDecode(u.username) || q.get("password") || "", udp: true };
  const sni = q.get("sni") || q.get("peer");
  if (sni) proxy.sni = sni;
  if (boolParam2(q, "allowInsecure", "insecure", "skip-cert-verify")) proxy["skip-cert-verify"] = true;
  const alpn = alpnList(q.get("alpn"));
  if (alpn) proxy.alpn = alpn;
  const fp = q.get("fp") || q.get("fingerprint");
  if (fp) proxy["client-fingerprint"] = fp;
  const host = q.get("host");
  applyTransport(proxy, q, host || void 0);
  return proxy;
}
function parseVless(uri) {
  const u = new URL(uri);
  const q = u.searchParams;
  const name = safeDecode(u.hash.slice(1)) || "vless-node";
  const proxy = { name, type: "vless", server: u.hostname, port: Number(u.port || 443), uuid: safeDecode(u.username), udp: true };
  const security = (q.get("security") || (q.get("tls") === "1" ? "tls" : "")).toLowerCase();
  if (security === "tls" || security === "reality") {
    proxy.tls = true;
    const sni = q.get("sni") || q.get("peer");
    if (sni) proxy.servername = sni;
    if (security === "reality") {
      const pbk = q.get("pbk") || "";
      let keyOk = false;
      try {
        const k = pbk.replace(/-/g, "+").replace(/_/g, "/");
        keyOk = !!k && Buffer.from(k, "base64").length === 32;
      } catch {
        keyOk = false;
      }
      if (keyOk) proxy["reality-opts"] = { "public-key": pbk, "short-id": q.get("sid") || "" };
    }
    const alpn = alpnList(q.get("alpn"));
    if (alpn) proxy.alpn = alpn;
    const fp = q.get("fp") || q.get("fingerprint");
    if (fp) proxy["client-fingerprint"] = fp;
    if (boolParam2(q, "allowInsecure", "insecure", "skip-cert-verify")) proxy["skip-cert-verify"] = true;
  }
  if (q.get("flow")) proxy.flow = q.get("flow");
  if (q.get("packetEncoding")) proxy["packet-encoding"] = q.get("packetEncoding");
  applyTransport(proxy, q, q.get("host") || void 0);
  return proxy;
}
var CIPHER_ALIAS = {
  "chacha20-poly1305": "chacha20-ietf-poly1305",
  "chacha20": "chacha20-ietf-poly1305",
  "xchacha20-ietf-poly1305": "chacha20-ietf-poly1305"
};
function normalizeCipher(p) {
  if (p && p.type === "ss" && typeof p.cipher === "string" && CIPHER_ALIAS[p.cipher]) {
    return { ...p, cipher: CIPHER_ALIAS[p.cipher] };
  }
  return p;
}
var DIRECT_SERVICE_RULES = [
  "DOMAIN-SUFFIX,nvidia.com,DIRECT",
  "DOMAIN-SUFFIX,nvidia.cn,DIRECT",
  // 国内加密 DNS 上游直连（respect-rules 时避免绕代理导致解析变慢/失败）
  "DOMAIN-SUFFIX,alidns.com,DIRECT",
  "DOMAIN-SUFFIX,doh.pub,DIRECT",
  // 明文 DNS 53 端口显式直连，避免 UDP/53 落到无规则空桶
  "DST-PORT,53,DIRECT"
];
var SMART_DIRECT_RULES = [
  "GEOSITE,private,DIRECT",
  "GEOSITE,cn,DIRECT",
  "GEOSITE,geolocation-cn,DIRECT",
  "GEOSITE,apple,DIRECT",
  "GEOSITE,microsoft,DIRECT",
  "GEOSITE,tencent,DIRECT",
  "GEOSITE,alibaba,DIRECT",
  "GEOSITE,baidu,DIRECT",
  "GEOSITE,bilibili,DIRECT"
];
var SMART_PROXY_RULES = [
  "GEOSITE,category-ai-!cn,PROXY",
  "GEOSITE,openai,PROXY",
  "GEOSITE,github,PROXY",
  "GEOSITE,google,PROXY",
  "GEOSITE,youtube,PROXY",
  "GEOSITE,netflix,PROXY",
  "GEOSITE,twitter,PROXY",
  "GEOSITE,facebook,PROXY",
  "GEOSITE,instagram,PROXY",
  "GEOSITE,telegram,PROXY",
  "GEOSITE,geolocation-!cn,PROXY"
];
var DEFAULT_FAKE_IP_FILTER = [
  "*.lan",
  "*.local",
  "localhost.ptlogin2.qq.com",
  "+.market.xiaomi.com",
  "time.*.com",
  "ntp.*.com",
  "+.ntp.org",
  "*.msftconnecttest.com",
  "*.msftncsi.com"
];
var LAN_DIRECT_RULES = [
  "DOMAIN-SUFFIX,local,DIRECT",
  "IP-CIDR,0.0.0.0/8,DIRECT,no-resolve",
  "IP-CIDR,10.0.0.0/8,DIRECT,no-resolve",
  "IP-CIDR,100.64.0.0/10,DIRECT,no-resolve",
  "IP-CIDR,127.0.0.0/8,DIRECT,no-resolve",
  "IP-CIDR,169.254.0.0/16,DIRECT,no-resolve",
  "IP-CIDR,172.16.0.0/12,DIRECT,no-resolve",
  "IP-CIDR,192.168.0.0/16,DIRECT,no-resolve",
  "IP-CIDR,224.0.0.0/4,DIRECT,no-resolve",
  "GEOIP,LAN,DIRECT,no-resolve"
];
function splitRuleTokens(line) {
  const out = [];
  let cur = "";
  let depth = 0;
  for (const ch of String(line || "")) {
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    if (ch === "," && depth === 0) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out;
}
function replaceRulePolicy(line, from, to) {
  const f = String(from || "").trim();
  const t = String(to || "").trim();
  const src = String(line || "");
  if (!f || !t || f === t) return src;
  const toks = splitRuleTokens(src);
  if (toks.length < 2) return src;
  const type2 = toks[0].trim().toUpperCase();
  let idx;
  if (type2 === "MATCH") {
    if (toks.length < 2) return src;
    idx = 1;
  } else {
    let last = toks.length - 1;
    if (toks[last].trim().toLowerCase() === "no-resolve") last--;
    if (last < 2) return src;
    idx = last;
  }
  if (idx <= 0 || idx >= toks.length) return src;
  if (toks[idx].trim() !== f) return src;
  const raw = toks[idx];
  const lead = raw.match(/^\s*/)?.[0] || "";
  const trail = raw.match(/\s*$/)?.[0] || "";
  toks[idx] = lead + t + trail;
  return toks.join(",");
}
function applyPolicyReplacements(rules, reps, validPolicies) {
  if (!Array.isArray(rules)) return rules;
  if (!Array.isArray(reps) || !reps.length) return rules;
  const valid = validPolicies ? validPolicies instanceof Set ? validPolicies : new Set(validPolicies) : null;
  let out = [...rules];
  for (const rep of reps) {
    const f = String(rep?.from || "").trim();
    const t = String(rep?.to || "").trim();
    if (!f || !t || f === t) continue;
    if (valid && !valid.has(t)) continue;
    out = out.map((r) => replaceRulePolicy(r, f, t));
  }
  return out;
}
function buildDnsConfig(settings) {
  const dnsIn = settings && settings.dns && typeof settings.dns === "object" ? settings.dns : {};
  const pick = (key, fallback2) => {
    const v = dnsIn[key];
    return Array.isArray(v) && v.length ? v.map(String) : fallback2.slice();
  };
  const nameserver = pick("nameserver", ["https://dns.alidns.com/dns-query", "https://doh.pub/dns-query"]);
  const fallback = pick("fallback", ["https://cloudflare-dns.com/dns-query", "https://dns.google/dns-query"]);
  const defaultNameserver = pick("defaultNameserver", ["223.5.5.5", "119.29.29.29"]);
  const respectRules = dnsIn.respectRules === true;
  const proxyServerNameserver = pick("proxyServerNameserver", respectRules ? ["223.5.5.5", "119.29.29.29"] : []);
  const enhancedMode = dnsIn.enhancedMode || "fake-ip";
  const fakeRangeRes = validateFakeIpRange(dnsIn.fakeIpRange);
  const fakeIpRange = fakeRangeRes.ok ? fakeRangeRes.value : "198.18.0.1/16";
  const policyRes = normalizeNameserverPolicy(dnsIn.nameserverPolicy);
  const policy = policyRes.ok ? policyRes.value : {};
  const fbIpcidrRes = normalizeFallbackIpcidr(dnsIn.fallbackFilterIpcidr);
  const fallbackIpcidr = fbIpcidrRes.ok && fbIpcidrRes.value.length ? fbIpcidrRes.value : ["240.0.0.0/4"];
  const dns = {
    enable: dnsIn.enable !== false,
    ipv6: !!dnsIn.ipv6,
    "enhanced-mode": enhancedMode,
    "fake-ip-range": fakeIpRange,
    "default-nameserver": defaultNameserver,
    nameserver,
    fallback,
    ...respectRules ? { "respect-rules": true } : {},
    ...proxyServerNameserver.length ? { "proxy-server-nameserver": proxyServerNameserver } : {},
    ...Object.keys(policy).length ? { "nameserver-policy": policy } : {},
    ...dnsIn.fallbackFilterGeoip !== false ? {
      "fallback-filter": {
        geoip: true,
        "geoip-code": String(dnsIn.fallbackFilterGeoipCode || "CN").toUpperCase(),
        ipcidr: fallbackIpcidr
      }
    } : {}
  };
  if (enhancedMode === "fake-ip") {
    const fakeRes = normalizeFakeIpFilter(dnsIn.fakeIpFilter);
    const fakeList = fakeRes.ok ? fakeRes.value : [];
    dns["fake-ip-filter"] = fakeList.length ? fakeList : DEFAULT_FAKE_IP_FILTER.slice();
  }
  return dns;
}
function buildConfig(allProxies, subRules, settings, importedGroups = []) {
  const seen = /* @__PURE__ */ new Map();
  const autoRename = settings.autoRename !== false;
  const validProxies = allProxies.map(normalizeWireguardShape).map(normalizeAdvancedShape).filter(isValidProxy);
  const subNames = {};
  const proxies = validProxies.map((raw) => JSON.parse(JSON.stringify(normalizeCipher(raw)))).map((p) => {
    const sid = p.__subId;
    let out = p;
    const n = seen.get(p.name);
    if (n !== void 0) {
      seen.set(p.name, n + 1);
      if (autoRename) out = { ...p, name: p.name + "-" + (n + 1) };
    } else seen.set(p.name, 0);
    if (sid) (subNames[sid] || (subNames[sid] = [])).push(out.name);
    delete out.__subId;
    return out;
  });
  const modHostLines = moduleHosts(Array.isArray(settings.modules) ? settings.modules : []);
  const hostEntries = parseHosts([...modHostLines, ...Array.isArray(settings.hosts) ? settings.hosts : []]);
  const mihomoHosts = toMihomoHosts(hostEntries).hosts;
  const testUrl = settings.delayTestUrl || DEFAULT_DELAY_TEST_URL;
  const chains = settings.proxyChains && typeof settings.proxyChains === "object" ? settings.proxyChains : {};
  for (const p of proxies) {
    const via = chains[p.name];
    if (via && via !== p.name) p["dialer-proxy"] = via;
  }
  for (const p of proxies) {
    if (p.type !== "wireguard") continue;
    if (!p["public-key"] && p["peer-public-key"]) p["public-key"] = p["peer-public-key"];
    delete p["peer-public-key"];
    delete p.address;
    if (p["amnezia-wg-option"] !== void 0 && (typeof p["amnezia-wg-option"] !== "object" || p["amnezia-wg-option"] === null)) delete p["amnezia-wg-option"];
  }
  applyMuxToProxies(proxies, settings.mux);
  const globalFingerprint = normalizeTlsFingerprint(settings.tlsFingerprint);
  if (globalFingerprint) {
    for (const p of proxies) {
      if (!p["client-fingerprint"]) p["client-fingerprint"] = globalFingerprint;
    }
  }
  const fp = settings.frontProxy;
  let frontProxyObj = null;
  if (fp && fp.enable && fp.server && Number(fp.port) > 0) {
    frontProxyObj = {
      name: "\u26D3 \u524D\u7F6E\u4EE3\u7406",
      type: fp.type === "http" ? "http" : "socks5",
      server: String(fp.server).trim(),
      port: Number(fp.port)
    };
    if (fp.username) frontProxyObj.username = String(fp.username);
    if (fp.password) frontProxyObj.password = String(fp.password);
    for (const p of proxies) p["dialer-proxy"] = frontProxyObj.name;
  }
  const cfg = {
    "mixed-port": settings.mixedPort || DEFAULT_MIXED_PORT,
    "external-controller": "127.0.0.1:" + (Number(settings.controllerPort) >= 1024 && Number(settings.controllerPort) <= 65535 ? Math.round(Number(settings.controllerPort)) : 9090),
    ...settings.controllerSecret ? { secret: String(settings.controllerSecret) } : {},
    mode: settings.mode || "rule",
    "log-level": settings.logLevel || "info",
    "allow-lan": !!settings.allowLan,
    "geodata-mode": false,
    "geo-auto-update": false,
    "geodata-loader": "memconservative",
    "unified-delay": true,
    "tcp-concurrent": settings.tcpConcurrent !== false,
    ...settings.ipv6 ? { ipv6: true } : {},
    "find-process-mode": ["off", "strict", "always"].includes(String(settings.findProcessMode || "")) ? String(settings.findProcessMode) : "strict",
    profile: { "store-selected": true, "store-fake-ip": true },
    dns: buildDnsConfig(settings),
    // 嗅探域名（TLS SNI / HTTP Host / QUIC），提升 IP 直连场景下的分流命中率
    sniffer: {
      enable: true,
      sniff: {
        HTTP: { ports: [80, 8080, 8880], "override-destination": true },
        TLS: { ports: [443, 8443] },
        QUIC: { ports: [443, 8443] }
      }
    },
    proxies: frontProxyObj ? [frontProxyObj, ...proxies] : proxies
  };
  if (Object.keys(mihomoHosts).length) cfg.hosts = mihomoHosts;
  if (settings.tun && settings.tun.enable) {
    cfg.tun = {
      enable: true,
      stack: ["mixed", "system", "gvisor", "mips"].includes(settings.tun.stack) ? settings.tun.stack : "mixed",
      "auto-route": true,
      "auto-detect-interface": true,
      "dns-hijack": ["any:53", "tcp://any:53"]
    };
    if (Array.isArray(settings.tun.inet4RouteAddress) && settings.tun.inet4RouteAddress.length) {
      const cidrs = settings.tun.inet4RouteAddress.map((s) => String(s).trim()).filter((s) => /^\d{1,3}(\.\d{1,3}){3}\/\d{1,2}$/.test(s));
      if (cidrs.length) cfg.tun["inet4-route-address"] = cidrs;
    }
  }
  const rps = Array.isArray(settings.ruleProviders) ? settings.ruleProviders : [];
  const activeProviders = rps.filter((r) => r && r.enabled && r.name && r.url);
  if (activeProviders.length) {
    let userData = "";
    try {
      userData = import_electron2.app.getPath("userData") || "";
    } catch {
      userData = "";
    }
    const providers = {};
    for (const r of activeProviders) {
      const relPath = "./ruleset/" + r.name + ".yaml";
      let cacheReady = false;
      if (userData && r.sha256) {
        try {
          const st = import_node_fs4.default.statSync(import_node_path5.default.join(userData, "ruleset", r.name + ".yaml"));
          cacheReady = st.isFile() && st.size > 0 && (!(Number(r.bytes) > 0) || st.size === Number(r.bytes));
        } catch {
          cacheReady = false;
        }
      }
      if (cacheReady) {
        providers[r.name] = {
          type: "file",
          path: relPath,
          behavior: r.behavior || "classical",
          format: "yaml"
        };
      } else {
        providers[r.name] = {
          type: "http",
          url: r.url,
          path: relPath,
          interval: Number(r.interval) > 0 ? Number(r.interval) : 86400,
          behavior: r.behavior || "classical",
          // 必须直连：内核拉规则集也走规则匹配，127.0.0.1 会被 MATCH,PROXY 打进代理节点（实测 EOF）
          proxy: "DIRECT"
        };
      }
    }
    cfg["rule-providers"] = providers;
  }
  const names = proxies.map((p) => p.name);
  const routeCompat = settings.routeCompat !== false;
  const compatRule = (r) => routeCompat ? String(r || "").replace(/^\s*FINAL\s*,/i, "MATCH,") : r;
  const sceneLists = [
    ...Array.isArray(settings.scenes) ? settings.scenes : [],
    ...Array.isArray(settings.netScenes) ? settings.netScenes : []
  ];
  const scene = sceneLists.find((x) => x && x.id === settings.currentScene) || null;
  const sceneAll = scene && Array.isArray(scene.rules) ? scene.rules.filter(Boolean).map(compatRule) : [];
  const isMatchRule = (r) => /^MATCH\s*,/i.test((r || "").trim());
  const sceneMatch = sceneAll.find(isMatchRule) || "";
  const sceneBody = sceneAll.filter((r) => !isMatchRule(r));
  const userRules = Array.isArray(settings.customRules) ? settings.customRules.filter(Boolean).map(compatRule) : [];
  const modRules = moduleRules(Array.isArray(settings.modules) ? settings.modules : []);
  const allUserRules = [...modRules, ...userRules];
  const stunRules = settings.disableStun ? ["DST-PORT,3478,REJECT", "DST-PORT,5349,REJECT", "DST-PORT,19302,REJECT", "DST-PORT,19303,REJECT"] : [];
  const nativeUserRules = [...stunRules, ...splitRulesForMihomo(allUserRules).native];
  const ruleSetRules = activeProviders.map((r) => "RULE-SET," + r.name + "," + (r.target || "PROXY"));
  const ordered = [...nativeUserRules, ...ruleSetRules, ...sceneBody];
  const explicitMatch = ordered.find(isMatchRule) || "";
  const nativeMod = splitRulesForMihomo(modRules).native;
  const orderedNoMatch = ordered.filter((r) => !isMatchRule(r));
  const modPart = nativeMod.filter((r) => orderedNoMatch.includes(r));
  const restPart = orderedNoMatch.filter((r) => !nativeMod.includes(r));
  const custom = Array.from(/* @__PURE__ */ new Set([
    ...stunRules,
    ...modPart,
    ...LAN_DIRECT_RULES,
    ...DIRECT_SERVICE_RULES,
    ...restPart.filter((r) => r !== "GEOIP,CN,DIRECT" && r !== "GEOIP,CN,DIRECT,no-resolve"),
    ...SMART_DIRECT_RULES
  ]));
  if (!names.length) {
    cfg.rules = applyPolicyReplacements([...custom, "MATCH,DIRECT"], settings.policyReplacements, ["DIRECT", "REJECT", "REJECT-DROP", "PASS", "COMPATIBLE"]);
    return yaml.dump(cfg, { lineWidth: -1 });
  }
  const nameSet = new Set(names);
  const userGroups = Array.isArray(settings.groups) ? settings.groups : [];
  const builtinNames = /* @__PURE__ */ new Set(["PROXY", "AUTO"]);
  const customGroups = [];
  const testInterval = Number(settings.delayTestInterval) > 0 ? Math.round(Number(settings.delayTestInterval)) : 300;
  const rawTolerance = Number.isFinite(Number(settings.delayTestTolerance)) ? Number(settings.delayTestTolerance) : 50;
  const testTolerance = settings.gentlePolicy === false ? 0 : rawTolerance;
  for (const g of userGroups) {
    if (!g || !g.name || builtinNames.has(g.name)) continue;
    let scope = names;
    if (g.subId && subNames[g.subId] && subNames[g.subId].length) {
      const inSub = subNames[g.subId].filter((n) => nameSet.has(n));
      if (inSub.length) scope = inSub;
    }
    let members = Array.isArray(g.members) && g.members.length ? g.members.filter((m) => nameSet.has(m)) : scope;
    if (typeof g.regex === "string" && g.regex.trim()) {
      try {
        const re = new RegExp(g.regex.trim());
        members = members.filter((m) => re.test(m));
      } catch {
      }
    }
    if (!members.length) members = (Array.isArray(g.regex) || g.subId) && scope.length ? scope : names;
    if (!members.length) members = names;
    const gg = { name: g.name, type: g.type || "select", proxies: members };
    if (g.type === "url-test" || g.type === "fallback" || g.type === "load-balance") {
      gg.url = g.url || testUrl;
      gg.interval = g.interval || testInterval;
      gg.tolerance = settings.gentlePolicy === false ? 0 : typeof g.tolerance === "number" ? g.tolerance : testTolerance;
      gg.lazy = g.lazy !== false;
    }
    customGroups.push(gg);
  }
  const extraGroups = [];
  const baseTargets = /* @__PURE__ */ new Set(["DIRECT", "REJECT", "REJECT-DROP", "PASS", "COMPATIBLE"]);
  const reservedGroupNames = /* @__PURE__ */ new Set([...builtinNames, ...customGroups.map((g) => g.name)]);
  const incoming = [];
  const incomingNames = /* @__PURE__ */ new Set();
  for (const g of importedGroups || []) {
    if (!g || !g.name) continue;
    const nm = String(g.name);
    if (reservedGroupNames.has(nm) || nameSet.has(nm) || incomingNames.has(nm)) continue;
    incoming.push(g);
    incomingNames.add(nm);
  }
  for (const g of incoming) {
    const members = Array.from(new Set((g.proxies || []).filter(
      (m) => nameSet.has(m) || baseTargets.has(m) || incomingNames.has(m) || reservedGroupNames.has(m)
    )));
    if (!members.length) continue;
    extraGroups.push({ ...g, proxies: members });
  }
  const proxyGroupNames = [...customGroups.map((g) => g.name), ...extraGroups.map((g) => g.name)];
  const smartPick = !!(settings.smartPickGroup || settings.smartPickCross);
  const pinnedRaw = typeof settings.pinnedNode === "string" ? String(settings.pinnedNode).trim() : "";
  const manualPin = !!pinnedRaw && names.includes(pinnedRaw);
  const simpleMode = !!settings.simpleMode && !smartPick && !manualPin;
  const proxyGroup = simpleMode ? { name: "PROXY", type: "url-test", proxies: names, url: testUrl, interval: testInterval, tolerance: testTolerance, lazy: false } : { name: "PROXY", type: "select", proxies: ["AUTO", ...proxyGroupNames, ...names] };
  cfg["proxy-groups"] = [
    proxyGroup,
    ...simpleMode ? [] : [{ name: "AUTO", type: settings.enableFallback ? "fallback" : "url-test", proxies: names, url: testUrl, interval: testInterval, tolerance: testTolerance, lazy: false }],
    ...customGroups,
    ...extraGroups
  ];
  const allowedPolicies = /* @__PURE__ */ new Set(["DIRECT", "REJECT", "REJECT-DROP", "PASS", "COMPATIBLE", "PROXY", "AUTO", ...proxyGroupNames]);
  const ruleOk = (r) => {
    const toks = String(r).split(",").map((x) => x.trim());
    return toks.some((t) => allowedPolicies.has(t));
  };
  const activeProviderNames = new Set(activeProviders.map((r) => String(r.name)));
  const hasMissingRuleSet = (r) => {
    const refs = Array.from(String(r || "").matchAll(/RULE-SET\s*,\s*([^,()\s]+)/gi)).map((m) => m[1]);
    return refs.some((n) => !activeProviderNames.has(n));
  };
  const subNativeRaw = splitRulesForMihomo(subRules || []).native.filter(ruleOk).filter((r) => !hasMissingRuleSet(r));
  const subMatch = subNativeRaw.find(isMatchRule) || "";
  const subNative = Array.from(new Set(subNativeRaw.filter((r) => !isMatchRule(r) && r !== "GEOIP,CN,DIRECT" && r !== "GEOIP,CN,DIRECT,no-resolve")));
  const smartProxy = SMART_PROXY_RULES.filter((r) => !custom.includes(r) && !subNative.includes(r));
  const finalMatch = routeCompat ? sceneMatch || explicitMatch || subMatch || "MATCH,PROXY" : sceneMatch || explicitMatch || subMatch || "MATCH,DIRECT";
  cfg.rules = Array.from(/* @__PURE__ */ new Set([...custom, ...subNative, ...smartProxy, "GEOIP,CN,DIRECT", finalMatch]));
  cfg.rules = applyPolicyReplacements(cfg.rules, settings.policyReplacements, /* @__PURE__ */ new Set([...allowedPolicies, ...names]));
  return yaml.dump(cfg, { lineWidth: -1 });
}
function sbGeoDirs(opts = {}) {
  const dirs = [];
  if (Array.isArray(opts.geoDirs)) dirs.push(...opts.geoDirs.map(String));
  try {
    if (import_electron2.app.isPackaged && process.resourcesPath) dirs.push(import_node_path5.default.join(process.resourcesPath, "geo", "singbox"));
  } catch {
  }
  try {
    const ap = typeof import_electron2.app.getAppPath === "function" ? import_electron2.app.getAppPath() : "";
    if (ap) dirs.push(import_node_path5.default.join(ap, "resources", "geo", "singbox"));
  } catch {
  }
  dirs.push(import_node_path5.default.join(process.cwd(), "resources", "geo", "singbox"));
  return Array.from(new Set(dirs.filter(Boolean)));
}
function sbUserData(opts = {}) {
  if (opts.userData) return opts.userData;
  try {
    return import_electron2.app.getPath("userData");
  } catch {
    return "";
  }
}
function createSbRuleCtx(settings, opts) {
  const providerMeta = /* @__PURE__ */ new Map();
  for (const rp of Array.isArray(settings?.ruleProviders) ? settings.ruleProviders : []) {
    if (rp && rp.name) providerMeta.set(String(rp.name), rp);
  }
  return {
    geoDirs: sbGeoDirs(opts),
    userData: sbUserData(opts),
    ruleSetDefs: [],
    ruleSetTags: /* @__PURE__ */ new Set(),
    providerTags: /* @__PURE__ */ new Map(),
    providerErrors: /* @__PURE__ */ new Map(),
    geoTagNames: /* @__PURE__ */ new Map(),
    providerMeta,
    notes: []
  };
}
function sbFindGeoFile(ctx, tag) {
  for (const dir of ctx.geoDirs) {
    const p = import_node_path5.default.join(dir, tag + ".srs");
    try {
      if (import_node_fs4.default.existsSync(p) && import_node_fs4.default.statSync(p).size > 0) return p;
    } catch {
    }
  }
  return "";
}
function sbFindUserGeoFile(ctx, tag) {
  if (!ctx.userData) return "";
  for (const dir of [import_node_path5.default.join(ctx.userData, "singbox-geo"), import_node_path5.default.join(ctx.userData, "ruleset-singbox")]) {
    const p = import_node_path5.default.join(dir, tag + ".srs");
    try {
      if (import_node_fs4.default.existsSync(p) && import_node_fs4.default.statSync(p).size > 0) return p;
    } catch {
    }
  }
  return "";
}
function sbRegisterGeo(ctx, kind, rawName) {
  const name = String(rawName || "").trim().toLowerCase();
  if (!name || !/^[a-z0-9_!+.-]+$/.test(name)) return null;
  const tag = kind + "-" + name;
  if (ctx.ruleSetTags.has(tag)) return tag;
  const file2 = sbFindGeoFile(ctx, tag) || sbFindUserGeoFile(ctx, tag);
  if (!file2) return null;
  ctx.ruleSetDefs.push({ type: "local", tag, format: "binary", path: file2 });
  ctx.ruleSetTags.add(tag);
  ctx.geoTagNames.set(tag, name);
  return tag;
}
function sbEscapeRegexLiteral(s) {
  return String(s || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function sbDomainPatternToMatcher(pattern) {
  let p = String(pattern || "").trim().toLowerCase();
  if (!p) return null;
  if (p.startsWith("domain:")) p = p.slice(7);
  if (p.startsWith("full:")) return { domain: [p.slice(5)] };
  if (p.startsWith("+.")) return { domain_suffix: [p.slice(2)] };
  if (p.startsWith(".")) return { domain_suffix: [p.slice(1)] };
  if (p.startsWith("*.")) return { domain_suffix: [p.slice(2)] };
  if (p.includes("*")) return { domain_regex: ["^" + p.split("*").map(sbEscapeRegexLiteral).join("[^.]+") + "$"] };
  return { domain: [p] };
}
function sbNormalizeCidrV4ToNetwork(cidr) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/.exec(String(cidr || "").trim());
  if (!m) return cidr;
  const prefix = Number(m[5]);
  if (prefix < 0 || prefix > 32) return cidr;
  const ipNum = (Number(m[1]) << 24 | Number(m[2]) << 16 | Number(m[3]) << 8 | Number(m[4])) >>> 0;
  const mask = prefix === 0 ? 0 : 4294967295 << 32 - prefix >>> 0;
  const netNum = (ipNum & mask) >>> 0;
  const a = netNum >>> 24 & 255, b = netNum >>> 16 & 255, c = netNum >>> 8 & 255, d = netNum & 255;
  return a + "." + b + "." + c + "." + d + "/" + prefix;
}
function sbDnsServerFromUrl(raw, tag) {
  let s = String(raw || "").trim();
  if (!s) return { reason: "\u7A7A DNS \u5730\u5740" };
  if (s.startsWith("#")) s = s.slice(1);
  const hash = s.indexOf("#");
  if (hash >= 0) s = s.slice(0, hash);
  s = s.trim();
  if (!s) return { reason: "\u7A7A DNS \u5730\u5740" };
  if (/^(system|local)$/i.test(s) || /^dhcp:\/\/system$/i.test(s)) return { server: { type: "local", tag } };
  if (/^rcode:\/\//i.test(s)) return { reason: "sing-box \u4E0D\u76F4\u63A5\u652F\u6301 rcode DNS \u5730\u5740" };
  let u = null;
  try {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) u = new URL(s);
  } catch {
    u = null;
  }
  if (u) {
    const proto = u.protocol.replace(":", "").toLowerCase();
    const host2 = u.hostname.replace(/^\[|\]$/g, "");
    if (!host2) return { reason: "DNS \u5730\u5740\u7F3A\u5C11\u4E3B\u673A" };
    const isIp = import_node_net.default.isIP(host2) !== 0;
    const srv = { tag, server: host2 };
    if (u.port) {
      const port2 = Number(u.port);
      if (Number.isFinite(port2) && port2 > 0 && port2 <= 65535) srv.server_port = port2;
    }
    if (!isIp) srv.domain_resolver = "local-dns";
    if (proto === "https" || proto === "h3") {
      srv.type = proto === "h3" ? "h3" : "https";
      srv.path = u.pathname && u.pathname !== "/" ? u.pathname : "/dns-query";
      return { server: srv };
    }
    if (proto === "tls") {
      srv.type = "tls";
      return { server: srv };
    }
    if (proto === "quic") {
      srv.type = "quic";
      return { server: srv };
    }
    if (proto === "tcp") {
      srv.type = "tcp";
      return { server: srv };
    }
    if (proto === "udp") {
      srv.type = "udp";
      return { server: srv };
    }
    if (proto === "dhcp") {
      return { server: { type: "dhcp", tag, ...u.hostname ? { interface: u.hostname } : {} } };
    }
    if (proto === "http") {
      srv.type = "udp";
      srv.server_port = srv.server_port || 53;
      return { server: srv };
    }
    return { reason: "\u6682\u4E0D\u652F\u6301\u7684 DNS \u534F\u8BAE " + proto };
  }
  let host = s;
  let port = 0;
  const hp = /^\[([0-9a-fA-F:]+)\](?::(\d+))?$/.exec(s) || /^([0-9a-fA-F:.]+)(?::(\d+))?$/.exec(s);
  if (hp) {
    host = hp[1];
    if (hp[2]) port = Number(hp[2]);
  } else {
    const idx = s.lastIndexOf(":");
    if (idx > 0 && /^\d+$/.test(s.slice(idx + 1))) {
      host = s.slice(0, idx);
      port = Number(s.slice(idx + 1));
    }
  }
  if (import_node_net.default.isIP(host)) {
    const srv = { type: "udp", tag, server: host };
    if (port > 0 && port <= 65535) srv.server_port = port;
    return { server: srv };
  }
  if (/^[a-zA-Z0-9.-]+$/.test(host)) {
    return { server: { type: "udp", tag, server: host, ...port > 0 && port <= 65535 ? { server_port: port } : {}, domain_resolver: "local-dns" } };
  }
  return { reason: "\u65E0\u6CD5\u89E3\u6790 DNS \u5730\u5740\uFF1A" + raw };
}
function buildSingboxDns(settings, ctx) {
  const notes = [];
  const raw = buildDnsConfig(settings);
  if (!raw.enable) {
    return { dns: { servers: [{ type: "local", tag: "local-dns" }], final: "local-dns" }, notes: ["DNS \u5DF2\u5173\u95ED\uFF1A\u4F7F\u7528\u7CFB\u7EDF\u672C\u5730\u89E3\u6790"] };
  }
  const servers = [{ type: "local", tag: "local-dns" }];
  const byUrl = /* @__PURE__ */ new Map();
  let seq2 = 0;
  const addServer = (addr) => {
    const key = String(addr || "").trim();
    if (!key) return null;
    if (byUrl.has(key)) return byUrl.get(key) || null;
    const tag = "dns-" + ++seq2;
    const r = sbDnsServerFromUrl(key, tag);
    if (!r.server) {
      notes.push("DNS\u300C" + key + "\u300D\u672A\u6620\u5C04\uFF1A" + (r.reason || "\u683C\u5F0F\u4E0D\u652F\u6301"));
      byUrl.set(key, "");
      return null;
    }
    servers.push(r.server);
    byUrl.set(key, tag);
    return tag;
  };
  const primaryList = Array.isArray(raw.nameserver) ? raw.nameserver.map(String) : [];
  const fallbackList = Array.isArray(raw.fallback) ? raw.fallback.map(String) : [];
  const primaryTags = primaryList.map(addServer).filter(Boolean);
  const fallbackTags = fallbackList.map(addServer).filter(Boolean);
  const localTag = "local-dns";
  const rules = [];
  const usingFakeIp = raw["enhanced-mode"] === "fake-ip";
  let fakeTag = "";
  if (usingFakeIp) {
    const rangeRaw = String(raw["fake-ip-range"] || "198.18.0.1/16");
    const range = sbNormalizeCidrV4ToNetwork(rangeRaw);
    const fake = { type: "fakeip", tag: "fake-ip", inet4_range: range };
    if (raw.ipv6 === true) fake.inet6_range = "fc00::/18";
    servers.push(fake);
    fakeTag = "fake-ip";
  }
  const primaryFinal = primaryTags[0] || localTag;
  const fallbackFinal = fallbackTags[0] || "";
  if (usingFakeIp) {
    const filterRaw = Array.isArray(raw["fake-ip-filter"]) ? raw["fake-ip-filter"].map(String) : [];
    const fDomains = [], fSuffixes = [], fRegex = [];
    for (const item of filterRaw) {
      const p = String(item || "").trim().toLowerCase();
      if (!p) continue;
      if (p.startsWith("+.")) fSuffixes.push(p.slice(2));
      else if (p.startsWith(".")) fSuffixes.push(p.slice(1));
      else if (p.startsWith("*.")) fSuffixes.push(p.slice(2));
      else if (p.includes("*")) fRegex.push("^" + p.split("*").map(sbEscapeRegexLiteral).join("[^.]+") + "$");
      else fDomains.push(p);
    }
    const m = {};
    if (fDomains.length) m.domain = Array.from(new Set(fDomains));
    if (fSuffixes.length) m.domain_suffix = Array.from(new Set(fSuffixes));
    if (fRegex.length) m.domain_regex = Array.from(new Set(fRegex));
    if (Object.keys(m).length) rules.push({ ...m, server: localTag });
  }
  const policy = raw["nameserver-policy"] && typeof raw["nameserver-policy"] === "object" ? raw["nameserver-policy"] : {};
  for (const [key, val] of Object.entries(policy)) {
    const vals = Array.isArray(val) ? val.map(String) : [String(val)];
    const tag = addServer(vals[0] || "");
    if (!tag) continue;
    const k = String(key || "").trim();
    const gm = /^geosite:([^\s,]+)$/i.exec(k);
    if (gm) {
      const gt = ctx ? sbRegisterGeo(ctx, "geosite", gm[1]) : null;
      if (gt) {
        rules.push({ rule_set: [gt], server: tag });
        continue;
      }
      notes.push("nameserver-policy\u300C" + k + "\u300D\u7F3A\u5C11 sing-box geosite \u89C4\u5219\u96C6\uFF0C\u672A\u6620\u5C04");
      continue;
    }
    const rm = /^(?:rule-set|ruleset):([A-Za-z0-9_-]+)$/i.exec(k);
    if (rm && ctx) {
      const rt = sbRegisterProvider(ctx, rm[1]);
      if (rt) {
        rules.push({ rule_set: [rt], server: tag });
        continue;
      }
      notes.push("nameserver-policy\u300C" + k + "\u300D\u5BF9\u5E94\u7684\u89C4\u5219\u96C6\u672A\u6620\u5C04");
      continue;
    }
    const matcher = sbDomainPatternToMatcher(k);
    if (!matcher) {
      notes.push("nameserver-policy\u300C" + k + "\u300D\u89C4\u5219\u683C\u5F0F\u672A\u8BC6\u522B\uFF0C\u5DF2\u5FFD\u7565");
      continue;
    }
    rules.push({ ...matcher, server: tag });
  }
  let final = primaryFinal;
  if (fallbackFinal && !usingFakeIp) {
    const cnTag = ctx ? sbRegisterGeo(ctx, "geosite", "cn") : null;
    if (cnTag) {
      rules.push({ rule_set: [cnTag], server: primaryFinal });
      final = fallbackFinal;
    } else {
      notes.push("DNS fallback \u5DF2\u6620\u5C04\u4E3A\u670D\u52A1\u5668\u5217\u8868\uFF0C\u4F46\u7F3A\u5C11 geosite-cn \u89C4\u5219\u96C6\uFF0Cfinal \u4ECD\u4F7F\u7528\u4E3B DNS");
    }
  } else if (fallbackFinal && usingFakeIp) {
    final = primaryFinal;
  }
  if (usingFakeIp && fakeTag) {
    rules.push({ query_type: raw.ipv6 === true ? ["A", "AAAA"] : ["A"], server: fakeTag });
  }
  const dns = { servers, final };
  if (rules.length) dns.rules = rules;
  if (usingFakeIp) notes.push("DNS \u5DF2\u6620\u5C04\u4E3A sing-box 1.14 \u683C\u5F0F\uFF1Afake-ip " + servers.find((x) => x.tag === "fake-ip")?.inet4_range + " + \u52A0\u5BC6/\u672C\u5730\u4E0A\u6E38");
  else notes.push("DNS \u5DF2\u6620\u5C04\u4E3A sing-box 1.14 \u683C\u5F0F\uFF1A" + (primaryList.length ? primaryList.join(" / ") : "local") + (fallbackList.length ? "\uFF0Cfallback\uFF1A" + fallbackList.join(" / ") : ""));
  return { dns, notes };
}
function sbSplitLogicalSubrules(payload) {
  let p = String(payload || "").trim();
  if (p.startsWith("(") && p.endsWith(")")) p = p.slice(1, -1).trim();
  const out = [];
  let cur = "", depth = 0;
  for (const ch of p) {
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    if (ch === "," && depth === 0) {
      if (cur.trim()) out.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out.map((x) => {
    let t = x.trim();
    if (t.startsWith("(") && t.endsWith(")")) t = t.slice(1, -1).trim();
    return t;
  }).filter(Boolean);
}
function parseMihomoMatcher(typeRaw, payload, ctx) {
  const type2 = String(typeRaw || "").trim().toUpperCase();
  const val = String(payload || "").trim();
  if (type2 === "DOMAIN") return { matcher: { domain: [val.toLowerCase()] } };
  if (type2 === "DOMAIN-SUFFIX") return { matcher: { domain_suffix: [val.replace(/^(\+\.|\.)/, "").toLowerCase()] } };
  if (type2 === "DOMAIN-KEYWORD") return { matcher: { domain_keyword: [val.toLowerCase()] } };
  if (type2 === "DOMAIN-REGEX") {
    try {
      new RegExp(val);
    } catch {
      return { reason: "DOMAIN-REGEX \u6B63\u5219\u975E\u6CD5\uFF1A" + val };
    }
    return { matcher: { domain_regex: [val] } };
  }
  if (type2 === "DOMAIN-WILDCARD") {
    const m = sbDomainPatternToMatcher(val);
    return m ? { matcher: m } : { reason: "DOMAIN-WILDCARD \u683C\u5F0F\u975E\u6CD5\uFF1A" + val };
  }
  if (type2 === "IP-CIDR" || type2 === "IP-CIDR6") {
    if (!/^[0-9a-fA-F:.]+\/\d{1,3}$/.test(val)) return { reason: "IP-CIDR \u683C\u5F0F\u975E\u6CD5\uFF1A" + val };
    return { matcher: { ip_cidr: [val] } };
  }
  if (type2 === "SRC-IP-CIDR") {
    if (!/^[0-9a-fA-F:.]+\/\d{1,3}$/.test(val)) return { reason: "SRC-IP-CIDR \u683C\u5F0F\u975E\u6CD5\uFF1A" + val };
    return { matcher: { source_ip_cidr: [val] } };
  }
  if (type2 === "DST-PORT" || type2 === "SRC-PORT") {
    const single = /^\d+$/.test(val) && Number(val) >= 0 && Number(val) <= 65535;
    const range = /^(\d+)-(\d+)$/.exec(val);
    if (single) return { matcher: type2 === "DST-PORT" ? { port: [Number(val)] } : { source_port: [Number(val)] } };
    if (range) return { matcher: type2 === "DST-PORT" ? { port_range: [range[1] + ":" + range[2]] } : { source_port_range: [range[1] + ":" + range[2]] } };
    return { reason: type2 + " \u683C\u5F0F\u975E\u6CD5\uFF1A" + val };
  }
  if (type2 === "PROCESS-NAME") return { matcher: { process_name: [val] } };
  if (type2 === "PROCESS-PATH") return { matcher: { process_path: [val] } };
  if (type2 === "NETWORK") {
    const n = val.toLowerCase();
    if (n !== "tcp" && n !== "udp") return { reason: "NETWORK \u4EC5\u652F\u6301 tcp/udp\uFF1A" + val };
    return { matcher: { network: [n] } };
  }
  if (type2 === "IP-VERSION") {
    const v = val.replace(/^ip/i, "");
    if (v !== "4" && v !== "6") return { reason: "IP-VERSION \u683C\u5F0F\u975E\u6CD5\uFF1A" + val };
    return { matcher: { ip_version: Number(v) } };
  }
  if (type2 === "GEOIP" || type2 === "SRC-GEOIP") {
    const code = val.toUpperCase();
    if (code === "LAN" || code === "PRIVATE") {
      const lan = ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "100.64.0.0/10", "169.254.0.0/16", "fc00::/7", "fe80::/10"];
      return { matcher: type2 === "SRC-GEOIP" ? { source_ip_cidr: lan } : { ip_cidr: lan } };
    }
    if (type2 === "SRC-GEOIP") return { reason: "SRC-GEOIP \u9700\u8981\u5BF9\u5E94\u56FD\u5BB6\u6E90\u5730\u5740\u89C4\u5219\u96C6\uFF0Csing-box \u672A\u6620\u5C04" };
    const tag = ctx ? sbRegisterGeo(ctx, "geoip", code.toLowerCase()) : null;
    if (tag) return { matcher: { rule_set: [tag] } };
    return { reason: "GEOIP," + code + " \u7F3A\u5C11\u968F\u5305/\u672C\u5730 sing-box \u89C4\u5219\u96C6 geoip-" + code.toLowerCase() + ".srs\uFF0C\u672A\u6620\u5C04" };
  }
  if (type2 === "GEOSITE") {
    const tag = ctx ? sbRegisterGeo(ctx, "geosite", val.toLowerCase()) : null;
    if (tag) return { matcher: { rule_set: [tag] } };
    return { reason: "GEOSITE," + val + " \u7F3A\u5C11\u968F\u5305/\u672C\u5730 sing-box \u89C4\u5219\u96C6 geosite-" + val.toLowerCase() + ".srs\uFF0C\u672A\u6620\u5C04" };
  }
  if (type2 === "RULE-SET") {
    const tag = ctx ? sbRegisterProvider(ctx, val) : null;
    if (tag) return { matcher: { rule_set: [tag] } };
    const err2 = ctx?.providerErrors.get(val) || "\u89C4\u5219\u96C6\u7F13\u5B58\u4E0D\u5B58\u5728\u6216\u672A\u542F\u7528";
    return { reason: "RULE-SET," + val + " \u672A\u6620\u5C04\uFF1A" + err2 };
  }
  return { reason: "\u89C4\u5219\u7C7B\u578B " + type2 + " \u7B2C\u4E00\u7248\u672A\u6620\u5C04\u5230 sing-box" };
}
function sbParseLogicalRule(typeRaw, payload, ctx) {
  const type2 = String(typeRaw || "").trim().toUpperCase();
  const subs = sbSplitLogicalSubrules(payload);
  if (!subs.length) return { reason: "\u903B\u8F91\u89C4\u5219 " + type2 + " \u7F3A\u5C11\u5B50\u89C4\u5219" };
  const rules = [];
  for (const sub of subs) {
    const toks = splitRuleTokens(sub).map((x) => x.trim());
    const st = (toks[0] || "").toUpperCase();
    if (st === "AND" || st === "OR" || st === "NOT") {
      const nested = sbParseLogicalRule(st, toks[1] || "", ctx);
      if (!nested.matcher) return nested;
      rules.push(nested.matcher);
    } else {
      const m = parseMihomoMatcher(st, toks[1] || "", ctx);
      if (!m.matcher) return m;
      rules.push(m.matcher);
    }
  }
  const mode = type2 === "OR" ? "or" : "and";
  const matcher = { type: "logical", mode, rules };
  if (type2 === "NOT") {
    if (rules.length !== 1) return { reason: "NOT \u903B\u8F91\u89C4\u5219\u53EA\u652F\u6301\u5355\u4E2A\u5B50\u6761\u4EF6" };
    matcher.mode = "and";
    matcher.invert = true;
  }
  return { matcher };
}
function sbMergeHeadlessRules(matchers) {
  const grouped = /* @__PURE__ */ new Map();
  const complex = [];
  for (const m of matchers) {
    if (!m || typeof m !== "object") continue;
    const keys = Object.keys(m);
    if (keys.length === 1 && keys[0] !== "type" && !keys[0].startsWith("source_") && !keys[0].endsWith("_is_private") && keys[0] !== "ip_version" && keys[0] !== "rule_set") {
      const k = keys[0];
      const v = m[k];
      const arr = grouped.get(k) || [];
      if (Array.isArray(v)) arr.push(...v);
      else arr.push(v);
      grouped.set(k, arr);
    } else complex.push(m);
  }
  const rules = [];
  for (const [k, vals] of grouped) {
    const uniq = Array.from(new Set(vals.map((x) => typeof x === "number" ? x : String(x))));
    if (uniq.length) rules.push({ [k]: uniq });
  }
  rules.push(...complex);
  return rules;
}
function sbRegisterProvider(ctx, rawName) {
  const name = String(rawName || "").trim();
  if (!name) return null;
  if (ctx.providerTags.has(name)) return ctx.providerTags.get(name) || null;
  if (ctx.providerErrors.has(name)) return null;
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(name)) {
    ctx.providerErrors.set(name, "\u89C4\u5219\u96C6\u540D\u79F0\u4E0D\u5408\u6CD5");
    return null;
  }
  const meta = ctx.providerMeta.get(name);
  if (!meta) {
    ctx.providerErrors.set(name, "\u672A\u627E\u5230\u5DF2\u914D\u7F6E\u7684\u89C4\u5219\u96C6");
    return null;
  }
  const file2 = ctx.userData ? ruleSetPath(ctx.userData, name) : "";
  let text = "";
  try {
    if (file2 && import_node_fs4.default.existsSync(file2)) text = import_node_fs4.default.readFileSync(file2, "utf-8");
  } catch {
    text = "";
  }
  if (!text.trim()) {
    ctx.providerErrors.set(name, "\u672C\u5730\u89C4\u5219\u96C6\u7F13\u5B58 ruleset/" + name + ".yaml \u4E0D\u5B58\u5728\uFF0C\u8BF7\u5148\u5728\u89C4\u5219\u96C6\u9875\u66F4\u65B0\u4E0B\u8F7D");
    return null;
  }
  let entries = [];
  try {
    entries = extractRuleProviderEntries(text);
  } catch (e) {
    ctx.providerErrors.set(name, "\u89C4\u5219\u96C6\u89E3\u6790\u5931\u8D25\uFF1A" + String(e && e.message || e));
    return null;
  }
  const behavior = meta.behavior === "domain" || meta.behavior === "ipcidr" ? meta.behavior : "classical";
  const matchers = [];
  if (behavior === "domain") {
    const domains = [], suffixes = [], regexes = [];
    for (const e of entries) {
      const p = e.trim().toLowerCase();
      if (!p) continue;
      if (p.startsWith("+.")) suffixes.push(p.slice(2));
      else if (p.startsWith(".")) suffixes.push(p.slice(1));
      else if (p.startsWith("*.")) suffixes.push(p.slice(2));
      else if (p.includes("*")) regexes.push("^" + p.split("*").map(sbEscapeRegexLiteral).join("[^.]+") + "$");
      else domains.push(p);
    }
    if (domains.length) matchers.push({ domain: Array.from(new Set(domains)) });
    if (suffixes.length) matchers.push({ domain_suffix: Array.from(new Set(suffixes)) });
    if (regexes.length) matchers.push({ domain_regex: Array.from(new Set(regexes)) });
  } else if (behavior === "ipcidr") {
    const cidrs = entries.filter((e) => /^[0-9a-fA-F:.]+\/\d{1,3}$/.test(e.trim())).map((e) => e.trim());
    if (cidrs.length) matchers.push({ ip_cidr: Array.from(new Set(cidrs)) });
  } else {
    for (const line of entries) {
      const raw = String(line || "").trim();
      if (!raw) continue;
      const toks = splitRuleTokens(raw).map((x) => x.trim());
      const t = (toks[0] || "").toUpperCase();
      if (t === "MATCH" || t === "FINAL") continue;
      if (t === "AND" || t === "OR" || t === "NOT") {
        const lg = sbParseLogicalRule(t, toks[1] || "", ctx);
        if (lg.matcher) matchers.push(lg.matcher);
        continue;
      }
      if (toks.length < 2) continue;
      const m = parseMihomoMatcher(t, toks[1] || "", ctx);
      if (m.matcher) matchers.push(m.matcher);
    }
  }
  const rules = sbMergeHeadlessRules(matchers);
  if (!rules.length) {
    ctx.providerErrors.set(name, "\u89C4\u5219\u96C6\u65E0\u53EF\u7528\u6761\u76EE");
    return null;
  }
  const tag = "rs-" + name;
  ctx.ruleSetDefs.push({ type: "inline", tag, rules });
  ctx.ruleSetTags.add(tag);
  ctx.providerTags.set(name, tag);
  ctx.notes.push("\u89C4\u5219\u96C6\u300C" + name + "\u300D\u5DF2\u8F6C\u6362\u4E3A sing-box inline rule_set\uFF08" + entries.length + " \u6761\u76EE\uFF0Cbehavior=" + behavior + "\uFF09");
  return tag;
}
var SB_UTLS_FINGERPRINTS = /* @__PURE__ */ new Set(["chrome", "firefox", "safari", "ios", "android", "edge", "360", "qq", "random", "randomized"]);
function sbTlsFromMihomo(p, defaultServer, force = false) {
  const ro = p["reality-opts"];
  const tlsOn = force || p.tls === true || ro && typeof ro === "object";
  if (!tlsOn) return null;
  const t = { enabled: true };
  const sni = String(p.servername || p.sni || p.peer || "").trim();
  if (sni) t.server_name = sni;
  else if (defaultServer) t.server_name = defaultServer;
  if (p["skip-cert-verify"] === true) t.insecure = true;
  if (Array.isArray(p.alpn) && p.alpn.length) t.alpn = p.alpn.map(String);
  const fp = String(p["client-fingerprint"] || "").trim().toLowerCase();
  if (fp && SB_UTLS_FINGERPRINTS.has(fp)) t.utls = { enabled: true, fingerprint: fp };
  if (ro && typeof ro === "object" && ro["public-key"]) {
    const r = { enabled: true, public_key: String(ro["public-key"]) };
    if (ro["short-id"]) r.short_id = String(ro["short-id"]);
    t.reality = r;
  }
  return t;
}
function sbTransportFromMihomo(p) {
  const net3 = String(p.network || "tcp").toLowerCase();
  if (!net3 || net3 === "tcp" || net3 === "none") return {};
  if (net3 === "ws") {
    const wo = p["ws-opts"] || p["ws-opts-legacy"] || {};
    const path14 = String(wo.path || p["ws-path"] || "/");
    const ho = wo.headers && typeof wo.headers === "object" ? wo.headers : p["ws-headers"] || {};
    const headers = {};
    for (const [k, v] of Object.entries(ho)) headers[String(k)] = String(Array.isArray(v) ? v[0] : v);
    if (wo["v2ray-http-upgrade"] === true) {
      const host = headers.Host || headers.host || "";
      return { transport: { type: "httpupgrade", path: path14, ...host ? { host } : {} } };
    }
    const t = { type: "ws", path: path14 };
    if (Object.keys(headers).length) t.headers = headers;
    if (Number(wo["max-early-data"]) > 0) {
      t.max_early_data = Number(wo["max-early-data"]);
      if (wo["early-data-header-name"]) t.early_data_header_name = String(wo["early-data-header-name"]);
    }
    return { transport: t };
  }
  if (net3 === "grpc") {
    const go = p["grpc-opts"] || {};
    return { transport: { type: "grpc", service_name: String(go["grpc-service-name"] || "") } };
  }
  if (net3 === "h2" || net3 === "http") {
    const o = net3 === "h2" ? p["h2-opts"] || {} : p["http-opts"] || {};
    const hosts = Array.isArray(o.host) ? o.host.map(String) : o.host ? [String(o.host)] : [];
    const path14 = Array.isArray(o.path) ? String(o.path[0] || "/") : String(o.path || "/");
    const t = { type: "http", path: path14 };
    if (hosts.length) t.host = hosts;
    if (net3 === "http" && o.headers && typeof o.headers === "object") {
      const headers = {};
      for (const [k, v] of Object.entries(o.headers)) headers[String(k)] = Array.isArray(v) ? v.map(String).join(",") : String(v);
      if (Object.keys(headers).length) t.headers = headers;
    }
    return { transport: t };
  }
  return { reason: "\u4F20\u8F93\u5C42 " + net3 + " \u7B2C\u4E00\u7248\u672A\u6620\u5C04" };
}
function sbMuxFromMihomo(p) {
  const sm = p.smux;
  if (!sm || sm.enable !== true) return null;
  const m = { enabled: true, protocol: "smux" };
  if (Number(sm["max-connections"]) > 0) m.max_connections = Math.round(Number(sm["max-connections"]));
  if (Number(sm["min-streams"]) > 0) m.min_streams = Math.round(Number(sm["min-streams"]));
  if (sm.padding === true) m.padding = true;
  return m;
}
function mihomoProxyToSingboxOutbound(p, detour) {
  const tag = String(p && p.name || "").trim();
  const type2 = String(p && p.type || "").toLowerCase();
  if (type2 === "zerotier") return { reason: "ZeroTier \u4EC5\u652F\u6301 mihomo \u5185\u6838\uFF08sing-box \u65E0\u5BF9\u5E94\u51FA\u7AD9\uFF09" };
  if (type2 === "mieru") return { reason: "Mieru \u4EC5\u652F\u6301 mihomo \u5185\u6838\uFF08sing-box \u65E0\u5BF9\u5E94\u51FA\u7AD9\uFF09" };
  if (type2 === "amneziawg" || type2 === "awg") return { reason: "AmneziaWG \u4EC5\u652F\u6301 mihomo \u5185\u6838\uFF08sing-box \u65E0\u5BF9\u5E94\u51FA\u7AD9\uFF09" };
  const server = String(p && p.server || "").trim();
  const port = Number(p && p.port);
  if (!tag || !server || !Number.isFinite(port) || port <= 0 || port > 65535) return { reason: "\u8282\u70B9\u7F3A\u5C11\u540D\u79F0/\u670D\u52A1\u5668/\u7AEF\u53E3" };
  const base = { tag, server, server_port: Math.round(port) };
  if (detour) base.detour = detour;
  if (type2 === "ss") {
    if (!p.cipher || !p.password) return { reason: "shadowsocks \u7F3A\u5C11\u52A0\u5BC6\u65B9\u5F0F\u6216\u5BC6\u7801" };
    const ob = { type: "shadowsocks", ...base, method: String(p.cipher), password: String(p.password) };
    if (p.plugin) {
      const pn = String(p.plugin).toLowerCase();
      const po = p["plugin-opts"] && typeof p["plugin-opts"] === "object" ? p["plugin-opts"] : {};
      if (pn === "obfs" || pn === "obfs-local" || pn === "simple-obfs") {
        const mode = String(po.mode || "http").toLowerCase();
        if (mode !== "http" && mode !== "tls") return { reason: "shadowsocks obfs \u6A21\u5F0F " + mode + " \u672A\u6620\u5C04" };
        ob.plugin = "obfs-local";
        ob.plugin_opts = "obfs=" + mode + (po.host ? ";obfs-host=" + String(po.host) : "");
      } else if (pn === "v2ray-plugin") {
        const mode = String(po.mode || "websocket").toLowerCase();
        if (mode !== "websocket" && mode !== "websocket-legacy") return { reason: "shadowsocks v2ray-plugin \u6A21\u5F0F " + mode + " \u672A\u6620\u5C04" };
        const opts = ["mode=websocket"];
        if (po.tls === true) opts.push("tls");
        if (po.host) opts.push("host=" + String(Array.isArray(po.host) ? po.host[0] : po.host));
        if (po.path) opts.push("path=" + String(po.path));
        if (po.mux === false) opts.push("mux=0");
        ob.plugin = "v2ray-plugin";
        ob.plugin_opts = opts.join(";");
      } else {
        return { reason: "shadowsocks \u63D2\u4EF6 " + p.plugin + " \u672A\u6620\u5C04" };
      }
    }
    return { outbound: ob };
  }
  if (type2 === "vmess") {
    if (!p.uuid) return { reason: "vmess \u7F3A\u5C11 uuid" };
    const tr = sbTransportFromMihomo(p);
    if (tr.reason) return { reason: tr.reason };
    const ob = { type: "vmess", ...base, uuid: String(p.uuid), security: String(p.cipher || "auto"), alter_id: Number(p.alterId ?? p.alter_id ?? 0) || 0 };
    const tls3 = sbTlsFromMihomo(p, server);
    if (tls3) ob.tls = tls3;
    if (tr.transport) ob.transport = tr.transport;
    const mx = sbMuxFromMihomo(p);
    if (mx) ob.multiplex = mx;
    return { outbound: ob };
  }
  if (type2 === "vless") {
    if (!p.uuid) return { reason: "vless \u7F3A\u5C11 uuid" };
    const tr = sbTransportFromMihomo(p);
    if (tr.reason) return { reason: tr.reason };
    const ob = { type: "vless", ...base, uuid: String(p.uuid) };
    if (p.flow) {
      const f = String(p.flow).trim().toLowerCase();
      if (f === "xtls-rprx-vision") ob.flow = "xtls-rprx-vision";
      else if (f.startsWith("xtls-rprx-vision")) ob.flow = "xtls-rprx-vision";
    }
    const tls3 = sbTlsFromMihomo(p, server);
    if (tls3) ob.tls = tls3;
    if (tr.transport) ob.transport = tr.transport;
    const mx = sbMuxFromMihomo(p);
    if (mx) ob.multiplex = mx;
    return { outbound: ob };
  }
  if (type2 === "trojan") {
    if (!p.password) return { reason: "trojan \u7F3A\u5C11\u5BC6\u7801" };
    const tr = sbTransportFromMihomo(p);
    if (tr.reason) return { reason: tr.reason };
    const ob = { type: "trojan", ...base, password: String(p.password), tls: sbTlsFromMihomo(p, server, true) };
    if (tr.transport) ob.transport = tr.transport;
    const mx = sbMuxFromMihomo(p);
    if (mx) ob.multiplex = mx;
    return { outbound: ob };
  }
  if (type2 === "hysteria2") {
    if (!p.password) return { reason: "hysteria2 \u7F3A\u5C11\u5BC6\u7801" };
    const ob = { type: "hysteria2", ...base, password: String(p.password), tls: sbTlsFromMihomo(p, server, true) };
    if (p.obfs) ob.obfs = { type: String(p.obfs), password: String(p["obfs-password"] || "") };
    if (p.ports) {
      const sp = sbPortRangesToSingbox(p.ports);
      if (sp.length) {
        ob.server_ports = sp;
        delete ob.server_port;
      }
    }
    if (p["hop-interval"]) {
      const sec = sbDurationToSeconds(p["hop-interval"]);
      if (sec > 0) ob.hop_interval = sec + "s";
    }
    if (p.up) ob.up_mbps = sbMbpsNumber(p.up);
    if (p.down) ob.down_mbps = sbMbpsNumber(p.down);
    return { outbound: ob };
  }
  if (type2 === "hysteria") {
    if (!p["auth-str"]) return { reason: "hysteria \u7F3A\u5C11 auth-str" };
    const ob = { type: "hysteria", ...base, auth_str: String(p["auth-str"]), tls: sbTlsFromMihomo(p, server, true) };
    if (p.obfs) ob.obfs = String(p.obfs);
    if (p.ports) {
      const sp = sbPortRangesToSingbox(p.ports);
      if (sp.length) {
        ob.server_ports = sp;
        delete ob.server_port;
      }
    }
    if (p["hop-interval"]) {
      const sec = sbDurationToSeconds(p["hop-interval"]);
      if (sec > 0) ob.hop_interval = sec + "s";
    }
    const up = sbMbpsNumber(p.up), down = sbMbpsNumber(p.down);
    ob.up_mbps = up > 0 ? up : 10;
    ob.down_mbps = down > 0 ? down : 50;
    return { outbound: ob };
  }
  if (type2 === "tuic") {
    if (!p.uuid || !p.password && !p.token) return { reason: "tuic \u7F3A\u5C11 uuid \u6216\u5BC6\u7801" };
    const tls3 = sbTlsFromMihomo(p, server, true);
    if (p["disable-sni"] === true && tls3) tls3.disable_sni = true;
    const ob = { type: "tuic", ...base, uuid: String(p.uuid), password: String(p.password || p.token || ""), tls: tls3 };
    const cc = String(p["congestion-controller"] || "cubic").toLowerCase();
    if (cc === "cubic" || cc === "new_reno" || cc === "bbr") ob.congestion_control = cc;
    if (p["udp-over-stream"] === true) ob.udp_over_stream = true;
    else {
      const um = String(p["udp-relay-mode"] || "native").toLowerCase();
      ob.udp_relay_mode = um === "quic" ? "quic" : "native";
    }
    if (p["reduce-rtt"] === true) ob.zero_rtt_handshake = true;
    if (p["heartbeat-interval"]) {
      const sec = sbDurationToSeconds(p["heartbeat-interval"]);
      if (sec > 0) ob.heartbeat = sec + "s";
    }
    return { outbound: ob };
  }
  if (type2 === "anytls") {
    if (!p.password) return { reason: "anytls \u7F3A\u5C11\u5BC6\u7801" };
    const ob = { type: "anytls", ...base, password: String(p.password), tls: sbTlsFromMihomo(p, server, true) };
    return { outbound: ob };
  }
  if (type2 === "snell") {
    if (!p.psk) return { reason: "snell \u7F3A\u5C11 psk" };
    let ver = Number(p.version) > 0 ? Math.round(Number(p.version)) : 4;
    if (ver === 5) ver = 4;
    if (ver !== 4 && ver !== 6) return { reason: "snell \u7248\u672C v" + ver + " \u672A\u6620\u5C04\uFF08sing-box \u652F\u6301 v4/v6\uFF09" };
    const ob = { type: "snell", ...base, version: ver, psk: String(p.psk) };
    if (ver === 4) {
      const oo = p["obfs-opts"] && typeof p["obfs-opts"] === "object" ? p["obfs-opts"] : {};
      const mode = String(oo.mode || "").toLowerCase();
      if (mode === "http") {
        ob.obfs_mode = "http";
        if (oo.host) ob.obfs_host = String(oo.host);
      }
    }
    return { outbound: ob };
  }
  if (type2 === "zerotier") return { reason: "ZeroTier \u4EC5\u652F\u6301 mihomo \u5185\u6838\uFF08sing-box \u65E0\u5BF9\u5E94\u51FA\u7AD9\uFF09" };
  if (type2 === "mieru") return { reason: "Mieru \u4EC5\u652F\u6301 mihomo \u5185\u6838\uFF08sing-box \u65E0\u5BF9\u5E94\u51FA\u7AD9\uFF09" };
  if (type2 === "amneziawg" || type2 === "awg") return { reason: "AmneziaWG \u4EC5\u652F\u6301 mihomo \u5185\u6838\uFF08sing-box \u65E0\u5BF9\u5E94\u51FA\u7AD9\uFF09" };
  if (type2 === "wireguard") {
    if (p["amnezia-wg-option"] && typeof p["amnezia-wg-option"] === "object") return { reason: "AmneziaWG \u4EC5\u652F\u6301 mihomo \u5185\u6838\uFF08sing-box \u65E0\u5BF9\u5E94\u51FA\u7AD9\uFF09" };
    if (!p["private-key"] || !p["public-key"]) return { reason: "wireguard \u7F3A\u5C11\u5BC6\u94A5" };
    const addr = [p.ip, p.ipv6].filter((x) => x !== void 0 && x !== null && String(x).trim() !== "").map(String);
    if (!addr.length) return { reason: "wireguard \u7F3A\u5C11\u672C\u5730\u5730\u5740" };
    const peer = { address: server, port: Math.round(port), public_key: String(p["public-key"]), allowed_ips: ["0.0.0.0/0", "::/0"] };
    if (p["pre-shared-key"]) peer.pre_shared_key = String(p["pre-shared-key"]);
    const ep = { type: "wireguard", tag, address: addr, private_key: String(p["private-key"]), peers: [peer] };
    if (Number(p.mtu) > 0) ep.mtu = Math.round(Number(p.mtu));
    if (detour) ep.detour = detour;
    return { endpoint: ep };
  }
  if (type2 === "socks5" || type2 === "socks") {
    const ob = { type: "socks", ...base, version: "5" };
    if (p.username) ob.username = String(p.username);
    if (p.password) ob.password = String(p.password);
    const tls3 = sbTlsFromMihomo(p, server);
    if (tls3) ob.tls = tls3;
    return { outbound: ob };
  }
  if (type2 === "http") {
    const ob = { type: "http", ...base };
    if (p.username) ob.username = String(p.username);
    if (p.password) ob.password = String(p.password);
    const tls3 = sbTlsFromMihomo(p, server);
    if (tls3) ob.tls = tls3;
    return { outbound: ob };
  }
  return { reason: "\u534F\u8BAE " + (type2 || "unknown") + " \u672A\u6620\u5C04\u5230 sing-box \u51FA\u7AD9\uFF08sing-box \u4E0D\u652F\u6301\u8BE5\u534F\u8BAE\u6216\u5B57\u6BB5\uFF09" };
}
function sbResolvePolicy(raw, validTags) {
  const p = String(raw || "").trim();
  if (!p) return null;
  const up = p.toUpperCase();
  if (up === "DIRECT") return "direct";
  if (up === "REJECT" || up === "REJECT-DROP") return "REJECT";
  if (validTags.has(p)) return p;
  for (const t of validTags) if (t.toLowerCase() === p.toLowerCase()) return t;
  return null;
}
function mihomoRuleToSingbox(line, validTags, ctx) {
  const raw = String(line || "").trim();
  if (!raw) return { reason: "\u7A7A\u89C4\u5219" };
  const toks = splitRuleTokens(raw).map((x) => x.trim());
  const type2 = (toks[0] || "").toUpperCase();
  if (type2 === "MATCH" || type2 === "FINAL") {
    const target2 = sbResolvePolicy(toks[1] || "", validTags);
    if (!target2) return { reason: "\u515C\u5E95\u7B56\u7565\u4E0D\u5B58\u5728\uFF1A" + (toks[1] || "\u7A7A") };
    return { final: target2 };
  }
  if (toks.length < 3) return { reason: "\u89C4\u5219\u683C\u5F0F\u4E0D\u5B8C\u6574" };
  let pIdx = toks.length - 1;
  if (toks[pIdx].toLowerCase() === "no-resolve") pIdx--;
  const payload = (toks[1] || "").trim();
  const policyRaw = (toks[pIdx] || "").trim();
  const target = sbResolvePolicy(policyRaw, validTags);
  if (!target) return { reason: "\u7B56\u7565\u4E0D\u5B58\u5728\uFF1A" + (policyRaw || "\u7A7A") };
  if (type2 === "AND" || type2 === "OR" || type2 === "NOT") {
    const lg = sbParseLogicalRule(type2, payload, ctx);
    if (!lg.matcher) return { reason: lg.reason || "\u903B\u8F91\u89C4\u5219 " + type2 + " \u672A\u6620\u5C04" };
    return { rule: { ...lg.matcher, outbound: target } };
  }
  const m = parseMihomoMatcher(type2, payload, ctx);
  if (!m.matcher) return { reason: m.reason || "\u89C4\u5219\u7C7B\u578B " + type2 + " \u672A\u6620\u5C04" };
  return { rule: { ...m.matcher, outbound: target } };
}
function buildSingboxConfig(allProxies, subRules, settings, importedGroups = [], opts = {}) {
  const report = { mode: "rule", proxyCount: 0, outboundCount: 0, ruleCount: 0, final: "direct", unsupportedProxies: [], unsupportedRules: [], notes: [] };
  const sbCtx = createSbRuleCtx(settings, opts);
  const autoRename = settings.autoRename !== false;
  const valid = (allProxies || []).filter(isValidProxy);
  const seen = /* @__PURE__ */ new Map();
  const subNames = {};
  const proxies = valid.map((raw) => JSON.parse(JSON.stringify(normalizeCipher(raw)))).map((p) => {
    const sid = p.__subId;
    let out = p;
    const n = seen.get(p.name);
    if (n !== void 0) {
      seen.set(p.name, n + 1);
      if (autoRename) out = { ...p, name: p.name + "-" + (n + 1) };
    } else seen.set(p.name, 0);
    if (sid) (subNames[sid] || (subNames[sid] = [])).push(out.name);
    delete out.__subId;
    return out;
  });
  const chains = settings.proxyChains && typeof settings.proxyChains === "object" ? settings.proxyChains : {};
  for (const p of proxies) {
    const via = chains[p.name];
    if (via && via !== p.name) p["dialer-proxy"] = via;
  }
  const sbGlobalFingerprint = normalizeTlsFingerprint(settings.tlsFingerprint);
  if (sbGlobalFingerprint) {
    for (const p of proxies) {
      if (!p["client-fingerprint"]) p["client-fingerprint"] = sbGlobalFingerprint;
    }
  }
  const fp = settings.frontProxy;
  let frontOutbound = null;
  let frontTag = "";
  if (fp && fp.enable && fp.server && Number(fp.port) > 0) {
    frontTag = "\u26D3 \u524D\u7F6E\u4EE3\u7406";
    const ftype = fp.type === "http" ? "http" : "socks";
    frontOutbound = { type: ftype, tag: frontTag, server: String(fp.server).trim(), server_port: Math.round(Number(fp.port)) };
    if (ftype === "socks") frontOutbound.version = "5";
    if (fp.username) frontOutbound.username = String(fp.username);
    if (fp.password) frontOutbound.password = String(fp.password);
    for (const p of proxies) p["dialer-proxy"] = frontTag;
    report.notes.push("\u524D\u7F6E\u4EE3\u7406\u5DF2\u6620\u5C04\u4E3A sing-box detour \u51FA\u7AD9\uFF08" + ftype + "\uFF09");
  }
  const nodeOutbounds = [];
  const nodeEndpoints = [];
  const nodeNames = [];
  const nodeNameSet = /* @__PURE__ */ new Set();
  for (const p of proxies) {
    let detour;
    const via = String(p["dialer-proxy"] || "").trim();
    if (via) {
      if (via === frontTag) detour = frontTag;
      else if (proxies.some((x) => x.name === via)) detour = via;
      else report.notes.push("\u8282\u70B9\u300C" + p.name + "\u300D\u7684\u4EE3\u7406\u94FE\u76EE\u6807\u300C" + via + "\u300D\u4E0D\u5B58\u5728\uFF0C\u5DF2\u5FFD\u7565 detour");
    }
    const res = mihomoProxyToSingboxOutbound(p, detour);
    const ob = res.outbound || res.endpoint;
    if (!ob) {
      report.unsupportedProxies.push({ name: String(p.name || ""), type: String(p.type || ""), reason: res.reason || "\u672A\u6620\u5C04" });
      continue;
    }
    if (res.endpoint) nodeEndpoints.push(res.endpoint);
    else nodeOutbounds.push(res.outbound);
    nodeNames.push(ob.tag);
    nodeNameSet.add(ob.tag);
  }
  report.proxyCount = nodeNames.length;
  const testUrl = settings.delayTestUrl || DEFAULT_DELAY_TEST_URL;
  const testInterval = Number(settings.delayTestInterval) > 0 ? Math.round(Number(settings.delayTestInterval)) : 300;
  const intervalStr = testInterval + "s";
  const rawTolerance = Number.isFinite(Number(settings.delayTestTolerance)) ? Number(settings.delayTestTolerance) : 50;
  const testTolerance = settings.gentlePolicy === false ? 0 : rawTolerance;
  const smartPick = !!(settings.smartPickGroup || settings.smartPickCross);
  const simpleMode = !!settings.simpleMode && !smartPick;
  const builtinNames = /* @__PURE__ */ new Set(["PROXY", "AUTO"]);
  const reserved = /* @__PURE__ */ new Set([...builtinNames, "direct", "REJECT", ...nodeNameSet]);
  const groupOutbounds = [];
  const groupNames = [];
  const userGroups = Array.isArray(settings.groups) ? settings.groups : [];
  const customNames = [];
  for (const g of userGroups) {
    if (!g || !g.name || reserved.has(g.name)) continue;
    let scope = nodeNames;
    if (g.subId && subNames[g.subId] && subNames[g.subId].length) {
      const inSub = subNames[g.subId].filter((n) => nodeNameSet.has(n));
      if (inSub.length) scope = inSub;
    }
    let members = Array.isArray(g.members) && g.members.length ? g.members.filter((m) => nodeNameSet.has(m) || groupNames.includes(m)) : scope;
    if (typeof g.regex === "string" && g.regex.trim()) {
      try {
        const re = new RegExp(g.regex.trim());
        members = members.filter((m) => re.test(m));
      } catch {
      }
    }
    if (!members.length) members = (Array.isArray(g.regex) || g.subId) && scope.length ? scope : nodeNames;
    if (!members.length) continue;
    const isAuto = g.type === "url-test" || g.type === "fallback" || g.type === "load-balance";
    const ob = isAuto ? { type: "urltest", tag: g.name, outbounds: Array.from(new Set(members)), url: g.url || testUrl, interval: (Number(g.interval) > 0 ? Math.round(Number(g.interval)) : testInterval) + "s", tolerance: settings.gentlePolicy === false ? 0 : typeof g.tolerance === "number" ? g.tolerance : testTolerance } : { type: "selector", tag: g.name, outbounds: Array.from(new Set(members)) };
    if (isAuto && g.type !== "url-test") report.notes.push("\u5206\u7EC4\u300C" + g.name + "\u300D\u5728 mihomo \u4E3A " + g.type + "\uFF0Csing-box \u7B2C\u4E00\u7248\u6309 urltest \u5B9E\u73B0");
    groupOutbounds.push(ob);
    groupNames.push(g.name);
    customNames.push(g.name);
    reserved.add(g.name);
  }
  const incoming = [];
  const incomingNames = /* @__PURE__ */ new Set();
  for (const g of importedGroups || []) {
    if (!g || !g.name) continue;
    const nm = String(g.name);
    if (reserved.has(nm) || incomingNames.has(nm)) continue;
    incoming.push(g);
    incomingNames.add(nm);
  }
  const extraNames = [];
  for (const g of incoming) {
    const candidates = /* @__PURE__ */ new Set([...nodeNameSet, ...customNames, ...extraNames, ...incomingNames, "PROXY", "AUTO"]);
    const members = Array.from(new Set((g.proxies || []).filter((m) => candidates.has(m) && m !== g.name)));
    if (!members.length) continue;
    const t = String(g.type || "selector").toLowerCase();
    const isAuto = t === "urltest" || t === "url-test" || t === "fallback" || t === "load-balance";
    const ob = isAuto ? { type: "urltest", tag: g.name, outbounds: members, url: g.url || testUrl, interval: (Number(g.interval) > 0 ? Math.round(Number(g.interval)) : testInterval) + "s", tolerance: testTolerance } : { type: "selector", tag: g.name, outbounds: members };
    groupOutbounds.push(ob);
    extraNames.push(g.name);
    reserved.add(g.name);
  }
  const outbounds = [];
  let finalFallback = "direct";
  if (nodeNames.length) {
    if (simpleMode) {
      groupOutbounds.unshift({ type: "urltest", tag: "PROXY", outbounds: nodeNames.slice(), url: testUrl, interval: intervalStr, tolerance: testTolerance });
      finalFallback = "PROXY";
    } else {
      const members = Array.from(/* @__PURE__ */ new Set(["AUTO", ...customNames, ...extraNames, ...nodeNames]));
      groupOutbounds.unshift(
        { type: "selector", tag: "PROXY", outbounds: members },
        { type: "urltest", tag: "AUTO", outbounds: nodeNames.slice(), url: testUrl, interval: intervalStr, tolerance: testTolerance }
      );
      finalFallback = "PROXY";
      if (settings.enableFallback) report.notes.push("mihomo \u7684 AUTO fallback \u7EC4\u5728 sing-box \u7B2C\u4E00\u7248\u6309 urltest \u5B9E\u73B0");
    }
  }
  outbounds.push(...groupOutbounds, ...nodeOutbounds);
  if (frontOutbound) outbounds.push(frontOutbound);
  outbounds.push({ type: "direct", tag: "direct" });
  outbounds.push({ type: "block", tag: "REJECT" });
  const validTags = /* @__PURE__ */ new Set(["direct", "REJECT", ...groupNames, ...extraNames, ...nodeNames, ...nodeNames.length ? ["PROXY", "AUTO"] : []]);
  if (frontOutbound) validTags.add(frontTag);
  const routeCompat = settings.routeCompat !== false;
  const compatRule = (r) => routeCompat ? String(r || "").replace(/^\s*FINAL\s*,/i, "MATCH,") : r;
  const isMatchRule = (r) => /^MATCH\s*,/i.test((r || "").trim());
  const scene = Array.isArray(settings.scenes) ? settings.scenes.find((x) => x.id === settings.currentScene) : null;
  const sceneAll = scene && Array.isArray(scene.rules) ? scene.rules.filter(Boolean).map(compatRule) : [];
  const sceneMatch = sceneAll.find(isMatchRule) || "";
  const sceneBody = sceneAll.filter((r) => !isMatchRule(r));
  const userRules = Array.isArray(settings.customRules) ? settings.customRules.filter(Boolean).map(compatRule) : [];
  const modRules = moduleRules(Array.isArray(settings.modules) ? settings.modules : []);
  const allUserRules = [...modRules, ...userRules];
  const stunRules = settings.disableStun ? ["DST-PORT,3478,REJECT", "DST-PORT,5349,REJECT", "DST-PORT,19302,REJECT", "DST-PORT,19303,REJECT"] : [];
  const splitUser = splitRulesForMihomo(allUserRules);
  if (splitUser.mitm.length) report.notes.push("\u6709 " + splitUser.mitm.length + " \u6761 MITM \u89C4\u5219\uFF08USER-AGENT/URL-REGEX \u7B49\uFF09\u7531\u5E94\u7528\u4FA7 MITM \u5C42\u5904\u7406\uFF0C\u4E0D\u5199\u5165 sing-box \u5185\u6838\u914D\u7F6E");
  const nativeUserRules = [...stunRules, ...splitUser.native];
  const activeProviders = (Array.isArray(settings.ruleProviders) ? settings.ruleProviders : []).filter((r) => r && r.enabled && r.name && r.url);
  const ruleSetRules = activeProviders.map((r) => "RULE-SET," + r.name + "," + (r.target || "PROXY"));
  const ordered = [...nativeUserRules, ...ruleSetRules, ...sceneBody];
  const explicitMatch = ordered.find(isMatchRule) || "";
  const nativeMod = splitRulesForMihomo(modRules).native;
  const orderedNoMatch = ordered.filter((r) => !isMatchRule(r));
  const modPart = nativeMod.filter((r) => orderedNoMatch.includes(r));
  const restPart = orderedNoMatch.filter((r) => !nativeMod.includes(r));
  const custom = Array.from(/* @__PURE__ */ new Set([
    ...stunRules,
    ...modPart,
    ...LAN_DIRECT_RULES,
    ...DIRECT_SERVICE_RULES,
    ...restPart.filter((r) => r !== "GEOIP,CN,DIRECT" && r !== "GEOIP,CN,DIRECT,no-resolve"),
    ...SMART_DIRECT_RULES
  ]));
  let rawRules = [];
  if (!nodeNames.length) {
    rawRules = applyPolicyReplacements([...custom, "MATCH,DIRECT"], settings.policyReplacements, ["DIRECT", "REJECT", "REJECT-DROP", "PASS", "COMPATIBLE"]);
  } else {
    const allowedPolicies = /* @__PURE__ */ new Set(["DIRECT", "REJECT", "REJECT-DROP", "PASS", "COMPATIBLE", "PROXY", "AUTO", ...groupNames, ...extraNames]);
    const ruleOk = (r) => String(r).split(",").map((x) => x.trim()).some((t) => allowedPolicies.has(t));
    const activeProviderNames = new Set(activeProviders.map((r) => String(r.name)));
    const hasMissingRuleSet = (r) => {
      const refs = Array.from(String(r || "").matchAll(/RULE-SET\s*,\s*([^,()\s]+)/gi)).map((m) => m[1]);
      return refs.some((n) => !activeProviderNames.has(n));
    };
    const subNativeRaw = splitRulesForMihomo(subRules || []).native.filter(ruleOk).filter((r) => !hasMissingRuleSet(r));
    const subMatch = subNativeRaw.find(isMatchRule) || "";
    const subNative = Array.from(new Set(subNativeRaw.filter((r) => !isMatchRule(r) && r !== "GEOIP,CN,DIRECT" && r !== "GEOIP,CN,DIRECT,no-resolve")));
    const smartProxy = SMART_PROXY_RULES.filter((r) => !custom.includes(r) && !subNative.includes(r));
    const finalMatch = routeCompat ? sceneMatch || explicitMatch || subMatch || "MATCH,PROXY" : sceneMatch || explicitMatch || subMatch || "MATCH,DIRECT";
    rawRules = Array.from(/* @__PURE__ */ new Set([...custom, ...subNative, ...smartProxy, "GEOIP,CN,DIRECT", finalMatch]));
    rawRules = applyPolicyReplacements(rawRules, settings.policyReplacements, /* @__PURE__ */ new Set([...allowedPolicies, ...nodeNames]));
  }
  const mode = settings.mode === "global" || settings.mode === "direct" ? settings.mode : "rule";
  report.mode = mode;
  const sbRules = [];
  let final = finalFallback;
  if (mode === "direct") {
    final = "direct";
  } else if (mode === "global") {
    final = nodeNames.length ? validTags.has("PROXY") ? "PROXY" : nodeNames[0] : "direct";
  } else {
    let finalSet = false;
    for (const line of rawRules) {
      const mapped = mihomoRuleToSingbox(line, validTags, sbCtx);
      if (mapped.rule) {
        if (finalSet) {
          report.unsupportedRules.push({ rule: line, reason: "\u515C\u5E95\u89C4\u5219\u4E4B\u540E\u7684\u89C4\u5219\u4E0D\u4F1A\u547D\u4E2D\uFF0C\u5DF2\u5FFD\u7565" });
          continue;
        }
        sbRules.push(mapped.rule);
      } else if (mapped.final) {
        if (!finalSet) {
          final = mapped.final;
          finalSet = true;
        }
      } else {
        report.unsupportedRules.push({ rule: line, reason: mapped.reason || "\u672A\u6620\u5C04" });
      }
    }
    if (!finalSet) report.notes.push("\u914D\u7F6E\u4E2D\u6CA1\u6709\u660E\u786E\u515C\u5E95\u89C4\u5219\uFF0C\u672A\u547D\u4E2D\u6D41\u91CF\u9ED8\u8BA4\u8D70 " + final);
  }
  report.final = final;
  report.ruleCount = sbRules.length;
  report.outboundCount = outbounds.length + nodeEndpoints.length;
  const mixedPort = Number(settings.mixedPort) >= 1024 && Number(settings.mixedPort) <= 65535 ? Math.round(Number(settings.mixedPort)) : DEFAULT_MIXED_PORT;
  const controllerPort = Number(settings.controllerPort) >= 1024 && Number(settings.controllerPort) <= 65535 ? Math.round(Number(settings.controllerPort)) : 9090;
  const logLevelRaw = String(settings.logLevel || "info").toLowerCase();
  const logLevel = ["trace", "debug", "info", "warn", "error", "fatal", "panic"].includes(logLevelRaw) ? logLevelRaw : logLevelRaw === "silent" ? "error" : "info";
  const clashApi = { external_controller: "127.0.0.1:" + controllerPort };
  if (settings.controllerSecret) clashApi.secret = String(settings.controllerSecret);
  const tunCfg = settings.tun && typeof settings.tun === "object" ? settings.tun : {};
  const tunEnabled = tunCfg.enable === true;
  const inbounds = [{
    type: "mixed",
    tag: "mixed-in",
    listen: settings.allowLan ? "0.0.0.0" : "127.0.0.1",
    listen_port: mixedPort
  }];
  if (tunEnabled) {
    const stackRaw = String(tunCfg.stack || "mixed").toLowerCase();
    const stack = stackRaw === "system" || stackRaw === "gvisor" || stackRaw === "mixed" ? stackRaw : "mixed";
    const mtuRaw = Number(tunCfg.mtu);
    const mtu = Number.isFinite(mtuRaw) && mtuRaw >= 1280 && mtuRaw <= 65535 ? Math.round(mtuRaw) : 9e3;
    inbounds.push({
      type: "tun",
      tag: "tun-in",
      address: ["172.19.0.1/30", "fdfe:dcba:9876::1/126"],
      mtu,
      auto_route: true,
      strict_route: true,
      stack
    });
    report.notes.push("TUN \u5DF2\u6620\u5C04\u4E3A sing-box 1.14 tun \u5165\u7AD9\uFF08auto_route + strict_route + " + stack + "\uFF09");
  }
  const routeRules = [];
  if (tunEnabled) {
    routeRules.push({ action: "sniff" }, { protocol: "dns", action: "hijack-dns" });
  }
  routeRules.push(...sbRules);
  const dnsBuilt = buildSingboxDns(settings, sbCtx);
  report.notes.push(...dnsBuilt.notes, ...sbCtx.notes);
  const route = {
    rules: routeRules,
    final,
    default_domain_resolver: { server: "local-dns" }
  };
  if (sbCtx.ruleSetDefs.length) route.rule_set = sbCtx.ruleSetDefs;
  if (tunEnabled) route.auto_detect_interface = true;
  const cfg = {
    log: { level: logLevel, timestamp: true },
    dns: dnsBuilt.dns,
    inbounds,
    outbounds,
    ...nodeEndpoints.length ? { endpoints: nodeEndpoints } : {},
    route,
    experimental: {
      clash_api: clashApi,
      cache_file: { enabled: true, store_fakeip: true, path: import_node_path5.default.join(sbUserData(opts) || "/tmp", "singbox-cache.db") }
    }
  };
  return { config: JSON.stringify(cfg, null, 2) + "\n", proxyCount: nodeNames.length, report };
}
function rebuildAllSingbox(subs, settings, opts = {}) {
  let allProxies = [];
  const allRules = [];
  const allGroups = [];
  for (const s of subs) {
    if (!s.content) continue;
    try {
      const parsed = parseSubscriptionText(s.content);
      allProxies = allProxies.concat(applySubFilter(parsed.proxies, s.filter).map((p) => ({ ...p, __subId: s.id })));
      allRules.push(...parsed.rules);
      allGroups.push(...parsed.groups || []);
    } catch {
    }
  }
  return buildSingboxConfig(allProxies, allRules, settings, allGroups, opts);
}
function applySubFilter(proxies, filter) {
  const f = String(filter || "").trim();
  if (!f) return proxies;
  if (f.includes("$server")) {
    const out = [];
    for (const p of proxies) {
      const box = { ...p, title: p.name || "", host: p.server || "" };
      let keep;
      try {
        keep = import_node_vm.default.runInNewContext("(function($server){" + f + "\n})($server)", { $server: box, console: { log() {
        }, warn() {
        }, error() {
        } } }, { timeout: 100 });
      } catch (e) {
        throw new Error("\u7B5B\u9009\u811A\u672C\u6267\u884C\u5931\u8D25\uFF1A" + (e && e.message || e));
      }
      if (keep === false) continue;
      const np = { ...p };
      const title = box.title;
      const host = box.host;
      delete box.title;
      delete box.host;
      delete box.name;
      delete box.server;
      const chain = box.chain;
      const mux = box.mux;
      delete box.chain;
      delete box.mux;
      Object.assign(np, box);
      if (typeof title === "string" && title) np.name = title;
      if (typeof host === "string" && host) np.server = host;
      if (mux) np.smux = { enable: true };
      if (chain) {
        const c = String(chain).trim();
        if (c) np["dialer-proxy"] = c.includes("/") ? c.slice(c.lastIndexOf("/") + 1) : c;
      }
      out.push(np);
    }
    return out;
  }
  let re;
  try {
    if (f.startsWith("/")) {
      const last = f.lastIndexOf("/");
      if (last > 0) re = new RegExp(f.slice(1, last), f.slice(last + 1));
      else re = new RegExp(f);
    } else re = new RegExp(f);
  } catch (e) {
    throw new Error("\u7B5B\u9009\u6B63\u5219\u65E0\u6548\uFF1A" + (e && e.message || e));
  }
  return proxies.filter((p) => re.test(String(p && p.name || "")));
}
function subProxies(sub) {
  if (!sub.content) return [];
  let parsed;
  try {
    parsed = parseSubscriptionText(sub.content);
  } catch {
    return [];
  }
  try {
    return applySubFilter(parsed.proxies, sub.filter);
  } catch {
    return parsed.proxies;
  }
}
function saveSubContent(subs) {
  saveSubs(subs);
}
function rebuildAll(subs, settings) {
  let allProxies = [];
  const allRules = [];
  const allGroups = [];
  for (const s of subs) {
    if (!s.content) continue;
    try {
      const parsed = parseSubscriptionText(s.content);
      allProxies = allProxies.concat(applySubFilter(parsed.proxies, s.filter).map((p) => ({ ...p, __subId: s.id })));
      allRules.push(...parsed.rules);
      allGroups.push(...parsed.groups || []);
    } catch {
    }
  }
  const config = buildConfig(allProxies, allRules, settings, allGroups);
  return { config, proxyCount: allProxies.length };
}
function proxyMeta(subs) {
  const map2 = {};
  const seen = /* @__PURE__ */ new Map();
  for (const sub of subs) {
    try {
      for (const p of subProxies(sub)) {
        let name = p.name;
        const n = seen.get(name);
        if (n !== void 0) {
          seen.set(name, n + 1);
          name = name + "-" + (n + 1);
        } else seen.set(name, 0);
        map2[name] = { ...p, name };
      }
    } catch {
    }
  }
  return map2;
}
function checkSubContent(text) {
  const t = (text || "").trim();
  if (!t) return "\u8BA2\u9605\u8FD4\u56DE\u5185\u5BB9\u4E3A\u7A7A";
  if (/^<!doctype html/i.test(t) || /^<html/i.test(t) || /<body[\s>]/i.test(t)) {
    return "\u8BA2\u9605\u8FD4\u56DE\u7684\u662F HTML \u9875\u9762\uFF08\u53EF\u80FD\u88AB\u9650\u6D41/\u9700\u8981\u767B\u5F55/\u5DF2\u8FC7\u671F\uFF09\uFF0C\u4E0D\u662F\u8282\u70B9\u914D\u7F6E";
  }
  if (/^[{[]/.test(t) && !/"(proxies|outbounds|type)"\s*:/.test(t)) {
    try {
      JSON.parse(t);
      return "\u8BA2\u9605\u8FD4\u56DE\u7684\u662F JSON\uFF0C\u4F46\u4E0D\u662F\u8282\u70B9\u914D\u7F6E";
    } catch {
    }
  }
  return null;
}

// src/main/node-refs.ts
function syncSubGroupRefs(parsed, rename, deleted) {
  const groups = parsed?.groups || [];
  for (const g of groups) {
    if (!g || !Array.isArray(g.proxies)) continue;
    const next = [];
    for (const p of g.proxies) {
      const nm = String(p);
      if (rename && nm === rename.from) {
        next.push(rename.to);
        continue;
      }
      if (deleted.has(nm)) continue;
      next.push(nm);
    }
    g.proxies = next.length ? next : ["DIRECT"];
  }
}
function syncSettingsNodeRefs(st, rename, deleted) {
  const mapName = (n) => {
    const s = String(n);
    if (rename && s === rename.from) return rename.to;
    if (deleted.has(s)) return null;
    return s;
  };
  if (Array.isArray(st.folders)) {
    for (const f of st.folders) f.names = (f.names || []).map((x) => mapName(x)).filter((n) => n !== null);
  }
  if (Array.isArray(st.groups)) {
    for (const g of st.groups) {
      if (!Array.isArray(g.members)) continue;
      const wasExplicit = g.members.length > 0;
      const next = g.members.map((x) => mapName(x)).filter((n) => n !== null);
      g.members = next.length ? next : wasExplicit ? ["DIRECT"] : [];
    }
  }
  const chains = st.proxyChains || {};
  const nextChains = {};
  for (const [k, v] of Object.entries(chains)) {
    const nk = mapName(k);
    if (nk === null) continue;
    const nv = mapName(v);
    if (nv === null) continue;
    nextChains[nk] = nv;
  }
  st.proxyChains = nextChains;
}

// src/main/node-edit.ts
function findNodeTarget(subs, name) {
  const seen = /* @__PURE__ */ new Map();
  for (const s of subs) {
    if (!s.content) continue;
    let parsed;
    try {
      parsed = parseSubscriptionText(s.content);
    } catch {
      continue;
    }
    for (let i = 0; i < parsed.proxies.length; i++) {
      const p = parsed.proxies[i];
      let eff = p.name || "";
      const n = seen.get(eff);
      if (n !== void 0) {
        seen.set(eff, n + 1);
        eff = eff + "-" + (n + 1);
      } else seen.set(eff, 0);
      if (eff === name) return { sub: s, parsed, index: i, proxy: p };
    }
  }
  return null;
}
function dumpSubProxies(sub, parsed, proxies) {
  sub.content = yaml.dump({ proxies, "proxy-groups": parsed.groups || [], rules: parsed.rules || [] }, { lineWidth: -1 });
  sub.nodeCount = proxies.length;
}
function isIpLiteral(host) {
  const h = String(host || "").trim().replace(/^\[|\]$/g, "");
  if (!h) return false;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(h)) return h.split(".").every((x) => Number(x) >= 0 && Number(x) <= 255);
  if (!h.includes(":")) return false;
  return /^[0-9a-fA-F:]+$/.test(h) && (h.match(/::/g) || []).length <= 1 && h.split("::").every((part) => part === "" || part.split(":").every((g) => /^[0-9a-fA-F]{1,4}$/.test(g)));
}
var TLS_ALWAYS = /* @__PURE__ */ new Set(["trojan", "hysteria", "hysteria2", "tuic", "anytls"]);
function analyzeNodeTls(p) {
  if (!p || typeof p !== "object") return {};
  const type2 = String(p.type || "").toLowerCase();
  if (type2 === "wireguard" || type2 === "ss" || type2 === "ssr" || type2 === "snell" || type2 === "socks5" || type2 === "http") return {};
  const server = String(p.server || "").trim();
  if (!isIpLiteral(server)) return {};
  const hasSni = !!(String(p.sni || "").trim() || String(p.servername || "").trim());
  if (hasSni) return {};
  const tlsOn = p.tls === true || TLS_ALWAYS.has(type2);
  if (!tlsOn) return {};
  let suggested = "";
  const name = String(p.name || "");
  const m = name.match(/\b((?:[a-zA-Z](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63})\b/);
  if (m && !isIpLiteral(m[1])) suggested = m[1].toLowerCase();
  return {
    sniWarning: suggested ? "\u670D\u52A1\u5668\u662F IP \u4E14\u672A\u8BBE\u7F6E SNI\uFF0CTLS \u63E1\u624B\u53EF\u80FD\u5931\u8D25\uFF1B\u53EF\u4E00\u952E\u628A\u8282\u70B9\u540D\u4E2D\u7684\u57DF\u540D\u586B\u5165 SNI\u3002" : "\u670D\u52A1\u5668\u662F IP \u4E14\u672A\u8BBE\u7F6E SNI\uFF0CTLS \u63E1\u624B\u53EF\u80FD\u5931\u8D25\uFF1B\u8BF7\u5728\u7F16\u8F91\u8282\u70B9\u4E2D\u586B\u5199\u670D\u52A1\u5668\u57DF\u540D\u5BF9\u5E94\u7684 SNI\u3002",
    ...suggested ? { suggestedSni: suggested } : {}
  };
}
function getNodeDetail(subs, name) {
  const hit = findNodeTarget(subs, String(name || ""));
  if (!hit) return { ok: false, message: "\u8282\u70B9\u4E0D\u5B58\u5728" };
  const p = hit.proxy || {};
  const tlsMeta = analyzeNodeTls(p);
  return { ok: true, proxy: JSON.parse(JSON.stringify(p)), ...tlsMeta };
}
function applyNodePatch(subs, settings, oldName, patch) {
  const hit = findNodeTarget(subs, oldName);
  if (!hit) return { ok: false, message: "\u8282\u70B9\u4E0D\u5B58\u5728\uFF1A" + oldName };
  const p = patch || {};
  const ptype = String(hit.proxy.type || "").toLowerCase();
  const newName = String(p.name ?? oldName).trim() || oldName;
  if (newName !== oldName && proxyMeta(subs)[newName]) return { ok: false, message: "\u8282\u70B9\u540D\u79F0\u5DF2\u5B58\u5728\uFF1A" + newName };
  let cleanPatch;
  if (ptype === "zerotier") {
    const net3 = String(p.network ?? hit.proxy.network ?? "").trim().toLowerCase();
    if (!/^[0-9a-f]{16}$/.test(net3)) return { ok: false, message: "ZeroTier Network ID \u5FC5\u987B\u662F 16 \u4F4D\u5341\u516D\u8FDB\u5236" };
    cleanPatch = { name: newName, network: net3 };
    if (typeof p["identity-secret"] === "string" && p["identity-secret"].trim()) cleanPatch["identity-secret"] = p["identity-secret"].trim();
  } else {
    const newServer = String(p.server ?? hit.proxy.server ?? "").trim();
    if (!newServer) return { ok: false, message: "\u670D\u52A1\u5668\u5730\u5740\u4E0D\u80FD\u4E3A\u7A7A" };
    cleanPatch = { name: newName, server: newServer };
    for (const k of ["uuid", "password", "username", "cipher", "flow", "sni", "servername", "network", "handshake-mode", "traffic-pattern"]) {
      if (typeof p[k] === "string") cleanPatch[k] = p[k].trim();
    }
    if (ptype === "mieru") {
      const un = String(cleanPatch.username ?? hit.proxy.username ?? "").trim();
      const pw = String(cleanPatch.password ?? hit.proxy.password ?? "");
      const tr = String(p.transport ?? hit.proxy.transport ?? "").trim().toUpperCase();
      if (!un) return { ok: false, message: "Mieru \u7528\u6237\u540D\u4E0D\u80FD\u4E3A\u7A7A" };
      if (!pw) return { ok: false, message: "Mieru \u5BC6\u7801\u4E0D\u80FD\u4E3A\u7A7A" };
      if (tr !== "TCP" && tr !== "UDP") return { ok: false, message: "Mieru \u4F20\u8F93\u65B9\u5F0F\u5FC5\u987B\u662F TCP \u6216 UDP" };
      cleanPatch.username = un;
      cleanPatch.transport = tr;
      const prRaw = p["port-range"] !== void 0 ? String(p["port-range"]).trim() : "";
      if (prRaw) {
        const m = prRaw.match(/^(\d{1,5})\s*[-:]\s*(\d{1,5})$/);
        if (!m || Number(m[1]) < 1 || Number(m[2]) > 65535 || Number(m[1]) > Number(m[2])) return { ok: false, message: "Mieru \u7AEF\u53E3\u8303\u56F4\u683C\u5F0F\u5E94\u4E3A \u8D77\u59CB-\u7ED3\u675F\uFF081-65535\uFF09" };
        cleanPatch["port-range"] = prRaw.replace(/\s+/g, "").replace(":", "-");
      } else {
        const newPort = Number(p.port ?? hit.proxy.port);
        if (!Number.isInteger(newPort) || newPort < 1 || newPort > 65535) return { ok: false, message: "\u7AEF\u53E3\u5FC5\u987B\u5728 1-65535 \u4E4B\u95F4" };
        cleanPatch.port = newPort;
      }
    } else {
      const newPort = Number(p.port ?? hit.proxy.port);
      if (!Number.isInteger(newPort) || newPort < 1 || newPort > 65535) return { ok: false, message: "\u7AEF\u53E3\u5FC5\u987B\u5728 1-65535 \u4E4B\u95F4" };
      cleanPatch.port = newPort;
    }
  }
  if (p.alterId !== void 0) {
    const a = Number(p.alterId);
    if (!Number.isInteger(a) || a < 0 || a > 65535) return { ok: false, message: "alterId \u5FC5\u987B\u662F 0-65535 \u7684\u6574\u6570" };
    cleanPatch.alterId = a;
  }
  for (const k of ["tls", "skip-cert-verify", "udp"]) {
    if (typeof p[k] === "boolean") cleanPatch[k] = p[k];
  }
  if (typeof p.uuid === "string" && p.uuid.trim() === "") return { ok: false, message: "UUID \u4E0D\u80FD\u4E3A\u7A7A" };
  const proxies = hit.parsed.proxies.map((x, i) => {
    if (i !== hit.index) return x;
    const merged = { ...x, ...cleanPatch };
    if (ptype === "mieru") {
      if (cleanPatch["port-range"]) delete merged.port;
      else if (cleanPatch.port !== void 0) delete merged["port-range"];
    }
    return merged;
  });
  dumpSubProxies(hit.sub, hit.parsed, proxies);
  hit.sub.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
  if (newName !== oldName) {
    syncSettingsNodeRefs(settings, { from: oldName, to: newName }, /* @__PURE__ */ new Set());
    syncSubGroupRefs(hit.parsed, { from: oldName, to: newName }, /* @__PURE__ */ new Set());
    dumpSubProxies(hit.sub, hit.parsed, proxies);
  }
  return { ok: true, name: newName, oldName, renamed: newName !== oldName };
}

// src/main/config-build.ts
var import_node_fs9 = __toESM(require("node:fs"));
var import_node_path10 = __toESM(require("node:path"));

// src/main/core.ts
var import_electron4 = require("electron");
var import_node_path9 = __toESM(require("node:path"));
var import_node_http2 = __toESM(require("node:http"));
var import_node_fs8 = __toESM(require("node:fs"));
var import_node_child_process2 = require("node:child_process");

// src/main/notify.ts
var import_electron3 = require("electron");

// src/main/admin-auth.ts
var import_node_child_process = require("node:child_process");
var import_node_fs5 = __toESM(require("node:fs"));
var import_node_path6 = __toESM(require("node:path"));
var ADMIN_HELPER_NAME = "iMrocket\u6388\u6743";
var ADMIN_PROMPTS = {
  /** 开启 TUN（虚拟网卡全局接管）——一句话说明，避免系统授权框被长文案撑大 */
  tun: "iMrocket\u9700\u8981\u7BA1\u7406\u5458\u6743\u9650\u5F00\u542F\u865A\u62DF\u7F51\u5361\u6A21\u5F0F\uFF0C\u8BF7\u8F93\u5165\u767B\u5F55\u5BC6\u7801\u3002",
  /** 清理遗留的提权内核 / 停止提权后台 */
  cleanup: "iMrocket\u9700\u8981\u7BA1\u7406\u5458\u6743\u9650\u6E05\u7406\u6B8B\u7559\u7684\u7F51\u7EDC\u8FDB\u7A0B\uFF0C\u8BF7\u8F93\u5165\u767B\u5F55\u5BC6\u7801\u3002",
  /** 更新安装 / 替换内核 */
  install: "iMrocket\u9700\u8981\u7BA1\u7406\u5458\u6743\u9650\u5B89\u88C5\u66F4\u65B0\uFF0C\u8BF7\u8F93\u5165\u767B\u5F55\u5BC6\u7801\u3002",
  /** 首次安装持久化特权助手：一次授权，之后 TUN 开启/关闭与断网保护不再弹窗 */
  helper: "iMrocket\u9700\u8981\u7BA1\u7406\u5458\u6743\u9650\u5B89\u88C5\u6301\u4E45\u5316\u8F85\u52A9\u7EC4\u4EF6\uFF0C\u4EE5\u540E\u5F00\u542F\u865A\u62DF\u7F51\u5361\u65E0\u9700\u518D\u6B21\u8F93\u5165\u5BC6\u7801\u3002\u8BF7\u8F93\u5165\u767B\u5F55\u5BC6\u7801\u3002",
  /** 卸载持久化助手并清理 LaunchDaemon/pf anchor */
  helperUninstall: "iMrocket\u9700\u8981\u7BA1\u7406\u5458\u6743\u9650\u5378\u8F7D\u6301\u4E45\u5316\u8F85\u52A9\u7EC4\u4EF6\u5E76\u6E05\u7406\u7F51\u7EDC\u89C4\u5219\uFF0C\u8BF7\u8F93\u5165\u767B\u5F55\u5BC6\u7801\u3002"
};
function resolveAdminHelper(explicitPath) {
  const candidates = [];
  if (explicitPath) candidates.push(explicitPath);
  if (process.resourcesPath) candidates.push(import_node_path6.default.join(process.resourcesPath, "bin", ADMIN_HELPER_NAME));
  candidates.push(import_node_path6.default.join(process.cwd(), "resources", "bin", ADMIN_HELPER_NAME));
  try {
    candidates.push(import_node_path6.default.resolve(__dirname, "../../resources/bin", ADMIN_HELPER_NAME));
  } catch {
  }
  for (const p of candidates) {
    try {
      if (import_node_fs5.default.existsSync(p)) return p;
    } catch {
    }
  }
  throw new Error("\u7BA1\u7406\u5458\u6388\u6743\u7EC4\u4EF6\u7F3A\u5931\uFF08" + ADMIN_HELPER_NAME + "\uFF09\uFF0C\u8BF7\u91CD\u65B0\u5B89\u88C5\u5E94\u7528");
}
function adminAuthArgs(command, prompt) {
  const cmd = String(command || "");
  const tip = String(prompt || "");
  if (!cmd.trim()) throw new Error("\u7BA1\u7406\u5458\u6388\u6743\u547D\u4EE4\u4E3A\u7A7A");
  const withoutBrand = tip.replace(/iMrocket/gi, "");
  if (!tip.trim() || !/[\u4e00-\u9fff]/.test(tip) || /[A-Za-z0-9]/.test(withoutBrand)) {
    throw new Error("\u7BA1\u7406\u5458\u6388\u6743\u63D0\u793A\u5FC5\u987B\u4E3A\u4E2D\u6587\u8BF4\u660E\uFF08\u4EC5\u5141\u8BB8\u54C1\u724C\u540D iMrocket\uFF09");
  }
  return [tip, cmd];
}
function describeAdminAuthError(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return "\u672A\u77E5\u7684\u7BA1\u7406\u5458\u6388\u6743\u9519\u8BEF";
  const lower = s.toLowerCase();
  if (lower.includes("user canceled") || s.includes("(-128)") || lower.includes("-128")) {
    return "\u5DF2\u53D6\u6D88\u7BA1\u7406\u5458\u6388\u6743\uFF08\u672A\u8F93\u5165 Mac \u5BC6\u7801\uFF09";
  }
  if (lower.includes("not allowed to do a shell script") || lower.includes("not authorized") || lower.includes("not permitted")) {
    return "\u7CFB\u7EDF\u672A\u5141\u8BB8\u672C\u5E94\u7528\u6267\u884C\u63D0\u6743\u64CD\u4F5C\u3002\u8BF7\u5230\u300C\u7CFB\u7EDF\u8BBE\u7F6E \u2192 \u9690\u79C1\u4E0E\u5B89\u5168\u6027\u300D\u4E2D\u5141\u8BB8iMrocket\u540E\u518D\u8BD5\u3002";
  }
  if (lower.includes("user timeout") || lower.includes("timed out") || lower.includes("timeout")) {
    return "\u7B49\u5F85\u7BA1\u7406\u5458\u6388\u6743\u8D85\u65F6\uFF08120 \u79D2\u5185\u672A\u54CD\u5E94\uFF09\uFF0C\u8BF7\u91CD\u8BD5";
  }
  if (lower.includes("authorization failed") || lower.includes("privileged execution failed")) {
    return "\u7CFB\u7EDF\u672A\u6388\u4E88\u7BA1\u7406\u5458\u6743\u9650\uFF0C\u8BF7\u786E\u8BA4\u5F53\u524D\u8D26\u6237\u662F\u7BA1\u7406\u5458\u540E\u91CD\u8BD5";
  }
  const exitMatch = s.match(/privileged command failed \(exit code (\d+)\)/i);
  if (exitMatch) return "\u7BA1\u7406\u5458\u547D\u4EE4\u6267\u884C\u5931\u8D25\uFF08\u9000\u51FA\u7801 " + exitMatch[1] + "\uFF09";
  if (lower.includes("authorization") || lower.includes("privilege")) {
    return "\u7BA1\u7406\u5458\u6388\u6743\u5931\u8D25\uFF1A" + s;
  }
  return "\u7BA1\u7406\u5458\u6388\u6743\u5931\u8D25\uFF1A" + s;
}
function normalizeExecError(err2, stderr) {
  if (err2 && (err2.killed === true || err2.code === "ETIMEDOUT")) return new Error("User timeout");
  const detail = String(stderr || "").trim();
  if (detail) return new Error(detail);
  return new Error(String(err2 && err2.message || err2 || "\u7BA1\u7406\u5458\u6388\u6743\u5931\u8D25"));
}
function runAdminCommand(command, prompt, opts) {
  let helper = "";
  let args;
  try {
    helper = resolveAdminHelper(opts?.helperPath);
    args = adminAuthArgs(command, prompt);
  } catch (e) {
    return Promise.reject(e);
  }
  return new Promise((resolve, reject) => {
    (0, import_node_child_process.execFile)(helper, args, { timeout: opts?.timeout ?? 12e4, maxBuffer: 4 * 1024 * 1024 }, (err2, stdout, stderr) => {
      if (err2) reject(normalizeExecError(err2, stderr));
      else resolve(String(stdout || "").trim());
    });
  });
}

// src/main/persistent-helper.ts
var import_node_fs6 = __toESM(require("node:fs"));
var import_node_net2 = __toESM(require("node:net"));
var import_node_path7 = __toESM(require("node:path"));
var HELPER_LABEL = "com.imengichao.imrocket.helper";
var HELPER_DAEMON_NAME = "imrocket-helperd";
var HELPER_INSTALL_PATH = "/Library/PrivilegedHelperTools/com.imengichao.imrocket.helper";
var HELPER_CONFIG_DIR = "/Library/Application Support/iMrocket";
var HELPER_CONFIG_PATH = HELPER_CONFIG_DIR + "/helper.conf";
var HELPER_PLIST_PATH = "/Library/LaunchDaemons/" + HELPER_LABEL + ".plist";
var HELPER_STATE_PATH = HELPER_CONFIG_DIR + "/helper.state";
var HELPER_SOCKET_PATH = "/var/run/imrocket-helper.sock";
var HELPER_PROTOCOL = 1;
var PF_ANCHOR_NAME = "com.imengichao.imrocket.killswitch";
var PF_ANCHOR_FILE = "/etc/pf.anchors/" + PF_ANCHOR_NAME;
function cleanField(value, name) {
  const s = String(value ?? "");
  if (!s || /[\r\n\t]/.test(s)) throw new Error("\u6301\u4E45\u5316\u52A9\u624B\u914D\u7F6E\u5B57\u6BB5\u65E0\u6548\uFF1A" + name);
  return s;
}
function shQuote(s) {
  return "'" + String(s).replace(/'/g, "'\\''") + "'";
}
function xmlEscape(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
function helperSpecWithDefaults(spec) {
  const uid = Number(spec.uid);
  if (!Number.isInteger(uid) || uid < 0) throw new Error("\u6301\u4E45\u5316\u52A9\u624B uid \u65E0\u6548");
  const home = cleanField(spec.home, "home");
  const bin = cleanField(spec.bin, "bin");
  return {
    uid,
    home,
    bin,
    config: cleanField(spec.config || import_node_path7.default.posix.join(home, "config.yaml"), "config"),
    log: cleanField(spec.log || import_node_path7.default.posix.join(home, "core-elevated.log"), "log"),
    pidfile: cleanField(spec.pidfile || import_node_path7.default.posix.join(home, "core-elevated.pid"), "pidfile"),
    stopfile: cleanField(spec.stopfile || import_node_path7.default.posix.join(home, "core.stop"), "stopfile"),
    socket: cleanField(spec.socket || HELPER_SOCKET_PATH, "socket"),
    statefile: cleanField(spec.statefile || HELPER_STATE_PATH, "statefile")
  };
}
function buildHelperConfig(spec) {
  const s = helperSpecWithDefaults(spec);
  return [
    "uid=" + s.uid,
    "home=" + s.home,
    "bin=" + s.bin,
    "config=" + s.config,
    "log=" + s.log,
    "pidfile=" + s.pidfile,
    "stopfile=" + s.stopfile,
    "socket=" + s.socket,
    "statefile=" + s.statefile,
    "pf_enabled=1",
    "pf_conf=/etc/pf.conf",
    "pf_anchor_file=" + PF_ANCHOR_FILE,
    "pf_anchor_name=" + PF_ANCHOR_NAME,
    ""
  ].join("\n");
}
function buildHelperPlist() {
  const args = [HELPER_INSTALL_PATH, "--config", HELPER_CONFIG_PATH];
  const argXml = args.map((a) => "    <string>" + xmlEscape(a) + "</string>").join("\n");
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    "  <key>Label</key>",
    "  <string>" + xmlEscape(HELPER_LABEL) + "</string>",
    "  <key>ProgramArguments</key>",
    "  <array>",
    argXml,
    "  </array>",
    "  <key>RunAtLoad</key>",
    "  <true/>",
    "  <key>KeepAlive</key>",
    "  <true/>",
    "  <key>ThrottleInterval</key>",
    "  <integer>5</integer>",
    "  <key>ProcessType</key>",
    "  <string>Background</string>",
    "  <key>StandardOutPath</key>",
    "  <string>" + xmlEscape(HELPER_CONFIG_DIR + "/helperd-launchd.log") + "</string>",
    "  <key>StandardErrorPath</key>",
    "  <string>" + xmlEscape(HELPER_CONFIG_DIR + "/helperd-launchd.log") + "</string>",
    "</dict>",
    "</plist>",
    ""
  ].join("\n");
}
function buildHelperInstallCommand(spec, daemonSource) {
  const s = helperSpecWithDefaults(spec);
  const src = cleanField(daemonSource, "daemonSource");
  const cfg = buildHelperConfig(s);
  const plist = buildHelperPlist();
  return [
    "umask 022",
    'if [ "$(id -u)" != "0" ]; then echo "helper install: not root" >&2; exit 97; fi',
    "/bin/mkdir -p " + shQuote(import_node_path7.default.posix.dirname(HELPER_INSTALL_PATH)) + " " + shQuote(HELPER_CONFIG_DIR),
    "/bin/cp " + shQuote(src) + " " + shQuote(HELPER_INSTALL_PATH),
    "/usr/sbin/chown root:wheel " + shQuote(HELPER_INSTALL_PATH),
    "/bin/chmod 755 " + shQuote(HELPER_INSTALL_PATH),
    "printf %s " + shQuote(cfg) + " > " + shQuote(HELPER_CONFIG_PATH),
    "/usr/sbin/chown root:wheel " + shQuote(HELPER_CONFIG_PATH),
    "/bin/chmod 644 " + shQuote(HELPER_CONFIG_PATH),
    "printf %s " + shQuote(plist) + " > " + shQuote(HELPER_PLIST_PATH),
    "/usr/sbin/chown root:wheel " + shQuote(HELPER_PLIST_PATH),
    "/bin/chmod 644 " + shQuote(HELPER_PLIST_PATH),
    "/bin/launchctl bootout system/" + HELPER_LABEL + " >/dev/null 2>&1 || true",
    "/bin/rm -f " + shQuote(s.statefile),
    "/bin/launchctl bootstrap system " + shQuote(HELPER_PLIST_PATH),
    "/bin/sleep 0.3",
    "echo helper-installed"
  ].join("; ");
}
function resolveHelperDaemon(explicitPath) {
  const candidates = [];
  if (explicitPath) candidates.push(explicitPath);
  try {
    if (process.resourcesPath) candidates.push(import_node_path7.default.join(process.resourcesPath, "bin", HELPER_DAEMON_NAME));
  } catch {
  }
  candidates.push(import_node_path7.default.join(process.cwd(), "resources", "bin", HELPER_DAEMON_NAME));
  try {
    candidates.push(import_node_path7.default.resolve(__dirname, "../../resources/bin", HELPER_DAEMON_NAME));
  } catch {
  }
  for (const p of candidates) {
    try {
      if (import_node_fs6.default.existsSync(p)) return p;
    } catch {
    }
  }
  return "";
}
function helperRequest(command, opts) {
  const socketPath = opts?.socketPath || process.env.IMROCKET_HELPER_SOCKET || HELPER_SOCKET_PATH;
  const timeoutMs = opts?.timeoutMs ?? 5e3;
  const cmd = String(command || "").replace(/[\r\n]/g, " ").trim();
  if (!cmd) return Promise.resolve({ ok: false, code: "BADCMD", error: "\u547D\u4EE4\u4E3A\u7A7A" });
  return new Promise((resolve) => {
    let settled = false;
    let buf = "";
    const sock = import_node_net2.default.createConnection({ path: socketPath });
    const finish = (r) => {
      if (settled) return;
      settled = true;
      try {
        sock.destroy();
      } catch {
      }
      resolve(r);
    };
    const timer = setTimeout(() => finish({ ok: false, code: "TIMEOUT", error: "\u6301\u4E45\u5316\u52A9\u624B\u54CD\u5E94\u8D85\u65F6" }), timeoutMs);
    timer.unref?.();
    sock.setEncoding("utf8");
    sock.on("connect", () => {
      try {
        sock.write(cmd + "\n");
      } catch (e) {
        finish({ ok: false, code: "WRITE", error: String(e?.message || e) });
      }
    });
    sock.on("data", (chunk) => {
      buf += chunk;
      const nl = buf.indexOf("\n");
      if (nl < 0) return;
      clearTimeout(timer);
      const line = buf.slice(0, nl).trim();
      const parts = line.split("	");
      if (parts[0] === "OK") finish({ ok: true, raw: line, fields: parts.slice(1) });
      else if (parts[0] === "ERR") finish({ ok: false, raw: line, code: parts[1] || "ERR", error: parts.slice(2).join("	") || "\u52A9\u624B\u8FD4\u56DE\u9519\u8BEF" });
      else finish({ ok: false, raw: line, code: "BADRESP", error: "\u65E0\u6CD5\u8BC6\u522B\u7684\u52A9\u624B\u54CD\u5E94" });
    });
    sock.on("error", (e) => {
      clearTimeout(timer);
      const code = String(e?.code || "ERR");
      const msg = code === "ENOENT" || code === "ECONNREFUSED" ? "\u6301\u4E45\u5316\u52A9\u624B\u672A\u5B89\u88C5\u6216\u672A\u8FD0\u884C" : String(e?.message || e);
      finish({ ok: false, code, error: msg });
    });
    sock.on("close", () => {
      if (!settled) {
        clearTimeout(timer);
        resolve({ ok: false, code: "CLOSED", error: "\u6301\u4E45\u5316\u52A9\u624B\u8FDE\u63A5\u88AB\u5173\u95ED" });
      }
    });
  });
}
async function helperPing(opts) {
  const r = await helperRequest("PING", opts);
  if (!r.ok || !r.fields || r.fields[0] !== "PING") return { ...r, ok: false, error: r.error || "\u6301\u4E45\u5316\u52A9\u624B\u672A\u5C31\u7EEA" };
  const f = r.fields;
  const num = (v) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  };
  return {
    ...r,
    protocol: num(f[1]),
    bin: f[2] || "",
    home: f[3] || "",
    ksEnabled: f[4] === "1",
    ksActive: f[5] === "1",
    coreRunning: f[6] === "1",
    corePid: num(f[7]),
    appPid: num(f[8])
  };
}
async function helperMatches(bin, home, opts) {
  const p = await helperPing(opts);
  return !!(p.ok && p.protocol === HELPER_PROTOCOL && p.bin === bin && p.home === home);
}
async function waitHelperReady(bin, home, timeoutMs = 6e3, opts) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const p = await helperPing({ ...opts || {}, timeoutMs: 800 });
    if (p.ok && p.protocol === HELPER_PROTOCOL && p.bin === bin && p.home === home) return p;
    await new Promise((r) => setTimeout(r, 150));
  }
  return null;
}

// src/main/controller-auth.ts
var import_node_fs7 = __toESM(require("node:fs"));
var import_node_path8 = __toESM(require("node:path"));
var import_node_crypto = __toESM(require("node:crypto"));
var CONTROLLER_SECRET_FILE = "controller.secret";
function ensureControllerSecret(userDataDir) {
  const file2 = import_node_path8.default.join(userDataDir, CONTROLLER_SECRET_FILE);
  try {
    const cur = import_node_fs7.default.readFileSync(file2, "utf-8").trim();
    if (/^[a-f0-9]{48,128}$/i.test(cur)) {
      try {
        import_node_fs7.default.chmodSync(file2, 384);
      } catch {
      }
      return cur;
    }
  } catch {
  }
  const secret = import_node_crypto.default.randomBytes(32).toString("hex");
  import_node_fs7.default.mkdirSync(userDataDir, { recursive: true });
  const tmp = file2 + ".tmp-" + process.pid + "-" + Date.now();
  import_node_fs7.default.writeFileSync(tmp, secret + "\n", { encoding: "utf-8", mode: 384 });
  try {
    import_node_fs7.default.chmodSync(tmp, 384);
  } catch {
  }
  import_node_fs7.default.renameSync(tmp, file2);
  return secret;
}
function controllerAuthHeaders(secret) {
  const s = String(secret || "").trim();
  return s ? { Authorization: "Bearer " + s } : {};
}

// src/main/core.ts
var controllerPortValue = 9090;
var kernelKind = "mihomo";
function setKernel(k) {
  kernelKind = normalizeKernel(k);
}
var mixedPortValue = DEFAULT_MIXED_PORT;
var controllerSecretValue = "";
function getControllerSecret() {
  if (controllerSecretValue) return controllerSecretValue;
  try {
    controllerSecretValue = ensureControllerSecret(import_electron4.app.getPath("userData"));
  } catch {
  }
  return controllerSecretValue;
}
function setControllerPort(port) {
  const n = Number(port);
  controllerPortValue = Number.isFinite(n) && n >= 1024 && n <= 65535 ? Math.round(n) : 9090;
}
function setMixedPort(port) {
  const n = Number(port);
  mixedPortValue = Number.isFinite(n) && n >= 1024 && n <= 65535 ? Math.round(n) : DEFAULT_MIXED_PORT;
}
function getControllerPort() {
  return controllerPortValue;
}
var coreState = {
  running: false,
  pid: 0,
  startedAt: 0,
  lastExit: null,
  lastError: "",
  version: "",
  logs: []
};
function coreBin(kernel = kernelKind) {
  try {
    const pointer = import_node_path9.default.join(coreHome(), "kernel-bin-" + (kernel === "singbox" ? "singbox" : "mihomo") + ".path");
    if (import_node_fs8.default.existsSync(pointer)) {
      const custom = import_node_fs8.default.readFileSync(pointer, "utf-8").trim();
      if (custom && import_node_fs8.default.existsSync(custom)) {
        if (process.platform === "win32" || import_node_fs8.default.statSync(custom).mode & 73) return custom;
      }
    }
  } catch {
  }
  const names = kernelBinaryNames(kernel, process.arch);
  if (import_electron4.app.isPackaged) {
    for (const name of names) {
      const p = import_node_path9.default.join(process.resourcesPath, "bin", name);
      if (import_node_fs8.default.existsSync(p)) return p;
    }
  }
  for (const name of names) {
    const p = import_node_path9.default.join(import_electron4.app.getAppPath(), "resources", "bin", name);
    if (import_node_fs8.default.existsSync(p)) return p;
  }
  return import_node_path9.default.join(import_electron4.app.getAppPath(), "resources", "bin", names[0]);
}
function coreHome() {
  return import_electron4.app.getPath("userData");
}
function geoBundledDir() {
  if (import_electron4.app.isPackaged) {
    const p = import_node_path9.default.join(process.resourcesPath, "geo");
    if (import_node_fs8.default.existsSync(p)) return p;
  }
  return import_node_path9.default.join(import_electron4.app.getAppPath(), "resources", "geo");
}
async function ensureGeoData() {
  const home = coreHome();
  await import_node_fs8.default.promises.mkdir(home, { recursive: true }).catch(() => {
  });
  await Promise.all(["ASN.mmdb", "country.mmdb", "geosite.dat"].map(async (name) => {
    try {
      const src = import_node_path9.default.join(geoBundledDir(), name);
      const dst = import_node_path9.default.join(home, name);
      if (!import_node_fs8.default.existsSync(src)) return;
      if (import_node_fs8.default.existsSync(dst) && import_node_fs8.default.statSync(dst).size > 0 && !(name === "ASN.mmdb" && import_node_fs8.default.statSync(dst).size !== import_node_fs8.default.statSync(src).size)) return;
      await import_node_fs8.default.promises.copyFile(src, dst);
    } catch {
    }
  }));
}
function configPath(kernel = kernelKind) {
  return import_node_path9.default.join(coreHome(), kernelConfigFileName(kernel));
}
function stopFlagPath() {
  return import_node_path9.default.join(coreHome(), "core.stop");
}
function pushLog(line) {
  coreState.logs.push(line);
  if (coreState.logs.length > 500) coreState.logs.shift();
}
function apiRequestRaw(method, p, body, contentType) {
  return new Promise((resolve, reject) => {
    const req = import_node_http2.default.request(
      { host: "127.0.0.1", port: getControllerPort(), path: p, method, timeout: 1e4, headers: { ...controllerAuthHeaders(getControllerSecret()), "Content-Type": contentType, "Content-Length": Buffer.byteLength(body) } },
      (res) => {
        let buf = "";
        res.on("data", (c) => {
          buf += c;
        });
        res.on("end", () => {
          if (res.statusCode && res.statusCode >= 400) {
            reject(new Error("HTTP " + res.statusCode + " " + buf.slice(0, 120)));
            return;
          }
          try {
            resolve(buf ? JSON.parse(buf) : null);
          } catch {
            resolve(buf);
          }
        });
      }
    );
    req.on("timeout", () => {
      req.destroy();
      reject(new Error("api timeout"));
    });
    req.on("error", reject);
    req.write(body);
    req.end();
  });
}
async function adminRun(command, prompt) {
  pushLog("[auth] \u8BF7\u6C42\u7BA1\u7406\u5458\u6388\u6743: " + command.slice(0, 90));
  try {
    return await runAdminCommand(command, prompt);
  } catch (e) {
    throw new Error(describeAdminAuthError(e && e.message || e));
  }
}
function helperExpected() {
  if (!resolveHelperDaemon()) return false;
  return !!import_electron4.app.isPackaged || process.env.IMROCKET_USE_HELPER === "1";
}
async function ensurePersistentHelperForCurrentSettings() {
  return await ensurePersistentHelper(coreBin(), coreHome());
}
async function ensurePersistentHelper(bin, home) {
  if (!helperExpected()) return false;
  if (await helperMatches(bin, home)) return true;
  const src = resolveHelperDaemon();
  if (!src) return false;
  const uid = typeof process.getuid === "function" ? process.getuid() : 501;
  const cmd = buildHelperInstallCommand({
    uid,
    home,
    bin,
    config: configPath(),
    stopfile: stopFlagPath(),
    socket: "/var/run/imrocket-helper.sock"
  }, src);
  pushLog("[helper] \u5B89\u88C5\u6301\u4E45\u5316\u7279\u6743\u52A9\u624B\uFF08\u9996\u6B21\u9700\u8981\u7BA1\u7406\u5458\u6388\u6743\uFF0C\u6B64\u540E TUN \u542F\u505C\u4E0D\u518D\u5F39\u7A97\uFF09");
  await adminRun(cmd, ADMIN_PROMPTS.helper);
  const ready = await waitHelperReady(bin, home, 6e3);
  if (!ready) throw new Error("\u6301\u4E45\u5316\u52A9\u624B\u5B89\u88C5\u540E\u672A\u5C31\u7EEA\uFF0C\u8BF7\u5728\u300C\u7CFB\u7EDF\u8BBE\u7F6E \u2192 \u9690\u79C1\u4E0E\u5B89\u5168\u6027\u300D\u68C0\u67E5\u540E\u53F0\u9879\u76EE\u540E\u91CD\u8BD5");
  pushLog("[helper] \u6301\u4E45\u5316\u7279\u6743\u52A9\u624B\u5C31\u7EEA protocol=" + ready.protocol + " bin=" + import_node_path9.default.basename(bin));
  return true;
}
function parseConfigTestOutput(output, exitCode) {
  const out = String(output || "");
  const ok2 = /test is successful/i.test(out) && !/test failed/i.test(out);
  if (ok2) return null;
  const lines = out.split("\n").map((l) => l.trim()).filter(Boolean);
  const msgLines = lines.map((l) => l.match(/msg="([^"]+)"/)).filter((m) => !!m && /error|unsupported|invalid|unknown|failed/i.test(m[1])).map((m) => m[1].trim());
  if (msgLines.length) return msgLines[msgLines.length - 1].slice(0, 500);
  const errLines = lines.filter((l) => /error|invalid|unsupported|unknown/i.test(l) && !/test failed/i.test(l));
  if (errLines.length) return errLines[errLines.length - 1].slice(0, 500);
  const tail = out.trim().slice(-300);
  return (tail || "\u914D\u7F6E\u6821\u9A8C\u5931\u8D25") + (exitCode !== 0 && exitCode !== null ? ` (exit=${exitCode})` : "");
}
function parseSingboxCheckOutput(output, exitCode) {
  const out = String(output || "").trim();
  const badLine = out.split("\n").map((l) => l.trim()).filter((l) => /FATAL|ERROR/i.test(l)).pop();
  if (exitCode === 0 && !badLine) return null;
  if (badLine) return badLine.replace(/^[A-Z]+\[\d+\]\s*/, "").slice(0, 500);
  const tail = out.split("\n").map((l) => l.trim()).filter(Boolean).slice(-3).join(" | ");
  return (tail || "sing-box \u914D\u7F6E\u6821\u9A8C\u5931\u8D25") + (exitCode !== null && exitCode !== 0 ? ` (exit=${exitCode})` : "");
}
function validateConfigText(text) {
  const kernel = kernelKind;
  const tmpDir = import_node_fs8.default.mkdtempSync(import_node_path9.default.join(import_electron4.app.getPath("temp"), "xhj-validate-"));
  const tmp = import_node_path9.default.join(tmpDir, kernel === "singbox" ? "config.json" : "config.yaml");
  try {
    const home = coreHome();
    for (const name of ["country.mmdb", "geosite.dat", "ASN.mmdb", "geoip.metadb"]) {
      try {
        import_node_fs8.default.symlinkSync(import_node_path9.default.join(home, name), import_node_path9.default.join(tmpDir, name));
      } catch {
      }
    }
    import_node_fs8.default.writeFileSync(tmp, String(text || ""), "utf-8");
    return kernel === "singbox" ? runSingboxCheckIn(tmpDir, tmp) : runMihomoTestIn(tmpDir, tmp);
  } catch (e) {
    return "\u914D\u7F6E\u9884\u6821\u9A8C\u5F02\u5E38\uFF1A" + String(e && e.message || e);
  } finally {
    try {
      import_node_fs8.default.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
    }
  }
}
function runMihomoTestIn(homeDir, cfgFile) {
  const bin = coreBin("mihomo");
  if (!import_node_fs8.default.existsSync(bin)) return "\u5185\u6838\u4E8C\u8FDB\u5236\u4E0D\u5B58\u5728";
  const r = (0, import_node_child_process2.spawnSync)(bin, kernelCheckArgs("mihomo", homeDir, cfgFile), { timeout: 6e4, encoding: "utf-8" });
  if (r.error) return "\u65E0\u6CD5\u6267\u884C mihomo -t\uFF1A" + String(r.error.message || r.error);
  return parseConfigTestOutput(String(r.stdout || "") + "\n" + String(r.stderr || ""), r.status);
}
function runSingboxCheckIn(homeDir, cfgFile) {
  const bin = coreBin("singbox");
  if (!import_node_fs8.default.existsSync(bin)) return "sing-box \u5185\u6838\u4E8C\u8FDB\u5236\u4E0D\u5B58\u5728";
  const r = (0, import_node_child_process2.spawnSync)(bin, kernelCheckArgs("singbox", homeDir, cfgFile), { timeout: 6e4, encoding: "utf-8" });
  if (r.error) return "\u65E0\u6CD5\u6267\u884C sing-box check\uFF1A" + String(r.error.message || r.error);
  return parseSingboxCheckOutput(String(r.stdout || "") + "\n" + String(r.stderr || ""), r.status);
}

// src/main/config-build.ts
var import_node_child_process3 = require("node:child_process");
var import_node_crypto2 = __toESM(require("node:crypto"));

// src/main/net-scenes.ts
var DEFAULT_CELLULAR_IFACE = "pdp_ip0";
function emptyNetContext() {
  return { ssid: "", cellularIface: "" };
}
function norm(v) {
  return String(v ?? "").trim();
}
function parseWifiSsid(stdout) {
  const s = String(stdout || "");
  const m = s.match(/Current Wi-?Fi Network:\s*(.+)/i) || s.match(/当前 Wi-?Fi 网络[:：]\s*(.+)/i);
  if (!m) return "";
  const name = m[1].trim();
  if (/not associated|未关联|未连接/i.test(name)) return "";
  return name;
}
function parseWifiDevice(stdout) {
  const blocks = String(stdout || "").split(/\n\s*\n/);
  for (const b of blocks) {
    if (/Wi-?Fi|AirPort|无线/i.test(b)) {
      const m = b.match(/Device:\s*(\S+)/) || b.match(/设备[:：]\s*(\S+)/);
      if (m) return m[1];
    }
  }
  return "en0";
}
function parseCellularIface(stdout) {
  const m = String(stdout || "").match(/\bpdp_ip\d+\b/);
  return m ? m[0] : "";
}
function matchNetScene(scenes, ctx) {
  const list = Array.isArray(scenes) ? scenes.filter((s) => s && s.id && s.name) : [];
  const ssid = norm(ctx && ctx.ssid);
  if (ssid) {
    const wifi = list.find((s) => s.kind === "wifi" && norm(s.ssid) === ssid);
    if (wifi) return wifi;
  }
  const gw = norm(ctx && ctx.gateway);
  if (gw) {
    const gwMatch = list.find((s) => norm(s.gateway) === gw || norm(s.ssid) === "\u7F51\u5173:" + gw || norm(s.ssid) === gw);
    if (gwMatch) return gwMatch;
  }
  const iface = norm(ctx && ctx.cellularIface);
  if (iface) {
    const cell = list.find((s) => s.kind === "cellular" && (norm(s.iface) || DEFAULT_CELLULAR_IFACE) === iface);
    if (cell) return cell;
  }
  return list.find((s) => s.kind === "default") || null;
}
function effectiveRouteMode(mode, scenes, ctx) {
  if (mode !== "scene") return mode === "global" || mode === "direct" ? mode : "rule";
  const sc = matchNetScene(scenes, ctx);
  return sc && (sc.mode === "global" || sc.mode === "direct") ? sc.mode : "rule";
}
function withSceneMode(settings, ctx) {
  if (!settings || settings.mode !== "scene") return settings;
  return { ...settings, mode: effectiveRouteMode("scene", settings.netScenes, ctx) };
}
function readNetworkContext(run) {
  let ssid = "";
  let dev = "en0";
  try {
    dev = parseWifiDevice(run("networksetup", ["-listallhardwareports"])) || "en0";
  } catch {
  }
  try {
    ssid = parseWifiSsid(run("networksetup", ["-getairportnetwork", dev]));
  } catch {
    ssid = "";
  }
  let cellularIface = "";
  try {
    cellularIface = parseCellularIface(run("ifconfig", ["-l"]));
  } catch {
    cellularIface = "";
  }
  let iface = "";
  let gateway = "";
  try {
    const r1 = run("route", ["-n", "get", "223.5.5.5"]);
    const pIface = (r1.match(/interface:\s*(\S+)/) || [])[1] || "";
    if (pIface && !pIface.startsWith("utun")) iface = pIface;
  } catch {
  }
  if (!iface) {
    try {
      const rd = run("route", ["-n", "get", "default"]);
      iface = (rd.match(/interface:\s*(\S+)/) || [])[1] || dev;
      gateway = (rd.match(/gateway:\s*([0-9a-fA-F.:]+)/) || [])[1] || "";
    } catch {
      iface = "";
    }
  }
  if (!gateway && iface) {
    try {
      const sum = run("ipconfig", ["getsummary", iface]);
      gateway = (sum.match(/Router\s*:\s*([0-9.]+)/) || [])[1] || "";
    } catch {
    }
  }
  let localIp = "";
  try {
    localIp = (run("ifconfig", [iface || dev]).match(/inet\s+(\d+\.\d+\.\d+\.\d+)/) || [])[1] || "";
  } catch {
  }
  const networkLabel = ssid || (gateway ? "\u7F51\u5173 " + gateway + "\uFF08" + iface + "\uFF09" : iface ? iface + " \u7F51\u7EDC" : "\u672A\u8FDE\u63A5");
  return { ssid, cellularIface, ...iface ? { iface } : {}, ...gateway ? { gateway } : {}, ...localIp ? { localIp } : {}, ...networkLabel && networkLabel !== "\u672A\u8FDE\u63A5" ? { networkLabel } : {} };
}

// src/main/config-build.ts
function defaultNetContext() {
  try {
    return readNetworkContext((cmd, args) => {
      const bin = cmd === "networksetup" ? process.env.IMROCKET_NETWORKSETUP || "/usr/sbin/networksetup" : cmd === "ifconfig" ? "/sbin/ifconfig" : cmd === "route" ? "/sbin/route" : cmd === "ipconfig" ? "/usr/sbin/ipconfig" : cmd;
      return String((0, import_node_child_process3.execFileSync)(bin, args, { encoding: "utf-8", timeout: 3e3 }));
    });
  } catch {
    return { ssid: "", cellularIface: "" };
  }
}
function buildConfigText(settings, subs = loadSubs(), netCtx) {
  const secret = String(settings && settings.controllerSecret || getControllerSecret() || "");
  const ctx = netCtx || (settings && settings.mode === "scene" ? defaultNetContext() : emptyNetContext());
  const base = withSceneMode({ ...settings, controllerSecret: secret }, ctx);
  const kernel = base.kernel === "singbox" ? "singbox" : "mihomo";
  setKernel(kernel);
  setControllerPort(Number(base.controllerPort) || 9090);
  setMixedPort(Number(base.mixedPort) || DEFAULT_MIXED_PORT);
  if (kernel === "singbox") {
    const built2 = rebuildAllSingbox(subs, base);
    return { text: built2.config, proxyCount: built2.proxyCount, kernel, report: built2.report };
  }
  const built = rebuildAll(subs, base);
  return { text: built.config, proxyCount: built.proxyCount, kernel, report: null };
}
function writeConfigValidated(settings, subs = loadSubs(), netCtx) {
  const built = buildConfigText(settings, subs, netCtx);
  const target = configPath(built.kernel);
  import_node_fs9.default.mkdirSync(import_node_path10.default.dirname(target), { recursive: true });
  let verifyKey = null;
  try {
    const st = import_node_fs9.default.statSync(coreBin(built.kernel));
    verifyKey = import_node_crypto2.default.createHash("sha256").update(built.kernel + "\0" + st.size + "\0" + Math.trunc(st.mtimeMs) + "\0").update(built.text).digest("hex");
  } catch {
    verifyKey = null;
  }
  let cached = false;
  if (verifyKey) {
    try {
      const c = JSON.parse(import_node_fs9.default.readFileSync(import_node_path10.default.join(import_node_path10.default.dirname(target), ".config-verified.json"), "utf-8"));
      cached = c && c.kernel === built.kernel && c.key === verifyKey;
    } catch {
      cached = false;
    }
  }
  if (!cached) {
    const err2 = validateConfigText(built.text);
    if (err2) throw new Error("\u65B0\u914D\u7F6E\u672A\u901A\u8FC7\u5185\u6838\u9884\u6821\u9A8C\uFF0C\u5DF2\u4FDD\u7559\u539F\u914D\u7F6E\uFF1A" + err2);
    if (verifyKey) {
      try {
        import_node_fs9.default.writeFileSync(import_node_path10.default.join(import_node_path10.default.dirname(target), ".config-verified.json"), JSON.stringify({ kernel: built.kernel, key: verifyKey }), { encoding: "utf-8", mode: 384 });
      } catch {
      }
    }
  }
  let old = "";
  try {
    old = import_node_fs9.default.readFileSync(target, "utf-8");
  } catch {
  }
  const changed = old !== built.text;
  if (changed) writeWithBackup(target, built.text);
  return { ...built, path: target, changed };
}

// src/main/sub-ops.ts
var import_node_crypto3 = __toESM(require("node:crypto"));
function subscriptionContentHash(rawText) {
  let canonical = String(rawText || "");
  try {
    const parsed = parseSubscriptionText(rawText);
    if (parsed && Array.isArray(parsed.proxies)) {
      canonical = JSON.stringify({
        proxies: parsed.proxies,
        groups: Array.isArray(parsed.groups) ? parsed.groups : [],
        rules: Array.isArray(parsed.rules) ? parsed.rules : []
      });
    }
  } catch {
  }
  return import_node_crypto3.default.createHash("sha256").update(canonical).digest("hex").slice(0, 32);
}
function safeSubName(s) {
  const n = String(s && s.name || "");
  if (/^https?:\/\//i.test(n)) {
    try {
      return new URL(n).hostname || "\u8BA2\u9605";
    } catch {
    }
  }
  return n || "\u8BA2\u9605";
}
async function fetchSubUrlSmart(url, userAgent, via = "auto", headers, coreRunning = false, mixedPort = DEFAULT_MIXED_PORT) {
  const proxyUrl = "http://127.0.0.1:" + (mixedPort || DEFAULT_MIXED_PORT);
  const opts = headers && Object.keys(headers).length ? { headers } : void 0;
  const viaProxy = (extra = {}) => fetchUrlWithMeta(url, userAgent, { proxyUrl, ...opts || {}, ...extra });
  const direct = () => fetchUrlWithMeta(url, userAgent, opts);
  if (via === "direct") return direct();
  if (via === "proxy") {
    if (!coreRunning) throw new Error("\u5185\u6838\u672A\u8FD0\u884C\uFF0C\u8BF7\u5148\u8FDE\u63A5\u540E\u518D\u901A\u8FC7\u4EE3\u7406\u66F4\u65B0\u8BA2\u9605");
    return viaProxy();
  }
  if (!coreRunning) return direct();
  try {
    return await viaProxy();
  } catch (proxyErr) {
    try {
      return await direct();
    } catch (directErr) {
      throw new Error("\u4EE3\u7406\u66F4\u65B0\u5931\u8D25\uFF08" + String(proxyErr && proxyErr.message || proxyErr) + "\uFF09\uFF1B\u76F4\u8FDE\u4E5F\u5931\u8D25\uFF08" + String(directErr && directErr.message || directErr) + "\uFF09");
    }
  }
}
var SUB_UA_FALLBACKS = [DEFAULT_SUB_USER_AGENT, "clash.meta/1.20.3", "Shadowrocket/2.2.45", "v2rayN/7.10.5"];
function shouldFallbackUa(err2) {
  const msg = String(err2 && err2.message || err2 || "");
  return /HTTP (400|403|406|415|451)|HTML 页面|无法识别|无法解析|解析后没有可用节点|返回内容为空|不是节点配置/.test(msg);
}
async function fetchSubContentSmart(url, req, via, coreRunning, mixedPort) {
  const firstUa = req.userAgent || DEFAULT_SUB_USER_AGENT;
  const uas = Array.from(/* @__PURE__ */ new Set([firstUa, ...SUB_UA_FALLBACKS.filter((x) => x !== firstUa)]));
  let lastErr = null;
  for (let i = 0; i < uas.length; i++) {
    try {
      const fetched = await fetchSubUrlSmart(url, uas[i], via, req.headers, coreRunning, mixedPort);
      const bad = checkSubContent(fetched.text);
      if (bad) throw new Error(bad);
      let parsed;
      try {
        parsed = parseSubscriptionText(fetched.text);
      } catch (e) {
        throw new Error("\u65E0\u6CD5\u89E3\u6790\u8BA2\u9605\u5185\u5BB9\uFF1A" + (e.message || e));
      }
      if (!parsed.proxies.length) throw new Error("\u89E3\u6790\u540E\u6CA1\u6709\u53EF\u7528\u8282\u70B9\uFF0C\u8BF7\u68C0\u67E5\u94FE\u63A5\u6216\u5185\u5BB9");
      return { fetched, parsed };
    } catch (e) {
      lastErr = e;
      if (i >= uas.length - 1 || !shouldFallbackUa(e)) throw e;
    }
  }
  throw lastErr;
}
function updateSubscriptionMetaCore(payload) {
  const subs = loadSubs();
  const s = subs.find((x) => x.id === String(payload?.id || ""));
  if (!s) throw new Error("\u8BA2\u9605\u4E0D\u5B58\u5728");
  const name = String(payload.name ?? s.name ?? "").trim();
  if (!name) throw new Error("\u8BA2\u9605\u540D\u79F0\u4E0D\u80FD\u4E3A\u7A7A");
  if (payload.url !== void 0) {
    const nextUrl = String(payload.url ?? "").trim();
    if (nextUrl && !/^https?:\/\//i.test(nextUrl)) throw new Error("\u8BA2\u9605\u94FE\u63A5\u5FC5\u987B\u4EE5 http:// \u6216 https:// \u5F00\u5934");
    if (nextUrl && /\s/.test(nextUrl)) throw new Error("\u8BA2\u9605\u94FE\u63A5\u4E2D\u4E0D\u80FD\u5305\u542B\u7A7A\u683C\u6216\u6362\u884C");
    if (nextUrl) {
      let parsedUrl = null;
      try {
        parsedUrl = new URL(nextUrl);
      } catch {
        parsedUrl = null;
      }
      if (!parsedUrl || !parsedUrl.host) throw new Error("\u8BA2\u9605\u94FE\u63A5\u683C\u5F0F\u4E0D\u6B63\u786E\uFF0C\u8BF7\u68C0\u67E5\u540E\u91CD\u8BD5");
    }
    if (nextUrl !== String(s.url || "")) {
      s.url = nextUrl;
      delete s.lastError;
      delete s.lastAttemptAt;
      s.failCount = 0;
    }
  }
  if (payload.userAgent !== void 0) {
    const rawUa = String(payload.userAgent ?? "").trim();
    const ua = sanitizeUserAgent(rawUa);
    if (rawUa && !ua) throw new Error("\u8BA2\u9605 User-Agent \u5305\u542B\u975E\u6CD5\u63A7\u5236\u5B57\u7B26");
    if (ua) s.userAgent = ua;
    else delete s.userAgent;
  }
  if (payload.headers !== void 0) {
    const hr = normalizeSubHeaders(payload.headers);
    if (!hr.ok) throw new Error("\u8BA2\u9605\u8BF7\u6C42\u5934\u65E0\u6548\uFF1A" + hr.errors[0]);
    if (Object.keys(hr.headers).length) s.headers = hr.headers;
    else delete s.headers;
  }
  s.name = name;
  saveSubContent(subs);
  return { ok: true, sub: s };
}
async function fetchFreeSourceText(url, settings, coreRunning, timeoutMs = 2e4) {
  const ua = String(settings?.subUserAgent || DEFAULT_SUB_USER_AGENT);
  const mixedPort = Number(settings?.mixedPort) || DEFAULT_MIXED_PORT;
  const proxyUrl = "http://127.0.0.1:" + mixedPort;
  const tryDirect = async () => (await fetchUrlWithMeta(url, ua, { timeoutMs })).text;
  if (coreRunning) {
    try {
      return (await fetchUrlWithMeta(url, ua, { proxyUrl, timeoutMs })).text;
    } catch (proxyErr) {
      try {
        return await tryDirect();
      } catch (directErr) {
        throw new Error("\u4EE3\u7406\u6293\u53D6\u5931\u8D25\uFF08" + String(proxyErr && proxyErr.message || proxyErr) + "\uFF09\uFF1B\u76F4\u8FDE\u4E5F\u5931\u8D25\uFF08" + String(directErr && directErr.message || directErr) + "\uFF09");
      }
    }
  }
  return tryDirect();
}
function filteredCount(parsedProxies, sub) {
  try {
    return applySubFilter(parsedProxies, sub.filter).length;
  } catch {
    return parsedProxies.length;
  }
}
async function addSubscriptionCore(payload, settings, opts = {}) {
  const mixedPort = Number(settings.mixedPort) || DEFAULT_MIXED_PORT;
  const rawUrl = String(payload.url || "").trim();
  let rawContent = String(payload.content || "").trim();
  let sourceUrl = rawUrl;
  let fetchNeeded = false;
  if (rawUrl) {
    if (!rawContent) fetchNeeded = true;
    else if (rawContent === rawUrl) {
      rawContent = "";
      fetchNeeded = true;
    }
  } else if (rawContent) {
    const det = detectImportInput(rawContent);
    if (det.kind === "url") {
      sourceUrl = det.value;
      rawContent = "";
      fetchNeeded = true;
    }
  } else {
    throw new Error("\u8BF7\u7C98\u8D34\u8BA2\u9605\u94FE\u63A5\u3001\u8282\u70B9\u94FE\u63A5\u6216\u914D\u7F6E\u5185\u5BB9");
  }
  let content = rawContent;
  let usage;
  let parsed = null;
  if (fetchNeeded) {
    if (!/^https?:\/\//i.test(sourceUrl)) throw new Error("\u8BA2\u9605\u94FE\u63A5\u5FC5\u987B\u4EE5 http:// \u6216 https:// \u5F00\u5934");
    const req = resolveSubRequest(null, settings);
    const got = await fetchSubContentSmart(sourceUrl, req, "auto", !!opts.coreRunning, mixedPort);
    content = got.fetched.text;
    usage = parseUserInfo(got.fetched.headers["subscription-userinfo"]) || void 0;
    parsed = got.parsed;
  }
  const bad = checkSubContent(content);
  if (bad) throw new Error(bad);
  try {
    parsed = parsed || parseSubscriptionText(content);
  } catch (e) {
    throw new Error("\u65E0\u6CD5\u89E3\u6790\u5BFC\u5165\u5185\u5BB9\uFF1A" + (e.message || e));
  }
  if (!parsed.proxies.length) throw new Error("\u89E3\u6790\u540E\u6CA1\u6709\u53EF\u7528\u8282\u70B9\uFF0C\u8BF7\u68C0\u67E5\u94FE\u63A5\u6216\u5185\u5BB9");
  const nodeCount = parsed.proxies.length;
  const subs = loadSubs();
  const existing = sourceUrl ? subs.find((s) => String(s.url || "").trim() === sourceUrl) : void 0;
  const countWith = (s) => filteredCount(parsed.proxies, s);
  let finalName = "";
  let changed = false;
  if (existing && !settings.overwriteExisting) {
    const oldProxies = (() => {
      try {
        return parseSubscriptionText(existing.content || "").proxies;
      } catch {
        return parsed.proxies;
      }
    })();
    existing.nodeCount = filteredCount(oldProxies, existing);
    if (usage) existing.usage = usage;
    markSubscriptionSuccess(existing);
    finalName = safeSubName(existing);
  } else if (existing) {
    existing.content = content;
    existing.contentHash = subscriptionContentHash(content);
    existing.nodeCount = countWith(existing);
    markSubscriptionSuccess(existing);
    if (usage) existing.usage = usage;
    if (payload.name && payload.name.trim()) existing.name = payload.name.trim();
    else if (/^https?:\/\//i.test(existing.name || "")) existing.name = safeSubName(existing);
    finalName = existing.name;
    changed = true;
  } else {
    let fallbackName = "\u672C\u5730\u8282\u70B9";
    if (sourceUrl) {
      try {
        fallbackName = new URL(sourceUrl).hostname || "\u8FDC\u7A0B\u8BA2\u9605";
      } catch {
        fallbackName = "\u8FDC\u7A0B\u8BA2\u9605";
      }
    }
    finalName = String(payload.name || "").trim() || fallbackName;
    const created = {
      id: "sub-" + Date.now(),
      name: finalName,
      url: sourceUrl || void 0,
      content,
      nodeCount: filteredCount(parsed.proxies, { filter: "" }),
      ...{ contentHash: subscriptionContentHash(content) },
      ...usage ? { usage } : {}
    };
    markSubscriptionSuccess(created);
    subs.push(created);
    changed = true;
  }
  saveSubContent(subs);
  return { ok: true, nodeCount: existing && !settings.overwriteExisting ? existing.nodeCount : nodeCount, kind: sourceUrl && fetchNeeded ? "subscription" : "content", name: finalName, updated: !!existing && changed || !existing };
}
async function refreshSubscriptionCore(id, settings, opts = {}) {
  const subs = loadSubs();
  const s = subs.find((x) => x.id === id);
  if (!s) throw new Error("\u8BA2\u9605\u4E0D\u5B58\u5728");
  const prevNodeCount = Number(s.nodeCount) || 0;
  let changed = false;
  if (s.url) {
    try {
      const req = resolveSubRequest(s, settings);
      const got = await fetchSubContentSmart(s.url, req, "auto", !!opts.coreRunning, Number(settings.mixedPort) || DEFAULT_MIXED_PORT);
      const fetched = got.fetched;
      const fresh = fetched.text;
      const bad = checkSubContent(fresh);
      if (bad) throw new Error(bad);
      const parsed = got.parsed;
      const freshUsage = parseUserInfo(fetched.headers["subscription-userinfo"]);
      if (freshUsage) s.usage = freshUsage;
      const newHash = subscriptionContentHash(fresh);
      const oldHash = s.contentHash || (s.content ? subscriptionContentHash(s.content) : "");
      changed = newHash !== oldHash;
      if (changed || !s.content) {
        s.content = fresh;
      }
      ;
      s.contentHash = newHash;
      s.nodeCount = filteredCount(parsed.proxies, s);
      markSubscriptionSuccess(s);
      saveSubContent(subs);
    } catch (e) {
      markSubscriptionFailure(s, e);
      saveSubContent(subs);
      throw e;
    }
  } else {
    try {
      const parsed = parseSubscriptionText(s.content || "");
      s.nodeCount = filteredCount(parsed.proxies, s);
    } catch (e) {
      markSubscriptionFailure(s, e);
      saveSubContent(subs);
      throw new Error("\u65E0\u6CD5\u89E3\u6790\u8BA2\u9605\u5185\u5BB9\uFF1A" + (e.message || e));
    }
    markSubscriptionSuccess(s);
    saveSubContent(subs);
  }
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  s.lastCheckedAt = nowIso;
  try {
    saveSubContent(subs);
  } catch {
  }
  return { nodeCount: s.nodeCount, prevNodeCount, nodeDelta: s.nodeCount - prevNodeCount, name: s.name, changed, lastCheckedAt: nowIso };
}
async function updateSubscriptionsCore(settings, opts = {}) {
  const via = opts.via === "proxy" || opts.via === "direct" ? opts.via : "auto";
  const subs = loadSubs();
  const idSet = opts.ids && opts.ids.length ? new Set(opts.ids) : null;
  let ok2 = 0, fail = 0, changed = 0, updated = 0, contentChangedCount = 0, unchangedCount = 0, skippedLocalCount = 0, totalNodes = 0, nodeDeltaTotal = 0;
  const failures = [];
  for (const s of subs) {
    if (idSet && !idSet.has(s.id)) continue;
    if (!s.url) {
      skippedLocalCount++;
      totalNodes += Number(s.nodeCount) || 0;
      continue;
    }
    if (opts.onlyDue && !isSubscriptionAutoDue(s, opts.now || Date.now(), Number(settings.autoUpdateMin) || 0)) continue;
    try {
      const req = resolveSubRequest(s, settings);
      const got = await fetchSubContentSmart(s.url, req, via, !!opts.coreRunning, Number(settings.mixedPort) || DEFAULT_MIXED_PORT);
      const fetched = got.fetched;
      const fresh = fetched.text;
      const bad = checkSubContent(fresh);
      if (bad) throw new Error(bad);
      const parsed = got.parsed;
      const freshUsage = parseUserInfo(fetched.headers["subscription-userinfo"]);
      if (freshUsage) s.usage = freshUsage;
      const prevCount = Number(s.nodeCount) || 0;
      const newHash = subscriptionContentHash(fresh);
      const oldHash = s.contentHash || (s.content ? subscriptionContentHash(s.content) : "");
      const isContentChanged = newHash !== oldHash;
      if (isContentChanged || !s.content) s.content = fresh;
      s.contentHash = newHash;
      s.lastCheckedAt = (/* @__PURE__ */ new Date()).toISOString();
      s.nodeCount = filteredCount(parsed.proxies, s);
      markSubscriptionSuccess(s);
      ok2++;
      changed++;
      updated++;
      if (isContentChanged) contentChangedCount++;
      else unchangedCount++;
      totalNodes += s.nodeCount;
      nodeDeltaTotal += s.nodeCount - prevCount;
    } catch (e) {
      ;
      s.lastCheckedAt = (/* @__PURE__ */ new Date()).toISOString();
      markSubscriptionFailure(s, e);
      fail++;
      changed++;
      failures.push({ id: s.id, name: safeSubName(s), error: String(e && e.message || e || "\u672A\u77E5\u9519\u8BEF") });
    }
  }
  if (changed > 0) saveSubContent(subs);
  return { ok: ok2, fail, updated, changed, contentChangedCount, unchangedCount, skippedLocalCount, totalNodes, nodeDeltaTotal, failures };
}

// src/main/free-nodes.ts
var import_node_http3 = __toESM(require("node:http"));
var FREE_NODE_SOURCES = [
  { id: "freefq", name: "freefq/free", url: "https://raw.githubusercontent.com/freefq/free/master/v2" },
  { id: "pawdroid", name: "Pawdroid/Free-servers", url: "https://raw.githubusercontent.com/Pawdroid/Free-servers/main/sub" },
  { id: "ripaojiedian", name: "ripaojiedian/freenode", url: "https://raw.githubusercontent.com/ripaojiedian/freenode/main/sub" },
  { id: "ermaozi", name: "ermaozi/get_subscribe", url: "https://raw.githubusercontent.com/ermaozi/get_subscribe/main/subscribe/v2ray.txt" }
];
function isAllowedFreeSourceUrl(url) {
  let u;
  try {
    u = new URL(String(url || "").trim());
  } catch {
    return false;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return false;
  if (u.username || u.password) return false;
  const host = u.hostname.toLowerCase();
  if (process.env.IMROCKET_ALLOW_LOCAL_FREE_SOURCES === "1" && (host === "127.0.0.1" || host === "localhost" || host === "::1")) return true;
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return false;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    const p = host.split(".").map(Number);
    if (p[0] === 10 || p[0] === 127 || p[0] === 192 && p[1] === 168 || p[0] === 172 && p[1] >= 16 && p[1] <= 31 || p[0] === 169 || p[0] === 0) return false;
  }
  if (host === "::1" || host === "[::1]" || host.endsWith(".internal")) return false;
  return true;
}
function normalizeFreeSources(raw) {
  const list = Array.isArray(raw) ? raw : [];
  const seenUrl = /* @__PURE__ */ new Set();
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const url = String(item.url || "").trim();
    if (!isAllowedFreeSourceUrl(url) || seenUrl.has(url)) continue;
    seenUrl.add(url);
    const rawName = String(item.name || "").trim();
    const name = rawName || url;
    let id = String(item.id || "").trim();
    if (!id) {
      let h = 0;
      for (let i = 0; i < url.length; i++) h = h * 31 + url.charCodeAt(i) >>> 0;
      id = "src-" + h.toString(36);
    }
    out.push({ id, name, url, enabled: item.enabled !== false });
    if (out.length >= 40) break;
  }
  return out;
}
function resolveFreeSources(settings) {
  const fp = settings && typeof settings === "object" ? settings.freePool : null;
  if (fp && Array.isArray(fp.sources)) return normalizeFreeSources(fp.sources);
  return FREE_NODE_SOURCES.map((s) => ({ ...s, enabled: s.enabled !== false }));
}
function isSourceEnabled(s) {
  return s.enabled !== false;
}
var FREE_POOL_SUB_ID = "free-pool";
var FREE_POOL_SUB_NAME = "\u514D\u8D39\u8282\u70B9\u6C60";
var FREE_POOL_EXCLUDED_TYPES = /* @__PURE__ */ new Set(["masque", "wireguard", "openvpn", "zerotier"]);
function isFreePoolSupportedType(p) {
  const t = String(p && p.type || "").toLowerCase();
  return !!t && !FREE_POOL_EXCLUDED_TYPES.has(t);
}
function proxyDedupeKey(p) {
  if (!p || typeof p !== "object") return "";
  const type2 = String(p.type || "").toLowerCase();
  const server = String(p.server || "").toLowerCase();
  const port = Number(p.port) || 0;
  const cred = String(p.uuid || p.password || p.psk || p["private-key"] || p.token || p.username || "");
  const net3 = String(p.network || "");
  const path14 = String(p["ws-opts"] && p["ws-opts"].path || p["grpc-opts"] && p["grpc-opts"]["grpc-service-name"] || "");
  return [type2, server, port, cred, net3, path14].join("|");
}
function dedupeAndValidate(proxies) {
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  let invalidCount = 0;
  let duplicateCount = 0;
  let excludedCount = 0;
  for (const p of Array.isArray(proxies) ? proxies : []) {
    if (!isValidProxy(p)) {
      invalidCount++;
      continue;
    }
    if (!isFreePoolSupportedType(p)) {
      excludedCount++;
      continue;
    }
    const key = proxyDedupeKey(p);
    if (!key || seen.has(key)) {
      duplicateCount++;
      continue;
    }
    seen.add(key);
    out.push(p);
  }
  return { proxies: out, duplicateCount, invalidCount, excludedCount };
}
function buildFreeSubContent(proxies) {
  return JSON.stringify({ proxies: Array.isArray(proxies) ? proxies : [] }, null, 1);
}
function normalizeFreePoolNames(proxies) {
  const seen = /* @__PURE__ */ new Set();
  return (Array.isArray(proxies) ? proxies : []).map((p) => {
    const base = String(p.name || (p.server ? p.server + ":" + p.port : "free")).trim();
    let name = base.startsWith("\u514D\u8D39\xB7") ? base : "\u514D\u8D39\xB7" + base;
    let i = 1;
    while (seen.has(name)) {
      i++;
      name = "\u514D\u8D39\xB7" + base + "-" + i;
    }
    seen.add(name);
    return { ...p, name };
  });
}
async function fetchFreeSource(src, fetchText, timeoutMs = 2e4) {
  const started = Date.now();
  try {
    const text = await fetchText(src.url, timeoutMs);
    const parsed = parseSubscriptionText(String(text || ""));
    const proxies = Array.isArray(parsed.proxies) ? parsed.proxies : [];
    return {
      proxies,
      result: { id: src.id, name: src.name, url: src.url, ok: proxies.length > 0, count: proxies.length, error: proxies.length ? void 0 : "\u89E3\u6790\u540E\u6CA1\u6709\u8282\u70B9", ms: Date.now() - started }
    };
  } catch (e) {
    return {
      proxies: [],
      result: { id: src.id, name: src.name, url: src.url, ok: false, count: 0, error: String(e && e.message || e), ms: Date.now() - started }
    };
  }
}
async function fetchFreePool(fetchText, sources, timeoutMs = 2e4) {
  const list = (Array.isArray(sources) ? sources : FREE_NODE_SOURCES).filter((s) => isSourceEnabled(s));
  const settled = await Promise.all(list.map((s) => fetchFreeSource(s, fetchText, timeoutMs)));
  const raw = [];
  for (const s of settled) raw.push(...s.proxies);
  const ded = dedupeAndValidate(raw);
  return {
    proxies: normalizeFreePoolNames(ded.proxies),
    rawCount: raw.length,
    duplicateCount: ded.duplicateCount,
    invalidCount: ded.invalidCount,
    excludedCount: ded.excludedCount,
    sources: settled.map((s) => s.result)
  };
}
function filterByDelay(proxies, delays, maxDelayMs, includeUntested = false) {
  const max = Number(maxDelayMs) || 0;
  if (max <= 0) return proxies;
  return proxies.filter((p) => {
    const d = Number(delays[String(p.name || "")]) || 0;
    if (d <= 0) return includeUntested;
    return d <= max;
  });
}
async function probeDelaysStrict(names, opts) {
  const timeoutMs = Math.max(1e3, Number(opts.timeoutMs) || 5e3);
  const conc = Math.max(1, Math.min(32, Number(opts.concurrency) || 16));
  const get = opts.httpGet || defaultControllerGet;
  const delays = {};
  const samples = [];
  let aliveCount = 0;
  let idx = 0;
  const headers = { Authorization: "Bearer " + String(opts.secret || "") };
  const q = "?url=" + encodeURIComponent(opts.testUrl) + "&timeout=" + timeoutMs;
  const base = "http://127.0.0.1:" + opts.controllerPort + "/proxies/";
  const run = async () => {
    while (idx < names.length) {
      const n = names[idx++];
      try {
        const r = await get(base + encodeURIComponent(n) + "/delay" + q, headers, timeoutMs + 3e3);
        if (r.status >= 200 && r.status < 300) {
          const j = JSON.parse(r.body);
          const d = Number(j && j.delay);
          delays[n] = Number.isFinite(d) && d > 0 ? d : 0;
        } else {
          delays[n] = 0;
          if (samples.length < 3) samples.push(n + " HTTP " + r.status + ": " + r.body.slice(0, 120));
        }
      } catch (e) {
        delays[n] = 0;
        if (samples.length < 3) samples.push(n + " ERR: " + String(e && e.message || e));
      }
      if (delays[n] > 0) aliveCount++;
    }
  };
  await Promise.all(Array.from({ length: Math.min(conc, Math.max(1, names.length)) }, () => run()));
  return { delays, aliveCount, samples };
}
function defaultControllerGet(url, headers, timeoutMs) {
  return new Promise((resolve, reject) => {
    const req = import_node_http3.default.get(url, { headers }, (res) => {
      let b = "";
      res.on("data", (c) => {
        b += c;
      });
      res.on("end", () => resolve({ status: Number(res.statusCode) || 0, body: b }));
    });
    req.on("error", reject);
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error("probe timeout"));
    });
  });
}

// src/worker/native-flow-sampler.ts
var import_node_fs10 = __toESM(require("node:fs"));
var import_node_path11 = __toESM(require("node:path"));

// src/main/netmon.ts
var import_node_child_process4 = require("node:child_process");
function parseLsofProcessPorts(output) {
  const map2 = /* @__PURE__ */ new Map();
  for (const line of String(output || "").split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 9 || parts[0] === "COMMAND") continue;
    const name = parts.find((x) => x.includes("->")) || "";
    const m = /:(\d+)->/.exec(name);
    if (!m) continue;
    const port = Number(m[1]);
    if (Number.isFinite(port) && port > 0 && !map2.has(port)) map2.set(port, parts[0]);
  }
  return map2;
}
function sampleProcessPortMap(timeoutMs = 4e3) {
  if (process.platform !== "darwin") return Promise.resolve(/* @__PURE__ */ new Map());
  return new Promise((resolve) => {
    (0, import_node_child_process4.execFile)("/usr/sbin/lsof", ["-nP", "-iTCP", "-sTCP:ESTABLISHED"], {
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      encoding: "utf-8"
    }, (err2, stdout) => {
      if (err2 && !stdout) {
        resolve(/* @__PURE__ */ new Map());
        return;
      }
      resolve(parseLsofProcessPorts(stdout || ""));
    });
  });
}

// src/worker/native-flow-sampler.ts
var NATIVE_FLOW_LOCK = ".sampler.lock";
function startNativeFlowSampler(userData, intervalMs = 1e3) {
  const ledgerDir = import_node_path11.default.join(userData, "flow-ledger");
  const lockFile = import_node_path11.default.join(ledgerDir, NATIVE_FLOW_LOCK);
  let cfg = normalizeFlowConfig(loadSettings().flowLedger);
  let ledger = new FlowLedger(ledgerDir, { retentionDays: cfg.retentionDays });
  let ledgerRetention = cfg.retentionDays;
  let tracker = new FlowTracker();
  let timer = null;
  let busy = false;
  let lastSettingsAt = 0;
  let lastLockAt = 0;
  let lastPortAt = 0;
  let portBusy = false;
  let processPortMap = /* @__PURE__ */ new Map();
  let stopped = false;
  let subCache = null;
  let wasEnabled = cfg.enabled;
  const touchLock = () => {
    const now = Date.now();
    if (now - lastLockAt < 5e3) return;
    lastLockAt = now;
    try {
      import_node_fs10.default.mkdirSync(ledgerDir, { recursive: true });
      import_node_fs10.default.writeFileSync(lockFile, `${process.pid} ${now}
`, { mode: 384 });
    } catch (e) {
      console.error("[native-flow] \u5199\u91C7\u6837\u9501\u5931\u8D25:", e);
    }
  };
  const subLookup = (nodeName) => {
    const now = Date.now();
    if (!subCache || now - subCache.at > 3e4) {
      const map2 = /* @__PURE__ */ new Map();
      try {
        const autoRename = loadSettings().autoRename !== false;
        const seen = /* @__PURE__ */ new Map();
        for (const sub of loadSubs()) {
          if (!sub.content) continue;
          let proxies = [];
          try {
            proxies = applySubFilter(parseSubscriptionText(sub.content).proxies, sub.filter);
          } catch {
            proxies = [];
          }
          for (const p of proxies) {
            if (!p || !p.name) continue;
            let name = String(p.name);
            const n = seen.get(name);
            if (n !== void 0) {
              seen.set(name, n + 1);
              if (autoRename) name = name + "-" + (n + 1);
            } else seen.set(name, 0);
            if (!map2.has(name)) map2.set(name, { id: sub.id, name: sub.name });
          }
        }
      } catch {
      }
      subCache = { at: now, map: map2 };
    }
    return subCache.map.get(nodeName) || null;
  };
  const flush = (now) => {
    try {
      for (const c of tracker.flush(now)) {
        try {
          ledger.record(buildFlowRecord(c.conn, { endAt: c.endAt, firstSeenAt: c.firstSeenAt, subLookup }));
        } catch (e) {
          console.error("[native-flow] \u8BB0\u5F55\u5931\u8D25:", e);
        }
      }
    } catch (e) {
      console.error("[native-flow] \u7ED3\u7B97\u5931\u8D25:", e);
    }
    tracker = new FlowTracker();
  };
  const tick = async () => {
    if (busy || stopped) return;
    busy = true;
    try {
      const now = Date.now();
      touchLock();
      if (now - lastSettingsAt >= 1e4) {
        lastSettingsAt = now;
        try {
          const st = loadSettings();
          cfg = normalizeFlowConfig(st.flowLedger);
          setControllerPort(Number(st.controllerPort) || 9090);
          setMixedPort(Number(st.mixedPort) || DEFAULT_MIXED_PORT);
          setKernel(st.kernel);
          if (cfg.retentionDays !== ledgerRetention) {
            ledger = new FlowLedger(ledgerDir, { retentionDays: cfg.retentionDays });
            ledgerRetention = cfg.retentionDays;
          }
        } catch (e) {
          console.error("[native-flow] \u8BFB\u53D6\u8BBE\u7F6E\u5931\u8D25:", e);
        }
      }
      if (wasEnabled && !cfg.enabled) flush(now);
      wasEnabled = cfg.enabled;
      if (!cfg.enabled) return;
      if (!portBusy && now - lastPortAt >= 2500) {
        portBusy = true;
        lastPortAt = now;
        sampleProcessPortMap().then((m) => {
          if (m.size) processPortMap = m;
        }).catch((e) => console.error("[native-flow] lsof \u91C7\u6837\u5931\u8D25:", e)).finally(() => {
          portBusy = false;
        });
      }
      const d = await apiRequestRaw("GET", "/connections", "", "application/json");
      const list = d && Array.isArray(d.connections) ? d.connections : [];
      for (const c of list) {
        const md = c && c.metadata;
        if (!md || md.process || md.processPath) continue;
        if (String(md.network || "") !== "tcp") continue;
        const port = Number(md.sourcePort) || 0;
        if (port > 0) {
          const name = processPortMap.get(port);
          if (name) md.process = name;
        }
      }
      tracker.enrichPendingProcess((c) => {
        const md = c && c.metadata || {};
        if (String(md.network || "") !== "tcp") return "";
        return processPortMap.get(Number(md.sourcePort) || 0) || "";
      });
      for (const c of tracker.ingest(list, now)) {
        try {
          ledger.record(buildFlowRecord(c.conn, { endAt: c.endAt, firstSeenAt: c.firstSeenAt, subLookup }));
        } catch (e) {
          console.error("[native-flow] \u8BB0\u5F55\u5931\u8D25:", e);
        }
      }
    } catch {
    } finally {
      busy = false;
    }
  };
  timer = setInterval(() => {
    void tick();
  }, intervalMs);
  if (typeof timer.unref === "function") timer.unref();
  void tick();
  const stop = () => {
    stopped = true;
    if (timer) clearInterval(timer);
    timer = null;
    flush(Date.now());
    try {
      import_node_fs10.default.unlinkSync(lockFile);
    } catch {
    }
  };
  process.once("exit", () => {
    try {
      import_node_fs10.default.unlinkSync(lockFile);
    } catch {
    }
  });
  return { stop, tick };
}

// src/worker/index.ts
function argVal(args, key, def = "") {
  const i = args.indexOf(key);
  return i >= 0 && i + 1 < args.length ? String(args[i + 1]) : def;
}
function boolFlag(args, key) {
  const i = args.indexOf(key);
  if (i < 0) return false;
  const next = i + 1 < args.length ? String(args[i + 1]).toLowerCase() : "";
  if (next === "0" || next === "false") return false;
  return true;
}
function subsFilePath() {
  return import_node_path13.default.join(process.env.IMROCKET_USER_DATA || appUserData(), "subscriptions.json");
}
function appUserData() {
  return import_node_path13.default.join(require("node:os").homedir(), "Library", "Application Support", "iMrocket");
}
function withSubsRollback(fn) {
  const f = subsFilePath();
  const existed = import_node_fs13.default.existsSync(f);
  const before = existed ? import_node_fs13.default.readFileSync(f) : null;
  return fn().catch((err2) => {
    try {
      if (existed && before) import_node_fs13.default.writeFileSync(f, before);
      else if (import_node_fs13.default.existsSync(f)) import_node_fs13.default.unlinkSync(f);
    } catch {
    }
    throw err2;
  });
}
async function runCommand(args) {
  const cmd = args[0] || "";
  const coreRunning = boolFlag(args, "--core-running");
  const userData = process.env.IMROCKET_USER_DATA || appUserData();
  import_node_fs13.default.mkdirSync(userData, { recursive: true });
  if (cmd === "rebuild") {
    await ensureGeoData();
    const r = writeConfigValidated(loadSettings());
    return { ok: true, proxyCount: r.proxyCount, kernel: r.kernel, path: r.path, changed: r.changed };
  }
  if (cmd === "import-sub") {
    const r = await withSubsRollback(async () => {
      const res = await addSubscriptionCore(
        { url: argVal(args, "--url"), name: argVal(args, "--name"), content: argVal(args, "--content") },
        loadSettings(),
        { coreRunning }
      );
      await ensureGeoData();
      const built = writeConfigValidated(loadSettings());
      return { ...res, proxyCount: built.proxyCount, configChanged: built.changed, configPath: built.path };
    });
    return { ...r, ok: r.ok !== false };
  }
  if (cmd === "refresh-sub") {
    const id = argVal(args, "--id");
    const subsFile = subsFilePath();
    const existedBefore = import_node_fs13.default.existsSync(subsFile);
    const beforeBytes = existedBefore ? import_node_fs13.default.readFileSync(subsFile) : null;
    let one;
    try {
      one = await refreshSubscriptionCore(id, loadSettings(), { coreRunning });
    } catch (e) {
      return { ok: false, error: String(e && e.message || e) };
    }
    try {
      await ensureGeoData();
      const built = writeConfigValidated(loadSettings());
      return { ...one, ok: true, proxyCount: built.proxyCount, configChanged: built.changed, configPath: built.path };
    } catch (e) {
      try {
        if (existedBefore && beforeBytes) import_node_fs13.default.writeFileSync(subsFile, beforeBytes);
        else if (import_node_fs13.default.existsSync(subsFile)) import_node_fs13.default.unlinkSync(subsFile);
      } catch {
      }
      throw e;
    }
  }
  if (cmd === "update-subs") {
    const idList = argVal(args, "--id").split(",").map((s) => s.trim()).filter(Boolean);
    const via = argVal(args, "--via", "auto");
    const onlyDue = boolFlag(args, "--due-only");
    const r = await withSubsRollback(async () => {
      const u = await updateSubscriptionsCore(loadSettings(), { ids: idList, via, onlyDue, coreRunning });
      let configChanged = false;
      let proxyCount = -1;
      if (u.contentChangedCount > 0) {
        await ensureGeoData();
        const built = writeConfigValidated(loadSettings());
        configChanged = built.changed;
        proxyCount = built.proxyCount;
      }
      const allFailed = u.ok === 0 && u.fail > 0;
      return {
        ok: !allFailed,
        okCount: u.ok,
        failCount: u.fail,
        updated: u.updated,
        contentChanged: u.contentChangedCount,
        unchangedCount: u.unchangedCount,
        skippedLocalCount: u.skippedLocalCount,
        totalNodes: u.totalNodes,
        nodeDeltaTotal: u.nodeDeltaTotal,
        changed: u.contentChangedCount > 0,
        configChanged,
        proxyCount,
        failures: u.failures
      };
    });
    return r;
  }
  if (cmd === "update-sub-meta") {
    const id = argVal(args, "--id");
    const payload = { id };
    if (args.includes("--name")) payload.name = argVal(args, "--name");
    if (args.includes("--url")) payload.url = argVal(args, "--url");
    if (args.includes("--user-agent")) payload.userAgent = argVal(args, "--user-agent");
    if (args.includes("--headers-json")) {
      try {
        payload.headers = JSON.parse(argVal(args, "--headers-json", "{}"));
      } catch {
        return { ok: false, message: "\u8BF7\u6C42\u5934\u53C2\u6570\u4E0D\u662F\u5408\u6CD5 JSON" };
      }
    }
    const res = updateSubscriptionMetaCore(payload);
    if (!res.ok) return res;
    const { content: _content, ...meta } = res.sub;
    return { ...res, sub: meta };
  }
  if (cmd === "remove-sub") {
    const id = argVal(args, "--id");
    const r = await withSubsRollback(async () => {
      const next = loadSubs().filter((s) => s.id !== id);
      saveSubContent(next);
      const built = writeConfigValidated(loadSettings());
      return { proxyCount: built.proxyCount, configChanged: built.changed, configPath: built.path };
    });
    return { ok: true, ...r };
  }
  if (cmd === "list-nodes") {
    try {
      const meta = proxyMeta(loadSubs());
      const nodes = Object.keys(meta).map((name) => {
        const m = meta[name];
        return { name, type: String(m && m.type || "").toLowerCase() };
      });
      return { ok: true, nodes, count: nodes.length };
    } catch (e) {
      return { ok: false, message: String(e && e.message || e) };
    }
  }
  if (cmd === "node-detail") {
    return getNodeDetail(loadSubs(), argVal(args, "--name"));
  }
  if (cmd === "node-update") {
    const name = argVal(args, "--name");
    let patch = {};
    try {
      patch = JSON.parse(argVal(args, "--patch", "{}"));
    } catch {
      return { ok: false, message: "\u8282\u70B9\u4FEE\u6539\u53C2\u6570\u4E0D\u662F\u5408\u6CD5 JSON" };
    }
    const r = await withSubsRollback(async () => {
      const subs = loadSubs();
      const st = loadSettings();
      const res = applyNodePatch(subs, st, name, patch);
      if (!res.ok) return res;
      const built = writeConfigValidated(st, subs);
      if (res.renamed) saveSettings(st);
      saveSubContent(subs);
      return { ...res, proxyCount: built.proxyCount, configChanged: built.changed, configPath: built.path };
    });
    return r;
  }
  if (cmd === "free-sources") {
    const st = loadSettings();
    const configured = !!(st.freePool && Array.isArray(st.freePool.sources));
    const sources = resolveFreeSources(st);
    const pool = loadSubs().find((x) => x.id === FREE_POOL_SUB_ID)?.pool;
    const lastByUrl = {};
    for (const r of pool && Array.isArray(pool.sources) ? pool.sources : []) lastByUrl[String(r.url || "")] = r;
    return {
      ok: true,
      configured,
      custom: configured,
      maxDelayMs: Number(st?.freePool?.maxDelayMs) || 0,
      defaults: FREE_NODE_SOURCES.map((x) => ({ id: x.id, name: x.name, url: x.url })),
      sources: sources.map((x) => ({ ...x, last: lastByUrl[String(x.url || "")] || null }))
    };
  }
  if (cmd === "free-save-sources") {
    const st = loadSettings();
    const rawJson = argVal(args, "--json");
    const hasDelay = args.includes("--max-delay");
    const nextDelay = Math.max(0, Number(argVal(args, "--max-delay", "0")) || 0);
    if (rawJson) {
      let raw;
      try {
        raw = JSON.parse(rawJson);
      } catch {
        return { ok: false, error: "\u514D\u8D39\u6E90\u53C2\u6570\u4E0D\u662F\u5408\u6CD5 JSON" };
      }
      if (!Array.isArray(raw)) return { ok: false, error: "\u514D\u8D39\u6E90\u53C2\u6570\u683C\u5F0F\u9519\u8BEF" };
      if (raw.length > 40) return { ok: false, error: "\u514D\u8D39\u6E90\u6700\u591A 40 \u4E2A" };
      const seen = /* @__PURE__ */ new Set();
      for (const item of raw) {
        const url = String(item && item.url || "").trim();
        if (!isAllowedFreeSourceUrl(url)) return { ok: false, error: "\u6E90\u5730\u5740\u4E0D\u5408\u6CD5\uFF08\u4EC5\u652F\u6301\u516C\u7F51 http/https\uFF0C\u4E14\u4E0D\u80FD\u5185\u5D4C\u8D26\u53F7\u5BC6\u7801\uFF09\uFF1A" + (url || "\u7A7A\u94FE\u63A5") };
        if (seen.has(url)) return { ok: false, error: "\u6E90\u5730\u5740\u91CD\u590D\uFF1A" + url };
        seen.add(url);
      }
      const next = normalizeFreeSources(raw);
      st.freePool = { ...st.freePool || {}, sources: next, ...hasDelay ? { maxDelayMs: nextDelay } : {} };
      saveSettings(st);
      return { ok: true, sources: next, maxDelayMs: Number(st.freePool.maxDelayMs) || 0 };
    }
    if (hasDelay) {
      st.freePool = { ...st.freePool || {}, maxDelayMs: nextDelay };
      saveSettings(st);
      return { ok: true, maxDelayMs: nextDelay };
    }
    return { ok: false, error: "\u7F3A\u5C11\u514D\u8D39\u6E90\u5217\u8868\u53C2\u6570" };
  }
  if (cmd === "free-reset-sources") {
    const st = loadSettings();
    if (st.freePool) delete st.freePool.sources;
    saveSettings(st);
    return { ok: true, sources: resolveFreeSources(st).map((x) => ({ ...x })) };
  }
  if (cmd === "free-test-source") {
    const url = argVal(args, "--url").trim();
    if (!isAllowedFreeSourceUrl(url)) return { ok: false, count: 0, ms: 0, error: "\u94FE\u63A5\u4E0D\u5408\u6CD5\uFF08\u4EC5\u652F\u6301\u516C\u7F51 http(s) \u5730\u5740\uFF0C\u4E14\u4E0D\u80FD\u5185\u5D4C\u8D26\u53F7\u5BC6\u7801\uFF09" };
    const st = loadSettings();
    const started = Date.now();
    try {
      const text = await fetchFreeSourceText(url, st, coreRunning, 2e4);
      const parsed = parseSubscriptionText(String(text || ""));
      const count = Array.isArray(parsed.proxies) ? parsed.proxies.length : 0;
      return { ok: count > 0, count, ms: Date.now() - started, error: count ? "" : "\u89E3\u6790\u540E\u6CA1\u6709\u8282\u70B9" };
    } catch (e) {
      return { ok: false, count: 0, ms: Date.now() - started, error: String(e && e.message || e) };
    }
  }
  if (cmd === "free-pool") {
    const maxDelayMs = Number(argVal(args, "--max-delay", "0")) || 0;
    await ensureGeoData();
    const st = loadSettings();
    if ((Number(st.freePool?.maxDelayMs) || 0) !== maxDelayMs) {
      ;
      st.freePool = { ...st.freePool || {}, maxDelayMs };
      saveSettings(st);
    }
    setControllerPort(Number(st.controllerPort) || 9090);
    setMixedPort(Number(st.mixedPort) || DEFAULT_MIXED_PORT);
    setKernel(st.kernel);
    const sources = resolveFreeSources(st);
    const r = await withSubsRollback(async () => {
      const pool = await fetchFreePool((url, timeoutMs) => fetchFreeSourceText(url, st, coreRunning, timeoutMs), sources, 2e4);
      if (!pool.proxies.length) {
        return { ok: false, error: sources.length ? "\u6240\u6709\u514D\u8D39\u6E90\u90FD\u672A\u53D6\u5230\u53EF\u7528\u8282\u70B9\uFF08\u53EF\u80FD\u88AB\u5899\u6216\u6E90\u5DF2\u5931\u6548\uFF09" : "\u6CA1\u6709\u542F\u7528\u7684\u514D\u8D39\u6E90\uFF0C\u8BF7\u5148\u5728\u8BBE\u7F6E\u91CC\u542F\u7528\u6216\u6DFB\u52A0", rawCount: pool.rawCount, duplicateCount: pool.duplicateCount, invalidCount: pool.invalidCount, excludedCount: pool.excludedCount, sources: pool.sources, count: 0, proxyCount: -1 };
      }
      const savePool = async (proxies, probed2) => {
        const subs = loadSubs();
        let s = subs.find((x) => x.id === FREE_POOL_SUB_ID);
        const now = (/* @__PURE__ */ new Date()).toISOString();
        if (!s) {
          s = { id: FREE_POOL_SUB_ID, name: FREE_POOL_SUB_NAME, nodeCount: 0 };
          subs.push(s);
        }
        s.name = FREE_POOL_SUB_NAME;
        s.content = buildFreeSubContent(proxies);
        s.nodeCount = proxies.length;
        s.updatedAt = now;
        s.lastError = "";
        s.pool = { rawCount: pool.rawCount, duplicateCount: pool.duplicateCount, invalidCount: pool.invalidCount, excludedCount: pool.excludedCount, sources: pool.sources, probed: probed2, updatedAt: now, maxDelayMs };
        saveSubContent(subs);
        const built2 = writeConfigValidated(loadSettings());
        return { proxyCount: built2.proxyCount, configChanged: built2.changed };
      };
      let built = await savePool(pool.proxies, 0);
      let finalProxies = pool.proxies;
      let probed = 0;
      let aliveCount = 0;
      let filteredByDelay = false;
      let reloadNote = coreRunning ? "" : "\u5185\u6838\u672A\u8FD0\u884C\uFF0C\u672A\u8FDB\u884C\u6D4B\u6D3B\uFF08\u4EC5\u5B8C\u6210\u53BB\u91CD\u4E0E\u683C\u5F0F\u6821\u9A8C\uFF09";
      if (coreRunning) {
        try {
          await apiRequestRaw("PUT", "/configs?force=true", JSON.stringify({ path: configPath() }), "application/json");
        } catch (e) {
          reloadNote = "\u70ED\u91CD\u8F7D\u5931\u8D25\uFF1A" + String(e && e.message || e);
        }
        const firstName = String(finalProxies[0].name || "");
        const deadline = Date.now() + 8e3;
        let loaded = false;
        while (Date.now() < deadline) {
          try {
            const pr = await apiRequestRaw("GET", "/proxies/" + encodeURIComponent(firstName), "", "application/json");
            if (pr && (pr.name || pr.type)) {
              loaded = true;
              break;
            }
          } catch {
          }
          await new Promise((r2) => setTimeout(r2, 200));
        }
        const pnames = finalProxies.map((p) => String(p.name || ""));
        const { delays, aliveCount: ac } = await probeDelaysStrict(pnames, {
          controllerPort: getControllerPort(),
          secret: getControllerSecret(),
          testUrl: st.delayTestUrl || DEFAULT_DELAY_TEST_URL,
          timeoutMs: Math.min(5e3, Number(st.delayTestTimeout || 5) * 1e3),
          concurrency: 20
        });
        probed = pnames.length;
        aliveCount = ac;
        const alive = maxDelayMs > 0 ? filterByDelay(finalProxies, delays, maxDelayMs) : finalProxies.filter((p) => (Number(delays[String(p.name || "")]) || 0) > 0);
        if (alive.length > 0) {
          finalProxies = alive;
          built = await savePool(finalProxies, probed);
          filteredByDelay = true;
          if (maxDelayMs <= 0) reloadNote = "\u5DF2\u6D4B\u6D3B\u5E76\u5254\u9664\u8D85\u65F6\u8282\u70B9";
          try {
            await apiRequestRaw("PUT", "/configs?force=true", JSON.stringify({ path: configPath() }), "application/json");
          } catch {
          }
        } else {
          finalProxies = pool.proxies;
          built = await savePool(finalProxies, probed);
          filteredByDelay = false;
          reloadNote = !loaded ? "\u65B0\u8282\u70B9\u672A\u52A0\u8F7D\u8FDB\u5185\u6838\uFF0C\u6D4B\u6D3B\u5168\u90E8\u5931\u8D25\uFF08\u5DF2\u4FDD\u7559\u5168\u90E8\u8282\u70B9\u672A\u8FC7\u6EE4\uFF09" : maxDelayMs > 0 ? "\u6D4B\u6D3B\u65E0\u8282\u70B9\u8FBE\u5230\u5EF6\u8FDF\u9608\u503C " + maxDelayMs + "ms\uFF08\u5168\u90E8\u8D85\u65F6\uFF09\uFF0C\u5DF2\u4FDD\u7559\u5168\u90E8\u8282\u70B9\u672A\u8FC7\u6EE4" : "\u6D4B\u6D3B\u65E0\u8282\u70B9\u54CD\u5E94\uFF08\u5168\u90E8\u8D85\u65F6\uFF09\uFF0C\u5DF2\u4FDD\u7559\u5168\u90E8\u8282\u70B9\u672A\u8FC7\u6EE4";
        }
      }
      return { ok: true, rawCount: pool.rawCount, duplicateCount: pool.duplicateCount, invalidCount: pool.invalidCount, excludedCount: pool.excludedCount, count: finalProxies.length, probed, aliveCount, filteredByDelay, note: reloadNote, sources: pool.sources, proxyCount: built.proxyCount, configChanged: built.configChanged };
    });
    return r;
  }
  if (cmd === "ensure-geo") {
    await ensureGeoData();
    return { ok: true };
  }
  if (cmd === "install-helper") {
    const installed = await ensurePersistentHelperForCurrentSettings();
    return { ok: installed, installed };
  }
  if (cmd === "ping") {
    return { ok: true, pid: process.pid, electron: process.versions.electron || "", node: process.versions.node, userData };
  }
  if (cmd === "core-update-download") {
    const { fetchLatestCoreRelease: fetchLatestCoreRelease2, downloadCoreAsset: downloadCoreAsset2 } = await Promise.resolve().then(() => (init_core_updater(), core_updater_exports));
    const st = loadSettings();
    const k = st.kernel === "singbox" ? "singbox" : "mihomo";
    const repo = k === "singbox" ? "SagerNet/sing-box" : "MetaCubeX/mihomo";
    const mp = Number(st.mixedPort) || DEFAULT_MIXED_PORT;
    const overrideProxy = String(process.env.IMROCKET_CORE_UPDATE_PROXY || "").trim();
    const netOpts = (url) => {
      try {
        const h = new URL(url).hostname.toLowerCase();
        if (h !== "localhost" && h !== "127.0.0.1" && h !== "::1") {
          if (overrideProxy) return { proxyUrl: overrideProxy, directFallback: true };
          if (coreRunning) return { proxyUrl: "http://127.0.0.1:" + mp, directFallback: true };
        }
      } catch {
      }
      return { directFallback: true };
    };
    process.stdout.write("__CORE_STAGE__checking\n");
    const info = await fetchLatestCoreRelease2(repo, void 0, 2e4, netOpts("https://api.github.com/repos/" + repo + "/releases/latest"), k);
    const dlDir = import_node_path13.default.join(userData, "kernels", "downloads");
    process.stdout.write("__CORE_STAGE__downloading:" + info.version + "\n");
    let lastPct = -1;
    const dl = await downloadCoreAsset2(info, dlDir, 6e5, netOpts(info.url), k, (p) => {
      const pct = p.total > 0 ? Math.floor(p.received / p.total * 100) : 0;
      if (pct !== lastPct || p.received === p.total) {
        lastPct = pct;
        process.stdout.write("__CORE_PROGRESS__" + JSON.stringify({ percent: pct, received: p.received, total: p.total }) + "\n");
      }
    });
    if (!dl.ok || !dl.file) return { ok: false, error: dl.reason || "\u5185\u6838\u4E0B\u8F7D\u5931\u8D25" };
    process.stdout.write("__CORE_STAGE__verified\n");
    return { ok: true, version: info.version, file: dl.file, sha256: dl.sha256, kernel: k };
  }
  throw new Error("\u672A\u77E5 worker \u547D\u4EE4\uFF1A" + cmd + "\uFF08\u652F\u6301 rebuild / import-sub / refresh-sub / update-subs / remove-sub / ensure-geo / install-helper / ping\uFF09");
}
async function serve() {
  try {
    startNativeFlowSampler(process.env.IMROCKET_USER_DATA || appUserData());
  } catch (e) {
    console.error("[native-flow] \u542F\u52A8\u5931\u8D25:", e);
  }
  const readline = require("node:readline");
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  let chain = Promise.resolve();
  rl.on("line", (line) => {
    const text = String(line || "").trim();
    if (!text) return;
    chain = chain.then(async () => {
      let id = 0;
      try {
        const req = JSON.parse(text);
        id = Number(req && req.id) || 0;
        const args = Array.isArray(req && req.args) ? req.args.map(String) : [];
        const result = await runCommand(args);
        const ok2 = !(result && result.ok === false);
        process.stdout.write("__WORKER_RESULT__" + JSON.stringify({ id, ok: ok2, result }) + "\n");
      } catch (e) {
        process.stdout.write("__WORKER_RESULT__" + JSON.stringify({ id, ok: false, error: String(e && e.message || e) }) + "\n");
      }
    });
  });
  rl.on("close", () => {
    chain.then(() => process.exit(0));
  });
}
var argv = process.argv.slice(2);
if (argv[0] === "__serve__") {
  serve().catch((e) => {
    process.stderr.write(String(e && e.stack || e) + "\n");
    process.exit(1);
  });
} else {
  runCommand(argv).then((r) => {
    process.stdout.write("\n__WORKER_JSON__" + JSON.stringify(r) + "\n", () => process.exit(0));
  }).catch((e) => {
    process.exitCode = 1;
    process.stdout.write("\n__WORKER_JSON__" + JSON.stringify({ ok: false, error: String(e && e.message || e) }) + "\n", () => process.exit(1));
  });
}
