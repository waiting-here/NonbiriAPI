import { decimal, invalidResponse, record } from './wire';

// A later GET may include a different editor's changes. Only the revision
// acknowledged for this write belongs to the draft, including on replay.
export function savedBindingRevision(
  value: unknown,
  bindingId: string | undefined,
  expected: unknown,
) {
  const receipt = record(value, ['binding_revision', 'binding_id'], 'binding receipt', [
    'binding_revision',
  ]);
  const revision = decimal(receipt.binding_revision, 'binding revision', { positive: true });
  if (
    !bindingId ||
    (receipt.binding_id !== undefined && receipt.binding_id !== bindingId) ||
    BigInt(revision) !== BigInt(decimal(expected, 'expected binding revision')) + 1n
  )
    invalidResponse('binding receipt');
  return revision;
}
