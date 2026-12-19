//! 本机数据面 live 联调（**默认 ignored**，CI 与离线测试不跑）。
//!
//! 与 `remote_service.rs`（wiremock 离线回放）互补：这条用**真实 Nginx + 真实 minisign 签名**
//! 跑一遍 `RemoteService::sync()`，验证"后台发布 → 客户端同步拿到"的整条链路。
//!
//! 用法（端点与公钥必须成对，见 scripts/build-dev.sh）：
//!
//! ```bash
//! GDK_LIVE_BASE_URL="http://127.0.0.1:9000/client/v1" \
//! GDK_LIVE_PUBLIC_KEY="$(sed -n 2p ~/.config/gdk-geo/dev-sign/test.pub)" \
//! GDK_LIVE_EXPECT_PACK="probe_follow_verify_20261218" \
//! cargo test -p geo-desktop --test remote_live_local -- --ignored --nocapture
//! ```
//!
//! 断言：① 同步 status=ok 且无失败项；② templates 被写入缓存；
//! ③ （若给了 `GDK_LIVE_EXPECT_PACK`）该 pack 出现在缓存的 index 里。
//! 🔴 不在仓库里写任何端点/环境字面量：端点与公钥都由调用方显式给出。

use geo_desktop_lib::services::RemoteService;
use geo_domain::remote::ItemKey;
use geo_store::open_in_memory;
use geo_store::repo::RemoteCacheRepo;

#[tokio::test(flavor = "multi_thread")]
#[ignore = "live local data plane; set GDK_LIVE_BASE_URL + GDK_LIVE_PUBLIC_KEY"]
async fn live_sync_picks_up_published_templates() {
    let base = std::env::var("GDK_LIVE_BASE_URL")
        .expect("必须显式给 GDK_LIVE_BASE_URL（如 http://127.0.0.1:9000/client/v1）");
    let key = std::env::var("GDK_LIVE_PUBLIC_KEY")
        .expect("必须显式给 GDK_LIVE_PUBLIC_KEY（与端点成对的 minisign 公钥）");
    let expect_pack = std::env::var("GDK_LIVE_EXPECT_PACK").ok();

    let pool = open_in_memory().await.expect("内存库");
    let svc = RemoteService::new(pool.clone(), base, key);

    let report = svc.sync().await.expect("sync 本身不应返回网络错误");
    println!("sync report: {report:#?}");

    assert_eq!(report.status, "ok", "同步未成功：{report:?}");
    assert!(report.failed.is_empty(), "有失败项：{report:?}");
    assert!(
        report.changed.iter().any(|k| k == "templates"),
        "templates 未出现在 changed 里：{report:?}"
    );

    let repo = RemoteCacheRepo::new(pool);
    let entry = repo
        .get(ItemKey::Templates)
        .await
        .expect("读缓存")
        .expect("templates 必须已缓存");
    println!(
        "cached templates: version={} source={:?} bytes={}",
        entry.version,
        entry.source,
        entry.body.len()
    );

    let index: serde_json::Value =
        serde_json::from_slice(&entry.body).expect("templates index 必须是 JSON");
    let packs = index["packs"].as_array().expect("index.packs 必须是数组");

    if let Some(code) = expect_pack {
        let hit = packs
            .iter()
            .find(|p| p["pack_code"].as_str() == Some(code.as_str()))
            .unwrap_or_else(|| panic!("缓存 index 里没有 pack_code={code}；实际：{packs:#?}"));
        println!("命中探针：{}", serde_json::to_string_pretty(hit).unwrap());
    }
}
