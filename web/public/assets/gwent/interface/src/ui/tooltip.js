/* eslint-disable */
// Shared themed hints, including cards inside modal dialogs.
let layer, active, timer, pointerTarget, focusTarget, helpTarget;
function hide() {
  clearTimeout(timer);
  if (!layer) return;
  if (layer.hidePopover && layer.matches(':popover-open')) layer.hidePopover();
  layer.hidden = true;
  if (active) {
    const ids = (active.getAttribute('aria-describedby') || '')
      .split(/\s+/)
      .filter((id) => id && id !== layer.id);
    if (ids.length) active.setAttribute('aria-describedby', ids.join(' '));
    else active.removeAttribute('aria-describedby');
  }
  active = null;
}
function show(target) {
  hide();
  if (
    !target?.isConnected ||
    !target.dataset.tooltip ||
    document.getElementById('arena-help')?.open
  )
    return;
  // Keep both the control and the adjacent explanation button visible.
  const helpArea =
    target.closest('.leader-picker, .leader-control') || target.closest('[aria-haspopup="dialog"]');
  // A dialog with a transform changes the containing block of a fallback
  // fixed hint. The help button can always open its own native dialog.
  if (helpArea && !layer.showPopover && target.closest('dialog[open]')) return;
  active = target;
  layer.textContent = target.dataset.tooltip;
  layer.style.setProperty(
    '--hint-color',
    target.style.getPropertyValue('--card-color') || 'var(--selected-color, #77e4c8)',
  );
  layer.hidden = false;
  if (layer.showPopover) layer.showPopover();
  else (target.closest('dialog[open]') || document.body).append(layer);
  const rect = (helpArea || target).getBoundingClientRect();
  const width = layer.offsetWidth,
    height = layer.offsetHeight;
  // The frame is as tall as the entire page, including offscreen rows.
  const viewport = document.documentElement.style;
  const right = parseFloat(viewport.getPropertyValue('--frame-viewport-width')) || innerWidth;
  const start = parseFloat(viewport.getPropertyValue('--visible-top')) || 0;
  const end = start + (parseFloat(viewport.getPropertyValue('--visible-height')) || innerHeight);
  let left = rect.right + 12;
  if (left + width > right - 12) left = rect.left - width - 12;
  left = Math.max(12, Math.min(left, right - width - 12));
  let top = rect.width > width * 1.5 ? rect.bottom + 10 : rect.top;
  if (helpArea && left < rect.right && left + width > rect.left) {
    top = rect.bottom + 10;
    if (top + height > end - 12) top = rect.top - height - 10;
    if (top < start + 12) return hide();
  }
  if (helpArea && (height + 24 > end - start || layer.scrollHeight > layer.clientHeight))
    return hide();
  top = Math.max(start + 12, Math.min(top, end - height - 12));
  layer.style.left = `${left}px`;
  layer.style.top = `${top}px`;
  const ids = (target.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean);
  target.setAttribute('aria-describedby', [...new Set([...ids, layer.id])].join(' '));
}
function queue(target) {
  hide();
  if (target) timer = setTimeout(() => show(target), 220);
}
function initialize() {
  if (layer) return;
  layer = document.createElement('div');
  layer.id = 'arena-tooltip';
  layer.className = 'arena-tooltip';
  layer.setAttribute('role', 'tooltip');
  layer.hidden = true;
  if (layer.showPopover) layer.setAttribute('popover', 'manual');
  document.body.append(layer);
  const trackPointer = (event) => {
    if (event.pointerType === 'touch' || matchMedia('(hover: none)').matches) {
      pointerTarget = null;
      hide();
      return;
    }
    const target = event.target.closest?.('[data-tooltip]');
    if (target === pointerTarget) return;
    pointerTarget = target;
    queue(target || focusTarget);
  };
  document.addEventListener('pointerover', trackPointer);
  document.addEventListener('pointermove', trackPointer);
  document.addEventListener('pointerout', (event) => {
    if (!pointerTarget || pointerTarget.contains(event.relatedTarget)) return;
    pointerTarget = event.relatedTarget?.closest?.('[data-tooltip]');
    queue(pointerTarget || focusTarget);
  });
  document.addEventListener('focusin', (event) => {
    focusTarget = event.target.matches(':focus-visible:not([aria-haspopup="dialog"])')
      ? event.target.closest?.('[data-tooltip]')
      : null;
    if (focusTarget) show(focusTarget);
  });
  document.addEventListener('focusout', () => {
    focusTarget = null;
    queue(pointerTarget);
  });
  document.addEventListener('pointerdown', hide);
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    // Let Escape dismiss a visible preview before cancelling a native dialog.
    if (active?.isConnected || event.repeat) event.preventDefault();
    focusTarget = null;
    hide();
  });
  const hideAfterLayout = () => {
    // Auto-scrolling a hovered hand into view must not cancel its pending hint.
    pointerTarget = pointerTarget?.matches(':hover') ? pointerTarget : null;
    queue(pointerTarget);
  };
  document.addEventListener('scroll', hideAfterLayout, true);
  document.addEventListener('close', hide, true);
  window.addEventListener('resize', hideAfterLayout);
}
export function setTooltip(element, text) {
  initialize();
  element.removeAttribute('title');
  if (element.dataset.tooltip === text) return;
  element.dataset.tooltip = text;
  if (helpTarget === element && document.getElementById('arena-help')?.open)
    document.getElementById('arena-help-text').textContent = text;
  if (active === element) show(element);
}
export function closeHelp() {
  const dialog = document.getElementById('arena-help');
  if (dialog?.open) dialog.close();
}

// A hover hint disappears when the user scrolls. An explicit request for
// the same explanation stays readable, even over the deck editor.
export function installHelp(button, title) {
  button.setAttribute('aria-haspopup', 'dialog');
  button.onkeydown = (event) => {
    if (event.key === 'Enter' && event.repeat) event.preventDefault();
  };
  button.onclick = () => {
    const dialog = document.getElementById('arena-help');
    if (dialog.open || !button.dataset.tooltip) return;
    pointerTarget = null;
    focusTarget = null;
    button.focus({ preventScroll: true });
    hide();
    helpTarget = button;
    document.getElementById('arena-help-title').textContent = title;
    document.getElementById('arena-help-text').textContent = button.dataset.tooltip;
    dialog.querySelector('button').onclick = closeHelp;
    dialog.onclose = () => {
      if (!dialog.open) helpTarget = null;
    };
    dialog.showModal();
    dialog.scrollTop = 0;
  };
}
