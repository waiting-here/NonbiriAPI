import { FeeFields } from './FeeFields';
import { Field, Fields, Fold, FormActions } from '@shared/components/ui';
import { NumberEntry } from '@shared/components/ui/NumberEntry';
import type { BlackjackConfig } from '@shared/games/blackjack';
import { useGameAdminText } from './copy';

export function BlackjackConfiguration({
  value,
  disabled,
  onChange,
}: {
  readonly value: BlackjackConfig;
  readonly disabled: boolean;
  readonly onChange: (value: BlackjackConfig) => void;
}) {
  const t = useGameAdminText();
  return (
    <div className="nb-stack">
      <Fold plain title={t('时间与关闭规则', 'Timing and closure rules')}>
        {t(
          '每桌 9 席。每局 30 秒，落座 5 秒、决策 20 秒、展示结果 5 秒。提前结束只会多展示一会儿。已入队的玩家沿用原投入与抽成。关闭后，候补和未发牌的玩家原路退款，已发牌的按原规则结算。',
          'Nine seats, every 30 seconds: 5 for seating, 20 for decisions and 5 for results. Early finishes extend the display without starting the next round early. Queued entries keep their stake and fees. Closing refunds waiters and undealt seats; dealt tables settle normally.',
        )}
      </Fold>
      <fieldset className="nb-fieldset" disabled={disabled}>
        <legend>{t('投入金额', 'Stake amounts')}</legend>
        <Fields>
          {(['min_stake', 'max_stake', 'stake_step', 'default_stake'] as const).map((field) => (
            <Field
              size="short"
              key={field}
              label={
                {
                  min_stake: t('最小基础投入', 'Minimum base stake'),
                  max_stake: t('最大基础投入', 'Maximum base stake'),
                  stake_step: t('投入步长', 'Stake step'),
                  default_stake: t('默认基础投入', 'Default base stake'),
                }[field]
              }
            >
              {(props) => (
                <NumberEntry
                  {...props}
                  unit={t('积分', 'credits')}
                  type="text"
                  inputMode="decimal"
                  name={'blackjack.' + field}
                  value={value[field]}
                  disabled={disabled}
                  onChange={(e) => onChange({ ...value, [field]: e.target.value })}
                />
              )}
            </Field>
          ))}
        </Fields>
      </fieldset>
      <fieldset className="nb-fieldset" disabled={disabled}>
        <FeeFields
          prefix="blackjack.rake_bp"
          rates={value.rake_bp}
          onChange={(rake_bp) => onChange({ ...value, rake_bp })}
        />
      </fieldset>
      <fieldset className="nb-fieldset" disabled={disabled}>
        <legend>{t('快捷投入金额（0–8个）', 'Quick stake amounts (0–8)')}</legend>
        <p>
          {t(
            '按钮只填金额，玩家仍需点击加入队列。保存时按金额从小到大排列。移除所有金额即可隐藏快捷按钮。',
            'Buttons select an amount; players still choose Join queue. Amounts are sorted on save. Update any invalid amounts when changing limits or the step.',
          )}
        </p>
        <Fields className="blackjack-amounts">
          {value.quick_stakes.map((amount, index) => (
            <div key={index} className="blackjack-quick-stake">
              <Field size="short" label={`${t('快捷金额', 'Quick amount')} ${index + 1}`}>
                {(props) => (
                  <NumberEntry
                    {...props}
                    unit={t('积分', 'credits')}
                    type="text"
                    inputMode="decimal"
                    name={'blackjack.quick_stakes.' + index}
                    value={amount}
                    onChange={(e) =>
                      onChange({
                        ...value,
                        quick_stakes: value.quick_stakes.map((v, i) =>
                          i === index ? e.target.value : v,
                        ),
                      })
                    }
                  />
                )}
              </Field>
              <button
                type="button"
                className="nb-btn nb-btn--secondary"
                aria-label={`${t('移除快捷金额', 'Remove quick amount')} ${index + 1}`}
                onClick={() =>
                  onChange({
                    ...value,
                    quick_stakes: value.quick_stakes.filter((_, i) => i !== index),
                  })
                }
              >
                {t('移除', 'Remove')}
              </button>
            </div>
          ))}
        </Fields>
        <FormActions>
          <button
            type="button"
            className="nb-btn nb-btn--secondary"
            disabled={disabled || value.quick_stakes.length >= 8}
            onClick={() => onChange({ ...value, quick_stakes: [...value.quick_stakes, ''] })}
          >
            {t('添加快捷金额', 'Add quick amount')}
          </button>
        </FormActions>
      </fieldset>
      <p className="table-note">
        {t(
          '每手按应返总额抽成。正常结算时，平局返还和本金也以通用积分发放。因服务器重启而取消的对局原路退款。',
          'Fees apply to each hand’s gross return. Normal returns are all general credits, including pushes and principal. Restart cancellations refund the original payment assets.',
        )}
      </p>
    </div>
  );
}
