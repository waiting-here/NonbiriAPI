import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Field } from '@shared/components/ui/Field';
import { Fields, FormActions } from '@shared/components/ui/Fields';
import { Fold } from '@shared/components/ui/Fold';
import { Button } from '@shared/components/ui/Button';
import {
  DEFAULT_SESSION_HEADER_IDLE,
  isUnavailableSessionHeader,
  sessionIdleSeconds,
  validSessionHeaderName,
  type StoredSessionHeader,
  type SessionHeaderDraft,
} from '@shared/sessionHeaders';

export function SessionHeaderFields({
  value,
  onChange,
  stored,
  disabled = false,
}: {
  value: SessionHeaderDraft[];
  stored?: readonly StoredSessionHeader[];
  onChange: (headers: SessionHeaderDraft[]) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const idleHelpID = useId();
  const update = (index: number, patch: Partial<SessionHeaderDraft>) =>
    onChange(value.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  if (stored?.some(isUnavailableSessionHeader)) {
    return (
      <Fold title={t('common.operations.charity.sessionHeaders.title')} defaultOpen>
        <p className="nb-sub">{t('common.operations.charity.sessionHeaders.readOnly')}</p>
        <ol>
          {stored.map((row, i) => (
            <li key={i}>
              {row.name ?? t('common.operations.charity.sessionHeaders.rule', { n: i + 1 })}
              {row.format ? (
                <>
                  {' '}
                  · <code>{row.format}</code>
                </>
              ) : null}
              {row.idle_seconds !== undefined ? (
                <>
                  {' '}
                  · {t('common.operations.charity.sessionHeaders.idle')}: {row.idle_seconds}
                </>
              ) : null}
            </li>
          ))}
        </ol>
      </Fold>
    );
  }
  return (
    <Fold
      title={t('common.operations.charity.sessionHeaders.title')}
      defaultOpen={value.length > 0}
      summary={t('common.operations.charity.sessionHeaders.saveHelp')}
    >
      <fieldset className="nb-form nb-unframed" disabled={disabled}>
        <div className="nb-stack nb-stack--xs nb-muted nb-small">
          <div>{t('common.operations.charity.sessionHeaders.help')}</div>
          <div id={idleHelpID}>{t('common.operations.charity.sessionHeaders.idleHelp')}</div>
        </div>
        {value.map((row, i) => (
          <Fields
            key={i}
            columns={2}
            legend={
              <span className="nb-actions">
                <span>{t('common.operations.charity.sessionHeaders.rule', { n: i + 1 })}</span>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => onChange(value.filter((_, n) => i !== n))}
                >
                  {t('common.operations.charity.sessionHeaders.remove', { n: i + 1 })}
                </Button>
              </span>
            }
          >
            <Field
              span
              label={t('common.operations.charity.sessionHeaders.name', { n: i + 1 })}
              error={
                row.name && !validSessionHeaderName(row, value)
                  ? t('common.operations.charity.sessionHeaders.nameError')
                  : undefined
              }
            >
              {(props) => (
                <input
                  {...props}
                  value={row.name}
                  placeholder="X-Session-ID"
                  required
                  onChange={(e) => update(i, { name: e.target.value })}
                />
              )}
            </Field>
            <Field
              size="short"
              label={t('common.operations.charity.sessionHeaders.idle')}
              error={
                sessionIdleSeconds(row.idle_seconds) === null
                  ? t('common.operations.charity.sessionHeaders.idleError')
                  : undefined
              }
            >
              {(props) => (
                <input
                  {...props}
                  type="text"
                  inputMode="numeric"
                  autoComplete="off"
                  aria-describedby={[props['aria-describedby'], idleHelpID]
                    .filter(Boolean)
                    .join(' ')}
                  value={row.idle_seconds}
                  placeholder={String(DEFAULT_SESSION_HEADER_IDLE)}
                  onChange={(e) =>
                    update(i, {
                      idle_seconds: e.target.value,
                    })
                  }
                />
              )}
            </Field>
            <Field label={t('common.operations.charity.sessionHeaders.format')}>
              {(props) => (
                <select
                  {...props}
                  value={row.format}
                  onChange={(e) =>
                    update(i, { format: e.target.value as SessionHeaderDraft['format'] })
                  }
                >
                  <option value="uuid_v4">UUID v4</option>
                  <option value="hex_32">
                    {t('common.operations.charity.sessionHeaders.hex')}
                  </option>
                  <option value="opencode_session">
                    {t('common.operations.charity.sessionHeaders.opencodeSession')}
                  </option>
                  <option value="opencode_message">
                    {t('common.operations.charity.sessionHeaders.opencodeMessage')}
                  </option>
                  <option value="opencode_part">
                    {t('common.operations.charity.sessionHeaders.opencodePart')}
                  </option>
                </select>
              )}
            </Field>
          </Fields>
        ))}
        <FormActions>
          <Button
            type="button"
            disabled={value.length >= 16}
            onClick={() =>
              onChange([
                ...value,
                { name: '', idle_seconds: String(DEFAULT_SESSION_HEADER_IDLE), format: 'uuid_v4' },
              ])
            }
          >
            {t('common.operations.charity.sessionHeaders.add')}
          </Button>
        </FormActions>
      </fieldset>
    </Fold>
  );
}
