/**
 * FAQ 常见问题库 · 桌面端生成提示（2026-12-26 FAQ 生成任务书校准）。
 *
 * 桌面端 `faq_generate` 调的是模型：缺依据的意图会走 skipped 而不是写占位答案，
 * 所以生成数量可能少于请求值。页面要：
 * - 弹窗给出「缺依据的意图会被跳过」的说明（不是演示提示）；
 * - 少于请求数量时用「部分跳过」文案，而不是只报一个数字。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import FaqLibraryPage from './FaqLibraryPage';
import zhCN from '../i18n/locales/zh-CN';
import type { FaqItem } from '../api/types';
import { mockInvoke } from '../test/invoke-mock';
import { renderAtRoute } from '../test/render';

vi.mock('../api/runtime', () => ({ runtime: 'tauri' }));

const PROJECT_ID = 'project-live-1';
const ROUTE = `/projects/${PROJECT_ID}/faq`;

const GENERATED: FaqItem = {
  id: 'faq-live-1',
  project_id: PROJECT_ID,
  question: '除尘设备的价格由哪些因素决定？',
  answer_markdown: '主要由处理风量、滤材材质、是否防爆与安装范围四项决定。',
  category: '报价',
  intent: 'pricing_plan',
  status: 'pending_review',
  source: 'generated',
  position: 0,
  created_at: '2026-12-26T00:00:00Z',
  updated_at: '2026-12-26T00:00:00Z',
};

beforeEach(() => {
  mockInvoke.reset();
  mockInvoke.stubAlways('faq_list', []);
  mockInvoke.stubAlways('faq_generate', [GENERATED]);
});

describe('FaqLibraryPage · 桌面端生成说明', () => {
  it('生成弹窗显示「缺依据的意图会被跳过」的说明，而不是演示提示', async () => {
    const user = userEvent.setup();
    renderAtRoute(<FaqLibraryPage />, '/projects/:id/faq', ROUTE);
    await screen.findByRole('heading', { name: zhCN.library.faq.title });

    await user.click(screen.getByRole('button', { name: /AI\s*生成/ }));
    await screen.findByText(zhCN.library.faq.generateTitle);

    expect(screen.getByText(zhCN.library.faq.liveNote)).toBeInTheDocument();
    expect(screen.queryByText(/演示模式/)).toBeNull();
  });

  it('生成数量少于请求值时提示其余被跳过', async () => {
    const user = userEvent.setup();
    renderAtRoute(<FaqLibraryPage />, '/projects/:id/faq', ROUTE);
    await screen.findByRole('heading', { name: zhCN.library.faq.title });

    await user.click(screen.getByRole('button', { name: /AI\s*生成/ }));
    await screen.findByText(zhCN.library.faq.generateTitle);
    const dialog = document.querySelector('.ant-modal-content') as HTMLElement;
    await user.click(within(dialog).getByRole('button', { name: /AI\s*生成/ }));

    expect(
      await screen.findByText(zhCN.library.faq.generatedPartialLive.replace('{{total}}', '1')),
    ).toBeInTheDocument();
  });
});
