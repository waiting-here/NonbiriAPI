import { scheduleValue, scheduleIssues } from './scheduleTime';
import { poolChanges } from './review';
import { useRef, useState, type ReactNode } from 'react';
import { useArtworkPolicy } from '@shared/artwork/context';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import { DraftLeaveGuard } from '@shared/components/charity/DraftLeaveScope';
import { Button, Field, Fields, Note } from '@shared/components/ui';
import { operationKey } from '@shared/operations/api';
import { createTimeDraft } from '@shared/time';
import { GachaDialog } from '../../../user/activities/gacha/GachaDialog';
import type { AdminInput, Configuration, Pool } from '../../../user/activities/gacha/types';
import {
  poolLocked,
  sameCards,
  sameRules,
  serverNow,
  statusOf,
  validName,
  validRules,
  type Draft,
  type Copy,
} from './configuration';
import { Covers, Roster } from './PoolChoices';
import { Preview } from './PoolReview';
import { Changes, RulesEditor } from './RulesEditor';
import { Schedule } from './Schedule';
import { usePoolClock, usePoolDate } from './usePoolClock';

type Section = 'basics' | 'cover' | 'cards' | 'rules' | 'review';

export function PoolEditor({
  draft,
  config,
  received,
  busy,
  unknown,
  save,
  fork,
  close,
  feedback,
  clearFeedback,
  t,
}: {
  draft: Draft;
  config: Configuration;
  received: number;
  busy: boolean;
  unknown: boolean;
  save: (input: AdminInput) => void;
  fork: (pool: Pool) => void;
  close: () => void;
  feedback: ReactNode;
  clearFeedback: () => void;
  t: Copy;
}) {
  const { pool: base, preset } = draft;
  const [pool, setPool] = useState(base);
  const [presetName, setPresetName] = useState(preset?.name ?? '');
  const [start, setStart] = useState(() => createTimeDraft(base.starts_at, 'second'));
  const [end, setEnd] = useState(() => createTimeDraft(base.ends_at, 'second'));
  const [dialog, setDialog] = useState<'discard' | 'publish' | null>(null);
  const [active, setActive] = useState<Section>('basics');
  const form = useRef<HTMLFormElement>(null);
  const policy = useArtworkPolicy();
  const date = usePoolDate();
  const from = preset ? null : scheduleValue(start),
    until = preset ? null : scheduleValue(end);
  const now = usePoolClock(config, received, from, until);
  const clock = () => serverNow(config, received);
  const withTime = { ...pool, starts_at: from ?? null, ends_at: until ?? null };
  const changes = poolChanges(draft, withTime, presetName, date, t);
  const dirty = changes.length > 0 || from !== base.starts_at || until !== base.ends_at;
  const locked = !preset && poolLocked(base, now);
  const lockConflict =
    locked &&
    (!pool.published ||
      !sameCards(base, pool) ||
      !sameRules(base.rules, pool.rules) ||
      (from !== undefined && from !== base.starts_at));
  const stale = preset
    ? config.presets.find((p) => p.id === preset.id)?.revision !== preset.revision
    : base.revision > 0 && config.pools.find((p) => p.id === base.id)?.revision !== base.revision;
  const available = policy.allowed('cover:' + pool.cover);
  const allowed =
    available || (base.cover === pool.cover && (base.revision > 0 || (preset?.revision ?? 0) > 0));
  const names =
    validName(pool.name) &&
    Array.from(pool.name_en ?? '').length <= 80 &&
    (!preset || validName(presetName));
  const scheduled = !!preset || scheduleIssues(base, pool.published, locked, start, end, t).valid;
  const ready = names && pool.featured.length > 0 && validRules(pool.rules);
  const canSave =
    !busy &&
    !stale &&
    !lockConflict &&
    ready &&
    allowed &&
    scheduled &&
    (dirty || (!preset && !base.revision));
  const sameGroup = config.pools.filter(
    (p) => p.kind === 'limited' && p.id !== pool.id && sameRules(p.rules, pool.rules),
  );
  const status = statusOf(withTime, now);
  const sections: [Section, string][] = [
    ['basics', preset ? t('名称', 'Name') : t('排期', 'Dates')],
    ['cover', t('封面', 'Cover')],
    ['cards', t('选卡', 'Cards') + ' ' + pool.featured.length],
    ['rules', t('概率', 'Rates')],
    ['review', t('校对', 'Review')],
  ];
  const jumpLabel = t('跳到设置区', 'Jump to a section');
  function jump(section: Section | 'actions') {
    const node = form.current?.querySelector<HTMLElement>('[data-anchor="' + section + '"]');
    const viewport = node?.offsetParent;
    if (!node || !(viewport instanceof HTMLElement)) return;
    node.focus({ preventScroll: true });
    // The scrolling panel (or the entire compact form) is the offset parent.
    // offsetTop and scrollTop stay in the same units at any page zoom.
    viewport.scrollTop = node.offsetTop - Math.min(16, viewport.clientHeight / 6);
    if (section !== 'actions') setActive(section);
  }
  function trackSection(node: HTMLElement) {
    const top = node.scrollTop + Math.min(node.clientHeight / 3, 180);
    let current: Section = 'basics';
    for (const heading of node.querySelectorAll<HTMLElement>('h3[data-anchor]')) {
      if (heading.offsetTop > top) break;
      current = heading.dataset.anchor as Section;
    }
    if (node.scrollTop + node.clientHeight >= node.scrollHeight - 2) current = 'review';
    setActive(current);
  }
  function savePool() {
    if (!canSave) return;
    if (preset)
      save({
        kind: 'preset',
        expected_revision: preset.revision,
        preset: { ...preset, name: presetName, pool: withTime },
      });
    else
      save({
        kind: 'pool',
        expected_revision: base.revision,
        pool: locked ? { ...withTime, rules: base.rules, featured: base.featured } : withTime,
      });
    setDialog(null);
  }
  function restore() {
    clearFeedback();
    setPool({ ...pool, published: base.published, featured: base.featured, rules: base.rules });
    setStart(createTimeDraft(base.starts_at, 'second'));
    if (until == null || until < (base.ends_at ?? 0))
      setEnd(createTimeDraft(base.ends_at, 'second'));
  }
  const publishAction = !pool.published
    ? t('撤回发布', 'Unpublish')
    : pool.paused
      ? t('保存并暂停', 'Save and pause')
      : status === 'open'
        ? base.published && !base.paused && statusOf(base, now) === 'open'
          ? t('更新开放中的奖池', 'Update live pool')
          : t('立即开放', 'Open now')
        : status === 'ended'
          ? t('保存已结束的奖池', 'Save ended pool')
          : t('保存并按计划开放', 'Save and open on schedule');
  const reviewBeforeSaving = !preset && (base.published || pool.published);
  const invalid: [Section, string] | null = stale
    ? ['review', t('配置有更新', 'Review conflict')]
    : lockConflict
      ? ['review', t('处理已锁定的改动', 'Review locked edits')]
      : !allowed
        ? ['cover', t('去选封面', 'Choose a cover')]
        : !names
          ? ['basics', t('请检查名称', 'Check names')]
          : !scheduled
            ? ['basics', t('请检查排期', 'Check dates')]
            : !pool.featured.length
              ? ['cards', t('至少选择一张限定卡', 'Select a featured card')]
              : !validRules(pool.rules)
                ? ['rules', t('请检查概率或保底', 'Check rates and pity')]
                : null;
  const nameError = t(
    '请填 1–80 个字符，不能全是空格。',
    'Enter 1–80 characters, including a non-space character.',
  );
  return (
    <GachaDialog
      title={preset ? t('编辑模板', 'Edit template') : t('限定奖池', 'Limited pool')}
      className="gacha-admin-dialog"
      closeLabel={t('关闭', 'Close')}
      closeDisabled={busy && !unknown}
      onClose={() => {
        if ((busy && !unknown) || dialog) return;
        if (dirty || unknown) setDialog('discard');
        else close();
      }}
    >
      <DraftLeaveGuard dirty={dirty || busy} />
      {dialog === 'discard' && (
        <ConfirmDialog
          open
          danger
          title={
            unknown
              ? t('保存结果还未确认', 'Save result still unknown')
              : t('放弃本次编辑？', 'Discard these edits?')
          }
          description={
            unknown
              ? t(
                  '关闭会丢弃本地编辑。留在本页仍可重试刚才的保存，确认原操作是否成功。',
                  'Closing discards local edits. Stay on this page to retry the original save and check its result.',
                )
              : t(
                  '未保存的选卡和配置将被丢弃。',
                  'Unsaved selections and settings will be discarded.',
                )
          }
          confirmLabel={unknown ? t('关闭编辑器', 'Close editor') : t('放弃改动', 'Discard')}
          onCancel={() => setDialog(null)}
          onConfirm={close}
        />
      )}
      {dialog === 'publish' && (
        <ConfirmDialog
          open
          title={publishAction + ' · ' + pool.name}
          danger={!pool.published || pool.paused}
          description={
            pool.published
              ? t(
                  '按站点时间生效。到达开放时间后，奖池的卡牌、规则和开始时间会锁定。',
                  'Site time applies. Cards, rules and the start time lock when the pool starts.',
                )
              : t(
                  '这期将回到草稿，不再按计划开放。发布记录仍保留，不能再删除这份草稿。',
                  'The pool will return to draft and no longer open on schedule. Its publication record prevents deletion.',
                )
          }
          confirmLabel={publishAction}
          confirmDisabled={!canSave}
          onCancel={() => setDialog(null)}
          onConfirm={savePool}
        >
          <Preview pool={withTime} preset={false} scheduled={scheduled} now={now} t={t} />
          <Changes changes={changes} t={t} />
          {!config.entry_enabled && pool.published && (
            <Note tone="warn">
              {t(
                '活动入口已隐藏。需要让用户在活动页找到本期时，请到“规则与商店”打开入口。',
                'The activity entry is hidden. Enable it in Rules and shop to list this period on the activity page.',
              )}
            </Note>
          )}
          {!canSave && (
            <Note tone="warn">
              {t(
                '保存前请返回校对，处理刚发生的变化。',
                'Return to review changes that occurred while editing.',
              )}
            </Note>
          )}
        </ConfirmDialog>
      )}
      <nav className="gacha-admin-nav" aria-label={jumpLabel}>
        <select
          aria-label={jumpLabel}
          value=""
          onChange={(event) => jump(event.currentTarget.value as Section | 'actions')}
        >
          <option value="" disabled>
            {t('跳到…', 'Jump to…')}
          </option>
          {sections.map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
          <option value="actions">{t('保存选项', 'Save options')}</option>
        </select>
        {sections.map(([key, label]) => (
          <Button
            key={key}
            size="sm"
            variant="ghost"
            onClick={() => jump(key)}
            aria-current={active === key ? 'location' : undefined}
          >
            {label}
          </Button>
        ))}
      </nav>
      <form
        ref={form}
        onScroll={(e) => trackSection(e.currentTarget)}
        noValidate
        className="gacha-admin-editor"
        onChangeCapture={clearFeedback}
        onKeyDown={(e) => {
          if (
            e.key === 'Enter' &&
            !e.nativeEvent.isComposing &&
            e.target instanceof HTMLInputElement
          )
            e.preventDefault();
        }}
        onSubmit={(e) => {
          e.preventDefault();
          if (dialog || !canSave) return;
          if (reviewBeforeSaving) setDialog('publish');
          else savePool();
        }}
      >
        <div
          className="gacha-admin-scroll"
          onScroll={(e) => trackSection(e.currentTarget)}
          onFocusCapture={(e) => {
            const root = e.target.closest('.gacha-admin-scroll > fieldset > section');
            const key = root?.querySelector<HTMLElement>('[data-anchor]')?.dataset.anchor;
            if (key) setActive(key as Section);
          }}
        >
          <fieldset className="gacha-admin-fieldset" disabled={busy}>
            <section>
              <h3 tabIndex={-1} data-anchor="basics">
                {preset
                  ? t('模板与奖池名称', 'Template and pool names')
                  : t('名称与排期', 'Name and schedule')}
              </h3>
              {preset && (
                <Field
                  label={t('模板名称', 'Template name')}
                  error={validName(presetName) ? undefined : nameError}
                >
                  {(props) => (
                    <input
                      {...props}
                      required
                      value={presetName}
                      onChange={(e) => setPresetName(e.target.value)}
                    />
                  )}
                </Field>
              )}
              <Fields columns={2}>
                <Field
                  label={t('奖池名称', 'Pool name')}
                  error={!validName(pool.name) && (pool.name || base.name) ? nameError : undefined}
                >
                  {(props) => (
                    <input
                      {...props}
                      required
                      placeholder={t('最多 80 个字符', 'Up to 80 characters')}
                      value={pool.name}
                      onChange={(e) => setPool({ ...pool, name: e.target.value })}
                    />
                  )}
                </Field>
                <Field
                  label={t('英文名称（可留空）', 'English name (optional)')}
                  error={
                    Array.from(pool.name_en ?? '').length > 80
                      ? t('最多 80 个字符。', 'Use at most 80 characters.')
                      : undefined
                  }
                >
                  {(props) => (
                    <input
                      {...props}
                      value={pool.name_en ?? ''}
                      onChange={(e) => setPool({ ...pool, name_en: e.target.value })}
                    />
                  )}
                </Field>
              </Fields>
              {preset ? (
                <p>
                  {t(
                    '模板只保存名称、封面、卡牌和规则。已创建的奖池不受影响。',
                    'Templates keep names, artwork, cards and rules. Existing pools are unaffected.',
                  )}
                </p>
              ) : (
                <Schedule
                  pool={withTime}
                  change={setPool}
                  base={base}
                  locked={locked}
                  busy={busy}
                  now={now}
                  current={clock}
                  start={start}
                  setStart={setStart}
                  end={end}
                  setEnd={setEnd}
                  t={t}
                />
              )}
              {!allowed && (
                <Note tone="warn">
                  {t(
                    '此封面暂不可用。换封面后，已选卡牌和概率会保留。',
                    'Choose an available cover. Your selections and rates are preserved.',
                  )}
                </Note>
              )}
              {!available && allowed && (
                <Note>
                  {t(
                    '可以保留原封面。要另存为新模板，请先换可用的封面。',
                    'You can keep this cover. Switch to an available one to save a new template.',
                  )}
                </Note>
              )}
            </section>
            <section>
              <h3 tabIndex={-1} data-anchor="cover">
                {t('内置封面', 'Built-in cover')}
              </h3>
              <Covers value={pool.cover} change={(cover) => setPool({ ...pool, cover })} t={t} />
            </section>
            <section>
              <h3 tabIndex={-1} data-anchor="cards">
                {t('本期限定卡牌', 'Featured cards')}
              </h3>
              <Roster pool={pool} setPool={setPool} locked={locked} t={t} />
            </section>
            <section>
              <h3 tabIndex={-1} data-anchor="rules">
                {t('概率与保底', 'Rates and guarantees')}
              </h3>
              <RulesEditor
                value={pool.rules}
                pool={pool}
                disabled={locked || busy}
                onChange={(rules) => setPool({ ...pool, rules })}
                t={t}
              />
              {validRules(pool.rules) &&
                (sameGroup.length ? (
                  <details className="gacha-admin-details">
                    <summary>
                      {t('与另外 ', 'Shared pity · ')}
                      {sameGroup.length}
                      {t(' 个奖池共享保底进度', ' other pools')}
                    </summary>
                    <ul>
                      {sameGroup.map((p) => (
                        <li key={p.id}>{p.name}</li>
                      ))}
                    </ul>
                  </details>
                ) : (
                  <p className="nb-muted nb-small">
                    {t(
                      '暂时没有其他奖池使用这套规则。今后使用相同规则的限定奖池会共享保底进度。',
                      'No matching pools yet. Limited pools with identical rules will share pity progress.',
                    )}
                  </p>
                ))}
            </section>
            <section>
              <h3 tabIndex={-1} data-anchor="review">
                {t('核对本次改动', 'Review changes')}
              </h3>
              {stale ? (
                <Note
                  tone="warn"
                  action={
                    <Button onClick={() => fork(withTime)}>
                      {t('复制为新一期', 'Copy to a new period')}
                    </Button>
                  }
                >
                  {t(
                    '原配置已更新或删除。可以保留当前选卡和规则，另开一期。',
                    'This record changed or was removed. Keep the current cards and rules in a new period.',
                  )}
                </Note>
              ) : (
                lockConflict && (
                  <Note
                    tone="warn"
                    action={
                      <Button onClick={restore}>{t('恢复锁定项', 'Restore locked fields')}</Button>
                    }
                  >
                    {t(
                      '编辑期间已到开放时间。恢复锁定项后，仍可修改名称、封面、暂停状态和结束时间。',
                      'This period started during editing. Restore locked fields to continue editing the name, cover, pause and end time.',
                    )}
                  </Note>
                )
              )}
              <Preview pool={withTime} preset={!!preset} scheduled={scheduled} now={now} t={t} />
              {changes.length > 0 && <Changes changes={changes} t={t} />}
            </section>
          </fieldset>
        </div>
        <div className="gacha-admin-footer" tabIndex={-1} data-anchor="actions">
          {feedback}
          <div className="gacha-admin-line">
            {!invalid && (
              <span className="gacha-admin-current">{preset ? presetName : pool.name}</span>
            )}
            {invalid && (
              <Button size="sm" variant="link" disabled={busy} onClick={() => jump(invalid[0])}>
                {invalid[1]}
              </Button>
            )}
            <div className="gacha-admin-actions">
              {!preset && (
                <Button
                  disabled={busy || !available || !ready}
                  onClick={() =>
                    save({
                      kind: 'preset',
                      expected_revision: 0,
                      preset: {
                        id: 'gt_' + operationKey(),
                        name: pool.name,
                        revision: 0,
                        pool: {
                          ...withTime,
                          published: false,
                          paused: false,
                          starts_at: null,
                          ends_at: null,
                        },
                      },
                    })
                  }
                >
                  {t('另存为配置模板', 'Save as a template')}
                </Button>
              )}
              <Button variant="primary" type="submit" disabled={!canSave}>
                {preset
                  ? t('保存模板', 'Save template')
                  : reviewBeforeSaving
                    ? t('核对后保存', 'Review and save')
                    : t('保存草稿', 'Save draft')}
              </Button>
            </div>
          </div>
        </div>
      </form>
    </GachaDialog>
  );
}
