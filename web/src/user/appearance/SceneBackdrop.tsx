import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { MomentBackdrop } from './MomentBackdrop';
import { SpecialBackdrop } from './SpecialBackdrop';
import {
  isLunarTheme,
  isSpecialTheme,
  lunarMoment,
  type LunarTheme,
} from '../activities/gacha/special-scenes';
import { artSourceSet, highResolutionArt } from '../activities/gacha/art-resolution';
import { portraits, wallpaperCrop, type WallpaperTheme } from './wallpaper-animation';
import { useBackgroundPlayback } from './playback-context';
import { startBackground } from './start-background';
import { useStageDimensions } from './stage-size';
import { defaultMoment, momentByKey, type MomentArtwork } from './moments';

const LunarBackdrop = lazy(() => import('./LunarBackdrop'));

const colorMode = (): WallpaperTheme =>
  document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';

export function AppearanceBackdrop({ selected, moment }: { selected: string; moment?: string }) {
  if (selected !== 'heart-moment') return <Wallpaper key={selected} selected={selected} />;
  const artwork = momentByKey.get(moment ?? '') ?? defaultMoment;
  const lunar = lunarMoment(artwork.key);
  if (!lunar) return <MomentBackdrop key={artwork.key} moment={artwork.key} />;
  return (
    <Suspense fallback={null}>
      <LunarMoment key={artwork.key} {...lunar} moment={artwork} />
    </Suspense>
  );
}

function useColorMode() {
  const [theme, setTheme] = useState(colorMode);
  useEffect(() => {
    const observer = new MutationObserver(() => setTheme(colorMode()));
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    return () => observer.disconnect();
  }, []);
  return theme;
}

function LunarMoment(props: {
  theme: LunarTheme;
  variant: 'moment' | 'cover' | 'illustration';
  moment: MomentArtwork;
}) {
  const dark = useColorMode() === 'dark';
  return <LunarBackdrop {...props} dark={dark} />;
}

function Wallpaper({ selected }: { selected: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const { playback, animated } = useBackgroundPlayback();
  const theme = useColorMode();
  const { layout, rendered: size } = useStageDimensions();
  const high = playback.highest || Math.max(...size) * (window.devicePixelRatio || 1) >= 1920;
  useEffect(() => {
    const surface = canvas.current;
    if (!surface || !animated || (selected !== 'celestial' && selected !== 'wandering')) return;
    return startBackground(surface, playback, async (signal) => {
      const { renderWallpaper } = await import('./wallpaper-motion');
      return renderWallpaper(
        surface,
        selected,
        theme,
        signal,
        high ? 'high' : 'standard',
        playback,
      );
    });
  }, [selected, theme, high, playback, animated]);
  if (isLunarTheme(selected))
    return (
      <Suspense fallback={null}>
        <LunarBackdrop theme={selected} variant="appearance" dark={theme === 'dark'} />
      </Suspense>
    );
  if (isSpecialTheme(selected))
    return (
      <SpecialBackdrop theme={selected} dark={theme === 'dark'} high={high} stageSize={layout} />
    );
  if (selected !== 'celestial' && selected !== 'wandering') return null;
  const src = '/assets/gacha/appearances/' + selected + '-' + theme + '.webp?v=7';
  return (
    <>
      <img
        className="nb-appearance-still"
        style={{
          objectPosition: wallpaperCrop(size[0], size[1], portraits[selected][theme])
            .objectPosition,
        }}
        alt=""
        src={playback.highest ? highResolutionArt(src) : src}
        srcSet={playback.highest ? undefined : artSourceSet(src)}
        sizes={Math.max(size[0], (size[1] * 16) / 9) + 'px'}
      />
      <canvas
        key={playback.sceneKey}
        ref={canvas}
        className="nb-appearance-backdrop"
        aria-hidden="true"
        data-ready="false"
      />
    </>
  );
}
