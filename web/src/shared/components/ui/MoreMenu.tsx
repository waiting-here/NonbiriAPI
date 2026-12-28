import { Fragment, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Button, Menu, MenuItem, MenuSection, MenuTrigger, Separator } from 'react-aria-components';
import { AnchoredSurface } from '../OverlaySurface';

export interface MoreMenuItem {
  label: ReactNode;
  onSelect?: () => void;
  danger?: boolean;
  disabled?: boolean;
  checked?: boolean;
  ariaLabel?: string;
  title?: string;
  to?: string;
  href?: string;
}

export function MoreMenu({
  label,
  items,
  trigger,
  triggerClassName,
  menuClassName,
  onOpen,
}: {
  label: string;
  items: readonly (MoreMenuItem | 'separator')[];
  trigger?: ReactNode;
  triggerClassName?: string;
  /** A local surface (such as a game) can carry its colours into the portal. */
  menuClassName?: string;
  /** Remember the stable trigger before a menu item opens a separate dialog. */
  onOpen?: (trigger: HTMLButtonElement) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  const press = useRef({ x: 0, y: 0 });
  const [surface, setSurface] = useState<CSSProperties>();
  const openMenu = (next: boolean) => {
    if (next && ref.current) onOpen?.(ref.current);
    if (next && menuClassName && ref.current) {
      const source = getComputedStyle(ref.current);
      const roles = [
        'text',
        'surface-raised',
        'surface-muted',
        'accent',
        'accent-quiet',
        'border',
        'danger',
        'focus',
      ];
      setSurface(
        Object.fromEntries(
          roles.map((role) => {
            const name = '--nb-color-' + role;
            return [name, source.getPropertyValue(name)];
          }),
        ),
      );
    }
    setOpen(next);
  };
  const groups: {
    entries: { item: MoreMenuItem; id: string }[];
    selectable: boolean;
    divider: boolean;
  }[] = [];
  let divider = false;
  items.forEach((item, index) => {
    if (item === 'separator') {
      divider = true;
      return;
    }
    const selectable = item.checked !== undefined;
    let group = groups.at(-1);
    if (!group || divider || group.selectable !== selectable) {
      group = { entries: [], selectable, divider: groups.length > 0 && divider };
      groups.push(group);
    }
    group.entries.push({ item, id: String(index) });
    divider = false;
  });
  return (
    <span
      className="nb-more"
      onPointerDownCapture={(event) => {
        if (
          open ||
          event.pointerType !== 'mouse' ||
          event.button !== 0 ||
          !ref.current?.contains(event.target as Node)
        )
          return;
        // A menu may open under the pointer. Keep that release on the wrapper
        // until a deliberate drag, so a click cannot also select the first item.
        press.current = { x: event.clientX, y: event.clientY };
        event.currentTarget.setPointerCapture?.(event.pointerId);
      }}
      onPointerMove={(event) => {
        const wrapper = event.currentTarget;
        if (!wrapper.hasPointerCapture?.(event.pointerId)) return;
        if (Math.hypot(event.clientX - press.current.x, event.clientY - press.current.y) >= 4)
          wrapper.releasePointerCapture(event.pointerId);
      }}
    >
      <MenuTrigger isOpen={open} onOpenChange={openMenu}>
        <Button
          ref={ref}
          className={['nb-btn nb-btn--secondary', triggerClassName ?? 'nb-btn--sm'].join(' ')}
          aria-label={label}
        >
          {trigger ?? <span aria-hidden="true">⋯</span>}
        </Button>
        <AnchoredSurface
          open={open}
          onClose={() => setOpen(false)}
          triggerRef={ref}
          className="nb-more__popover"
        >
          <Menu
            autoFocus="first"
            className={['nb-more__menu', menuClassName].filter(Boolean).join(' ')}
            style={surface}
            aria-label={label}
            shouldFocusWrap
          >
            {groups.map(({ entries, selectable, divider }) => (
              <Fragment key={entries[0].id}>
                {divider && <Separator />}
                <MenuSection
                  selectionMode={selectable ? 'multiple' : 'none'}
                  selectedKeys={entries.filter(({ item }) => item.checked).map(({ id }) => id)}
                >
                  {entries.map(({ item, id }) => (
                    <MenuItem
                      key={id}
                      id={id}
                      isDisabled={item.disabled}
                      shouldCloseOnSelect
                      textValue={
                        item.ariaLabel ?? (typeof item.label === 'string' ? item.label : undefined)
                      }
                      aria-label={item.ariaLabel}
                      className={item.danger ? 'is-danger' : ''}
                      href={item.to ?? item.href}
                      onAction={item.onSelect}
                    >
                      <span title={item.title}>{item.label}</span>
                    </MenuItem>
                  ))}
                </MenuSection>
              </Fragment>
            ))}
          </Menu>
        </AnchoredSurface>
      </MenuTrigger>
    </span>
  );
}

const downloadAction = 'a[download], button[data-download]';

function placeDisclosure(node: HTMLDetailsElement, menu: HTMLElement) {
  const { top, bottom } = node.getBoundingClientRect();
  const header = Math.max(0, document.querySelector('header')?.getBoundingClientRect().bottom ?? 0);
  const above = top - header;
  const below = window.innerHeight - bottom;
  // Use the same coordinate space as the trigger, including CSS zoom.
  const required = menu.getBoundingClientRect().height + 12;
  node.toggleAttribute('data-above', above >= required || above > below);
  // The trigger itself can be outside the viewport after a rotation.
  const box = menu.getBoundingClientRect();
  if (box.top < header || box.bottom > window.innerHeight)
    menu.scrollIntoView({
      // Keep the downloads in view even when the scope text fills the screen.
      block: box.height > window.innerHeight - header ? 'end' : 'nearest',
      inline: 'nearest',
      behavior: 'instant',
    });
}

function returnToSummary(node: HTMLDetailsElement) {
  node.open = false;
  const trigger = node.querySelector('summary');
  if (!trigger) return;
  trigger.focus({ preventScroll: true });
  // Opening a tall menu can move the trigger behind the sticky header.
  const { top, bottom } = trigger.getBoundingClientRect();
  const header = Math.max(0, document.querySelector('header')?.getBoundingClientRect().bottom ?? 0);
  if (top < header || bottom > window.innerHeight)
    trigger.scrollIntoView({ block: 'center', inline: 'nearest' });
}

export function DisclosureMenu({
  label,
  className = '',
  children,
}: {
  label: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const disclosure = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const node = disclosure.current;
    if (!node) return;
    // Native toggle events can be coalesced when a disclosure is reopened.
    const closeOutside = (event: Event) => {
      if (node.open && event.target instanceof Node && !node.contains(event.target))
        node.open = false;
    };
    const closeWithEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !node.open || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      returnToSummary(node);
    };
    let frame = 0;
    const onResize = () => {
      if (!node.open || frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        const menu = node.querySelector<HTMLElement>('.nb-more__menu');
        if (node.open && menu) placeDisclosure(node, menu);
      });
    };
    window.addEventListener('resize', onResize);
    document.addEventListener('pointerdown', closeOutside, true);
    document.addEventListener('focusin', closeOutside);
    document.addEventListener('keydown', closeWithEscape, true);
    return () => {
      document.removeEventListener('pointerdown', closeOutside, true);
      window.removeEventListener('resize', onResize);
      window.cancelAnimationFrame(frame);
      document.removeEventListener('focusin', closeOutside);
      document.removeEventListener('keydown', closeWithEscape, true);
    };
  }, []);
  return (
    <details
      ref={disclosure}
      onMouseDown={(event) => {
        if (event.button !== 0 || !(event.target instanceof Element)) return;
        const link = event.target.closest<HTMLElement>(downloadAction);
        if (!link) return;
        // WebKit can focus an ancestor on mouse down (also after a tap).
        // Keep focus inside until the download control receives its click.
        event.preventDefault();
        link.focus({ preventScroll: true });
      }}
      className={`nb-more${className ? ` ${className}` : ''}`}
      onClick={(event) => {
        if (event.target instanceof Element && event.target.closest(downloadAction)) {
          returnToSummary(event.currentTarget);
        }
      }}
    >
      <summary
        className="nb-btn nb-btn--secondary nb-btn--sm"
        onClick={(event) => {
          const node = disclosure.current;
          const menu = node?.querySelector<HTMLElement>('.nb-more__menu');
          if (!node || !menu || node.open) return;
          // The native toggle event runs after painting. Place the open menu
          // in the same frame so the first choice never jumps under a tap.
          event.preventDefault();
          node.open = true;
          placeDisclosure(node, menu);
        }}
      >
        {label}
      </summary>
      <div className="nb-more__menu">{children}</div>
    </details>
  );
}
