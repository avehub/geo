//! dev 构建专用的「本机加密文件」密钥后端。
//!
//! 背景与裁定见 `docs/superpowers/specs/2026-12-18-startup-credential-access-design.md` §8：
//! macOS 开发构建下，钥匙串条目的 ACL / partition 绑定「创建它那次构建」的身份，
//! 重编后第一次解密必弹「输入登录密码」；而这台开发机的系统授权框在远程会话里
//! 无法交互（点不动、CLI 会话拿不到 UI），固定 Developer ID 签名也走不通。
//! 因此 **只对 debug 构建** 改用 0600 文件，release / 生产仍然走系统钥匙串。
//!
//! 这里钉住的是行为契约，不是实现细节：读写删、跨实例持久化、权限、损坏文件不吞数据、
//! 后端选择规则（debug 默认文件、release 默认钥匙串、环境变量可覆盖）。

use std::path::Path;

use geo_store::{resolve_secret_backend, DevFileSecretStore, SecretBackend, SecretStore};

fn store(dir: &Path) -> DevFileSecretStore {
    DevFileSecretStore::new(dir.join("dev-secrets.json"))
}

#[tokio::test]
async fn set_get_exists_delete_roundtrip() {
    let dir = tempfile::tempdir().expect("tempdir");
    let secrets = store(dir.path());

    assert_eq!(secrets.get("keyring://llm/deepseek").await.unwrap(), None);
    assert!(!secrets.exists("keyring://llm/deepseek").await.unwrap());

    secrets
        .set("keyring://llm/deepseek", "sk-dev-value")
        .await
        .unwrap();
    assert_eq!(
        secrets.get("keyring://llm/deepseek").await.unwrap(),
        Some("sk-dev-value".to_string())
    );
    assert!(secrets.exists("keyring://llm/deepseek").await.unwrap());

    secrets.delete("keyring://llm/deepseek").await.unwrap();
    assert_eq!(secrets.get("keyring://llm/deepseek").await.unwrap(), None);
    assert!(!secrets.exists("keyring://llm/deepseek").await.unwrap());

    // 删不存在的条目是幂等的：调用方在「先删后写」路径里会重试。
    secrets.delete("keyring://llm/deepseek").await.unwrap();
}

#[tokio::test]
async fn values_survive_a_new_store_instance() {
    let dir = tempfile::tempdir().expect("tempdir");

    {
        let first = store(dir.path());
        first
            .set("keyring://llm/deepseek", "persisted")
            .await
            .unwrap();
    }

    let second = store(dir.path());
    assert_eq!(
        second.get("keyring://llm/deepseek").await.unwrap(),
        Some("persisted".to_string())
    );
}

#[tokio::test]
async fn cached_is_empty_until_read_or_written() {
    let dir = tempfile::tempdir().expect("tempdir");
    let secrets = store(dir.path());

    assert_eq!(secrets.cached("keyring://llm/deepseek"), None);

    secrets.set("keyring://llm/deepseek", "hot").await.unwrap();
    assert_eq!(secrets.cached("keyring://llm/deepseek"), Some("hot".into()));

    let cold = store(dir.path());
    assert_eq!(cold.cached("keyring://llm/deepseek"), None);
    cold.get("keyring://llm/deepseek").await.unwrap();
    assert_eq!(cold.cached("keyring://llm/deepseek"), Some("hot".into()));

    cold.delete("keyring://llm/deepseek").await.unwrap();
    assert_eq!(cold.cached("keyring://llm/deepseek"), None);
}

#[cfg(unix)]
#[tokio::test]
async fn file_is_0600_and_directory_is_0700() {
    use std::os::unix::fs::PermissionsExt;

    let dir = tempfile::tempdir().expect("tempdir");
    let nested = dir.path().join("nested");
    let secrets = DevFileSecretStore::new(nested.join("dev-secrets.json"));
    secrets.set("keyring://llm/deepseek", "x").await.unwrap();

    let file_mode = std::fs::metadata(nested.join("dev-secrets.json"))
        .expect("file")
        .permissions()
        .mode()
        & 0o777;
    assert_eq!(file_mode, 0o600, "密钥文件必须只有本用户可读写");

    let dir_mode = std::fs::metadata(&nested)
        .expect("dir")
        .permissions()
        .mode()
        & 0o777;
    assert_eq!(dir_mode, 0o700, "密钥目录必须只有本用户可进入");
}

#[tokio::test]
async fn corrupt_file_is_reported_and_left_untouched() {
    let dir = tempfile::tempdir().expect("tempdir");
    let path = dir.path().join("dev-secrets.json");
    std::fs::write(&path, b"not json at all").expect("seed corrupt file");

    let secrets = store(dir.path());
    assert!(
        secrets.get("keyring://llm/deepseek").await.is_err(),
        "损坏的文件必须报错，而不是当成空表覆盖掉用户的 Key"
    );

    let after = std::fs::read(&path).expect("read back");
    assert_eq!(after, b"not json at all", "读取失败不得改写文件");
}

#[test]
fn backend_defaults_and_overrides() {
    // debug 默认文件；release 默认系统钥匙串（生产红线不变）。
    assert_eq!(resolve_secret_backend(true, None), SecretBackend::DevFile);
    assert_eq!(resolve_secret_backend(false, None), SecretBackend::Keychain);

    // 显式覆盖双向可用，大小写与空白无害。
    assert_eq!(
        resolve_secret_backend(true, Some("keychain")),
        SecretBackend::Keychain
    );
    assert_eq!(
        resolve_secret_backend(false, Some(" FILE ")),
        SecretBackend::DevFile
    );

    // 认不出的取值回落默认，不因为环境变量写错就让应用起不来。
    assert_eq!(
        resolve_secret_backend(true, Some("bogus")),
        SecretBackend::DevFile
    );
    assert_eq!(
        resolve_secret_backend(false, Some("")),
        SecretBackend::Keychain
    );
}
