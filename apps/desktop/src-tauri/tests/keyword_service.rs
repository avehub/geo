//! M1.5 关键词库服务集成测试（Plan C 第一个纵向切片）。
//!
//! 直调 service，不启 WebView；覆盖新增 / 列表 / 更新 / 删除与四类错误：
//! 项目不存在、空 drafts、空白文本、跨项目 id。

mod support;

use geo_domain::{
    ContentStatus, IntentCategory, KeywordDraft, KeywordId, KeywordKind, LibrarySource, ProjectId,
};
use support::{
    now, openai_response, sample_draft, state_with_bodies, state_with_transport, test_state,
    OfflineTransport, ScriptedTransport,
};

use geo_desktop_lib::services::{KeywordGenerateOptions, KeywordService, ProjectService};

fn draft(text: &str) -> KeywordDraft {
    KeywordDraft {
        text: text.to_string(),
        kind: KeywordKind::Core,
        intent: IntentCategory::CategoryAwareness,
        priority: Some(3),
        note: None,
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
    let project = ProjectService::new(state.pool.clone())
        .create_draft(&sample_draft(), now())
        .await
        .expect("建项目");
    let service = KeywordService::from_state(&state);

    let added = service
        .add(
            project.id,
            vec![draft("  工业除尘器  "), draft("布袋除尘器厂家")],
            now(),
        )
        .await
        .expect("新增成功");
    assert_eq!(added.len(), 2);
    assert_eq!(added[0].text, "工业除尘器");
    assert_eq!(added[0].position, 0);
    assert_eq!(added[1].position, 1);
    assert!(added.iter().all(|item| item.source == LibrarySource::Manual
        && item.status == ContentStatus::Approved
        && item.monthly_volume.is_none()
        && item.difficulty.is_none()));

    let listed = service.list(project.id).await.expect("列表");
    assert_eq!(listed, added, "列表必须与新增返回逐字一致（含 position）");
}

#[tokio::test]
async fn add_is_all_or_nothing_when_one_draft_is_blank() {
    let (state, _server, _secrets) = test_state(OfflineTransport::new()).await;
    let project = ProjectService::new(state.pool.clone())
        .create_draft(&sample_draft(), now())
        .await
        .expect("建项目");
    let service = KeywordService::from_state(&state);

    let error = service
        .add(project.id, vec![draft("有效词"), draft("   ")], now())
        .await
        .expect_err("空白文本必须整批拒绝");
    assert_eq!(error.code, "validation/failed");
    assert_eq!(error.params["field"], "text");
    assert!(
        service.list(project.id).await.unwrap().is_empty(),
        "失败不得半批入库"
    );
}

#[tokio::test]
async fn add_rejects_empty_drafts() {
    let (state, _server, _secrets) = test_state(OfflineTransport::new()).await;
    let project = ProjectService::new(state.pool.clone())
        .create_draft(&sample_draft(), now())
        .await
        .expect("建项目");
    let error = KeywordService::from_state(&state)
        .add(project.id, Vec::new(), now())
        .await
        .expect_err("空 drafts 必须报必填");
    assert_eq!(error.code, "validation/failed");
    assert_eq!(error.params["field"], "drafts");
}

#[tokio::test]
async fn update_preserves_source_position_and_created_at() {
    let (state, _server, _secrets) = test_state(OfflineTransport::new()).await;
    let project = ProjectService::new(state.pool.clone())
        .create_draft(&sample_draft(), now())
        .await
        .expect("建项目");
    let service = KeywordService::from_state(&state);
    let original = service
        .add(project.id, vec![draft("旧文本")], now())
        .await
        .expect("新增")
        .remove(0);

    let mut edited = original.clone();
    edited.text = "  新文本  ".to_string();
    edited.priority = 5;
    edited.status = ContentStatus::Rejected;
    edited.source = LibrarySource::Generated;
    edited.position = 99;
    let updated = service.update(edited, now()).await.expect("更新");

    assert_eq!(updated.text, "新文本");
    assert_eq!(updated.priority, 5);
    assert_eq!(updated.status, ContentStatus::Rejected);
    assert_eq!(
        updated.source,
        LibrarySource::Manual,
        "source 不允许被整行回传改掉"
    );
    assert_eq!(updated.position, original.position);
    let listed = service.list(project.id).await.expect("列表");
    assert_eq!(listed[0], updated);
}

#[tokio::test]
async fn update_unknown_or_cross_project_id_is_invalid_id() {
    let (state, _server, _secrets) = test_state(OfflineTransport::new()).await;
    let projects = ProjectService::new(state.pool.clone());
    let first = projects
        .create_draft(&sample_draft(), now())
        .await
        .expect("项目一");
    let mut other_draft = sample_draft();
    other_draft.brand_name = "另一个品牌".to_string();
    let second = projects
        .create_draft(&other_draft, now())
        .await
        .expect("项目二");
    let service = KeywordService::from_state(&state);
    let item = service
        .add(first.id, vec![draft("跨项目词")], now())
        .await
        .expect("新增")
        .remove(0);

    let mut forged = item.clone();
    forged.project_id = second.id;
    let error = service
        .update(forged, now())
        .await
        .expect_err("跨项目 id 必须拒绝");
    assert_eq!(error.code, "validation/failed");
    assert_eq!(error.params["field"], "keyword_id");
    assert_eq!(error.params["reason"], "invalid_id");

    let mut missing = item.clone();
    missing.id = KeywordId::new();
    let error = service
        .update(missing, now())
        .await
        .expect_err("未知 id 必须拒绝");
    assert_eq!(error.params["field"], "keyword_id");
}

#[tokio::test]
async fn delete_is_idempotent_and_returns_remaining_snapshot() {
    let (state, _server, _secrets) = test_state(OfflineTransport::new()).await;
    let project = ProjectService::new(state.pool.clone())
        .create_draft(&sample_draft(), now())
        .await
        .expect("建项目");
    let service = KeywordService::from_state(&state);
    let added = service
        .add(project.id, vec![draft("保留"), draft("删除")], now())
        .await
        .expect("新增");

    let remaining = service
        .delete(project.id, vec![added[1].id, added[1].id])
        .await
        .expect("删除");
    assert_eq!(remaining.len(), 1);
    assert_eq!(remaining[0].text, "保留");
    let again = service
        .delete(project.id, vec![added[1].id])
        .await
        .expect("重复删除");
    assert_eq!(again, remaining);
}

#[tokio::test]
async fn missing_project_is_project_not_found() {
    let (state, _server, _secrets) = test_state(OfflineTransport::new()).await;
    let service = KeywordService::from_state(&state);
    let error = service
        .list(ProjectId::new())
        .await
        .expect_err("未知项目必须报 project/not_found");
    assert_eq!(error.code, "project/not_found");
}

fn keyword_json(items: &[(&str, &str, &str)]) -> String {
    let items: Vec<serde_json::Value> = items
        .iter()
        .map(|(text, kind, intent)| {
            serde_json::json!({ "text": text, "kind": kind, "intent": intent })
        })
        .collect();
    openai_response(&serde_json::json!({ "items": items }).to_string())
}

/// 模型漏字段的响应：`intent` 缺省或为 null。
fn keyword_json_without_intent(items: &[(&str, &str)]) -> String {
    let items: Vec<serde_json::Value> = items
        .iter()
        .map(|(text, kind)| serde_json::json!({ "text": text, "kind": kind, "intent": null }))
        .collect();
    openai_response(&serde_json::json!({ "items": items }).to_string())
}

#[tokio::test]
async fn generate_persists_model_candidates_as_pending_review() {
    let (state, _server, _secrets) = state_with_bodies(vec![keyword_json(&[
        ("工业除尘器", "core", "category_awareness"),
        ("布袋除尘器厂家", "core", "purchase_recommendation"),
    ])])
    .await;
    let project_id = project(&state).await;
    let service = KeywordService::from_state(&state);

    let created = service
        .generate(
            project_id,
            KeywordGenerateOptions {
                kinds: vec![KeywordKind::Core],
                target_count: 5,
            },
            now(),
        )
        .await
        .expect("生成成功");
    assert_eq!(created.len(), 2);
    assert_eq!(created[0].position, 0);
    assert_eq!(created[1].position, 1);
    assert!(created
        .iter()
        .all(|item| item.source == LibrarySource::Generated
            && item.status == ContentStatus::PendingReview
            && item.monthly_volume.is_none()
            && item.difficulty.is_none()));
    assert_eq!(service.list(project_id).await.unwrap(), created);
}

#[tokio::test]
async fn generate_accepts_chinese_intent_labels_from_model() {
    // 与 FAQ 同族的缺陷：提示词给模型看的是中文意图，落库契约只认 snake_case。
    // 模型原样回填中文标签时，旧实现整批以 `llm/deserialize` 失败。
    let (state, _server, _secrets) =
        state_with_bodies(vec![keyword_json(&[("工业除尘器", "core", "品类认知")])]).await;
    let project_id = project(&state).await;
    let service = KeywordService::from_state(&state);

    let created = service
        .generate(
            project_id,
            KeywordGenerateOptions {
                kinds: vec![KeywordKind::Core],
                target_count: 5,
            },
            now(),
        )
        .await
        .expect("中文意图标签也应可用");
    assert_eq!(created.len(), 1);
    assert_eq!(
        created[0].intent,
        geo_domain::IntentCategory::CategoryAwareness
    );
}

/// 模型不知道 `intent` 能填什么时，会自由发挥（「购买意图」「行业术语」…）。
/// 提示词必须把可取的 7 个意图**连同中文标签与稳定 id** 一起教给模型，
/// 否则真后端会稳定地生成 0 条，用户只看到「没有新词」。
#[tokio::test]
async fn generate_prompt_lists_kind_labels_and_intent_vocabulary() {
    let transport = ScriptedTransport::new(vec![keyword_json(&[(
        "工业除尘器",
        "core",
        "category_awareness",
    )])]);
    let (state, _server, _secrets) = state_with_transport(transport.clone()).await;
    let project_id = project(&state).await;
    let service = KeywordService::from_state(&state);

    service
        .generate(
            project_id,
            KeywordGenerateOptions {
                kinds: vec![KeywordKind::Core, KeywordKind::LongTail],
                target_count: 5,
            },
            now(),
        )
        .await
        .expect("生成成功");

    let body = transport.requests().remove(0).body;
    // 类型既给中文标签也给稳定 id：模型回填哪一边都能落库。
    assert!(body.contains("核心词（core）"), "{body}");
    assert!(body.contains("长尾词（long_tail）"), "{body}");
    // 意图词表必须完整出现在提示词里。
    for (label, id) in [
        ("品类认知", "category_awareness"),
        ("选购推荐", "purchase_recommendation"),
        ("品牌对比", "brand_comparison"),
        ("价格方案", "pricing_plan"),
        ("本地服务", "local_service"),
        ("售后口碑", "after_sales_reputation"),
        ("专业长尾", "professional_long_tail"),
    ] {
        assert!(body.contains(label), "提示词缺少意图标签 {label}：{body}");
        assert!(body.contains(id), "提示词缺少意图 id {id}：{body}");
    }
}

/// 模型把类型写成中文标签（提示词里就有「核心词 / 长尾词」）时，
/// 旧实现让整个响应以 `llm/deserialize` 失败；现在应按标签落库。
#[tokio::test]
async fn generate_accepts_chinese_kind_labels_from_model() {
    let (state, _server, _secrets) = state_with_bodies(vec![keyword_json(&[(
        "工业除尘器选型",
        "长尾词",
        "专业长尾",
    )])])
    .await;
    let project_id = project(&state).await;
    let service = KeywordService::from_state(&state);

    let created = service
        .generate(
            project_id,
            KeywordGenerateOptions {
                kinds: vec![KeywordKind::LongTail],
                target_count: 5,
            },
            now(),
        )
        .await
        .expect("中文类型标签也应可用");
    assert_eq!(created.len(), 1);
    assert_eq!(created[0].kind, KeywordKind::LongTail);
    assert_eq!(
        created[0].intent,
        geo_domain::IntentCategory::ProfessionalLongTail
    );
}

/// 意图是模型自由文本：认不出时按类型给确定性默认，不把整条关键词丢掉。
/// 这正是不再「生成 0 条」的兜底。
#[tokio::test]
async fn generate_defaults_unrecognized_intent_from_kind() {
    let (state, _server, _secrets) = state_with_bodies(vec![keyword_json(&[(
        "除尘器滤筒更换周期",
        "long_tail",
        "行业术语",
    )])])
    .await;
    let project_id = project(&state).await;
    let service = KeywordService::from_state(&state);

    let created = service
        .generate(
            project_id,
            KeywordGenerateOptions {
                kinds: vec![KeywordKind::LongTail],
                target_count: 5,
            },
            now(),
        )
        .await
        .expect("认不出意图时不应丢词");
    assert_eq!(created.len(), 1);
    assert_eq!(
        created[0].intent,
        geo_domain::IntentCategory::ProfessionalLongTail
    );
}

/// 模型漏掉 `intent`（或回 null）时，也按类型给默认，不让整批响应
/// 因缺字段 `llm/deserialize` 失败——这同样是「生成 0 条」的隐蔽来源。
#[tokio::test]
async fn generate_defaults_missing_intent_from_kind() {
    let (state, _server, _secrets) = state_with_bodies(vec![keyword_json_without_intent(&[(
        "脉冲布袋除尘器参数",
        "long_tail",
    )])])
    .await;
    let project_id = project(&state).await;
    let service = KeywordService::from_state(&state);

    let created = service
        .generate(
            project_id,
            KeywordGenerateOptions {
                kinds: vec![KeywordKind::LongTail],
                target_count: 5,
            },
            now(),
        )
        .await
        .expect("缺 intent 时不应整批失败");
    assert_eq!(created.len(), 1);
    assert_eq!(
        created[0].intent,
        geo_domain::IntentCategory::ProfessionalLongTail
    );
}

#[tokio::test]
async fn generate_skips_candidates_with_unrequested_kind() {
    // 模型多给一条用户没勾的类型：只丢这一条，不让整批 `llm/deserialize` 失败。
    let (state, _server, _secrets) = state_with_bodies(vec![keyword_json(&[
        ("工业除尘器", "core", "category_awareness"),
        ("宏宇泵业", "brand", "brand_comparison"),
    ])])
    .await;
    let project_id = project(&state).await;
    let service = KeywordService::from_state(&state);

    let created = service
        .generate(
            project_id,
            KeywordGenerateOptions {
                kinds: vec![KeywordKind::Core],
                target_count: 5,
            },
            now(),
        )
        .await
        .expect("多出的类型应被跳过而不是整批失败");
    assert_eq!(created.len(), 1);
    assert_eq!(created[0].kind, KeywordKind::Core);
}

#[tokio::test]
async fn generate_skips_texts_already_in_the_library() {
    let (state, _server, _secrets) = state_with_bodies(vec![keyword_json(&[
        ("工业除尘器", "core", "category_awareness"),
        ("新的长尾词", "core", "professional_long_tail"),
    ])])
    .await;
    let project_id = project(&state).await;
    let service = KeywordService::from_state(&state);
    service
        .add(project_id, vec![draft("工业除尘器")], now())
        .await
        .expect("预置已有词");

    let created = service
        .generate(
            project_id,
            KeywordGenerateOptions {
                kinds: vec![KeywordKind::Core],
                target_count: 5,
            },
            now(),
        )
        .await
        .expect("生成成功");
    assert_eq!(created.len(), 1);
    assert_eq!(created[0].text, "新的长尾词");
    assert_eq!(service.list(project_id).await.unwrap().len(), 2);
}

#[tokio::test]
async fn generate_rejects_compliance_violation_without_inserting() {
    let (state, _server, _secrets) = state_with_bodies(vec![keyword_json(&[(
        "保证排名第一的除尘器",
        "core",
        "category_awareness",
    )])])
    .await;
    let project_id = project(&state).await;
    let service = KeywordService::from_state(&state);

    let error = service
        .generate(
            project_id,
            KeywordGenerateOptions {
                kinds: vec![KeywordKind::Core],
                target_count: 5,
            },
            now(),
        )
        .await
        .expect_err("命中红线词必须拒绝");
    assert_eq!(error.code, "compliance/violation");
    assert!(!error.params["terms"].is_empty());
    assert!(service.list(project_id).await.unwrap().is_empty());
}

#[tokio::test]
async fn generate_without_secret_is_missing_secret() {
    let (state, _server, _secrets) = test_state(ScriptedTransport::new(vec![keyword_json(&[(
        "工业除尘器",
        "core",
        "category_awareness",
    )])]))
    .await;
    let project_id = project(&state).await;
    let error = KeywordService::from_state(&state)
        .generate(
            project_id,
            KeywordGenerateOptions {
                kinds: vec![KeywordKind::Core],
                target_count: 5,
            },
            now(),
        )
        .await
        .expect_err("没有 Key 必须报 llm/missing_secret");
    assert_eq!(error.code, "llm/missing_secret");
}
