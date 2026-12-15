import { useWhaleText, whaleNameProblem } from '../copy';
import { type CSSProperties, useState } from 'react';
import { Dices, Sparkles } from './Icons';
import { soundEngine } from '../audio/soundEngine';
import {
  DEFAULT_WHALE_NAME,
  WHALE_LORE_PROFILE,
  getSceneAssetUrl,
  getSpriteUrl,
  pickRandomCuteWhaleName,
} from '../game/catalog';
import { NoticeHeading } from './UiMotifs';

const cabinBackgrounds = {
  '--cabin-wide': `url("${getSceneAssetUrl('backgrounds/cabin-desktop.webp')}")`,
  '--cabin-narrow': `url("${getSceneAssetUrl('backgrounds/cabin-mobile.webp')}")`,
} as CSSProperties;

interface WhaleNamingModalProps {
  initialName?: string;
  busy: boolean;
  onConfirmName: (name: string, open: boolean) => void;
  onEdit?: () => void;
  saved?: { name: string; open: boolean; keep: (open: boolean) => void };
  failure?: string;
}

export function WhaleNamingModal({
  initialName = DEFAULT_WHALE_NAME,
  onConfirmName,
  onEdit,
  saved,
  failure,
  busy,
}: WhaleNamingModalProps) {
  const t = useWhaleText();
  const [name, setName] = useState(initialName || DEFAULT_WHALE_NAME);
  const [open, setOpen] = useState(true);
  const [diceSpin, setDiceSpin] = useState(0);
  const problem = whaleNameProblem(name, t);
  const nickname = name.trim() || DEFAULT_WHALE_NAME;

  const handleRollCuteName = () => {
    soundEngine.play('ui_click');
    onEdit?.();
    setDiceSpin((n) => n + 1);
    setName(pickRandomCuteWhaleName(name));
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || problem || saved) return;
    onConfirmName(nickname, open);
  };

  return (
    <div className="whale-adoption" style={cabinBackgrounds}>
      <form
        className="modal-panel"
        aria-labelledby="whale-naming-title"
        onChange={onEdit}
        onSubmit={handleSubmit}
      >
        <NoticeHeading
          id="whale-naming-title"
          title={
            saved
              ? t('小鲸已经到家了', 'Your whale is already home')
              : t('为鲸鱼娘取个名字', 'Name your whale')
          }
        />

        <div className="wh-adopt-intro">
          {saved ? (
            <div role="status">
              {t(`已领养「${saved.name}」。`, `You’ve adopted “${saved.name}”. `)}
              {saved.open
                ? t('小筑已开放。', 'Your haven is open. ')
                : t('小筑已关门。', 'Your haven is closed. ')}
              {t('改名不会改变串门设置。', 'Renaming leaves visit settings unchanged.')}
            </div>
          ) : (
            <div className="modal-hero-box">
              <img
                src={getSpriteUrl('cheerful')}
                alt={t('鲸鱼娘', 'Whale character')}
                className="modal-hero-box__img"
              />
              <div style={{ fontSize: '0.82rem', lineHeight: 1.5, minWidth: 0 }}>
                <div style={{ fontWeight: 700, marginBottom: '0.25rem' }}>
                  「你好呀人类！以后你就是我的长期饲养员啦～」
                </div>
                <div style={{ color: 'var(--nb-color-text-muted)', fontSize: '0.78rem' }}>
                  {t(
                    '她爱吃热米饭和 Token 口粮，也爱趴着摸鱼。领养后，点左上角的状态卡就能改名。',
                    'She likes hot rice, token treats and naps. Tap the top-left status card to rename her.',
                  )}
                </div>
              </div>
            </div>
          )}
          <div
            style={{
              fontSize: '0.73rem',
              color: 'var(--nb-color-text-subtle)',
              borderTop: '1px solid var(--nb-color-border)',
              paddingTop: '0.55rem',
              lineHeight: 1.45,
            }}
          >
            {WHALE_LORE_PROFILE.credits}
          </div>
        </div>
        <div className="wh-adopt-choices">
          <div className="wh-adopt-name">
            <div className="wh-adopt-controls">
              <label
                htmlFor="whale-init-name"
                style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--nb-color-text)' }}
              >
                {t('昵称（最多 10 个字）', 'Nickname (up to 10 characters)')}
              </label>
              <button
                type="button"
                className="nb-btn"
                style={{
                  flexShrink: 0,
                  paddingInline: '0.78rem',
                  gap: '0.35rem',
                  whiteSpace: 'nowrap',
                }}
                disabled={busy}
                onClick={handleRollCuteName}
                title={t('随机摇一个软萌可爱的名字', 'Choose a random name')}
              >
                <Dices
                  size={16}
                  style={{
                    transition: 'transform 0.28s cubic-bezier(0.34, 1.56, 0.64, 1)',
                    transform: `rotate(${diceSpin * 180}deg)`,
                  }}
                />
                {t('随机取名', 'Random name')}
              </button>
            </div>
            <input
              id="whale-init-name"
              className="kit-input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={DEFAULT_WHALE_NAME}
              disabled={busy}
              aria-invalid={!!problem}
              aria-describedby={problem ? 'whale-init-name-error' : undefined}
              autoComplete="off"
            />
            {problem && (
              <small id="whale-init-name-error" className="wh-name-error" role="alert">
                {problem}
              </small>
            )}
          </div>

          {failure && (
            <small className="wh-name-error" role="alert">
              {failure}
            </small>
          )}
          {saved ? (
            <>
              {saved.open !== open && (
                <small>
                  {open
                    ? t(
                        '你在这里选了开放。选好名字后，请在「串门」确认是否开门。',
                        'You chose to open your haven here. After choosing a name, review this in Visits.',
                      )
                    : t(
                        '你在这里选了关门。选好名字后，请在「串门」确认是否关门。',
                        'You chose to close your haven here. After choosing a name, review this in Visits.',
                      )}
                </small>
              )}
              <div className="notice-actions">
                <button
                  disabled={busy}
                  type="button"
                  className="nb-btn"
                  onClick={() => saved.keep(open)}
                >
                  {t('保留现名', 'Keep current')}
                </button>
                <button
                  disabled={busy || !!problem || !name.trim() || saved.name === nickname}
                  type="button"
                  className="nb-btn nb-btn--primary"
                  onClick={() => onConfirmName(nickname, open)}
                >
                  {t('使用我的名字', 'Use my draft')}
                </button>
              </div>
            </>
          ) : (
            <>
              <label className="wh-choice">
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={open}
                  onChange={(event) => setOpen(event.target.checked)}
                />{' '}
                {t('开放小筑，允许互相串门', 'Open my haven for mutual visits')}
              </label>
              <small>
                {t(
                  '领养后可在「串门」设置自动蹭饭或关门。',
                  'After adoption, use Visits to set up automatic meal visits or close your door.',
                )}
              </small>
              <div className="notice-actions">
                <button
                  disabled={busy || !!problem}
                  type="submit"
                  className="nb-btn nb-btn--primary"
                >
                  <Sparkles size={15} />
                  <span>
                    {problem
                      ? t('领养回家', 'Adopt')
                      : t(`确认叫「${nickname}」，领养回家`, `Adopt ${nickname}`)}
                  </span>
                </button>
              </div>
            </>
          )}
        </div>
      </form>
    </div>
  );
}
