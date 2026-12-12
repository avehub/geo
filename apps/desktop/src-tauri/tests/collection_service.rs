//! M3 采集读路径服务集成测试（Plan C M3–M7 第一段）。

mod support;

use chrono::Duration;
use geo_domain::{
    Citation, CollectionRecord, CollectionRecordDetail, CollectionRound, CollectionStatus,
    CollectionTask, EngineChannel, EngineId, EngineRun, FailureReason, IntentCategory, ProjectId,
    RecordFilter, RoundStatus, SampleSizeGrade, Sentiment, SourceType,
};
use geo_store::CollectionRepo;
use support::{now, sample_draft, test_state, OfflineTransport};

use geo_desktop_lib::services::{CollectionService, ProjectService};

async fn project(state: &geo_desktop_lib::state::AppState) -> ProjectId {
    ProjectService::new(state.pool.clone())
        .create_draft(&sample_draft(), now())
        .await
        .expect("建项目")
        .id
}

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
        engine_scope: vec![EngineId::Doubao, EngineId::Kimi],
        repeat_count: 1,
        planned_queries: 4,
        completed_queries: 3,
        failed_queries: 1,
        success_rate: 0.75,
        started_at: Some(now()),
        finished_at: Some(now() + Duration::seconds(60)),
        metric_spec_version: "geo-metrics-v1".to_string(),
        sample_size_grade: SampleSizeGrade::Sufficient,
        notes: None,
    }
}

fn record(id: &str, engine: EngineId, mentioned: bool) -> CollectionRecordDetail {
    CollectionRecordDetail {
        record: CollectionRecord {
            id: id.to_string(),
            round_id: "round-1".to_string(),
            prompt_id: format!("prompt-{id}"),
            prompt_text: "什么是脉冲布袋除尘器？".to_string(),
            intent: IntentCategory::CategoryAwareness,
            engine,
            model: "model-x".to_string(),
            channel: EngineChannel::OfficialApi,
            status: if mentioned {
                CollectionStatus::Succeeded
            } else {
                CollectionStatus::Failed
            },
            failure_reason: if mentioned {
                None
            } else {
                Some(FailureReason::Timeout)
            },
            mentioned,
            rank: if mentioned { Some(1) } else { None },
            sentiment: if mentioned {
                Some(Sentiment::Positive)
            } else {
                None
            },
            citation_count: if mentioned { 1 } else { 0 },
            collected_at: now() + Duration::seconds(if mentioned { 10 } else { 20 }),
            latency_ms: 2000,
            prompt_tokens: 100,
            completion_tokens: 50,
            repeat_index: 1,
        },
        answer_text: "回答全文".to_string(),
        citations: if mentioned {
            vec![Citation {
                url: "https://example.com/page".to_string(),
                domain: "example.com".to_string(),
                title: Some("页面".to_string()),
                source_type: SourceType::OwnedPage,
            }]
        } else {
            Vec::new()
        },
        screenshot_path: None,
    }
}

async fn seed(state: &geo_desktop_lib::state::AppState, project_id: ProjectId) {
    let repo = CollectionRepo::new(state.pool.clone());
    repo.insert_round(&round(project_id)).await.expect("轮次");
    repo.insert_engine_run(
        "round-1",
        &EngineRun {
            engine: EngineId::Doubao,
            channel: EngineChannel::OfficialApi,
            model: "model-x".to_string(),
            planned: 2,
            succeeded: 1,
            failed: 1,
            avg_latency_ms: 2000,
            prompt_tokens: 100,
            completion_tokens: 50,
        },
    )
    .await
    .expect("引擎汇总");
    repo.insert_task(&CollectionTask {
        id: "task-1".to_string(),
        round_id: "round-1".to_string(),
        prompt_id: "prompt-rec-1".to_string(),
        prompt_text: "什么是脉冲布袋除尘器？".to_string(),
        intent: IntentCategory::CategoryAwareness,
        engine: EngineId::Doubao,
        channel: EngineChannel::OfficialApi,
        status: CollectionStatus::Succeeded,
        attempt: 1,
        failure_reason: None,
        record_id: Some("rec-1".to_string()),
        queued_at: now(),
        finished_at: Some(now() + Duration::seconds(5)),
        latency_ms: Some(2000),
    })
    .await
    .expect("任务");
    repo.insert_record(&record("rec-1", EngineId::Doubao, true))
        .await
        .expect("记录一");
    repo.insert_record(&record("rec-2", EngineId::Kimi, false))
        .await
        .expect("记录二");
}

#[tokio::test]
async fn board_returns_rounds_and_usage_sums() {
    let (state, _server, _secrets) = test_state(OfflineTransport::new()).await;
    let project_id = project(&state).await;
    seed(&state, project_id).await;
    let board = CollectionService::from_state(&state)
        .board(project_id)
        .await
        .expect("board");
    assert_eq!(board.rounds.len(), 1);
    assert_eq!(board.usage.rows.len(), 1);
    assert_eq!(board.usage.total_queries, 4);
    assert_eq!(board.usage.total_tokens, 150);
    assert!(!board.usage.quota_exceeded);
}

#[tokio::test]
async fn round_get_returns_engine_runs_and_tasks() {
    let (state, _server, _secrets) = test_state(OfflineTransport::new()).await;
    let project_id = project(&state).await;
    seed(&state, project_id).await;
    let detail = CollectionService::from_state(&state)
        .round_get("round-1".to_string())
        .await
        .expect("轮次详情");
    assert_eq!(detail.engines.len(), 1);
    assert_eq!(detail.tasks.len(), 1);
    assert_eq!(detail.round.id, "round-1");
}

#[tokio::test]
async fn record_list_applies_and_filters() {
    let (state, _server, _secrets) = test_state(OfflineTransport::new()).await;
    let project_id = project(&state).await;
    seed(&state, project_id).await;
    let service = CollectionService::from_state(&state);
    assert_eq!(
        service
            .record_list("round-1".to_string(), RecordFilter::default())
            .await
            .unwrap()
            .len(),
        2
    );
    assert_eq!(
        service
            .record_list(
                "round-1".to_string(),
                RecordFilter {
                    engine: Some(EngineId::Doubao),
                    ..Default::default()
                }
            )
            .await
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        service
            .record_list(
                "round-1".to_string(),
                RecordFilter {
                    mentioned: Some(false),
                    ..Default::default()
                }
            )
            .await
            .unwrap()[0]
            .id,
        "rec-2"
    );
}

#[tokio::test]
async fn record_get_returns_answer_and_citations() {
    let (state, _server, _secrets) = test_state(OfflineTransport::new()).await;
    let project_id = project(&state).await;
    seed(&state, project_id).await;
    let detail = CollectionService::from_state(&state)
        .record_get("rec-1".to_string())
        .await
        .expect("证据");
    assert_eq!(detail.record.id, "rec-1");
    assert_eq!(detail.answer_text, "回答全文");
    assert_eq!(detail.citations.len(), 1);
    assert_eq!(detail.citations[0].domain, "example.com");
}

#[tokio::test]
async fn unknown_round_and_record_are_invalid_id() {
    let (state, _server, _secrets) = test_state(OfflineTransport::new()).await;
    let service = CollectionService::from_state(&state);
    let round_error = service
        .round_get("missing".to_string())
        .await
        .expect_err("未知轮次");
    assert_eq!(round_error.params["field"], "round_id");
    let record_error = service
        .record_get("missing".to_string())
        .await
        .expect_err("未知证据");
    assert_eq!(record_error.params["field"], "record_id");
}

#[tokio::test]
async fn missing_project_is_project_not_found() {
    let (state, _server, _secrets) = test_state(OfflineTransport::new()).await;
    let error = CollectionService::from_state(&state)
        .board(ProjectId::new())
        .await
        .expect_err("未知项目");
    assert_eq!(error.code, "project/not_found");
}

// ---------------------------------------------------------------------------
// `collection_task_delete`：任务队列批量删除（第 122 条命令）
//
// 契约与 demo（`ui/src/demo/handlers/collection.ts::collectionTaskDelete`）逐字对齐：
// 空清单 / 认不出的 id / 别项目的 id ⇒ `validation/failed`；queued / running ⇒
// `state/conflict`；终态（succeeded / failed / skipped）都可删；证据不级联删；
// 删完按剩余任务重算轮次口径。
// ---------------------------------------------------------------------------

/// 删除链路专用轮次：一轮里 5 条任务正好覆盖 5 个状态。
fn delete_round(project_id: ProjectId) -> CollectionRound {
    CollectionRound {
        id: "round-del".to_string(),
        project_id: project_id.to_string(),
        prompt_set_id: "set-1".to_string(),
        prompt_set_label: "核心题库".to_string(),
        prompt_set_version: 1,
        label: "第 2 轮 · 删除链路".to_string(),
        round_index: 2,
        status: RoundStatus::Running,
        engine_scope: vec![EngineId::Doubao, EngineId::Kimi],
        repeat_count: 1,
        planned_queries: 5,
        completed_queries: 3,
        failed_queries: 2,
        success_rate: 0.2,
        started_at: Some(now()),
        finished_at: None,
        metric_spec_version: "geo-metrics-v1".to_string(),
        sample_size_grade: SampleSizeGrade::Insufficient,
        notes: None,
    }
}

/// 删除链路用的任务行（挂在 `round-del` 上）。
fn delete_task(
    id: &str,
    prompt_id: &str,
    engine: EngineId,
    status: CollectionStatus,
    record_id: Option<&str>,
) -> CollectionTask {
    let terminal = matches!(
        status,
        CollectionStatus::Succeeded | CollectionStatus::Failed | CollectionStatus::Skipped
    );
    CollectionTask {
        id: id.to_string(),
        round_id: "round-del".to_string(),
        prompt_id: prompt_id.to_string(),
        prompt_text: format!("{prompt_id} 的问题"),
        intent: IntentCategory::CategoryAwareness,
        engine,
        channel: EngineChannel::OfficialApi,
        status,
        attempt: 1,
        failure_reason: (status == CollectionStatus::Failed).then_some(FailureReason::Timeout),
        record_id: record_id.map(str::to_string),
        queued_at: now(),
        finished_at: terminal.then(now),
        latency_ms: terminal.then_some(1000),
    }
}

/// 删除链路用的一条成功证据（挂在 `round-del` 上），用来验「不级联删」。
fn delete_record(id: &str) -> CollectionRecordDetail {
    CollectionRecordDetail {
        record: CollectionRecord {
            id: id.to_string(),
            round_id: "round-del".to_string(),
            prompt_id: "prompt-del-1".to_string(),
            prompt_text: "什么是脉冲布袋除尘器？".to_string(),
            intent: IntentCategory::CategoryAwareness,
            engine: EngineId::Doubao,
            model: "model-x".to_string(),
            channel: EngineChannel::OfficialApi,
            status: CollectionStatus::Succeeded,
            failure_reason: None,
            mentioned: true,
            rank: Some(1),
            sentiment: Some(Sentiment::Positive),
            citation_count: 1,
            collected_at: now(),
            latency_ms: 1000,
            prompt_tokens: 100,
            completion_tokens: 50,
            repeat_index: 1,
        },
        answer_text: "回答全文".to_string(),
        citations: vec![Citation {
            url: "https://example.com/page".to_string(),
            domain: "example.com".to_string(),
            title: Some("页面".to_string()),
            source_type: SourceType::OwnedPage,
        }],
        screenshot_path: None,
    }
}

/// 种一轮「5 条任务 + 1 条证据」的删除现场，返回宿主项目 id。
async fn seed_delete_round(state: &geo_desktop_lib::state::AppState) -> ProjectId {
    let project_id = project(state).await;
    let repo = CollectionRepo::new(state.pool.clone());
    repo.insert_round(&delete_round(project_id))
        .await
        .expect("轮次");
    repo.insert_record(&delete_record("rec-del-1"))
        .await
        .expect("证据");
    for task in [
        delete_task(
            "task-del-succeeded",
            "prompt-del-1",
            EngineId::Doubao,
            CollectionStatus::Succeeded,
            Some("rec-del-1"),
        ),
        delete_task(
            "task-del-failed",
            "prompt-del-2",
            EngineId::Doubao,
            CollectionStatus::Failed,
            None,
        ),
        delete_task(
            "task-del-skipped",
            "prompt-del-3",
            EngineId::Kimi,
            CollectionStatus::Skipped,
            None,
        ),
        delete_task(
            "task-del-queued",
            "prompt-del-4",
            EngineId::Kimi,
            CollectionStatus::Queued,
            None,
        ),
        delete_task(
            "task-del-running",
            "prompt-del-5",
            EngineId::Doubao,
            CollectionStatus::Running,
            None,
        ),
    ] {
        repo.insert_task(&task).await.expect("任务");
    }
    project_id
}

/// 另一个项目 + 另一轮 + 一条终态任务：验「别项目的任务 id 不许删」。
///
/// 🔴 id 用 UUID 形状（与生产一致），**不要**写成 `task-foreign` 这种字面量：
/// `error.rs::redact` 会把错误 params 里形如 `sk-…` 的片段抹成 `***`（规则 3 的泄漏面），
/// `ta|sk-foreign` 正好命中，`value` 断言会莫名其妙变成 `"ta***"`。
const FOREIGN_TASK_ID: &str = "9f0d5a2c-6c3f-4b8e-9a41-7d2c5e8b1f60";

async fn seed_foreign_task(state: &geo_desktop_lib::state::AppState) -> (ProjectId, String) {
    let project_id = project(state).await;
    let repo = CollectionRepo::new(state.pool.clone());
    let mut round = delete_round(project_id);
    round.id = "round-foreign".to_string();
    round.round_index = 1;
    repo.insert_round(&round).await.expect("别项目轮次");
    let mut task = delete_task(
        FOREIGN_TASK_ID,
        "prompt-foreign",
        EngineId::Kimi,
        CollectionStatus::Failed,
        None,
    );
    task.round_id = "round-foreign".to_string();
    repo.insert_task(&task).await.expect("别项目任务");
    (project_id, task.id)
}

/// 用例 1：删两条终态任务 ⇒ 回删除数、任务取不到、轮次口径按剩余任务重算。
#[tokio::test]
async fn collection_task_delete_removes_terminal_tasks_and_recomputes_the_round() {
    let (state, _server, _secrets) = test_state(OfflineTransport::new()).await;
    let project_id = seed_delete_round(&state).await;
    let service = CollectionService::from_state(&state);

    let deleted = service
        .delete_tasks(
            project_id,
            vec![
                "task-del-failed".to_string(),
                "task-del-skipped".to_string(),
            ],
        )
        .await
        .expect("删两条终态任务");
    assert_eq!(deleted, 2, "返回删除数");

    let repo = CollectionRepo::new(state.pool.clone());
    for id in ["task-del-failed", "task-del-skipped"] {
        assert!(
            repo.task(id).await.expect("查询任务").is_none(),
            "{id} 应该已被删掉"
        );
    }

    // 轮次口径与**剩余任务**一致（recompute_round 的效果，不写死数字）。
    let remaining = repo.tasks("round-del").await.expect("剩余任务");
    assert_eq!(remaining.len(), 3);
    let expected_completed = remaining
        .iter()
        .filter(|task| {
            matches!(
                task.status,
                CollectionStatus::Succeeded | CollectionStatus::Failed | CollectionStatus::Skipped
            )
        })
        .count();
    let expected_failed = remaining
        .iter()
        .filter(|task| {
            matches!(
                task.status,
                CollectionStatus::Failed | CollectionStatus::Skipped
            )
        })
        .count();
    let round = service
        .round_get("round-del".to_string())
        .await
        .expect("轮次详情")
        .round;
    assert_eq!(round.completed_queries, expected_completed as i32);
    assert_eq!(round.failed_queries, expected_failed as i32);
    assert_eq!(round.failed_queries, 0, "失败与跳过都删掉了");
    assert_eq!(round.completed_queries, 1, "只剩一条成功任务");
    // ⚠️ `planned_queries` **不会**跟着缩：`CollectionRepo::update_round` 的 SET 列表里
    // 没有这一列（既有行为，`recompute_round` 只改内存里的值），所以删任务后轮次仍是
    // 「计划 5 / 完成 1」，而 `success_rate` 用的是重算后的分母（1/3）。这里按现状钉住，
    // 若哪天把该列纳入 UPDATE，本断言会红——那是有意为之的口径变更，请同步差异台账。
    assert_eq!(round.planned_queries, 5);
    assert!((round.success_rate - 1.0 / 3.0).abs() < f64::EPSILON);
}

/// 用例 2：含 queued / running ⇒ `state/conflict`，且**整批不删**（校验先于删除）。
#[tokio::test]
async fn collection_task_delete_rejects_queued_and_running_without_touching_the_batch() {
    let (state, _server, _secrets) = test_state(OfflineTransport::new()).await;
    let project_id = seed_delete_round(&state).await;
    let service = CollectionService::from_state(&state);

    for (pending_id, status) in [
        ("task-del-queued", "queued"),
        ("task-del-running", "running"),
    ] {
        // 批里同时带一条**可删**的终态任务：冲突时整批都不该动。
        let error = service
            .delete_tasks(
                project_id,
                vec!["task-del-failed".to_string(), pending_id.to_string()],
            )
            .await
            .expect_err("排队 / 进行中不许删");
        assert_eq!(error.code, "state/conflict");
        assert_eq!(error.params["reason"], "not_allowed");
        assert_eq!(error.params["value"], status);

        let repo = CollectionRepo::new(state.pool.clone());
        for id in ["task-del-failed", pending_id] {
            assert!(
                repo.task(id).await.expect("查询任务").is_some(),
                "整批不删：{id} 仍在队列里"
            );
        }
    }
}

/// 用例 3：认不出的 id ⇒ `validation/failed` + field=task_ids + reason=invalid_id + value=该 id。
#[tokio::test]
async fn collection_task_delete_rejects_unknown_ids() {
    let (state, _server, _secrets) = test_state(OfflineTransport::new()).await;
    let project_id = seed_delete_round(&state).await;

    let error = CollectionService::from_state(&state)
        .delete_tasks(project_id, vec!["nope".to_string()])
        .await
        .expect_err("认不出的 id");
    assert_eq!(error.code, "validation/failed");
    assert_eq!(error.params["field"], "task_ids");
    assert_eq!(error.params["reason"], "invalid_id");
    assert_eq!(error.params["value"], "nope");
}

/// 用例 4：别项目的任务 id ⇒ 同「认不出」（`invalid_id`），且不删对方项目的任务。
#[tokio::test]
async fn collection_task_delete_rejects_ids_from_another_project() {
    let (state, _server, _secrets) = test_state(OfflineTransport::new()).await;
    let project_id = seed_delete_round(&state).await;
    let (_foreign_project, foreign_task) = seed_foreign_task(&state).await;

    let error = CollectionService::from_state(&state)
        .delete_tasks(project_id, vec![foreign_task.clone()])
        .await
        .expect_err("别项目的任务");
    assert_eq!(error.code, "validation/failed");
    assert_eq!(error.params["field"], "task_ids");
    assert_eq!(error.params["reason"], "invalid_id");
    assert_eq!(error.params["value"], foreign_task);

    assert!(
        CollectionRepo::new(state.pool.clone())
            .task(&foreign_task)
            .await
            .expect("查询任务")
            .is_some(),
        "别项目的任务不受影响"
    );
}

/// 用例 5：空清单 ⇒ `validation/failed` + field=task_ids + reason=empty。
#[tokio::test]
async fn collection_task_delete_rejects_an_empty_id_list() {
    let (state, _server, _secrets) = test_state(OfflineTransport::new()).await;
    let project_id = seed_delete_round(&state).await;

    let error = CollectionService::from_state(&state)
        .delete_tasks(project_id, Vec::new())
        .await
        .expect_err("空清单");
    assert_eq!(error.code, "validation/failed");
    assert_eq!(error.params["field"], "task_ids");
    assert_eq!(error.params["reason"], "empty");
}

/// 用例 6：同一条 id 写两遍 ⇒ 去重后只删一次，返回 1。
#[tokio::test]
async fn collection_task_delete_dedupes_repeated_ids() {
    let (state, _server, _secrets) = test_state(OfflineTransport::new()).await;
    let project_id = seed_delete_round(&state).await;

    let deleted = CollectionService::from_state(&state)
        .delete_tasks(
            project_id,
            vec!["task-del-failed".to_string(), "task-del-failed".to_string()],
        )
        .await
        .expect("重复 id 去重");
    assert_eq!(deleted, 1);
}

/// 用例 7：删成功任务不级联删证据——`collection_record_get` 链路仍取得到记录与引用。
#[tokio::test]
async fn collection_task_delete_keeps_evidence_records() {
    let (state, _server, _secrets) = test_state(OfflineTransport::new()).await;
    let project_id = seed_delete_round(&state).await;
    let service = CollectionService::from_state(&state);

    let deleted = service
        .delete_tasks(project_id, vec!["task-del-succeeded".to_string()])
        .await
        .expect("删成功任务");
    assert_eq!(deleted, 1);
    assert!(CollectionRepo::new(state.pool.clone())
        .task("task-del-succeeded")
        .await
        .expect("查询任务")
        .is_none());

    let detail = service
        .record_get("rec-del-1".to_string())
        .await
        .expect("证据不级联删");
    assert_eq!(detail.record.id, "rec-del-1");
    assert_eq!(detail.answer_text, "回答全文");
    assert_eq!(detail.citations.len(), 1);
    assert_eq!(
        service
            .record_list("round-del".to_string(), RecordFilter::default())
            .await
            .expect("证据列表")
            .len(),
        1,
        "轮次里的证据一条没少"
    );
}

/// 校验按**入参顺序**报第一条：冲突在前报冲突，认不出在前报认不出（与 demo 单趟循环同序）。
#[tokio::test]
async fn collection_task_delete_reports_the_first_offending_id_in_input_order() {
    let (state, _server, _secrets) = test_state(OfflineTransport::new()).await;
    let project_id = seed_delete_round(&state).await;
    let service = CollectionService::from_state(&state);

    let conflict_first = service
        .delete_tasks(
            project_id,
            vec!["task-del-queued".to_string(), "nope".to_string()],
        )
        .await
        .expect_err("冲突在前");
    assert_eq!(conflict_first.code, "state/conflict");
    assert_eq!(conflict_first.params["value"], "queued");

    let unknown_first = service
        .delete_tasks(
            project_id,
            vec!["nope".to_string(), "task-del-queued".to_string()],
        )
        .await
        .expect_err("认不出在前");
    assert_eq!(unknown_first.code, "validation/failed");
    assert_eq!(unknown_first.params["value"], "nope");
}
