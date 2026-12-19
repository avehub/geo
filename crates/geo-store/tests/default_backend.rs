//! 应用真实使用的后端选择：`default_secret_store()` 在 debug 构建必须落到 0600 文件。
//!
//! 这条守卫钉的是 `state.rs` 那一行接线——单测覆盖了 `DevFileSecretStore` 的行为、
//! 也覆盖了 `resolve_secret_backend` 的规则，但「AppState 拿到的到底是哪一个」只有
//! 走一遍 `default_secret_store()` 才能证明。测试进程本身就是 debug 构建
//! （`cfg!(debug_assertions)` 为真），与 `mise run dev` 编出来的桌面端同一条分支。

use geo_store::default_secret_store;

#[tokio::test]
async fn default_store_writes_to_dev_file_in_debug_builds() {
    let dir = tempfile::tempdir().expect("tempdir");
    let path = dir.path().join("dev-secrets.json");
    // 用环境变量把路径指到临时目录，避免碰到开发者真实的 ~/.config/gdk-geo/dev-secrets.json。
    std::env::set_var("GEO_DEV_SECRETS_FILE", &path);
    std::env::remove_var("GEO_SECRET_BACKEND");

    let store = default_secret_store();
    store
        .set("keyring://llm/deepseek", "wiring-probe")
        .await
        .expect("debug 构建应当能写文件后端");
    assert_eq!(
        store.get("keyring://llm/deepseek").await.unwrap(),
        Some("wiring-probe".to_string())
    );

    assert!(path.exists(), "debug 构建的默认后端必须落盘到 dev 文件");
    let raw = std::fs::read_to_string(&path).expect("read dev secrets");
    assert!(raw.contains("keyring://llm/deepseek"));

    std::env::remove_var("GEO_DEV_SECRETS_FILE");
}
