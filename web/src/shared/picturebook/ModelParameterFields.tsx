import { useTranslation } from 'react-i18next';
import { Fold, WrappingSelect } from '@shared/components/ui';
import { formatCount } from '@shared/utils/formatNumber';
import { useId } from 'react';
import { parameterLabel, usePictureBookText } from './copy';
import {
  effectiveSizeCapability,
  exactModelSizes,
  normalizeLines,
  parameterValue,
  textLength,
  type ParameterValues,
} from './parameters';
import { SizeSelector } from './SizeSelector';
import type { ImageModel, ParameterRule } from './publicTypes';

function ParameterField({
  rule,
  value,
  onChange,
}: {
  readonly rule: ParameterRule;
  readonly value: string;
  readonly onChange: (value: string) => void;
}) {
  const t = usePictureBookText();
  const { t: copy } = useTranslation();
  const id = useId();
  const label = parameterLabel(rule.key, t);
  if (rule.dimensions && !rule.enum) {
    const [width = '', height = ''] = value.split('x');
    const replaceDimension = (axis: 'width' | 'height', next: string) => {
      const parts = axis === 'width' ? [next, height] : [width, next];
      onChange(parts.every((part) => part === '') ? '' : parts.join('x'));
    };
    return (
      <fieldset className="picturebook-field">
        <legend>
          {label}
          {rule.required ? ' *' : ''}
        </legend>
        <div className="picturebook-dimensions">
          {(['width', 'height'] as const).map((axis) => {
            const range = rule.dimensions![axis];
            return (
              <div className="picturebook-field" key={axis}>
                <label htmlFor={id + '-' + axis}>
                  {axis === 'width' ? t('宽度', 'Width') : t('高度', 'Height')}
                </label>
                <input
                  id={id + '-' + axis}
                  aria-describedby={id + '-' + axis + '-range'}
                  type="number"
                  inputMode="numeric"
                  autoComplete="off"
                  required={rule.required}
                  value={axis === 'width' ? width : height}
                  min={range.minimum}
                  max={range.maximum}
                  step={range.step}
                  onChange={(event) => replaceDimension(axis, event.target.value)}
                />
                <small id={id + '-' + axis + '-range'}>
                  {range.minimum} – {range.maximum} px · {t('步长', 'Step')} {range.step}
                </small>
              </div>
            );
          })}
        </div>
      </fieldset>
    );
  }
  const limit = rule.max_length;
  const unit = rule.length_unit ?? 'utf8_bytes';
  const used = limit !== undefined ? textLength(value, unit) : 0;
  const invalid = value !== '' && parameterValue(rule, value) === null;
  const range = rule.minimum !== undefined || rule.maximum !== undefined;
  const showHelp = range || rule.step !== undefined || limit !== undefined || invalid;
  const info = {
    id,
    'aria-describedby': showHelp ? id + '-help' : undefined,
    'aria-invalid': invalid || undefined,
  };
  return (
    <div
      className={`picturebook-field${rule.type === 'integer' || rule.type === 'number' ? ' picturebook-field--number' : ''}`}
    >
      <label htmlFor={id}>
        <span>
          {label}
          {rule.required ? ' *' : ''}
        </span>
      </label>
      {rule.enum ? (
        <WrappingSelect
          {...info}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          required={rule.required}
          options={[
            ...(!rule.required || value === ''
              ? [{ value: '', label: t('使用默认值', 'Use default') }]
              : []),
            ...rule.enum.map((option, index) => ({
              key: String(index),
              value: String(option),
              label: String(option),
            })),
          ]}
        />
      ) : rule.key === 'prompt' || rule.key === 'negative_prompt' ? (
        <textarea
          {...info}
          value={value}
          autoComplete="off"
          spellCheck={false}
          required={rule.required}
          onChange={(event) => onChange(normalizeLines(event.target.value))}
        />
      ) : (
        <input
          {...info}
          value={value}
          type={rule.type === 'string' ? 'text' : 'number'}
          inputMode={
            rule.type === 'integer' ? 'numeric' : rule.type === 'number' ? 'decimal' : undefined
          }
          step={rule.step ?? (rule.type === 'integer' ? 1 : 'any')}
          min={rule.minimum}
          max={rule.maximum}
          required={rule.required}
          autoComplete="off"
          onChange={(event) => onChange(event.target.value)}
        />
      )}
      {showHelp ? (
        <small id={id + '-help'} className={invalid ? 'nb-field__error' : undefined}>
          {range && (
            <>
              {t('范围', 'Range')} {rule.minimum ?? '—'} – {rule.maximum ?? '—'}{' '}
            </>
          )}
          {rule.step !== undefined && (
            <>
              {t('步长', 'Step')} {rule.step}{' '}
            </>
          )}
          {limit !== undefined && (
            <>
              {formatCount(used).exact} / {formatCount(limit).exact}{' '}
              {unit === 'utf8_bytes'
                ? copy('common.picturebook.lengthBytes')
                : unit === 'unicode_scalars'
                  ? copy('common.picturebook.lengthCharacters')
                  : t('UTF-16 单元', 'UTF-16 units')}
              {' · '}
              {used > limit
                ? t(
                    '超出 ' + formatCount(used - limit).exact,
                    formatCount(used - limit).exact + ' over',
                  )
                : t(
                    '还可输入 ' + formatCount(limit - used).exact,
                    formatCount(limit - used).exact + ' remaining',
                  )}
              {unit === 'utf16_units' ? t('（如 🐟 计 2）', ' (🐟 counts as 2)') : null}
            </>
          )}
          {invalid && (limit === undefined || used <= limit)
            ? rule.type === 'integer'
              ? t('请输入符合要求的整数。', 'Enter a valid whole number.')
              : rule.type === 'number'
                ? t('请检查范围、步长和小数位数。', 'Check the range, step and decimal places.')
                : rule.min_length !== undefined && textLength(value, unit) < rule.min_length
                  ? t(
                      ' 至少需要 ' + rule.min_length + '。',
                      ' Minimum length: ' + rule.min_length + '.',
                    )
                  : t(' 请检查这个值。', ' Check this value.')
            : null}
        </small>
      ) : null}
    </div>
  );
}

/** Shared by the user submission form and the administrator's zero-charge draft preview. */
export function ModelParameterFields({
  model,
  values,
  onChange,
}: {
  readonly model: Pick<ImageModel, 'parameters' | 'size_capability' | 'pricing' | 'combinations'>;
  readonly values: ParameterValues;
  readonly onChange: (patch: ParameterValues) => void;
}) {
  const t = usePictureBookText();
  const capability = effectiveSizeCapability(model);
  const exactSizes = exactModelSizes(model);
  const common = model.parameters.filter(
    (rule) => rule.supported && ['prompt', 'n'].includes(rule.key),
  );
  const size = model.parameters.filter(
    (rule) => rule.supported && ['size', 'aspect_ratio', 'resolution'].includes(rule.key),
  );
  const advanced = model.parameters.filter(
    (rule) =>
      rule.supported && !['prompt', 'n', 'size', 'aspect_ratio', 'resolution'].includes(rule.key),
  );
  return (
    <>
      {common.map((rule) => (
        <ParameterField
          key={rule.key}
          rule={rule}
          value={values[rule.key] ?? ''}
          onChange={(value) => onChange({ [rule.key]: value })}
        />
      ))}
      {capability ? (
        <SizeSelector
          capability={capability}
          exactSizes={exactSizes}
          values={values}
          onChange={onChange}
        />
      ) : (
        size.map((rule) => (
          <ParameterField
            key={rule.key}
            rule={rule}
            value={values[rule.key] ?? ''}
            onChange={(value) => onChange({ [rule.key]: value })}
          />
        ))
      )}
      {advanced.length ? (
        <Fold plain title={t('高级参数', 'Advanced parameters')}>
          <div className="picturebook-stack">
            {advanced.map((rule) => (
              <ParameterField
                key={rule.key}
                rule={rule}
                value={values[rule.key] ?? ''}
                onChange={(value) => onChange({ [rule.key]: value })}
              />
            ))}
          </div>
        </Fold>
      ) : null}
    </>
  );
}
