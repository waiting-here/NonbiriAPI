// Clipboard helper with a graceful fallback. The async Clipboard API is
// preferred; when it is unavailable (older browsers, non-secure contexts) a
// hidden textarea + execCommand fallback runs instead. The return value only
// reports whether the copy likely succeeded so the caller can show feedback.

let newestCopy = 0;

export async function copyText(
  value: string,
  options: { fallbackOnRejection?: boolean; isCurrent?: () => boolean } = {},
): Promise<boolean> {
  if (!value) return false;
  const attempt = ++newestCopy;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    // A delayed failure may arrive after a different control has copied newer text.
    if (
      options.fallbackOnRejection === false ||
      attempt !== newestCopy ||
      options.isCurrent?.() === false
    )
      return false;
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = value;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    const previous = document.activeElement;
    document.body.appendChild(textarea);
    try {
      textarea.select();
      return document.execCommand('copy');
    } finally {
      const restore = document.activeElement === textarea;
      textarea.remove();
      if (restore && previous instanceof HTMLElement && previous.isConnected) {
        previous.focus({ preventScroll: true });
      }
    }
  } catch {
    return false;
  }
}
