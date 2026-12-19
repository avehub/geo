import { Button, Card, Space, Table, Tag, Typography } from 'antd';
import { useTranslation } from 'react-i18next';

import { ENGINE_ACCESS } from '../api/engine-access';
import type { CollectionStatus, CollectionTask, EngineId } from '../api/types';
import { isKeychainFailureReason } from '../api/types-collection';
import { enumLabel } from '../i18n/enum-label';

/** 状态标签的颜色：成功绿、失败红、进行中蓝、排队与跳过灰。 */
const STATUS_COLORS: Record<CollectionStatus, string> = {
  queued: 'default',
  running: 'processing',
  succeeded: 'success',
  failed: 'error',
  skipped: 'default',
};

export interface CollectionTaskTableProps {
  tasks: CollectionTask[];
  /** 勾选中的任务 id（翻页不丢；切轮次 / 删除成功后由页面清空）。 */
  selectedTaskIds: string[];
  onSelectedChange: (ids: string[]) => void;
  /** 批量删除请求在途：按钮转圈且禁点。 */
  deletePending: boolean;
  /** 点「删除所选」：确认弹窗与 mutation 都在页面侧。 */
  onRequestDelete: () => void;
  /** 正在重跑的任务 id（按钮 loading）；无则 null。 */
  retryPendingId: string | null;
  onRetry: (taskId: string) => void;
  /** 「需要登录」失败行就地打开引擎接入弹窗并展开该引擎。 */
  onOpenAccess: (engine: EngineId) => void;
  /** 打开证据抽屉。 */
  onOpenEvidence: (recordId: string) => void;
}

/**
 * 采集页的任务队列卡片（2026-12-12 从 `CollectionPage` 抽出：分页 / 多选 / 批量删除入口）。
 *
 * 分页：一轮可能有几百条任务（题目数 × 引擎数），默认 20 条 / 页、可改页宽；
 * 「共 N 条 / 条/页」这类文案走 ConfigProvider 的 antd locale，组件里不自拼。
 * 多选：排队中 / 进行中的行后端拒删（`state/conflict`），界面上直接不给勾；
 * `preserveSelectedRowKeys` 让翻页不丢选择，清空时机由页面决定（切轮次 / 删除成功）。
 */
export default function CollectionTaskTable({
  tasks,
  selectedTaskIds,
  onSelectedChange,
  deletePending,
  onRequestDelete,
  retryPendingId,
  onRetry,
  onOpenAccess,
  onOpenEvidence,
}: CollectionTaskTableProps) {
  const { t } = useTranslation();

  return (
    <Card
      size="small"
      title={t('collection.tasks.title')}
      style={{ marginBottom: 12 }}
      extra={
        <Button
          danger
          size="small"
          disabled={selectedTaskIds.length === 0 || deletePending}
          onClick={onRequestDelete}
        >
          {t('collection.tasks.deleteSelected', { count: selectedTaskIds.length })}
        </Button>
      }
    >
      <Table<CollectionTask>
        size="small"
        rowKey="id"
        tableLayout="fixed"
        pagination={{
          // 🔴 必须用 `defaultPageSize`（非受控初值）：antd 的 `pagination.pageSize` 是受控值，
          // 每轮渲染都会盖掉分页器内部的页宽状态，选择「50 条/页」只会改下拉回显、表格仍是 20 行
          // （2026-12-12 报障）。
          defaultPageSize: 20,
          showSizeChanger: true,
          pageSizeOptions: ['10', '20', '50', '100'],
        }}
        rowSelection={{
          type: 'checkbox',
          selectedRowKeys: selectedTaskIds,
          preserveSelectedRowKeys: true,
          onChange: (keys) => onSelectedChange(keys.map(String)),
          getCheckboxProps: (row) => ({
            disabled: row.status === 'queued' || row.status === 'running',
          }),
        }}
        dataSource={tasks}
        locale={{ emptyText: t('collection.tasks.empty') }}
        columns={[
          { title: t('collection.tasks.prompt'), dataIndex: 'prompt_text', ellipsis: true, width: 280 },
          {
            title: t('collection.tasks.intent'),
            dataIndex: 'intent',
            width: 100,
            render: (value: string) => enumLabel(t, 'prompt.intents', value),
          },
          {
            title: t('collection.tasks.engine'),
            dataIndex: 'engine',
            width: 100,
            render: (value: EngineId) => enumLabel(t, 'collection.engines', value),
          },
          {
            title: t('collection.tasks.status'),
            dataIndex: 'status',
            width: 220,
            render: (value: CollectionStatus, row) => (
              <Space size={4}>
                <Tag color={STATUS_COLORS[value]}>{enumLabel(t, 'collection.taskStatuses', value)}</Tag>
                {row.failure_reason !== null && (
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {enumLabel(t, 'collection.failureReasons', row.failure_reason)}
                  </Typography.Text>
                )}
                {/* 「需要登录」/「钥匙串读取失败」都必须带一个能修的动作：接入弹窗里
                    前者能补 Key，后者有钥匙串错误面板与「重新保存 Key」的修法。 */}
                {(row.failure_reason === 'login_required' ||
                  isKeychainFailureReason(row.failure_reason)) && (
                  <Button
                    type="link"
                    size="small"
                    style={{ padding: 0, height: 'auto' }}
                    onClick={() => onOpenAccess(row.engine)}
                  >
                    {t('collection.access.fix')}
                  </Button>
                )}
              </Space>
            ),
          },
          { title: t('collection.tasks.attempt'), dataIndex: 'attempt', width: 80 },
          {
            title: t('common.actions'),
            key: 'actions',
            width: 180,
            render: (_, row) => {
              // 先收成局部常量：JSX 守卫的窄化进不了 onClick 闭包（`row` 是可变参数）。
              const recordId = row.record_id;
              return (
                <Space size={4}>
                  {row.status === 'failed' && (
                    <Button
                      size="small"
                      loading={retryPendingId === row.id}
                      onClick={() => onRetry(row.id)}
                    >
                      {row.failure_reason === 'login_required' &&
                      ENGINE_ACCESS[row.engine].kind === 'browser_login'
                        ? t('collection.tasks.loginAndRetry')
                        : t('collection.tasks.retry')}
                    </Button>
                  )}
                  {recordId !== null && (
                    <Button size="small" type="link" onClick={() => onOpenEvidence(recordId)}>
                      {t('collection.tasks.viewRecord')}
                    </Button>
                  )}
                </Space>
              );
            },
          },
        ]}
      />
    </Card>
  );
}
