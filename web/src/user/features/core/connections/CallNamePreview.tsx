import { useTranslation } from 'react-i18next';
import { Field, Segmented } from '@shared/components/ui';
import { RoutePreview, type SourceLabel } from '../models/RoutePreview';
import type { RouteModel } from './modelNames';

export function CallNamePreview({
  value,
  error,
  suggested,
  disabled,
  match,
  attached,
  sources,
  onChange,
  onAttach,
}: {
  value: string;
  error?: string;
  suggested?: string;
  disabled: boolean;
  match?: RouteModel;
  attached: boolean;
  sources: SourceLabel[];
  onChange: (value: string) => void;
  onAttach: (value: RouteModel | null) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="calling-name-preview">
      {match ? (
        <>
          <div className="calling-name-choice">
            <span>{t('user.models.inUse', { name: match.full_name })}</span>
            <Segmented
              label={t('user.models.duplicateName')}
              value={attached ? 'attach' : 'separate'}
              disabled={disabled}
              options={[
                { value: 'separate', label: t('user.models.keepSeparate') },
                { value: 'attach', label: t('user.models.attachExisting') },
              ]}
              onChange={(next) => onAttach(next === 'attach' ? match : null)}
            />
          </div>
          <RoutePreview
            name={
              <>
                <span className="personal-route__caption">{t('user.models.callName')}</span>
                <bdi className="core-mono">{match.full_name}</bdi>
              </>
            }
            existing={match}
            sources={attached ? sources : undefined}
            adding
          />
        </>
      ) : null}
      {!attached ? (
        <RoutePreview
          sources={sources}
          name={
            <Field
              label={t('user.models.callName')}
              error={error}
              help={
                Array.from(value).length > 20 ? <bdi className="core-mono">{value}</bdi> : undefined
              }
            >
              {(props) => (
                <input
                  {...props}
                  className="core-mono"
                  value={value}
                  disabled={disabled}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="my/chat"
                  onChange={(event) => onChange(event.target.value)}
                />
              )}
            </Field>
          }
        />
      ) : null}
      {!attached && suggested ? (
        <button
          className="nb-btn nb-btn--secondary nb-btn--sm"
          type="button"
          disabled={disabled}
          onClick={() => onChange(suggested)}
        >
          {t('user.models.useSuggestion', { name: suggested })}
        </button>
      ) : null}
      {match ? (
        <p className="nb-small nb-muted" role="status">
          {t(attached ? 'user.models.sharedRoute' : 'user.models.independentRoute', {
            name: match.full_name,
          })}
        </p>
      ) : null}
    </div>
  );
}
