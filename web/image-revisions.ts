import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { artworkCatalog } from './src/shared/artwork/catalog.ts';

const root = fileURLToPath(new URL('./public/assets/', import.meta.url));

// Only include artwork used by the regular game and collection views. The
// server checks each version against its own manifest before allowing reuse.
export function imageRevisions() {
  const versions: Record<string, string> = {};
  function add(path: string) {
    if (path.startsWith('gacha/') && artworkCatalog.assetRating('/assets/' + path) !== 'general')
      return;
    const data = readFileSync(join(root, path));
    versions['/assets/' + path] = createHash('sha256').update(data).digest('hex').slice(0, 16);
  }
  for (const folder of [
    'whale-haven/backgrounds',
    'whale-haven/props',
    'whale-haven/sprites',
    'whale-haven/pet',
    'gacha/thumbs',
    'gacha/cards',
    'gacha/covers',
  ]) {
    const entries = readdirSync(join(root, folder), { recursive: true, encoding: 'utf8' });
    for (const entry of entries.sort()) {
      if (entry.endsWith('.webp')) add(folder + '/' + entry.replaceAll('\\', '/'));
    }
  }
  add('lake-notes/cover.png');
  add('bluewhale/cover.webp');
  for (const faction of ['openai', 'deepseek', 'claude', 'gemini']) {
    add('gwent/cards/' + faction + '_leader-cg-v1.webp');
  }
  // The home page only needs this one sprite. Keep the game table lazy.
  const home = '/assets/whale-haven/sprites/whale-home.webp';
  const homeImage = versions[home] ? home + '?v=' + versions[home] : home;
  delete versions[home];
  return {
    __NB_HOME_WHALE__: JSON.stringify(homeImage),
    __NB_IMAGE_VERSIONS__: JSON.stringify(versions),
  };
}
