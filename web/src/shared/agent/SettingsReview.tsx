import { useTranslation } from 'react-i18next';
import { Button, Note } from '@shared/components/ui';
import { MemoryDiff } from './AgentParts';
import type { SettingChange, SettingChoice } from './settingsRevision';

export function SettingsReview({
  changes,
  label,
  choose,
}: {
  changes: readonly SettingChange[];
  label: (id: string) => string;
  choose: (choice: SettingChoice) => void;
}) {
  const { t } = useTranslation();
  if (!changes.length) return null;
  const format = (id: string, value: unknown) => {
    if (value === undefined || value === null || value === '') return t('common.keyLimits.blank');
    if (id === 'mode') return t('common.agent.modes.' + String(value));
    if (typeof value === 'string') return value;
    return JSON.stringify(value, null, 2);
  };
  return (
    <Note tone="warn">
      <div className="nb-stack">
        <p>{t('common.keyLimits.chooseHelp')}</p>
        {changes.map(({ id, mine, saved, keyEdited }) => {
          const left = format(id, saved),
            right = format(id, mine);
          return (
            <div
              role="group"
              aria-label={label(id)}
              className="nb-stack nb-stack--sm agent-revision"
              key={id}
            >
              <strong>{label(id)}</strong>
              {left !== right &&
                (Math.max(left.length, right.length) > 140 ||
                left.includes('\n') ||
                right.includes('\n') ? (
                  <>
                    <span>{t('common.agent.compareSettings')}</span>
                    <MemoryDiff before={left} after={right} />
                  </>
                ) : (
                  <>
                    <div>
                      {t('common.keyLimits.latest')} · <span>{left}</span>
                    </div>
                    <div>
                      {t('common.keyLimits.mine')} · <span>{right}</span>
                    </div>
                  </>
                ))}
              {keyEdited && <p>{t('common.agent.reviewEditedKey')}</p>}
              <div className="nb-actions">
                <Button type="button" size="sm" onClick={() => choose({ id, useSaved: true })}>
                  {t('common.keyLimits.useSaved')}
                </Button>
                <Button type="button" size="sm" onClick={() => choose({ id, useSaved: false })}>
                  {t('common.keyLimits.keepMine')}
                </Button>
              </div>
            </div>
          );
        })}
      </div>
    </Note>
  );
}
