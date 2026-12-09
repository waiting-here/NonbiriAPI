/* global window */
function sessionStore(prefix, backing) {
  const memory = new Map();
  const pending = new Set();
  let blocked = prefix === null;
  // Accessing window.localStorage itself can throw before any method is called.
  const browser = () => (backing === undefined ? window.localStorage : backing);
  function update(key, value) {
    if (pending.has(key) && memory.get(key) === value) return;
    memory.set(key, value);
    if (blocked) return;
    try {
      if (value === null) browser().removeItem(prefix + key);
      else browser().setItem(prefix + key, value);
      pending.delete(key);
    } catch (error) {
      // A quota failure for one faction must not hide other saved decks.
      pending.add(key);
      if (error?.name === 'SecurityError') blocked = true;
    }
  }
  return {
    getItem(key) {
      if (!blocked && !pending.has(key)) {
        try {
          memory.set(key, browser().getItem(prefix + key));
        } catch {
          blocked = true;
        }
      }
      return memory.get(key) ?? null;
    },
    setItem(key, value) {
      update(key, String(value));
    },
    removeItem(key) {
      update(key, null);
    },
  };
}

export const arenaStorage = sessionStore('');

export function deckStorage(accountID, backing) {
  return sessionStore(accountID ? `nonbiri.gwent.decks.${accountID}.` : null, backing);
}
