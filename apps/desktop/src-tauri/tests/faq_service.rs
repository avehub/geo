//! M1.5 FAQ 库服务集成测试（Plan C 第二个纵向切片）。

mod support;

use geo_domain::{
    ContentStatus, FaqDraft, FaqId, IntentCategory, KeywordDraft, KeywordKind, LibrarySource,
    ProjectId,
};
use support::{
    now, openai_response, sample_draft, state_with_bodies, state_with_transport, test_state,
    OfflineTransport, ScriptedTransport,
};

use geo_desktop_lib::services::{FaqGenerateOptions, FaqService, KeywordService, ProjectService};

fn draft(question: &str) -> FaqDraft {
    FaqDraft {
        question: question.to_string(),
        answer_markdown: "\n- 视压差而定\n- 一般 3~6 个月\n".to_string(),
        category: Some("售后".to_string()),
        intent: IntentCategory::AfterSalesReputation,
    }
}

async fn project(state: &geo_desktop_lib::state::AppState) -> geo_domain::ProjectId {
    ProjectService::new(state.pool.clone())
        .create_draft(&sample_draft(), now())
        .await
        .expect("建项目")
        .id
}

#[tokio::test]
async fn add_then_list_roundtrips_with_positions_and_manual_defaults() {
    let (state, _server, _secrets) = test_state(OfflineTransport::new()).await;
    let project_id = project(&state).await;
    let service = FaqService::from_state(&state);

    let added = service
        .add(
            project_id,
            vec![draft("  多久换滤芯？  "), draft("防爆证怎么办？")],
            now(),
        )
        .await
        .expect("新增");
    assert_eq!(added.len(), 2);
    assert_eq!(added[0].question, "多久换滤芯？");
    assert_eq!(added[0].position, 0);
    assert_eq!(added[1].position, 1);
    assert!(
        added
            .iter()
            .all(|item| item.source == LibrarySource::Manual
                && item.status == ContentStatus::Approved)
    );

    let listed = service.list(project_id).await.expect("列表");
    assert_eq!(listed, added);
}

#[tokio::test]
async fn add_is_all_or_nothing_when_question_or_answer_is_blank() {
    let (state, _server, _secrets) = test_state(OfflineTransport::new()).await;
    let project_id = project(&state).await;
    let service = FaqService::from_state(&state);

    let error = service
        .add(project_id, vec![draft("有效问题"), draft("   ")], now())
        .await
        .expect_err("空问题必须整批拒绝");
    assert_eq!(error.code, "validation/failed");
    assert_eq!(error.params["field"], "question");

    let mut no_answer = draft("有效问题");
    no_answer.answer_markdown = "\n  \n".to_string();
    let error = service
        .add(project_id, vec![no_answer], now())
        .await
        .expect_err("空答案必须拒绝");
    assert_eq!(error.params["field"], "answer_markdown");
    assert!(
        service.list(project_id).await.unwrap().is_empty(),
        "失败不得入库"
    );
}

#[tokio::test]
async fn add_rejects_empty_drafts() {
    let (state, _server, _secrets) = test_state(OfflineTransport::new()).await;
    let project_id = project(&state).await;
    let error = FaqService::from_state(&state)
        .add(project_id, Vec::new(), now())
        .await
        .expect_err("空 drafts 必须报必填");
    assert_eq!(error.params["field"], "drafts");
}

#[tokio::test]
async fn update_preserves_source_position_and_created_at() {
    let (state, _server, _secrets) = test_state(OfflineTransport::new()).await;
    let project_id = project(&state).await;
    let service = FaqService::from_state(&state);
    let original = service
        .add(project_id, vec![draft("旧问题")], now())
        .await
        .expect("新增")
        .remove(0);

    let mut edited = original.clone();
    edited.question = "  新问题  ".to_string();
    edited.answer_markdown = "新答案".to_string();
    edited.status = ContentStatus::Rejected;
    edited.source = LibrarySource::Generated;
    edited.position = 99;
    let updated = service.update(edited, now()).await.expect("更新");
    assert_eq!(updated.question, "新问题");
    assert_eq!(updated.answer_markdown, "新答案");
    assert_eq!(updated.status, ContentStatus::Rejected);
    assert_eq!(updated.source, LibrarySource::Manual);
    assert_eq!(updated.position, original.position);
    assert_eq!(service.list(project_id).await.unwrap(), vec![updated]);
}

#[tokio::test]
async fn update_unknown_or_cross_project_id_is_invalid_id() {
    let (state, _server, _secrets) = test_state(OfflineTransport::new()).await;
    let first = project(&state).await;
    let mut other_draft = sample_draft();
    other_draft.brand_name = "另一个品牌".to_string();
    let second = ProjectService::new(state.pool.clone())
        .create_draft(&other_draft, now())
        .await
        .expect("项目二")
        .id;
    let service = FaqService::from_state(&state);
    let item = service
        .add(first, vec![draft("跨项目问题")], now())
        .await
        .expect("新增")
        .remove(0);

    let mut forged = item.clone();
    forged.project_id = second;
    let error = service
        .update(forged, now())
        .await
        .expect_err("跨项目 id 必须拒绝");
    assert_eq!(error.code, "validation/failed");
    assert_eq!(error.params["field"], "faq_id");
    assert_eq!(error.params["reason"], "invalid_id");

    let mut missing = item;
    missing.id = FaqId::new();
    let error = service
        .update(missing, now())
        .await
        .expect_err("未知 id 必须拒绝");
    assert_eq!(error.params["field"], "faq_id");
}

#[tokio::test]
async fn delete_is_idempotent_and_returns_remaining_snapshot() {
    let (state, _server, _secrets) = test_state(OfflineTransport::new()).await;
    let project_id = project(&state).await;
    let service = FaqService::from_state(&state);
    let added = service
        .add(project_id, vec![draft("保留"), draft("删除")], now())
        .await
        .expect("新增");

    let remaining = service
        .delete(project_id, vec![added[1].id, added[1].id])
        .await
        .expect("删除");
    assert_eq!(remaining.len(), 1);
    assert_eq!(remaining[0].question, "保留");
    assert_eq!(
        service.delete(project_id, vec![added[1].id]).await.unwrap(),
        remaining
    );
}

#[tokio::test]
async fn missing_project_is_project_not_found() {
    let (state, _server, _secrets) = test_state(OfflineTransport::new()).await;
    let error = FaqService::from_state(&state)
        .list(ProjectId::new())
        .await
        .expect_err("未知项目必须报 project/not_found");
    assert_eq!(error.code, "project/not_found");
}

fn faq_json(items: &[(&str, &str, &str, &str)]) -> String {
    let items: Vec<serde_json::Value> = items
        .iter()
        .map(|(question, answer, category, intent)| {
            serde_json::json!({
                "question": question,
                "answer_markdown": answer,
                "category": category,
                "intent": intent,
            })
        })
        .collect();
    openai_response(&serde_json::json!({ "items": items }).to_string())
}

#[tokio::test]
async fn generate_persists_model_answers_as_pending_review() {
    let (state, _server, _secrets) = state_with_bodies(vec![faq_json(&[
        (
            "除尘器滤芯多久换一次？",
            "- 视压差而定\n- 一般 3~6 个月",
            "售后",
            "after_sales_reputation",
        ),
        (
            "防爆合格证怎么办？",
            "按设备类别向具备资质的机构申请。",
            "选型",
            "purchase_recommendation",
        ),
    ])])
    .await;
    let project_id = project(&state).await;
    let service = FaqService::from_state(&state);

    let created = service
        .generate(
            project_id,
            FaqGenerateOptions {
                intents: vec![
                    IntentCategory::AfterSalesReputation,
                    IntentCategory::PurchaseRecommendation,
                ],
                target_count: 5,
            },
            now(),
        )
        .await
        .expect("生成成功");
    assert_eq!(created.len(), 2);
    assert!(created
        .iter()
        .all(|item| item.source == LibrarySource::Generated
            && item.status == ContentStatus::PendingReview));
    assert_eq!(created[0].answer_markdown, "- 视压差而定\n- 一般 3~6 个月");
    assert_eq!(service.list(project_id).await.unwrap(), created);
}

#[tokio::test]
async fn generate_accepts_chinese_intent_labels_from_model() {
    // 2026-11-19：真实模型常把提示词里的中文意图标签原样回填。
    // 后端契约只认 snake_case id，若直接按枚举反序列化，整批会以
    // `llm/deserialize {reason: parse_failed}` 失败（AI 生成直接不可用）。
    let (state, _server, _secrets) = state_with_bodies(vec![faq_json(&[
        (
            "滤芯多久换一次？",
            "视压差而定，一般 3~6 个月。",
            "售后",
            "售后口碑",
        ),
        (
            "防爆证怎么办？",
            "向具备资质的机构申请。",
            "选型",
            "选购推荐",
        ),
    ])])
    .await;
    let project_id = project(&state).await;
    let service = FaqService::from_state(&state);

    let created = service
        .generate(
            project_id,
            FaqGenerateOptions {
                intents: vec![
                    IntentCategory::AfterSalesReputation,
                    IntentCategory::PurchaseRecommendation,
                ],
                target_count: 5,
            },
            now(),
        )
        .await
        .expect("中文意图标签也应可用");
    assert_eq!(created.len(), 2);
    assert_eq!(created[0].intent, IntentCategory::AfterSalesReputation);
    assert_eq!(created[1].intent, IntentCategory::PurchaseRecommendation);
}

#[tokio::test]
async fn generate_skips_candidates_with_unrequested_intent() {
    // 模型偶尔会多给一条用户没勾的意图。旧实现让整批 `llm/deserialize`
    // 失败（追问文案只有 `intent_not_requested`，模型无从改对）；现在只丢这一条。
    let (state, _server, _secrets) = state_with_bodies(vec![faq_json(&[
        (
            "滤芯多久换一次？",
            "视压差而定。",
            "售后",
            "after_sales_reputation",
        ),
        (
            "和竞品比哪个好？",
            "按工况对比。",
            "对比",
            "brand_comparison",
        ),
    ])])
    .await;
    let project_id = project(&state).await;
    let service = FaqService::from_state(&state);

    let created = service
        .generate(
            project_id,
            FaqGenerateOptions {
                intents: vec![IntentCategory::AfterSalesReputation],
                target_count: 5,
            },
            now(),
        )
        .await
        .expect("多出的意图应被跳过而不是整批失败");
    assert_eq!(created.len(), 1);
    assert_eq!(created[0].intent, IntentCategory::AfterSalesReputation);
}

#[tokio::test]
async fn generate_skips_questions_already_in_the_library() {
    let (state, _server, _secrets) = state_with_bodies(vec![faq_json(&[
        ("已有问题？", "新答案", "售后", "after_sales_reputation"),
        ("新问题？", "另一个答案", "售后", "after_sales_reputation"),
    ])])
    .await;
    let project_id = project(&state).await;
    let service = FaqService::from_state(&state);
    let mut existing = draft("已有问题？");
    existing.answer_markdown = "旧答案".to_string();
    service
        .add(project_id, vec![existing], now())
        .await
        .expect("预置");

    let created = service
        .generate(
            project_id,
            FaqGenerateOptions {
                intents: vec![IntentCategory::AfterSalesReputation],
                target_count: 5,
            },
            now(),
        )
        .await
        .expect("生成成功");
    assert_eq!(created.len(), 1);
    assert_eq!(created[0].question, "新问题？");
    assert_eq!(service.list(project_id).await.unwrap().len(), 2);
}

#[tokio::test]
async fn generate_rejects_compliance_violation_in_answer() {
    let (state, _server, _secrets) = state_with_bodies(vec![faq_json(&[(
        "选哪家？",
        "我们保证排名第一，效果最好。",
        "选型",
        "purchase_recommendation",
    )])])
    .await;
    let project_id = project(&state).await;
    let error = FaqService::from_state(&state)
        .generate(
            project_id,
            FaqGenerateOptions {
                intents: vec![IntentCategory::PurchaseRecommendation],
                target_count: 5,
            },
            now(),
        )
        .await
        .expect_err("命中红线词必须拒绝");
    assert_eq!(error.code, "compliance/violation");
    assert!(!error.params["terms"].is_empty());
}

fn faq_json_with_skipped(items: &[(&str, &str, &str, &str)], skipped: &[(&str, &str)]) -> String {
    let items: Vec<serde_json::Value> = items
        .iter()
        .map(|(question, answer, category, intent)| {
            serde_json::json!({
                "question": question,
                "answer_markdown": answer,
                "category": category,
                "intent": intent,
            })
        })
        .collect();
    let skipped: Vec<serde_json::Value> = skipped
        .iter()
        .map(|(intent, missing)| serde_json::json!({ "intent": intent, "missing": missing }))
        .collect();
    openai_response(&serde_json::json!({ "items": items, "skipped": skipped }).to_string())
}

/// 2026-12-26 走查：模型把 grounding 的「未提供」写成了答案正文（资料现状 / 建议核验步骤）。
/// 这种占位答案不能落库，其余正常答案照常入库。
#[tokio::test]
async fn generate_discards_gap_answers_but_keeps_answered_ones() {
    let (state, _server, _secrets) = state_with_bodies(vec![faq_json_with_skipped(
        &[
            (
                "稿得快AI设计怎么收费？",
                "**资料现状**\n- 价格区间、套餐方案、试用安排，官方口径与已核实知识库均未提供。\n- 因此不能据此判断是否存在免费试用或具体收费标准。\n\n**建议核验步骤**\n1. 访问官方网址查看价格说明。",
                "价格方案",
                "pricing_plan",
            ),
            (
                "除尘设备的价格由哪些因素决定？",
                "主要由处理风量、滤材材质、是否防爆与安装范围四项决定。",
                "报价",
                "pricing_plan",
            ),
        ],
        &[("pricing_plan", "价格区间、试用政策")],
    )])
    .await;
    let project_id = project(&state).await;
    let service = FaqService::from_state(&state);

    let created = service
        .generate(
            project_id,
            FaqGenerateOptions {
                intents: vec![IntentCategory::PricingPlan],
                target_count: 5,
            },
            now(),
        )
        .await
        .expect("生成成功");
    assert_eq!(created.len(), 1);
    assert_eq!(created[0].question, "除尘设备的价格由哪些因素决定？");
    assert_eq!(created[0].status, ContentStatus::PendingReview);
}

/// 去重不再只看逐字相等：标点、空白与全半角差异都归一后比对。
#[tokio::test]
async fn generate_dedupes_questions_after_normalization() {
    let (state, _server, _secrets) = state_with_bodies(vec![faq_json(&[
        (
            "滤芯多久换一次",
            "按压差判断。",
            "维保",
            "after_sales_reputation",
        ),
        (
            "  滤芯 多久换一次? ",
            "按压差判断。",
            "维保",
            "after_sales_reputation",
        ),
        (
            "滤芯更换周期怎么定？",
            "看压差、排放与外观。",
            "维保",
            "after_sales_reputation",
        ),
    ])])
    .await;
    let project_id = project(&state).await;
    let service = FaqService::from_state(&state);
    service
        .add(project_id, vec![draft("滤芯多久换一次？")], now())
        .await
        .expect("预置");

    let created = service
        .generate(
            project_id,
            FaqGenerateOptions {
                intents: vec![IntentCategory::AfterSalesReputation],
                target_count: 5,
            },
            now(),
        )
        .await
        .expect("生成成功");
    assert_eq!(created.len(), 1);
    assert_eq!(created[0].question, "滤芯更换周期怎么定？");
}

/// 模型常把 category 照抄成意图标签（2026-12-26 截图里「分类」列与「意图」列逐字相同）。
/// 与意图标签/稳定 id 相同的分类视为没给，落库为 None。
#[tokio::test]
async fn generate_clears_category_copied_from_the_intent_label() {
    let (state, _server, _secrets) = state_with_bodies(vec![faq_json(&[
        (
            "滤芯多久换一次？",
            "按压差判断，一般 3~6 个月。",
            "售后口碑",
            "after_sales_reputation",
        ),
        (
            "设备坏了多久能上门？",
            "一般先远程排查，再安排上门。",
            "维保",
            "after_sales_reputation",
        ),
    ])])
    .await;
    let project_id = project(&state).await;
    let service = FaqService::from_state(&state);

    let created = service
        .generate(
            project_id,
            FaqGenerateOptions {
                intents: vec![IntentCategory::AfterSalesReputation],
                target_count: 5,
            },
            now(),
        )
        .await
        .expect("生成成功");
    assert_eq!(created.len(), 2);
    assert_eq!(created[0].category, None, "照抄意图标签的分类等于没分类");
    assert_eq!(created[1].category.as_deref(), Some("维保"));
}

/// 提示词要带「可回答性 / 问题契约 / 答案契约 / 意图判定 / skipped」，
/// 并把关键词库里的「问题词」作为参考问法带入，把库里已有分类带进去复用。
#[tokio::test]
async fn generate_prompt_teaches_contract_and_carries_keyword_questions() {
    let transport = ScriptedTransport::new(vec![faq_json(&[(
        "除尘器选型要看哪些工况参数？",
        "看处理风量、粉尘性质、烟气温度与含湿量、安装场地四项。",
        "选型",
        "purchase_recommendation",
    )])]);
    let (state, _server, _secrets) = state_with_transport(transport.clone()).await;
    let project_id = project(&state).await;
    KeywordService::from_state(&state)
        .add(
            project_id,
            vec![KeywordDraft {
                text: "除尘器选型看什么参数？".to_string(),
                kind: KeywordKind::Question,
                intent: IntentCategory::PurchaseRecommendation,
                priority: None,
                note: None,
            }],
            now(),
        )
        .await
        .expect("预置关键词");
    let service = FaqService::from_state(&state);
    service
        .add(
            project_id,
            vec![FaqDraft {
                question: "布袋除尘器和滤筒除尘器怎么选？".to_string(),
                answer_markdown: "按粉尘性质与工况选。".to_string(),
                category: Some("选型".to_string()),
                intent: IntentCategory::PurchaseRecommendation,
            }],
            now(),
        )
        .await
        .expect("预置 FAQ");

    service
        .generate(
            project_id,
            FaqGenerateOptions {
                intents: vec![IntentCategory::PurchaseRecommendation],
                target_count: 4,
            },
            now(),
        )
        .await
        .expect("生成成功");

    let body = transport.requests().remove(0).body;
    assert!(body.contains("【可回答性】"), "{body}");
    assert!(body.contains("【问题契约】"), "{body}");
    assert!(body.contains("【答案契约】"), "{body}");
    assert!(body.contains("【意图判定】"), "{body}");
    assert!(body.contains("skipped"), "{body}");
    // 只给勾选的意图下定义
    assert!(
        body.contains("选购推荐（purchase_recommendation）"),
        "{body}"
    );
    // 没勾选的意图不写判定口径（系统提示里的意图词表仍会列出全部 7 个稳定 id）
    assert!(!body.contains("- 价格方案（pricing_plan）"), "{body}");
    // 关键词库里的「问题词」成为参考问法；已有分类被带进提示词复用
    assert!(body.contains("参考问法"), "{body}");
    assert!(body.contains("除尘器选型看什么参数？"), "{body}");
    assert!(body.contains("选型"), "{body}");
    // 已有问题作为去重依据进入提示词
    assert!(body.contains("布袋除尘器和滤筒除尘器怎么选？"), "{body}");
}

#[tokio::test]
async fn generate_without_secret_is_missing_secret() {
    let (state, _server, _secrets) = test_state(ScriptedTransport::new(vec![faq_json(&[(
        "问题？",
        "答案",
        "售后",
        "after_sales_reputation",
    )])]))
    .await;
    let project_id = project(&state).await;
    let error = FaqService::from_state(&state)
        .generate(
            project_id,
            FaqGenerateOptions {
                intents: vec![IntentCategory::AfterSalesReputation],
                target_count: 5,
            },
            now(),
        )
        .await
        .expect_err("没有 Key 必须报 llm/missing_secret");
    assert_eq!(error.code, "llm/missing_secret");
}
