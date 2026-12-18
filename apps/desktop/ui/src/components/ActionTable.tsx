import { App, Button, Dropdown, Space, Table, Tag, Typography } from 'antd';
import { MoreOutlined } from '@ant-design/icons';
import type { MenuProps } from 'antd';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';

import * as action from '../api/action';
import { describeIpcError } from '../api/errors';
import type { ActionItem, ActionLevel, ActionStatus, FactCheckIssue } from '../api/types';
import type { TranslationKey } from '../i18n/resources';
import ActionEvidenceLinks from './ActionEvidenceLinks';
import { dateTimeText, promptsText } from './format';
import { enumLabel } from '../i18n/enum-label';

/** 预期收益 / 实施难度共用的三档配色（收益越高越绿、难度越高越红是两回事，所以只按档位上色）。 */
const LEVEL_COLORS: Record<ActionLevel, string> = { high: 'gold', medium: 'blue', low: 'default' };

const STATUS_COLORS: Record<ActionStatus, string> = {
  todo: 'default',
  in_progress: 'processing',
  done: 'success',
};

/** 三档状态各自的动作文案：行内「下一步」与更多菜单共用同一份映射。 */
const STATUS_ACTION_KEYS: Record<ActionStatus, TranslationKey> = {
  todo: 'action.list.markTodo',
  in_progress: 'action.list.markInProgress',
  done: 'action.list.markDone',
};

/** 状态机的「下一步」：待办 → 进行中 → 已完成。已完成没有下一步。 */
const NEXT_STATUS: Record<ActionStatus, ActionStatus | null> = {
  todo: 'in_progress',
  in_progress: 'done',
  done: null,
};

/**
 * M6 Top 处方表（`pages/ActionPage.tsx` 的主区块）。
 *
 * # 处方**不是算出来的**
 * 名次、影响范围、依据都是种子端出的静态值（AGENTS 规则 9），本页只翻执行状态
 * （`action_update_status`）——不重排、不新增。
 *
 * # 关联证据要能点到原始回答
 * `ActionItem.evidence_issue_ids` 是核查问题的 id（对用户没有意义），所以页面把这些问题
 * 按 id 建了索引传进来。真实后端一条事实纠错处方 = 同一字段的 N 条证据 ⇒ 逐条渲染会变成
 * 一长串同名链接（2026-12-18 用户报障），现在交给 `ActionEvidenceLinks` 按字段合并成
 * 「字段 × 条数」入口，点开再逐条下钻。查不到的 id 仍以原始 Tag 露出，**不编**说明。
 *
 * 长文本（依据 / 负责人 / 可交付物）放在展开行里，主表只留能横向对比的列。
 *
 * # 操作列：参考飞书的「下一步 + 生成 + 更多」
 * 2026-12-18 前这一列并排 5 个链接（三种状态流转 + 生成 + 站点补丁），把表撑出横向滚动，
 * 「生成可交付物」被裁在窗口外。现在行内只留**当前状态的下一步**与「生成可交付物」，
 * 其余状态流转和站点补丁收进「更多」菜单——扫描时一列只有两个主操作，低频动作不消失。
 *
 * # 🔴 「站点补丁」入口（M6.5 · spec DR-50）
 * 落点是**客户自己官网**的处方，光翻状态与生成文稿接不到"官网上真的改了"⇒ 行上保留入口
 * （现在在「更多」菜单里），跳到站点接入页并带上 `?from=<action_id>`，那边据此自动打开
 * 生成弹窗、预选这条处方。
 * `source_layout` 类（补百科词条、行业媒体稿、B2B 平台报价）**置灰并就地说明理由**（DR-46）：
 * 它们的落点在站外平台，四条站点通道一条都够不着。置灰而不是隐藏，是因为
 * "为什么这条没有入口"必须能被回答（产品定义 §3.12 把它们明确划在 MVP 之外）；
 * 理由写进菜单项本身而不是 Tooltip——键盘与读屏用户拿不到 hover。
 */
export default function ActionTable({
  actions,
  issueIndex,
  onGenerate,
  onOpenEvidence,
  onSitePatch,
}: {
  actions: ActionItem[];
  issueIndex: Map<string, FactCheckIssue>;
  onGenerate: (item: ActionItem) => void;
  onOpenEvidence: (recordId: string) => void;
  onSitePatch: (item: ActionItem) => void;
}) {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const queryClient = useQueryClient();

  const statusMutation = useMutation({
    mutationFn: ({ id, status }: { id: string; status: ActionStatus }) =>
      action.actionUpdateStatus(id, status),
    onSuccess: () => {
      message.success(t('action.list.statusOk'));
      void queryClient.invalidateQueries({ queryKey: ['action-board'] });
    },
    onError: (error) => message.error(describeIpcError(error, t)),
  });

  const quickWins = actions.filter((item) => item.quick_win).length;

  function markStatus(item: ActionItem, status: ActionStatus) {
    statusMutation.mutate({ id: item.id, status });
  }

  /** 行内「下一步」按钮：当前状态没有下一步（已完成）时整颗不渲染。 */
  function nextStatusButton(item: ActionItem) {
    const next = NEXT_STATUS[item.status];
    if (next === null) return null;
    return (
      <Button
        size="small"
        type="link"
        loading={statusMutation.isPending && statusMutation.variables?.id === item.id}
        onClick={() => markStatus(item, next)}
      >
        {t(STATUS_ACTION_KEYS[next])}
      </Button>
    );
  }

  /** 「更多」菜单：其余状态流转 + 站点补丁（source_layout 置灰并说明）。 */
  const moreMenu: (item: ActionItem) => MenuProps['items'] = (item) => {
    const items: NonNullable<MenuProps['items']> = (['done', 'in_progress', 'todo'] as const)
      .filter((status) => status !== item.status && status !== NEXT_STATUS[item.status])
      .map((status) => ({
        key: status,
        label: t(STATUS_ACTION_KEYS[status]),
        onClick: () => markStatus(item, status),
      }));
    items.push({ type: 'divider' });
    items.push({
      key: 'site-patch',
      disabled: item.category === 'source_layout',
      label:
        item.category === 'source_layout' ? (
          <div style={{ maxWidth: 300, whiteSpace: 'normal' }}>
            <div>{t('action.list.sitePatch')}</div>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {t('site.generate.sourceLayout')}
            </Typography.Text>
          </div>
        ) : (
          t('action.list.sitePatch')
        ),
      onClick: () => onSitePatch(item),
    });
    return items;
  };

  return (
    <>
      <Typography.Paragraph type="secondary" style={{ fontSize: 12 }}>
        {t('action.list.quickWinSummary', { total: quickWins })}
      </Typography.Paragraph>
      <Table<ActionItem>
        size="small"
        rowKey="id"
        tableLayout="fixed"
        scroll={{ x: 956 }}
        pagination={false}
        dataSource={actions}
        locale={{ emptyText: t('action.list.empty') }}
        expandable={{
          expandedRowRender: (item) => (
            <Space direction="vertical" size={6} style={{ width: '100%' }}>
              <div>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {`${t('action.list.rationale')}: `}
                </Typography.Text>
                <Typography.Text>{item.rationale}</Typography.Text>
              </div>
              <div>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {`${t('action.list.owner')}: `}
                </Typography.Text>
                <Typography.Text>{item.owner_hint}</Typography.Text>
              </div>
              <div>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {`${t('action.list.deliverable')}: `}
                </Typography.Text>
                <Typography.Text>{item.deliverable}</Typography.Text>
              </div>
              <Space size={4} wrap>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {`${t('action.list.affectedEngines')}:`}
                </Typography.Text>
                {item.affected_engines.map((engine) => (
                  <Tag key={engine}>{enumLabel(t, 'collection.engines', engine)}</Tag>
                ))}
              </Space>
              <Space size={4} wrap>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {`${t('action.list.evidence')}:`}
                </Typography.Text>
                {item.evidence_issue_ids.length === 0 ? (
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {t('action.list.noEvidence')}
                  </Typography.Text>
                ) : (
                  <ActionEvidenceLinks
                    issueIds={item.evidence_issue_ids}
                    issueIndex={issueIndex}
                    onOpenEvidence={onOpenEvidence}
                  />
                )}
              </Space>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {`${t('action.list.updatedAt')}: ${dateTimeText(item.updated_at)}`}
                {item.completed_at === null
                  ? ''
                  : ` · ${t('action.list.completedAt')}: ${dateTimeText(item.completed_at)}`}
              </Typography.Text>
            </Space>
          ),
        }}
        columns={[
          { title: t('action.list.rank'), dataIndex: 'rank', width: 48 },
          {
            title: t('action.list.actionTitle'),
            dataIndex: 'title',
            width: 220,
            render: (value: string, item) => (
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                <Typography.Text ellipsis style={{ flex: 1, minWidth: 0 }}>
                  {value}
                </Typography.Text>
                {item.quick_win ? (
                  <Tag color="green" style={{ marginInlineEnd: 0, flexShrink: 0 }}>
                    {t('action.list.quickWin')}
                  </Tag>
                ) : null}
              </div>
            ),
          },
          {
            title: t('action.list.category'),
            dataIndex: 'category',
            width: 84,
            render: (value: string) => enumLabel(t, 'action.categories', value),
          },
          {
            title: t('action.list.impact'),
            dataIndex: 'impact',
            width: 76,
            render: (value: ActionLevel) => (
              <Tag color={LEVEL_COLORS[value]}>{enumLabel(t, 'action.levels', value)}</Tag>
            ),
          },
          {
            title: t('action.list.difficulty'),
            dataIndex: 'difficulty',
            width: 76,
            render: (value: ActionLevel) => (
              <Tag color={LEVEL_COLORS[value]}>{enumLabel(t, 'action.levels', value)}</Tag>
            ),
          },
          {
            title: t('action.list.affectedPrompts'),
            dataIndex: 'affected_prompt_count',
            width: 84,
            render: (value: number) => promptsText(t, value),
          },
          {
            title: t('action.list.status'),
            dataIndex: 'status',
            width: 76,
            render: (value: ActionStatus) => (
              <Tag color={STATUS_COLORS[value]}>{enumLabel(t, 'action.statuses', value)}</Tag>
            ),
          },
          {
            title: t('common.actions'),
            key: 'actions',
            // 飞书式：操作列钉在右侧，窄窗口下横向滚动其余列时动作始终可见
            // （2026-12-18 报障里「生成可交付物」被裁在窗口外的根因之一）。
            fixed: 'right',
            width: 240,
            render: (_, item) => (
              <Space size={4} wrap>
                {nextStatusButton(item)}
                <Button size="small" type="link" onClick={() => onGenerate(item)}>
                  {t('action.list.generate')}
                </Button>
                <Dropdown trigger={['click']} menu={{ items: moreMenu(item) }}>
                  <Button
                    size="small"
                    type="text"
                    icon={<MoreOutlined />}
                    aria-label={t('common.more')}
                  />
                </Dropdown>
              </Space>
            ),
          },
        ]}
      />
    </>
  );
}
