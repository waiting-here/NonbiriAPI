import { expect, it, vi } from 'vitest';
import { responseOutcomeUnknown } from '@shared/operations/api';
import { getAdminModel, saveModel, saveModelsBatch } from './adminApi';
import automaticModel from './fixtures/automatic-model.json';

const key = 'AAAAAAAAAAAAAAAAAAAAAA';
const item = (letter: string) => ({
  id: 'imdl_' + letter.repeat(21) + 'A',
  input: { expected_revision: '1', enabled: true, price: { paper: '1', brush: '0' } },
});
const models = [item('A'), item('B')];
const receipt = (id: string) => ({
  id,
  revision: '2',
  pricing_revision: '2',
  capability_revision: '2',
});
const [a, b, c] = [...models, item('C')].map(({ id }) => receipt(id));
const issue = {
  model_id: b.id,
  field_path: 'input.expected_revision',
  code: 'revision_conflict',
  safe_message: 'Reload this model before saving.',
};
function respond(value: unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } }),
    ),
  );
}

it('matches a successful batch by model, independent of receipt order', async () => {
  respond({ applied: true, receipts: [b, a], issues: [] });
  expect((await saveModelsBatch({ models }, key)).applied).toBe(true);
});

it.each([
  { applied: true, receipts: [a], issues: [] },
  { applied: true, receipts: [a, a], issues: [] },
  { applied: true, receipts: [a, c], issues: [] },
  { applied: true, receipts: [a, b], issues: [issue] },
  { applied: false, receipts: [b], issues: [issue] },
])('does not confirm ambiguous image updates %#', async (response) => {
  respond(response);
  const error = await saveModelsBatch({ models }, key).then(
    () => null,
    (cause: unknown) => cause,
  );
  expect(responseOutcomeUnknown(error)).toBe(true);
});

it('accepts an explicit rejection even without further detail', async () => {
  respond({ applied: false, receipts: [], issues: [] });
  expect((await saveModelsBatch({ models }, key)).applied).toBe(false);
});

it('can explain several issues on the same model in a full 50-model batch', async () => {
  const items = Array.from({ length: 50 }, (_, index) =>
    item('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'[index]),
  );
  const issues = items.map(({ id }) => ({ ...issue, model_id: id }));
  issues.push({
    ...issue,
    field_path: 'input.pricing',
    code: 'invalid_price',
    safe_message: 'Review the prices.',
  });
  respond({ applied: false, receipts: [], issues });
  expect((await saveModelsBatch({ models: items }, key)).issues).toEqual(issues);
});

it('keeps unrelated model responses out of the active editor', async () => {
  respond(b);
  await expect(saveModel(models[0], key)).rejects.toMatchObject({ code: 'invalid_response' });
  respond({ ...automaticModel, id: b.id });
  await expect(getAdminModel(a.id)).rejects.toMatchObject({ code: 'invalid_response' });
});
