/**
 * 只读 Markdown 文档视图（法务正文等长文档）。
 *
 * # 为什么解析而不是 `<pre>` 原样显示
 * 远程法务文档的正文是 Markdown（`docs/legal/*.md` 同源），原样塞进
 * `Typography.Paragraph` 会把 `#`、`**`、表格竖线直接摊在用户面前——读起来像源码。
 * 这里用 `react-markdown` + `remark-gfm` 渲染成标题 / 段落 / 列表 / 表格，**只读**：
 * 组件不渲染任何输入控件，也不接受编辑回调。
 *
 * # 安全边界
 * - **不启用 `rehype-raw`**：正文里的原始 HTML 不会变成 DOM 节点（默认转义 / 忽略），
 *   远程内容再怎样被替换也注入不了 `<script>`。
 * - **图片不加载**：隐私政策 §3.8 的口径是前端不加载远程资源；法务正文里的图片
 *   一律不渲染（`img` 覆盖成空），避免渲染器顺手打开一条远程加载通道。
 * - 外链在桌面壳里交给系统浏览器（`plugin-opener`），不让 WebView 自己导航走。
 *
 * # 样式
 * 用 antd 的 `theme.useToken()` 取颜色与圆角：暗色主题下表格边框、引用条、代码底色
 * 都跟着 token 走，不新增 Tailwind 选择器（`src/tailwind-sources.test.ts` 的扫描面约束）。
 */
import { useMemo } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Divider, theme, Typography } from 'antd';
import { openUrl } from '@tauri-apps/plugin-opener';

import { runtime } from '../api/runtime';

/** 渲染一段 Markdown 正文；调用方负责容器高度与滚动。 */
export default function MarkdownDocument({ text }: { text: string }) {
  const { token } = theme.useToken();

  const components = useMemo<Components>(() => {
    const cellBorder = `1px solid ${token.colorBorderSecondary}`;
    const cellBase = {
      border: cellBorder,
      padding: '6px 10px',
      verticalAlign: 'top' as const,
    };
    // GFM 的 align 还允许 'char'（CSS 没有对应值）；其余原样保留，缺省左对齐。
    const textAlignOf = (align: string | undefined) =>
      align === 'center' || align === 'right' || align === 'justify' ? align : 'left';
    return {
      h1: ({ children }) => (
        <Typography.Title level={4} style={{ marginTop: 20, marginBottom: 8 }}>
          {children}
        </Typography.Title>
      ),
      h2: ({ children }) => (
        <Typography.Title level={5} style={{ marginTop: 16, marginBottom: 6 }}>
          {children}
        </Typography.Title>
      ),
      h3: ({ children }) => (
        <Typography.Title level={5} style={{ fontSize: 14, marginTop: 14, marginBottom: 4 }}>
          {children}
        </Typography.Title>
      ),
      h4: ({ children }) => (
        <Typography.Text strong style={{ display: 'block', marginTop: 12 }}>
          {children}
        </Typography.Text>
      ),
      h5: ({ children }) => (
        <Typography.Text strong style={{ display: 'block', marginTop: 12 }}>
          {children}
        </Typography.Text>
      ),
      h6: ({ children }) => (
        <Typography.Text strong style={{ display: 'block', marginTop: 12 }}>
          {children}
        </Typography.Text>
      ),
      p: ({ children }) => (
        <Typography.Paragraph style={{ marginBottom: 8 }}>{children}</Typography.Paragraph>
      ),
      blockquote: ({ children }) => (
        <div
          style={{
            borderLeft: `3px solid ${token.colorBorder}`,
            color: token.colorTextSecondary,
            margin: '8px 0',
            paddingLeft: 12,
          }}
        >
          {children}
        </div>
      ),
      ul: ({ children }) => <ul style={{ margin: '4px 0 8px', paddingLeft: 22 }}>{children}</ul>,
      ol: ({ children }) => <ol style={{ margin: '4px 0 8px', paddingLeft: 22 }}>{children}</ol>,
      li: ({ children }) => <li style={{ marginBottom: 2 }}>{children}</li>,
      code: ({ children }) => (
        <code
          style={{
            background: token.colorFillTertiary,
            borderRadius: token.borderRadiusSM,
            fontFamily: token.fontFamilyCode,
            fontSize: 12,
            padding: '1px 4px',
          }}
        >
          {children}
        </code>
      ),
      pre: ({ children }) => (
        <pre
          style={{
            background: token.colorFillQuaternary,
            borderRadius: token.borderRadius,
            fontSize: 12,
            margin: '8px 0',
            overflowX: 'auto',
            padding: 10,
          }}
        >
          {children}
        </pre>
      ),
      table: ({ children }) => (
        <div style={{ marginBottom: 12, overflowX: 'auto' }}>
          <table style={{ borderCollapse: 'collapse', fontSize: 12, width: '100%' }}>
            {children}
          </table>
        </div>
      ),
      th: ({ children, align }) => (
        <th
          style={{
            ...cellBase,
            background: token.colorFillQuaternary,
            fontWeight: 600,
            textAlign: textAlignOf(align),
          }}
        >
          {children}
        </th>
      ),
      td: ({ children, align }) => (
        <td style={{ ...cellBase, textAlign: textAlignOf(align) }}>{children}</td>
      ),
      hr: () => <Divider style={{ margin: '12px 0' }} />,
      a: ({ href, children }) => (
        <a
          href={href}
          rel="noreferrer noopener"
          style={{ color: token.colorLink }}
          target="_blank"
          onClick={(event) => {
            if (typeof href !== 'string' || !/^https?:/i.test(href) || runtime !== 'tauri') {
              return;
            }
            // 桌面壳里交给系统浏览器：WebView 直接导航会把应用界面顶掉。
            event.preventDefault();
            void openUrl(href).catch(() => undefined);
          }}
        >
          {children}
        </a>
      ),
      // 隐私政策 §3.8：前端不加载任何远程资源。正文里的图片不渲染。
      img: () => null,
    };
  }, [token]);

  return (
    <div style={{ fontSize: 13, lineHeight: 1.75 }}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  );
}
