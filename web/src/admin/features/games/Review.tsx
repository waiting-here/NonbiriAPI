import { type ReactNode } from 'react';
import { Button, Fold, Note } from '@shared/components/ui';
import { CreditNumber } from '@shared/components/CreditNumber';
import { formatCredits } from '../../../user/games/common/strict';
import { useGameAdminText } from './copy';
import './review.css';

export function Money({ value, unit }: { value: string; unit: string }) {
  return (
    <span className="admin-game-money">
      <CreditNumber value={formatCredits(value)} /> {unit}
    </span>
  );
}

export interface ReviewLine {
  path: string;
  label: string;
  before: ReactNode;
  after: ReactNode;
  latest: ReactNode;
  conflict: boolean;
}

export function Review({
  lines,
  stale,
  disabled,
  onMerge,
  open,
  onOpenChange,
}: {
  lines: ReviewLine[];
  stale: boolean;
  disabled: boolean;
  onMerge: (keepMine: boolean) => void;
  open: boolean;
  onOpenChange: (next: boolean) => void;
}) {
  const t = useGameAdminText();
  if (!lines.length) return null;
  const conflicts = lines.filter((line) => line.conflict).length;
  return (
    <div className="admin-game-review">
      {stale && (
        <Note tone="warn">
          {conflicts
            ? t(
                `其他管理员也改了其中 ${conflicts} 项。核对后选择采用哪一版，其余改动自动合并。合并只更新草稿。`,
                `${conflicts} settings also changed elsewhere. Choose which values to keep. Other edits are merged into your draft without saving.`,
              )
            : t(
                '已有新设置。可以把你的改动合到最新版，核对后再保存。',
                'Newer settings are available. Bring your edits into the latest version, then review and save.',
              )}
        </Note>
      )}
      <Fold
        title={t('核对改动', 'Review changes')}
        open={open || stale}
        onOpenChange={onOpenChange}
        meta={t(`${lines.length} 项`, String(lines.length))}
        plain
      >
        <ul>
          {lines.map((line) => (
            <li key={line.path}>
              <span className="admin-game-review__name">{line.label}</span>
              <span className="admin-game-review__pair">
                <span>
                  <span className="nb-sr">{t('原值', 'Before')} </span>
                  {line.before}
                </span>
                <span aria-hidden="true">→</span>
                <strong>
                  <span className="nb-sr">{t('草稿', 'Draft')} </span>
                  {line.after}
                </strong>
              </span>
              {line.conflict && (
                <span className="admin-game-review__conflict">
                  {t('当前设置 ', 'Live setting ')}
                  {line.latest}
                </span>
              )}
            </li>
          ))}
        </ul>
        {stale && (
          <div className="nb-actions">
            <Button variant="secondary" disabled={disabled} onClick={() => onMerge(false)}>
              {conflicts
                ? t('合并，冲突项用当前设置', 'Merge, use live values for conflicts')
                : t('合并到最新设置', 'Merge with latest settings')}
            </Button>
            {conflicts > 0 && (
              <Button variant="secondary" disabled={disabled} onClick={() => onMerge(true)}>
                {t('合并，冲突项用我的草稿', 'Merge, use my values for conflicts')}
              </Button>
            )}
          </div>
        )}
      </Fold>
    </div>
  );
}

export function SettingsSearch({
  label,
  placeholder,
  value,
  onChange,
}: {
  label: string;
  placeholder: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <label className="game-search">
      <span className="nb-sr">{label}</span>
      <input
        type="search"
        className="nb-input"
        placeholder={placeholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.preventDefault();
        }}
      />
    </label>
  );
}
