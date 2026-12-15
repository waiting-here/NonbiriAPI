import { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { ModelPair } from './models/RoutePreview';
import type { ManualImpact } from './manualImpacts';
import { EditVersions } from '@shared/components/EditVersions';
import { Button } from '@shared/components/ui';
import type { CatalogEntry } from './types';
import { manualDraft, type ManualDraft } from './catalogInput';

type Values = ManualDraft['values'];
type Field = keyof Values;

const fields: Field[] = ['upstream_model_id', 'provider'];

export function ManualReplacements({
  impacts,
  replacements,
  links = false,
}: {
  impacts: readonly ManualImpact[];
  replacements: ManualDraft['replacements'];
  links?: boolean;
}) {
  const { t } = useTranslation();
  const selected = impacts.filter(({ bindingId }) => replacements[bindingId]);
  if (!selected.length) return null;
  return (
    <details open={selected.length <= 3} className="nb-stack nb-stack--sm">
      <summary>{t('user.services.manualTargets', { total: selected.length })}</summary>
      <ul className="core-manual-list">
        {selected.map(({ bindingId, modelId, modelName }) => (
          <li key={bindingId}>
            <ModelPair
              name={
                links ? (
                  <Link
                    to={'/models?model_id=' + modelId}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={t('user.services.manualViewCurrent')}
                  >
                    {modelName}
                  </Link>
                ) : (
                  modelName
                )
              }
              upstream={replacements[bindingId]!}
            />
          </li>
        ))}
      </ul>
    </details>
  );
}

export function ManualEntryReview({
  draft,
  entry,
  onApply,
  targetsChanged,
  disabled,
  reveal,
}: {
  draft: ManualDraft;
  entry: CatalogEntry;
  onApply: (draft: ManualDraft) => void;
  targetsChanged: boolean;
  disabled: boolean;
  reveal: boolean;
}) {
  const { t } = useTranslation();
  const [chosen, setChosen] = useState<Partial<Values>>({});
  const warning = useRef<HTMLParagraphElement>(null);
  // A submitted form can move below the fold when a comparison appears.
  // Background refreshes must leave the reader's current position alone.
  useLayoutEffect(() => {
    if (!reveal) return;
    warning.current?.focus({ preventScroll: true });
    warning.current?.scrollIntoView?.({ block: 'center', behavior: 'instant' });
  }, [reveal]);
  const { original, values, replacements } = draft;
  const changedSource = original.upstream_model_id !== entry.upstream_model_id;
  const conflicts = fields.filter(
    (key) =>
      original[key] !== values[key] && original[key] !== entry[key] && entry[key] !== values[key],
  );
  function choose(picked: Partial<Values>) {
    if (conflicts.some((key) => picked[key] === undefined)) {
      setChosen(picked);
      return;
    }
    const next = manualDraft(entry);
    for (const key of fields) {
      if (original[key] !== values[key]) next.values[key] = picked[key] ?? values[key];
    }
    if (!changedSource && !targetsChanged) {
      next.replacements = replacements;
      next.previousImpacts = draft.previousImpacts;
    }
    onApply(next);
  }
  return (
    <div className="nb-stack">
      <p className="core-inline-warning" role="alert" tabIndex={-1} ref={warning}>
        {targetsChanged && !changedSource
          ? t('user.services.manualTargetsChanged')
          : t('user.services.manualChanged')}
      </p>
      {(changedSource || targetsChanged) && Object.values(replacements).some(Boolean) && (
        <>
          {changedSource && (
            <p className="core-muted">{t('user.services.manualReplacementChanged')}</p>
          )}
          <ManualReplacements
            links
            impacts={draft.previousImpacts ?? []}
            replacements={replacements}
          />
        </>
      )}
      {conflicts.length ? (
        conflicts.map((key) => {
          const isName = key === 'upstream_model_id';
          return (
            <fieldset key={key} className="nb-key-limits nb-stack" disabled={disabled}>
              <legend>
                {isName
                  ? t('user.core.endpoints.manualModel')
                  : t('user.core.endpoints.manualProvider')}
              </legend>
              <EditVersions
                values={[
                  original[key] || t('common.keyLimits.blank'),
                  entry[key] || t('common.keyLimits.blank'),
                  values[key] || t('common.keyLimits.blank'),
                ]}
                expandLabel={
                  isName ? t('user.services.manualShowNames') : t('common.keyLimits.showNotes')
                }
              />
              <div className="nb-actions">
                <Button
                  type="button"
                  variant={chosen[key] === entry[key] ? 'primary' : 'secondary'}
                  aria-pressed={chosen[key] === entry[key]}
                  onClick={() => choose({ ...chosen, [key]: entry[key] })}
                >
                  {t('common.keyLimits.useSaved')}
                </Button>
                <Button
                  type="button"
                  variant={chosen[key] === values[key] ? 'primary' : 'secondary'}
                  aria-pressed={chosen[key] === values[key]}
                  onClick={() => choose({ ...chosen, [key]: values[key] })}
                >
                  {t('common.keyLimits.keepMine')}
                </Button>
              </div>
            </fieldset>
          );
        })
      ) : (
        <div>
          <Button type="button" disabled={disabled} onClick={() => choose({})}>
            {t('user.services.manualContinue')}
          </Button>
        </div>
      )}
    </div>
  );
}
