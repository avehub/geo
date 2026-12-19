import { useMemo, useState } from 'react';
import {
  Alert,
  App,
  Button,
  Card,
  Col,
  Descriptions,
  Empty,
  Progress,
  Row,
  Select,
  Space,
  Table,
  Tag,
  Typography,
} from 'antd';
import { ApiOutlined, PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';

import * as collection from '../api/collection';
import { runtime } from '../api/runtime';
import { availableEngines } from '../api/build-flavor';
import {
  engineAccessState,
  keychainFailedEngines,
  loginRequiredEngines,
} from '../api/engine-access';
import { describeIpcError } from '../api/errors';
import type {
  EngineId,
  EngineRun,
  RecordFilter,
  UsageRow,
} from '../api/types';
import { isKeychainFailureReason } from '../api/types-collection';
import CollectionMatrix from '../components/CollectionMatrix';
import CollectionTaskTable from '../components/CollectionTaskTable';
import EngineAccessModal from '../components/EngineAccessModal';
import { useEngineAccessStatus } from '../components/use-engine-access';
import EvidenceDrawer from '../components/EvidenceDrawer';
import EvidenceTable from '../components/EvidenceTable';
import PageHeader from '../components/ui/PageHeader';
import StartRoundModal from '../components/StartRoundModal';
import { countText, dateTimeText, latencyText, percentText, tokensText } from '../components/format';
import { enumLabel } from '../i18n/enum-label';

/**
 * M3 多引擎采集：轮次列表、各引擎执行情况、任务队列（失败可单独重跑）、
 * 原始证据（可下钻到回答全文与引用链接）与用量看板。
 *
 * 2026-11-19 产品裁定：演示提示已全部移除；页面只保留运行时中立说明
 * （例如浏览器通道没有 token 记账）。
 */
export default function CollectionPage() {
  const { id: projectId = '' } = useParams();
  const { t } = useTranslation();
  const { message, modal } = App.useApp();
  const queryClient = useQueryClient();

  const [roundId, setRoundId] = useState<string | null>(null);
  const [filters, setFilters] = useState<RecordFilter>({});
  const [evidenceId, setEvidenceId] = useState<string | null>(null);
  const [startOpen, setStartOpen] = useState(false);
  const [accessOpen, setAccessOpen] = useState(false);
  const [accessEngine, setAccessEngine] = useState<EngineId | null>(null);
  // 任务队列里勾选的任务 id。`preserveSelectedRowKeys` 让翻页也不丢选择，代价是**切轮次与
  // 删除成功之后必须显式清空**，否则会把上一轮的 id 带进下一轮的删除请求。
  const [selectedTaskIds, setSelectedTaskIds] = useState<string[]>([]);

  const engines = useMemo(() => [...availableEngines()], []);

  /** 打开接入弹窗；`engine` 非空时直接展开那一家。 */
  const openAccess = (engine: EngineId | null = null) => {
    setAccessEngine(engine);
    setAccessOpen(true);
  };

  const boardQuery = useQuery({
    queryKey: ['collection-board', projectId],
    queryFn: () => collection.collectionBoard(projectId),
    enabled: projectId !== '',
  });

  const rounds = boardQuery.data?.rounds ?? [];
  // 上次退出时未跑完的轮次：启动不再自动解密续跑，页面要给出非阻塞的「待继续」说明。
  const pendingRounds = rounds.filter(
    (round) => round.status === 'queued' || round.status === 'running',
  );
  // 默认选中最后一轮（`roundsOf` 按 round_index 升序 ⇒ 最后一条就是最新那轮）。
  const selectedRoundId = roundId ?? rounds[rounds.length - 1]?.id ?? null;

  const detailQuery = useQuery({
    queryKey: ['collection-round', selectedRoundId],
    queryFn: () => collection.collectionRoundGet(selectedRoundId ?? ''),
    enabled: selectedRoundId !== null,
  });

  const recordsQuery = useQuery({
    queryKey: ['collection-records', selectedRoundId, filters],
    queryFn: () => collection.collectionRecordList(selectedRoundId ?? '', filters),
    enabled: selectedRoundId !== null,
  });

  // 矩阵回答的是“这一轮每个引擎覆盖了哪些意图”，与证据表的筛选无关；
  // 单独取一份不带筛选的记录，避免选了引擎后矩阵跟着缩成一两行。
  const allRecordsQuery = useQuery({
    queryKey: ['collection-records', selectedRoundId, {}],
    queryFn: () => collection.collectionRecordList(selectedRoundId ?? '', {}),
    enabled: selectedRoundId !== null,
  });

  const invalidateAll = () => {
    void queryClient.invalidateQueries({ queryKey: ['collection-board', projectId] });
    void queryClient.invalidateQueries({ queryKey: ['collection-round', selectedRoundId] });
    void queryClient.invalidateQueries({ queryKey: ['collection-records', selectedRoundId] });
  };

  const retryMutation = useMutation({
    mutationFn: (taskId: string) => collection.collectionTaskRetry(taskId),
    // 🔴 重跑**不等于**成功（2026-12-12 报障）：接入没修好时后端回的任务仍是 `failed`
    // （只把 attempt +1、失败原因留着）。原来无条件报「重跑完成」，界面上就成了
    // 「顶部说成功 + 行里还是失败」的自相矛盾。这里按**后端回的那个状态**分支说话。
    onSuccess: (task) => {
      if (task.status === 'succeeded') {
        message.success(t('collection.tasks.retryOk'));
      } else {
        message.warning(
          t('collection.tasks.retryFailed', {
            reason:
              task.failure_reason !== null
                ? enumLabel(t, 'collection.failureReasons', task.failure_reason)
                : enumLabel(t, 'collection.taskStatuses', task.status),
          }),
        );
      }
      invalidateAll();
    },
    onError: (error) => {
      // 「演示数据未收录这条任务的重跑结果」是 `state/conflict`，词典渲染出来对用户没意义
      // ⇒ 这一支单独给一句人话（判据见 `demo/handlers/collection.ts` 的 value=no_demo_outcome）。
      const conflict = describeIpcError(error, t);
      message.error(
        conflict.includes('no_demo_outcome') ? t('collection.tasks.retryUnavailable') : conflict,
      );
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (taskIds: string[]) => collection.collectionTaskDelete(projectId, taskIds),
    onSuccess: (deleted) => {
      message.success(t('collection.tasks.deleteOk', { count: deleted }));
      setSelectedTaskIds([]);
      invalidateAll();
    },
    onError: (error) => message.error(describeIpcError(error, t)),
  });

  /**
   * 批量删除所选任务的确认弹窗。
   *
   * 只删终态任务：排队中 / 进行中的行在 `getCheckboxProps` 里就勾不动，后端也会以
   * `state/conflict` 拒（删在跑的任务会把执行中的轮次掏空）。证据不级联删。
   */
  function confirmDeleteSelected() {
    const taskIds = [...selectedTaskIds];
    modal.confirm({
      title: t('collection.tasks.deleteConfirmTitle'),
      content: t('collection.tasks.deleteConfirmContent', { count: taskIds.length }),
      okText: t('common.delete'),
      okButtonProps: { danger: true },
      cancelText: t('common.cancel'),
      onOk: () => deleteMutation.mutateAsync(taskIds),
    });
  }

  const round = detailQuery.data?.round ?? null;
  const usage = boardQuery.data?.usage ?? null;
  const quotaPercent = useMemo(() => {
    if (!usage || usage.quota_queries === null || usage.quota_queries === 0) return 0;
    return Math.min(100, Math.round((usage.total_queries / usage.quota_queries) * 100));
  }, [usage]);

  const tasks = detailQuery.data?.tasks ?? [];
  // 「需要登录」不是异常，是接入没做完：聚合成一条提示，并把入口指到对应引擎。
  const loginFailed = tasks.filter(
    (task) => task.status === 'failed' && task.failure_reason === 'login_required',
  );
  const loginFailedEngines = loginRequiredEngines(loginFailed);
  // 「钥匙串读取失败」是另一种堵法：Key 在钥匙串里、这一次没读出来（重编过应用、授权框被取消
  // 或超时）。它**不吃**「引擎已接入就收起」那套收敛——接入状态明明是已接入，收掉等于谎报；
  // 修法是到接入弹窗里重存一次 Key（重建本机授权）或重启应用，所以横幅常驻到任务重跑成功。
  const keychainFailed = tasks.filter(
    (task) => task.status === 'failed' && isKeychainFailureReason(task.failure_reason),
  );
  const keychainFailedEnginesList = keychainFailedEngines(keychainFailed);

  // 除了「引擎接入」「排一轮」两个弹窗，**有登录失败任务时也要查**：横幅得知道 Key 补上没有。
  // `secret_status` 只读钥匙串**元数据**（exists），不解密、也不弹系统授权框 ⇒ 默认查是安全的。
  // ⚠ 这个 hook 必须在 `loginFailed` 算完之后调用，但仍要在下面那个提前 return 之前
  //   （React 的 hook 顺序不能随渲染分支变化）。
  const accessStatus = useEngineAccessStatus(
    engines,
    accessOpen || startOpen || loginFailed.length > 0,
  );
  // 🔴 横幅的收敛条件（2026-12-12 报障）：涉及的引擎**全都就绪**才收起，否则用户补完 Key
  // 仍看着「有 N 条任务因需要登录失败」，会以为刚才那把 Key 没生效。
  // 元宝是 `browser_login`：扫码登录态在本机校验不了，`engineAccessState` 恒回 'browser_login'
  // （≠ 'ready'）⇒ 它的横幅保留到重跑成功为止，这是刻意的（收起等于谎报已登录）。
  const loginBannerVisible =
    loginFailed.length > 0 &&
    loginFailedEngines.some(
      (engine) =>
        engineAccessState(engine, (provider) => accessStatus.byProvider[provider], {
          currentModelProvider: accessStatus.currentModelProvider,
        }) !== 'ready',
    );

  if (boardQuery.isError) {
    return (
      <Alert type="error" showIcon message={describeIpcError(boardQuery.error, t)} />
    );
  }

  return (
    <div>
      <PageHeader
        title={t('collection.title')}
        description={t('collection.subtitle')}
        actions={
          <>
            <Button icon={<ApiOutlined />} onClick={() => openAccess()}>
              {t('collection.access.open')}
            </Button>
            <Button icon={<ReloadOutlined />} onClick={invalidateAll}>
              {t('common.refresh')}
            </Button>
            <Button type="primary" icon={<PlusOutlined />} onClick={() => setStartOpen(true)}>
              {t('collection.board.start')}
            </Button>
          </>
        }
      />

      <Card
        size="small"
        style={{ marginBottom: 12 }}
        title={t('collection.board.rounds')}
        extra={
          <Select
            style={{ width: 280 }}
            value={selectedRoundId ?? undefined}
            placeholder={t('collection.round.label')}
            onChange={(value) => {
              setRoundId(value);
              setFilters({});
              // 勾选是按任务 id 记的，跨轮次没有意义 ⇒ 换轮次就清空。
              setSelectedTaskIds([]);
            }}
            options={rounds.map((entry) => ({
              value: entry.id,
              label: `${entry.label} · ${enumLabel(t, 'collection.statuses', entry.status)}`,
            }))}
          />
        }
      >
        {detailQuery.isError ? (
          <Alert type="error" showIcon message={describeIpcError(detailQuery.error, t)} />
        ) : round === null ? (
          <Empty description={t('collection.board.empty')} />
        ) : (
          <>
            {round.status === 'queued' && (
              <Alert
                type="warning"
                showIcon
                style={{ marginBottom: 8 }}
                message={t('collection.round.notStartedLive')}
              />
            )}
            {round.status === 'running' && (
              <Alert type="info" showIcon style={{ marginBottom: 8 }} message={t('collection.round.running')} />
            )}
            <Descriptions size="small" column={4}>
              <Descriptions.Item label={t('collection.round.promptSet')}>
                {`${round.prompt_set_label} (v${round.prompt_set_version})`}
              </Descriptions.Item>
              <Descriptions.Item label={t('collection.round.grade')}>
                <Tag>{enumLabel(t, 'common.sampleSizeGrades', round.sample_size_grade)}</Tag>
              </Descriptions.Item>
              <Descriptions.Item label={t('collection.round.metricSpec')}>
                {round.metric_spec_version}
              </Descriptions.Item>
              <Descriptions.Item label={t('collection.round.engines')}>
                <Space size={4} wrap>
                  {round.engine_scope.map((engine) => (
                    <Tag key={engine}>{enumLabel(t, 'collection.engines', engine)}</Tag>
                  ))}
                </Space>
              </Descriptions.Item>
              <Descriptions.Item label={t('collection.round.repeatCount')}>{round.repeat_count}</Descriptions.Item>
              <Descriptions.Item label={t('collection.round.successRate')}>
                {percentText(round.success_rate)}
              </Descriptions.Item>
              <Descriptions.Item label={t('collection.round.plannedQueries')}>
                {round.planned_queries}
              </Descriptions.Item>
              <Descriptions.Item label={t('collection.round.completedQueries')}>
                {round.completed_queries}
              </Descriptions.Item>
              <Descriptions.Item label={t('collection.round.failedQueries')}>
                {round.failed_queries}
              </Descriptions.Item>
              <Descriptions.Item label={t('collection.round.startedAt')}>
                {dateTimeText(round.started_at) || '—'}
              </Descriptions.Item>
              <Descriptions.Item label={t('collection.round.finishedAt')}>
                {dateTimeText(round.finished_at) || '—'}
              </Descriptions.Item>
              <Descriptions.Item label={t('collection.round.notes')}>
                {round.notes ?? '—'}
              </Descriptions.Item>
            </Descriptions>
            {round.repeat_count > 1 && (
              <Typography.Paragraph type="secondary" style={{ fontSize: 12, marginTop: 8, marginBottom: 0 }}>
                {t('collection.round.repeatNote', { times: round.repeat_count })}
              </Typography.Paragraph>
            )}
          </>
        )}
      </Card>

      {allRecordsQuery.data !== undefined && allRecordsQuery.data.length > 0 ? (
        <div style={{ marginBottom: 12 }}>
          <CollectionMatrix records={allRecordsQuery.data} />
        </div>
      ) : null}

      <Row gutter={12}>
        <Col span={12}>
          <Card size="small" title={t('collection.engineRuns.title')} style={{ marginBottom: 12 }}>
            <Table<EngineRun>
              size="small"
              rowKey="engine"
              pagination={false}
              dataSource={detailQuery.data?.engines ?? []}
              locale={{ emptyText: t('collection.engineRuns.empty') }}
              columns={[
                {
                  title: t('collection.engineRuns.engine'),
                  dataIndex: 'engine',
                  render: (value: EngineId, row) => (
                    <Space size={4}>
                      <span>{enumLabel(t, 'collection.engines', value)}</span>
                      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                        {row.model}
                      </Typography.Text>
                    </Space>
                  ),
                },
                {
                  title: t('collection.engineRuns.channel'),
                  dataIndex: 'channel',
                  render: (value: string) => enumLabel(t, 'collection.channels', value),
                },
                { title: t('collection.engineRuns.succeeded'), dataIndex: 'succeeded' },
                { title: t('collection.engineRuns.failed'), dataIndex: 'failed' },
                {
                  title: t('collection.engineRuns.avgLatency'),
                  dataIndex: 'avg_latency_ms',
                  render: (value: number) => latencyText(t, value),
                },
                {
                  title: t('collection.engineRuns.completionTokens'),
                  dataIndex: 'completion_tokens',
                  render: (value: number) => tokensText(t, value),
                },
              ]}
            />
            {runtime === 'demo' && (
              <Typography.Paragraph type="secondary" style={{ fontSize: 12, marginBottom: 0 }}>
                {t('collection.engineRuns.browserNote')}
              </Typography.Paragraph>
            )}
          </Card>
        </Col>
        <Col span={12}>
          <Card size="small" title={t('collection.usage.title')} style={{ marginBottom: 12 }}>
            {usage === null || usage.rows.length === 0 ? (
              <Empty description={t('collection.usage.empty')} />
            ) : (
              <>
                <Space size={16} style={{ marginBottom: 8 }}>
                  <Typography.Text>
                    {`${t('collection.usage.totalQueries')}: ${usage.total_queries}`}
                  </Typography.Text>
                  <Typography.Text>
                    {`${t('collection.usage.totalTokens')}: ${countText(usage.total_tokens)}`}
                  </Typography.Text>
                </Space>
                {usage.quota_queries !== null && (
                  <div style={{ marginBottom: 8 }}>
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {t('collection.usage.quotaProgress', {
                        used: usage.total_queries,
                        quota: usage.quota_queries,
                      })}
                    </Typography.Text>
                    <Progress percent={quotaPercent} status={usage.quota_exceeded ? 'exception' : 'normal'} />
                  </div>
                )}
                {usage.quota_exceeded && (
                  <Alert type="error" showIcon style={{ marginBottom: 8 }} message={t('collection.usage.quotaExceeded')} />
                )}
                <Table<UsageRow>
                  size="small"
                  rowKey="round_id"
                  pagination={false}
                  dataSource={usage.rows}
                  columns={[
                    { title: t('collection.usage.round'), dataIndex: 'round_label' },
                    { title: t('collection.usage.queries'), dataIndex: 'queries' },
                    {
                      title: t('collection.usage.totalTokens'),
                      dataIndex: 'total_tokens',
                      render: (value: number) => countText(value),
                    },
                  ]}
                />
                <Typography.Paragraph type="secondary" style={{ fontSize: 12, marginBottom: 0 }}>
                  {t('collection.usage.note')}
                </Typography.Paragraph>
              </>
            )}
          </Card>
        </Col>
      </Row>

      {pendingRounds.length > 0 && (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 12 }}
          message={t('collection.board.pendingResume', { count: pendingRounds.length })}
          description={t('collection.board.pendingResumeHint')}
          action={
            <Button size="small" onClick={() => openAccess()}>
              {t('collection.access.fix')}
            </Button>
          }
        />
      )}

      {keychainFailed.length > 0 && (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 12 }}
          message={t('collection.access.keychainFailedTitle', { count: keychainFailed.length })}
          description={
            <Space direction="vertical" size={2}>
              <span>{t('collection.access.keychainFailedDesc')}</span>
              <span>
                {t('collection.access.keychainFailedEngines', {
                  engines: keychainFailedEnginesList
                    .map((engine) => enumLabel(t, 'collection.engines', engine))
                    .join(' / '),
                })}
              </span>
            </Space>
          }
          action={
            <Button size="small" onClick={() => openAccess(keychainFailedEnginesList[0] ?? null)}>
              {t('collection.access.open')}
            </Button>
          }
        />
      )}

      {loginBannerVisible && (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 12 }}
          message={t('collection.access.loginFailedTitle', { failed: loginFailed.length })}
          description={
            <Space direction="vertical" size={2}>
              <span>{t('collection.access.loginFailedDesc')}</span>
              <span>
                {t('collection.access.loginFailedEngines', {
                  engines: loginFailedEngines
                    .map((engine) => enumLabel(t, 'collection.engines', engine))
                    .join(' / '),
                })}
              </span>
            </Space>
          }
          action={
            <Button size="small" onClick={() => openAccess(loginFailedEngines[0] ?? null)}>
              {t('collection.access.open')}
            </Button>
          }
        />
      )}

      <CollectionTaskTable
        tasks={tasks}
        selectedTaskIds={selectedTaskIds}
        onSelectedChange={setSelectedTaskIds}
        deletePending={deleteMutation.isPending}
        onRequestDelete={confirmDeleteSelected}
        retryPendingId={retryMutation.isPending ? (retryMutation.variables ?? null) : null}
        onRetry={(taskId) => retryMutation.mutate(taskId)}
        onOpenAccess={(engine) => openAccess(engine)}
        onOpenEvidence={setEvidenceId}
      />

      {recordsQuery.isError ? (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 12 }}
          message={describeIpcError(recordsQuery.error, t)}
        />
      ) : (
        <EvidenceTable
          records={recordsQuery.data ?? []}
          loading={recordsQuery.isFetching}
          filters={filters}
          onFiltersChange={setFilters}
          onOpen={setEvidenceId}
        />
      )}

      <EvidenceDrawer recordId={evidenceId} onClose={() => setEvidenceId(null)} />
      <EngineAccessModal
        open={accessOpen}
        onClose={() => setAccessOpen(false)}
        focusEngine={accessEngine}
        status={accessStatus}
      />
      <StartRoundModal
        projectId={projectId}
        open={startOpen}
        accessStatus={accessStatus}
        onRequestAccess={() => openAccess()}
        onClose={() => setStartOpen(false)}
        onQueued={(queued) => {
          setRoundId(queued.id);
          invalidateAll();
        }}
      />
    </div>
  );
}
