// Some embedded browsers still expose only the original MediaQueryList API.
export function watchGameMedia(media: MediaQueryList | undefined, change: () => void) {
  if (!media) return () => undefined;
  if (typeof media.addEventListener === 'function') {
    media.addEventListener('change', change);
    return () => media.removeEventListener('change', change);
  }
  media.addListener?.(change);
  return () => media.removeListener?.(change);
}
