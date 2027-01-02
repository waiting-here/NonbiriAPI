import { expect, it } from 'vitest';
import { modulePreloads } from '../../module-preloads';

it('only skips scripts already loaded by this importer', () => {
  const { index, resolveDependencies } = modulePreloads();
  const chunk = (imports: string[], dynamicImports: string[] = []) =>
    ({ type: 'chunk', imports, dynamicImports }) as const;
  index({
    'main.js': chunk(['shared.js', 'entry.css', 'external.js'], ['game.js', 'profile.js']),
    'shared.js': chunk(['runtime.js']),
    'runtime.js': chunk(['shared.js']),
    'entry.css': { type: 'asset' },
    'profile.js': chunk([]),
    'other.js': chunk([], ['game.js']),
    'game.js': chunk(['shared.js', 'profile.js']),
  });
  const deps = ['game.js', 'shared.js', 'runtime.js', 'profile.js', 'entry.css', 'external.js'];
  const resolve = (hostId: string, hostType: 'html' | 'js' = 'js') =>
    resolveDependencies('game.js', deps, { hostId, hostType });
  expect(resolve('main.js')).toEqual(['game.js', 'profile.js', 'entry.css', 'external.js']);
  expect(resolve('other.js')).toEqual(deps);
  expect(resolve('missing.js')).toEqual(deps);
  expect(resolve('main.js', 'html')).toEqual(deps);
  index({});
  expect(resolve('main.js')).toEqual(deps);
});
