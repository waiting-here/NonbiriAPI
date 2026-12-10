export const voyageProgressKey = 'nb.bluewhale.voyage';

export function savedVoyageID(): string | undefined {
  try {
    const saved = JSON.parse(sessionStorage.getItem(voyageProgressKey) ?? 'null');
    if (typeof saved?.id === 'string') return saved.id;
  } catch {
    /* Old voyage recordings are optional when opening the harbor. */
  }
  return undefined;
}

export function forgetCancelledVoyage(id: string) {
  try {
    if (savedVoyageID() === id) sessionStorage.removeItem(voyageProgressKey);
  } catch {
    /* Keep the confirmed receipt available if browser storage is restricted. */
  }
}
