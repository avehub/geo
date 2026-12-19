//! 密钥存储：系统钥匙串实现 + 测试/无头环境用的内存实现。
//!
//! 红线（见 `AGENTS.md`）：**API Key 永不入库、永不入日志、永不进错误信息**。
//! 数据库里只存 [`secret_ref`] 生成的引用串（形如 `keyring://llm/deepseek`），
//! 值只活在系统钥匙串与进程内存里。
//!
//! 所有从 keyring 冒出来的错误都会经 [`redact`] 兜一遍，确保即便上游
//! 把参数拼进消息，也不会把密钥带出来。

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::error::StoreError;

/// 默认钥匙串 service 名，与应用 `identifier` 保持一致。
pub const DEFAULT_SERVICE: &str = "com.gaodekuai.geo";

/// 开发构建专用 service：避免 `tauri dev` 的 Key 与生产条目混在一起。
///
/// ad-hoc 签名每次重编都会让 cdhash 变化，开发机仍可能在**首次冷读**时弹一次
/// 系统授权框；但把条目录在独立 service 下，至少不会污染生产钥匙串，也便于
/// 单独清理 `com.gaodekuai.geo.dev` 的旧条目。
pub const DEV_SERVICE: &str = "com.gaodekuai.geo.dev";

/// 解析实际使用的 service：显式 `GEO_KEYCHAIN_SERVICE` 优先；
/// 否则 debug 构建用 [`DEV_SERVICE`]，release 用 [`DEFAULT_SERVICE`]。
fn resolve_service_name(debug: bool, override_value: Option<&str>) -> String {
    if let Some(value) = override_value
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        return value.to_string();
    }
    if debug {
        DEV_SERVICE.to_string()
    } else {
        DEFAULT_SERVICE.to_string()
    }
}

/// 当前进程应使用的钥匙串 service。
pub fn default_service_name() -> String {
    let override_value = std::env::var("GEO_KEYCHAIN_SERVICE").ok();
    resolve_service_name(cfg!(debug_assertions), override_value.as_deref())
}

/// `secret_ref` 的 scheme。
const REF_SCHEME: &str = "keyring://";

/// 密钥存取抽象。生产用 [`KeyringSecretStore`]，测试与 CI 用 [`MemorySecretStore`]。
#[async_trait::async_trait]
pub trait SecretStore: Send + Sync {
    async fn set(&self, key: &str, value: &str) -> Result<(), StoreError>;
    /// 取值。实现可以带**进程内缓存**，命中时不得触发系统钥匙串的解密路径。
    ///
    /// macOS 开发构建（`tauri dev` 的 ad-hoc 签名）下，条目 ACL 绑定创建它的那次构建，
    /// 每次解密都会弹「允许访问钥匙串」的系统授权框；而采集重跑与轮次执行会连着读
    /// 1~3 个位，等于反复弹框、还会因授权框卡住回 `keychain_busy`。
    /// [`KeyringSecretStore`] 因此缓存成功读到 / 写入的值：缓存生命周期 = **进程**，
    /// `set` 覆盖、`delete` 移除，未命中才走真正的解密路径（可能弹框、可能 busy）。
    ///
    /// 只想知道「配没配」请用 [`SecretStore::exists`]：它只读元数据、不解密、不弹框。
    async fn get(&self, key: &str) -> Result<Option<String>, StoreError>;
    /// 只读**进程内缓存**，不做任何钥匙串 IO、不解密、不弹系统授权框。
    ///
    /// 后台任务（文章排期、站长数据每日拉取、采集中断续跑）必须用这个方法：
    /// 冷启动缓存为空时返回 `None`，调用方按「稍后再试」处理，而不是去解密。
    /// 用户主动动作才允许走 [`SecretStore::get`]。
    fn cached(&self, key: &str) -> Option<String> {
        let _ = key;
        None
    }

    /// 只判断「有没有」，**不解密**。
    ///
    /// 设置页的 `secret_status` 只需要这个答案；`get` 会走系统钥匙串的解密路径，
    /// 在 macOS 上，如果条目的 ACL 里没有当前构建的代码签名（`tauri dev` 的
    /// ad-hoc 签名每次重编 cdhash 都会变），这一步会弹「允许访问钥匙串」的授权框。
    /// 因此它必须是独立方法，不允许用 `get(...).is_some()` 顶替。
    async fn exists(&self, key: &str) -> Result<bool, StoreError>;
    async fn delete(&self, key: &str) -> Result<(), StoreError>;
}

/// 拼出库里存的引用串：`keyring://{kind}/{provider}`。
pub fn secret_ref(kind: &str, provider: &str) -> String {
    format!("{REF_SCHEME}{kind}/{provider}")
}

/// 反解引用串。格式非法（缺 scheme、缺段、段为空、多段）一律返回 `None`。
pub fn parse_secret_ref(raw: &str) -> Option<(String, String)> {
    let rest = raw.strip_prefix(REF_SCHEME)?;
    let (kind, provider) = rest.split_once('/')?;
    if kind.is_empty() || provider.is_empty() || provider.contains('/') {
        return None;
    }
    Some((kind.to_string(), provider.to_string()))
}

/// 把密钥值从任意消息里抹掉，防止上游错误拼接把 Key 带进日志。
fn redact(message: &str, secret: &str) -> String {
    if secret.is_empty() {
        return message.to_string();
    }
    message.replace(secret, "***")
}

// ---------------------------------------------------------------------------
// 内存实现（测试 / CI / 无桌面会话）
// ---------------------------------------------------------------------------

/// 进程内密钥存储。`Clone` 后共享同一份数据，可当作多个组件访问同一钥匙串来测。
#[derive(Debug, Clone, Default)]
pub struct MemorySecretStore {
    inner: Arc<Mutex<HashMap<String, String>>>,
    /// `get`（解密）次数：只给测试断言「这条路径不该解密」用，不影响取值语义。
    gets: Arc<AtomicUsize>,
}

impl MemorySecretStore {
    pub fn new() -> Self {
        Self::default()
    }

    /// 共享同一份数据的句柄。
    pub fn handle(&self) -> Self {
        self.clone()
    }

    pub fn len(&self) -> usize {
        self.inner.lock().map(|map| map.len()).unwrap_or(0)
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// 迄今走过多少次 `get`。真实钥匙串上每次未命中缓存都是一次解密（可能弹授权框），
    /// 后台 / 状态查询路径应当保持这个计数不变。
    pub fn get_calls(&self) -> usize {
        self.gets.load(Ordering::SeqCst)
    }

    fn lock(&self) -> Result<std::sync::MutexGuard<'_, HashMap<String, String>>, StoreError> {
        self.inner
            .lock()
            // `Secret` 的原文会成为 `config/invalid` 的 `value` 直送前端，因此装的是
            // **数据**（ASCII 记号）而不是文案；中文散文只能由前端词典渲染（AGENTS 规则 7）
            .map_err(|_| StoreError::secret("lock_poisoned"))
    }
}

#[async_trait::async_trait]
impl SecretStore for MemorySecretStore {
    async fn set(&self, key: &str, value: &str) -> Result<(), StoreError> {
        self.lock()?.insert(key.to_string(), value.to_string());
        Ok(())
    }

    fn cached(&self, key: &str) -> Option<String> {
        self.inner.lock().ok()?.get(key).cloned()
    }

    async fn get(&self, key: &str) -> Result<Option<String>, StoreError> {
        self.gets.fetch_add(1, Ordering::SeqCst);
        Ok(self.lock()?.get(key).cloned())
    }

    async fn exists(&self, key: &str) -> Result<bool, StoreError> {
        Ok(self.lock()?.contains_key(key))
    }

    async fn delete(&self, key: &str) -> Result<(), StoreError> {
        self.lock()?.remove(key);
        Ok(())
    }
}

// ---------------------------------------------------------------------------
// dev 构建的「本机加密文件」后端
// ---------------------------------------------------------------------------

/// 密钥后端选择。
///
/// - [`SecretBackend::Keychain`]：系统钥匙串（release / 生产的唯一选择）。
/// - [`SecretBackend::DevFile`]：**仅 debug 构建**使用的 0600 本机文件。
///
/// 为什么需要它：macOS 开发构建是 ad-hoc 签名，钥匙串条目的 ACL / partition 绑定
/// 「创建它那次构建」的身份，重编后第一次解密必弹「输入登录密码」；如果开发机的
/// 系统授权框本身不可交互（远程会话 / 私钥 ACL 拒绝），连固定 Developer ID 签名
/// 都救不回来。详见 `docs/superpowers/specs/2026-12-18-startup-credential-access-design.md` §8。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SecretBackend {
    Keychain,
    DevFile,
}

/// 按「是否 debug 构建 + `GEO_SECRET_BACKEND` 覆盖」决定后端。
///
/// 认不出的取值回落默认：环境变量写错不该让应用起不来。
pub fn resolve_secret_backend(debug: bool, override_value: Option<&str>) -> SecretBackend {
    match override_value
        .map(str::trim)
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("file") => SecretBackend::DevFile,
        Some("keychain") => SecretBackend::Keychain,
        _ if debug => SecretBackend::DevFile,
        _ => SecretBackend::Keychain,
    }
}

/// 应用使用的密钥存储：debug 默认文件、release 默认钥匙串。
pub fn default_secret_store() -> Arc<dyn SecretStore> {
    let override_value = std::env::var("GEO_SECRET_BACKEND").ok();
    let backend = resolve_secret_backend(cfg!(debug_assertions), override_value.as_deref());
    // 只打后端名与文件路径：排障时一眼看出「到底用了哪个存储」，且不涉及任何密钥值。
    match backend {
        SecretBackend::DevFile => {
            let store = DevFileSecretStore::from_env();
            tracing::info!(backend = "dev_file", path = %store.path().display(), "密钥后端已选定");
            Arc::new(store)
        }
        SecretBackend::Keychain => {
            tracing::info!(backend = "keychain", "密钥后端已选定");
            Arc::new(KeyringSecretStore::with_default_service())
        }
    }
}

/// 覆盖密钥文件路径的环境变量（测试与排障用）。
const DEV_SECRETS_FILE_ENV: &str = "GEO_DEV_SECRETS_FILE";
/// 默认相对路径：`$XDG_CONFIG_HOME`（缺省 `~/.config`）下。
const DEV_SECRETS_RELATIVE: &str = "gdk-geo/dev-secrets.json";

/// **仅开发构建**使用的本机文件密钥存储（0600 JSON）。
///
/// 红线与取舍（产品负责人 2026-12-19 裁定，规格 §8）：这是对 AGENTS 规则 3
/// 「API Key 只存系统钥匙串」的**唯一例外**，只作用于 debug 构建；release 构建
/// 由 [`default_secret_store`] 固定走钥匙串，不存在任何运行期开关能让生产包落盘。
///
/// 语义与钥匙串实现保持一致：`cached()` 只读进程内缓存、`get` 未命中才读文件、
/// `set` 成功即热缓存、`delete` 失效缓存。文件读取失败（损坏 / 不可读）一律报错，
/// 绝不当成空表覆盖——否则一次写盘就把用户的 Key 抹了。
#[derive(Clone)]
pub struct DevFileSecretStore {
    path: std::path::PathBuf,
    state: Arc<Mutex<DevFileState>>,
}

#[derive(Default)]
struct DevFileState {
    /// 已加载的文件内容；`None` = 还没读过。
    loaded: Option<HashMap<String, String>>,
    /// 进程内热缓存（与钥匙串实现的 `SecretCache` 同语义）。
    cache: HashMap<String, String>,
}

impl std::fmt::Debug for DevFileSecretStore {
    /// 刻意只打印路径：`{:?}` 不得把密钥值带进日志。
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("DevFileSecretStore")
            .field("path", &self.path)
            .finish()
    }
}

impl DevFileSecretStore {
    pub fn new(path: impl Into<std::path::PathBuf>) -> Self {
        Self {
            path: path.into(),
            state: Arc::new(Mutex::new(DevFileState::default())),
        }
    }

    /// `GEO_DEV_SECRETS_FILE` → `$XDG_CONFIG_HOME/gdk-geo/dev-secrets.json`
    /// → `~/.config/gdk-geo/dev-secrets.json` → 临时目录（无 HOME 的极端环境）。
    pub fn from_env() -> Self {
        Self::new(Self::default_path())
    }

    pub fn default_path() -> std::path::PathBuf {
        if let Some(value) = std::env::var_os(DEV_SECRETS_FILE_ENV) {
            if !value.is_empty() {
                return std::path::PathBuf::from(value);
            }
        }
        if let Some(value) = std::env::var_os("XDG_CONFIG_HOME") {
            if !value.is_empty() {
                return std::path::PathBuf::from(value).join(DEV_SECRETS_RELATIVE);
            }
        }
        if let Some(home) = std::env::var_os("HOME") {
            return std::path::PathBuf::from(home)
                .join(".config")
                .join(DEV_SECRETS_RELATIVE);
        }
        std::env::temp_dir().join(DEV_SECRETS_RELATIVE)
    }

    pub fn path(&self) -> &std::path::Path {
        &self.path
    }

    fn lock(&self) -> Result<std::sync::MutexGuard<'_, DevFileState>, StoreError> {
        self.state
            .lock()
            .map_err(|_| StoreError::secret("lock_poisoned"))
    }

    fn load(state: &mut DevFileState, path: &std::path::Path) -> Result<(), StoreError> {
        if state.loaded.is_some() {
            return Ok(());
        }
        let map = match std::fs::read(path) {
            Ok(bytes) if bytes.is_empty() => HashMap::new(),
            Ok(bytes) => serde_json::from_slice::<HashMap<String, String>>(&bytes)
                .map_err(|_| StoreError::secret("dev_secrets_corrupt"))?,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => HashMap::new(),
            Err(_) => return Err(StoreError::secret("dev_secrets_unreadable")),
        };
        state.loaded = Some(map);
        Ok(())
    }

    fn persist(path: &std::path::Path, map: &HashMap<String, String>) -> Result<(), StoreError> {
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                let existed = parent.exists();
                std::fs::create_dir_all(parent)
                    .map_err(|_| StoreError::secret("dev_secrets_write"))?;
                #[cfg(unix)]
                if !existed {
                    use std::os::unix::fs::PermissionsExt;
                    let _ =
                        std::fs::set_permissions(parent, std::fs::Permissions::from_mode(0o700));
                }
            }
        }
        let bytes =
            serde_json::to_vec_pretty(map).map_err(|_| StoreError::secret("dev_secrets_encode"))?;
        let tmp = path.with_extension("json.tmp");
        write_private(&tmp, &bytes)?;
        std::fs::rename(&tmp, path).map_err(|_| StoreError::secret("dev_secrets_write"))
    }
}

/// 以 0600 写入（不存在则创建，存在则截断）。
fn write_private(path: &std::path::Path, bytes: &[u8]) -> Result<(), StoreError> {
    use std::io::Write;

    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options
        .open(path)
        .map_err(|_| StoreError::secret("dev_secrets_write"))?;
    file.write_all(bytes)
        .and_then(|()| file.sync_all())
        .map_err(|_| StoreError::secret("dev_secrets_write"))
}

#[async_trait::async_trait]
impl SecretStore for DevFileSecretStore {
    async fn set(&self, key: &str, value: &str) -> Result<(), StoreError> {
        let mut state = self.lock()?;
        Self::load(&mut state, &self.path)?;
        let mut next = state.loaded.clone().unwrap_or_default();
        next.insert(key.to_string(), value.to_string());
        // 先落盘再提交内存：写失败时内存与文件不分叉，缓存也不会热起来。
        Self::persist(&self.path, &next)?;
        state.loaded = Some(next);
        state.cache.insert(key.to_string(), value.to_string());
        Ok(())
    }

    fn cached(&self, key: &str) -> Option<String> {
        self.state.lock().ok()?.cache.get(key).cloned()
    }

    async fn get(&self, key: &str) -> Result<Option<String>, StoreError> {
        let mut state = self.lock()?;
        Self::load(&mut state, &self.path)?;
        let value = state.loaded.as_ref().and_then(|map| map.get(key)).cloned();
        if let Some(value) = &value {
            state.cache.insert(key.to_string(), value.clone());
        }
        Ok(value)
    }

    async fn exists(&self, key: &str) -> Result<bool, StoreError> {
        let mut state = self.lock()?;
        Self::load(&mut state, &self.path)?;
        Ok(state
            .loaded
            .as_ref()
            .is_some_and(|map| map.contains_key(key)))
    }

    async fn delete(&self, key: &str) -> Result<(), StoreError> {
        let mut state = self.lock()?;
        Self::load(&mut state, &self.path)?;
        let mut next = state.loaded.clone().unwrap_or_default();
        if next.remove(key).is_some() {
            Self::persist(&self.path, &next)?;
            state.loaded = Some(next);
        }
        state.cache.remove(key);
        Ok(())
    }
}

// ---------------------------------------------------------------------------
// 系统钥匙串实现
// ---------------------------------------------------------------------------

/// 密钥的进程内热缓存。
///
/// 只活在内存里：不入库、不落盘、不入日志（AGENTS 规则 3）。`Debug` 刻意只打印键名，
/// 免得 `{:?}` 把值带进日志。锁中毒时一律按「没有这条缓存」处理——最坏结果只是多走
/// 一次钥匙串，绝不因为缓存本身让取值失败。
#[derive(Clone, Default)]
struct SecretCache {
    inner: Arc<Mutex<HashMap<String, String>>>,
}

impl SecretCache {
    fn get(&self, key: &str) -> Option<String> {
        self.inner.lock().ok()?.get(key).cloned()
    }

    fn insert(&self, key: &str, value: &str) {
        if let Ok(mut map) = self.inner.lock() {
            map.insert(key.to_string(), value.to_string());
        }
    }

    fn remove(&self, key: &str) {
        if let Ok(mut map) = self.inner.lock() {
            map.remove(key);
        }
    }

    /// 只给测试断言「冷启动是空的」用；生产路径不需要条数。
    #[cfg(test)]
    fn len(&self) -> usize {
        self.inner.lock().map(|map| map.len()).unwrap_or(0)
    }
}

impl std::fmt::Debug for SecretCache {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let mut keys: Vec<String> = self
            .inner
            .lock()
            .map(|map| map.keys().cloned().collect())
            .unwrap_or_default();
        keys.sort_unstable();
        f.debug_struct("SecretCache")
            .field("cached_keys", &keys)
            .finish()
    }
}

/// 系统钥匙串（macOS Keychain / Windows Credential Manager）。
///
/// keyring 的调用是阻塞的，统一跑在带超时的独立线程上（见 [`run_keychain_job`]），
/// 避免拖住 Tauri 的 async 运行时，也避免系统授权框卡死时把 IPC 一起挂住。
///
/// **进程内热缓存**（`SecretCache` 字段）：macOS 开发构建下每次解密都会弹系统授权框，
/// 而采集重跑（`collection_task_retry`）与轮次执行经 `collection_service::secret_for_provider`
/// 一次要读 1~3 个位，等于反复弹框。因此 `get` 命中缓存即返回，完全不碰钥匙串；
/// `set` 成功的当下就回填（保存 Key 之后重跑零弹框），`delete` 成功后移除。
/// 缓存生命周期 = **进程**：不入库、不落盘、不入日志，`Clone` 出来的句柄共享同一份，
/// 进程重启回落到钥匙串冷读；缓存只记「确实读到 / 确实写入」的值，`None` 与错误不回填。
#[derive(Debug, Clone)]
pub struct KeyringSecretStore {
    service: String,
    /// 进程内热缓存，见类型文档；命中时 `get` 不进 [`Self::ensure_build_unchanged`]、
    /// 不占 `busy` 闸门、不起线程。
    cache: SecretCache,
    /// macOS 开发构建：进程启动时的可执行文件指纹。
    ///
    /// ad-hoc 签名（`tauri dev`）下，钥匙串条目的 ACL 与 partition 都绑定到
    /// **创建它的那次构建**的 cdhash。若二进制在进程运行期间被重编替换，钥匙串
    /// 看到的“当前应用”就会自相矛盾：ACL 记录磁盘上的新构建，partition 记录
    /// 内存里的旧构建，两边都读不出，只能弹系统授权框（macOS 26.5 上还会卡死）。
    /// 因此先把启动时的文件状态钉住：一旦变化就快速失败，让用户重启后再保存。
    #[cfg(all(target_os = "macos", debug_assertions))]
    exe: Option<ExeStamp>,
    /// 串行化钥匙串调用：上一次调用若卡在系统授权框上超时，后台线程仍在跑，
    /// 后续调用必须立刻回 `keychain_busy`，不能继续堆线程、继续弹框。
    busy: Arc<AtomicBool>,
}

impl KeyringSecretStore {
    pub fn new(service: impl Into<String>) -> Self {
        Self {
            service: service.into(),
            cache: SecretCache::default(),
            #[cfg(all(target_os = "macos", debug_assertions))]
            exe: ExeStamp::capture(),
            busy: Arc::new(AtomicBool::new(false)),
        }
    }

    /// 钥匙串操作前的构建体检。
    ///
    /// 只有 macOS 开发构建需要：生产构建用稳定签名，条目的 ACL 不会随重编失效；
    /// 其它平台没有这套 ACL/partition 机制。
    #[cfg(all(target_os = "macos", debug_assertions))]
    fn ensure_build_unchanged(&self) -> Result<(), StoreError> {
        match &self.exe {
            Some(stamp) if stamp.changed() => Err(StoreError::secret("binary_replaced")),
            _ => Ok(()),
        }
    }

    #[cfg(not(all(target_os = "macos", debug_assertions)))]
    fn ensure_build_unchanged(&self) -> Result<(), StoreError> {
        Ok(())
    }

    /// 用应用默认 service 名构造（debug 构建自动落到 [`DEV_SERVICE`]）。
    pub fn with_default_service() -> Self {
        Self::new(default_service_name())
    }

    pub fn service(&self) -> &str {
        &self.service
    }
}

impl Default for KeyringSecretStore {
    fn default() -> Self {
        Self::with_default_service()
    }
}

fn build_entry(service: &str, key: &str, secret: &str) -> Result<keyring::Entry, StoreError> {
    keyring::Entry::new(service, key)
        .map_err(|error| StoreError::secret(redact(&error.to_string(), secret)))
}

/// 钥匙串调用的兜底时限。
///
/// 正常读写是毫秒级；超时基本只有一个原因：系统授权框没有返回。
/// macOS 26.5 上已观察到“输完密码点允许后卡在 securityd 的 decrypt”，
/// 不设时限会让整个 IPC 永远挂着。
const KEYCHAIN_TIMEOUT: Duration = Duration::from_secs(10);

/// 进入钥匙串调用的独占闸门；Drop 时松开。
///
/// 放在**后台线程**里而不是 async 调用方：调用方超时返回后，线程可能还卡在
/// securityd 上，这时闸门必须保持关闭，阻止后续调用再堆一个线程。
struct KeychainGate {
    busy: Arc<AtomicBool>,
}

impl KeychainGate {
    /// 非阻塞入口：拿不到闸门立刻回 `keychain_busy`。用于 `exists` 这类只读元数据、
    /// 不该排在系统授权框后面的调用。
    fn enter(busy: &Arc<AtomicBool>) -> Result<Self, StoreError> {
        busy.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .map(|_| Self { busy: busy.clone() })
            .map_err(|_| StoreError::secret("keychain_busy"))
    }

    /// 等待入口：前一个钥匙串调用结束后再进入。等待上限与钥匙串调用本身一致；
    /// 超时仍回 `keychain_busy`，提醒前端这一次没有拿到。
    async fn enter_wait(busy: &Arc<AtomicBool>) -> Result<Self, StoreError> {
        let deadline = tokio::time::Instant::now() + KEYCHAIN_TIMEOUT;
        loop {
            match Self::enter(busy) {
                Ok(gate) => return Ok(gate),
                Err(_) if tokio::time::Instant::now() >= deadline => {
                    return Err(StoreError::secret("keychain_busy"));
                }
                Err(_) => tokio::time::sleep(Duration::from_millis(25)).await,
            }
        }
    }
}

impl Drop for KeychainGate {
    fn drop(&mut self) {
        self.busy.store(false, Ordering::SeqCst);
    }
}

async fn run_keychain_job<T, F>(busy: Arc<AtomicBool>, job: F) -> Result<T, StoreError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, StoreError> + Send + 'static,
{
    run_keychain_job_with(KEYCHAIN_TIMEOUT, busy, job).await
}

async fn run_keychain_job_with<T, F>(
    timeout: Duration,
    busy: Arc<AtomicBool>,
    job: F,
) -> Result<T, StoreError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, StoreError> + Send + 'static,
{
    let gate = KeychainGate::enter(&busy)?;
    run_keychain_job_after_gate(timeout, gate, job).await
}

/// 等前一个钥匙串调用结束再进入。`get` / `set` / `delete` 用它；
/// 同一个进程里的并发读取因此只会真正解密一次，后来者拿到闸门后会先命中缓存。
async fn run_keychain_job_waiting<T, F>(busy: Arc<AtomicBool>, job: F) -> Result<T, StoreError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, StoreError> + Send + 'static,
{
    let gate = KeychainGate::enter_wait(&busy).await?;
    run_keychain_job_after_gate(KEYCHAIN_TIMEOUT, gate, job).await
}

async fn run_keychain_job_after_gate<T, F>(
    timeout: Duration,
    gate: KeychainGate,
    job: F,
) -> Result<T, StoreError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, StoreError> + Send + 'static,
{
    // 用独立的 OS 线程而不是 `spawn_blocking`：Security.framework 的调用一旦卡在
    // 系统授权框上就无法取消，而 Tokio 的 blocking pool 在 runtime 关闭时会等它，
    // 测试/退出路径会被一起拖住。独立线程超时后直接放弃即可，进程退出不等待。
    let (tx, rx) = tokio::sync::oneshot::channel();
    let spawned = std::thread::Builder::new()
        .name("keychain-io".to_string())
        .spawn(move || {
            let _gate = gate;
            let _ = tx.send(job());
        });
    if spawned.is_err() {
        // 闭包随失败一起 drop，`_gate` 已在上面构造，松开闸门。
        return Err(StoreError::secret("keychain_thread_unavailable"));
    }

    match tokio::time::timeout(timeout, rx).await {
        Ok(Ok(result)) => result,
        Ok(Err(_)) => Err(StoreError::secret("keychain_thread_closed")),
        // 只保证调用方（Tauri IPC）能按时返回，不把界面一起拖死。
        // 用户关掉系统授权框后，后台线程会自行结束并松开闸门。
        Err(_) => Err(StoreError::secret("keychain_timeout")),
    }
}

/// 进程启动时的可执行文件指纹，用来识别“运行期间二进制被重编替换”。
#[cfg(all(target_os = "macos", debug_assertions))]
#[derive(Debug, Clone)]
struct ExeStamp {
    path: std::path::PathBuf,
    len: u64,
    modified: Option<std::time::SystemTime>,
    inode: u64,
}

#[cfg(all(target_os = "macos", debug_assertions))]
impl ExeStamp {
    fn capture() -> Option<Self> {
        let path = std::env::current_exe().ok()?;
        // `current_exe` 可能是符号链接；用真实路径取元数据，避免链接本身不变造成误判。
        let path = std::fs::canonicalize(&path).unwrap_or(path);
        Self::of(&path)
    }

    fn of(path: &std::path::Path) -> Option<Self> {
        use std::os::unix::fs::MetadataExt;
        let meta = std::fs::metadata(path).ok()?;
        Some(Self {
            path: path.to_path_buf(),
            len: meta.len(),
            modified: meta.modified().ok(),
            inode: meta.ino(),
        })
    }

    fn changed(&self) -> bool {
        match Self::of(&self.path) {
            Some(now) => {
                now.len != self.len || now.modified != self.modified || now.inode != self.inode
            }
            // 文件消失/不可读同样视为已变化：继续读钥匙串只会弹授权框。
            None => true,
        }
    }
}

/// 只查属性、不取 data。
///
/// macOS 的 legacy Keychain 把「解密」当作需要 ACL 授权的动作：条目存在、但当前
/// 二进制不在它的可信应用列表里时，`SecKeychainFindGenericPassword` 会弹系统授权框。
/// `SecItemCopyMatching` + `kSecReturnAttributes` 只读元数据，不触发那条路径——
/// 这也是 `security find-generic-password`（不带 `-g`）能列出属性却不问密码的原因。
#[cfg(target_os = "macos")]
fn entry_exists(service: &str, key: &str) -> Result<bool, StoreError> {
    use security_framework::item::{ItemClass, ItemSearchOptions};
    use security_framework::os::macos::keychain::{SecKeychain, SecPreferencesDomain};

    /// `errSecItemNotFound`：没找到不是错误，就是「未配置」。
    const ERR_SEC_ITEM_NOT_FOUND: i32 = -25300;

    // keyring 的 apple store 默认用 login keychain（`MacKeychainDomain::User`），
    // 这里显式限定同一个 keychain，避免读到同名但不同库的条目。
    let keychain = SecKeychain::default_for_domain(SecPreferencesDomain::User)
        .map_err(|error| StoreError::secret(error.to_string()))?;

    let mut search = ItemSearchOptions::new();
    search
        .keychains(&[keychain])
        .class(ItemClass::generic_password())
        .service(service)
        .account(key)
        .load_attributes(true)
        .load_data(false)
        .limit(1);

    match search.search() {
        Ok(items) => Ok(!items.is_empty()),
        Err(error) if error.code() == ERR_SEC_ITEM_NOT_FOUND => Ok(false),
        Err(error) => Err(StoreError::secret(error.to_string())),
    }
}

#[async_trait::async_trait]
impl SecretStore for KeyringSecretStore {
    fn cached(&self, key: &str) -> Option<String> {
        self.cache.get(key)
    }

    async fn set(&self, key: &str, value: &str) -> Result<(), StoreError> {
        self.ensure_build_unchanged()?;
        let service = self.service.clone();
        let (cache_key, cache_value) = (key.to_string(), value.to_string());
        let key = key.to_string();
        let value = value.to_string();
        let outcome = run_keychain_job_waiting(self.busy.clone(), move || {
            // 先删后建：条目的 ACL 绑定创建它的构建（ad-hoc 签名下是 cdhash）。
            // 原地 `set_password` 只改数据、不刷新 ACL，旧构建留下的条目会在
            // 下一次读取时弹授权框。删除是幂等的，也不会解密旧值。
            let stale = build_entry(&service, &key, &value)?;
            match stale.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => {}
                Err(error) => {
                    return Err(StoreError::secret(redact(&error.to_string(), &value)));
                }
            }
            let fresh = build_entry(&service, &key, &value)?;
            fresh
                .set_password(&value)
                .map_err(|error| StoreError::secret(redact(&error.to_string(), &value)))
        })
        .await;

        // 写进钥匙串成功就顺手热缓存：用户保存 Key 的当下就把这次授权用掉，
        // 之后重跑采集 / 轮次执行直接命中内存，零弹框。失败不缓存。
        if outcome.is_ok() {
            self.cache.insert(&cache_key, &cache_value);
        }
        outcome
    }

    async fn get(&self, key: &str) -> Result<Option<String>, StoreError> {
        // 命中即返回：不体检构建、不占 `busy` 闸门、不起后台线程，因此 macOS 开发构建下
        // 也不会再弹系统授权框——这正是重跑采集 / 轮次执行不该反复触发的东西。
        if let Some(value) = self.cache.get(key) {
            return Ok(Some(value));
        }

        self.ensure_build_unchanged()?;
        let service = self.service.clone();
        let cache_key = key.to_string();
        let key = key.to_string();
        let gate = KeychainGate::enter_wait(&self.busy).await?;
        // 等闸门期间，前一个调用可能已经把值读进缓存；再查一次，避免第二个系统授权框。
        if let Some(value) = self.cache.get(&cache_key) {
            return Ok(Some(value));
        }
        let outcome = run_keychain_job_after_gate(KEYCHAIN_TIMEOUT, gate, move || {
            let entry = build_entry(&service, &key, "")?;
            match entry.get_password() {
                Ok(value) => Ok(Some(value)),
                // 没存过不是错误，交给上层显示「未配置」。
                Err(keyring::Error::NoEntry) => Ok(None),
                Err(error) => Err(StoreError::secret(error.to_string())),
            }
        })
        .await;

        // 只回填「确实读到的值」：`None`（未配置）与 `Err`（busy / timeout / 构建被替换）
        // 都不是事实，缓存进去会把瞬时故障固化成「没配」，之后保存了 Key 也读不到。
        if let Ok(Some(value)) = &outcome {
            self.cache.insert(&cache_key, value);
        }
        outcome
    }

    async fn exists(&self, key: &str) -> Result<bool, StoreError> {
        self.ensure_build_unchanged()?;
        let service = self.service.clone();
        let key = key.to_string();
        run_keychain_job(self.busy.clone(), move || {
            #[cfg(target_os = "macos")]
            {
                entry_exists(&service, &key)
            }
            // Windows 的凭据管理器没有「读取即弹授权框」这一层，沿用普通读取即可。
            #[cfg(not(target_os = "macos"))]
            {
                let entry = build_entry(&service, &key, "")?;
                match entry.get_password() {
                    Ok(_) => Ok(true),
                    Err(keyring::Error::NoEntry) => Ok(false),
                    Err(error) => Err(StoreError::secret(error.to_string())),
                }
            }
        })
        .await
    }

    async fn delete(&self, key: &str) -> Result<(), StoreError> {
        self.ensure_build_unchanged()?;
        let service = self.service.clone();
        let cache_key = key.to_string();
        let key = key.to_string();
        let outcome = run_keychain_job_waiting(self.busy.clone(), move || {
            let entry = build_entry(&service, &key, "")?;
            match entry.delete_credential() {
                Ok(()) => Ok(()),
                // 幂等：本来就没有也算删除成功。
                Err(keyring::Error::NoEntry) => Ok(()),
                Err(error) => Err(StoreError::secret(error.to_string())),
            }
        })
        .await;

        // 删除成功即失效缓存，避免「钥匙串里已经没了、进程内还能读到旧值」。
        if outcome.is_ok() {
            self.cache.remove(&cache_key);
        }
        outcome
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn memory_store_set_get_delete() {
        let store = MemorySecretStore::default();
        assert_eq!(store.get("llm/deepseek").await.unwrap(), None);

        store.set("llm/deepseek", "sk-abc").await.unwrap();
        assert_eq!(
            store.get("llm/deepseek").await.unwrap().as_deref(),
            Some("sk-abc")
        );

        store.set("llm/deepseek", "sk-def").await.unwrap();
        assert_eq!(
            store.get("llm/deepseek").await.unwrap().as_deref(),
            Some("sk-def")
        );

        store.delete("llm/deepseek").await.unwrap();
        assert_eq!(store.get("llm/deepseek").await.unwrap(), None);
    }

    #[tokio::test]
    async fn deleting_unset_key_is_ok() {
        let store = MemorySecretStore::default();
        store.delete("llm/never-set").await.unwrap();
    }

    /// 设置页只需要「配没配」，不该为了看一眼状态去解密（macOS legacy Keychain
    /// 的解密路径在开发构建上会弹 ACL 授权框，见 `SettingsService::secret_status`）。
    #[tokio::test]
    async fn memory_store_exists_tracks_presence() {
        let store = MemorySecretStore::default();
        assert!(!store.exists("llm/deepseek").await.unwrap());

        store.set("llm/deepseek", "sk-abc").await.unwrap();
        assert!(store.exists("llm/deepseek").await.unwrap());

        store.delete("llm/deepseek").await.unwrap();
        assert!(!store.exists("llm/deepseek").await.unwrap());
    }

    #[tokio::test]
    async fn memory_store_is_shared_across_clones() {
        let store = MemorySecretStore::default();
        let handle = store.handle();
        handle.set("llm/moonshot", "sk-m").await.unwrap();
        assert_eq!(
            store.get("llm/moonshot").await.unwrap().as_deref(),
            Some("sk-m")
        );
    }

    /// 后台任务只允许读「进程内已经解密过」的值：`cached()` 命中即返回，
    /// 未命中也不得走钥匙串。内存实现没有解密成本，但同样要如实反映缓存语义。
    #[tokio::test]
    async fn memory_store_cached_tracks_cache_without_io() {
        let store = MemorySecretStore::default();
        assert_eq!(store.cached("llm/deepseek"), None);

        store.set("llm/deepseek", "sk-abc").await.unwrap();
        assert_eq!(store.cached("llm/deepseek").as_deref(), Some("sk-abc"));

        store.delete("llm/deepseek").await.unwrap();
        assert_eq!(store.cached("llm/deepseek"), None);
    }

    #[test]
    fn keyring_store_cached_reads_only_the_in_process_cache() {
        let store = KeyringSecretStore::new("com.gaodekuai.geo.test.cache.readonly");
        assert_eq!(store.cached("llm/deepseek"), None);

        store.cache.insert("llm/deepseek", "sk-cached");
        assert_eq!(store.cached("llm/deepseek").as_deref(), Some("sk-cached"));
    }

    #[test]
    fn secret_ref_shape_is_stable() {
        assert_eq!(secret_ref("llm", "deepseek"), "keyring://llm/deepseek");
        assert_eq!(secret_ref("llm", "moonshot"), "keyring://llm/moonshot");
    }

    #[test]
    fn service_name_isolates_debug_builds_and_honors_override() {
        assert_eq!(resolve_service_name(true, None), DEV_SERVICE);
        assert_eq!(resolve_service_name(false, None), DEFAULT_SERVICE);
        assert_eq!(
            resolve_service_name(true, Some("  com.example.custom  ")),
            "com.example.custom"
        );
        assert_eq!(
            resolve_service_name(true, Some("   ")),
            DEV_SERVICE,
            "空白覆盖值不得把 service 变成空串"
        );
    }

    #[test]
    fn parse_secret_ref_roundtrips() {
        assert_eq!(
            parse_secret_ref("keyring://llm/deepseek"),
            Some(("llm".to_string(), "deepseek".to_string()))
        );
        assert_eq!(parse_secret_ref("keyring://llm/"), None);
        assert_eq!(parse_secret_ref("keyring://llm"), None);
        assert_eq!(parse_secret_ref("https://llm/deepseek"), None);
        assert_eq!(parse_secret_ref(""), None);
    }

    #[test]
    fn secret_errors_never_leak_the_value() {
        let secret = "sk-super-secret-value";
        // 模拟上游把密钥拼进错误消息：`redact` 必须把它抹掉再落进 StoreError
        let upstream = format!("写入钥匙串失败：{secret}");
        let error = StoreError::secret(redact(&upstream, secret));
        assert_eq!(error.code(), "config/invalid");
        assert!(!error.to_string().contains(secret));
        assert!(error.to_string().contains("***"), "应留下脱敏占位符");
    }

    #[test]
    fn redact_keeps_message_intact_when_secret_absent() {
        assert_eq!(redact("钥匙串不可用", "sk-nope"), "钥匙串不可用");
        assert_eq!(redact("任何消息", ""), "任何消息", "空密钥不得触发全量替换");
    }

    #[tokio::test]
    async fn keychain_job_timeout_is_reported_as_secret_error() {
        let started = std::time::Instant::now();
        let busy = Arc::new(AtomicBool::new(false));
        let error = run_keychain_job_with(Duration::from_millis(20), busy, || {
            std::thread::sleep(Duration::from_millis(200));
            Ok::<(), StoreError>(())
        })
        .await
        .unwrap_err();

        assert!(
            started.elapsed() < Duration::from_millis(150),
            "超时必须先于阻塞任务返回"
        );
        assert_eq!(error.params()["reason"], "secret_unavailable");
        assert_eq!(error.params()["value"], "keychain_timeout");
    }

    #[tokio::test]
    async fn keychain_job_returns_fast_result() {
        let busy = Arc::new(AtomicBool::new(false));
        let value = run_keychain_job_with(Duration::from_secs(5), busy, || Ok::<_, StoreError>(7))
            .await
            .unwrap();
        assert_eq!(value, 7);
    }

    #[tokio::test]
    async fn a_stuck_keychain_job_blocks_new_jobs_until_it_finishes() {
        let busy = Arc::new(AtomicBool::new(false));
        let first_busy = busy.clone();
        let first = tokio::spawn(async move {
            run_keychain_job_with(Duration::from_secs(5), first_busy, || {
                std::thread::sleep(Duration::from_millis(300));
                Ok::<(), StoreError>(())
            })
            .await
        });

        // 等第一单真正占住闸门，再发第二单。
        tokio::time::sleep(Duration::from_millis(50)).await;
        let error =
            run_keychain_job_with(Duration::from_secs(5), busy, || Ok::<(), StoreError>(()))
                .await
                .unwrap_err();
        assert_eq!(error.params()["reason"], "secret_unavailable");
        assert_eq!(error.params()["value"], "keychain_busy");

        first.await.unwrap().unwrap();
    }

    /// 并发等待：第二个调用不在第一个调用进行时直接失败，而是排队；
    /// 第一个结束后它才拿到闸门。这样不会堆出第二个系统授权框。
    #[tokio::test]
    async fn keychain_gate_waiters_run_after_the_first_job_finishes() {
        let busy = Arc::new(AtomicBool::new(false));
        let first_busy = busy.clone();
        let first = tokio::spawn(async move {
            run_keychain_job_with(Duration::from_secs(5), first_busy, || {
                std::thread::sleep(Duration::from_millis(200));
                Ok::<(), StoreError>(())
            })
            .await
        });

        tokio::time::sleep(Duration::from_millis(50)).await;
        let started = std::time::Instant::now();
        run_keychain_job_waiting(busy, || Ok::<(), StoreError>(()))
            .await
            .unwrap();
        assert!(
            started.elapsed() >= Duration::from_millis(100),
            "第二个调用必须等第一个结束，而不是立刻返回 busy"
        );
        first.await.unwrap().unwrap();
    }

    /// 等闸门期间前一个调用可能已经回填缓存；拿到闸门后必须再查一次，
    /// 命中就直接返回，不能再走解密路径。
    #[tokio::test]
    async fn waiting_get_rechecks_cache_before_decrypting() {
        let store = KeyringSecretStore::new("com.gaodekuai.geo.test.cache.wait");
        store.busy.store(true, Ordering::SeqCst);
        let cache = store.cache.clone();
        let busy = store.busy.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(50)).await;
            cache.insert("llm/wait", "sk-wait");
            busy.store(false, Ordering::SeqCst);
        });

        let started = std::time::Instant::now();
        assert_eq!(
            store.get("llm/wait").await.unwrap().as_deref(),
            Some("sk-wait")
        );
        assert!(
            started.elapsed() >= Duration::from_millis(30),
            "应先等闸门，再命中缓存"
        );
        assert!(
            !store.busy.load(Ordering::SeqCst),
            "命中缓存后闸门应已由等待者正常释放"
        );
    }

    // -----------------------------------------------------------------------
    // 进程内热缓存：消除「重跑采集 / 轮次执行反复触发 macOS 钥匙串授权框」
    // -----------------------------------------------------------------------

    /// 缓存命中必须彻底短路钥匙串：闸门被一个卡住的调用占着（模拟系统授权框
    /// 没返回），命中路径仍要立刻给出原值——不体检构建、不占闸门、不起线程。
    #[tokio::test]
    async fn cached_secret_short_circuits_the_keychain() {
        let store = KeyringSecretStore::new("com.gaodekuai.geo.test.cache");
        store.busy.store(true, Ordering::SeqCst);
        store.cache.insert("llm/deepseek", "sk-cached");

        let started = std::time::Instant::now();
        assert_eq!(
            store.get("llm/deepseek").await.unwrap().as_deref(),
            Some("sk-cached")
        );
        assert!(
            started.elapsed() < Duration::from_millis(200),
            "命中不得去等钥匙串"
        );
        assert!(
            store.busy.load(Ordering::SeqCst),
            "命中不得进闸门（更不得把它松开）"
        );
    }

    /// 未命中时保持既有行为：闸门被占就立刻回 `keychain_busy`，不堆线程、不再弹框。
    #[tokio::test]
    async fn cache_miss_while_keychain_busy_still_reports_busy() {
        let store = KeyringSecretStore::new("com.gaodekuai.geo.test.cache");
        store.busy.store(true, Ordering::SeqCst);

        let error = store.get("llm/never-cached").await.unwrap_err();
        assert_eq!(error.params()["reason"], "secret_unavailable");
        assert_eq!(error.params()["value"], "keychain_busy");
    }

    /// 缓存生命周期 = 进程；`Clone` 出来的句柄共享同一份（与 `MemorySecretStore`
    /// 的 `handle()` 语义一致），`delete` 后必须失效。
    #[test]
    fn cache_is_shared_across_clones_and_forget_removes_the_key() {
        let store = KeyringSecretStore::new("com.gaodekuai.geo.test.cache");
        let handle = store.clone();
        store.cache.insert("llm/moonshot", "sk-m");

        assert_eq!(handle.cache.get("llm/moonshot").as_deref(), Some("sk-m"));

        handle.cache.remove("llm/moonshot");
        assert_eq!(store.cache.get("llm/moonshot"), None);
    }

    /// 新建的 store 缓存必须是空的：冷启动第一读仍走钥匙串，读到后才回填。
    #[test]
    fn fresh_store_starts_with_an_empty_cache() {
        assert_eq!(
            KeyringSecretStore::default().cache.get("llm/deepseek"),
            None
        );
        assert_eq!(
            KeyringSecretStore::new("com.gaodekuai.geo.test.cache")
                .cache
                .len(),
            0
        );
    }

    /// 规则 3：密钥值永不入日志。`{:?}` 是最常见的泄漏口，缓存里的值不得出现在
    /// store 或缓存自身的 Debug 输出里（键名可以留，便于排查）。
    #[test]
    fn cache_debug_output_never_contains_the_secret() {
        let store = KeyringSecretStore::new("com.gaodekuai.geo.test.cache");
        store.cache.insert("llm/deepseek", "sk-super-secret-value");

        let cache_debug = format!("{:?}", store.cache);
        let store_debug = format!("{store:?}");
        assert!(
            !cache_debug.contains("sk-super-secret-value"),
            "缓存 Debug 泄漏了密钥：{cache_debug}"
        );
        assert!(
            !store_debug.contains("sk-super-secret-value"),
            "store Debug 泄漏了密钥：{store_debug}"
        );
        assert!(cache_debug.contains("llm/deepseek"), "{cache_debug}");
    }

    #[cfg(all(target_os = "macos", debug_assertions))]
    #[test]
    fn exe_stamp_detects_replacement() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("geo-desktop");
        std::fs::write(&path, b"build-a").unwrap();
        let stamp = ExeStamp::of(&path).expect("stamp");
        assert!(!stamp.changed());

        std::fs::write(&path, b"build-b-larger").unwrap();
        assert!(stamp.changed(), "二进制被替换后必须被识别");
    }

    #[cfg(all(target_os = "macos", debug_assertions))]
    #[tokio::test]
    async fn stale_binary_is_rejected_before_touching_the_keychain() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("geo-desktop");
        std::fs::write(&path, b"build-a").unwrap();
        let stamp = ExeStamp::of(&path).unwrap();
        std::fs::write(&path, b"build-b-larger").unwrap();

        let store = KeyringSecretStore {
            service: "com.gaodekuai.geo.test.stale".to_string(),
            cache: SecretCache::default(),
            exe: Some(stamp),
            busy: Arc::new(AtomicBool::new(false)),
        };
        let error = store.set("llm/probe", "sk-probe").await.unwrap_err();
        assert_eq!(error.params()["reason"], "secret_unavailable");
        assert_eq!(error.params()["value"], "binary_replaced");
        assert!(!error.to_string().contains("sk-probe"));
    }

    #[tokio::test]
    async fn keyring_store_reports_unavailable_as_secret_error_not_panic() {
        // CI/无桌面会话下钥匙串可能不可用：必须返回 `StoreError::Secret`，不能 panic。
        let store = KeyringSecretStore::new("com.gaodekuai.geo.test");
        let outcome = store.set("llm/probe", "sk-probe").await;
        match outcome {
            Ok(()) => {
                assert_eq!(
                    store.get("llm/probe").await.unwrap().as_deref(),
                    Some("sk-probe")
                );
                store.delete("llm/probe").await.unwrap();
            }
            Err(error) => {
                assert!(matches!(&error, StoreError::Secret(_)));
                assert!(
                    !error.to_string().contains("sk-probe"),
                    "错误信息不得回显密钥"
                );
            }
        }
    }
}
