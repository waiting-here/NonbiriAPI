import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { SizeContext, windowSize } from './stage-size';
import { useBackgroundPlayback } from './playback-context';

export function ArtworkStage({
  group,
  lunar,
  children,
}: {
  group: boolean;
  lunar?: boolean;
  children: ReactNode;
}) {
  const node = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState(windowSize);
  const { playback } = useBackgroundPlayback();
  useLayoutEffect(() => {
    const stage = node.current!;
    const header = stage.parentElement?.querySelector<HTMLElement>(':scope > .nb-user-header');
    let observer: ResizeObserver | undefined;
    let resume: number | undefined;
    const pauseStage = () => {
      if (!observer || resume !== undefined) return;
      observer.unobserve(stage);
      resume = requestAnimationFrame(() => {
        resume = undefined;
        observer?.observe(stage);
      });
    };
    const measure = () => {
      if (header) {
        const height = header.offsetHeight + 'px';
        if (height !== stage.style.getPropertyValue('--nb-art-header-height'))
          stage.style.setProperty('--nb-art-header-height', height);
      }
      const css = getComputedStyle(stage);
      const root = stage.ownerDocument.documentElement;
      let rect = stage.getBoundingClientRect();
      // Older WebKit sizes a fixed wallpaper against the whole query
      // container. Only switch to sticky when it actually misses the screen.
      if (root.dataset.backgroundView !== 'true') {
        const contained =
          css.position === 'sticky' ||
          (css.position === 'fixed' &&
            rect.height > 0 &&
            Math.abs(rect.bottom - root.clientHeight) > 1);
        // Older WebKit already scales viewport units into layout pixels.
        // Only convert them when the stage's rendered width includes zoom.
        const zoom =
          contained && Math.abs(rect.width - stage.offsetWidth) > 1
            ? getComputedStyle(root).zoom
            : '';
        if (
          contained !== stage.hasAttribute('data-contained') ||
          zoom !== stage.style.getPropertyValue('--nb-art-zoom')
        ) {
          pauseStage();
          stage.toggleAttribute('data-contained', contained);
          stage.style.setProperty('--nb-art-zoom', zoom);
          rect = stage.getBoundingClientRect();
        }
      }
      const width = rect.width || innerWidth;
      const height = rect.height || innerHeight;
      const layoutWidth = Number.parseFloat(css.width) || width;
      const layoutHeight = Number.parseFloat(css.height) || height;
      setSize((old) =>
        old.layout[0] === layoutWidth &&
        old.layout[1] === layoutHeight &&
        old.rendered[0] === width &&
        old.rendered[1] === height
          ? old
          : { layout: [layoutWidth, layoutHeight], rendered: [width, height] },
      );
    };
    measure();
    // The viewer and the workspace share the same layers. Fit them to the new
    // stage before this paint, otherwise the old landscape crop leaves a gap.
    if (typeof ResizeObserver !== 'undefined')
      observer = new ResizeObserver((entries) => {
        // A change in header width alone can switch the artwork between
        // a fixed background and a band during this synchronous render.
        // Observe the sibling again next frame to avoid a same-depth delivery.
        if (header && entries.some(({ target }) => target === header)) pauseStage();
        flushSync(measure);
      });
    observer?.observe(stage);
    // The offset includes padding and borders. A width change can adjust
    // the header's padding alone while this observer is delivering a frame.
    if (header) observer?.observe(header, { box: 'border-box' });
    if (!observer) window.addEventListener('resize', measure);
    return () => {
      if (resume !== undefined) cancelAnimationFrame(resume);
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, []);
  useLayoutEffect(() => {
    const observer =
      typeof IntersectionObserver === 'undefined'
        ? undefined
        : new IntersectionObserver(([entry]) => playback.setOffscreen(!entry.isIntersecting));
    observer?.observe(node.current!);
    return () => {
      observer?.disconnect();
      playback.setOffscreen(false);
    };
  }, [playback]);
  return (
    <div
      className="nb-art-stage"
      data-composition={group ? 'group' : 'portrait'}
      data-lunar={lunar || undefined}
      ref={node}
      aria-hidden="true"
    >
      <SizeContext value={size}>{children}</SizeContext>
    </div>
  );
}
