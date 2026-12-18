import { Button } from '@shared/components/ui/Button';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { CopyStatus } from '@shared/components/CopyValue';
import { useCopyFeedback } from '@shared/components/useCopyFeedback';
import { Fold } from '@shared/components/ui/Fold';
import './logs.css';

export interface LogDetailField {
  label: string;
  value: ReactNode;
  wide?: boolean;
  technical?: boolean;
}
interface LogDetailPanelProps {
  fields: readonly LogDetailField[];
  diagnostics?: { label: string; text: string };
  result?: ReactNode;
  headers?: ReactNode;
}
export function LogDetailPanel({ fields, diagnostics, result, headers }: LogDetailPanelProps) {
  const { t } = useTranslation();
  const { copy, copied, failed } = useCopyFeedback(diagnostics?.text ?? '');
  const renderFields = (values: readonly LogDetailField[]) => (
    <dl className="nb-facts nb-facts--inline log-detail-facts">
      {values.map((field) => (
        <div className={field.wide ? 'log-detail-row--wide' : undefined} key={field.label}>
          <dt>{field.label}</dt>
          <dd>{field.value}</dd>
        </div>
      ))}
    </dl>
  );
  const technical = fields.filter((field) => field.technical);
  return (
    <>
      <div className="log-detail-content">
        {result}
        {diagnostics && (
          <>
            <Button type="button" variant="secondary" size="sm" onClick={() => void copy()}>
              {copied ? t('common.copied') : t('logs.copyVisibleSummary')}
            </Button>
            <CopyStatus copied={copied} failed={failed} />
            {failed && (
              <textarea
                readOnly
                rows={5}
                className="nb-textarea"
                aria-label={t('logs.copyVisibleSummary')}
                value={diagnostics.text}
                onFocus={(event) => event.currentTarget.select()}
              />
            )}
          </>
        )}
        {headers}
        {renderFields(fields.filter((field) => !field.technical))}
        {technical.length || diagnostics ? (
          <Fold plain title={t('common.operations.logs.presentation.technical')}>
            {renderFields(technical)}
            {diagnostics ? (
              <div className="log-detail-diagnostics">
                <h3>{diagnostics.label}</h3>
                <pre>{diagnostics.text || t('common.notAvailable')}</pre>
              </div>
            ) : null}
          </Fold>
        ) : null}
      </div>
    </>
  );
}
