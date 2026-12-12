import { ruleChanges } from './review';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { DraftLeaveGuard } from '@shared/components/charity/DraftLeaveScope';
import { CreditNumber } from '@shared/components/CreditNumber';
import {
  Affix,
  Button,
  Field,
  Fields,
  Fold,
  Note,
  Panel,
  PanelBody,
  PanelHead,
  SaveBar,
  Toggle,
} from '@shared/components/ui';
import { decimalAmount, scaledAmount } from '@shared/inactivity/amounts';
import { formatCount } from '@shared/utils/formatNumber';
import { formatCredits } from '../../../user/games/common/strict';
import type { AdminInput, Configuration, ShopSettings } from '../../../user/activities/gacha/types';
import {
  continueSettings,
  shopKeys,
  sameShopValue,
  validCount,
  validPrice,
  validSettings,
  type Copy,
  type Settings,
  type ShopKey,
  type ShopCount,
} from './configuration';
import { Changes, RulesEditor } from './RulesEditor';

function label(key: ShopKey, t: Copy) {
  return {
    permanent_price: t('常驻券单价', 'Standard ticket price'),
    limited_price: t('限定券单价', 'Limited ticket price'),
    permanent_cap: t('每月常驻券合计上限', 'Monthly standard ticket limit'),
    limited_cap: t('每月限定券合计上限', 'Monthly limited ticket limit'),
    n_ticket: t('N 碎片 → 1 张常驻券', 'N shards → 1 standard ticket'),
    r_ticket: t('R 碎片 → 1 张常驻券', 'R shards → 1 standard ticket'),
    sr_ticket: t('SR 碎片 → 1 张限定券', 'SR shards → 1 limited ticket'),
    ssr_tickets: t('SSR 碎片 → 2 张限定券', 'SSR shards → 2 limited tickets'),
    sr_card: t('限定 SR', 'Limited SR'),
    ssr_card: t('常驻和限定 SSR', 'Standard and limited SSR'),
    sp_card: t('限定 SP', 'Limited SP'),
    chibi_n: t('每张 Q 版卡所需 N 碎片', 'N shards per chibi card'),
    chibi_r: t('每张 Q 版卡所需 R 碎片', 'R shards per chibi card'),
  }[key];
}

function unit(key: ShopKey, t: Copy) {
  if (key.endsWith('_cap')) return t('张', 'tickets');
  if (key.endsWith('_price')) return t('积分', 'credits');
  const rarity =
    key === 'sp_card'
      ? 'SSR'
      : key.startsWith('chibi_')
        ? key.slice(-1).toUpperCase()
        : key.split('_')[0].toUpperCase();
  return rarity + t(' 碎片', ' shards');
}

function priceText(value: string) {
  const amount = scaledAmount(value, 3);
  return amount == null ? '—' : formatCredits(decimalAmount(amount, 3));
}

function changesFor(base: Settings, value: Settings, t: Copy) {
  const changes = ruleChanges(base.rules, value.rules, t);
  const visibility = (state: boolean) => (state ? t('显示', 'Visible') : t('隐藏', 'Hidden'));
  if (base.entry_enabled !== value.entry_enabled)
    changes.unshift({
      label: t('活动入口', 'Activity entry'),
      before: visibility(base.entry_enabled),
      after: visibility(value.entry_enabled),
    });
  for (const key of shopKeys) {
    if (sameShopValue(base.shop[key], value.shop[key])) continue;
    const text = (v: string | number) => (
      <>
        {typeof v === 'string' ? <CreditNumber value={priceText(v)} /> : formatCount(v).display}{' '}
        {unit(key, t)}
      </>
    );
    changes.push({
      label: label(key, t),
      before: text(base.shop[key]),
      after: text(value.shop[key]),
    });
  }
  return changes;
}

function Price({
  field,
  value,
  change,
  t,
}: {
  field: 'permanent_price' | 'limited_price';
  value: string;
  change: (value: string) => void;
  t: Copy;
}) {
  const [raw, setRaw] = useState<string | null>(null);
  const valid = validPrice(value);
  const selectOnFocus = useRef<HTMLInputElement | null>(null);
  useLayoutEffect(() => {
    // Swapping 10,000 for 10000 resets the selection to the end. Keep the
    // amount selected so the next paste replaces it instead of appending.
    selectOnFocus.current?.select();
    selectOnFocus.current = null;
  }, [raw]);
  return (
    <Field
      label={label(field, t)}
      help={
        field === 'permanent_price'
          ? t(
              '先用游戏积分，不够的部分用通用积分。',
              'Game credits first. General credits cover the rest.',
            )
          : t('单张购买只用通用积分。', 'Individual purchases use general credits only.')
      }
      error={
        valid
          ? undefined
          : t(
              '请输入 0.001–9,000,000,000,000，最多三位小数。',
              'Use 0.001–9,000,000,000,000 with up to three decimal places.',
            )
      }
    >
      {(props) => (
        <Affix
          {...props}
          unit={unit(field, t)}
          required
          type="text"
          inputMode="decimal"
          value={raw !== null && sameShopValue(raw, value) ? raw : valid ? priceText(value) : value}
          onFocus={(e) => {
            if (e.currentTarget.value !== value) selectOnFocus.current = e.currentTarget;
            setRaw(value);
          }}
          onBlur={() => setRaw(null)}
          onChange={(e) => {
            setRaw(e.currentTarget.value);
            change(e.currentTarget.value);
          }}
        />
      )}
    </Field>
  );
}

function Quantity({
  field,
  shop,
  change,
  t,
}: {
  field: ShopCount;
  shop: ShopSettings;
  change: (n: number) => void;
  t: Copy;
}) {
  const [raw, setRaw] = useState('');
  const value = shop[field];
  const cap = field.endsWith('_cap');
  const valid = validCount(shop, field);
  return (
    <Field
      label={label(field, t)}
      help={
        field.endsWith('_ticket') || field === 'ssr_tickets'
          ? valid &&
            t('不限量兑换需 ', 'Unlimited offer · ') +
              formatCount(BigInt(value) * 2n).display +
              ' ' +
              unit(field, t)
          : cap && value === 0
            ? t('本月限量档不再可兑。', 'The monthly offer is unavailable.')
            : field === 'limited_cap' && value === 1
              ? t(
                  'SSR 碎片一次换 2 张，限量档将无法兑换。',
                  'SSR exchanges grant two tickets, more than this monthly limit.',
                )
              : undefined
      }
      error={
        valid
          ? undefined
          : /^[0-9]+$/.test(raw) && Number(raw) > Number.MAX_SAFE_INTEGER
            ? t('最多 9,007,199,254,740,991。', 'Use at most 9,007,199,254,740,991.')
            : cap
              ? t('请填 0 或正整数。', 'Enter zero or a whole number above zero.')
              : t('请填正整数。', 'Enter a whole number above zero.')
      }
    >
      {(props) => (
        <Affix
          {...props}
          required
          type="text"
          inputMode="numeric"
          unit={unit(field, t)}
          value={Number.isNaN(value) ? raw : String(value)}
          onChange={(e) => {
            const next = e.currentTarget.value;
            setRaw(next);
            const n = /^[0-9]+$/.test(next) ? Number(next) : Number.NaN;
            change(Number.isSafeInteger(n) ? n : Number.NaN);
          }}
        />
      )}
    </Field>
  );
}

function keepInputVisible(container: HTMLDivElement | null) {
  const field = container?.querySelector<HTMLInputElement>('input:focus');
  const bar = container?.querySelector('.nb-savebar');
  if (field && bar && field.getBoundingClientRect().bottom > bar.getBoundingClientRect().top)
    field.scrollIntoView?.({ block: 'center' });
}

export function SettingsForm({
  config,
  busy,
  save,
  feedback,
  clearFeedback,
  t,
}: {
  config: Configuration;
  busy: boolean;
  save: (input: AdminInput) => void;
  feedback: ReactNode;
  clearFeedback: () => void;
  t: Copy;
}) {
  // The settings and shop revision both change on save. Only user-editable
  // fields make a draft dirty. A failed POST leaves the same input mounted.
  const [draft, setDraft] = useState<{ base: Configuration; value: Settings } | null>(null);
  const base = draft?.base ?? config;
  const value = draft?.value ?? config;
  const { entry_enabled, rules, shop } = value;
  const changes = changesFor(base, value, t);
  const dirty = changes.length > 0;
  const valid = validSettings(value);
  const stale = dirty && base.revision !== config.revision;
  const overview = useRef<HTMLDivElement>(null);
  const review = useRef<HTMLDivElement>(null);
  // The first edit adds a sticky save bar. Check the already-focused field too.
  useLayoutEffect(() => {
    if (dirty) keepInputVisible(overview.current);
  }, [dirty]);
  function edit(patch: Partial<Settings>) {
    clearFeedback();
    const next = { ...value, ...patch };
    setDraft(changesFor(base, next, t).length ? { base, value: next } : null);
  }
  const saveSettings = () => {
    if (!busy && !stale && dirty && valid)
      save({ kind: 'settings', expected_revision: base.revision, rules, shop, entry_enabled });
  };
  const quantity = (field: ShopCount) => (
    <Quantity
      field={field}
      shop={shop}
      change={(n) => edit({ shop: { ...shop, [field]: n } })}
      t={t}
    />
  );
  const goToReview = () => {
    const error = overview.current?.querySelector<HTMLElement>(
      'input[aria-invalid="true"], .gacha-admin-invalid[tabindex]',
    );
    const target = error ?? review.current;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView?.({ block: 'center' });
  };
  return (
    <div
      className="gacha-admin-settings"
      ref={overview}
      onFocusCapture={(e) => keepInputVisible(e.currentTarget)}
    >
      <DraftLeaveGuard dirty={dirty} />
      <Panel>
        <PanelBody>
          <Toggle
            disabled={busy}
            checked={entry_enabled}
            onChange={(enabled) => edit({ entry_enabled: enabled })}
            label={t('在用户站活动页显示入口', 'Show the entry on the user activity page')}
            description={t(
              '隐藏入口不会暂停抽卡或改变已发布的开放时间。',
              'Hiding the entry leaves draw access and published schedules unchanged.',
            )}
          />
        </PanelBody>
      </Panel>
      <Panel>
        <PanelHead
          title={t('常驻池 · 永续智能', 'Standard pool · Perpetual intelligence')}
          description={t(
            '保存后立即生效。已有抽数的玩家按新旧保底中较近的一次结算。',
            'Rates apply on save. Players with progress keep the closer of the old and new pity limits.',
          )}
        />
        <PanelBody>
          <RulesEditor value={rules} onChange={(rules) => edit({ rules })} disabled={busy} t={t} />
        </PanelBody>
      </Panel>
      <Panel>
        <PanelHead
          title={t('票券与神秘商店', 'Tickets and mystery shop')}
          description={t(
            '只影响之后的购买和兑换。本月已兑数量、每张卡仅兑一次的记录继续保留。',
            'Changes affect future purchases and exchanges. Monthly usage and once-per-card records are preserved.',
          )}
        />
        <PanelBody>
          <fieldset className="gacha-admin-fieldset" disabled={busy}>
            <Fields
              columns={2}
              legend={t('单张票价', 'Single ticket prices')}
              hint={t(
                '每日十连礼包价格固定。两种券各可买一次，每份 10 张，均为 10,000 积分。',
                'The daily bundles stay at 10,000 credits for 10 tickets, once per ticket type.',
              )}
            >
              {(['permanent_price', 'limited_price'] as const).map((field) => (
                <Price
                  key={field}
                  field={field}
                  value={shop[field]}
                  change={(n) => edit({ shop: { ...shop, [field]: n } })}
                  t={t}
                />
              ))}
            </Fields>
            <Fields
              columns={2}
              legend={t('每人每月的优惠额度', 'Monthly allowance per account')}
              hint={t(
                '按换到的票券张数累计。填 0 只关闭该券的月限量档，不影响不限量兑换。',
                'Limits count tickets received. Zero turns off the monthly offer for that ticket, leaving unlimited exchanges available.',
              )}
            >
              {quantity('permanent_cap')}
              {quantity('limited_cap')}
            </Fields>
            <Fields
              columns={2}
              legend={t('碎片兑换票券', 'Shards for tickets')}
              hint={t(
                '填写月限量档价格。不限量档消耗双倍碎片，不占月额度。',
                'Enter the monthly offer cost. Unlimited exchanges cost twice as many shards and use no monthly allowance.',
              )}
            >
              {quantity('n_ticket')}
              {quantity('r_ticket')}
              {quantity('sr_ticket')}
              {quantity('ssr_tickets')}
            </Fields>
            <Fields
              legend={t('每张卡的兑换成本', 'Shard cost per card')}
              hint={t(
                '限定卡只在对应奖池开放时可兑。SP 和 SSR 都消耗 SSR 碎片。',
                'Limited cards are available while their pool is open. Both SP and SSR cards cost SSR shards.',
              )}
            >
              {quantity('sr_card')}
              {quantity('ssr_card')}
              {quantity('sp_card')}
            </Fields>
            <Fields
              columns={2}
              legend={t('Q 版卡兑换成本', 'Chibi card costs')}
              hint={t('每张卡同时消耗这两种碎片。', 'Each card costs both types of shards.')}
            >
              {quantity('chibi_n')}
              {quantity('chibi_r')}
            </Fields>
          </fieldset>
        </PanelBody>
      </Panel>
      <div ref={review} tabIndex={-1} className="gacha-admin-review">
        {stale && (
          <Note
            tone="warn"
            action={
              <Button
                disabled={busy}
                onClick={() => {
                  clearFeedback();
                  const merged = continueSettings(base, value, config);
                  setDraft(
                    changesFor(config, merged, t).length ? { base: config, value: merged } : null,
                  );
                }}
              >
                {t('保留改动并核对', 'Keep edits and review')}
              </Button>
            }
          >
            {t(
              '其他管理员已更新设置。可以把改过的字段带到最新版，核对后再保存。',
              'Settings changed elsewhere. Reapply your edited fields to the latest version, then review before saving.',
            )}
          </Note>
        )}
        {dirty && (
          <Fold plain defaultOpen title={t('核对本次改动', 'Review changes')}>
            <Changes changes={changes} t={t} />
          </Fold>
        )}
        {feedback}
      </div>
      <SaveBar
        dirtyCount={changes.length}
        scope={
          <Button variant="link" size="sm" onClick={goToReview}>
            {!valid
              ? t('检查填写内容', 'Check fields')
              : stale
                ? t('处理更新冲突', 'Review update')
                : t('查看改动', 'Review')}
          </Button>
        }
        busy={busy}
        saveDisabled={!valid || stale}
        onSave={saveSettings}
        onDiscard={() => {
          clearFeedback();
          setDraft(null);
        }}
        saveLabel={t('保存规则与商店设置', 'Save rules and shop settings')}
        discardLabel={t('放弃改动', 'Discard')}
        dirtyLabel={(n) =>
          formatCount(n).display + t(' 项未保存', n === 1 ? ' unsaved change' : ' unsaved changes')
        }
      />
    </div>
  );
}
