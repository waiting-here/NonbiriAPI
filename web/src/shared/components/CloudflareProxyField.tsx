import { useTranslation } from 'react-i18next';
import type { CloudflareProxyMode } from '@shared/cloudflareProxy';
import { Toggle } from './ui';
import { withWordBreaks } from './messageText';
import './CloudflareProxyField.css';

const terms = [
  '密钥',
  '模型',
  '列表',
  '探测',
  '上游',
  '转发',
  '调用',
  '直连',
  '开关',
  '开启',
  '关闭',
  '配置',
  '拉取',
  '路由',
  '端点',
  '匹配',
  '站点',
  '服务',
  '生效',
  '接口',
  '官方',
  '访问',
  '连通性',
];

export function ForwardingText({ children }: { children: string }) {
  return <span className="nb-forwarding-text">{withWordBreaks(children, terms)}</span>;
}

const modeKeys = {
  worker: 'common.cloudflareProxy.worker',
  legacy: 'common.cloudflareProxy.legacy',
  direct: 'common.cloudflareProxy.direct',
} as const;

function useCloudflareStatus(enabled: boolean, mode?: CloudflareProxyMode) {
  const { t } = useTranslation();
  if (enabled) return t(mode ? modeKeys[mode] : 'common.cloudflareProxy.new');
  if (mode === 'worker') return t('common.cloudflareProxy.offWorker');
  if (mode === 'legacy') return t('common.cloudflareProxy.offLegacy');
  return t('common.cloudflareProxy.off');
}

export function CloudflareProxyField({
  enabled,
  mode,
  disabled,
  onChange,
}: {
  enabled: boolean;
  mode?: CloudflareProxyMode;
  disabled?: boolean;
  onChange: (enabled: boolean) => void;
}) {
  const { t } = useTranslation();
  const status = useCloudflareStatus(enabled, mode);
  return (
    <Toggle
      label={t('common.cloudflareProxy.label')}
      description={<ForwardingText>{status}</ForwardingText>}
      checked={enabled}
      disabled={disabled}
      onChange={onChange}
    />
  );
}

export function CloudflareProxySummary({
  enabled,
  mode,
}: {
  enabled: boolean;
  mode: CloudflareProxyMode;
}) {
  const { t } = useTranslation();
  const status = useCloudflareStatus(enabled, mode);
  return (
    <div>
      <dt>{t('common.cloudflareProxy.label')}</dt>
      <dd>
        <ForwardingText>{status}</ForwardingText>
      </dd>
    </div>
  );
}
