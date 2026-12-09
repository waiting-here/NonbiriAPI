declare const __LAKE_NOTES_NATIVE_COPY__: readonly (readonly [string, string])[];
const replacements = __LAKE_NOTES_NATIVE_COPY__;

export function nativeEnglish(text: string): string {
  for (const [source, target] of replacements) text = text.replaceAll(source, target);
  return text;
}
