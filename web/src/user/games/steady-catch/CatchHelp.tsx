import { useState } from 'react';
import { CatchDialog } from './CatchDialogs';
import { useCatchText } from './copy';

export function CatchHelp({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useCatchText();
  const [page, setPage] = useState(0);
  const titles = [
    t('怎么玩', 'How to play'),
    t('卡片和道具', 'Cards and power-ups'),
    t('门票和奖励', 'Entry and rewards'),
  ];
  const pages = [
    [
      t(
        '把接物垫移到卡片正下方，在虚线处接住它。',
        'Slide the pad under a card to catch it at the dotted line.',
      ),
      t(
        '电脑用鼠标、← → 或 A D 移动，空格开护场。',
        'Move with the mouse, ← → or A/D. Press Space for a shield.',
      ),
      t(
        '手机按住场内左右滑动，也可以长按方向按钮。',
        'On mobile, drag on the field or hold a direction button.',
      ),
      t(
        '按 P 或 Esc 暂停。倒计时中按下也只会暂停，仍是这局。',
        'Press P or Esc to pause, even during the countdown. You keep the same game.',
      ),
      t(
        '撑完 90 秒，至少剩 1 点耐心、拿到 600 分就过关。',
        'Last 90 seconds with at least 1 health and 600 points.',
      ),
      t(
        '那些耳熟的中文八股，接住后能在梗图鉴里翻看。',
        'The cards carry Chinese memes. Find your catches in the phrase catalog.',
      ),
    ],
    [
      t(
        '白卡 10 分，金卡 20 分。每连接 5 句涨一次倍率，最高 ×3。',
        'White cards give 10 points and gold cards give 20. Every five catches increase the multiplier, up to ×3.',
      ),
      t(
        '躲开红卡！受伤或漏接中断连击，漏接不扣耐心。',
        'Avoid red cards! Damage and misses break combos. Misses cost no health.',
      ),
      t('上下文护盾挡住错误卡，持续 7 秒。', 'Context shield blocks hazards for seven seconds.'),
      t(
        '低温采样让卡片慢下来，注意力磁铁帮你吸卡，都持续 7 秒。',
        'Low temperature slows cards. The magnet draws them in. Both last seven seconds.',
      ),
      t(
        'Token 翻倍让得分翻倍 7 秒。重新生成补 1 点耐心，最多 5 点。',
        'Double Tokens doubles your score gains for 7 seconds. Regenerate restores 1 health, up to 5.',
      ),
      t(
        '接够 10 句就能开护场。等红卡挤过来，点护场或按空格，挡 4 秒。',
        'Ten catches charge your shield. When red cards crowd in, tap it or press Space for 4 seconds of cover.',
      ),
    ],
    [
      t(
        '门票先扣游戏积分，不足时补通用积分。',
        'Entry uses game credits first, then general credits.',
      ),
      t(
        '只有首次通关有机会拿游戏积分，金额看开局前的提示。局内分数不能换积分。',
        'Only your first clear can earn game credits. Check the reward before starting. Scores can’t be exchanged for credits.',
      ),
      t(
        '正常结束或放弃不退票，系统中止原路退票。',
        'Completion and abandonment do not refund entry. System cancellation does.',
      ),
      t(
        '切换窗口自动暂停，暂停或离线不推进游戏。',
        'Switching windows pauses play. Pausing or going offline stops the game clock.',
      ),
      t(
        '从开局起保留 30 分钟，暂停和离线也占这段时间。',
        'A game expires 30 minutes after you start, even while paused or offline.',
      ),
    ],
  ];
  return (
    <CatchDialog
      open={open}
      onClose={onClose}
      title={t('怎么稳稳接住', 'How to catch steadily')}
      className="help-dialog"
    >
      <section className="help-page" aria-label={titles[page]}>
        <h3>{titles[page]}</h3>
        <ul>
          {pages[page].map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </section>
      <nav className="help-pages" aria-label={t('说明分页', 'Help pages')}>
        {titles.map((title, index) => (
          <button
            key={title}
            className="icon-button"
            aria-label={title}
            aria-current={page === index ? 'page' : undefined}
            onClick={() => setPage(index)}
          >
            <span aria-hidden="true" />
          </button>
        ))}
      </nav>
    </CatchDialog>
  );
}
