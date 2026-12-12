import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { artworkCatalog } from '@shared/artwork/catalog';
import { ArtworkPolicyContext } from '@shared/artwork/context';
import { renderLunar } from '../activities/gacha/lunar/renderer';
import { AppearanceBackdrop } from './AppearanceBackdrop';

vi.mock('../activities/gacha/lunar/renderer', () => ({ renderLunar: vi.fn() }));

it('switches the animated cover to night, then shows the same layers when motion is reduced', async () => {
  const query = new EventTarget() as MediaQueryList;
  Object.defineProperty(query, 'matches', { value: false, configurable: true });
  vi.stubGlobal('matchMedia', () => query);
  const stop = vi.fn();
  vi.mocked(renderLunar).mockResolvedValue(stop);
  const view = render(<AppearanceBackdrop selected="heart-moment" moment="cover:w" />);
  await waitFor(() => expect(renderLunar).toHaveBeenCalledOnce());
  const call = vi.mocked(renderLunar).mock.calls[0];
  expect(call[1]).toBe('paper-pair');
  expect(call[2]).toMatchObject({ dark: false, variant: 'cover' });
  expect(view.container.querySelector('[data-layer="paper"]')).toHaveAttribute(
    'src',
    '/assets/gacha/motion/w-claude/paper.webp',
  );
  await act(async () => {
    document.documentElement.dataset.theme = 'dark';
  });
  await waitFor(() => expect(renderLunar).toHaveBeenCalledTimes(2));
  expect(call[2]?.signal?.aborted).toBe(true);
  expect(stop).toHaveBeenCalledOnce();
  expect(view.container.querySelector('[data-layer="scene"]')).toHaveAttribute(
    'src',
    '/assets/gacha/appearances/paper-pair-dark.webp',
  );
  await act(async () => {
    Object.defineProperty(query, 'matches', { value: true });
    query.dispatchEvent(new Event('change'));
  });
  expect(stop).toHaveBeenCalledTimes(2);
  expect(view.container.querySelector('canvas')).toHaveAttribute('data-ready', 'false');
  expect(view.container.querySelector('[data-layer="pinch"]')).toBeInTheDocument();
});

it('keeps a complete illustration if part of the still or animation cannot load', async () => {
  vi.mocked(renderLunar).mockRejectedValue(new Error('image-unavailable'));
  const view = render(<AppearanceBackdrop selected="heart-moment" moment="illustration:x" />);
  await waitFor(() => expect(renderLunar).toHaveBeenCalledOnce());
  const hand = view.container.querySelector('[data-layer="forearm"]')!;
  expect(hand).toBeInTheDocument();
  fireEvent.error(hand);
  expect(view.container.querySelector('.nb-lunar__fallback')).toHaveAttribute(
    'src',
    '/assets/gacha/groups/x.webp',
  );
  expect(view.container.querySelector('[data-layer="hero"]')).toBeNull();
});

it('unmounts the private scene when its rating is disabled, even if it was selected', async () => {
  vi.mocked(renderLunar).mockResolvedValue(vi.fn());
  const room = (disabled: boolean) => (
    <ArtworkPolicyContext value={{ catalog: artworkCatalog, disabled }}>
      <AppearanceBackdrop selected="after-midnight" />
    </ArtworkPolicyContext>
  );
  const view = render(room(true));
  expect(view.container.querySelector('img')).toBeNull();
  view.rerender(room(false));
  await waitFor(() => expect(renderLunar).toHaveBeenCalledOnce());
  const signal = vi.mocked(renderLunar).mock.calls[0][2]!.signal;
  expect(view.container.querySelector('[data-layer="hero"]')).toHaveAttribute(
    'src',
    '/assets/gacha/motion/ab-claude/hero.webp',
  );
  view.rerender(room(true));
  expect(signal?.aborted).toBe(true);
  expect(view.container.querySelector('img')).toBeNull();
  expect(view.container.querySelector('canvas')).toBeNull();
});
