/**
 * 设置 · 关于段 · 应用内升级面板（2026-12-25 · 按飞书客户端升级流程）。
 *
 * 纯展示：状态与动作都在 `AboutSection`（下载 / 安装 / 重启都要拿着 `Update` 句柄与序号）。
 *
 * 五段界面，与 `UpdateState` 一一对应：
 * - `available`：「立即升级」；
 * - `downloading`：进度条 + 百分比（总大小未知时只说正在下载，不编造百分比）；
 * - `installing`：正在安装更新…；
 * - `ready`：「重启升级」——新包已写回磁盘，重启应用才生效；
 * - `restarting` / `applyFailed`：正在重启 / 失败原因 + 「重试」。
 */
import { Button, Progress, Space, Typography } from 'antd';
import { useTranslation } from 'react-i18next';

import { bytesText } from '../../components/format';
import { releaseOf, type UpdateState } from './update-state';

export interface UpdatePanelProps {
  state: UpdateState;
  onStartUpdate: () => void;
  onRestartUpdate: () => void;
  onRetryUpdate: () => void;
}

export default function UpdatePanel({
  state,
  onStartUpdate,
  onRestartUpdate,
  onRetryUpdate,
}: UpdatePanelProps) {
  const { t } = useTranslation();

  if (state.status === 'idle') return null;
  if (state.status === 'none') {
    return (
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        {t('settings.aboutExtra.upToDate')}
      </Typography.Text>
    );
  }
  if (state.status === 'checkFailed') {
    return (
      <Typography.Text type="warning" style={{ fontSize: 12 }}>
        {t('settings.aboutExtra.updateCheckFailed', { message: state.message })}
      </Typography.Text>
    );
  }

  const release = releaseOf(state);
  if (release === null) return null;

  const downloadPercent =
    state.status === 'downloading' && state.total !== null && state.total > 0
      ? Math.min(100, Math.round((state.downloaded / state.total) * 100))
      : null;

  return (
    <Space direction="vertical" size={2} style={{ width: '100%' }}>
      <Typography.Text style={{ fontSize: 12 }}>
        {t('settings.aboutExtra.updateAvailable', { version: release.version })}
      </Typography.Text>
      {release.notes !== null && (
        <Typography.Paragraph
          type="secondary"
          style={{ fontSize: 12, marginBottom: 0, whiteSpace: 'pre-wrap' }}
        >
          {release.notes}
        </Typography.Paragraph>
      )}
      {state.status === 'available' && (
        <Button size="small" type="primary" onClick={onStartUpdate}>
          {t('settings.aboutExtra.startUpdate')}
        </Button>
      )}
      {state.status === 'downloading' && (
        <Space direction="vertical" size={2} style={{ width: '100%' }}>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {downloadPercent === null
              ? t('settings.aboutExtra.updateDownloadingUnknown', {
                  downloaded: bytesText(state.downloaded),
                })
              : t('settings.aboutExtra.updateDownloading', {
                  percent: downloadPercent,
                  downloaded: bytesText(state.downloaded),
                  total: bytesText(state.total ?? 0),
                })}
          </Typography.Text>
          {/* 总大小未知时不显示数字（antd 默认会把 0 画成 `0%`）：不编造进度。 */}
          <Progress
            percent={downloadPercent ?? 0}
            status="active"
            size="small"
            showInfo={downloadPercent !== null}
          />
        </Space>
      )}
      {state.status === 'installing' && (
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {t('settings.aboutExtra.updateInstalling')}
        </Typography.Text>
      )}
      {state.status === 'ready' && (
        <Space direction="vertical" size={2}>
          <Typography.Text style={{ fontSize: 12 }}>
            {t('settings.aboutExtra.updateReady')}
          </Typography.Text>
          <Button size="small" type="primary" onClick={onRestartUpdate}>
            {t('settings.aboutExtra.restartUpdate')}
          </Button>
        </Space>
      )}
      {state.status === 'restarting' && (
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {t('settings.aboutExtra.updateRestarting')}
        </Typography.Text>
      )}
      {state.status === 'applyFailed' && (
        <Space direction="vertical" size={2}>
          <Typography.Text type="warning" style={{ fontSize: 12 }}>
            {t('settings.aboutExtra.updateFailed', { message: state.message })}
          </Typography.Text>
          <Button size="small" onClick={onRetryUpdate}>
            {t('settings.aboutExtra.retryUpdate')}
          </Button>
        </Space>
      )}
    </Space>
  );
}
