import type { ManagementRole } from '@shared/operations/managedUsers';
import {
  adjustManagedResource,
  checkResourceAdjustment,
  type ResourceAdjustment,
} from '@shared/operations/managedResources';
import { useControlChange } from '@shared/operations/useControlChange';

export function useResourceAdjustment(
  role: ManagementRole,
  userId: string,
  refresh: () => Promise<void>,
  onSaved: () => void,
) {
  return useControlChange({
    role,
    write: (input: ResourceAdjustment, key, context) =>
      adjustManagedResource(role, userId, input, key, context.signal),
    check: (input, key, context) =>
      checkResourceAdjustment(role, userId, input, key, context.signal),
    refresh,
    onSaved,
  });
}
