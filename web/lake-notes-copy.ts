import en from './src/user/i18n/en.json' with { type: 'json' };
import zh from './src/user/i18n/zh.json' with { type: 'json' };
import original from './src/user/activities/lake-notes/native.en.json' with { type: 'json' };

// The original scene uses literal and assembled Chinese phrases. Precompile
// its existing longest-first replacements for the user build and its tests.
interface Phrase {
  key: string;
  source: string;
  target: string;
}
const phrases: Phrase[] = [];
function collect(source: unknown, target: unknown, key: string) {
  if (typeof source === 'string' && typeof target === 'string') {
    if (!source.includes('{{') && /[\u4e00-\u9fff]/.test(source))
      phrases.push({ key, source, target });
  } else if (source && target && typeof source === 'object' && typeof target === 'object') {
    for (const [name, value] of Object.entries(source))
      collect(value, (target as Record<string, unknown>)[name], key + '.' + name);
  }
}
collect(zh.user.lakeNotes, en.user.lakeNotes, 'user.lakeNotes');
export const nativeLakeCopyKeys = phrases.map(({ key }) => key);

const words = new Map(phrases.map(({ source, target }) => [source, target]));
for (const [source, target] of Object.entries(original)) {
  if (/[\u4e00-\u9fff]/.test(source)) words.set(source, target);
}
export const lakeNotesDefine = {
  __LAKE_NOTES_NATIVE_COPY__: JSON.stringify([...words].sort(([a], [b]) => b.length - a.length)),
};
