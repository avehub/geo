import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import ProjectEditModal from './ProjectEditModal';
import { mockInvoke } from '../test/invoke-mock';
import { renderWithProviders } from '../test/render';
import { makeProject } from '../test/fixtures';

const project = makeProject({ id: 'p-edit', industry: 'b2b_manufacturing', industry_label: null });

function renderModal(onClose = vi.fn()) {
  renderWithProviders(<ProjectEditModal open project={project} onClose={onClose} />);
  return onClose;
}

describe('ProjectEditModal', () => {
  it('打开时回填当前项目资料，行业单选落在项目当前行业上', () => {
    renderModal();

    expect(screen.getByRole('dialog', { name: '编辑项目资料' })).toBeInTheDocument();
    expect(screen.getByDisplayValue('宏宇泵业 GEO')).toBeInTheDocument();
    expect(screen.getByDisplayValue('宏宇泵业')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'B2B 制造与工业品' })).toBeChecked();
  });

  it('改成非「其他」行业时提交 industry_label 为 null', async () => {
    mockInvoke.stubAlways('project_update', (args) => args.project);
    const onClose = renderModal();
    const user = userEvent.setup();

    await user.click(screen.getByText('企业服务/SaaS'));
    await user.click(screen.getByRole('button', { name: /保\s*存/ }));

    await waitFor(() => expect(mockInvoke.callsOf('project_update')).toHaveLength(1));
    expect(mockInvoke.lastArgsOf('project_update')!.project).toMatchObject({
      id: 'p-edit',
      industry: 'enterprise_saas',
      industry_label: null,
    });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('改成「其他」行业时显示自定义行业名并随项目提交', async () => {
    mockInvoke.stubAlways('project_update', (args) => args.project);
    renderModal();
    const user = userEvent.setup();

    await user.click(screen.getByText('其他行业'));
    await user.type(await screen.findByLabelText('行业名称'), '在线设计课程');
    await user.click(screen.getByRole('button', { name: /保\s*存/ }));

    await waitFor(() => expect(mockInvoke.callsOf('project_update')).toHaveLength(1));
    expect(mockInvoke.lastArgsOf('project_update')!.project).toMatchObject({
      industry: 'other',
      industry_label: '在线设计课程',
    });
  });

  it('必填项为空时不提交，并就地给出校验提示', async () => {
    const user = userEvent.setup();
    renderModal();

    await user.clear(screen.getByDisplayValue('宏宇泵业 GEO'));
    await user.click(screen.getByRole('button', { name: /保\s*存/ }));

    expect(await screen.findByText('请输入项目名')).toBeInTheDocument();
    expect(mockInvoke.callsOf('project_update')).toHaveLength(0);
  });
});
