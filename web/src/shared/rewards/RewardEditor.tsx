import { useTranslation } from 'react-i18next';
import { Button, Field } from '@shared/components/ui';
import { NumberEntry } from '@shared/components/ui/NumberEntry';
import { useRewardRowFocus } from './useRewardRowFocus';
import type { Asset, Item } from './api';
import { RewardAssetSelect } from './RewardAssetSelect';
import { formatCount } from '@shared/utils/formatNumber';
import { scaledAmount } from '@shared/inactivity/amounts';

// Compare decimal quantities exactly, including large, indivisible collectibles.
function validQuantity(value: string, asset: Asset) {
  if (!value) return true;
  const scaled =
    asset.precision === 0
      ? /^(0|[1-9][0-9]{0,63})$/.test(value)
        ? value
        : null
      : scaledAmount(value, asset.precision);
  const max = asset.precision === 0 ? asset.maximum : scaledAmount(asset.maximum, asset.precision);
  return scaled !== null && BigInt(scaled) > 0n && (!max || BigInt(scaled) <= BigInt(max));
}

export function RewardEditor({
  value,
  assets,
  onChange,
  disabled = false,
}: {
  value: Item[];
  assets: Asset[];
  onChange: (value: Item[]) => void;
  disabled?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const { listRef, focusAdded, focusAfterRemoval } = useRewardRowFocus(value.length);
  const used = new Set(value.map((item) => item.asset));
  const available = assets.filter((asset) => !used.has(asset.id));
  const english = i18n.language.startsWith('en');
  return (
    <div className="reward-stack" ref={listRef}>
      {value.map((item, index) => {
        const asset = assets.find((candidate) => candidate.id === item.asset);
        const maximum =
          asset && /^[0-9]+$/.test(asset.maximum)
            ? formatCount(asset.maximum).display
            : asset?.maximum;
        const invalid = asset && !validQuantity(item.quantity, asset);
        const precision =
          asset && asset.precision > 0
            ? english
              ? `Up to ${asset.precision} decimal places`
              : `最多 ${asset.precision} 位小数`
            : english
              ? 'Whole numbers only'
              : '限正整数';
        const error = invalid
          ? english
            ? `Enter more than 0 and at most ${maximum}. ${precision}.`
            : `请填写大于 0 且不超过 ${maximum} 的数，${precision}。`
          : undefined;
        return (
          <div className="reward-item" key={index} tabIndex={-1}>
            <RewardAssetSelect
              assets={assets.filter((option) => option.id === item.asset || !used.has(option.id))}
              value={item.asset}
              disabled={disabled}
              onChange={(id) =>
                onChange(
                  value.map((entry, i) => (i === index ? { asset: id, quantity: '1' } : entry)),
                )
              }
            />
            <Field label={t('common.rewards.quantity')} error={error}>
              {(props) => (
                <NumberEntry
                  {...props}
                  required
                  disabled={disabled}
                  ref={(node) => {
                    node?.setCustomValidity(error ?? '');
                  }}
                  inputMode={asset?.precision === 0 ? 'numeric' : 'decimal'}
                  placeholder={precision}
                  maxLength={64}
                  value={item.quantity}
                  onChange={(event) =>
                    onChange(
                      value.map((entry, i) =>
                        i === index ? { ...entry, quantity: event.target.value } : entry,
                      ),
                    )
                  }
                />
              )}
            </Field>
            <Button
              type="button"
              disabled={disabled || value.length === 1}
              onClick={() => {
                focusAfterRemoval(index);
                onChange(value.filter((_, i) => i !== index));
              }}
            >
              {t('common.rewards.remove')}
            </Button>
          </div>
        );
      })}
      <div>
        <Button
          type="button"
          disabled={disabled || value.length >= 32 || available.length === 0}
          onClick={() => {
            const asset = available[0];
            if (!asset) return;
            focusAdded();
            onChange([...value, { asset: asset.id, quantity: '1' }]);
          }}
        >
          {t('common.rewards.addReward')}
        </Button>
      </div>
    </div>
  );
}
