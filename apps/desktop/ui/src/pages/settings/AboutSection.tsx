/**
 * 设置 · 关于段（Plan B Task 5 · spec §6 / DR-35 / 裁定 4）。
 *
 * 版本与构建号来自 `app_environment`（与 `GeneralSection` / `StorageSection` 共用同一个
 * queryKey，一次会话只发一次）。demo 的 `build_number` 恒为 `'web-demo'`——它诚实标出
 * 运行形态，而不是编一个 CI 构建号。
 *
 * # 🔴 这里**不放**「扩展」（裁定 4）
 * skill 安装与导入、客服机器人整体推到二期。连置灰占位都不留：留一个点不动的入口，
 * 比不出现更容易被走查的人当成缺陷（spec §2）。判据在 `AboutSection.test.tsx`
 * ——中英两侧各扫一遍，出现「扩展 / skill / 客服机器人」任何一个就红。
 */
import { useRef, useState } from 'react';
import { Alert, Button, Card, Descriptions, Modal, Space, Typography } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { check } from '@tauri-apps/plugin-updater';
import { useTranslation } from 'react-i18next';

import * as client from '../../api/client';
import MarkdownDocument from '../../components/MarkdownDocument';
import { runtime } from '../../api/runtime';
import { describeIpcError } from '../../api/errors';
import type { SectionProps } from './sections';

export default function AboutSection(_props: SectionProps) {
  const { t, i18n } = useTranslation();
  const environmentQuery = useQuery({
    queryKey: ['app-environment'],
    queryFn: () => client.appEnvironment(),
  });
  const environment = environmentQuery.data ?? null;
  const environmentError = environmentQuery.isError ? environmentQuery.error : null;

  /**
   * 远程内容的版本事实。
   *
   * 🔴 与设置段共用 `['remote-status']` 这一个 queryKey：一次会话里两处看到的是
   * 同一份事实，不会出现"设置段说内置、关于页说远程"。
   */
  const remoteQuery = useQuery({
    queryKey: ['remote-status'],
    queryFn: () => client.remoteStatus(),
  });
  const legalQuery = useQuery({
    queryKey: ['remote-legal-index'],
    queryFn: () => client.remoteLegalIndex(),
  });
  const remote = remoteQuery.data ?? null;
  const legal = legalQuery.data ?? null;

  /** 「打开隐私政策」：正文现取，取不到就如实说取不到（不显示旧文本）。 */
  const [policy, setPolicy] = useState<{ title: string; text: string } | null>(null);
  const [policyError, setPolicyError] = useState<string | null>(null);
  // 两个请求各自的序号：交互互斥不仅要在“点击时”清状态，还要让**在途请求的迟到结果**失效。
  // 否则先点检查更新、再点隐私政策时，更新请求晚到仍会把「已是最新」回填到政策结果旁边。
  const policySeq = useRef(0);
  const updateSeq = useRef(0);

  /**
   * 「检查更新」（DR-R8 / 0.2）。
   *
   * 🔴 失败**只提示、不阻塞**：断网、更新端点不可达、签名配置缺失都只落成一行
   *    warning，页面其余内容照常可用 —— 更新检查是便利功能，不是启动前置条件。
   * 🔴 不在前台轮询：只有用户点这个按钮才发一次请求（隐私政策 §6 的口径）。
   */
  type UpdateCheck =
    | { status: 'idle' }
    | { status: 'available'; version: string; notes: string | null }
    | { status: 'none' }
    | { status: 'error'; message: string };
  const [updateCheck, setUpdateCheck] = useState<UpdateCheck>({ status: 'idle' });
  const [checkingUpdate, setCheckingUpdate] = useState(false);

  async function onCheckUpdate() {
    // 两个结果区互斥：点「检查更新」时清掉上一次隐私政策的错误/结果，
    // 并让在途的隐私请求结果失效。
    const seq = ++updateSeq.current;
    ++policySeq.current;
    setPolicyError(null);
    setUpdateCheck({ status: 'idle' });
    setCheckingUpdate(true);
    try {
      const update = await check();
      if (seq !== updateSeq.current) return;
      if (update === null) {
        setUpdateCheck({ status: 'none' });
      } else {
        setUpdateCheck({
          status: 'available',
          version: update.version,
          notes: update.body?.trim() ? update.body : null,
        });
      }
    } catch (error) {
      if (seq !== updateSeq.current) return;
      setUpdateCheck({
        status: 'error',
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      if (seq === updateSeq.current) setCheckingUpdate(false);
    }
  }
  const locale = i18n.language === 'en-US' ? 'en-US' : 'zh-CN';

  async function openPolicy() {
    // 两个结果区互斥：打开政策时清掉上一次「检查更新」的结果，
    // 并让在途的更新请求结果失效（含 loading 态），避免同屏并存。
    const seq = ++policySeq.current;
    ++updateSeq.current;
    setCheckingUpdate(false);
    setUpdateCheck({ status: 'idle' });
    setPolicyError(null);
    try {
      let doc;
      try {
        doc = await client.remoteLegalGet('privacy_policy', locale);
      } catch (error) {
        if (seq !== policySeq.current) return;
        // 本地首次启动时远程索引可能还没同步：同步一次后重试，
        // 避免用户必须先手动去「远程内容」点「立即同步」才能看政策。
        if (!(error instanceof client.IpcRequestError && error.code.startsWith('remote/'))) {
          throw error;
        }
        // 同步命令本身按契约不因网络失败抛错；这里只兜 IPC 异常，
        // 真正的失败由下面的重试结果体现（仍取不到就显示「暂时无法获取」）。
        await client.remoteSync().catch(() => undefined);
        if (seq !== policySeq.current) return;
        doc = await client.remoteLegalGet('privacy_policy', locale);
      }
      if (seq !== policySeq.current) return;
      if (doc.text === null) {
        setPolicyError(t('settings.aboutExtra.unavailable'));
        return;
      }
      setPolicy({ title: doc.title ?? t('settings.aboutExtra.openPrivacy'), text: doc.text });
    } catch (error) {
      if (seq !== policySeq.current) return;
      // 法务文档没有内置兜底：remote/* 失败时说「取不到最新政策」，
      // 不要说「已继续使用本地版本」——客户端里根本没有这份本地正文。
      if (error instanceof client.IpcRequestError && error.code.startsWith('remote/')) {
        setPolicyError(t('settings.aboutExtra.unavailable'));
      } else {
        setPolicyError(describeIpcError(error, t));
      }
    }
  }

  const privacyDoc = (legal?.value as { docs?: Record<string, Record<string, { version?: number; title?: string }>> } | null)
    ?.docs?.privacy_policy?.[locale];
  const rulepackVersion =
    remote?.items.find((item) => item.key === 'rulepacks')?.version ??
    remote?.builtin_versions.find((item) => item.key === 'rulepacks')?.version;
  const lastSyncAt = remote?.last_sync?.started_at ?? null;

  return (
    <Card
      size="small"
      title={t('settings.sections.about')}
      loading={environment === null && environmentError === null}
    >
      {environmentError !== null ? (
        <Alert
          type="error"
          showIcon
          message={t('settings.page.environmentFailed')}
          description={describeIpcError(environmentError, t)}
        />
      ) : null}
      {environment !== null && (
        <Space direction="vertical" size={12} style={{ width: '100%' }}>
          <Typography.Title level={5} style={{ margin: 0 }}>
            {t('common.appName')}
          </Typography.Title>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {t('common.tagline')}
          </Typography.Text>

          <Descriptions
            size="small"
            column={1}
            items={[
              {
                key: 'version',
                label: t('settings.about.version'),
                children: environment.app_version,
              },
              {
                key: 'build',
                label: t('settings.about.build'),
                children: environment.build_number,
              },
              {
                key: 'rulepack',
                label: t('settings.aboutExtra.rulepack'),
                children: rulepackVersion === undefined ? t('settings.remote.unknown') : rulepackVersion,
              },
              {
                key: 'legal',
                label: t('settings.aboutExtra.legal'),
                children: privacyDoc?.version === undefined ? t('settings.remote.unknown') : privacyDoc.version,
              },
              {
                key: 'lastSync',
                label: t('settings.aboutExtra.lastSync'),
                children: lastSyncAt ?? t('settings.remote.never'),
              },
              {
                key: 'licenses',
                label: t('settings.about.licenses'),
                children: (
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {t('settings.about.licensesValue')}
                  </Typography.Text>
                ),
              },
            ]}
          />

          <Space direction="vertical" size={4}>
            <Space wrap>
              <Button onClick={() => void openPolicy()}>{t('settings.aboutExtra.openPrivacy')}</Button>
              {runtime === 'tauri' && (
                <Button loading={checkingUpdate} onClick={() => void onCheckUpdate()}>
                  {checkingUpdate
                    ? t('settings.aboutExtra.checkingUpdate')
                    : t('settings.aboutExtra.checkUpdate')}
                </Button>
              )}
            </Space>
            {updateCheck.status === 'available' && (
              <Space direction="vertical" size={2}>
                <Typography.Text style={{ fontSize: 12 }}>
                  {t('settings.aboutExtra.updateAvailable', { version: updateCheck.version })}
                </Typography.Text>
                {updateCheck.notes !== null && (
                  <Typography.Paragraph
                    type="secondary"
                    style={{ fontSize: 12, marginBottom: 0, whiteSpace: 'pre-wrap' }}
                  >
                    {updateCheck.notes}
                  </Typography.Paragraph>
                )}
              </Space>
            )}
            {updateCheck.status === 'none' && (
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {t('settings.aboutExtra.upToDate')}
              </Typography.Text>
            )}
            {updateCheck.status === 'error' && (
              <Typography.Text type="warning" style={{ fontSize: 12 }}>
                {t('settings.aboutExtra.updateCheckFailed', { message: updateCheck.message })}
              </Typography.Text>
            )}
            {policyError !== null && (
              <Typography.Text type="warning" style={{ fontSize: 12 }}>
                {policyError}
              </Typography.Text>
            )}
          </Space>

          <Modal
            open={policy !== null}
            title={policy?.title}
            footer={<Button onClick={() => setPolicy(null)}>{t('common.close')}</Button>}
            onCancel={() => setPolicy(null)}
            styles={{ body: { maxHeight: '70vh', overflowY: 'auto' } }}
            width={760}
          >
            {policy !== null && <MarkdownDocument text={policy.text} />}
          </Modal>

        </Space>
      )}
    </Card>
  );
}
