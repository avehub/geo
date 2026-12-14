/**
 * 测试渲染基座的**性能不变量**守卫（2026-12-14）。
 *
 * # 守的是什么
 * `render.tsx` 里的 `theme={{ hashed: false }}` 把 antd cssinjs 的选择器 hash 关掉，
 * 让 jsdom 的 `getComputedStyle`（逐元素 × 逐规则做选择器匹配，且任何 DOM 变更都清空
 * 整份文档样式缓存）不再被约 2000 条 `:where(.css-<hash>)` 规则拖死。实测收益：
 * 单次冷 `getByRole` 8.6s→3.5s、`PromptSetPage.test.tsx` 167s→77s、全量门禁 318s→184s。
 *
 * # 为什么值得一条用例
 * 这行 theme 看起来像随手写的装饰参数，删掉它所有用例**仍然全绿**——只是门禁悄悄慢回 3 倍、
 * 并在负载机器上重新打爆 60s 超时。这类「删了不红、红了查不到」的开关必须有自己的守卫。
 *
 * # 判据非永真
 * 只断言「hash 类缺席」会漏掉一种假绿：antd 根本没渲染（那也没有 hash 类）。所以配一条
 * 对照组——antd 的组件类（`.ant-btn` / `.ant-table`）必须在，证明样式体系真的在跑、
 * 只是不带 hash。
 */
import { describe, expect, it } from 'vitest';
import { Button, Table } from 'antd';

import { renderWithProviders } from './render';

describe('render 基座 · antd 样式 hash 关闭', () => {
  it('渲染出的 DOM 不带 cssinjs 的 hash 类，但 antd 组件类仍在', () => {
    renderWithProviders(
      <>
        <Button>按钮</Button>
        <Table
          rowKey="id"
          dataSource={[{ id: '1', text: '行' }]}
          columns={[{ title: '文本', dataIndex: 'text' }]}
        />
      </>,
    );

    // 对照组：antd 真的渲染了组件与它的 class 体系。
    expect(document.querySelector('.ant-btn')).not.toBeNull();
    expect(document.querySelector('.ant-table')).not.toBeNull();

    // 不变量：cssinjs 的 hash 类（`css-<hash>`，含 dev 标记串）一个都不该出现。
    const hashed = document.querySelectorAll('[class*="css-"]');
    expect(hashed, `出现了 ${hashed.length} 个带 cssinjs hash 的节点，性能开关被关掉了？`).toHaveLength(0);
    expect(document.body.innerHTML).not.toContain('css-dev-only-do-not-override');
  });
});
