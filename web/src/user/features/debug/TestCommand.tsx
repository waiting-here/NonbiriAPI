import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Button, Field, Note } from '@shared/components/ui';
import { MODEL_TYPES, type ModelType } from '@shared/modelTypes';
import { useUserSession } from '../../data';
import { CoreErrorPanel, CoreLoading } from '../core/components';
import { RequestExample } from '../core/RequestExample';
import { useModelPreflight } from '../core/modelPreflight';
import type { DebugMode } from './v2types';

function canCheck(name: string) {
  return (
    name === name.trim() &&
    [...name].length <= 129 &&
    /^[^/]+\/.+$/u.test(name) &&
    !/\p{Cc}/u.test(name)
  );
}

export function TestCommand({
  params,
  mode,
}: {
  params: URLSearchParams;
  mode: DebugMode | 'off' | 'unknown';
}) {
  const { t } = useTranslation();
  const location = useLocation();
  const navigate = useNavigate();
  const accountId = useUserSession(false, (session) => session.user.id).data;
  const models = params.getAll('model');
  const operations = params.getAll('model_type');
  const initial = models.length === 1 ? models[0] : '';
  const suppliedType =
    operations.length === 1 ? MODEL_TYPES.find((item) => item === operations[0]) : undefined;
  const [draft, setDraft] = useState(initial);
  const [checked, setChecked] = useState(canCheck(initial) ? initial : undefined);
  const [type, setType] = useState<ModelType | undefined>(suppliedType);
  const [ambiguous, setAmbiguous] = useState(operations.length > 0 && !suppliedType);
  const current = checked === draft ? checked : undefined;
  const preflight = useModelPreflight(accountId, current, type);
  const data = preflight.error ? undefined : preflight.data;
  const selected = type ?? (ambiguous ? undefined : (data?.usableTypes[0] ?? data?.modelTypes[0]));
  return (
    <div className="nb-stack nb-stack--sm">
      <form
        className="nb-stack nb-stack--sm"
        onSubmit={(event) => {
          event.preventDefault();
          if (!canCheck(draft)) return;
          if (current) void preflight.refetch();
          else setChecked(draft);
        }}
      >
        <Field label={t('user.debug.quickCurl.modelLabel')} help={t('user.debug.quickCurl.help')}>
          {(props) => (
            <input
              {...props}
              type="text"
              autoComplete="off"
              spellCheck={false}
              value={draft}
              placeholder={t('user.debug.quickCurl.modelPlaceholder')}
              onChange={(event) => setDraft(event.target.value)}
            />
          )}
        </Field>
        <div className="nb-actions">
          <Button
            type="submit"
            variant="secondary"
            disabled={!canCheck(draft) || preflight.isFetching}
          >
            {t('user.debug.quickCurl.check')}
          </Button>
          <Link to="/keys#client">{t('user.core.preflight.openKeys')}</Link>
          {location.state?.fromSetup === true && (
            <Button type="button" variant="secondary" onClick={() => void navigate(-1)}>
              {t('user.debug.quickCurl.back')}
            </Button>
          )}
        </div>
      </form>
      {((draft && !canCheck(draft)) || (!draft && models.length > 1)) && (
        <Note tone="warn">{t('user.debug.quickCurl.invalid')}</Note>
      )}
      {current &&
        (preflight.error ? (
          <CoreErrorPanel
            compact
            error={preflight.error}
            onRetry={() => void preflight.refetch()}
          />
        ) : !data ? (
          <CoreLoading compact />
        ) : !data.found ? (
          <Note tone="warn">{t('user.core.preflight.supplyNotFound')}</Note>
        ) : (
          <RequestExample
            name={current}
            types={data.modelTypes}
            type={selected}
            mode={mode}
            data={data}
            onChange={(operation) => {
              setType(operation);
              setAmbiguous(false);
            }}
          />
        ))}
    </div>
  );
}
