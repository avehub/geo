/**
 * Top 处方表的**行内交互**（组件级，不走页面）。
 *
 * 两个用户报障形状在这里钉住：
 * 1. 真实后端一条事实纠错处方 = **一个字段的 N 条证据**（`build_actions` 按 `field_path` 聚合）
 *    ⇒ 展开行曾并排渲染 8 个一模一样的「brand」链接。现在按字段合并成一个计数入口，
 *    点开后才逐条列出，每条仍能下钻到原始回答。
 * 2. 操作列 5 个平铺链接把表格撑出横向滚动（「生成可交付物」被裁掉）⇒ 收敛成
 *    「下一步状态 + 生成可交付物 + 更多」的飞书式结构，其余状态流转与站点补丁进菜单。
 */
import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import ActionTable from './ActionTable';
import * as action from '../api/action';
import type { ActionItem, FactCheckIssue } from '../api/types';
import zh from '../i18n/locales/zh-CN';
import { renderWithProviders } from '../test/render';

vi.mock('../api/runtime', () => ({ runtime: 'demo' }));
vi.mock('../api/action', () => ({
  actionUpdateStatus: vi.fn(async (id: string, status: string) => ({ id, status })),
}));

function actionOf(overrides: Partial<ActionItem> = {}): ActionItem {
  return {
    id: 'act-1',
    project_id: 'project-1',
    round_id: 'round-1',
    category: 'fact_correction',
    rank: 1,
    title: '修正「资质认证」口径',
    rationale: '说错了 × 3 条证据',
    impact: 'high',
    difficulty: 'low',
    owner_hint: '市场负责人',
    deliverable: '官方口径更正说明',
    affected_prompt_count: 3,
    affected_engines: ['deepseek'],
    evidence_issue_ids: [],
    quick_win: true,
    status: 'todo',
    completed_at: null,
    updated_at: '2026-12-18T00:00:00Z',
    ...overrides,
  };
}

function issueOf(id: string, overrides: Partial<FactCheckIssue> = {}): FactCheckIssue {
  return {
    id,
    round_id: 'round-1',
    record_id: `record-${id}`,
    prompt_id: `prompt-${id}`,
    prompt_text: `问题 ${id}`,
    engine: 'deepseek',
    kind: 'wrong',
    field_path: 'qualifications',
    answer_excerpt: '',
    entity_value: '',
    confidence: 0.9,
    status: 'open',
    correction_channel: 'official_site',
    note: null,
    resolved_at: null,
    ...overrides,
  };
}

function renderTable(
  item: ActionItem,
  issues: FactCheckIssue[],
  onOpenEvidence = vi.fn(),
) {
  return renderWithProviders(
    <ActionTable
      actions={[item]}
      issueIndex={new Map(issues.map((entry) => [entry.id, entry]))}
      onGenerate={vi.fn()}
      onOpenEvidence={onOpenEvidence}
      onSitePatch={vi.fn()}
    />,
  );
}

/** 展开唯一那一行（antd 的展开图标没有可访问名 ⇒ 按 class 取，与页面测试同口径）。 */
async function expandOnlyRow(user: ReturnType<typeof userEvent.setup>) {
  const icon = document.querySelector('.ant-table-row-expand-icon');
  expect(icon, '处方行没有展开图标').not.toBeNull();
  await user.click(icon as HTMLElement);
}

describe('ActionTable · 关联证据', () => {
  it('同一字段的 N 条证据合并成一个计数入口，点开才逐条列出', async () => {
    const user = userEvent.setup();
    const onOpenEvidence = vi.fn();
    const issues = [
      issueOf('i1', { prompt_text: '问题一' }),
      issueOf('i2', { prompt_text: '问题二', record_id: 'record-2' }),
      issueOf('i3', { prompt_text: '问题三' }),
    ];
    renderTable(actionOf({ evidence_issue_ids: ['i1', 'i2', 'i3'] }), issues, onOpenEvidence);
    await expandOnlyRow(user);

    // 只剩一个入口，且带上条数——不再并排三个同名链接。
    expect(screen.queryAllByRole('button', { name: '资质认证' })).toHaveLength(0);
    const group = screen.getByRole('button', { name: '资质认证 × 3' });
    await user.click(group);

    expect(await screen.findByText('资质认证 · 3 条证据')).toBeInTheDocument();
    expect(screen.getByText('问题一')).toBeInTheDocument();
    expect(screen.getByText('问题三')).toBeInTheDocument();

    await user.click(screen.getByText('问题二'));
    expect(onOpenEvidence).toHaveBeenCalledTimes(1);
    expect(onOpenEvidence).toHaveBeenCalledWith('record-2');
  });

  it('历史 brand 与未归类字段都查到中文标签，不把模型原始记号送上界面', async () => {
    const user = userEvent.setup();
    renderTable(
      actionOf({ evidence_issue_ids: ['b1', 'b2', 'u1'] }),
      [
        issueOf('b1', { field_path: 'brand' }),
        issueOf('b2', { field_path: 'brand' }),
        issueOf('u1', { field_path: 'unknown' }),
      ],
    );
    await expandOnlyRow(user);

    expect(screen.getByRole('button', { name: '品牌信息 × 2' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '其他信息' })).toBeInTheDocument();
    expect(screen.queryByText('brand')).not.toBeInTheDocument();
    expect(screen.queryByText('unknown')).not.toBeInTheDocument();
  });

  it('重复的 issue id 只算一次；查不到的问题保留原始 id（不吞破绽）', async () => {
    const user = userEvent.setup();
    renderTable(
      actionOf({ evidence_issue_ids: ['i1', 'i1', 'missing-issue'] }),
      [issueOf('i1')],
    );
    await expandOnlyRow(user);

    expect(screen.getByRole('button', { name: '资质认证' })).toBeInTheDocument();
    expect(screen.getByText('missing-issue')).toBeInTheDocument();
    // 单条证据仍是直接下钻，不套一层弹层。
    expect(screen.queryByText(/^资质认证 · /)).not.toBeInTheDocument();
  });
});

describe('ActionTable · 操作列（飞书式收敛）', () => {
  it('行内只留「下一步状态 / 生成可交付物 / 更多」，其余状态流转进菜单', async () => {
    const user = userEvent.setup();
    renderTable(actionOf({ status: 'todo' }), []);

    const row = screen.getByRole('row', { name: /修正「资质认证」口径/ });
    expect(within(row).getByRole('button', { name: '标记进行中' })).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: '生成可交付物' })).toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: '标记完成' })).not.toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: '站点补丁' })).not.toBeInTheDocument();

    await user.click(within(row).getByRole('button', { name: zh.common.more }));
    await user.click(await screen.findByRole('menuitem', { name: '标记完成' }));

    await waitFor(() =>
      expect(vi.mocked(action.actionUpdateStatus)).toHaveBeenCalledWith('act-1', 'done'),
    );
  });

  it('已完成的行没有「下一步」，两个回退动作都在菜单里', async () => {
    const user = userEvent.setup();
    renderTable(actionOf({ status: 'done', completed_at: '2026-12-18T01:00:00Z' }), []);

    const row = screen.getByRole('row', { name: /修正「资质认证」口径/ });
    expect(within(row).queryByRole('button', { name: '标记进行中' })).not.toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: '打回待办' })).not.toBeInTheDocument();

    await user.click(within(row).getByRole('button', { name: zh.common.more }));
    expect(await screen.findByRole('menuitem', { name: '打回待办' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: '标记进行中' })).toBeInTheDocument();
  });

  it('source_layout 的站点补丁在菜单里置灰，并把「为什么不可用」写在原地', async () => {
    const user = userEvent.setup();
    renderTable(actionOf({ category: 'source_layout', status: 'todo' }), []);

    const row = screen.getByRole('row', { name: /修正「资质认证」口径/ });
    await user.click(within(row).getByRole('button', { name: zh.common.more }));

    const item = await screen.findByRole('menuitem', { name: /站点补丁/ });
    expect(item).toHaveAttribute('aria-disabled', 'true');
    // 置灰理由不靠 hover：菜单项里直接写出来（触屏与读屏也拿得到）。
    expect(within(item).getByText(zh.site.generate.sourceLayout)).toBeInTheDocument();
  });
});
