#!/usr/bin/env bash
#
# 「SHA256SUMS 必须覆盖每一个可识别安装包」的守卫（2026-12-27 发布 v0.4.3 时实测踩到）。
#
# 现象：v0.4.3 自动发布后，Release 的 SHA256SUMS.txt 只有 2 个 dmg + 1 个 exe，
# 漏了 macOS updater 的 .app.tar.gz。原因：tauri-action 收尾会把 updater 包从工作区移除，
# 而 checksums job 只看得到 workflow artifact；后台「从 GitHub Release 导入产物」则要求
# 每个可识别安装包都在 SHA256SUMS.txt 里（缺摘要直接拒绝导入）→ 导入升级包会失败。
#
# 修法：macOS build job 把 updater 包留一份 workflow artifact（updater-<suffix>），
# checksums job 一并下载。下面四条任意一条被删/改，SHA256SUMS 就会再次缺项。
#
# 用法：scripts/tests/release-sums.test.sh   （退出码 0 = 全绿）

set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

FAILS=0
ok()  { printf '  ✓ %s\n' "$1"; }
bad() { printf '  ✗ FAIL %s\n' "$1"; FAILS=$((FAILS + 1)); }

WORKFLOW=".github/workflows/release.yml"
[[ -f "$WORKFLOW" ]] || { echo "缺少 $WORKFLOW" >&2; exit 1; }

grep -qF 'name: updater-${{ matrix.suffix }}' "$WORKFLOW" \
  && ok "macOS build job 留档 updater 包（updater-<suffix>）" \
  || bad "release.yml 没有留档 macOS updater 包的 upload-artifact 步骤（updater-<suffix>）"

grep -qF 'pattern: updater-*' "$WORKFLOW" \
  && ok "checksums job 下载 updater-* artifact" \
  || bad "checksums job 没有下载 updater-* artifact（SHA256SUMS 会漏 .app.tar.gz）"

# find 收集的后缀清单里必须有 *.tar.gz（updater 包就是 tar.gz）
grep -qF "name '*.tar.gz'" "$WORKFLOW" \
  && ok "SHA256SUMS 收集 *.tar.gz" \
  || bad "checksums 的 find 不再收集 *.tar.gz"

# updater 包文件名必须与 Release 资产名一致（后台导入按文件名比对 SHA256SUMS）
grep -qF 'OUT="GEO_${VERSION}_${{ matrix.suffix }}.app.tar.gz"' "$WORKFLOW" \
  && ok "updater 包命名与 Release 资产一致" \
  || bad "updater 包命名漂移（后台导入按文件名比对 SHA256SUMS）"

if (( FAILS == 0 )); then echo "release-sums.test.sh: PASS"; exit 0; fi
echo "release-sums.test.sh: FAIL ($FAILS)"; exit 1
