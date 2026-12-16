#!/usr/bin/env bash
# ============================================================================
# 非生产（dev / prod-like 联调）构建 —— 桌面客户端侧
#
# 对应 gdk_geo_admin 的 plan Task E。三件事必须**成套**，缺一件就会串味：
#   ① GDK_DATA_BASE_URL            数据面端点（remote_service.rs 编译期烘焙）
#   ② GDK_CONTENT_PUBLIC_KEY       该端点的内容签名公钥（与 ① 同属一套环境）
#   ③ --config tauri.dev.conf.json updater 端点 + 窗口标题/productName 的 DEV 标识
#
# 🔴 为什么是编译期注入而不是运行期开关：客户端是**分发出去**的产物，
#    运行期可改端点 == 用户的包能被重定向到任意服务器。所以这里没有任何
#    运行期覆盖入口（不读 env、不读配置文件、不提供 UI 开关）。
#
# 🔴 关于 https 与证书（实测结论，别踩）：客户端的 reqwest 用 `webpki-roots`
#    （Cargo.toml），**只信 Mozilla 公信根、不读系统信任库** → mkcert / 自签证书
#    的本机 https 端点它根本不认。所以：
#      · dev 的 `https://geo-api-dev.gaodekuai.com` 是**形状合法但不可达**的占位
#        （后台的 release-latest.schema.json 强制 url 为 ^https://）；
#      · 客户端的远程同步分支用 wiremock 离线覆盖（tests/remote_service.rs），
#        不依赖真端点；
#      · 真机联调需要 https 时，临时用 hosts + mkcert **手工**做，不进仓库、不进构建。
#
# 用法：
#   GDK_CONTENT_PUBLIC_KEY="RWS…" bash scripts/build-dev.sh
#   # 可选：GDK_DATA_BASE_URL=… 覆盖端点；GDK_PROD_CONTENT_PUBLIC_KEY=… 开启成对性自检
# ============================================================================
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

: "${GDK_CONTENT_PUBLIC_KEY:?🔴 必须显式传入非生产环境的内容签名公钥（与 GDK_DATA_BASE_URL 成套）}"
export GDK_DATA_BASE_URL="${GDK_DATA_BASE_URL:-https://geo-api-dev.gaodekuai.com/client/v1}"
export GDK_CONTENT_PUBLIC_KEY
# 生产公钥：登记后才能做"端点↔公钥"成对性自检（未登记则自检降级为 unknown，如实上报）
export GDK_PROD_CONTENT_PUBLIC_KEY="${GDK_PROD_CONTENT_PUBLIC_KEY:-}"

echo "[build-dev] 数据面端点　：$GDK_DATA_BASE_URL"
echo "[build-dev] 内容公钥　　：${GDK_CONTENT_PUBLIC_KEY:0:12}…（指纹 $(printf '%s' "$GDK_CONTENT_PUBLIC_KEY" | shasum -a 256 | cut -c1-16)）"
echo "[build-dev] 生产公钥登记：${GDK_PROD_CONTENT_PUBLIC_KEY:+已登记}${GDK_PROD_CONTENT_PUBLIC_KEY:-未登记（成对性自检降级为 unknown）}"

# 🔴 生产端点不得被注入到非生产构建里（否则 ① 就失去意义）
case "$GDK_DATA_BASE_URL" in
  *geo_api.gaodekuai.com*)
    echo "🔴 拒绝：GDK_DATA_BASE_URL 指向**生产**数据面。生产构建请用 pnpm tauri build（不注入任何 GDK_*）。" >&2
    exit 2 ;;
esac

cd "$ROOT/apps/desktop"
pnpm tauri build --config src-tauri/tauri.dev.conf.json

# ---------- 构建后自检：注入是否真的生效 ----------
# 🔴 不能反过来断言"产物里 0 处生产域名"：PROD_BASE_URL 常量**必须**留在二进制里，
#    它是成对性自检的比对基准（endpoint_key_pairing 要用它判 host）。
#    所以这里做的是**正向**断言：注入的端点确实进了产物。
echo "[build-dev] 构建后自检"
BIN="$(find "$ROOT/apps/desktop/src-tauri/target/release/bundle" -type f \( -name '搞钱GEO-dev' -o -name '*.app' \) 2>/dev/null | head -1 || true)"
TARGET_BIN="${BIN:-$ROOT/apps/desktop/src-tauri/target/release/geo-desktop}"
if [[ -e "$TARGET_BIN" ]]; then
  if strings "$TARGET_BIN" 2>/dev/null | grep -q "geo-api-dev.gaodekuai.com"; then
    echo "  ✅ 产物内含注入的 dev 端点（编译期绑定生效）"
  else
    echo "  ⚠️  产物内没找到 dev 端点字符串 —— 请确认构建确实带上了 GDK_DATA_BASE_URL"
  fi
else
  echo "  ⏭  未找到可执行产物，跳过 strings 自检（$TARGET_BIN）"
fi
echo "[build-dev] 🔴 本产物是**非生产**构建：不得上传到生产 /releases/，不得进正式发布渠道。"
