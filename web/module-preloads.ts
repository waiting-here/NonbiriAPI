import type { ModulePreloadOptions } from 'vite';

type BundleEntry =
  | { type: 'asset' }
  | { type: 'chunk'; imports: readonly string[]; dynamicImports: readonly string[] };

// An executing module has already fetched its entire static import graph.
// Do not ask a lazy import to preload those scripts a second time. Each
// importer has its own graph, including pages shared with standalone games.
export function modulePreloads() {
  const loaded = new Map<string, Set<string>>();
  function index(bundle: Record<string, BundleEntry>) {
    loaded.clear();
    for (const [host, entry] of Object.entries(bundle)) {
      if (entry.type !== 'chunk' || !entry.dynamicImports.length) continue;
      const scripts = new Set([host]);
      for (const name of scripts) {
        const file = bundle[name];
        if (file?.type !== 'chunk') continue;
        for (const dependency of file.imports) {
          if (bundle[dependency]?.type === 'chunk') scripts.add(dependency);
        }
      }
      loaded.set(host, scripts);
    }
  }
  const resolveDependencies: NonNullable<ModulePreloadOptions['resolveDependencies']> = (
    _file,
    dependencies,
    { hostId, hostType },
  ) => {
    const scripts = hostType === 'js' && loaded.get(hostId);
    return scripts ? dependencies.filter((name) => !scripts.has(name)) : dependencies;
  };
  return { index, resolveDependencies };
}
