import { FeeFields } from './FeeFields';
import { Field, Note, Toggle } from '@shared/components/ui';
import { NumberEntry } from '@shared/components/ui/NumberEntry';
import { modeLabel, modesFor, useGameAdminText, type GameID } from './copy';
import { type DuelGameConfig } from './config';

export function DuelConfiguration({
  game,
  value,
  disabled,
  onChange,
}: {
  game: GameID;
  value: DuelGameConfig;
  disabled: boolean;
  onChange: (value: DuelGameConfig) => void;
}) {
  const text = useGameAdminText();
  return (
    <>
      <Note>
        {text(
          '已入队的玩家和进行中的对局沿用原票价与抽成。关闭后，仍在排队的玩家收到原路退款。',
          'Queued and active matches keep their entry terms. Closing refunds queued entries to their original wallets.',
        )}
      </Note>
      {modesFor(game).map((mode) => {
        const current = value.modes[mode];
        const update = (patch: Partial<typeof current>) =>
          onChange({ ...value, modes: { ...value.modes, [mode]: { ...current, ...patch } } });
        return (
          <fieldset className="nb-fieldset admin-game-mode" key={mode} disabled={disabled}>
            <legend>{modeLabel(mode, text)}</legend>
            <Toggle
              label={text('开放', 'Enable ') + modeLabel(mode, text)}
              checked={current.enabled}
              disabled={disabled}
              onChange={(enabled) => update({ enabled })}
            />
            <Field size="short" label={text('每人票价', 'Entry per player')}>
              {(props) => (
                <NumberEntry
                  {...props}
                  unit={text('积分', 'credits')}
                  type="text"
                  inputMode="decimal"
                  name={game + '.' + mode + '.ticket'}
                  value={current.ticket}
                  onChange={(event) => update({ ticket: event.target.value })}
                />
              )}
            </Field>
            <FeeFields
              prefix={game + '.' + mode + '.rake_bp'}
              rates={current.rake_bp}
              onChange={(rake_bp) => update({ rake_bp })}
            />
          </fieldset>
        );
      })}
    </>
  );
}
