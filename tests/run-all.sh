#!/bin/bash
# 统一门禁执行器：真实退出码，不经管道（管道会掩盖失败）
cd "$(dirname "$0")/.."
NODE="${NODE:-$(command -v node)}"
export NODE_PATH="$PWD/node_modules"
SUITES="subscription settings-migrate userdata updater installer core-updater source-invariants syntax-gate share-uri share-protocols rules-io activity scheme-notify mitm mitm-e2e rewrite hosts script module ruletypes theme qr-scan sub-filter parity-batch detect-lan profiles icon-gate rule-test crash-sysproxy tun-auth tun-guard proxy-guard node-refs routing-rules sysproxy-state health-guard atomic-file net-scenes urlscheme-full group-params rule-ops tray-icon site-rules exit-residue lifecycle hardening release-polish"
fail=0
total_assert=0
for s in $SUITES; do
  f="tests/$s.test.cjs"
  if [ ! -f "$f" ]; then echo "SKIP  $s (不存在)"; continue; fi
  out=$("$NODE" "$f" 2>&1)
  code=$?
  line=$(printf '%s' "$out" | grep -E '^PASS=[0-9]+' | tail -1)
  n=$(printf '%s' "$line" | sed -n 's/^PASS=\([0-9]*\).*/\1/p')
  total_assert=$((total_assert + ${n:-0}))
  if [ $code -ne 0 ]; then
    echo "FAIL  $s  exit=$code"
    printf '%s\n' "$out" | tail -12 | sed 's/^/      /'
    fail=$((fail+1))
  else
    echo "PASS  $s  exit=0  ${line:-ok}"
  fi
done
echo "------------------------------"
echo "SUITES_FAILED=$fail  ASSERT_TOTAL=$total_assert"
if [ $fail -ne 0 ]; then exit 1; fi
exit 0
