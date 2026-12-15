import { screen, within } from '@testing-library/react';
import { it, expect, vi } from 'vitest';
import { renderWithProviders } from '../../../test/unit/support';
import { EditVersions } from '@shared/components/EditVersions';
import common from '@shared/i18n/common/en.json';
import { SettingsReview } from './SettingsReview';

it('shows the first difference in a long tool description before offering a choice', async () => {
  const intro = '潮'.repeat(960) + '\n' + '🌱'.repeat(53);
  const saved = intro + 'first\nmore\n';
  const mine = intro + 'second\nnext\n';
  const choose = vi.fn();
  const { user } = await renderWithProviders(
    <form>
      <SettingsReview
        label={() => 'Instructions'}
        changes={[{ id: 'tool_descriptions.users', saved, mine, keyEdited: false }]}
        choose={choose}
      />
    </form>,
    { station: 'admin', role: 'admin' },
  );
  const group = screen.getByRole('group', { name: 'Instructions' });
  const rows = () => Array.from(group.querySelectorAll('dd'), (el) => el.textContent);
  expect(rows()[0]).toContain('🌱first');
  expect(rows()[1]).toContain('🌱second');
  expect(rows().every((v) => Array.from(v ?? '').length < 40)).toBe(true);
  const controls = within(group);
  const labels = common.common.keyLimits;
  expect(controls.queryByText(labels.beforeEdit)).not.toBeInTheDocument();
  await user.click(controls.getByRole('button', { name: common.common.agent.compareSettings }));
  expect(rows()).toEqual([saved, mine]);
  await user.click(controls.getByRole('button', { name: labels.showDifference }));
  expect(choose).not.toHaveBeenCalled();
  await user.click(controls.getByRole('button', { name: labels.useSaved }));
  expect(choose).toHaveBeenCalledExactlyOnceWith({ id: 'tool_descriptions.users', useSaved: true });
});
it('keeps three labels and aligns the changed suffix independently of the original', async () => {
  const labels = common.common.keyLimits;
  const prefix = 'long '.repeat(20);
  const values: [string, string, string] = ['initial', prefix + 'one', prefix + 'two'];
  const { user } = await renderWithProviders(
    <EditVersions values={values} expandLabel="Show full text" />,
    { station: 'user', role: 'user' },
  );
  expect(screen.getByText(labels.beforeEdit)).toBeVisible();
  expect(screen.getByText(labels.latest)).toBeVisible();
  expect(screen.getByText(labels.mine)).toBeVisible();
  expect(screen.getByText(/….*one$/)).toBeVisible();
  expect(screen.getByText(/….*two$/)).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Show full text' }));
  expect(screen.getAllByRole('definition').map((row) => row.textContent)).toEqual(values);
});
