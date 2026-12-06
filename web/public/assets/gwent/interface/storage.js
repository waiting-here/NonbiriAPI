export function deckStorage(accountID, backing) {
  const memory = new Map(),
    prefix = accountID ? `nonbiri.gwent.decks.${accountID}.` : null;
  let degraded = false;
  return {
    getItem(key) {
      if (degraded || !prefix) return memory.get(key) ?? null;
      try {
        return backing.getItem(prefix + key);
      } catch {
        degraded = true;
        return memory.get(key) ?? null;
      }
    },
    setItem(key, value) {
      const text = String(value);
      if (prefix) {
        try {
          backing.setItem(prefix + key, text);
        } catch {
          degraded = true;
        }
      }
      memory.set(key, text);
    },
    removeItem(key) {
      if (prefix) {
        try {
          backing.removeItem(prefix + key);
        } catch {
          degraded = true;
        }
      }
      memory.delete(key);
    },
  };
}
