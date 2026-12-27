import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { lunarCards, type LunarTheme } from '../activities/gacha/special-scenes';
import { nightRooms } from '../activities/gacha/lunar/lighting';
import { lunarLayers, lunarRig } from '../activities/gacha/lunar/assets';
import { boxIn, lunarLayout, type Box } from '../activities/gacha/lunar/layout';
import { highResolutionArt } from '../activities/gacha/art-resolution';
import type { MomentArtwork } from './moments';
import { momentHue } from './artwork-hue';
import { startBackground } from './start-background';
import { useStageDimensions } from './stage-size';
import { useBackgroundPlayback } from './playback-context';
import './lunar.css';

type Props = {
  theme: LunarTheme;
  variant: 'moment' | 'cover' | 'illustration' | 'appearance';
  moment?: MomentArtwork;
  dark?: boolean;
};

function presentation(height: number) {
  if (document.documentElement.dataset.backgroundView === 'true') return 'viewer';
  return height < window.innerHeight * 0.55 ? 'band' : 'workspace';
}

export default function LunarBackdrop({ theme, variant, moment, dark = false }: Props) {
  const {
    layout: [width, height],
    rendered,
  } = useStageDimensions();
  const { playback, animated } = useBackgroundPlayback();
  const clock = useRef({ seconds: 0 });
  const canvas = useRef<HTMLCanvasElement>(null);
  const rig = lunarRig(theme);
  const high = playback.highest || Math.max(...rendered) * (window.devicePixelRatio || 1) >= 1920;
  const layout = lunarLayout(rig, width, height, variant, presentation(rendered[1]));
  const layers = lunarLayers(theme, rig, { dark });
  const [missing, setMissing] = useState('');
  const identity = playback.sceneKey + '/' + dark + '/' + high;
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (moment) root.style.setProperty('--nb-moment-hue', momentHue(moment) + 'deg');
    root.style.setProperty('--nb-portrait-reserve', layout.reserve + 'px');
    return () => {
      root.style.removeProperty('--nb-portrait-reserve');
      if (moment) root.style.removeProperty('--nb-moment-hue');
    };
  }, [moment, layout.reserve]);
  useEffect(() => {
    const surface = canvas.current;
    if (!surface || !animated) return;
    return startBackground(surface, playback, async (signal) => {
      const { renderLunar } = await import('../activities/gacha/lunar/renderer');
      return renderLunar(surface, theme, {
        variant,
        dark,
        playback,
        highResolution: high,
        ambient: true,
        signal,
        playhead: clock.current,
        presentation: () => presentation(surface.getBoundingClientRect().height),
      });
    });
  }, [animated, theme, variant, dark, high, playback]);

  const art = (name: string, path: string, box: Box, cls = '') => {
    let maskImage;
    if (rig.waterline && (name === 'hero' || name === 'prow-bell')) {
      const line = (rig.waterline * layout.actor.height) / rig.actor[1] - box.top;
      maskImage = 'linear-gradient(black ' + (line - 3) + 'px, transparent ' + (line + 4) + 'px)';
    }
    return (
      <img
        key={name}
        data-layer={name}
        className={cls}
        src={path}
        srcSet={high ? highResolutionArt(path) : undefined}
        style={{
          ...box,
          maskImage,
          position: 'absolute',
          maxWidth: 'none',
          maxHeight: 'none',
          objectFit: 'fill',
        }}
        alt=""
        onError={() => setMissing(identity)}
      />
    );
  };
  const fallback = '/assets/gacha/groups/' + lunarCards[theme].split('-')[0] + '.webp';
  return (
    <div
      className={'nb-lunar' + (moment ? ' nb-moment-backdrop' : '')}
      data-moment={moment?.key}
      data-viewport="true"
      data-theme-name={theme}
    >
      {missing === identity ? (
        <img className="nb-lunar__fallback" src={fallback} alt="" />
      ) : (
        <>
          {art(
            'scene',
            layers[0].path,
            layout.scene,
            moment ? 'nb-moment-backdrop__scene' : 'nb-appearance-still',
          )}
          {layers
            .filter((layer) => layer.space === 'scene')
            .map((layer) =>
              art(layer.name, layer.path, boxIn(layer.rect, layout.scene, rig.plate)),
            )}
          <div
            className={'nb-lunar__actor' + (moment ? ' nb-moment-character' : '')}
            data-expanded="true"
            style={{
              ...layout.actor,
              filter: dark && nightRooms[theme] ? 'brightness(.81)' : undefined,
            }}
          >
            {layers
              .filter(
                (layer) =>
                  layer.space !== 'scene' &&
                  !layer.effect &&
                  layer.name !== 'scene' &&
                  layer.name !== 'closed',
              )
              .map((layer) =>
                art(
                  layer.name,
                  layer.path,
                  boxIn(layer.rect, { ...layout.actor, left: 0, top: 0 }, rig.actor),
                  moment ? 'nb-moment-character__' + layer.name : '',
                ),
              )}
          </div>
        </>
      )}
      <canvas
        key={playback.sceneKey}
        ref={canvas}
        className="nb-appearance-backdrop"
        data-ready="false"
        aria-hidden="true"
      />
    </div>
  );
}
