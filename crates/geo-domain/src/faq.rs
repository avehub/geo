//! FAQ 素材库模型（M1.5）。
//!
//! 设计规格：`docs/superpowers/specs/2026-09-30-keyword-faq-library-design.md`。
//!
//! 🔴 本模块只做**纯校验**：问题与答案都必填（去首尾空白后非空）。长度上限尚未由产品
//! 裁定，因此这里不发明阈值；超长正文由存储层 TEXT 承载，真后端若要限长，先在规格里定值。
//! 🔴 人工录入的 `source` 恒为 `manual`、`status` 恒为 `approved`；生成路径不在本切片。

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use crate::compliance::ContentStatus;
use crate::error::GeoError;
use crate::ids::{FaqId, ProjectId};
use crate::keyword::LibrarySource;
use crate::prompt::IntentCategory;

/// 一条 FAQ 素材（问题 + Markdown 答案）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FaqItem {
    pub id: FaqId,
    pub project_id: ProjectId,
    pub question: String,
    /// Markdown 原文；导出 JSON-LD 时按原文塞进 `acceptedAnswer.text`。
    pub answer_markdown: String,
    /// 自由文本分类（如「选型」「售后」）；它是**数据**，不是枚举。
    pub category: Option<String>,
    pub intent: IntentCategory,
    pub status: ContentStatus,
    pub source: LibrarySource,
    pub position: i32,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

/// 手动录入一条 FAQ 的草稿。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FaqDraft {
    pub question: String,
    pub answer_markdown: String,
    #[serde(default)]
    pub category: Option<String>,
    pub intent: IntentCategory,
}

fn require_text(field: &str, value: &str) -> Result<(), GeoError> {
    if value.trim().is_empty() {
        return Err(GeoError::validation(field, "required"));
    }
    Ok(())
}

fn clean_optional(value: Option<String>) -> Option<String> {
    value
        .map(|text| text.trim().to_string())
        .filter(|text| !text.is_empty())
}

impl FaqItem {
    pub fn validate(&self) -> Result<(), GeoError> {
        require_text("question", &self.question)?;
        require_text("answer_markdown", &self.answer_markdown)
    }
}

impl FaqDraft {
    pub fn validate(&self) -> Result<(), GeoError> {
        require_text("question", &self.question)?;
        require_text("answer_markdown", &self.answer_markdown)
    }

    /// 人工录入：`source = manual`、`status = approved`。
    pub fn into_item(
        self,
        project_id: ProjectId,
        position: i32,
        now: DateTime<Utc>,
    ) -> Result<FaqItem, GeoError> {
        self.validate()?;
        Ok(FaqItem {
            id: FaqId::new(),
            project_id,
            question: self.question.trim().to_string(),
            // 🔴 答案正文保留首尾空白之外的原文（换行与列表记号不能动，JSON-LD 要原样导出）。
            answer_markdown: self.answer_markdown.trim().to_string(),
            category: clean_optional(self.category),
            intent: self.intent,
            status: ContentStatus::Approved,
            source: LibrarySource::Manual,
            position,
            created_at: now,
            updated_at: now,
        })
    }
}

/// 问题去重用的规范化 key：去掉空白与中英文标点，ASCII 转小写。
///
/// 生成去重只做「逐字相等」时，「滤芯多久换一次？」「滤芯多久换一次」「滤芯 多久换一次?」
/// 会被当成三条不同问题；规范化后只比较可读字符，标点 / 空白 / 大小写差异不再算新问题。
pub fn normalize_question(text: &str) -> String {
    text.chars()
        .filter(|ch| !is_ignored_in_dedupe(*ch))
        .flat_map(|ch| ch.to_lowercase())
        .collect()
}

fn is_ignored_in_dedupe(ch: char) -> bool {
    ch.is_whitespace()
        || matches!(
            ch,
            '?' | '？'
                | '!'
                | '！'
                | '。'
                | '.'
                | ','
                | '，'
                | '、'
                | ';'
                | '；'
                | ':'
                | '：'
                | '"'
                | '\''
                | '“'
                | '”'
                | '‘'
                | '’'
                | '（'
                | '）'
                | '('
                | ')'
                | '【'
                | '】'
                | '['
                | ']'
                | '…'
                | '—'
                | '-'
                | '~'
                | '·'
        )
}

/// 「资料缺口 / 核验步骤」式占位答案的强特征词。
///
/// 2026-12-26 走查：模型把 grounding 的「资料没有的信息写未提供」写成了答案正文——
/// 「**资料现状** … 官方口径与已核实知识库均未提供 … **建议核验步骤** 1. 访问官方网址 …」。
/// Prompt 已改成“缺依据就跳过、不写占位答案”，这里是服务端的保险丝。
const GAP_ANSWER_STRONG_MARKERS: &[&str] = &[
    "资料现状",
    "资料缺口",
    "建议核验",
    "核验步骤",
    "已核实知识库",
    "知识库",
    "实体卡",
    "官方口径",
    "待确认",
    "无法判断",
    "无法确认",
    "无从判断",
    "因此不能据此",
];

/// 需要“语境”才算缺口的弱特征词：单独出现可能是正常答案（如「本店暂未提供夜间上门」）。
const GAP_ANSWER_WEAK_MARKERS: &[&str] = &["未提供", "未说明", "未披露"];

/// 资料语境的线索词：弱特征词与它们同时出现，才当成缺口占位答案。
const GAP_ANSWER_CONTEXT_MARKERS: &[&str] = &["官网", "资料", "信息", "依据", "知识库"];

/// 这条答案是不是「资料缺口 / 核验步骤」式占位答案（不可发布，落库前丢弃）。
pub fn is_gap_answer(answer: &str) -> bool {
    if GAP_ANSWER_STRONG_MARKERS
        .iter()
        .any(|marker| answer.contains(marker))
    {
        return true;
    }
    GAP_ANSWER_WEAK_MARKERS
        .iter()
        .any(|marker| answer.contains(marker))
        && GAP_ANSWER_CONTEXT_MARKERS
            .iter()
            .any(|marker| answer.contains(marker))
}

/// 归一模型回填的 `category`：与意图中文标签或稳定 id 逐字相同的分类视为没给。
///
/// 走查里模型的 `category` 全部照抄成了意图标签（「选购推荐」），分类筛选因此退化成意图筛选。
pub fn clean_category(category: Option<&str>, intent: IntentCategory) -> Option<String> {
    let trimmed = category?.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed == intent.label_zh() || trimmed == intent.as_str() {
        return None;
    }
    Some(trimmed.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn draft() -> FaqDraft {
        FaqDraft {
            question: "  除尘器多久换一次滤芯？  ".to_string(),
            answer_markdown: "\n- 视压差而定\n- 一般 3~6 个月\n".to_string(),
            category: Some("  售后  ".to_string()),
            intent: IntentCategory::AfterSalesReputation,
        }
    }

    fn item() -> FaqItem {
        draft()
            .into_item(ProjectId::new(), 0, Utc::now())
            .expect("样例合法")
    }

    #[test]
    fn draft_requires_question() {
        let mut value = draft();
        value.question = "   ".to_string();
        let error = value.validate().unwrap_err();
        assert_eq!(error.code(), "validation/failed");
        assert_eq!(error.params()["field"], "question");
    }

    #[test]
    fn draft_requires_answer() {
        let mut value = draft();
        value.answer_markdown = "\n  \n".to_string();
        let error = value.validate().unwrap_err();
        assert_eq!(error.params()["field"], "answer_markdown");
    }

    #[test]
    fn into_item_trims_edges_but_keeps_markdown_body() {
        let value = draft().into_item(ProjectId::new(), 3, Utc::now()).unwrap();
        assert_eq!(value.question, "除尘器多久换一次滤芯？");
        assert_eq!(value.answer_markdown, "- 视压差而定\n- 一般 3~6 个月");
        assert_eq!(value.category.as_deref(), Some("售后"));
        assert_eq!(value.source, LibrarySource::Manual);
        assert_eq!(value.status, ContentStatus::Approved);
        assert_eq!(value.position, 3);
    }

    #[test]
    fn empty_category_becomes_none() {
        let mut value = draft();
        value.category = Some("   ".to_string());
        let item = value.into_item(ProjectId::new(), 0, Utc::now()).unwrap();
        assert_eq!(item.category, None);
    }

    #[test]
    fn item_validation_matches_draft() {
        let mut value = item();
        value.question = String::new();
        assert_eq!(value.validate().unwrap_err().code(), "validation/failed");
        value.question = "问题".to_string();
        value.answer_markdown = String::new();
        assert_eq!(value.validate().unwrap_err().code(), "validation/failed");
        value.answer_markdown = "答案".to_string();
        assert!(value.validate().is_ok());
        assert_ne!(item().id, item().id, "不同调用生成不同 id");
    }

    #[test]
    fn normalize_question_ignores_punctuation_space_and_case() {
        assert_eq!(normalize_question("滤芯多久换一次？"), "滤芯多久换一次");
        assert_eq!(normalize_question("  滤芯 多久换一次? "), "滤芯多久换一次");
        assert_eq!(
            normalize_question("GEO 是什么？"),
            normalize_question("geo是什么")
        );
        assert_eq!(normalize_question("   "), "");
    }

    #[test]
    fn gap_answers_are_flagged_but_normal_answers_are_not() {
        // 2026-12-26 走查截图：模型把 grounding 的「未提供」写成了答案正文。
        let screenshot = "**资料现状**\n- 价格区间、套餐方案、试用安排，官方口径与已核实知识库均未提供。\n- 因此不能据此判断是否存在免费试用或具体收费标准。";
        assert!(is_gap_answer(screenshot));
        assert!(is_gap_answer("建议核验步骤：访问官网查看价格说明。"));
        assert!(is_gap_answer("官网未说明，资料未提供相关信息。"));
        assert!(!is_gap_answer(
            "按粉尘性质与工况选：颗粒较粗时通常选布袋除尘器。"
        ));
        // 「未提供」单独出现、不在资料语境里，不算资料缺口占位答案。
        assert!(!is_gap_answer(
            "本店暂未提供夜间上门，工作日 9:00–18:00 可安排。"
        ));
    }

    #[test]
    fn clean_category_drops_intent_label_copies() {
        assert_eq!(
            clean_category(Some("选购推荐"), IntentCategory::PurchaseRecommendation),
            None
        );
        assert_eq!(
            clean_category(
                Some("purchase_recommendation"),
                IntentCategory::PurchaseRecommendation
            ),
            None
        );
        assert_eq!(
            clean_category(Some("  选型  "), IntentCategory::PurchaseRecommendation).as_deref(),
            Some("选型")
        );
        assert_eq!(
            clean_category(Some("   "), IntentCategory::PurchaseRecommendation),
            None
        );
        assert_eq!(
            clean_category(None, IntentCategory::PurchaseRecommendation),
            None
        );
    }
}
