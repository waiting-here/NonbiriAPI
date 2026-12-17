/** A parameter can be inside a collapsed group, including in the local preview. */
export function focusInvalidField(root: HTMLElement | null) {
  const field = root?.querySelector<HTMLElement>(
    'input:invalid, select:invalid, textarea:invalid, [aria-invalid="true"]',
  );
  if (!field) return false;
  for (let parent = field.parentElement; parent && parent !== root; parent = parent.parentElement) {
    if (parent instanceof HTMLDetailsElement) parent.open = true;
  }
  field.focus({ preventScroll: true });
  const group = field.closest('.picturebook-field, .nb-field') ?? field;
  group.scrollIntoView?.({ block: 'center', inline: 'nearest', behavior: 'instant' });
  return true;
}
