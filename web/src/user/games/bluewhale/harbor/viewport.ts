// The station embeds this same-origin game. Only its outer page describes the phone.
const outer = window.parent;
const surface = (window.frameElement as HTMLElement | null) ?? document.documentElement;
const owner = surface.ownerDocument;
// A touch-capable desktop can report ten touch points while using a mouse.
const coarse = outer.matchMedia('(pointer: coarse)');
const direction = outer.matchMedia('(orientation: portrait)');
const attribute = 'data-harbor-immersive';
let request = 0;
let pageOnly = false;

export const viewport = {
  get mobile() {
    return coarse.matches;
  },
  get portrait() {
    return this.mobile && direction.matches;
  },
  get active() {
    return surface.hasAttribute(attribute);
  },
  get native() {
    return owner.fullscreenElement === surface;
  },
  get canFullscreen() {
    return !!surface.requestFullscreen && owner.fullscreenEnabled;
  },
  reveal() {
    if (
      !window.frameElement ||
      surface.hasAttribute(attribute) ||
      owner.fullscreenElement === surface
    )
      return;
    const bounds = surface.getBoundingClientRect();
    const top = owner.querySelector('.nb-user-header')?.getBoundingClientRect().bottom ?? 0;
    if (bounds.top < top || bounds.bottom > outer.innerHeight)
      surface.scrollIntoView({ block: 'center', behavior: 'instant' });
  },
  enter(mode: 'auto' | 'page' = 'auto') {
    const current = ++request;
    pageOnly = mode === 'page';
    surface.setAttribute(attribute, '');
    if (!pageOnly && this.mobile && !this.native && this.canFullscreen) {
      // Start the request while the launch or explicit fullscreen tap is active.
      void this.requestNative(current);
    }
  },
  async requestNative(current: number) {
    try {
      await surface.requestFullscreen();
    } catch {
      // The fixed viewport remains available.
      return;
    }
    // A previous tap may finish entering fullscreen after the player resumed in-page.
    if (current !== request && (!this.active || pageOnly) && this.native) this.exitNative();
  },
  leave() {
    request++;
    surface.removeAttribute(attribute);
    if (this.native) this.exitNative();
  },
  exitNative() {
    void owner.exitFullscreen().catch(() => {});
  },
  async toggleNative() {
    if (this.native) await owner.exitFullscreen();
    else await surface.requestFullscreen();
  },
  listen(orient: () => void, lost: () => void, fullscreen: () => void, playing: () => boolean) {
    const events = new AbortController();
    const options = { signal: events.signal };
    // WebKit can send a separate gesture to the game or to its embedding frame.
    // Leave the lobby, pause sheets, and the rest of the station alone.
    const guard = (event: Event) => {
      if (event.cancelable && playing()) event.preventDefault();
    };
    for (const type of ['gesturestart', 'gesturechange']) {
      document.addEventListener(type, guard, { ...options, passive: false });
      if (window.frameElement)
        surface.addEventListener(type, guard, { ...options, passive: false });
    }
    direction.addEventListener('change', orient, options);
    coarse.addEventListener('change', orient, options);
    let wasNative = this.native;
    owner.addEventListener(
      'fullscreenchange',
      () => {
        const exited = wasNative && !this.native;
        wasNative = this.native;
        if (exited && this.active && !pageOnly) lost();
        fullscreen();
      },
      options,
    );
    window.addEventListener(
      'pagehide',
      (event) => {
        if (event.persisted) return;
        events.abort();
        this.leave();
      },
      options,
    );
  },
};
