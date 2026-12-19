import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { ApiError } from '@shared/query/http';
import { renderWithProviders } from '../../../../test/unit/support';
import { levelFileContents } from './useLevelFiles';
import { blankLevel, importDraft, utf8Bytes } from './draft';
import { levelCopyTitle, reviewLevel } from './levelRevisions';
import { LevelManager } from './LevelEditor';

const api = vi.hoisted(() => ({
  listLevels: vi.fn(),
  getLevel: vi.fn(),
  saveLevel: vi.fn(),
  deleteLevel: vi.fn(),
  listVersions: vi.fn(),
  getVersion: vi.fn(),
  listPlaytests: vi.fn(),
  publishVersion: vi.fn(),
  validateLevelOnServer: vi.fn(),
}));
vi.mock('./api', () => ({ ...api }));
vi.mock('@shared/components/AsyncLeaveDialog', () => ({ AsyncLeaveDialog: () => null }));
vi.mock('./playtestApi', () => ({ currentPlaytest: async () => null }));
vi.mock('./ExamplePicker', () => ({ ExamplePicker: () => null }));

const first = {
  id: 'ffl_first',
  title: 'First level',
  description: 'One',
  draft: blankLevel(),
  revision: '1',
  created_at: 1,
  updated_at: 1,
};
const second = { ...first, id: 'ffl_second', title: 'Second level' };

describe('Fat Fish level editor', () => {
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    api.listLevels.mockResolvedValue({
      items: [first, second],
      page: 1,
      page_size: 20,
      has_more: false,
    });
    api.getLevel.mockImplementation(async (id: string) => (id === first.id ? first : second));
    api.listVersions.mockResolvedValue({ items: [], page: 1, page_size: 20, has_more: false });
    api.listPlaytests.mockResolvedValue([]);
    api.validateLevelOnServer.mockReset().mockResolvedValue({ content_hash: 'a'.repeat(64) });
    api.saveLevel.mockReset();
    api.deleteLevel.mockReset();
    api.publishVersion.mockReset();
  });

  it('shows every kind of piece together without changing the draft or the placement tool', async () => {
    const view = await renderWithProviders(<LevelManager />, { station: 'admin', role: 'admin' });
    const show = await screen.findByRole('button', { name: 'All 12 pieces' });
    const tray = document.getElementById(show.getAttribute('aria-controls')!)!;
    expect(show).toHaveAttribute('aria-expanded', 'false');
    await view.user.click(show);
    expect(tray).toHaveAttribute('data-expanded');
    expect(within(tray).getAllByRole('button')).toHaveLength(12);
    const fish = within(tray).getByRole('button', { name: 'Add Fish' });
    await view.user.click(fish);
    await view.user.click(screen.getByRole('button', { name: 'Show less' }));
    expect(fish).toHaveAttribute('aria-pressed', 'true');
    expect(tray).not.toHaveAttribute('data-expanded');
    expect(api.saveLevel).not.toHaveBeenCalled();
  });

  it('opens a compact server draft that omits optional object and hole lists', async () => {
    const draft = {
      ...first.draft,
      solids: undefined,
      gates: undefined,
      tools: undefined,
      directions: undefined,
      bowls: first.draft.bowls.map((b) => ({ ...b, polygon: { outer: b.polygon.outer } })),
    };
    api.getLevel.mockResolvedValueOnce({ ...first, draft });
    const view = await renderWithProviders(<LevelManager />, { station: 'admin', role: 'admin' });
    await view.user.click(await screen.findByRole('button', { name: /First level/ }));
    expect(await screen.findByDisplayValue('First level')).toBeVisible();
    expect(screen.getByLabelText('Level canvas')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Local preview' })).toBeEnabled();
    expect(api.saveLevel).not.toHaveBeenCalled();
  });

  it('offers a file that fits back through the importer, even when pretty printing would exceed the limit', () => {
    const record = { title: 'My draft', description: '', draft: blankLevel() };
    const remaining = 256 * 1024 - utf8Bytes(JSON.stringify(record));
    const full = { ...record, description: 'd'.repeat(remaining) };
    const file = levelFileContents(full);
    expect(file).not.toBeNull();
    expect(utf8Bytes(file!)).toBe(256 * 1024);
    expect(importDraft(file!).description).toBe(full.description);
    expect(levelFileContents({ ...full, description: full.description + 'd' })).toBeNull();
    expect(levelFileContents(record)).toMatch(/\n$/);
  });

  it('reports an oversized file without reading it or asking to replace the draft', async () => {
    const view = await renderWithProviders(<LevelManager />, { station: 'admin', role: 'admin' });
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Keep this' } });
    const read = vi.fn();
    fireEvent.change(screen.getByLabelText('Import level file'), {
      target: { files: [{ size: 256 * 1024 + 1, text: read }] },
    });
    expect(read).not.toHaveBeenCalled();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    const size = screen.getByText(/Level files must be/);
    expect(size).toBeVisible();
    await view.user.click(within(size.closest('[role=status]') as HTMLElement).getByRole('button'));
    expect(screen.queryByText(/Level files must be/)).toBeNull();
    expect(screen.getByDisplayValue('Keep this')).toBeVisible();
  });

  it('ignores a superseded file selection when it finishes last', async () => {
    await renderWithProviders(<LevelManager />, { station: 'admin', role: 'admin' });
    const title = screen.getByLabelText('Title');
    const pick = (text: () => Promise<string>) =>
      fireEvent.change(screen.getByLabelText('Import level file'), {
        target: { files: [{ size: 500, text }] },
      });
    const input = (title: string) =>
      JSON.stringify({ title, description: '', draft: blankLevel() });
    let finish!: (value: string) => void;
    const slow = () =>
      new Promise<string>((resolve) => {
        finish = resolve;
      });
    pick(slow);
    await waitFor(() => expect(finish).toBeTypeOf('function'));
    pick(async () => input('Second choice'));
    await waitFor(() => expect(title).toHaveValue('Second choice'));
    await act(async () => {
      finish(input('First choice'));
    });
    expect(title).toHaveValue('Second choice');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    fireEvent.change(title, { target: { value: 'Newer work' } });
    expect(title).toHaveValue('Newer work');
  });

  it('does not replace edits made after choosing a file or ask to discard a draft for a broken file', async () => {
    await renderWithProviders(<LevelManager />, { station: 'admin', role: 'admin' });
    const title = screen.getByLabelText('Title');
    const pick = (text: () => Promise<string>) =>
      fireEvent.change(screen.getByLabelText('Import level file'), {
        target: { files: [{ size: 123, text }] },
      });
    let finish!: (value: string) => void;
    pick(
      () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        }),
    );
    await waitFor(() => expect(finish).toBeTypeOf('function'));
    fireEvent.change(title, { target: { value: 'New work' } });
    await act(async () => {
      finish(JSON.stringify(blankLevel()));
    });
    expect(title).toHaveValue('New work');
    expect(await screen.findByText(/draft changed while the file was loading/i)).toBeVisible();
    pick(async () => '{"draft":1,"draft":2}');
    expect(await screen.findByText(/duplicate field/i)).toBeVisible();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(title).toHaveValue('New work');
    expect(api.saveLevel).not.toHaveBeenCalled();
  });

  it('ignores a successful level check when its layout was edited before the reply', async () => {
    const view = await renderWithProviders(<LevelManager />, { station: 'admin', role: 'admin' });
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture-admin' } });
    let finish!: (value: unknown) => void;
    api.validateLevelOnServer.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'My pond' } });
    await view.user.click(screen.getByRole('button', { name: 'File' }));
    await view.user.click(await screen.findByRole('menuitem', { name: 'Check level' }));
    await waitFor(() => expect(finish).toBeTypeOf('function'));
    fireEvent.change(screen.getByLabelText('Duration (seconds)'), { target: { value: '142' } });
    fireEvent.blur(screen.getByLabelText('Duration (seconds)'));
    await act(async () => {
      finish({ content_hash: 'f'.repeat(64) });
    });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save draft' })).toBeEnabled());
    expect(screen.getByLabelText('Duration (seconds)')).toHaveValue(142);
    expect(screen.queryByText(/Level check passed/)).toBeNull();
  });

  it('groups typing and restores the whole draft when undoing a legacy import', async () => {
    const view = await renderWithProviders(<LevelManager />, { station: 'admin', role: 'admin' });
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture-admin' } });
    const title = screen.getByLabelText('Title'),
      description = screen.getByLabelText('Description');
    const button = (name: string) => screen.getByRole('button', { name });
    await view.user.type(title, 'Morning draft');
    await view.user.type(description, 'Breakfast');
    await view.user.click(button('Undo'));
    expect(title).toHaveValue('Morning draft');
    expect(description).toHaveValue('');
    await view.user.click(button('Redo'));
    expect(description).toHaveValue('Breakfast');
    const example = {
      format: 'fat-fish-level',
      version: 2,
      level: {
        title: 'Other draft',
        brief: 'Late night',
        total: 2,
        target: 1,
        duration: 60,
        speed: 72,
        spawn: { x: 90, y: 420, heading: 0 },
        goal: { id: 'bowl', x: 380, y: 300, rx: 30, ry: 20, required: 0, capacity: 0 },
        tools: [],
        hazards: [],
        solids: [],
        gates: [],
        switches: [],
        flows: [],
      },
    };
    fireEvent.change(screen.getByLabelText('Import level file'), {
      target: { files: [{ size: 500, text: async () => JSON.stringify(example) }] },
    });
    await view.user.click(
      within(await screen.findByRole('alertdialog'))
        .getAllByRole('button')
        .at(-1)!,
    );
    await waitFor(() => expect(title).toHaveValue('Other draft'));
    expect(button('Save draft')).toBeDisabled();
    expect(screen.getByLabelText('Duration (seconds)')).toHaveValue(60);
    await view.user.click(button('Undo'));
    expect(title).toHaveValue('Morning draft');
    expect(description).toHaveValue('Breakfast');
    expect(screen.getByLabelText('Duration (seconds)')).toHaveValue(90);
    expect(button('Save draft')).toBeEnabled();
    await view.user.click(button('Redo'));
    expect(title).toHaveValue('Other draft');
    expect(button('Save draft')).toBeDisabled();
  });

  it('supports undo/redo and sends the edited validated draft with a retained key', async () => {
    const next = { ...first, id: 'ffl_new', title: 'New level', revision: '1' };
    api.saveLevel.mockResolvedValue(next);
    const view = await renderWithProviders(<LevelManager />, { station: 'admin', role: 'admin' });
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture-admin' } });
    await screen.findByRole('heading', { name: 'Level directory' });
    await view.user.type(screen.getByLabelText('Title'), 'New level');
    const duration = screen.getByLabelText('Duration (seconds)');
    fireEvent.change(duration, { target: { value: '120' } });
    fireEvent.blur(duration);
    expect(duration).toHaveValue(120);
    await view.user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(duration).toHaveValue(90);
    await view.user.click(screen.getByRole('button', { name: 'Redo' }));
    expect(duration).toHaveValue(120);
    await view.user.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(api.saveLevel).toHaveBeenCalledTimes(1));
    const [id, input, key] = api.saveLevel.mock.calls[0];
    expect(id).toBeNull();
    expect(input).toMatchObject({
      title: 'New level',
      draft: { engine_version: 4, duration_seconds: 120 },
    });
    expect(key).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });

  it.each([1, 2, 3] as const)(
    'explicitly converts version %s with undo and a required save before publication',
    async (version) => {
      const legacy = {
        ...first,
        draft: { ...first.draft, engine_version: version, speed_pixels_per_second: 76 },
      };
      api.getLevel.mockResolvedValue(legacy);
      api.saveLevel.mockImplementation(async (_id, input) => ({
        ...legacy,
        ...input,
        revision: '2',
      }));
      const view = await renderWithProviders(<LevelManager />, { station: 'admin', role: 'admin' });
      view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture-admin' } });
      await view.user.click(await screen.findByRole('button', { name: /First level/ }));
      expect(
        await screen.findByText('This level uses older rules. Convert it to continue editing.'),
      ).toBeInTheDocument();
      const publish = screen.getByRole('button', { name: 'Publish version' });
      expect(publish).toBeEnabled();
      await view.user.click(screen.getByRole('button', { name: 'Convert to new draft' }));
      expect(
        screen.queryByText('This level uses older rules. Convert it to continue editing.'),
      ).not.toBeInTheDocument();
      expect(screen.getByLabelText('Speed (pixels/second)')).toHaveValue(76);
      expect(publish).toBeDisabled();
      expect(api.saveLevel).not.toHaveBeenCalled();
      expect(api.publishVersion).not.toHaveBeenCalled();
      await view.user.click(screen.getByRole('button', { name: 'Undo' }));
      expect(
        await screen.findByText('This level uses older rules. Convert it to continue editing.'),
      ).toBeInTheDocument();
      expect(publish).toBeEnabled();
      await view.user.click(screen.getByRole('button', { name: 'Redo' }));
      expect(
        screen.queryByText('This level uses older rules. Convert it to continue editing.'),
      ).not.toBeInTheDocument();
      expect(publish).toBeDisabled();
      await view.user.click(screen.getByRole('button', { name: 'Save draft' }));
      await waitFor(() => expect(api.saveLevel).toHaveBeenCalledTimes(1));
      expect(api.saveLevel.mock.calls[0].slice(0, 2)).toEqual([
        legacy.id,
        {
          title: legacy.title,
          description: legacy.description,
          draft: { ...legacy.draft, engine_version: 4 },
          expected_revision: '1',
        },
      ]);
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Publish version' })).toBeEnabled(),
      );
      expect(legacy.draft.engine_version).toBe(version);
      expect(api.publishVersion).not.toHaveBeenCalled();
    },
  );

  it('keeps local input mounted through a failed refresh and retries the read alone', async () => {
    const view = await renderWithProviders(<LevelManager />, { station: 'admin', role: 'admin' });
    await view.user.click(await screen.findByRole('button', { name: /First level/ }));
    const title = await screen.findByDisplayValue('First level');
    fireEvent.change(title, { target: { value: 'Local edits' } });
    api.getLevel.mockRejectedValueOnce(new ApiError('unavailable', 'Read failed', 503));
    await act(async () => {
      await view.queryClient.invalidateQueries({ queryKey: ['fatfish', 'level', first.id] });
    });
    expect(await screen.findByText(/Could not refresh this level/)).toBeVisible();
    expect(screen.getByDisplayValue('Local edits')).toBe(title);
    await view.user.click(screen.getByRole('button', { name: 'Refresh draft' }));
    await waitFor(() => expect(screen.queryByText(/Could not refresh this level/)).toBeNull());
    expect(screen.getByLabelText('Title')).toHaveValue('Local edits');
    expect(api.saveLevel).not.toHaveBeenCalled();
  });

  it('recognizes reordered object keys after a server round trip without ignoring fish order', () => {
    const original = { title: first.title, description: first.description, level: first.draft };
    const board = { ...first.draft, duration_seconds: 135 };
    const mine = { ...original, level: board };
    const reordered = {
      ...first.draft,
      fish: first.draft.fish.map(({ id, x, y, heading }) => ({ heading, y, x, id })),
    };
    const latest = { ...original, title: 'Renamed', level: reordered };
    expect(reviewLevel(original, mine, latest)).toMatchObject({
      changed: ['title'],
      conflicts: [],
      combined: { title: 'Renamed', level: board },
    });
    const extra = { ...first.draft.fish[0], id: 7 };
    const more = { ...first.draft, fish: [...first.draft.fish, extra] };
    expect(
      reviewLevel({ ...original, level: more }, mine, {
        ...original,
        level: { ...more, fish: [extra, ...first.draft.fish] },
      }).conflicts,
    ).toEqual(['level']);
    expect(utf8Bytes(levelCopyTitle('鱼'.repeat(42), ' (copy)'))).toBeLessThanOrEqual(128);
  });

  it('combines independent title and board edits on request and uses the reviewed revision', async () => {
    const view = await renderWithProviders(<LevelManager />, { station: 'admin', role: 'admin' });
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture-admin' } });
    await view.user.click(await screen.findByRole('button', { name: /First level/ }));
    fireEvent.change(await screen.findByDisplayValue('First level'), {
      target: { value: 'Tab one' },
    });
    const latest = { ...first, draft: { ...first.draft, duration_seconds: 125 }, revision: '2' };
    api.getLevel.mockResolvedValue(latest);
    api.saveLevel
      .mockRejectedValueOnce(new ApiError('conflict', 'Revision changed', 409))
      .mockResolvedValueOnce({ ...latest, title: 'Tab one', revision: '3' });
    const save = screen.getByRole('button', { name: 'Save draft' });
    await view.user.click(save);
    expect(await screen.findByText(/This level changed elsewhere/)).toBeVisible();
    expect(screen.getByLabelText('Duration (seconds)')).toHaveValue(90);
    expect(screen.queryByText('Revision changed')).toBeNull();
    expect(save).toBeDisabled();
    await view.user.click(screen.getByRole('button', { name: 'Combine edits for review' }));
    expect(screen.getByLabelText('Duration (seconds)')).toHaveValue(125);
    expect(screen.getByLabelText('Title')).toHaveValue('Tab one');
    expect(api.saveLevel).toHaveBeenCalledTimes(1);
    await view.user.click(save);
    await waitFor(() => expect(api.saveLevel).toHaveBeenCalledTimes(2));
    expect(api.saveLevel.mock.calls[1][1]).toMatchObject({
      title: 'Tab one',
      draft: latest.draft,
      expected_revision: '2',
    });
    expect(api.saveLevel.mock.calls[1][2]).not.toBe(api.saveLevel.mock.calls[0][2]);
  });

  it('saves overlapping board edits separately and retries a lost copy receipt without touching the original', async () => {
    const view = await renderWithProviders(<LevelManager />, { station: 'admin', role: 'admin' });
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture-admin' } });
    await view.user.click(await screen.findByRole('button', { name: /First level/ }));
    await screen.findByDisplayValue('First level');
    const duration = screen.getByLabelText('Duration (seconds)');
    fireEvent.change(duration, { target: { value: '120' } });
    fireEvent.blur(duration);
    api.getLevel.mockResolvedValueOnce({
      ...first,
      draft: { ...first.draft, duration_seconds: 140 },
      revision: '2',
    });
    api.saveLevel
      .mockRejectedValueOnce(new ApiError('conflict', 'Revision changed', 409))
      .mockRejectedValueOnce(new ApiError('unavailable', 'Lost the copy reply', 502))
      .mockResolvedValueOnce({
        ...second,
        title: 'My copy',
        draft: { ...second.draft, duration_seconds: 120 },
      });
    await view.user.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(await screen.findByText(/Both drafts changed layout/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Combine edits for review' })).toBeNull();
    await view.user.click(screen.getByRole('button', { name: 'Save as new level' }));
    const dialog = within(screen.getByRole('alertdialog'));
    const input = dialog.getByLabelText('New level title');
    expect(input).toHaveValue('First level (copy)');
    fireEvent.change(input, { target: { value: 'My copy' } });
    await view.user.click(dialog.getByRole('button', { name: 'Save as new level' }));
    await screen.findByText('Lost the copy reply');
    await view.user.click(screen.getByRole('button', { name: 'Retry save' }));
    expect(await screen.findByDisplayValue('My copy')).toBeVisible();
    expect(api.saveLevel.mock.calls[2]).toEqual(api.saveLevel.mock.calls[1]);
    expect(api.saveLevel.mock.calls[1].slice(0, 2)).toEqual([
      null,
      { title: 'My copy', description: 'One', draft: { ...first.draft, duration_seconds: 120 } },
    ]);
    expect(api.publishVersion).not.toHaveBeenCalled();
  });

  it('keeps an edited draft after a revision conflict and refuses a directory switch', async () => {
    api.saveLevel.mockRejectedValue(new ApiError('conflict', 'Revision changed', 409));
    const view = await renderWithProviders(<LevelManager />, { station: 'admin', role: 'admin' });
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture-admin' } });
    await view.user.click(await screen.findByRole('button', { name: /First level/ }));
    const title = await screen.findByLabelText('Title');
    await view.user.clear(title);
    await view.user.type(title, 'My edit');
    await view.user.click(screen.getByRole('button', { name: 'Save draft' }));
    await screen.findByText('Revision changed');
    expect(title).toHaveValue('My edit');
    await view.user.click(screen.getByRole('button', { name: /Second level/ }));
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    await view.user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByLabelText('Title')).toHaveValue('My edit');
    expect(api.saveLevel.mock.calls[0][1].expected_revision).toBe('1');
  });

  it('applies the server UTF-8 byte limit to non-ASCII titles before saving', async () => {
    await renderWithProviders(<LevelManager />, { station: 'admin', role: 'admin' });
    await screen.findByRole('heading', { name: 'Level directory' });
    const title = screen.getByLabelText('Title');
    fireEvent.change(title, { target: { value: '鱼'.repeat(43) } });
    expect(screen.getByText(/The title or description is too long/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save draft' })).toBeDisabled();
    fireEvent.change(title, { target: { value: '鱼'.repeat(42) } });
    expect(screen.getByRole('button', { name: 'Save draft' })).toBeEnabled();
    expect(api.saveLevel).not.toHaveBeenCalled();
  });

  it('keeps an invalid draft visible and lets undo restore it instead of crashing the preview', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const view = await renderWithProviders(<LevelManager />, { station: 'admin', role: 'admin' });
    await screen.findByRole('heading', { name: 'Level directory' });
    fireEvent.change(screen.getByLabelText('Duration (seconds)'), { target: { value: '0' } });
    fireEvent.blur(screen.getByLabelText('Duration (seconds)'));
    expect(screen.getByLabelText('Level canvas')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Duration must be/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save draft' })).toBeDisabled();
    await view.user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(screen.getByLabelText('Duration (seconds)')).toHaveValue(90);
    expect(screen.queryByRole('button', { name: /Duration must be/ })).not.toBeInTheDocument();
  });

  it('confirms library deletion, sends its revision, and clears the deleted editor', async () => {
    api.deleteLevel.mockImplementation(async () => {
      api.listLevels.mockResolvedValue({
        items: [second],
        page: 1,
        page_size: 20,
        has_more: false,
      });
      return { id: first.id, revision: '2', deleted_at: 10 };
    });
    const view = await renderWithProviders(<LevelManager />, { station: 'admin', role: 'admin' });
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture-admin' } });
    await view.user.click(await screen.findByRole('button', { name: /First level/ }));
    await view.user.click(screen.getByRole('button', { name: 'File' }));
    await view.user.click(await screen.findByRole('menuitem', { name: 'Delete level' }));
    expect(api.deleteLevel).not.toHaveBeenCalled();
    await view.user.click(screen.getByRole('button', { name: 'Cancel' }));
    await view.user.click(screen.getByRole('button', { name: 'File' }));
    await view.user.click(await screen.findByRole('menuitem', { name: 'Delete level' }));
    await view.user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete level' }),
    );
    await waitFor(() => expect(api.deleteLevel).toHaveBeenCalledTimes(1));
    expect(api.deleteLevel.mock.calls[0]).toEqual([
      first.id,
      '1',
      expect.stringMatching(/^[A-Za-z0-9_-]{22}$/),
    ]);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    await screen.findByRole('heading', { name: 'New level draft' });
    expect(screen.getByLabelText('Title')).toHaveValue('');
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /First level/ })).not.toBeInTheDocument(),
    );
  });

  it('freezes an uncertain deletion and retries the original request with the same key', async () => {
    api.deleteLevel
      .mockRejectedValueOnce(new ApiError('unavailable', 'Response lost', 502))
      .mockResolvedValueOnce({ id: first.id, revision: '2', deleted_at: 10 });
    const view = await renderWithProviders(<LevelManager />, { station: 'admin', role: 'admin' });
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture-admin' } });
    await view.user.click(await screen.findByRole('button', { name: /First level/ }));
    await view.user.click(screen.getByRole('button', { name: 'File' }));
    await view.user.click(await screen.findByRole('menuitem', { name: 'Delete level' }));
    await view.user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete level' }),
    );
    await screen.findByText('Deletion is unconfirmed. Try deleting again.');
    expect(screen.getByRole('button', { name: 'Save draft' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Publish version' })).toBeDisabled();
    expect(screen.getByLabelText('Title').closest('[inert]')).not.toBeNull();
    await view.user.click(screen.getByRole('button', { name: 'File' }));
    await view.user.click(await screen.findByRole('menuitem', { name: 'Retry deletion' }));
    await waitFor(() => expect(api.deleteLevel).toHaveBeenCalledTimes(2));
    expect(api.deleteLevel.mock.calls[1]).toEqual(api.deleteLevel.mock.calls[0]);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    await screen.findByRole('heading', { name: 'New level draft' });
  });

  it('preserves the draft and revision when deletion conflicts', async () => {
    api.deleteLevel.mockRejectedValue(new ApiError('conflict', 'Level changed elsewhere', 409));
    const view = await renderWithProviders(<LevelManager />, { station: 'admin', role: 'admin' });
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture-admin' } });
    await view.user.click(await screen.findByRole('button', { name: /First level/ }));
    fireEvent.change(await screen.findByLabelText('Title'), { target: { value: 'Unsaved work' } });
    await view.user.click(screen.getByRole('button', { name: 'File' }));
    await view.user.click(await screen.findByRole('menuitem', { name: 'Delete level' }));
    await view.user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete level' }),
    );
    await screen.findByText('Level changed elsewhere');
    expect(screen.getByLabelText('Title')).toHaveValue('Unsaved work');
    await view.user.click(screen.getByRole('button', { name: 'File' }));
    expect(await screen.findByRole('menuitem', { name: 'Delete level' })).toBeEnabled();
  });

  it.each([400, 502])(
    'uses edited input after a confirmed rejection and retains unknown input (%s)',
    async (status) => {
      api.validateLevelOnServer.mockRejectedValue(
        new ApiError('validation_failed', 'Cannot prepare yet', status),
      );
      const view = await renderWithProviders(<LevelManager />, { station: 'admin', role: 'admin' });
      view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture-admin' } });
      await screen.findByRole('heading', { name: 'Level directory' });
      fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Edited level' } });
      await view.user.click(screen.getByRole('button', { name: 'Playtest this level' }));
      await screen.findByText('Cannot prepare yet');
      if (status === 502) {
        expect(screen.getByRole('button', { name: 'Save draft' })).toBeDisabled();
        fireEvent.change(screen.getByLabelText('Title'), { target: { value: '' } });
      }
      fireEvent.change(screen.getByLabelText('Duration (seconds)'), { target: { value: '120' } });
      fireEvent.blur(screen.getByLabelText('Duration (seconds)'));
      await view.user.click(
        screen.getByRole('button', {
          name: status === 502 ? 'Continue preparing this playtest' : 'Playtest this level',
        }),
      );
      await waitFor(() => expect(api.validateLevelOnServer).toHaveBeenCalledTimes(2));
      const [firstCall, nextCall] = api.validateLevelOnServer.mock.calls;
      expect(nextCall[0].duration_seconds).toBe(status === 502 ? 90 : 120);
      if (status === 502) expect(nextCall[1]).toBe(firstCall[1]);
      else expect(nextCall[1]).not.toBe(firstCall[1]);
      expect(api.saveLevel).not.toHaveBeenCalled();
    },
  );

  it('clears the saved notice when the draft changes', async () => {
    api.saveLevel.mockImplementation(async (_id, input) => ({ ...first, ...input, revision: '2' }));
    const view = await renderWithProviders(<LevelManager />, { station: 'admin', role: 'admin' });
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture-admin' } });
    await view.user.click(await screen.findByRole('button', { name: /First level/ }));
    await view.user.click(await screen.findByRole('button', { name: 'Save draft' }));
    await screen.findByText('Draft saved.');
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Changed after saving' } });
    expect(screen.queryByText('Draft saved.')).not.toBeInTheDocument();
  });
});
