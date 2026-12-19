// A real browser exercises upgrades, atomic IndexedDB transactions, reloading a
// long drag and the end of a challenge. All records are synthetic.
export async function checkStorage(page) {
  return page.evaluate(async () => {
    const {
      openFishDatabase,
      writeFishSession,
      readFishSession,
      pruneExpiredFishSessions,
      deleteFishSession,
    } = await import('/src/shared/fatfish/storage.ts');
    const name = 'nonbiri-fatfish-inputs-v1';
    const session = (id, length) => ({
      id,
      capability_hash: 'ab'.repeat(32),
      content_hash: '1c'.repeat(32),
      anchor_wall_ms: 1,
      anchor_elapsed_ms: 1000,
      start_key: 's',
      submit_key: '',
      abandon_key: '',
      accepted: false,
      accepted_at_ms: null,
      terminal_tick: null,
      expires_at_ms: 90000,
      inputs: Array.from({ length }, (_, i) => [i, 0, 'place', 100, 65 + i, 32 + i]),
    });
    const equal = (a, b, label) => {
      if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(label);
    };
    const request = (r) =>
      new Promise((resolve, reject) => {
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
    const upgrade = globalThis.indexedDB.open(name, 1);
    upgrade.onupgradeneeded = () => upgrade.result.createObjectStore('sessions', { keyPath: 'id' });
    const v1 = await request(upgrade);
    const early = session('first', 301);
    await request(v1.transaction('sessions', 'readwrite').objectStore('sessions').put(early));
    v1.close();
    let db = await openFishDatabase();
    const readAll = async (r, label) => {
      const result = await readFishSession(db, r.id);
      equal(result.inputs, r.inputs, label);
      equal(result.terminal_tick, r.terminal_tick, label + ' marker');
    };
    const counts = async () =>
      Promise.all(
        Array.from(db.objectStoreNames, (store) =>
          request(db.transaction(store).objectStore(store).count()),
        ),
      );
    try {
      await readAll(early, 'old format');
      // Older browsers commit when all request callbacks have returned.
      // Both paths must wait for the actual transaction to finish.
      for (const implicit of [true, false]) {
        let completed = false;
        const observed = {
          transaction(...args) {
            const tx = db.transaction(...args);
            if (implicit) Object.defineProperty(tx, 'commit', { value: undefined });
            tx.addEventListener('complete', () => {
              completed = true;
            });
            return tx;
          },
        };
        await writeFishSession(observed, early);
        if (!completed) throw new Error('Input acknowledged before completion');
        await readAll(early, 'transaction completion');
      }
      // Force a single update to fail asynchronously as well. If a browser
      // still emits complete, the previous record must remain authoritative.
      const blocked = {
        transaction(...args) {
          const tx = db.transaction(...args);
          const sessions = tx.objectStore('sessions');
          sessions.put = sessions.add.bind(sessions);
          return tx;
        },
      };
      let updated = false;
      try {
        await writeFishSession(blocked, { ...early, inputs: early.inputs.slice(0, -1) });
        updated = true;
      } catch {
        await readAll(early, 'failed header update');
      }
      if (updated) throw new Error('Failed update acknowledged');
      const active = session('second', 1);
      active.expires_at_ms = 180000;
      for (const length of [1, 127, 128, 129, 255, 256, 257, 4096, 4097]) {
        active.inputs.push(...session('second', length).inputs.slice(active.inputs.length));
        await writeFishSession(db, active);
        await readAll(active, 'append ' + length);
        active.inputs[length - 1] = [length - 1, 0, 'place', 100, 777, 888];
        await writeFishSession(db, active);
        await readAll(active, 'same tick ' + length);
      }
      db.close();
      db = await openFishDatabase();
      await readAll(active, 'reopen');
      await pruneExpiredFishSessions(db, 90000);
      await readAll(active, 'independent expiry');
      let missing = false;
      try {
        await readFishSession(db, early.id);
      } catch {
        missing = true;
      }
      if (!missing) throw new Error('Expired challenge retained');
      const before = await counts();
      // A stale write cannot truncate sealed batches or replace current keys.
      for (const stale of [session('second', 4), { ...active, content_hash: 'de'.repeat(32) }]) {
        let rejected = false;
        try {
          await writeFishSession(db, stale);
        } catch {
          rejected = true;
        }
        if (!rejected) throw new Error('Unexpected record overwrite');
        await readAll(active, 'atomic update failure');
        equal(await counts(), before, 'rollback');
      }
      const changed = {
        ...active,
        terminal_tick: 4101,
        inputs: [...active.inputs, [4101, 0, 'finish', 0]],
      };
      await writeFishSession(db, changed);
      await readAll(changed, 'terminal receipt');
      const pieces = Array.from(db.objectStoreNames).find((n) => n !== 'sessions');
      if (!pieces) throw new Error('Long inputs were not partitioned');
      // A duplicate sealed batch only fails after the write has been
      // requested. A queued commit must not turn that failure into success.
      const colliding = session('collision', 129);
      await request(
        db.transaction(pieces, 'readwrite').objectStore(pieces).add({}, [colliding.id, 0]),
      );
      let failed = false;
      try {
        await writeFishSession(db, colliding);
      } catch {
        failed = true;
      }
      if (!failed) throw new Error('Failed commit acknowledged');
      const invalid = await request(
        db.transaction('sessions').objectStore('sessions').get(colliding.id),
      );
      if (invalid) throw new Error('Header survived aborted commit');
      await deleteFishSession(db, colliding.id);
      equal(await counts(), before, 'failed commit cleanup');
      const firstKey = await request(
        db
          .transaction(pieces)
          .objectStore(pieces)
          .getKey(globalThis.IDBKeyRange.lowerBound([active.id, 0])),
      );
      await request(db.transaction(pieces, 'readwrite').objectStore(pieces).delete(firstKey));
      let corrupted = false;
      try {
        await readFishSession(db, active.id);
      } catch {
        corrupted = true;
      }
      if (!corrupted) throw new Error('Incomplete input log accepted');
      await deleteFishSession(db, active.id);
      const after = await counts();
      if (after.some(Boolean)) throw new Error('Input data survived cleanup');
      return { before, after };
    } finally {
      db.close();
    }
  });
}
