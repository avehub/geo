/**
 * 设置 · 关于段（Plan B Task 5 · spec §6 / DR-35 / 裁定 4）。
 *
 * 两条靶心：
 * ① 版本与构建号来自 `app_environment`（桩里填独特值，写死就红）；
 * ② 🔴 「扩展」「skill」「客服机器人」**一个都不出现**——产品负责人 2026-09-29 裁定 4
 *    把它们整体推到二期，连置灰占位都不留（spec §2：留一个点不动的入口，比不出现
 *    更容易被走查的人当成缺陷）。中英两侧各扫一遍。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

// 🔴 更新检查走 Tauri updater 插件；测试里只验证「按钮 → 状态 → 文案」，
//    绝不联网、也绝不真的去读更新端点（AGENTS 硬性规则：测试禁止打真网络）。
vi.mock('@tauri-apps/plugin-updater', () => ({ check: vi.fn() }));
// 「重启升级」走 process 插件的 relaunch；测试里只验调用次数，绝不真的重启进程。
vi.mock('@tauri-apps/plugin-process', () => ({ relaunch: vi.fn() }));

import { check } from '@tauri-apps/plugin-updater';
import { relaunch } from '@tauri-apps/plugin-process';
import SettingsPage from '../SettingsPage';
import { mockInvoke, type StubValue } from '../../test/invoke-mock';
import { renderAtRoute } from '../../test/render';
import { makeAppSettings, PROVIDERS } from '../../test/fixtures';
import { readRepoFile } from '../../test/repo-file';
import type { AppEnvironment } from '../../api/types';

const ENVIRONMENT: AppEnvironment = {
  app_version: '9.9.9',
  build_number: 'stub-build-42',
  permissions: {
    notification: 'unsupported',
    files_and_folders: 'unsupported',
    screen_recording: 'unsupported',
  },
  storage: {
    data_dir: '/tmp/gdk-stub/data',
    db_path: '/tmp/gdk-stub/data/geo.sqlite3',
    db_size_bytes: 1024,
    screenshots_dir: '/tmp/gdk-stub/data/screenshots',
    log_dir: '/tmp/gdk-stub/data/logs',
    export_dir: null,
    migrations_applied: 1,
  },
};

function stubRemote() {
  mockInvoke.stubAlways('remote_status', () => ({
    base_url: 'https://geoapi.gaodekuai.com/client/v1',
    public_key_configured: true,
    last_sync: null,
    items: [
      {
        key: 'rulepacks',
        version: 424242,
        sha256: '',
        source: 'remote',
        accepted_at: '2026-11-18T00:00:00Z',
      },
    ],
    builtin_versions: [],
    degraded: false,
  }));
  mockInvoke.stubAlways('remote_legal_index', () => ({
    key: 'legal',
    version: 7,
    sha256: '',
    source: 'remote',
    accepted_at: '2026-11-18T00:00:00Z',
    degraded: false,
    value: {
      schema_version: 1,
      version: 7,
      docs: { privacy_policy: { 'zh-CN': { version: 3, title: '隐私政策', path: 'legal/x.md', sha256: '' } } },
    },
  }));
  // `remote_legal_get` 由各用例自己 stub：默认注册一条会让"点按钮"的用例拿到错误的一条。
}

function stub(environmentError?: StubValue) {
  stubRemote();
  mockInvoke.stubAlways('llm_providers', () => PROVIDERS);
  mockInvoke.stubAlways('settings_get', () => makeAppSettings());
  mockInvoke.stubAlways('settings_update', (args) => args.settings);
  mockInvoke.stubAlways(
    'app_environment',
    environmentError ?? (ENVIRONMENT as unknown as StubValue),
    environmentError === undefined ? 'resolve' : 'reject',
  );
}

function renderAbout(locale?: 'zh-CN' | 'en-US') {
  return renderAtRoute(<SettingsPage />, '/settings/:section', '/settings/about', locale);
}

describe('设置 · 关于段', () => {
  beforeEach(() => mockInvoke.reset());

  it('🔴 app_environment 失败时显示错误码，而不是永远 skeleton', async () => {
    stub({ code: 'ipc/unknown_command', params: { cmd: 'app_environment' }, message: '' });
    renderAbout();

    expect(await screen.findByText('读取本机环境失败')).toBeInTheDocument();
    expect(screen.queryByText('9.9.9')).not.toBeInTheDocument();
  });

  it('版本与构建号来自 app_environment，不是写死的', async () => {
    stub();
    renderAbout();

    expect(await screen.findByText('9.9.9')).toBeInTheDocument();
    expect(screen.getByText('stub-build-42')).toBeInTheDocument();
    expect(screen.getByText('版本')).toBeInTheDocument();
    expect(screen.getByText('构建号')).toBeInTheDocument();
    expect(
      screen.queryByText('本轮为演示版本；桌面端专属能力与后续功能会在正式版本中提供。'),
    ).toBeNull();
    expect(mockInvoke.callsOf('app_environment').length).toBeGreaterThan(0);
  });

  it('开源许可一栏在（两侧同值的专有名词清单）', async () => {
    stub();
    renderAbout();

    expect(await screen.findByText('开源许可')).toBeInTheDocument();
    expect(screen.getByText(/Ant Design/)).toBeInTheDocument();
    expect(screen.getByText(/Tauri/)).toBeInTheDocument();
  });

  it('🔴 裁定 4：「扩展」「skill」「客服机器人」一个都不出现（连置灰占位都不留）', async () => {
    stub();
    renderAbout();
    await screen.findByText('9.9.9');

    const body = document.body.textContent ?? '';
    for (const banned of ['扩展', 'skill', 'Skill', '客服机器人', '客服']) {
      expect(body, `${banned} 不该出现在关于段`).not.toContain(banned);
    }
    expect(screen.queryByText('扩展')).not.toBeInTheDocument();
    expect(screen.queryByText(/客服机器人/)).not.toBeInTheDocument();
  });

  it('🔴 同一批禁词在 en-US 下也一个都不出现', async () => {
    stub();
    renderAbout('en-US');
    await screen.findByText('9.9.9');

    const body = document.body.textContent ?? '';
    for (const banned of ['Extension', 'extension', 'skill', 'Skill', 'support bot', 'Support bot']) {
      expect(body, `${banned} should not appear in About`).not.toContain(banned);
    }
  });

  it('显示规则包与法务文档版本（来自 remote_status / remote_legal_index）', async () => {
    stub();
    renderAbout();
    await screen.findByText('9.9.9');

    expect(screen.getByText('规则包版本')).toBeInTheDocument();
    expect(await screen.findByText('424242')).toBeInTheDocument();
    expect(screen.getByText('法务文档版本')).toBeInTheDocument();
    expect(screen.getByText('3')).toBeInTheDocument();
  });

  it('🔴 隐私政策取不到正文时如实说取不到，绝不显示旧文本', async () => {
    stub();
    mockInvoke.stubAlways('remote_legal_get', () => ({
      key: 'legal:privacy_policy:zh-CN',
      version: 0,
      sha256: '',
      source: 'none',
      accepted_at: null,
      degraded: true,
      title: null,
      text: null,
    }));
    renderAbout();
    await screen.findByText('9.9.9');

    await userEvent.click(screen.getByRole('button', { name: '隐私政策' }));
    await waitFor(() => expect(screen.getByText(/暂时无法获取最新政策/)).toBeInTheDocument());
  });

  it('远程索引还没同步时，点隐私政策会自动同步一次再重试', async () => {
    stub();
    mockInvoke.stub(
      'remote_legal_get',
      { code: 'remote/unavailable', params: { reason: 'no_legal_index' }, message: '' },
      'reject',
    );
    mockInvoke.stub('remote_legal_get', () => ({
      key: 'legal:privacy_policy:zh-CN',
      version: 1,
      sha256: '',
      source: 'remote',
      accepted_at: '2026-12-19T00:00:00Z',
      degraded: false,
      title: '隐私政策',
      text: '同步后拿到的正文。',
    }));
    mockInvoke.stubAlways('remote_sync', () => ({
      status: 'ok',
      changed: ['legal'],
      failed: [],
      degraded: false,
      started_at: '2026-12-19T00:00:00Z',
      finished_at: '2026-12-19T00:00:01Z',
      error_code: null,
    }));
    renderAbout();
    await screen.findByText('9.9.9');

    await userEvent.click(screen.getByRole('button', { name: '隐私政策' }));
    expect(await screen.findByText('同步后拿到的正文。')).toBeInTheDocument();
    expect(mockInvoke.callsOf('remote_sync')).toHaveLength(1);
    expect(mockInvoke.callsOf('remote_legal_get')).toHaveLength(2);
  });

  it('🔴 隐私政策按 Markdown 文档渲染（只读），不显示 md 记号', async () => {
    stub();
    const markdown = [
      '# 隐私政策正文',
      '',
      '> 文首说明：本文以当前代码实现为准。',
      '',
      '这是 **加粗** 与 `代码` 的段落。',
      '',
      '| 信息 | 保存位置 |',
      '|---|---|',
      '| 项目 | 本地数据库 |',
      '',
      '- 列表项一',
      '- 列表项二',
      '',
      '## 小节标题',
    ].join('\n');
    mockInvoke.stubAlways('remote_legal_get', () => ({
      key: 'legal:privacy_policy:zh-CN',
      version: 3,
      sha256: '',
      source: 'remote',
      accepted_at: '2026-11-18T00:00:00Z',
      degraded: false,
      title: '隐私政策',
      text: markdown,
    }));
    renderAbout();
    await screen.findByText('9.9.9');

    await userEvent.click(screen.getByRole('button', { name: '隐私政策' }));

    // 标题被渲染成真正的 heading，而不是把 `#` 原样显示。
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByRole('heading', { name: '隐私政策正文' })).toBeInTheDocument();
    expect(within(dialog).getByRole('heading', { name: '小节标题' })).toBeInTheDocument();
    // 加粗变成 <strong>，表格变成真正的 table（Descriptions 自己也有一张 table，必须限定在弹窗里）。
    expect(within(dialog).getByText('加粗').tagName).toBe('STRONG');
    expect(within(dialog).getByRole('table')).toBeInTheDocument();
    expect(within(dialog).getByText('本地数据库')).toBeInTheDocument();
    expect(within(dialog).getByText('列表项一')).toBeInTheDocument();

    // Markdown 记号本身不出现（否则就是「把 md 源码当正文显示」）。
    const body = document.body.textContent ?? '';
    for (const raw of ['# 隐私政策正文', '**加粗**', '|---|', '| 信息 | 保存位置 |', '- 列表项一', '`代码`']) {
      expect(body, `${raw} 不该作为原文显示`).not.toContain(raw);
    }

    // 只读：没有任何可编辑控件。
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(document.querySelector('[contenteditable="true"]')).toBeNull();
  });

  it('🔴 真实隐私政策草稿按文档渲染：标题成 heading、表格成 table，源码记号不外露', async () => {
    stub();
    const policyText = readRepoFile('docs', 'legal', 'privacy-policy.zh-CN.md');
    mockInvoke.stubAlways('remote_legal_get', () => ({
      key: 'legal:privacy_policy:zh-CN',
      version: 3,
      sha256: '',
      source: 'remote',
      accepted_at: '2026-11-18T00:00:00Z',
      degraded: false,
      title: '隐私政策',
      text: policyText,
    }));
    renderAbout();
    await screen.findByText('9.9.9');

    await userEvent.click(screen.getByRole('button', { name: '隐私政策' }));
    const dialog = await screen.findByRole('dialog');

    expect(
      await within(dialog).findByRole('heading', { name: '稿钱GEO客户端 · 隐私政策' }),
    ).toBeInTheDocument();
    expect(within(dialog).getAllByRole('heading').length).toBeGreaterThan(10);
    expect(within(dialog).getAllByRole('table').length).toBeGreaterThanOrEqual(8);

    const text = dialog.textContent ?? '';
    for (const raw of ['## 1. 概述', '| 信息 | 由哪个功能填入 | 保存位置 |', '|---|']) {
      expect(text, `${raw} 不该作为原文显示`).not.toContain(raw);
    }
  });

  it('🔴 Markdown 里的原始 HTML 不会变成可执行节点', async () => {
    stub();
    mockInvoke.stubAlways('remote_legal_get', () => ({
      key: 'legal:privacy_policy:zh-CN',
      version: 3,
      sha256: '',
      source: 'remote',
      accepted_at: '2026-11-18T00:00:00Z',
      degraded: false,
      title: '隐私政策',
      text: '正常段落。\n\n<script>window.__policyPwned = true;</script>',
    }));
    renderAbout();
    await screen.findByText('9.9.9');

    await userEvent.click(screen.getByRole('button', { name: '隐私政策' }));
    expect(await screen.findByText('正常段落。')).toBeInTheDocument();
    expect(document.querySelector('script')).toBeNull();
    expect((window as unknown as { __policyPwned?: boolean }).__policyPwned).toBeUndefined();
  });

  it('隐私政策会展示远程正文（与安装包内文本同源）', async () => {
    stub();
    mockInvoke.stubAlways('remote_legal_get', () => ({
      key: 'legal:privacy_policy:zh-CN',
      version: 3,
      sha256: '',
      source: 'remote',
      accepted_at: '2026-11-18T00:00:00Z',
      degraded: false,
      title: '隐私政策',
      text: '这是远程发布的正文。',
    }));
    renderAbout();
    await screen.findByText('9.9.9');

    await userEvent.click(screen.getByRole('button', { name: '隐私政策' }));
    expect(await screen.findByText('这是远程发布的正文。')).toBeInTheDocument();
  });

  it('en-US 下骨架文案都是英文', async () => {
    stub();
    renderAbout('en-US');

    expect(await screen.findByRole('heading', { name: 'About' })).toBeInTheDocument();
    // 先等数据到位：`app_environment` 回来之前这一段渲染的是 Card 的 loading 骨架。
    await screen.findByText('9.9.9');
    expect(screen.getByText('Version')).toBeInTheDocument();
    expect(screen.getByText('Build')).toBeInTheDocument();
    expect(screen.getByText('Open-source licenses')).toBeInTheDocument();
  });
});


describe('设置 · 关于段 · 检查更新（0.2 自动更新）', () => {
  beforeEach(() => {
    mockInvoke.reset();
    vi.mocked(check).mockReset();
  });

  it('🔴 有新版：显示版本号与更新日志（走 i18n，不用绝对化用语）', async () => {
    stub();
    vi.mocked(check).mockResolvedValue({
      version: '0.2.0',
      currentVersion: '0.1.0',
      body: '新增自动更新检查与远程内容同步。',
    } as never);
    renderAbout();
    await screen.findByText('9.9.9');

    await userEvent.click(screen.getByRole('button', { name: '检查更新' }));

    expect(await screen.findByText(/发现新版本/)).toBeInTheDocument();
    expect(screen.getByText(/0\.2\.0/)).toBeInTheDocument();
    expect(screen.getByText('新增自动更新检查与远程内容同步。')).toBeInTheDocument();
  });

  it('没有新版：如实说已是最新（不编造版本）', async () => {
    stub();
    vi.mocked(check).mockResolvedValue(null);
    renderAbout();
    await screen.findByText('9.9.9');

    await userEvent.click(screen.getByRole('button', { name: '检查更新' }));

    expect(await screen.findByText(/已是最新版本/)).toBeInTheDocument();
  });

  it('🔴 失败只提示不阻塞：显示失败原因，按钮恢复可点，页面其余内容照常', async () => {
    stub();
    vi.mocked(check).mockRejectedValue(new Error('network unreachable'));
    renderAbout();
    await screen.findByText('9.9.9');

    const button = screen.getByRole('button', { name: '检查更新' });
    await userEvent.click(button);

    expect(await screen.findByText(/检查更新失败：network unreachable/)).toBeInTheDocument();
    // 不阻塞：按钮回到可点状态，版本信息仍在
    await waitFor(() => expect(button).toBeEnabled());
    expect(screen.getByText('9.9.9')).toBeInTheDocument();
  });

  it('🔴 点击隐私政策会清掉上一次「检查更新」的结果，两个状态不并存', async () => {
    stub();
    vi.mocked(check).mockResolvedValue(null);
    mockInvoke.stubAlways('remote_legal_get', () => ({
      key: 'legal:privacy_policy:zh-CN',
      version: 1,
      sha256: '',
      source: 'remote',
      accepted_at: '2026-12-19T00:00:00Z',
      degraded: false,
      title: '隐私政策',
      text: '这是本地发布的正文。',
    }));
    renderAbout();
    await screen.findByText('9.9.9');

    await userEvent.click(screen.getByRole('button', { name: '检查更新' }));
    expect(await screen.findByText(/已是最新版本/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: '隐私政策' }));
    expect(await screen.findByText('这是本地发布的正文。')).toBeInTheDocument();
    expect(screen.queryByText(/已是最新版本/)).not.toBeInTheDocument();
  });

  it('🔴 点击检查更新会清掉隐私政策错误，且不再显示「已继续使用本地版本」', async () => {
    stub();
    vi.mocked(check).mockResolvedValue(null);
    mockInvoke.stubAlways(
      'remote_legal_get',
      { code: 'remote/unavailable', params: { reason: 'no_legal_index' }, message: '' },
      'reject',
    );
    renderAbout();
    await screen.findByText('9.9.9');

    await userEvent.click(screen.getByRole('button', { name: '隐私政策' }));
    expect(await screen.findByText(/暂时无法获取最新政策/)).toBeInTheDocument();
    expect(screen.queryByText(/已继续使用本地版本/)).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: '检查更新' }));
    expect(await screen.findByText(/已是最新版本/)).toBeInTheDocument();
    expect(screen.queryByText(/暂时无法获取最新政策/)).not.toBeInTheDocument();
  });

  it('🔴 检查更新尚未返回时打开隐私政策，迟到的「已是最新」不得回填', async () => {
    stub();
    let resolveCheck!: (value: null) => void;
    vi.mocked(check).mockReturnValue(
      new Promise<null>((resolve) => {
        resolveCheck = resolve;
      }) as never,
    );
    mockInvoke.stubAlways('remote_legal_get', () => ({
      key: 'legal:privacy_policy:zh-CN',
      version: 1,
      sha256: '',
      source: 'remote',
      accepted_at: '2026-12-19T00:00:00Z',
      degraded: false,
      title: '隐私政策',
      text: '这是本地发布的正文。',
    }));
    renderAbout();
    await screen.findByText('9.9.9');

    await userEvent.click(screen.getByRole('button', { name: '检查更新' }));
    await userEvent.click(screen.getByRole('button', { name: '隐私政策' }));
    expect(await screen.findByText('这是本地发布的正文。')).toBeInTheDocument();

    resolveCheck(null);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '检查更新' })).toBeEnabled(),
    );
    expect(screen.queryByText(/已是最新版本/)).not.toBeInTheDocument();
  });

  it('en-US 下按钮与结果文案都是英文', async () => {
    stub();
    vi.mocked(check).mockResolvedValue(null);
    renderAbout('en-US');
    await screen.findByText('9.9.9');

    await userEvent.click(screen.getByRole('button', { name: 'Check for updates' }));

    expect(await screen.findByText(/up to date/i)).toBeInTheDocument();
  });
});

/**
 * 应用内升级（2026-12-25 · 飞书式升级流程）。
 *
 * 靶心：能检测到新版只是第一步，用户必须能**真的升上去**——
 * 「立即升级」→ 下载进度 → 安装 → 「重启升级」→ 重启应用。
 * 失败要如实说失败（不假装成功），重试能从头再来。
 */
type UpdateStub = {
  version: string;
  currentVersion: string;
  body?: string;
  download: (onEvent?: (event: unknown) => void) => Promise<void>;
  install: () => Promise<void>;
};

function stubUpdate(overrides: Partial<UpdateStub> = {}): UpdateStub {
  return {
    version: '0.4.2',
    currentVersion: '0.4.0',
    body: '品牌名更正为稿钱GEO；补齐 macOS 自动更新产物与发布校验清单。',
    download: vi.fn(async () => undefined),
    install: vi.fn(async () => undefined),
    ...overrides,
  };
}

describe('设置 · 关于段 · 应用内升级（立即升级 → 进度 → 重启升级）', () => {
  beforeEach(() => {
    mockInvoke.reset();
    vi.mocked(check).mockReset();
    vi.mocked(relaunch).mockReset();
  });

  it('🔴 发现新版：给出「立即升级」按钮，而不是只给一行文字', async () => {
    stub();
    vi.mocked(check).mockResolvedValue(stubUpdate() as never);
    renderAbout();
    await screen.findByText('9.9.9');

    await userEvent.click(screen.getByRole('button', { name: '检查更新' }));

    expect(await screen.findByRole('button', { name: '立即升级' })).toBeInTheDocument();
  });

  it('🔴 点「立即升级」：下载进度百分比 → 安装 → 给出「重启升级」', async () => {
    stub();
    let emit: ((event: unknown) => void) | undefined;
    let finishDownload!: () => void;
    let finishInstall!: () => void;
    const update = stubUpdate({
      download: vi.fn((onEvent?: (event: unknown) => void) => {
        emit = onEvent;
        return new Promise<void>((resolve) => {
          finishDownload = resolve;
        });
      }),
      install: vi.fn(
        () =>
          new Promise<void>((resolve) => {
            finishInstall = resolve;
          }),
      ),
    });
    vi.mocked(check).mockResolvedValue(update as never);
    renderAbout();
    await screen.findByText('9.9.9');

    await userEvent.click(screen.getByRole('button', { name: '检查更新' }));
    await userEvent.click(await screen.findByRole('button', { name: '立即升级' }));

    emit?.({ event: 'Started', data: { contentLength: 2000 } });
    emit?.({ event: 'Progress', data: { chunkLength: 500 } });
    expect(await screen.findByText(/正在下载更新 25%/)).toBeInTheDocument();
    expect(screen.getByText(/500 B \/ 2\.0 KB/)).toBeInTheDocument();

    finishDownload();
    expect(await screen.findByText('正在安装更新…')).toBeInTheDocument();
    expect(update.install).toHaveBeenCalledTimes(1);

    finishInstall();
    expect(await screen.findByText('更新已安装，重启应用后生效。')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重启升级' })).toBeInTheDocument();
  });

  it('总大小未知时只说正在下载（不编造百分比）', async () => {
    stub();
    let emit: ((event: unknown) => void) | undefined;
    let finishDownload!: () => void;
    const update = stubUpdate({
      download: vi.fn((onEvent?: (event: unknown) => void) => {
        emit = onEvent;
        return new Promise<void>((resolve) => {
          finishDownload = resolve;
        });
      }),
    });
    vi.mocked(check).mockResolvedValue(update as never);
    renderAbout();
    await screen.findByText('9.9.9');

    await userEvent.click(screen.getByRole('button', { name: '检查更新' }));
    await userEvent.click(await screen.findByRole('button', { name: '立即升级' }));

    emit?.({ event: 'Started', data: {} });
    emit?.({ event: 'Progress', data: { chunkLength: 500 } });

    expect(await screen.findByText('正在下载更新…（已下载 500 B）')).toBeInTheDocument();
    expect(screen.queryByText(/%/)).toBeNull();
    finishDownload();
  });

  it('🔴 点「重启升级」：调用 relaunch 重启应用', async () => {
    stub();
    vi.mocked(relaunch).mockResolvedValue(undefined);
    vi.mocked(check).mockResolvedValue(stubUpdate() as never);
    renderAbout();
    await screen.findByText('9.9.9');

    await userEvent.click(screen.getByRole('button', { name: '检查更新' }));
    await userEvent.click(await screen.findByRole('button', { name: '立即升级' }));
    await userEvent.click(await screen.findByRole('button', { name: '重启升级' }));

    expect(relaunch).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('正在重启应用…')).toBeInTheDocument();
  });

  it('🔴 下载失败：如实报错、不假装成功；「重试」重新检查后可以再升', async () => {
    stub();
    const update = stubUpdate({
      download: vi.fn(async () => {
        throw new Error('network down');
      }),
    });
    vi.mocked(check).mockResolvedValue(update as never);
    renderAbout();
    await screen.findByText('9.9.9');

    await userEvent.click(screen.getByRole('button', { name: '检查更新' }));
    await userEvent.click(await screen.findByRole('button', { name: '立即升级' }));

    expect(await screen.findByText(/更新失败：network down/)).toBeInTheDocument();
    expect(update.install).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: '重启升级' })).toBeNull();

    vi.mocked(check).mockResolvedValue(stubUpdate() as never);
    // antd 在两个汉字的按钮里会自动插空格（`重试` → `重 试`），按可访问名用正则匹配。
    await userEvent.click(screen.getByRole('button', { name: /重\s*试/ }));

    expect(await screen.findByRole('button', { name: '立即升级' })).toBeInTheDocument();
    expect(screen.queryByText(/更新失败/)).toBeNull();
  });

  it('🔴 下载中：「检查更新」禁用，点隐私政策也不清掉升级进度', async () => {
    stub();
    mockInvoke.stubAlways('remote_legal_get', () => ({
      key: 'legal:privacy_policy:zh-CN',
      version: 1,
      sha256: '',
      source: 'remote',
      accepted_at: '2026-12-19T00:00:00Z',
      degraded: false,
      title: '隐私政策',
      text: '这是本地发布的正文。',
    }));
    let finishDownload!: () => void;
    const update = stubUpdate({
      download: vi.fn(
        () =>
          new Promise<void>((resolve) => {
            finishDownload = resolve;
          }),
      ),
    });
    vi.mocked(check).mockResolvedValue(update as never);
    renderAbout();
    await screen.findByText('9.9.9');

    await userEvent.click(screen.getByRole('button', { name: '检查更新' }));
    await userEvent.click(await screen.findByRole('button', { name: '立即升级' }));

    expect(screen.getByRole('button', { name: '检查更新' })).toBeDisabled();

    await userEvent.click(screen.getByRole('button', { name: '隐私政策' }));
    expect(await screen.findByText('这是本地发布的正文。')).toBeInTheDocument();
    expect(screen.getByText(/正在下载更新/)).toBeInTheDocument();

    finishDownload();
    expect(await screen.findByText('更新已安装，重启应用后生效。')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '检查更新' })).toBeDisabled();
  });

  it('en-US：升级流程文案是英文', async () => {
    stub();
    vi.mocked(relaunch).mockResolvedValue(undefined);
    vi.mocked(check).mockResolvedValue(stubUpdate() as never);
    renderAbout('en-US');
    await screen.findByText('9.9.9');

    await userEvent.click(screen.getByRole('button', { name: 'Check for updates' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Update now' }));

    expect(
      await screen.findByText('The update is installed. Restart the app to apply it.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Restart to update' })).toBeInTheDocument();
  });
});
