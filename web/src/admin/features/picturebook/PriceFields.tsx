import { usePictureBookText } from '@shared/picturebook/copy';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Field, Fields, Fold, FormActions } from '@shared/components/ui';
import { currencyUnits, maxCurrencyUnits } from '@shared/picturebook/capabilities';
import type { ImageModel, Price } from '@shared/picturebook/publicTypes';
import { priceDimension, wholeUnits, type PriceDraft } from './prices';

function firstRows(keys: (string | null)[]) {
  const rows = new Map<string, number>();
  keys.forEach((key, index) => {
    if (key !== null && !rows.has(key)) rows.set(key, index + 1);
  });
  return rows;
}

export function PriceFields({
  model,
  value,
  onChange,
  showRequired = false,
}: {
  readonly model: Pick<ImageModel, 'size_capability' | 'pricing'>;
  readonly showRequired?: boolean;
  readonly value: PriceDraft;
  readonly onChange: (next: PriceDraft) => void;
}) {
  const t = usePictureBookText();
  const activePrices = value.tiers.length > 0 || value.sizes.length > 0;
  const [open, setOpen] = useState(activePrices);
  const [wasActive, setWasActive] = useState(activePrices);
  if (activePrices !== wasActive) {
    setWasActive(activePrices);
    if (activePrices) setOpen(true);
  }
  const { t: translate } = useTranslation();
  const tiers = [
    ...new Set([
      ...(model.size_capability?.combinations ?? []).flatMap((row) => (row.tier ? [row.tier] : [])),
      ...(model.size_capability?.auto ? ['auto'] : []),
      ...(model.pricing?.tiers ?? []).map((row) => row.tier),
      ...value.tiers.map((row) => row.tier),
    ]),
  ];
  const tierRows = firstRows(value.tiers.map((row) => row.tier));
  const sizes = value.sizes.map((row) => {
    const width = priceDimension(row.width);
    const height = priceDimension(row.height);
    return { width, height, key: width && height ? width + 'x' + height : null };
  });
  const sizeRows = firstRows(sizes.map((row) => row.key));
  const nextTier = tiers.find((tier) => !tierRows.has(tier));
  const nextSize = model.size_capability?.combinations?.find(
    (row) => row.width && row.height && !sizeRows.has(row.width + 'x' + row.height),
  );
  const dimensionError = (index: number, axis: 'width' | 'height') => {
    const row = sizes[index];
    if (row[axis] === null)
      return showRequired || value.sizes[index][axis] !== ''
        ? t('请输入 1 到 65536 之间的整数。', 'Enter a whole number from 1 to 65,536.')
        : undefined;
    const first = row.key ? sizeRows.get(row.key) : undefined;
    if (axis === 'width' && first && first !== index + 1)
      return t(
        '和尺寸价格 ' + first + ' 重复，请修改宽度或高度。',
        'This matches size price ' + first + '. Change the width or height.',
      );
  };
  const unitError = (raw: string) => {
    if (!raw && !showRequired) return;
    const units = wholeUnits(raw);
    if (!units) return t('请填价格，不收时填 0。', 'Enter a price, or 0 to charge nothing.');
    if (!/^[0-9]+$/.test(units))
      return t('请填 0 或正整数。', 'Enter 0 or a positive whole number.');
    if (currencyUnits(units) === null)
      return t(
        '价格不能超过 ' + maxCurrencyUnits + '。',
        'The maximum price is ' + maxCurrencyUnits + '.',
      );
  };
  const units = (
    row: Price,
    paperLabel: string,
    brushLabel: string,
    update: (next: Price) => void,
  ) => {
    const paper = wholeUnits(row.paper),
      brush = wholeUnits(row.brush);
    return (['paper', 'brush'] as const).map((key) => {
      const error =
        key === 'paper' && paper === '0' && brush === '0'
          ? t('纸和笔不能同时为 0。', 'Paper and brushes cannot both be zero.')
          : unitError(row[key]);
      return (
        <Field
          key={key}
          size="short"
          label={key === 'paper' ? paperLabel : brushLabel}
          error={error}
        >
          {(props) => (
            <input
              {...props}
              inputMode="numeric"
              value={row[key]}
              required
              onChange={(event) =>
                update({ paper: row.paper, brush: row.brush, [key]: event.target.value })
              }
            />
          )}
        </Field>
      );
    });
  };
  return (
    <>
      <Fields>
        {units(
          value,
          t('每张草稿纸价格', 'Sketch paper per image'),
          t('每张画笔价格', 'Brushes per image'),
          (price) => onChange({ ...value, ...price }),
        )}
      </Fields>
      <p className="picturebook-help">
        {t(
          '按张填写整数。只收一种画材时，另一项填 0。',
          'Use whole units per image. Enter 0 for a supply you don’t charge.',
        )}
      </p>
      <Field label={t('未指定尺寸价格时', 'When no size price matches')}>
        {(props) => (
          <select
            {...props}
            value={value.fallback}
            onChange={(event) =>
              onChange({
                ...value,
                fallback: event.target.value as PriceDraft['fallback'],
              })
            }
          >
            <option value="default">{t('使用默认价', 'Use default price')}</option>
            <option value="unavailable">{t('该尺寸不可提交', 'Make that size unavailable')}</option>
          </select>
        )}
      </Field>
      <Fold
        plain
        lazy={false}
        open={open}
        onOpenChange={setOpen}
        title={translate('common.operations.management.optionalPrices')}
        summary={translate('common.operations.management.sizePricesSummary', {
          tiers: value.tiers.length,
          sizes: value.sizes.length,
        })}
      >
        <section aria-label={t('尺寸档位价格', 'Size tier prices')} className="picturebook-stack">
          <h4>{t('尺寸档位价格', 'Size tier prices')}</h4>
          {value.tiers.map((row, index) => (
            <fieldset className="picturebook-card picturebook-card--surface" key={index}>
              <legend>
                {t('档位价格', 'Tier price')} {index + 1}
              </legend>
              <Fields>
                <Field
                  error={
                    tierRows.get(row.tier) === index + 1
                      ? undefined
                      : t(
                          '和档位价格 ' + tierRows.get(row.tier) + ' 重复，请改选其他档位。',
                          'This matches tier price ' +
                            tierRows.get(row.tier) +
                            '. Choose another tier.',
                        )
                  }
                  label={
                    <>
                      {t('价格档位', 'Price tier')} {index + 1}
                    </>
                  }
                >
                  {(props) => (
                    <select
                      {...props}
                      value={row.tier}
                      onChange={(event) =>
                        onChange({
                          ...value,
                          tiers: value.tiers.map((entry, i) =>
                            i === index ? { ...entry, tier: event.target.value } : entry,
                          ),
                        })
                      }
                    >
                      {tiers.map((tier) => (
                        <option key={tier} value={tier}>
                          {tier}
                        </option>
                      ))}
                    </select>
                  )}
                </Field>
                {units(
                  row,
                  t('档位草稿纸', 'Tier sketch paper') + ' ' + (index + 1),
                  t('档位画笔', 'Tier brushes') + ' ' + (index + 1),
                  (price) =>
                    onChange({
                      ...value,
                      tiers: value.tiers.map((entry, i) =>
                        i === index ? { ...entry, ...price } : entry,
                      ),
                    }),
                )}
              </Fields>
              <FormActions>
                <Button
                  variant="secondary"
                  onClick={() =>
                    onChange({ ...value, tiers: value.tiers.filter((_, i) => i !== index) })
                  }
                >
                  {t('移除档位价格', 'Remove tier price')} {index + 1}
                </Button>
              </FormActions>
            </fieldset>
          ))}
          <FormActions>
            <Button
              variant="secondary"
              disabled={!nextTier || value.tiers.length >= 64}
              onClick={() =>
                nextTier &&
                onChange({
                  ...value,
                  tiers: [
                    ...value.tiers,
                    { tier: nextTier, paper: value.paper, brush: value.brush },
                  ],
                })
              }
            >
              {t('添加档位价格', 'Add tier price')}
            </Button>
          </FormActions>
        </section>
        <section aria-label={t('精确尺寸价格', 'Exact size prices')} className="picturebook-stack">
          <h4>{t('精确尺寸价格', 'Exact size prices')}</h4>
          {value.sizes.map((row, index) => (
            <fieldset className="picturebook-card picturebook-card--surface" key={index}>
              <legend>
                {t('尺寸价格', 'Size price')} {index + 1}
              </legend>
              <Fields>
                {(['width', 'height'] as const).map((axis) => (
                  <Field
                    size="short"
                    key={axis}
                    error={dimensionError(index, axis)}
                    label={
                      <>
                        {axis === 'width'
                          ? t('价格宽度', 'Price width')
                          : t('价格高度', 'Price height')}{' '}
                        {index + 1}
                      </>
                    }
                  >
                    {(props) => (
                      <input
                        {...props}
                        type="number"
                        min={1}
                        max={65536}
                        step={1}
                        inputMode="numeric"
                        value={row[axis]}
                        required
                        onChange={(event) =>
                          onChange({
                            ...value,
                            sizes: value.sizes.map((entry, i) =>
                              i === index ? { ...entry, [axis]: event.target.value } : entry,
                            ),
                          })
                        }
                      />
                    )}
                  </Field>
                ))}
                {units(
                  row,
                  t('尺寸草稿纸', 'Size sketch paper') + ' ' + (index + 1),
                  t('尺寸画笔', 'Size brushes') + ' ' + (index + 1),
                  (price) =>
                    onChange({
                      ...value,
                      sizes: value.sizes.map((entry, i) =>
                        i === index ? { ...entry, ...price } : entry,
                      ),
                    }),
                )}
              </Fields>
              <FormActions>
                <Button
                  variant="secondary"
                  onClick={() =>
                    onChange({ ...value, sizes: value.sizes.filter((_, i) => i !== index) })
                  }
                >
                  {t('移除尺寸价格', 'Remove size price')} {index + 1}
                </Button>
              </FormActions>
            </fieldset>
          ))}
          <FormActions>
            <Button
              variant="secondary"
              disabled={value.sizes.length >= 2048}
              onClick={() =>
                onChange({
                  ...value,
                  sizes: [
                    ...value.sizes,
                    {
                      width: nextSize?.width ? String(nextSize.width) : '',
                      height: nextSize?.height ? String(nextSize.height) : '',
                      paper: value.paper,
                      brush: value.brush,
                    },
                  ],
                })
              }
            >
              {t('添加尺寸价格', 'Add size price')}
            </Button>
          </FormActions>
        </section>
      </Fold>
    </>
  );
}
