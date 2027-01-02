import { ModalityPricingFields } from './ModalityPricingFields';
import { RecurringDiscountFields } from './RecurringDiscountFields';
import { useRef, useState, type ReactNode, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { MODALITIES, type CharityRole, type TokenPrices } from '@shared/operations/charity';
import { PriceInputField } from './PriceInputField';
import { halfPrice } from '@shared/operations/charityScope';
import { Button, Field, Fields, Fold, Toggle, WrappingSelect } from '../ui';
import { ConfirmDialog } from '../ConfirmDialog';
import { TimeContextNotice } from '../TimeContext';
import { TimeInput } from '../TimeInput';
import { charityControlCopy } from '../charityControlCopy';
import { ContextPricingFields } from './ContextPricingFields';
import {
  charityCopyKey,
  tokenPriceCopyKey,
  validTokenReserveCredits,
  focusPriceInput,
} from './managementFields';
import {
  fixedDiscountPercent,
  normalizeModalities,
  priceModeWouldReset,
  switchPriceMode,
  type PriceDraft,
} from './priceDraft';

export function PriceConfigFields({
  value,
  disabled = false,
  role,
  onChange,
  modeRef,
  rootRef,
  actions,
  discountError = false,
  recurringError = false,
  allowSearchUnits = true,
}: {
  disabled?: boolean;
  value: PriceDraft;
  role: CharityRole;
  onChange: (fields: Partial<PriceDraft>) => void;
  modeRef?: Ref<HTMLSelectElement>;
  rootRef?: Ref<HTMLDivElement>;
  actions?: ReactNode;
  discountError?: boolean;
  recurringError?: boolean;
  allowSearchUnits?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const copy = charityControlCopy(i18n.language);
  const inputs = useRef<Record<string, HTMLInputElement | null>>({});
  const [halfError, setHalfError] = useState(false);
  const [pendingMode, setPendingMode] = useState<PriceDraft['mode'] | null>(null);
  const modeLabels = {
    per_request: t(charityCopyKey(role, 'perRequest')),
    per_token: t(charityCopyKey(role, 'perToken')),
    per_search_unit: t('common.modalityPricing.perSearchUnit'),
  };
  const [recurringOpen, setRecurringOpen] = useState(value.recurringDiscount.enabled);
  const [discountOpen, setDiscountOpen] = useState(value.discountEnabled);
  const percent = fixedDiscountPercent(value.discountPercent);
  const percentError =
    percent === null ? t('common.operations.charity.validation.discountPercent') : undefined;
  const set = (fields: Partial<PriceDraft>) => {
    setHalfError(false);
    onChange(fields);
  };
  return (
    <div className="nb-form nb-price-config-fields" ref={rootRef}>
      <fieldset className="nb-price-fields-section">
        <legend>{copy.pricingRewards}</legend>
        {actions}
        <Field label={t(charityCopyKey(role, 'pricingMode'))}>
          {(props) => (
            <WrappingSelect
              {...props}
              ref={modeRef}
              options={[
                { value: 'per_request', label: modeLabels.per_request },
                { value: 'per_token', label: modeLabels.per_token },
                ...(allowSearchUnits || value.mode === 'per_search_unit'
                  ? [{ value: 'per_search_unit', label: modeLabels.per_search_unit }]
                  : []),
              ]}
              disabled={disabled}
              value={value.mode}
              onChange={(event) => {
                const mode = event.target.value as PriceDraft['mode'];
                if (mode === value.mode) return;
                if (priceModeWouldReset(value)) {
                  // Native pickers can change a selection without moving focus.
                  event.currentTarget.focus({ preventScroll: true });
                  setPendingMode(mode);
                } else set(switchPriceMode(value, mode));
              }}
            />
          )}
        </Field>
        {pendingMode && (
          <ConfirmDialog
            open
            danger
            title={t('common.workflow.changePriceMode', { mode: modeLabels[pendingMode] })}
            description={t('common.workflow.changePriceModeHelp')}
            confirmLabel={t('common.workflow.changePriceModeConfirm')}
            confirmDisabled={disabled || (pendingMode === 'per_search_unit' && !allowSearchUnits)}
            onCancel={() => setPendingMode(null)}
            onConfirm={() => {
              set(switchPriceMode(value, pendingMode));
              setPendingMode(null);
            }}
          />
        )}
        {value.mode === 'per_token' &&
          (value.userModalities.input_enabled ||
            value.userModalities.output_enabled ||
            value.donorModalities.input_enabled ||
            value.donorModalities.output_enabled) && (
            <p className="nb-sub">{t('common.modalityPricing.fallbackHelp')}</p>
          )}
        <div className="nb-inline">
          <Button
            type="button"
            onClick={() => {
              const prices =
                value.mode !== 'per_token'
                  ? [['request', value.requestUser]]
                  : [
                      ...Object.entries(value.userPrices),
                      ...MODALITIES.flatMap((modality) =>
                        Object.entries(value.userModalities[modality] ?? {}).map(([key, price]) => [
                          `${modality}.${key}`,
                          price,
                        ]),
                      ),
                    ];
              const invalid = prices.find(([, amount]) => halfPrice(amount) === null);
              if (invalid) {
                setHalfError(true);
                focusPriceInput(inputs.current[invalid[0]]);
                return;
              }
              if (value.mode !== 'per_token') set({ requestDonor: halfPrice(value.requestUser)! });
              else {
                const donorRewards = { ...value.userPrices };
                for (const key of Object.keys(donorRewards) as (keyof TokenPrices)[])
                  donorRewards[key] = halfPrice(value.userPrices[key])!;
                const donorModalities = normalizeModalities(value.userModalities);
                for (const m of MODALITIES)
                  if (donorModalities[m])
                    for (const k of Object.keys(donorModalities[m]) as (keyof TokenPrices)[])
                      donorModalities[m][k] = halfPrice(donorModalities[m][k])!;
                set({ donorRewards, donorModalities });
              }
            }}
          >
            {copy.halfPrice}
          </Button>
          {halfError ? (
            <p className="field-error" role="alert">
              {copy.halfInvalid}
            </p>
          ) : null}
        </div>
        <Fold
          title={t('common.operations.charity.quotaReserve')}
          summary={
            !validTokenReserveCredits(value.tokenReserveCredits)
              ? t('common.workflow.checkPrices')
              : undefined
          }
        >
          <PriceInputField
            kind="reserve"
            label={t('common.operations.charity.tokenReserveCredits')}
            help={t('common.operations.charity.tokenReserveCreditsHelp')}
            value={value.tokenReserveCredits ?? ''}
            onChange={(raw) => set({ tokenReserveCredits: raw || null })}
          />
          {value.mode === 'per_request' ? <p>{t('common.workflow.reserveLater')}</p> : null}
        </Fold>
        {value.mode !== 'per_token' ? (
          <Fields>
            <PriceInputField
              label={t(
                value.mode === 'per_search_unit'
                  ? 'common.modalityPricing.searchCharge'
                  : charityCopyKey(role, 'request_user_price_milli'),
              )}
              value={value.requestUser}
              inputRef={(node) => {
                inputs.current.request = node;
              }}
              onChange={(requestUser) => set({ requestUser })}
            />
            <PriceInputField
              label={t(
                value.mode === 'per_search_unit'
                  ? 'common.modalityPricing.searchReward'
                  : charityCopyKey(role, 'request_donor_reward_milli'),
              )}
              value={value.requestDonor}
              onChange={(requestDonor) => set({ requestDonor })}
            />
          </Fields>
        ) : (
          <div className="charity-price-grid">
            {(['userPrices', 'donorRewards'] as const).map((side) => (
              <Fields
                key={side}
                legend={t(
                  `common.operations.charity.${side === 'userPrices' ? 'userPrices' : 'donorRewards'}`,
                )}
              >
                {(Object.keys(value[side]) as (keyof TokenPrices)[]).map((field) => (
                  <PriceInputField
                    key={field}
                    size="short"
                    label={t(tokenPriceCopyKey(role, side, field))}
                    value={value[side][field]}
                    inputRef={(node) => {
                      if (side === 'userPrices') inputs.current[field] = node;
                    }}
                    onChange={(amount) => set({ [side]: { ...value[side], [field]: amount } })}
                  />
                ))}
              </Fields>
            ))}
          </div>
        )}
      </fieldset>
      {value.mode === 'per_token' && (
        <>
          <ModalityPricingFields
            disabled={disabled}
            title={t('common.modalityPricing.user')}
            value={value.userModalities}
            registerInput={(key, node) => {
              inputs.current[key] = node;
            }}
            onChange={(userModalities) => set({ userModalities })}
          />
          <ModalityPricingFields
            disabled={disabled}
            title={t('common.modalityPricing.donor')}
            value={value.donorModalities}
            onChange={(donorModalities) => set({ donorModalities })}
          />
        </>
      )}
      <ContextPricingFields disabled={disabled} value={value} role={role} onChange={set} />
      <Fold
        title={t('common.recurringDiscount.fixedTitle')}
        summary={
          percent === null
            ? undefined
            : value.discountEnabled
              ? t('common.operations.charity.discountSummary', { percent })
              : t('common.disabled')
        }
        open={discountOpen || discountError || percent === null}
        onOpenChange={setDiscountOpen}
      >
        <TimeContextNotice station={role === 'admin' ? 'admin' : 'steward'} />
        <Toggle
          disabled={disabled}
          label={t(charityCopyKey(role, 'discountEnabled'))}
          checked={value.discountEnabled}
          onChange={(discountEnabled) => set({ discountEnabled })}
        />
        <Fields>
          <Field
            size="short"
            label={t(charityCopyKey(role, 'discountPercent'))}
            error={percentError}
          >
            {(props) => (
              <input
                {...props}
                type="text"
                inputMode="numeric"
                autoComplete="off"
                required
                value={value.discountPercent}
                onChange={(event) => set({ discountPercent: event.target.value })}
              />
            )}
          </Field>
        </Fields>
        <Fields columns={2}>
          <TimeInput
            label={t(charityCopyKey(role, 'discountStart'))}
            station={role === 'admin' ? 'admin' : 'steward'}
            draft={value.discountStart}
            showZoneHint={false}
            onChange={(update) => set({ discountStart: update(value.discountStart) })}
          />
          <TimeInput
            label={t(charityCopyKey(role, 'discountEnd'))}
            station={role === 'admin' ? 'admin' : 'steward'}
            draft={value.discountEnd}
            showZoneHint={false}
            onChange={(update) => set({ discountEnd: update(value.discountEnd) })}
          />
        </Fields>
      </Fold>
      <Fold
        title={t('common.recurringDiscount.title')}
        summary={
          value.recurringDiscount.enabled
            ? t('common.recurringDiscount.summary', {
                zone: value.recurringDiscount.time_zone,
                percent: value.recurringDiscount.default_percent,
                count: value.recurringDiscount.periods.length,
              })
            : t('common.disabled')
        }
        open={recurringOpen || recurringError}
        onOpenChange={setRecurringOpen}
        lazy
      >
        <RecurringDiscountFields
          disabled={disabled}
          value={value.recurringDiscount}
          role={role}
          fixedEnabled={value.discountEnabled}
          onChange={(recurringDiscount) => set({ recurringDiscount })}
        />
      </Fold>
    </div>
  );
}
