import { heartThiefStance } from './heart-thief-stance';

export type RomanceTheme = 'elopement' | 'heart-thief';

// Keep the landscape camera in appreciation mode and on desktop workspaces.
const fitsSidePlacement = (width: number, height: number) =>
  width >= 1120 || (width >= 1024 && width >= height);

export function romanceAppearancePlacement(width: number, height: number, theme: RomanceTheme) {
  const desktop = fitsSidePlacement(width, height);
  const source = theme === 'elopement' ? [1024, 1536] : [1086, 1448];
  const reserve = width >= 1280 ? Math.max(288, Math.min(544, width * 0.28)) : Infinity;
  const heroHeight =
    theme === 'heart-thief'
      ? height * (desktop ? 0.91 : 0.86)
      : desktop
        ? Math.min(height * 0.89, ((reserve / 0.765) * 1536) / 1024)
        : Math.min(
            height * (width > height ? 0.9 : 0.86),
            (Math.max(1, width - 24) * 1536) / (878 - 134),
          );
  const heroWidth = (heroHeight * source[0]) / source[1];
  // Reserve right margin for Claude's tote bag (x = 638..878 / 1024) and GLM's rotated
  // invitation envelope corner (x' = 758.7 / 1086 ≈ 0.70) while staying outside the main column.
  const headMargin = heroWidth * (theme === 'elopement' ? 0.395 : 0.26);
  const sideMargin = Math.max(72, Math.min(184, (width - 1184) / 4));
  const center = desktop
    ? width - Math.max(headMargin, sideMargin + (theme === 'heart-thief' ? 16 : 0))
    : Math.min(
        width * (theme === 'elopement' ? 0.58 : 0.63),
        width - 12 - heroWidth * (theme === 'elopement' ? (878 - 512) / 1024 : 0.2),
      );
  return {
    left: center - heroWidth / 2,
    top: height * (theme === 'elopement' ? 0.985 : 0.965) - heroHeight,
    width: heroWidth,
    height: heroHeight,
  };
}

export function romanceBackdropPlacement(
  width: number,
  height: number,
  viewportWidth = width,
  theme: RomanceTheme = 'elopement',
) {
  if (theme === 'heart-thief') {
    const density = width / viewportWidth;
    const desktop = fitsSidePlacement(viewportWidth, height / density);
    const hero = romanceAppearancePlacement(viewportWidth, height / density, theme);
    const characterScale = (hero.height * density) / heartThiefStance.contentHeight;
    // The far stiletto is the highest, rightmost point of the two soles.
    // Use its position on the finished plate, after the character rotation.
    const heelX = hero.left * density + 686 * characterScale;
    const heelY = hero.top * density + 1264 * characterScale;
    // The wall meets the floor along (430,760)–(1400,925). Solve for a
    // uniform room scale that leaves marble behind the lifted boot even
    // when the lower edge of the painting is flush with the stage.
    const pan = desktop ? 0 : 0.48;
    const slope = 165 / 970;
    const floorAtHeel = heelY - height * 0.032;
    const floorScale =
      (height - floorAtHeel + slope * (heelX - pan * width)) /
      (1024 - 760 + slope * (430 - pan * 1536));
    // The curtain sweeps furthest into the room at x=1345.
    const curtainScale = (heelX + height * 0.05 - pan * width) / (1345 - pan * 1536);
    const scale = Math.max(width / 1536, height / 1024, floorScale, curtainScale);
    const left = (width - 1536 * scale) * pan;
    const floor = 760 * scale + slope * (heelX - left - 430 * scale);
    const top = Math.max(height - 1024 * scale, Math.min(0, floorAtHeel - floor));
    return { left, top, scale };
  }
  const scale = Math.max(width / 1536, height / 864);
  return {
    left: (width - 1536 * scale) * (viewportWidth < 768 ? 0.48 : 0.78),
    top: viewportWidth >= 640 ? height - 864 * scale : 0,
    scale,
  };
}

// Both landscape cameras retain the floor below the window and the entire supporting shoe.
export function heartThiefLandscapePlacement(cover = false) {
  return {
    left: cover ? 785 : 780,
    top: cover ? 12 : 26,
    scale: cover ? 0.57 : 0.55,
    backgroundTop: -160,
  };
}
