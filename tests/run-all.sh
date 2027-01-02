#!/bin/bash
# 统一门禁执行器：真实退出码，不经管道（管道会掩盖失败）
cd "$(dirname "$0")/.."
NODE="${NODE:-$(command -v node)}"
export NODE_PATH="$PWD/node_modules"
SUITES="subscription subscription-lock singbox settings-migrate userdata updater installer core-updater source-invariants syntax-gate share-uri share-protocols rules-io activity scheme-notify mitm mitm-e2e rewrite hosts script module ruletypes theme qr-scan sub-filter parity-batch detect-lan profiles icon-gate rule-test crash-sysproxy tun-auth tun-guard proxy-guard node-refs node-shortlist routing-rules sysproxy-state sysproxy-switch health-guard atomic-file net-scenes urlscheme-full group-params node-pin rule-ops tray-icon site-rules exit-residue lifecycle hardening release-polish route-compat i18n-full lifecycle-guard settings-simplify css-integrity auto-update-resilience backup resume-guard security-v023 v030-updater v031-script-worker v031-netcheck v040-rule-provider v041-dns-advanced v042-net-events v042-chaos v050-perf v060-ecosystem v061-dnslog v070-leak-drill v070-kill-switch v070-native v070-profiles-conf v080-audit v090-singbox-kernel v091-details v092-ui-polish author v095-rule-audit v095-soak-report v095-perf v094-insights v094-arch-split v094-script-compat v094-insights-ui v100-helper-killswitch v110-surge-api v110-mcp v110-menubar v120-workstation v130-agent v140-supercharge streams-stop hig-layout v150-native v160-consolidation v170-hig-shell v171-xig-native v172-mitm-hardening v173-free-nodes v174-selftest-fixes flow-ledger node-edit native-soak-cards r2-stress-leak tun-pipeline modal-ux subscription-diff advanced-features app-lifecycle-integrity wireguard-awg advanced-protocols tailscale webdav sub-meta subscription-formats sub-ops-ua-fallback stable-audit property-invariants docs-consistency p0-stability ui-sprint-2026-12-29 update-autocheck platform-adapters win-tun smart-pick-freshness mobile-link native-speedtest"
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
