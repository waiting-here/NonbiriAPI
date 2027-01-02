import { useEffect, useRef, useState } from 'react';
import { focusAfterClear } from '@shared/components/ui/focusAfterClear';
import { useLocation } from 'react-router';
import { fieldSearch, neighborTerms } from './whaleSearch';
import { Button, Field, Fold } from '@shared/components/ui';
import { NumberEntry } from '@shared/components/ui/NumberEntry';
import { Money, SettingsSearch } from './Review';
import { useGameAdminText } from './copy';
import { matches } from './changes';
import {
  displayValue,
  groups,
  units,
  precision,
  type WhaleConfig,
  type WhaleField,
} from './whaleConfig';
import { formatCount } from '@shared/utils/formatNumber';

const sections: Record<WhaleField['group'], readonly [RegExp, string, string][]> = {
  exchange: [
    [/^lot_/, '每手兑换', 'Per lot'],
    [/^(daily_|wallet_)/, '每日限额与余额上限', 'Daily and wallet limits'],
    [/_cut_bp$/, '抽成去向', 'Fees by destination'],
  ],
  conversion: [
    [/^conversion_/, '基础转化率与上下限', 'Base rate and bounds'],
    [/^affection_/, '羁绊等级', 'Affection levels'],
    [/^mood_/, '心情加成与扣减', 'Mood adjustments'],
    [/^sleep_/, '午睡与元气', 'Naps and energy'],
  ],
  feeding: [
    [/^(bank_|trough_)/, '饭碗与存钱罐', 'Bowl and bank'],
    [/^feed_silver_fish_/, '大碗白米饭', 'Rice bowl'],
    [/^feed_sweet_shrimp_/, 'Token 盖浇饭', 'Token rice bowl'],
    [/^feed_chazuke_/, '茶泡饭', 'Ochazuke rice bowl'],
    [/^feed_berry_teacake_/, '海苔小饭团', 'Seaweed rice ball'],
  ],
  decor: [],
  outfits: [],
  items: [
    [/^conch_/, '海螺扭蛋', 'Conch draws'],
    [/^aroma_/, '增香包', 'Aroma packets'],
    [/^(coupon_|candy_)/, '裁缝券与海盐糖', 'Tailor coupons and candy'],
  ],
  care: [
    [/^(harvest_|pet_|interaction_|chat_)/, '收币与互动', 'Harvest and interaction'],
    [/second$/, '每秒消耗', 'Per-second use'],
  ],
  social: [
    [/^forage_/, '自动蹭饭', 'Automatic visits'],
    [/^(stove_|daily_|visit_)/, '串门条件与每日上限', 'Eligibility and daily limits'],
    [/^guest_/, '客鲸吃饭与打工', 'Guest meals and shifts'],
    [/^(hire_|gentle_|flick_)/, '雇佣与送客', 'Hiring and farewells'],
    [/^(treat_|tea_)/, '招待与奖励', 'Treats and rewards'],
  ],
};

export function WhaleValue({ field, value: n }: { field: WhaleField; value: number }) {
  const text = useGameAdminText();
  const unit = text(units[field.unit][0], units[field.unit][1]);
  const value = displayValue(n, field.unit);
  if (field.unit === 'general_credits' || field.unit === 'credits')
    return <Money value={value} unit={unit} />;
  return (
    (precision(field.unit) ? value : formatCount(n).display) + (unit === '%' ? '' : ' ') + unit
  );
}

function helpFor(key: string, text: ReturnType<typeof useGameAdminText>) {
  if (key === 'forage_visit_percent')
    return text(
      '填 0 直接下海，填 100 一定先找邻居。没人能接待时仍会下海。',
      'At 0 the whale heads to sea. At 100 it always tries neighbors first but still goes to sea if no one can host.',
    );
  if (key === 'forage_host_limit')
    return text(
      '同批出门的小鲸共用邻居名单，彼此不接待。多找几户更容易碰上空位，也会慢些。',
      'Whales going out together share a list of open homes and cannot host each other. Checking more homes can help them find a spot, but takes longer.',
    );
  if (key === 'daily_exchange_pearls')
    return text(
      '填 0 暂停兑换。非零上限至少要够一手，余数不单独兑换。',
      'Zero pauses exchange. A positive limit must cover one whole lot. Leftovers cannot be exchanged separately.',
    );
  if (key === 'wallet_cap_milli')
    return text(
      '按兑换后通用积分余额判断。',
      'Checked against the general balance after the exchange.',
    );
  return undefined;
}

function fieldMatches(f: WhaleField, search: string, t: ReturnType<typeof useGameAdminText>) {
  const topic = sections[f.group].find(([pattern]) => pattern.test(f.key));
  return matches(search, [
    f.group === 'outfits' ? '服装 装扮' : '',
    f.group === 'decor' ? '装扮' : '',
    f.group === 'feeding' ? '喂养' : '',
    f.key,
    f.zh,
    f.en,
    ...groups[f.group],
    topic?.[1] ?? '',
    topic?.[2] ?? '',
    f.key.startsWith('forage_') ? neighborTerms : '',
    helpFor(f.key, t) ?? '',
  ]);
}

export function WhaleFields({
  base,
  inputs,
  invalid,
  changed,
  edit,
  disabled,
}: {
  base: WhaleConfig;
  inputs: Record<string, string>;
  invalid: Set<string>;
  changed: Set<string>;
  edit: (key: string, value: string) => void;
  disabled: boolean;
}) {
  const t = useGameAdminText();
  const location = useLocation();
  const [initialSearch] = useState(() => {
    const phrase = fieldSearch(location.state?.settingSearch);
    return phrase && base.fields.some((f) => fieldMatches(f, phrase, t)) ? phrase : '';
  });
  const searchInput = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState(initialSearch);
  useEffect(() => {
    if (!initialSearch) return;
    const frame = requestAnimationFrame(() => {
      const tools = document.getElementById('whale-tools');
      tools?.scrollIntoView({ block: 'start' });
      tools?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [initialSearch]);
  const [filter, setFilter] = useState('all');
  // A correction can become valid on its first digit. Keep the current input
  // mounted until the administrator moves on, including in the Invalid view.
  const [editing, setEditing] = useState('');
  const [opened, setOpened] = useState<Record<string, boolean>>({ exchange: true });
  const searching = !!search.trim() || filter !== 'all';
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const changeSearch = (value: string) => {
    setSearch(value);
    setCollapsed({});
  };
  const changeFilter = (value: string) => {
    setEditing('');
    setFilter(value);
    setCollapsed({});
  };
  const visible = base.fields.filter(
    (f) =>
      (filter === 'all' ||
        editing === f.key ||
        (filter === 'changed' ? changed : invalid).has(f.key)) &&
      (!search || fieldMatches(f, search, t)),
  );
  const selectGroup = (name: string) => {
    changeSearch('');
    changeFilter('all');
    setOpened((old) => ({ ...old, [name]: true }));
    requestAnimationFrame(() => {
      const group = document.getElementById('whale-group-' + name);
      group?.scrollIntoView?.({ block: 'start' });
      group?.querySelector('summary')?.focus({ preventScroll: true });
    });
  };
  const renderField = (field: WhaleField) => {
    const unit = t(units[field.unit][0], units[field.unit][1]);
    const input = inputs[field.key] ?? displayValue(base.values[field.key], field.unit);
    const range =
      displayValue(field.min, field.unit) + '–' + displayValue(field.max, field.unit) + ' ' + unit;
    const digits = precision(field.unit);
    const help = helpFor(field.key, t);
    const pending = changed.has(field.key);
    const valid = !invalid.has(field.key);
    return (
      <Field
        key={field.key}
        label={
          t(field.zh, field.en) + ' (' + (field.key.startsWith('forage_') ? range : unit) + ')'
        }
        help={
          help || pending ? (
            <>
              {help}
              {pending && (
                <span className="whale-current">
                  {t('已保存 ', 'Saved ')}
                  <WhaleValue field={field} value={base.values[field.key]} />
                </span>
              )}
            </>
          ) : undefined
        }
        error={
          valid
            ? undefined
            : (digits
                ? t(`最多 ${digits} 位小数，范围 `, `Use up to ${digits} decimal places in `)
                : t('请填整数，范围 ', 'Use a whole number in ')) + range
        }
      >
        {(props) => (
          <NumberEntry
            {...props}
            className="nb-input"
            type="text"
            name={field.key}
            onFocus={() => setEditing(field.key)}
            inputMode={digits ? 'decimal' : 'numeric'}
            autoComplete="off"
            placeholder={range}
            value={input}
            disabled={disabled}
            onChange={(e) => edit(field.key, e.currentTarget.value)}
          />
        )}
      </Field>
    );
  };
  return (
    <>
      <div className="whale-field-tools" id="whale-tools" tabIndex={-1}>
        <div className="whale-field-filters">
          <SettingsSearch
            inputRef={searchInput}
            label={t('查找小筑设置', 'Find a Whale Haven setting')}
            examples={[t('蹭饭', 'visits'), t('工资', 'wages'), t('茶泡饭', 'rice bowl')]}
            value={search}
            onChange={changeSearch}
          />
          <select
            className="nb-input"
            aria-label={t('筛选参数', 'Filter settings')}
            value={filter}
            onChange={(event) => changeFilter(event.target.value)}
          >
            <option value="all">{t('全部参数', 'All settings')}</option>
            <option value="changed">{t('有改动', 'Edited')}</option>
            <option value="invalid">{t('待修正', 'Invalid')}</option>
          </select>
          {searching && (
            <Button
              variant="ghost"
              onClick={(event) => {
                focusAfterClear(event, searchInput.current);
                changeSearch('');
                changeFilter('all');
              }}
            >
              {t('清除筛选', 'Clear filters')}
            </Button>
          )}
        </div>
        {!searching && (
          <div className="whale-shortcuts">
            {Object.entries(groups).map(([name, labels]) => (
              <Button key={name} size="sm" variant="link" onClick={() => selectGroup(name)}>
                {t(labels[0], labels[1])}
              </Button>
            ))}
          </div>
        )}
        {searching && (
          <p role="status" className="nb-muted nb-small">
            {visible.length
              ? t(`找到 ${visible.length} 项`, `${visible.length} settings found`)
              : t('没有符合条件的参数。', 'No settings match.')}
          </p>
        )}
      </div>
      {Object.entries(groups).map(([key, names]) => {
        const group = key as WhaleField['group'];
        const fields = visible.filter((f) => f.group === group);
        if (!fields.length) return null;
        const modified = fields.filter((f) => changed.has(f.key)).length;
        const issues = fields.filter((f) => invalid.has(f.key)).length;
        const sectionsHere = sections[group];
        const parts = sectionsHere.map(([pattern, zh, en]) => ({
          heading: t(zh, en),
          items: fields.filter((f) => pattern.test(f.key)),
        }));
        const remaining = fields.filter(
          (f) => !sectionsHere.some(([pattern]) => pattern.test(f.key)),
        );
        if (remaining.length)
          parts.push({ heading: parts.length ? t('其他', 'Other') : '', items: remaining });
        return (
          <div className="whale-admin-group" key={group} id={'whale-group-' + group}>
            <Fold
              title={t(names[0], names[1])}
              lazy
              open={searching ? !collapsed[group] : !!opened[group]}
              onOpenChange={(open) =>
                searching
                  ? setCollapsed((old) => ({ ...old, [group]: !open }))
                  : setOpened((old) => ({ ...old, [group]: open }))
              }
              meta={
                issues
                  ? t(`${issues} 项待修正`, `${issues} invalid`)
                  : modified
                    ? t(`${modified} 项未保存`, `${modified} unsaved`)
                    : undefined
              }
            >
              {parts.map(
                ({ heading, items }) =>
                  items.length > 0 && (
                    <fieldset className="whale-admin-section" key={items[0].key}>
                      {heading && <legend>{heading}</legend>}
                      {items[0].key.startsWith('forage_') && (
                        <p className="nb-muted nb-small">
                          {t(
                            '小鲸饿了决定出门时，自家开着门、已开启自动蹭饭，而且不用等主人先喂一次，才会尝试串门。',
                            'Hungry whales can visit when their home is open, automatic visits are on and they no longer need a meal from their keeper.',
                          )}
                        </p>
                      )}
                      <div
                        className={
                          'whale-admin-fields' +
                          (group === 'decor' || items.length === 2 ? ' whale-admin-pairs' : '')
                        }
                      >
                        {items.map(renderField)}
                      </div>
                    </fieldset>
                  ),
              )}
              <Button
                variant="link"
                size="sm"
                onClick={() => {
                  const bar = document.getElementById('whale-tools');
                  bar?.scrollIntoView?.({ block: 'start' });
                  bar?.querySelector('input')?.focus({ preventScroll: true });
                }}
              >
                {t('回到设置索引', 'Back to settings index')}
              </Button>
            </Fold>
          </div>
        );
      })}
    </>
  );
}
