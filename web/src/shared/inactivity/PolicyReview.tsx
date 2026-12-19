import { useState } from 'react';
import { Button, FormActions } from '@shared/components/ui';
import {
  compareDrafts,
  editPolicy,
  type Choices,
  type PolicyDifference,
  type PolicyDraft,
  type PolicyField,
} from './policyDraft';
import type { Configuration } from './api';

function format(field: PolicyField, value: PolicyDifference['mine'], zh: boolean) {
  if (typeof value === 'boolean' || value === null)
    return value ? (zh ? '启用' : 'On') : zh ? '关闭' : 'Off';
  if (typeof value === 'object') {
    const amount = value.value || (zh ? '待填写' : 'not entered');
    const rate = value.mode === 'percent' ? amount + '%' : amount + (zh ? ' 积分' : ' credits');
    if (value.floor === undefined) return rate;
    const floor = value.floor || (zh ? '待填写' : 'not entered');
    return rate + (zh ? '，保留余额 ' : ' · floor ') + floor;
  }
  if (field === 'clock') return value || (zh ? '按到期时间' : 'When due');
  if (field === 'generalFloor' || field === 'gameFloor')
    return value ? value + (zh ? ' 积分' : ' credits') : zh ? '未填' : 'Not set';
  return value ? value + (zh ? ' 天' : ' days') : zh ? '未填' : 'Not set';
}

export function PolicyReview({
  base,
  draft,
  current,
  zh,
  onApply,
  onDiscard,
}: {
  base: Configuration;
  draft: PolicyDraft;
  current: Configuration;
  zh: boolean;
  onApply: (value: PolicyDraft) => void;
  onDiscard: () => void;
}) {
  const [choices, setChoices] = useState<Choices>({});
  const { differences, combined } = compareDrafts(
    editPolicy(base),
    draft,
    editPolicy(current),
    choices,
  );
  const labels: Record<PolicyField, string> = {
    enabled: zh ? '低活跃政策' : 'Inactivity policy',
    clock: zh ? '执行时刻' : 'Execution time',
    decay: zh ? '积分衰减' : 'Credit decay',
    days: zh ? '衰减前未活跃天数' : 'Inactive days before decay',
    interval: zh ? '执行周期' : 'Interval',
    general: zh ? '通用积分' : 'General credits',
    game: zh ? '游戏积分' : 'Game credits',
    generalFloor: zh ? '通用积分保留余额' : 'General credit floor',
    gameFloor: zh ? '游戏积分保留余额' : 'Game credit floor',
    protection: zh ? '保护性封禁' : 'Protective bans',
    banDays: zh ? '封禁前未活跃天数' : 'Inactive days before ban',
  };
  const incomplete = differences.some((row) => !row.choice);
  return (
    <section className="nb-stack policy-review" aria-labelledby="policy-review-title">
      <h3 id="policy-review-title">{zh ? '核对政策改动' : 'The saved policy has changed'}</h3>
      <p>
        {zh
          ? '草稿还在。下面列出和站点当前政策不同的设置。合并后先核对草稿，再决定是否保存。'
          : 'Your draft is intact. Compare it with the current settings below. Combining changes only updates your draft. Review it before saving.'}
      </p>
      {differences.map(({ field, mine, current: saved, conflict, choice }) => (
        <div key={field} className="policy-difference">
          <strong>{labels[field]}</strong>
          <dl>
            <div>
              <dt>{zh ? '站点当前' : 'Saved'}</dt>
              <dd>{format(field, saved, zh)}</dd>
            </div>
            <div>
              <dt>{zh ? '我的草稿' : 'My draft'}</dt>
              <dd>{format(field, mine, zh)}</dd>
            </div>
          </dl>
          {conflict ? (
            <div className="nb-actions" role="group" aria-label={labels[field]}>
              <span>
                {zh ? '两边都改过，保留哪一个？' : 'Both changed. Which should the draft keep?'}
              </span>
              {(['current', 'mine'] as const).map((option) => (
                <label key={option}>
                  <input
                    type="radio"
                    name={'resolve-' + field}
                    value={option}
                    checked={choice === option}
                    onChange={() => setChoices({ ...choices, [field]: option })}
                  />
                  {option === 'mine'
                    ? zh
                      ? '保留我的'
                      : 'Keep mine'
                    : zh
                      ? '采用当前'
                      : 'Use saved'}
                </label>
              ))}
            </div>
          ) : (
            <p className="nb-small">
              {choice === 'mine'
                ? zh
                  ? '合并时保留我的修改。'
                  : 'Keeps my edit.'
                : zh
                  ? '合并时采用站点当前设置。'
                  : 'Uses the new saved setting.'}
            </p>
          )}
        </div>
      ))}
      <FormActions>
        <Button disabled={incomplete} onClick={() => onApply(combined)}>
          {zh ? '合并到草稿' : 'Combine in draft'}
        </Button>
        <Button variant="ghost" onClick={onDiscard}>
          {zh ? '放弃草稿' : 'Discard draft'}
        </Button>
      </FormActions>
    </section>
  );
}
