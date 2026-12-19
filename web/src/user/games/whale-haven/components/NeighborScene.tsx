import type { CSSProperties } from 'react';
import type { NeighborHouse } from '../api';
import { formatBowlGrams, useWhaleText } from '../copy';
import { FEED_CATALOG } from '../game/catalog';
import type { GameSnapshot } from '../game/types';
import { WhalePetActor } from '../pet/WhalePetActor';
import { WhaleRigActor } from '../rig/WhaleRigActor';

interface NeighborSceneProps {
  visit: NeighborHouse;
  whale: GameSnapshot['whale'];
  workingAway: boolean;
  awayDetail: string | false;
  bowlImage: string;
  stageWidth: number;
  hostWidth: number;
  guestWidth: number;
  rigReloadToken: number;
  showBonesDebug: boolean;
}

export function NeighborScene({
  visit: { house: host, guests },
  whale,
  workingAway,
  awayDetail,
  bowlImage,
  stageWidth,
  hostWidth,
  guestWidth,
  rigReloadToken,
  showBonesDebug,
}: NeighborSceneProps) {
  const t = useWhaleText();
  const renderMode = whale.renderMode ?? 'pet';
  const mine = guests.find((guest) => guest.mine);
  const eating = host.troughGrams > 0;
  const expression = host.whaleSatiety < 30 ? 'teary' : eating ? 'cheerful' : 'calm';
  // Reserve space for names and the bowl in normal flow. Fit the art to the same
  // row, leaving the captions free to wrap at larger text sizes.
  const total = (host.whaleAtHome ? hostWidth : 0) + guestWidth * guests.length;
  const scale = total ? Math.min(1, Math.max(0, stageWidth - 32) / total) : 1;
  const resident = Math.max(60, Math.floor(hostWidth * scale));
  const visitor = Math.max(60, Math.floor(guestWidth * scale));
  const actorStyle = (width: number) => ({ '--visit-width': width + 'px' }) as CSSProperties;
  return (
    <div className="visit-room">
      <div className="visit-lines">
        {host.whaleAtHome ? (
          <div className="whale-speech">
            <span className="whale-speech__speaker">{host.whaleName}</span>
            {mine?.stage === 'working'
              ? t(`「${whale.name}」正在我家帮工！`, `${whale.name} is helping in my haven!`)
              : mine
                ? `欢迎「${whale.name}」来我家一起吃${FEED_CATALOG[host.troughFeedType].name}呀～`
                : eating
                  ? `我是「${host.whaleName}」，我家饭盆还有 ${formatBowlGrams(host.troughGrams)} 口粮哦！`
                  : `呜……我是「${host.whaleName}」，我家主人也忘记添饭了……`}
          </div>
        ) : (
          <div className="away-sign">
            <div style={{ fontSize: '1.06rem', fontWeight: 700, marginBottom: '0.3rem' }}>
              {t(`「${host.whaleName}」出门了`, `${host.whaleName} is away`)}
            </div>
            <div style={{ fontSize: '0.82rem', opacity: 0.88 }}>
              {t('屋主鲸暂时不在家。', 'The resident whale is away from home.')}
            </div>
          </div>
        )}
        {mine && (
          <div className="whale-speech whale-speech--guest">
            <span className="whale-speech__speaker">{t('我的小鲸', 'My whale')}</span>
            {whale.location.kind === 'visiting' &&
            whale.location.neighborId === host.id &&
            (mine.stage === 'working') === workingAway
              ? awayDetail
              : mine.whaleName}
          </div>
        )}
      </div>
      <div className="visit-party">
        {host.whaleAtHome && (
          <figure className="visit-actor" style={actorStyle(resident)}>
            <div
              className={
                renderMode === 'sprite'
                  ? `whale-sprite-wrap ${eating ? 'is-eating' : ''}`
                  : 'whale-rig-stage-wrap'
              }
            >
              {renderMode === 'pet' ? (
                <WhalePetActor
                  alt={host.whaleName}
                  outfit={host.whaleOutfit ?? 'maid_classic'}
                  expression={expression}
                  activity={eating ? 'eating' : 'idle'}
                  lookTrackingEnabled
                  reloadToken={rigReloadToken}
                  displayWidth={resident - 10}
                />
              ) : (
                <WhaleRigActor
                  alt={host.whaleName}
                  outfit={host.whaleOutfit ?? 'maid_classic'}
                  expression={expression}
                  renderMode={renderMode}
                  activity={eating ? 'eating' : 'idle'}
                  showBonesDebug={showBonesDebug}
                  reloadToken={rigReloadToken}
                  displayWidth={resident - 10}
                />
              )}
            </div>
            <figcaption className="guest-tag guest-tag--host">
              {t('屋主鲸 ·', 'Host ·')} {host.whaleName}
            </figcaption>
          </figure>
        )}
        <div className="observed-guests" role="group" aria-label={t('来访客鲸', 'Visiting whales')}>
          {guests.map((guest, slot) => {
            const working = guest.stage === 'working';
            return (
              <figure
                key={`${slot}-${guest.whaleName}`}
                className="visit-actor"
                style={actorStyle(visitor)}
              >
                <div
                  className={
                    renderMode === 'sprite' ? 'whale-sprite-wrap is-eating' : 'whale-rig-stage-wrap'
                  }
                >
                  {renderMode === 'pet' ? (
                    <WhalePetActor
                      alt={guest.whaleName}
                      outfit={guest.whaleOutfit}
                      expression="cheerful"
                      isWorkerUniform={working}
                      activity="eating"
                      alwaysEatingWhenActive
                      lookTrackingEnabled={false}
                      reloadToken={rigReloadToken}
                      displayWidth={visitor - 8}
                    />
                  ) : (
                    <WhaleRigActor
                      alt={guest.whaleName}
                      outfit={guest.whaleOutfit}
                      expression="cheerful"
                      renderMode={renderMode}
                      activity="eating"
                      heldProp="silver_fish"
                      showBonesDebug={showBonesDebug}
                      reloadToken={rigReloadToken}
                      displayWidth={visitor - 8}
                    />
                  )}
                </div>
                <figcaption className={`guest-tag${working ? ' guest-tag--worker' : ''}`}>
                  {guest.whaleName} ·{' '}
                  <span>
                    {working ? t('正在帮工', 'Working') : t('串门用餐', 'Visiting for a meal')}
                  </span>
                </figcaption>
              </figure>
            );
          })}
        </div>
      </div>
      <div
        className="diegetic-prop diegetic-prop--right"
        aria-label={t('邻家青花鲸鱼饭碗', 'Host’s bowl')}
      >
        <div className="diegetic-prop__badge">
          <span>{eating ? '🍚' : '🥣'}</span>
          <strong>{formatBowlGrams(host.troughGrams)}</strong>
          <span className="diegetic-prop__sub">
            {eating ? t('余粮充足', 'Food left') : t('已吃空', 'Empty')}
          </span>
        </div>
        <img
          src={bowlImage}
          alt={t('邻家白米饭碗', 'Host’s rice bowl')}
          className="diegetic-prop__img"
          draggable={false}
        />
      </div>
    </div>
  );
}
