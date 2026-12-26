#!/bin/bash
# 提交前安全门禁：确保真实订阅 / 节点凭据 / 密钥不进仓库
# 规则只匹配「真实凭据形态」：协议://base64@host:port
# 代码里的协议字符串拼接、example.test / 127.0.0.1 等假数据一律放行
set -u
cd "$(dirname "$0")/.."
FAIL=0

FILES=$(git diff --cached --name-only --diff-filter=ACM 2>/dev/null | grep -vE '\.(png|jpg|jpeg|gif|ico|mmdb|dat|exe|dylib|so|woff2?)$')
if [ -z "$FILES" ]; then echo "[skip] 暂存区为空"; exit 0; fi
echo "[scan] 检查 $(echo "$FILES" | wc -l | tr -d ' ') 个待提交文本文件…"

# 1) 真实节点凭据：协议://<base64或uuid>@host:port#name
HIT=$(echo "$FILES" | xargs grep -InE '(vmess|vless|trojan|ss|ssr|hysteria2|hy2|tuic|anytls)://[A-Za-z0-9+/_=-]{16,}@[A-Za-z0-9.-]+:[0-9]+' 2>/dev/null \
  | grep -vE 'example\.test|example\.com|example\.net|127\.0\.0\.1|0\.0\.0\.0|localhost|QR%20TEST|RT-|TMP-|@1\.2\.3\.4:|@5\.6\.7\.8:|@192\.0\.2\.|@198\.51\.100\.|@203\.0\.113\.' | head -20)
if [ -n "$HIT" ]; then echo "[FAIL] 发现真实节点凭据:"; echo "$HIT"; FAIL=1; else echo "[ok] 无真实节点凭据"; fi

# 2) 用户数据文件
BAD=$(echo "$FILES" | grep -E '(^|/)(subscriptions|nodes-export|settings|config)\.json$|(^|/)config\.yaml$|activity\.jsonl$' | head -10)
if [ -n "$BAD" ]; then echo "[FAIL] 发现用户数据文件:"; echo "$BAD"; FAIL=1; else echo "[ok] 无用户数据文件"; fi

# 3) 密钥 / Token
SEC=$(echo "$FILES" | xargs grep -InE 'gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{50,}|AKIA[0-9A-Z]{16}|-----BEGIN (RSA |OPENSSH |EC )?PRIVATE KEY-----' 2>/dev/null | head -10)
if [ -n "$SEC" ]; then echo "[FAIL] 发现密钥/Token:"; echo "$SEC"; FAIL=1; else echo "[ok] 无密钥/Token"; fi

# 4) 真实订阅域名（硬编码名单）
if echo "$FILES" | xargs grep -InE 'shadowsharing|ermao\.net' 2>/dev/null | grep -v 'check-no-secrets.sh' | grep -v 'subscription.test.cjs' | head -5 | grep -q .; then
  echo "[FAIL] 发现已知真实订阅域名"; FAIL=1
else echo "[ok] 无真实订阅域名"; fi

# 5) 真实订阅链接（带 query 的 http(s) 订阅地址）
H5=$(echo "$FILES" | xargs grep -InE 'https?://[^[:space:]"'\''"<>]+\?(token|auth|key|sub|uid|secret|passwd|password)=' 2>/dev/null | grep -vE 'example\.(com|test|net)|localhost|127\.0\.0\.1|placeholder|dummy|<your|\.test/' | head -5)
if [ -n "$H5" ]; then
  echo "$H5"
  echo "[FAIL] 发现疑似带凭据的订阅链接"; FAIL=1
else echo "[ok] 无带凭据订阅链接"; fi

if [ $FAIL -ne 0 ]; then echo "=== 安全门禁未通过，拒绝提交 ==="; exit 1; fi
echo "=== 安全门禁通过 ==="
exit 0