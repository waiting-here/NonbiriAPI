declare const __NB_IMAGE_VERSIONS__: Readonly<Record<string, string>>;

const versions: Readonly<Record<string, string>> =
  typeof __NB_IMAGE_VERSIONS__ === 'undefined' ? {} : __NB_IMAGE_VERSIONS__;

// Preserve custom backgrounds, existing queries, and development URLs.
export function imageUrl(src: string) {
  const version = versions[src];
  return typeof version === 'string' ? src + '?v=' + version : src;
}
