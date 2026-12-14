import type { ReactElement } from 'react';
import { render } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ConfigProvider, App as AntdApp } from 'antd';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

import { DEFAULT_LOCALE, initI18n, type Locale } from '../i18n';
import { antdLocale } from '../i18n/antd-locale';

export interface RenderOptions {
  route?: string;
  /**
   * 界面语言，默认 `zh-CN`——存量测试文件因此**零改动**（裁定 R-D）。
   * 传 `'en-US'` 即可渲染英文界面（Task 7 的词典渲染测试、Task 8/9 的"切英文无残留"测试用）。
   */
  locale?: Locale;
}

/** 测试用渲染：每次一个全新 QueryClient（禁用重试，避免等待放大）。 */
export function renderWithProviders(
  ui: ReactElement,
  { route = '/', locale = DEFAULT_LOCALE }: RenderOptions = {},
) {
  // i18n 是全局单例：只换 antd 的 `ConfigProvider locale` 不换 i18n，组件里的 `t()` 仍是中文。
  // 在 `render` **之前**切，此时没有已挂载的订阅者，不会触发 React 的 act() 告警。
  // dayjs 的全局 locale 刻意不动：存量组件只用 `YYYY-MM-DD HH:mm` 这类语言无关的数字格式，
  // 而在测试里改 dayjs 全局状态会波及所有用例（真实运行期由 `src/Root.tsx` 负责）。
  initI18n(locale);

  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0, staleTime: 0 },
      mutations: { retry: false },
    },
  });

  const result = render(
    <QueryClientProvider client={queryClient}>
      {/*
        🔴 `theme={{ hashed: false }}` 是**测试环境的性能开关**（2026-12-14 门禁实测），不是随手写的：
        antd v5 的 cssinjs 默认给每条选择器套一层 `:where(.css-<hash>)`，一次页面渲染会往
        `document` 注入约 2000+ 条 CSS 规则；而 jsdom 的 `getComputedStyle` 是「对每个元素遍历全部
        规则做选择器匹配」，且**任何一次 DOM 变更都会清空整份文档的样式缓存**（jsdom
        `Node._modified → invalidateStyleCache`）。Testing Library 的 `getByRole(..., { name })`
        要为每个候选元素算可访问名（`dom-accessibility-api` 逐个 `getComputedStyle`），于是
        一次冷查询实测 8.6s、`PromptSetPage.test.tsx` 单文件 167s，并行门禁里直接把 60s 超时打爆
        （2026-12-14 那次红）。关掉 hash 后选择器变短、正则回溯消失：冷查询 8.6s→3.5s、
        单文件 167s→77s、全量 318s→184s。
        语义面：测试里只加载一个 antd 版本，`:where()` 特异性为 0，去掉它不改变任何规则的命中；
        代价是元素上不再有 `css-<hash>` 类、也不再有「同页多版本 antd 互相隔离」这层保护——
        那正是 hash 的存在理由，而测试不需要它。守卫见 `src/test/render.test.tsx`。
      */}
      <ConfigProvider locale={antdLocale(locale)} theme={{ hashed: false }}>
        <AntdApp>
          <MemoryRouter initialEntries={[route]}>{ui}</MemoryRouter>
        </AntdApp>
      </ConfigProvider>
    </QueryClientProvider>,
  );

  return { ...result, queryClient };
}

/** 带路由参数的页面测试：把 `ui` 挂在 `path` 上并定位到 `route`。 */
export function renderAtRoute(ui: ReactElement, path: string, route: string, locale?: Locale) {
  return renderWithProviders(
    <Routes>
      <Route path={path} element={ui} />
    </Routes>,
    { route, locale },
  );
}
