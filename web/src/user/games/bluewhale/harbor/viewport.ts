// The station embeds this same-origin game. Only its outer page describes the phone.
const outer = window.parent;
const surface = (window.frameElement as HTMLElement | null) ?? document.documentElement;
const owner = surface.ownerDocument;
// A touch-capable desktop can report ten touch points while using a mouse.
const coarse = outer.matchMedia('(pointer: coarse)');
const direction = outer.matchMedia('(orientation: portrait)');
const attribute = 'data-harbor-immersive';
let request = 0;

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
  enter() {
    surface.setAttribute(attribute, '');
    if (this.mobile && !this.native && this.canFullscreen) {
      const current = ++request;
      // Invoke synchronously while the launch/resume tap still carries user activation.
      void surface
        .requestFullscreen()
        .then(() => {
          if (current !== request && !this.active && this.native) this.exitNative();
        })
        .catch(() => {
          /* The fixed viewport remains available. */
        });
    }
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
  listen(orient: () => void, lost: () => void, fullscreen: () => void) {
    const events = new AbortController();
    const options = { signal: events.signal };
    direction.addEventListener('change', orient, options);
    coarse.addEventListener('change', orient, options);
    let wasNative = this.native;
    owner.addEventListener(
      'fullscreenchange',
      () => {
        const exited = wasNative && !this.native;
        wasNative = this.native;
        if (exited && this.active) lost();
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
