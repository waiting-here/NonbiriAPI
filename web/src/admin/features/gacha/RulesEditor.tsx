import { percent, type Change } from './review';
import { useMemo } from 'react';
import { Affix, Button, Field, Fields, Toggle } from '@shared/components/ui';
import { formatCount } from '@shared/utils/formatNumber';
import { PercentInput } from '../games/PercentInput';
import { rarities } from '../../../user/activities/gacha/catalog';
import { consolidatedRates } from '../../../user/activities/gacha/rules';
import type { Pool, Rules } from '../../../user/activities/gacha/types';
import { tierCount, validPercentage, validRules, type Copy } from './configuration';

export function Changes({ changes, t }: { changes: Change[]; t: Copy }) {
  return (
    <dl className="gacha-admin-changes">
      {changes.map(({ label, before, after }) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>
            <span>
              <span className="sr-only">{t('原来', 'Before')} </span>
              {before}
            </span>
            <span aria-hidden="true">→</span>
            <strong>
              <span className="sr-only">{t('改为', 'After')} </span>
              {after}
            </strong>
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function Rates({ value, t }: { value: Rules; t: Copy }) {
  const rates = useMemo(() => (validRules(value) ? consolidatedRates(value) : null), [value]);
  if (!rates) return null;
  return (
    <div className="gacha-admin-rates">
      <strong>{t('计入硬保底后的长期概率', 'Long-run rates including hard pity')}</strong>
      <div className="gacha-rate-line" aria-hidden="true">
        {rates.map((n, i) => (
          <i key={rarities[i]} style={{ flexGrow: n }} />
        ))}
      </div>
      <div className="gacha-rate-values">
        {rates.map((n, i) => (
          <span key={rarities[i]}>
            <b>{rarities[i]}</b> {(n * 100).toFixed(4)}%
          </span>
        ))}
      </div>
    </div>
  );
}

export function RulesEditor({
  value,
  onChange,
  pool,
  disabled,
  t,
}: {
  value: Rules;
  onChange: (rules: Rules) => void;
  pool?: Pool;
  disabled: boolean;
  t: Copy;
}) {
  const total = value.weights.reduce((sum, weight) => sum + weight, 0);
  const remaining = 10000 - value.weights.slice(1).reduce((sum, weight) => sum + weight, 0);
  const validSR = Number.isInteger(value.sr_pity) && value.sr_pity >= 1 && value.sr_pity <= 100;
  const validSSR =
    Number.isInteger(value.ssr_pity) &&
    value.ssr_pity >= (validSR ? value.sr_pity : 1) &&
    value.ssr_pity <= 1000;
  const percentageError = t('填 0–100，最多两位小数。', 'Use 0–100 with up to two decimal places.');
  const setWeight = (i: number, n: number) => {
    const weights = [...value.weights] as Rules['weights'];
    weights[i] = n;
    onChange({ ...value, weights });
  };
  return (
    <fieldset className="gacha-admin-fieldset" disabled={disabled}>
      <div>
        <div className="gacha-rate-fields">
          {rarities.map((rarity, i) => (
            <Field
              key={rarity}
              label={rarity + t(' 基础概率（%）', ' base rate (%)')}
              error={validPercentage(value.weights[i]) ? undefined : percentageError}
            >
              {(props) => (
                <PercentInput
                  {...props}
                  unit="%"
                  basisPoints={value.weights[i]}
                  onBasisChange={(n) => setWeight(i, n)}
                />
              )}
            </Field>
          ))}
        </div>
        <div className="gacha-admin-actions gacha-rate-total" role="status">
          <strong
            tabIndex={-1}
            className={total === 10000 ? 'gacha-admin-help' : 'gacha-admin-invalid'}
          >
            {t('合计 ', 'Total ')}
            {Number.isFinite(total) ? String(total / 100) + '%' : '—'}
            {total !== 10000 &&
              (Number.isFinite(total)
                ? (total > 10000 ? t('，多了 ', ' · over by ') : t('，还差 ', ' · short by ')) +
                  String(Math.abs(10000 - total) / 100) +
                  '%'
                : t('，请补齐概率', ' · enter all four rates'))}
          </strong>
          {!disabled && total !== 10000 && validPercentage(remaining) && (
            <Button size="sm" variant="link" onClick={() => setWeight(0, remaining)}>
              {t('将 N 调成 ', 'Set N to ')}
              {percent(remaining)}
            </Button>
          )}
        </div>
      </div>
      <Fields columns={2}>
        <Field
          label={t('SR 或以上硬保底（抽）', 'SR or better hard pity (pulls)')}
          help={t('1–100 抽', '1–100 pulls')}
          error={
            !validSR ? t('请填 1–100 的整数。', 'Enter a whole number from 1 to 100.') : undefined
          }
        >
          {(props) => (
            <Affix
              {...props}
              unit={t('抽', 'pulls')}
              type="number"
              inputMode="numeric"
              min={1}
              max={100}
              value={Number.isNaN(value.sr_pity) ? '' : value.sr_pity}
              onChange={(e) => onChange({ ...value, sr_pity: e.currentTarget.valueAsNumber })}
            />
          )}
        </Field>
        <Field
          label={t('SSR 硬保底（抽）', 'SSR hard pity (pulls)')}
          help={t('不少于 SR 保底，最多 1,000 抽', 'At least the SR limit, up to 1,000 pulls')}
          error={!validSSR ? t('请填范围内的整数。', 'Enter a whole number in range.') : undefined}
        >
          {(props) => (
            <Affix
              {...props}
              unit={t('抽', 'pulls')}
              type="number"
              inputMode="numeric"
              min={validSR ? value.sr_pity : 1}
              max={1000}
              value={Number.isNaN(value.ssr_pity) ? '' : value.ssr_pity}
              onChange={(e) => onChange({ ...value, ssr_pity: e.currentTarget.valueAsNumber })}
            />
          )}
        </Field>
      </Fields>
      <Rates value={value} t={t} />
      {pool && (
        <Fields
          columns={2}
          legend={t(
            '抽到该档后，限定卡占多少？',
            'When this tier drops, how often is it featured?',
          )}
          hint={t(
            '同档限定卡等概率出现。SP 与 SSR 共用一档和保底。',
            'Featured cards in the same tier have equal chances. SP shares the SSR tier and pity.',
          )}
        >
          {(['sr', 'ssr'] as const).map((tier) => {
            const label = tier === 'sr' ? 'SR' : 'SSR';
            const share = tier === 'sr' ? 'sr_featured' : 'ssr_featured';
            const flag = tier === 'sr' ? 'sr_guarantee' : 'ssr_guarantee';
            const count = tierCount(pool, label);
            return (
              <div key={tier} className="nb-stack nb-stack--sm">
                <Field
                  label={label + t(' 档限定占比（%）', ' featured share (%)')}
                  error={validPercentage(value[share]) ? undefined : percentageError}
                  help={
                    count
                      ? t('该档已选 ', 'Selected for this tier · ') +
                        formatCount(count).display +
                        t(' 张', '')
                      : t(
                          '本期未选该档，仍按常驻卡抽取。',
                          'No featured cards here. This tier draws standard cards.',
                        )
                  }
                >
                  {(props) => (
                    <PercentInput
                      {...props}
                      unit="%"
                      basisPoints={value[share]}
                      onBasisChange={(n) => onChange({ ...value, [share]: n })}
                    />
                  )}
                </Field>
                <Toggle
                  disabled={disabled}
                  label={label + t(' 限定保证', ' featured guarantee')}
                  description={
                    tier === 'sr'
                      ? t('没抽中限定 SR，下次 SR 必中。', 'Miss once and the next SR is featured.')
                      : undefined
                  }
                  checked={value[flag]}
                  onChange={(checked) => onChange({ ...value, [flag]: checked })}
                />
                {tier === 'ssr' && value.ssr_guarantee && (
                  <Field
                    label={t('触发保证前最多未中次数', 'Misses before guaranteed featured hit')}
                  >
                    {(props) => (
                      <select
                        {...props}
                        value={value.ssr_guarantee_misses || 1}
                        onChange={(e) =>
                          onChange({
                            ...value,
                            ssr_guarantee_misses: Number(e.target.value) === 1 ? 0 : 2,
                          })
                        }
                      >
                        <option value="1">
                          {t('未中 1 次，下次 SSR 必中', '1 miss, next SSR featured')}
                        </option>
                        <option value="2">
                          {t('未中 2 次，第 3 次 SSR 必中', '2 misses, third SSR featured')}
                        </option>
                      </select>
                    )}
                  </Field>
                )}
                {count > 0 && value[share] === 0 && !value[flag] && (
                  <p className="gacha-admin-invalid">
                    {t(
                      '占比为零且没有保证，本期抽不到该档限定卡。',
                      'At zero share without a guarantee, these cards cannot drop.',
                    )}
                  </p>
                )}
              </div>
            );
          })}
        </Fields>
      )}
    </fieldset>
  );
}
