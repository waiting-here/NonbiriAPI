import { useStageSize } from './stage-size';
import { useBackgroundSources } from './sources';
import { heartThiefStance } from '../activities/gacha/romance/heart-thief-stance';
import {
  romanceAppearancePlacement,
  romanceBackdropPlacement,
  type RomanceTheme,
} from '../activities/gacha/romance/layout';

export function RomanceStill({ theme, dark }: { theme: RomanceTheme; dark: boolean }) {
  const size = useStageSize();
  const artSourceSet = useBackgroundSources();
  const mode = dark ? 'dark' : 'light';
  const id = theme === 'elopement' ? 'p-claude' : 'q-glm';
  const src = `/assets/gacha/appearances/${theme}-${mode}.webp`;
  const hero = `/assets/gacha/motion/${id}/appearance-hero-${mode}.webp`;
  const box = romanceAppearancePlacement(size[0], size[1], theme);
  const background = romanceBackdropPlacement(size[0], size[1], size[0], theme);
  const { cast } = heartThiefStance;
  const scale = box.height / heartThiefStance.contentHeight;
  return (
    <>
      <img
        className="nb-appearance-still"
        data-scene={theme}
        src={src}
        srcSet={artSourceSet(src, theme === 'heart-thief' ? 1536 : 1672)}
        sizes={
          theme === 'heart-thief'
            ? `${Math.ceil(1536 * background.scale)}px`
            : '(max-aspect-ratio: 16/9) 177.78vh, 100vw'
        }
        style={{
          left: background.left,
          top: background.top,
          width: 1536 * background.scale,
          height: (theme === 'heart-thief' ? 1024 : 864) * background.scale,
          maxWidth: 'none',
          objectFit: 'fill',
        }}
        alt=""
        aria-hidden="true"
      />
      <img
        className="nb-romance-still-character"
        src={hero}
        alt=""
        aria-hidden="true"
        style={{
          left: box.left,
          top: box.top,
          width: box.width,
          background:
            theme === 'heart-thief'
              ? `radial-gradient(ellipse ${cast.rx * scale}px ${cast.ry * scale}px at ${cast.x * scale}px ${cast.y * scale}px, ${cast.color}, transparent)`
              : undefined,
          height:
            box.height *
            (theme === 'heart-thief'
              ? heartThiefStance.plateHeight / heartThiefStance.contentHeight
              : 1),
        }}
      />
    </>
  );
}
