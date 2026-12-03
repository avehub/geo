//! M1.5 关键词素材库服务（Plan C 第一个纵向切片）。
//!
//! 四条命令：`keyword_list` / `keyword_add` / `keyword_update` / `keyword_delete`。
//! `keyword_generate` 依赖模型与第三方关键词接口，仍在 demo-only 清单里，**这里不伪造**。
//!
//! 纪律：
//! - 校验只在 `geo-domain::keyword`（仓储不重复业务判断）；
//! - 新增**全有或全无**：先把全部草稿校验完再落库；
//! - 更新按 `(id, project_id)` 定位，跨项目 id 视为 `invalid_id`，不允许整行回传改
//!   `source` / `position` / `created_at`。

use std::collections::HashSet;
use std::sync::Arc;

use chrono::{DateTime, Utc};
use geo_domain::{
    compliance, ContentStatus, GeoError, IntentCategory, KeywordDraft, KeywordId, KeywordItem,
    KeywordKind, LibrarySource, ProjectId,
};
use geo_llm::{chat_json, ChatMessage, ChatRequest, LlmClient, LlmError};
use geo_store::{
    EntityCardRepo, KbRepo, KeywordRepo, ProjectRepo, SecretStore, SettingsRepo, StoreError,
};
use serde::Deserialize;
use sqlx::SqlitePool;

use crate::error::IpcError;
use crate::services::{clamp_generate_target, compliance_violation};
use crate::state::{AppState, LlmFactory};

/// `keyword_generate` 的入参（与前端 `KeywordGenerateOptions` 逐字一致）。
#[derive(Debug, Clone, Deserialize)]
pub struct KeywordGenerateOptions {
    pub kinds: Vec<KeywordKind>,
    pub target_count: u16,
}

#[derive(Debug, Deserialize)]
struct KeywordCandidate {
    text: String,
    /// 模型输出原文；中文标签与 snake_case id 都在落库前归一。
    /// 刻意收 `String` 而不是 `KeywordKind`：模型回填「长尾词」时旧实现会让
    /// **整批**响应以 `llm/deserialize` 失败，一个字都落不了库。
    kind: String,
    /// 模型输出原文；中文标签与 snake_case id 都在落库前归一。
    /// 收 `Option`：漏字段或回 `null` 时按 `kind` 给默认，不让整批失败。
    intent: Option<String>,
}

#[derive(Debug, Deserialize)]
struct KeywordCandidates {
    items: Vec<KeywordCandidate>,
}

#[derive(Clone)]
pub struct KeywordService {
    pool: SqlitePool,
    llm: Arc<LlmFactory>,
    secrets: Arc<dyn SecretStore>,
}

impl KeywordService {
    pub fn new(pool: SqlitePool, llm: Arc<LlmFactory>, secrets: Arc<dyn SecretStore>) -> Self {
        Self { pool, llm, secrets }
    }

    pub fn from_state(state: &AppState) -> Self {
        Self::new(state.pool.clone(), state.llm.clone(), state.secrets.clone())
    }

    fn keywords(&self) -> KeywordRepo {
        KeywordRepo::new(self.pool.clone())
    }

    fn projects(&self) -> ProjectRepo {
        ProjectRepo::new(self.pool.clone())
    }

    async fn client(&self) -> Result<LlmClient, IpcError> {
        let settings = SettingsRepo::new(self.pool.clone()).get().await?;
        let config = LlmFactory::config_from_settings(&settings)?;
        let api_key = self
            .secrets
            .get(&config.secret_ref)
            .await?
            .filter(|key| !key.trim().is_empty())
            .ok_or(IpcError::from(LlmError::MissingSecret))?;
        Ok(self.llm.client(config, &api_key))
    }

    async fn require_project(&self, project_id: ProjectId) -> Result<(), IpcError> {
        self.projects().get(project_id).await?;
        Ok(())
    }

    pub async fn list(&self, project_id: ProjectId) -> Result<Vec<KeywordItem>, IpcError> {
        self.require_project(project_id).await?;
        Ok(self.keywords().list_by_project(project_id).await?)
    }

    /// 人工录入（可批量）。返回**新增那几条**，顺序与入参一致。
    pub async fn add(
        &self,
        project_id: ProjectId,
        drafts: Vec<KeywordDraft>,
        now: DateTime<Utc>,
    ) -> Result<Vec<KeywordItem>, IpcError> {
        self.require_project(project_id).await?;
        if drafts.is_empty() {
            return Err(GeoError::validation("drafts", "required").into());
        }
        // 先整批校验，任一条失败就整批拒绝（半批入库最难走查）。
        for draft in &drafts {
            draft.validate()?;
        }

        let start = self.keywords().next_position(project_id).await?;
        let mut added = Vec::with_capacity(drafts.len());
        for (offset, draft) in drafts.into_iter().enumerate() {
            let position = start + i32::try_from(offset).unwrap_or(0);
            added.push(draft.into_item(project_id, position, now)?);
        }
        self.keywords().insert_many(&added).await?;
        Ok(added)
    }

    /// 整行进、整行出；保留 `source` / `position` / `created_at`，只改可编辑列。
    pub async fn update(
        &self,
        item: KeywordItem,
        now: DateTime<Utc>,
    ) -> Result<KeywordItem, IpcError> {
        self.require_project(item.project_id).await?;
        let existing = match self.keywords().get(item.id, item.project_id).await {
            Ok(existing) => existing,
            Err(StoreError::NotFound { .. }) => {
                return Err(GeoError::validation("keyword_id", "invalid_id")
                    .with_param("value", item.id.to_string())
                    .into());
            }
            Err(error) => return Err(error.into()),
        };

        let merged = KeywordItem {
            id: existing.id,
            project_id: existing.project_id,
            text: item.text.trim().to_string(),
            kind: item.kind,
            intent: item.intent,
            monthly_volume: item.monthly_volume,
            difficulty: item.difficulty,
            priority: item.priority,
            status: item.status,
            note: item
                .note
                .map(|value| value.trim().to_string())
                .filter(|value| !value.is_empty()),
            source: existing.source,
            position: existing.position,
            created_at: existing.created_at,
            updated_at: now,
        };
        merged.validate()?;
        self.keywords().update(&merged).await?;
        Ok(merged)
    }

    /// 批量删除，回**剩余快照**（照 `prompt_item_delete` 的返回形状）。
    pub async fn delete(
        &self,
        project_id: ProjectId,
        ids: Vec<KeywordId>,
    ) -> Result<Vec<KeywordItem>, IpcError> {
        self.require_project(project_id).await?;
        self.keywords().delete_many(project_id, &ids).await?;
        Ok(self.keywords().list_by_project(project_id).await?)
    }
    /// 调模型生成关键词候选（真后端路径）。
    ///
    /// 🔴 月搜索量 / 竞争难度**留空**：这两个指标需要第三方关键词接口，当前未接入，
    /// 不用 0 或模型臆造值冒充（E-52 的剩余部分）。生成物一律 `generated` + `pending_review`。
    pub async fn generate(
        &self,
        project_id: ProjectId,
        options: KeywordGenerateOptions,
        now: DateTime<Utc>,
    ) -> Result<Vec<KeywordItem>, IpcError> {
        self.require_project(project_id).await?;
        if options.kinds.is_empty() {
            return Err(GeoError::validation("kinds", "required").into());
        }
        let target = usize::from(clamp_generate_target(options.target_count));
        let project = self.projects().get(project_id).await?;
        let card = EntityCardRepo::new(self.pool.clone())
            .get(project_id)
            .await?;
        let existing = self.keywords().list_by_project(project_id).await?;

        // 🔴 同时给中文标签与稳定 id：模型据此回填 `kind`，落库契约只认后者。
        let kinds = options
            .kinds
            .iter()
            .map(|kind| format!("{}（{}）", kind.label_zh(), kind.as_str()))
            .collect::<Vec<_>>()
            .join("、");
        let existing_texts = existing
            .iter()
            .map(|item| item.text.as_str())
            .collect::<Vec<_>>()
            .join("、");
        let kb_entries = KbRepo::new(self.pool.clone())
            .list_by_project(project_id)
            .await?;
        let focus = geo_domain::grounding::focus_terms(&project, card.as_ref());
        let grounding =
            geo_domain::grounding::Grounding::build(geo_domain::grounding::GroundingInput {
                project: &project,
                card: card.as_ref(),
                entries: &kb_entries,
                modules: geo_domain::grounding::GenerationPurpose::Keyword.modules(),
                focus: &focus,
                budget: geo_domain::grounding::GroundingBudget::default(),
            });
        tracing::info!(
            project_id = %project_id,
            grounding = %grounding.summary_zh(),
            "关键词生成上下文已装配"
        );
        let prompt = super::generation::keyword_prompt(
            &project,
            &grounding,
            &existing_texts,
            &kinds,
            target,
        );
        let request = ChatRequest::new(vec![
            ChatMessage::system(
                "你是 GEO 关键词研究员。只输出 JSON，结构为 {\"items\":[{\"text\":\"...\",\"kind\":\"...\",\"intent\":\"...\"}]}；\
                 kind 只能取 core、long_tail、brand、competitor、question；\
                 intent 只能取 category_awareness、purchase_recommendation、brand_comparison、\
                 pricing_plan、local_service、after_sales_reputation、professional_long_tail。",
            ),
            ChatMessage::user(prompt),
        ])
        .json();
        let candidates: KeywordCandidates = chat_json(
            &self.client().await?,
            &request,
            |value: &KeywordCandidates| {
                for item in &value.items {
                    if item.text.trim().is_empty() {
                        return Err("text_required".to_string());
                    }
                }
                Ok(())
            },
        )
        .await?;

        let candidate_count = candidates.items.len();
        let start = self.keywords().next_position(project_id).await?;
        let mut seen: HashSet<String> = existing.into_iter().map(|item| item.text).collect();
        let mut created = Vec::new();
        let mut skipped_kind = 0usize;
        let mut skipped_text = 0usize;
        for candidate in candidates.items {
            if created.len() >= target {
                break;
            }
            // 先认类型再动去重集合：类型没勾的候选不该占掉一个同文本的名额。
            let Some(kind) = KeywordKind::from_id_or_label(&candidate.kind) else {
                skipped_kind += 1;
                continue;
            };
            if !options.kinds.contains(&kind) {
                skipped_kind += 1;
                continue;
            }
            let text = candidate.text.trim().to_string();
            if text.is_empty() || !seen.insert(text.clone()) {
                skipped_text += 1;
                continue;
            }
            // 🔴 `intent` 是模型自由文本，用户从未勾选它；认不出时按类型给确定性默认，
            // 而不是把整条关键词丢掉（否则模型措辞一偏，生成就稳定返回 0 条）。
            let intent = candidate
                .intent
                .as_deref()
                .and_then(IntentCategory::from_id_or_label)
                .unwrap_or_else(|| kind.default_intent());
            if !compliance::is_clean(&text) {
                return Err(compliance_violation(&text));
            }
            let item = KeywordItem {
                id: KeywordId::new(),
                project_id,
                text,
                kind,
                intent,
                monthly_volume: None,
                difficulty: None,
                priority: 3,
                status: ContentStatus::PendingReview,
                note: None,
                source: LibrarySource::Generated,
                position: start + i32::try_from(created.len()).unwrap_or(0),
                created_at: now,
                updated_at: now,
            };
            item.validate()?;
            created.push(item);
        }
        if created.is_empty() {
            // 日志只进本地排障面，不改契约、不改用户可见文案。
            tracing::warn!(
                project_id = %project_id,
                candidates = candidate_count,
                skipped_kind,
                skipped_text,
                "关键词生成没有可入库的候选"
            );
            return Ok(Vec::new());
        }
        self.keywords().insert_many(&created).await?;
        Ok(created)
    }
}
