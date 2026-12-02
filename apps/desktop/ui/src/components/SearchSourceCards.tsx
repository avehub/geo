import { Button, Card, Col, Row, Space, Tag, Typography } from 'antd';
import { useTranslation } from 'react-i18next';

import { primaryPlatformCatalog } from '../api/search-catalog';
import { isStaleData } from '../api/search-compose';
import type { SearchQueryMetric, SearchSource, SearchSourceKind } from '../api/types';
import { enumLabel } from '../i18n/enum-label';

export interface SearchSourceCardsProps {
  /** 已接入的源；缺的 kind 由本组件补一行「未配置」数据项。 */
  sources: SearchSource[];
  /** 明细行：只为在数据项上挂该源的完整性旗标（DR-110）。 */
  metrics: SearchQueryMetric[];
  /** "今天"（`YYYY-MM-DD`）：陈旧判定用（DR-105），由页面持有以保证同一次会话可复算。 */
  asOf: string;
  /** 正在跑写操作的那个源（`null` = 空闲）。 */
  busyKind: SearchSourceKind | null;
  onConfigure: (kind: SearchSourceKind) => void;
  /** `search_board` 还没回来时置灰「配置」入口。 */
  configureDisabled?: boolean;
}

/** 状态标签配色：复用站点通道那一套（DR-94 复用 `SiteChannelStatus`，配色也一并复用）。 */
const STATUS_COLORS: Record<SearchSource['status'], string> = {
  not_configured: 'default',
  pending_verify: 'gold',
  ready: 'success',
  failed: 'error',
};

/**
 * 站长数据页第 1 段：**三个主平台的数据源卡**（2026-12-02 产品裁定）。
 *
 * # 🔴 平台优先，数据项在平台下面
 * 页面只渲染 Google / Bing / 百度三张平台卡。百度卡里有两个数据项
 * （AI 流量分析 / 索引量 · 流量与关键词），不再各占一张平台卡。
 * 头条 / 百度统计 / 人工填报不进这里（裁定为直接隐藏），搜狗 / 360 仍是二期。
 *
 * # 🔴 卡上只留「状态 / 完整性 / 数据截至 / 配置」
 * 接入形态、站点地址、最近自检结论都在 `SearchSourceDrawer` 里，不在卡上重复；
 * 这是 2026-12-02 简化页面的主要动作（原卡片正文与侧滑各有一份）。
 *
 * # 🔴 数据项不是新造的数据模型
 * 每个数据项仍是一个 `SearchSourceKind`，配置 / 自检 / 移除照旧走同一个侧滑与命令面；
 * 本组件只做展示分组，一个数字都不算（AGENTS 规则 9）。
 */
export default function SearchSourceCards({
  sources,
  metrics,
  asOf,
  busyKind,
  onConfigure,
  configureDisabled = false,
}: SearchSourceCardsProps) {
  const { t } = useTranslation();
  const platforms = primaryPlatformCatalog();

  return (
    <Card
      size="small"
      style={{ marginBottom: 12 }}
      title={t('webmasterData.platforms.title')}
      extra={
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {t('webmasterData.platforms.hint')}
        </Typography.Text>
      }
    >
      <Row gutter={[12, 12]}>
        {platforms.map((platform) => {
          const rows = platform.source_kinds.map((kind) => {
            const source = sources.find((row) => row.kind === kind) ?? null;
            const status = source?.status ?? 'not_configured';
            const completeness = completenessOf(metrics, kind);
            const through = source?.data_through ?? null;
            const connected = status === 'ready';
            return { kind, source, status, completeness, through, connected };
          });
          const connectedCount = rows.filter((row) => row.connected).length;

          return (
            <Col key={platform.platform} xs={24} lg={8}>
              <Card
                size="small"
                type="inner"
                data-testid={`platform-card-${platform.platform}`}
                title={
                  <div>
                    <Typography.Text strong>{t(platform.name_key)}</Typography.Text>
                    <Typography.Text type="secondary" style={{ display: 'block', fontSize: 12 }}>
                      {t(platform.product_key)}
                    </Typography.Text>
                  </div>
                }
                extra={
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {t('webmasterData.platforms.connected', {
                      done: connectedCount,
                      total: rows.length,
                    })}
                  </Typography.Text>
                }
              >
                <Space direction="vertical" size={8} style={{ width: '100%' }}>
                  {rows.map((row, index) => (
                    <div
                      key={row.kind}
                      data-testid={`source-row-${row.kind}`}
                      style={index === 0 ? undefined : { borderTop: '1px solid rgba(5,5,5,0.06)', paddingTop: 8 }}
                    >
                      <Space size={4} wrap style={{ marginBottom: 2 }}>
                        <Typography.Text>{t(`webmasterData.platformModules.${row.kind}`)}</Typography.Text>
                        <Tag color={STATUS_COLORS[row.status]}>
                          {enumLabel(t, 'site.channelStatuses', row.status)}
                        </Tag>
                        {row.completeness === null ? null : (
                          <Tag color="gold">
                            {enumLabel(t, 'webmasterData.completeness', row.completeness)}
                          </Tag>
                        )}
                      </Space>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          flexWrap: 'wrap',
                        }}
                      >
                        <Space size={4} wrap>
                          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                            {`${t('webmasterData.sourceCards.dataThrough')}: `}
                            {row.through ?? t('webmasterData.sourceCards.neverImported')}
                          </Typography.Text>
                          {row.through !== null && isStaleData(row.through, asOf) ? (
                            <Tag color="orange">{t('webmasterData.staleTitle')}</Tag>
                          ) : null}
                        </Space>
                        <Button
                          size="small"
                          type="link"
                          style={{ paddingInline: 0 }}
                          loading={busyKind === row.kind}
                          disabled={configureDisabled}
                          onClick={() => onConfigure(row.kind)}
                        >
                          {t('webmasterData.sourceCards.configure')}
                        </Button>
                      </div>
                    </div>
                  ))}
                </Space>
              </Card>
            </Col>
          );
        })}
      </Row>
    </Card>
  );
}

/**
 * 一个数据项的完整性旗标：`sampled` 比 `partial` 更坏（采样是**静默**少给行，自陈不全至少说了自己不全），
 * 优先级与 `api/search-compose.ts` 里那份 `COMPLETENESS_RANK` 同口径；没有明细行就是 `null`
 * （🔴 不是 `full`：没数据不等于数据完整，DR-94）。
 */
function completenessOf(
  rows: readonly SearchQueryMetric[],
  kind: SearchSourceKind,
): SearchQueryMetric['completeness'] | null {
  const own = rows.filter((row) => row.source_kind === kind);
  if (own.length === 0) return null;
  if (own.some((row) => row.completeness === 'sampled')) return 'sampled';
  if (own.some((row) => row.completeness === 'partial')) return 'partial';
  return 'full';
}
