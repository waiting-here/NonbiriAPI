import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Field } from '@shared/components/ui';
import { TimeInput } from '@shared/components/TimeInput';
import { createTimeDraft, timeDraftValue } from '@shared/time';
import { logicLabels, fieldLabels, comparisonLabels } from './copy';
import { RewardAssetSelect } from './RewardAssetSelect';
import type { Asset, Condition } from './api';
const fields = ['level', 'donation', 'registered_at', 'registered_days', 'banned', 'asset'];
const comparisons = ['gte', 'gt', 'eq', 'ne', 'lte', 'lt'];
const leaf = (): Condition => ({ op: 'compare', field: 'level', compare: 'gte', value: '1' });
function thresholdError(value: Condition, assets: Asset[], english: boolean) {
  const input = value.value;
  if (
    value.op !== 'compare' ||
    !input ||
    value.field === 'registered_at' ||
    value.field === 'banned'
  )
    return;
  if (value.field === 'level')
    return /^[1-6]$/.test(input)
      ? undefined
      : english
        ? 'Enter a level from 1 to 6.'
        : '账号等级为 1 到 6。';
  const precision =
    value.field === 'donation'
      ? 3
      : value.field === 'asset'
        ? assets.find((item) => item.id === value.asset)?.precision
        : 0;
  if (precision === undefined) return;
  const signed = value.field === 'asset' && (value.asset === 'game' || value.asset === 'general');
  const raw = signed && input.startsWith('-') ? input.slice(1) : input;
  if (
    /^(0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(raw) &&
    (raw.split('.')[1]?.length ?? 0) <= precision &&
    input.length <= 64
  )
    return;
  if (!precision) return english ? 'Enter a whole number of 0 or more.' : '请填非负整数。';
  return signed
    ? english
      ? 'Use up to three decimal places. A negative balance is allowed.'
      : '最多三位小数，余额可为负数。'
    : english
      ? 'Use 0 or more, with up to three decimal places.'
      : '请填非负数，最多三位小数。';
}
function ConditionDate({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const [draft, setDraft] = useState(() => createTimeDraft(value ? Number(value) : null, 'second'));
  return (
    <TimeInput
      required
      label={label}
      station="admin"
      draft={draft}
      onChange={(next) => {
        const result = typeof next === 'function' ? next(draft) : next;
        setDraft(result);
        const v = timeDraftValue(result);
        onChange(v == null ? '' : String(v));
      }}
    />
  );
}
export function ConditionEditor({
  value,
  onChange,
  assets,
  depth = 0,
}: {
  value: Condition;
  onChange: (value: Condition) => void;
  assets: Asset[];
  depth?: number;
}) {
  const { t, i18n } = useTranslation();
  const [structure, setStructure] = useState(0);
  const [previous, setPrevious] = useState<Condition>();
  const switchLogic = (op: Condition['op']) => {
    if (value.op === op) return;
    if ((op === 'and' || op === 'or') && (value.op === 'and' || value.op === 'or')) {
      onChange({ ...value, op });
      return;
    }
    setStructure((n) => n + 1);
    setPrevious(value.op !== 'all' ? value : undefined);
    if (op === 'all') onChange({ op });
    else if (op === 'compare')
      onChange(value.children?.[0]?.op === 'compare' ? value.children[0] : leaf());
    else if (op === 'not') onChange({ op, children: [value.op === 'all' ? leaf() : value] });
    else
      onChange({ op, children: value.op === 'compare' ? [value] : (value.children ?? [leaf()]) });
  };
  const english = i18n.language.startsWith('en');
  const children = value.children ?? [];
  const issue = thresholdError(value, assets, english);
  return (
    <fieldset className="reward-condition">
      <legend>{t('common.rewards.conditionGroup')}</legend>
      <Field label={t('common.rewards.logic')}>
        {(props) => (
          <select
            {...props}
            value={value.op}
            onChange={(event) => switchLogic(event.target.value as Condition['op'])}
          >
            {(['all', 'and', 'or', 'not', 'compare'] as const).map((op) => (
              <option key={op} value={op} disabled={depth >= 8 && op !== 'all' && op !== 'compare'}>
                {t(logicLabels[op])}
              </option>
            ))}
          </select>
        )}
      </Field>
      {previous && (
        <Button
          size="sm"
          variant="link"
          onClick={() => {
            onChange(previous);
            setPrevious(undefined);
            setStructure((n) => n + 1);
          }}
        >
          {english ? 'Undo logic change' : '撤销组合方式更改'}
        </Button>
      )}
      {value.op === 'compare' ? (
        <div className="reward-condition-fields">
          <Field label={t('common.rewards.field')}>
            {(props) => (
              <select
                {...props}
                value={value.field}
                onChange={(e) =>
                  onChange({
                    op: 'compare',
                    field: e.target.value,
                    compare: e.target.value === 'banned' ? 'eq' : 'gte',
                    value:
                      e.target.value === 'banned'
                        ? 'false'
                        : e.target.value === 'level'
                          ? '1'
                          : e.target.value === 'registered_at'
                            ? ''
                            : '0',
                    ...(e.target.value === 'asset' ? { asset: 'general' } : {}),
                  })
                }
              >
                {fields.map((f) => (
                  <option key={f} value={f}>
                    {t(fieldLabels[f ?? 'level'])}
                  </option>
                ))}
              </select>
            )}
          </Field>
          {value.field === 'asset' && (
            <RewardAssetSelect
              value={value.asset ?? ''}
              assets={assets}
              onChange={(id) => onChange({ ...value, asset: id })}
            />
          )}
          <Field label={t('common.rewards.compare')}>
            {(props) => (
              <select
                {...props}
                value={value.compare}
                onChange={(e) => onChange({ ...value, compare: e.target.value })}
              >
                {(value.field === 'banned' ? ['eq', 'ne'] : comparisons).map((c) => (
                  <option key={c} value={c}>
                    {t(comparisonLabels[c ?? 'gte'])}
                  </option>
                ))}
              </select>
            )}
          </Field>
          {value.field === 'registered_at' ? (
            <ConditionDate
              label={t('common.rewards.threshold')}
              value={value.value ?? ''}
              onChange={(v) => onChange({ ...value, value: v })}
            />
          ) : (
            <Field label={t('common.rewards.threshold')} error={issue}>
              {(props) =>
                value.field === 'banned' ? (
                  <select
                    {...props}
                    value={value.value}
                    onChange={(e) => onChange({ ...value, value: e.target.value })}
                  >
                    <option value="false">{t('common.rewards.notBanned')}</option>
                    <option value="true">{t('common.rewards.banned')}</option>
                  </select>
                ) : (
                  <input
                    {...props}
                    required
                    maxLength={64}
                    ref={(node) => {
                      node?.setCustomValidity(issue ?? '');
                    }}
                    inputMode={
                      value.field === 'level' || value.field === 'registered_days'
                        ? 'numeric'
                        : 'decimal'
                    }
                    value={value.value ?? ''}
                    onChange={(e) => onChange({ ...value, value: e.target.value })}
                  />
                )
              }
            </Field>
          )}
        </div>
      ) : (
        value.op !== 'all' && (
          <>
            {children.map((c, index) => (
              <div className="reward-condition-child" key={structure + '-' + index}>
                <ConditionEditor
                  value={c}
                  assets={assets}
                  depth={depth + 1}
                  onChange={(next) =>
                    onChange({
                      ...value,
                      children: children.map((old, i) => (i === index ? next : old)),
                    })
                  }
                />
                {value.op !== 'not' && children.length > 1 && (
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => {
                      setStructure((n) => n + 1);
                      onChange({ ...value, children: children.filter((_, i) => i !== index) });
                    }}
                  >
                    {t('common.rewards.removeCondition')}
                  </Button>
                )}
              </div>
            ))}
            {value.op !== 'not' && depth < 8 && children.length < 16 && (
              <Button
                type="button"
                size="sm"
                onClick={() => onChange({ ...value, children: [...children, leaf()] })}
              >
                {t('common.rewards.addCondition')}
              </Button>
            )}
          </>
        )
      )}
    </fieldset>
  );
}
