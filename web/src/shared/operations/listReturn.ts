/** Only return to a list that the caller explicitly supports. */
export function listReturnPath(state: unknown, listPath: string, ...otherLists: string[]): string {
  if (!state || typeof state !== 'object' || Array.isArray(state)) return listPath;
  const value = (state as Record<string, unknown>).returnTo;
  if (
    typeof value !== 'string' ||
    value.length > 4096 ||
    [...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
  )
    return listPath;
  return [listPath, ...otherLists].some((path) => value === path || value.startsWith(`${path}?`))
    ? value
    : listPath;
}

/** A service can return to a filtered donation detail which has its own list parent. */
export function donationReturnPath(state: unknown): string | undefined {
  if (!state || typeof state !== 'object' || Array.isArray(state)) return;
  const value = (state as Record<string, unknown>).donationReturnTo;
  if (value === '/charity') return listReturnPath(state, '/charity');
  if (typeof value !== 'string') return;
  const path = value.split('?', 1)[0];
  if (path && /^\/charity\/donations\/[1-9][0-9]*$/.test(path))
    return listReturnPath({ returnTo: value }, path);
}

/** Legacy endpoint details and the service workspace both link to a model. */
export function modelListReturnPath(state: unknown): string {
  const value =
    state && typeof state === 'object' ? (state as Record<string, unknown>).returnTo : undefined;
  const path = typeof value === 'string' ? value.split('?', 1)[0] : undefined;
  const endpoint = path && /^\/endpoints\/[1-9][0-9]*$/.test(path) ? path : '/endpoints';
  return listReturnPath(state, '/models', '/issues', endpoint);
}

/** Preserve the model page's own list return when it opens an upstream pair. */
export function endpointReturnState(state: unknown, destination: string): unknown {
  if (destination.split('?')[0] !== '/models' || !state || typeof state !== 'object') return state;
  const origin = state as Record<string, unknown>;
  return {
    returnTo: modelListReturnPath({ returnTo: origin.modelSourceParent }),
    modelSourceEntry:
      typeof origin.modelSourceEntry === 'string' ? origin.modelSourceEntry : undefined,
  };
}
