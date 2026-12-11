import type { ResourceStatus } from '../resourceOperation';
import type { Binding, BindingCandidate, BindingSelection } from '../types';

export function candidateIdentity(
  candidate: Pick<BindingCandidate, 'endpoint_key_id' | 'upstream_model_id'>,
): string {
  return `${candidate.endpoint_key_id}\u0000${candidate.upstream_model_id}`;
}

export function boundIdentities(bindings: readonly Binding[]): Set<string> {
  return new Set(
    bindings.flatMap((binding) =>
      binding.targets?.length
        ? binding.targets.map(candidateIdentity)
        : [candidateIdentity(binding)],
    ),
  );
}

// Pair identity prevents duplicate sources. To recover a lost response we
// also need this operation's binding groups, ordered targets and services.
export function matchesBindingReceipt(
  status: ResourceStatus | undefined,
  modelId: string,
  selections: readonly BindingSelection[],
  bindings: readonly Binding[],
): boolean {
  if (
    status?.status !== 'recorded' ||
    status.stage !== 'binding_batch' ||
    status.result.model_id !== modelId
  )
    return false;
  const ids = status.result.binding_ids;
  if (!Array.isArray(ids) || ids.length !== selections.length) return false;
  const byId = new Map(bindings.map((binding) => [binding.id, binding]));
  return selections.every((selection, index) => {
    const saved = byId.get(ids[index]!);
    const requested = selection.targets ?? [selection];
    return (
      saved?.targets.length === requested.length &&
      requested.every((target, position) => {
        const actual = saved.targets[position]!;
        const services = target.native_services;
        return (
          candidateIdentity(actual) === candidateIdentity(target) &&
          (!services ||
            (actual.native_services.length === services.length &&
              services.every((service) => actual.native_services.includes(service))))
        );
      })
    );
  });
}
