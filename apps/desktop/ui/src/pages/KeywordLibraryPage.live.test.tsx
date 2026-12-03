/**
 * 关键词库 · 真后端空结果文案（2026-11-20 走查缺陷）。
 *
 * 桌面端 `keyword_generate` 调的是模型，不是 demo 的预置语料池。模型没返回可用候选时，
 * 页面原先照搬了 demo 的「预置语料池里没有…」，让产品负责人以为池子空了。
 * 这里钉住：live 必须显示 live 文案，且不能出现「预置语料池」。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import KeywordLibraryPage from './KeywordLibraryPage';
import zhCN from '../i18n/locales/zh-CN';
import { mockInvoke } from '../test/invoke-mock';
import { renderAtRoute } from '../test/render';

vi.mock('../api/runtime', () => ({ runtime: 'tauri' }));

const PROJECT_ID = 'project-live-1';
const ROUTE = `/projects/${PROJECT_ID}/keywords`;

beforeEach(() => {
  mockInvoke.reset();
  mockInvoke.stubAlways('keyword_list', []);
  mockInvoke.stubAlways('search_board', { metrics: [], as_of: '2026-11-01' });
  mockInvoke.stubAlways('keyword_generate', []);
});

describe('KeywordLibraryPage · 桌面端空生成结果', () => {
  it('显示模型侧文案，而不是 demo 的「预置语料池」', async () => {
    const user = userEvent.setup();
    renderAtRoute(<KeywordLibraryPage />, '/projects/:id/keywords', ROUTE);

    await screen.findByRole('heading', { name: zhCN.library.keyword.title });
    await user.click(screen.getByRole('button', { name: /AI\s*生成/ }));
    await screen.findByText(zhCN.library.keyword.generateTitle);

    const dialog = document.querySelector('.ant-modal-content') as HTMLElement;
    await user.click(within(dialog).getByRole('button', { name: /AI\s*生成/ }));

    await waitFor(() =>
      expect(mockInvoke.callsOf('keyword_generate')).toHaveLength(1),
    );
    expect(await screen.findByText(zhCN.library.keyword.generatedNoneLive)).toBeInTheDocument();
    expect(screen.queryByText(zhCN.library.keyword.generatedNone)).toBeNull();
    expect(screen.queryByText(/预置语料池/)).toBeNull();
  });
});
