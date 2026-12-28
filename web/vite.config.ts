import { imageRevisions } from './image-revisions.ts';
import { lakeNotesDefine } from './lake-notes-copy.ts';
import { cp, readdir } from 'node:fs/promises';
import { copyFileSync, linkSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import { defineConfig, type ConfigEnv, type UserConfig } from 'vite';
import react from '@vitejs/plugin-react-swc';
import { stationCopy } from './station-copy.ts';
import { modulePreloads } from './module-preloads.ts';

/**
 * Two independent stations, each a separate Vite build producing its own
 * bundle under web/dist/<station>. The station is selected via the Vite mode:
 * `vite build --mode admin` and `vite build --mode user`.
 */
interface StationConfig {
  root: string;
  distDir: string;
  devPort: number;
  previewPort: number;
}

// Only the two disposable build outputs share art. Never link to the
// working files in public/, or include user bundles in the admin station.
function shareBuiltArt(from: string, to: string) {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const source = join(from, entry.name);
    const dest = join(to, entry.name);
    if (entry.isDirectory()) shareBuiltArt(source, dest);
    else if (entry.isFile()) {
      try {
        linkSync(source, dest);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (!code || !['EXDEV', 'ENOTSUP', 'EPERM', 'EACCES', 'EMLINK', 'ENOSYS'].includes(code))
          throw error;
        copyFileSync(source, dest);
      }
    }
  }
}

const STATIONS: Record<'admin' | 'user', StationConfig> = {
  admin: { root: 'src/admin', distDir: 'admin', devPort: 5173, previewPort: 4173 },
  user: { root: 'src/user', distDir: 'user', devPort: 5174, previewPort: 4174 },
};

function stationFor(mode: string): StationConfig {
  if (mode === 'admin' || mode === 'user') {
    return STATIONS[mode];
  }
  throw new Error(
    `Unknown Vite mode "${mode}" — pass --mode admin or --mode user (scripts: dev:admin, dev:user, build, preview:admin, preview:user)`,
  );
}

export default defineConfig(({ mode, command }: ConfigEnv): UserConfig => {
  const station = stationFor(mode);
  const preloads = modulePreloads();
  return {
    root: station.root,
    define:
      mode === 'user'
        ? { ...lakeNotesDefine, ...(command === 'build' ? imageRevisions() : {}) }
        : undefined,
    publicDir: fileURLToPath(new URL('./public/', import.meta.url)),
    plugins: [
      stationCopy(),
      {
        name: 'index-loaded-scripts',
        apply: 'build',
        // Vite writes preload lists after Rolldown assigns immutable URLs.
        // Version the policy in the file names of dynamic importers as well.
        augmentChunkHash(chunk) {
          if (chunk.dynamicImports.length) return 'preload-only-new-scripts-v1';
        },
        generateBundle: {
          order: 'pre',
          handler(_options, bundle) {
            preloads.index(bundle);
          },
        },
      },
      react(),
      ...(mode === 'admin'
        ? [
            {
              name: 'admin-public-assets',
              apply: 'build' as const,
              async writeBundle() {
                const publicDir = fileURLToPath(new URL('./public/', import.meta.url));
                const userArt = ['whale-haven', 'bluewhale'].map((game) =>
                  join(publicDir, 'assets', game),
                );
                const out = fileURLToPath(new URL('./dist/admin/', import.meta.url));
                if (process.env.NONBIRI_LINK_USER_ASSETS === '1') {
                  const shared = join('assets', 'gacha');
                  userArt.push(join(publicDir, shared));
                  shareBuiltArt(join(out, '../user', shared), join(out, shared));
                }
                for (const entry of await readdir(publicDir)) {
                  await cp(join(publicDir, entry), join(out, entry), {
                    recursive: true,
                    filter: (path) => !userArt.includes(path),
                  });
                }
              },
            },
          ]
        : []),
    ],
    resolve: {
      alias: {
        littlejsengine: fileURLToPath(
          new URL('./vendor/bluewhale/littlejs.esm.min.js', import.meta.url),
        ),
        '@shared': fileURLToPath(new URL('./src/shared', import.meta.url)),
      },
    },
    server: {
      port: station.devPort,
      strictPort: true,
    },
    preview: {
      port: station.previewPort,
      strictPort: true,
    },
    build: {
      copyPublicDir: mode === 'user',
      // Absolute path so the output lands in web/dist/<station> regardless of
      // the per-station root. Both station builds share web/dist/.
      outDir: fileURLToPath(new URL(`./dist/${station.distDir}`, import.meta.url)),
      emptyOutDir: true,
      sourcemap: false,
      modulePreload: { resolveDependencies: preloads.resolveDependencies },
      rolldownOptions: {
        input:
          mode === 'user'
            ? ['index.html', 'assets/bluewhale/harbor.html'].map((entry) =>
                fileURLToPath(new URL('./src/user/' + entry, import.meta.url)),
              )
            : undefined,
        output: {
          // Keep imported, content-hashed media separate from stable public URLs.
          assetFileNames: ({ names }) =>
            /\.(webp|png|svg|woff2|wav|flac)$/.test(names[0] ?? '')
              ? 'assets/media/[name]-[hash:8][extname]'
              : 'assets/[name]-[hash][extname]',
          codeSplitting: {
            groups: [
              {
                // Harbor is a standalone document. Split out only the utilities shared by
                // this small entry before grouping the main station and its dependencies.
                name: 'harbor-runtime',
                test: /[\\/]bluewhale[\\/]harbor[\\/]main\.ts$/,
                priority: 1,
                entriesAware: true,
              },
              {
                name: 'station-shell',
                // Every visit uses this entry and its static dependencies. Keep lazy pages
                // and the inactive locale behind their own import boundaries.
                test: /[\\/]src[\\/](?:admin|user)[\\/]main\.tsx$/,
                includeDependenciesRecursively: true,
              },
            ],
          },
        },
      },
    },
  };
});
