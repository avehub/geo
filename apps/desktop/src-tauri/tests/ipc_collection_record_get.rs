//! `collection_record_get` 的 IPC 参数形状回归（2026-12-18 用户报障）。
//!
//! 采集页「任务队列 → 看证据」在桌面端弹：
//! `invalid args \`record_id\` for command \`collection_record_get\`: … missing required key record_id`。
//! 根因不在 Rust（形参一直叫 `record_id`），而在前端 wrapper 发的是 `{ id }`；demo handler
//! 当年也读 `args.id` ⇒ demo 全绿、桌面端必炸。与 `ipc_llm_models_list.rs`（2026-11-06 的
//! `missing required key query`）同一族，所以同样**直接走 Tauri mock runtime 调真实命令**：
//! 只有这一层能钉住宏展开后的参数键名，service 单测与前端单测都看不见它。
//!
//! 前端修好后，本文件的两条断言分别是「新键名通」与「旧键名红」——后者是刻意留的护栏：
//! 谁再把 wrapper 改回 `{ id }`，这里会先红，而不是等用户在桌面端点出来。

mod support;

use geo_domain::{
    CollectionRecord, CollectionRecordDetail, CollectionRound, CollectionStatus, EngineChannel,
    EngineId, IntentCategory, ProjectId, RoundStatus, SampleSizeGrade,
};
use geo_store::CollectionRepo;
use support::{now, sample_draft, test_state, OfflineTransport};

use geo_desktop_lib::services::ProjectService;

fn round(project_id: ProjectId) -> CollectionRound {
    CollectionRound {
        id: "round-1".to_string(),
        project_id: project_id.to_string(),
        prompt_set_id: "set-1".to_string(),
        prompt_set_label: "核心题库".to_string(),
        prompt_set_version: 1,
        label: "第 1 轮 · 基线体检".to_string(),
        round_index: 1,
        status: RoundStatus::Succeeded,
        engine_scope: vec![EngineId::Doubao],
        repeat_count: 1,
        planned_queries: 1,
        completed_queries: 1,
        failed_queries: 0,
        success_rate: 1.0,
        started_at: Some(now()),
        finished_at: Some(now()),
        metric_spec_version: "geo-metrics-v1".to_string(),
        sample_size_grade: SampleSizeGrade::Sufficient,
        notes: None,
    }
}

fn record() -> CollectionRecordDetail {
    CollectionRecordDetail {
        record: CollectionRecord {
            id: "rec-1".to_string(),
            round_id: "round-1".to_string(),
            prompt_id: "prompt-rec-1".to_string(),
            prompt_text: "什么是脉冲布袋除尘器？".to_string(),
            intent: IntentCategory::CategoryAwareness,
            engine: EngineId::Doubao,
            model: "model-x".to_string(),
            channel: EngineChannel::OfficialApi,
            status: CollectionStatus::Succeeded,
            failure_reason: None,
            mentioned: true,
            rank: Some(1),
            sentiment: None,
            citation_count: 0,
            collected_at: now(),
            latency_ms: 2000,
            prompt_tokens: 100,
            completion_tokens: 50,
            repeat_index: 1,
        },
        answer_text: "回答全文".to_string(),
        citations: Vec::new(),
        screenshot_path: None,
    }
}

// 🔴 必须 `multi_thread`：`tauri::test::get_ipc_response` 是**同步阻塞**等命令回话的，
// 而命令体要读 sqlx（连接的驱动任务长在测试 runtime 上）。单线程 runtime 下唯一的 worker
// 被 `recv()` 占住 ⇒ 池永远等不到连接，实测报 `io/failed reason=pool timed out …`
// （`ipc_llm_models_list.rs` 不碰库，所以它用默认单线程也没事）。同 `remote_service.rs` 的口径。
#[tokio::test(flavor = "multi_thread")]
async fn collection_record_get_takes_record_id_and_rejects_the_old_id_key() {
    let (state, _server, _secrets) = test_state(OfflineTransport::new()).await;
    let project_id = ProjectService::new(state.pool.clone())
        .create_draft(&sample_draft(), now())
        .await
        .expect("建项目")
        .id;
    let repo = CollectionRepo::new(state.pool.clone());
    repo.insert_round(&round(project_id)).await.expect("轮次");
    repo.insert_record(&record()).await.expect("证据记录");

    let app = tauri::test::mock_builder()
        .manage(state)
        // 只挂这一条命令：测试 crate 里展开的宏直接绑定 MockRuntime；
        // 与 `ipc/mod.rs` 的 `generate_handler![]` 花的是同一个命令宏。
        .invoke_handler(tauri::generate_handler![
            geo_desktop_lib::ipc::collection::collection_record_get
        ])
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .expect("mock app");
    let webview = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .expect("mock webview");

    // 逐字模拟 `apps/desktop/ui/src/api/collection.ts` 的 collectionRecordGet。
    let invoke = |body: serde_json::Value| {
        tauri::test::get_ipc_response(
            &webview,
            tauri::webview::InvokeRequest {
                cmd: "collection_record_get".into(),
                callback: tauri::ipc::CallbackFn(0),
                error: tauri::ipc::CallbackFn(1),
                url: "tauri://localhost".parse().expect("测试 URL"),
                body: tauri::ipc::InvokeBody::Json(body),
                headers: Default::default(),
                invoke_key: tauri::test::INVOKE_KEY.to_string(),
            },
        )
    };

    let response = invoke(serde_json::json!({ "record_id": "rec-1" }))
        .expect("命令必须接受前端发送的 record_id");
    let detail: CollectionRecordDetail = response.deserialize().expect("证据详情");
    assert_eq!(detail.record.id, "rec-1");
    assert_eq!(detail.answer_text, "回答全文");

    // 旧键名必须被拒，且拒的理由正是用户报障里那一句（键名漂回去时这里先红）。
    let rejected = invoke(serde_json::json!({ "id": "rec-1" }))
        .expect_err("发 { id } 时 Tauri 必须报参数缺失，不能静默成功");
    let message = rejected.as_str().unwrap_or_default();
    assert!(
        message.contains("missing required key record_id"),
        "错误串应点名缺失的键：{message}"
    );
}
