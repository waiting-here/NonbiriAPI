import { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DisclosureMenu } from '@shared/components/ui/MoreMenu';
import { RequestErrorText } from '@shared/components/States';
import { logAccessLost } from '@shared/observability/logReadAccess';
import { apiAttachment, isAccountChanged } from '@shared/query/http';
import { roleLogExportPath, type LogFiltersValue, type LogRole } from './data';

type ExportFormat = 'csv' | 'json';

export function LogExportMenu({
  role,
  filters,
  onAccessLost,
}: {
  role: LogRole;
  filters: LogFiltersValue;
  onAccessLost: (error: unknown) => void;
}) {
  const { t } = useTranslation();
  const active = useRef<AbortController | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useLayoutEffect(() => () => active.current?.abort(), []);

  async function download(path: string, format: ExportFormat) {
    if (active.current) return;
    const request = new AbortController();
    active.current = request;
    setPending(true);
    setError(null);
    try {
      const file = await apiAttachment(
        path,
        format === 'csv' ? 'text/csv' : 'application/json',
        request.signal,
      );
      if (request.signal.aborted) return;
      const url = URL.createObjectURL(file);
      try {
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = `nonbiri-logs.${format}`;
        anchor.click();
      } finally {
        setTimeout(() => URL.revokeObjectURL(url), 0);
      }
    } catch (failure) {
      if (request.signal.aborted) return;
      if (logAccessLost(failure) || isAccountChanged(failure)) onAccessLost(failure);
      else setError(failure);
    } finally {
      active.current = null;
      if (!request.signal.aborted) setPending(false);
    }
  }

  return (
    <>
      <DisclosureMenu
        className="log-export"
        label={<>{t('common.operations.logs.presentation.export')} ▾</>}
      >
        <p className="log-export__scope">{t('logs.exportScope')}</p>
        {(['csv', 'json'] as const).map((format) => {
          const path = roleLogExportPath(role, filters, format);
          const label = t(
            format === 'csv'
              ? 'common.operations.logs.presentation.exportCsv'
              : 'common.operations.logs.presentation.exportJson',
          );
          // A direct navigation cannot carry the account displayed in this tab.
          return role === 'admin' ? (
            <a key={format} href={path} download tabIndex={0}>
              {label}
            </a>
          ) : (
            <button
              type="button"
              key={format}
              data-download={format}
              tabIndex={0}
              value={path}
              disabled={pending}
              onClick={() => void download(path, format)}
            >
              {label}
            </button>
          );
        })}
      </DisclosureMenu>
      {pending ? <span role="status">{t('common.loading')}</span> : null}
      {error ? (
        <p role="alert" className="log-results-notice">
          <RequestErrorText error={error} />
        </p>
      ) : null}
    </>
  );
}
