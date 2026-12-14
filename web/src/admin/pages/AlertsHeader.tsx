import { useId } from 'react';
import { useSearchState } from '@shared/operations/useSearchState';
import { useTranslation } from 'react-i18next';
import { Icon } from '@shared/components/Icon';
import { PageHeader } from '@shared/components/States';
import { Button } from '@shared/components/ui/Button';
import type { DatabaseStorage } from '../features/operations/maintenance';
import { alertDetailCopy } from './alertDetailCopy';

function size(bytes: number) {
  const units = ['B', 'kB', 'MB', 'GB', 'TB', 'PB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    unit++;
    value /= 1000;
  }
  return Number(value.toFixed(2)) + ' ' + units[unit];
}

export function AlertsHeader({ storage }: { storage?: DatabaseStorage }) {
  const { t, i18n } = useTranslation();
  const copy = (i18n.language.startsWith('zh') ? alertDetailCopy.zh : alertDetailCopy.en).storage;
  const [params, setParams] = useSearchState();
  const open = params.get('storage') === '1';
  const title = t('admin.navigation.databaseSpace');
  const toggle = () =>
    setParams(
      (next) => {
        if (open) next.delete('storage');
        else next.set('storage', '1');
        return next;
      },
      { replace: true, preventScrollReset: true },
    );
  const id = useId();
  const available = storage?.volume_available_bytes;
  return (
    <>
      <PageHeader
        title={t('admin.alerts.title')}
        description={t('admin.alerts.description')}
        actions={
          storage && (
            <Button
              size="sm"
              className="alerts-storage-toggle"
              aria-controls={id}
              aria-expanded={open}
              onClick={toggle}
            >
              <span>{title}</span>
              {available != null && (
                <span>
                  {copy.available} {size(available)}
                </span>
              )}
              <Icon name={open ? 'chevron-down' : 'chevron-right'} />
            </Button>
          )
        }
      />
      {storage && (
        <section id={id} aria-label={title} className="alerts-storage" hidden={!open}>
          <div>
            <div className="alerts-space-totals">
              <strong>{copy.pages}</strong>
              <strong>{size(storage.page_bytes)}</strong>
            </div>
            <div aria-hidden className="alerts-space-track">
              <div
                style={{
                  width: storage.page_bytes
                    ? (100 * (storage.page_bytes - storage.reusable_bytes)) / storage.page_bytes +
                      '%'
                    : '0%',
                }}
              />
            </div>
            <div className="alerts-space-totals nb-small">
              <span>
                {copy.used} <strong>{size(storage.page_bytes - storage.reusable_bytes)}</strong>
              </span>
              <span>
                {copy.reusable} <strong>{size(storage.reusable_bytes)}</strong>
              </span>
            </div>
            <p className="nb-muted nb-small">{copy.reuseHelp}</p>
          </div>
          <div>
            <dl>
              <div>
                <dt>{copy.main}</dt>
                <dd>
                  {storage.main_file_bytes == null ? copy.unknown : size(storage.main_file_bytes)}
                </dd>
              </div>
              <div>
                <dt>{copy.wal}</dt>
                <dd>
                  {storage.wal_file_bytes == null ? copy.unknown : size(storage.wal_file_bytes)}
                </dd>
              </div>
              <div>
                <dt>{copy.available}</dt>
                <dd>{available == null ? copy.unknown : size(available)}</dd>
              </div>
            </dl>
            <p className="nb-muted nb-small">{copy.fileHelp}</p>
          </div>
        </section>
      )}
    </>
  );
}
