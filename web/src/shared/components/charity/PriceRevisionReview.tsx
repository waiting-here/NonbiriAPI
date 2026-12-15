import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { CharityRole } from '@shared/operations/charity';
import { Button, FormActions, Note } from '../ui';
import { DiscountSummaryRows, PriceConfigSummary } from './PriceConfigSummary';
import { charityCopyKey } from './managementFields';
import {
  comparablePriceDraft,
  draftPriceConfig,
  fixedDiscountPercent,
  priceDraftError,
  type PriceDraft,
} from './priceDraft';
import type { RevisionChange } from './priceRevision';

type Description<D> = { label: string; value: (draft: D) => ReactNode };

function revealRevision(target: HTMLElement | null) {
  if (!target || target.closest('[hidden]')) return;
  target.focus({ preventScroll: true });
  const tall = target.getBoundingClientRect().height > window.innerHeight * 0.55;
  target.scrollIntoView?.({ block: tall ? 'start' : 'center', behavior: 'instant' });
}

export function ReloadPriceDraft({
  disabled,
  conflict,
  load,
}: {
  disabled: boolean;
  conflict: boolean;
  load: () => void;
}) {
  const { t } = useTranslation();
  const button = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (
      disabled ||
      !conflict ||
      document.activeElement?.matches('input,textarea,select,[contenteditable=true]')
    )
      return;
    revealRevision(button.current);
  }, [conflict, disabled]);
  return (
    <Button ref={button} disabled={disabled} onClick={load}>
      {t('common.templateManagement.loadLatest')}
    </Button>
  );
}

export function PriceRevisionReview<D extends PriceDraft>({
  role,
  changes,
  draft,
  describe,
  decide,
}: {
  role: CharityRole;
  changes: readonly RevisionChange<D>[];
  draft: D;
  describe: (field: Exclude<keyof D, keyof PriceDraft>) => Description<D>;
  decide: (change: RevisionChange<D>, useSaved: boolean) => void;
}) {
  const { t } = useTranslation();
  const first = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    revealRevision(first.current);
  }, [changes]);
  const conflicts = changes.filter((change) => change.conflict);
  const imported = changes.filter((change) => !change.conflict);
  function description(change: RevisionChange<D>): Description<D> {
    const field = change.fields[0]!;
    if (field !== 'mode' && field !== 'discountEnabled')
      return describe(field as Exclude<keyof D, keyof PriceDraft>);
    const values = [change.before, change.saved, ...(change.conflict ? [draft] : [])].map(
      comparablePriceDraft,
    );
    const only = (...keys: (keyof PriceDraft)[]) =>
      change.fields.every(
        (key) =>
          keys.some((field) => field === key) ||
          values.every((value) => JSON.stringify(value[key]) === JSON.stringify(values[0]![key])),
      );
    if (field === 'discountEnabled' && only('discountEnabled', 'discountPercent')) {
      return {
        label: t('common.recurringDiscount.fixedTitle'),
        value: (value) => {
          const rate = fixedDiscountPercent(value.discountPercent);
          return (
            <>
              {t(value.discountEnabled ? 'common.enabled' : 'common.disabled')} ·{' '}
              <span className="nb-num">
                {rate === null
                  ? value.discountPercent || t('common.priceReview.empty')
                  : rate + '%'}
              </span>
            </>
          );
        },
      };
    }
    if (field === 'mode') {
      if (only('tokenReserveCredits'))
        return {
          label: t('common.operations.charity.tokenReserveCredits'),
          value: (value) => value.tokenReserveCredits ?? t('common.workflow.inherit'),
        };
      const search = change.before.mode === 'per_search_unit';
      if (only('requestUser'))
        return {
          label: t(
            search
              ? 'common.modalityPricing.searchCharge'
              : charityCopyKey(role, 'request_user_price_milli'),
          ),
          value: (value) => value.requestUser || t('common.priceReview.empty'),
        };
      if (only('requestDonor'))
        return {
          label: t(
            search
              ? 'common.modalityPricing.searchReward'
              : charityCopyKey(role, 'request_donor_reward_milli'),
          ),
          value: (value) => value.requestDonor || t('common.priceReview.empty'),
        };
    }
    const prices = field === 'mode';
    return {
      label: prices ? t('common.priceReview.prices') : t('common.priceReview.discounts'),
      value: (draft) => {
        const config = draftPriceConfig(draft);
        if (!config || (prices && priceDraftError(draft))) return t('common.priceReview.invalid');
        return prices ? (
          <PriceConfigSummary config={config} role={role} showDiscounts={false} />
        ) : (
          <dl className="nb-kv nb-workflow-prices">
            <DiscountSummaryRows config={config} />
          </dl>
        );
      },
    };
  }

  return (
    <>
      {imported.length > 0 && (
        <details className="nb-price-review">
          <summary ref={conflicts.length ? undefined : first}>
            {t('common.priceReview.imported')} ·{' '}
            {imported.map((c) => description(c).label).join(' · ')}
          </summary>
          {imported.map((change) => {
            const { label, value } = description(change);
            return (
              <div key={String(change.fields[0])}>
                <strong>{label}</strong>
                <div className="nb-price-review__values">
                  <div>
                    <strong>{t('common.priceReview.before')}</strong>
                    {value(change.before)}
                  </div>
                  <div>
                    <strong>{t('common.priceReview.saved')}</strong>
                    {value(change.saved)}
                  </div>
                </div>
              </div>
            );
          })}
        </details>
      )}
      {conflicts.length > 0 && (
        <>
          <Note tone="warn">
            <strong>{t('common.priceReview.title')}</strong> {t('common.priceReview.help')}
          </Note>
          {conflicts.map((change, index) => {
            const { label, value } = description(change);
            return (
              <section
                key={String(change.fields[0])}
                className="nb-price-review"
                aria-label={label}
                ref={index === 0 ? first : undefined}
                tabIndex={-1}
              >
                <h4>{label}</h4>
                <div className="nb-price-review__values">
                  <div>
                    <strong>{t('common.priceReview.before')}</strong>
                    {value(change.before)}
                  </div>
                  <div>
                    <strong>{t('common.priceReview.saved')}</strong>
                    {value(change.saved)}
                  </div>
                  <div>
                    <strong>{t('common.priceReview.local')}</strong>
                    {value(draft)}
                  </div>
                </div>
                <FormActions>
                  <Button onClick={() => decide(change, true)}>
                    {t('common.priceReview.replace')}
                  </Button>
                  <Button onClick={() => decide(change, false)}>
                    {t('common.priceReview.keep')}
                  </Button>
                </FormActions>
              </section>
            );
          })}
        </>
      )}
    </>
  );
}
