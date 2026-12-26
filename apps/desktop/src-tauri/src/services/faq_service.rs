//! M1.5 FAQ 素材库服务（Plan C 第二个纵向切片）。
//!
//! 五条命令：`faq_list` / `faq_add` / `faq_update` / `faq_delete` / `faq_generate`。
//! 生成走模型成文 + 广告法红线扫描（命中整批拒绝），产物一律 `generated` + `pending_review`。
//!
//! 生成任务书见 `docs/superpowers/specs/2026-11-19-generation-grounding-design.md` §7：
//! 缺依据的意图走 `skipped`，不写「资料现状 / 建议核验步骤」式占位答案；服务端再用
//! [`geo_domain::faq::is_gap_answer`] / [`geo_domain::faq::normalize_question`] /
//! [`geo_domain::faq::clean_category`] 兜底（Prompt 不保证 100%）。

use std::collections::HashSet;
use std::sync::Arc;

use chrono::{DateTime, Utc};
use geo_domain::{
    compliance, faq, ContentStatus, FaqDraft, FaqId, FaqItem, GeoError, IntentCategory,
    KeywordKind, LibrarySource, ProjectId,
};
use geo_llm::{chat_json, ChatMessage, ChatRequest, LlmClient, LlmError};
use geo_store::{
    EntityCardRepo, FaqRepo, KbRepo, KeywordRepo, ProjectRepo, SecretStore, SettingsRepo,
    StoreError,
};
use serde::Deserialize;
use sqlx::SqlitePool;

use crate::error::IpcError;
use crate::services::{clamp_generate_target, compliance_violation};
use crate::state::{AppState, LlmFactory};

/// `faq_generate` 的入参（与前端 `FaqGenerateOptions` 逐字一致）。
#[derive(Debug, Clone, Deserialize)]
pub struct FaqGenerateOptions {
    pub intents: Vec<IntentCategory>,
    pub target_count: u16,
}

#[derive(Debug, Deserialize)]
struct FaqCandidate {
    question: String,
    answer_markdown: String,
    #[serde(default)]
    category: Option<String>,
    /// 模型输出原文。提示词给的是中文标签，契约要的是 snake_case id，
    /// 两种写法都在落库前用 [`IntentCategory::from_id_or_label`] 归一。
    intent: String,
}

/// 模型回填的「缺依据意图」：某个意图没有可引用事实时写这里，不写占位答案。
#[derive(Debug, Deserialize)]
struct FaqSkipped {
    #[serde(default)]
    intent: String,
    #[serde(default)]
    missing: String,
}

#[derive(Debug, Deserialize)]
struct FaqCandidates {
    items: Vec<FaqCandidate>,
    /// 老响应 / 测试脚本里的 JSON 没有这个数组也能解析（缺省为空）。
    #[serde(default)]
    skipped: Vec<FaqSkipped>,
}

/// 提示词里最多列多少条已有问题（去重依据）；更早的条目靠服务端规范化去重兜底。
const EXISTING_QUESTIONS_IN_PROMPT: usize = 80;
/// 提示词里最多带多少条关键词库里的「问题词」作为参考问法。
const REFERENCE_QUESTIONS_MAX: usize = 20;

/// 已有问题压成一行一条；超出上限时注明还有多少条未列出。
fn format_existing_questions(questions: &[&str]) -> String {
    if questions.is_empty() {
        return "无".to_string();
    }
    let mut lines = questions
        .iter()
        .take(EXISTING_QUESTIONS_IN_PROMPT)
        .map(|question| format!("- {question}"))
        .collect::<Vec<_>>();
    if questions.len() > EXISTING_QUESTIONS_IN_PROMPT {
        lines.push(format!(
            "（另有 {} 条未列出）",
            questions.len() - EXISTING_QUESTIONS_IN_PROMPT
        ));
    }
    lines.join("\n")
}

/// 库里已有分类（去重、排序）用顿号拼接；没有就写「无」。
fn format_existing_categories(existing: &[FaqItem]) -> String {
    let mut categories = existing
        .iter()
        .filter_map(|item| item.category.as_deref())
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .collect::<Vec<_>>();
    categories.sort();
    categories.dedup();
    if categories.is_empty() {
        "无".to_string()
    } else {
        categories.join("、")
    }
}

#[derive(Clone)]
pub struct FaqService {
    pool: SqlitePool,
    llm: Arc<LlmFactory>,
    secrets: Arc<dyn SecretStore>,
}

impl FaqService {
    pub fn new(pool: SqlitePool, llm: Arc<LlmFactory>, secrets: Arc<dyn SecretStore>) -> Self {
        Self { pool, llm, secrets }
    }

    pub fn from_state(state: &AppState) -> Self {
        Self::new(state.pool.clone(), state.llm.clone(), state.secrets.clone())
    }

    fn faqs(&self) -> FaqRepo {
        FaqRepo::new(self.pool.clone())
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

    pub async fn list(&self, project_id: ProjectId) -> Result<Vec<FaqItem>, IpcError> {
        self.require_project(project_id).await?;
        Ok(self.faqs().list_by_project(project_id).await?)
    }

    /// 人工录入（可批量）。先整批校验，任一条失败就整批拒绝。
    pub async fn add(
        &self,
        project_id: ProjectId,
        drafts: Vec<FaqDraft>,
        now: DateTime<Utc>,
    ) -> Result<Vec<FaqItem>, IpcError> {
        self.require_project(project_id).await?;
        if drafts.is_empty() {
            return Err(GeoError::validation("drafts", "required").into());
        }
        for draft in &drafts {
            draft.validate()?;
        }

        let start = self.faqs().next_position(project_id).await?;
        let mut added = Vec::with_capacity(drafts.len());
        for (offset, draft) in drafts.into_iter().enumerate() {
            let position = start + i32::try_from(offset).unwrap_or(0);
            added.push(draft.into_item(project_id, position, now)?);
        }
        self.faqs().insert_many(&added).await?;
        Ok(added)
    }

    /// 整行进、整行出；保留 `source` / `position` / `created_at`。
    pub async fn update(&self, item: FaqItem, now: DateTime<Utc>) -> Result<FaqItem, IpcError> {
        self.require_project(item.project_id).await?;
        let existing = match self.faqs().get(item.id, item.project_id).await {
            Ok(existing) => existing,
            Err(StoreError::NotFound { .. }) => {
                return Err(GeoError::validation("faq_id", "invalid_id")
                    .with_param("value", item.id.to_string())
                    .into());
            }
            Err(error) => return Err(error.into()),
        };

        let merged = FaqItem {
            id: existing.id,
            project_id: existing.project_id,
            question: item.question.trim().to_string(),
            answer_markdown: item.answer_markdown.trim().to_string(),
            category: item
                .category
                .map(|value| value.trim().to_string())
                .filter(|value| !value.is_empty()),
            intent: item.intent,
            status: item.status,
            source: existing.source,
            position: existing.position,
            created_at: existing.created_at,
            updated_at: now,
        };
        merged.validate()?;
        self.faqs().update(&merged).await?;
        Ok(merged)
    }

    /// 批量删除，回剩余快照（幂等；允许删空）。
    pub async fn delete(
        &self,
        project_id: ProjectId,
        ids: Vec<FaqId>,
    ) -> Result<Vec<FaqItem>, IpcError> {
        self.require_project(project_id).await?;
        self.faqs().delete_many(project_id, &ids).await?;
        Ok(self.faqs().list_by_project(project_id).await?)
    }
    /// 调模型按意图成文（真后端路径），并在入库前跑广告法红线扫描。
    ///
    /// 生成物一律 `generated` + `pending_review`（规则 6）；命中红线词整批拒绝，
    /// 不做静默改写。问题与库里已有条目完全相同时跳过（等值判断）。
    pub async fn generate(
        &self,
        project_id: ProjectId,
        options: FaqGenerateOptions,
        now: DateTime<Utc>,
    ) -> Result<Vec<FaqItem>, IpcError> {
        self.require_project(project_id).await?;
        if options.intents.is_empty() {
            return Err(GeoError::validation("intents", "required").into());
        }
        let target = usize::from(clamp_generate_target(options.target_count));
        let project = self.projects().get(project_id).await?;
        let card = EntityCardRepo::new(self.pool.clone())
            .get(project_id)
            .await?;
        let existing = self.faqs().list_by_project(project_id).await?;
        // 关键词库里的「问题词」= 用户真实会问的角度，带进提示词当参考问法。
        let keywords = KeywordRepo::new(self.pool.clone())
            .list_by_project(project_id)
            .await?;
        let reference = keywords
            .iter()
            .filter(|keyword| keyword.kind == KeywordKind::Question)
            .map(|keyword| format!("- {}", keyword.text.trim()))
            .filter(|line| line.chars().count() > 2)
            .take(REFERENCE_QUESTIONS_MAX)
            .collect::<Vec<_>>()
            .join("\n");
        let existing_questions = format_existing_questions(
            &existing
                .iter()
                .map(|item| item.question.as_str())
                .collect::<Vec<_>>(),
        );
        let existing_categories = format_existing_categories(&existing);
        let kb_entries = KbRepo::new(self.pool.clone())
            .list_by_project(project_id)
            .await?;
        let focus = geo_domain::grounding::focus_terms(&project, card.as_ref());
        let grounding =
            geo_domain::grounding::Grounding::build(geo_domain::grounding::GroundingInput {
                project: &project,
                card: card.as_ref(),
                entries: &kb_entries,
                modules: geo_domain::grounding::GenerationPurpose::Faq.modules(),
                focus: &focus,
                budget: geo_domain::grounding::GroundingBudget::default(),
            });
        tracing::info!(
            project_id = %project_id,
            grounding = %grounding.summary_zh(),
            "FAQ 生成上下文已装配"
        );
        let prompt = super::generation::faq_prompt(
            &project,
            &grounding,
            &existing_questions,
            &existing_categories,
            &reference,
            &options.intents,
            target,
        );
        let request = ChatRequest::new(vec![
            ChatMessage::system(
                "你是 GEO 内容编辑。只输出 JSON，结构为 \
                 {\"items\":[{\"question\":\"...\",\"answer_markdown\":\"...\",\
                 \"category\":\"...\",\"intent\":\"...\"}],\
                 \"skipped\":[{\"intent\":\"...\",\"missing\":\"...\"}]}；intent 只能取 \
                 category_awareness、purchase_recommendation、brand_comparison、pricing_plan、\
                 local_service、after_sales_reputation、professional_long_tail。\
                 缺依据的意图写进 skipped，不要写成“资料现状 / 未提供 / 建议核验步骤”式占位答案。",
            ),
            ChatMessage::user(prompt),
        ])
        .json();
        let candidates: FaqCandidates =
            chat_json(&self.client().await?, &request, |value: &FaqCandidates| {
                for item in &value.items {
                    if item.question.trim().is_empty() {
                        return Err("question_required".to_string());
                    }
                    if item.answer_markdown.trim().is_empty() {
                        return Err("answer_required".to_string());
                    }
                }
                Ok(())
            })
            .await?;

        if !candidates.skipped.is_empty() {
            let summary = candidates
                .skipped
                .iter()
                .map(|item| format!("{}（{}）", item.intent.trim(), item.missing.trim()))
                .collect::<Vec<_>>()
                .join("、");
            tracing::info!(
                project_id = %project_id,
                skipped_count = candidates.skipped.len(),
                skipped = %summary.chars().take(200).collect::<String>(),
                "FAQ 生成跳过缺少依据的意图，未写入占位答案"
            );
        }

        let start = self.faqs().next_position(project_id).await?;
        // 去重按规范化 key（去标点 / 空白、统一大小写），不是逐字相等。
        let mut seen: HashSet<String> = existing
            .into_iter()
            .map(|item| faq::normalize_question(&item.question))
            .filter(|key| !key.is_empty())
            .collect();
        let mut created = Vec::new();
        for candidate in candidates.items {
            if created.len() >= target {
                break;
            }
            // 宽松解析模型回填的意图；解析不出或不在勾选范围内就丢这一条，
            // 不因单条跑偏让整批 `llm/deserialize` 失败（`target` 是上限，不是必须凑满）。
            let Some(intent) = IntentCategory::from_id_or_label(&candidate.intent) else {
                continue;
            };
            if !options.intents.contains(&intent) {
                continue;
            }
            let question = candidate.question.trim().to_string();
            let key = faq::normalize_question(&question);
            if key.is_empty() || !seen.insert(key) {
                continue;
            }
            let answer = candidate.answer_markdown.trim().to_string();
            // 「资料现状 / 建议核验步骤 / 请访问官网」式占位答案不能发布、也过不了人工审核：
            // 落库前丢弃（Prompt 已禁止，这里是服务端保险丝）。
            if faq::is_gap_answer(&answer) {
                tracing::info!(
                    project_id = %project_id,
                    intent = %intent.as_str(),
                    "FAQ 候选是资料缺口占位答案，已丢弃"
                );
                continue;
            }
            if !compliance::is_clean(&question) {
                return Err(compliance_violation(&question));
            }
            if !compliance::is_clean(&answer) {
                return Err(compliance_violation(&answer));
            }
            let item = FaqItem {
                id: FaqId::new(),
                project_id,
                question,
                answer_markdown: answer,
                // 模型常把意图标签照抄成 category；与意图同名视同没给。
                category: faq::clean_category(candidate.category.as_deref(), intent),
                intent,
                status: ContentStatus::PendingReview,
                source: LibrarySource::Generated,
                position: start + i32::try_from(created.len()).unwrap_or(0),
                created_at: now,
                updated_at: now,
            };
            item.validate()?;
            created.push(item);
        }
        if created.is_empty() {
            return Ok(Vec::new());
        }
        self.faqs().insert_many(&created).await?;
        Ok(created)
    }
}
