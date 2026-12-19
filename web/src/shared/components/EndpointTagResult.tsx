import { useTranslation } from 'react-i18next';
import { isApiError, isNotFoundError, isStewardPermissionDenied } from '@shared/query/http';
import { ErrorState } from './States';
import { StewardPermissionNotice } from './StewardPermissionNotice';
import { Button, Fold, Note } from './ui';
import { endpointTagKeys } from './endpointTagLabels';

export type EndpointTagChange = {
  scope: string;
  batch: boolean;
  urls: string[];
  tag: keyof typeof endpointTagKeys;
  add: boolean;
};

export function EndpointTagResult({
  change,
  inRow,
  error,
  retry,
}: {
  change: EndpointTagChange;
  inRow: boolean;
  error: unknown;
  retry?: () => void;
}) {
  const { t } = useTranslation();
  if (isStewardPermissionDenied(error)) return <StewardPermissionNotice />;
  const { urls, tag, add } = change;
  const action = t(add ? 'management.endpoints.adding' : 'management.endpoints.removing', {
    tag: t(endpointTagKeys[tag]),
  });
  const explanation = retry
    ? t('management.endpoints.tagUnknown')
    : isApiError(error) && error.status === 409
      ? t('management.endpoints.tagConflict')
      : isNotFoundError(error)
        ? t('management.endpoints.tagMissing')
        : undefined;
  if (error && !explanation) return <ErrorState error={error} />;
  return (
    <Note tone={error ? 'warn' : 'ok'} title={explanation ?? t('management.endpoints.tagsSaved')}>
      <div className="endpoint-tag-result">
        <span>{action}</span>
        {inRow ? null : urls.length === 1 ? (
          <span className="mono endpoint-management-url">{urls[0]}</span>
        ) : (
          <Fold plain title={t('management.endpoints.affected', { count: urls.length })}>
            <ul className="endpoint-rule-sources">
              {urls.map((url) => (
                <li key={url}>
                  <code>{url}</code>
                </li>
              ))}
            </ul>
          </Fold>
        )}
        {retry ? (
          <Button type="button" onClick={retry}>
            {t('management.endpoints.retryTag')}
          </Button>
        ) : null}
      </div>
    </Note>
  );
}
