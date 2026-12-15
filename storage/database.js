// IndexedDB wrapper. Stores: cache stores (profiles, connections, thumbnails),
// checkpoints (one active search snapshot) and history (finished searches).

const DB_NAME = 'roproximity';
const DB_VERSION = 1;
export const STORES = ['profiles', 'connections', 'thumbnails', 'checkpoints', 'history'];

let dbPromise = null;

export function openDatabase(idb = globalThis.indexedDB) {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = idb.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const name of STORES) {
        if (!db.objectStoreNames.contains(name)) db.createObjectStore(name);
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
  });
  return dbPromise;
}

const done = (tx) =>
  new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
  });

const reqP = (r) =>
  new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });

/** Backend interface used by TTLCache plus helpers for checkpoints/history. */
export class IdbBackend {
  async getMany(store, keys) {
    const db = await openDatabase();
    const tx = db.transaction(store, 'readonly');
    const os = tx.objectStore(store);
    const results = await Promise.all(keys.map((k) => reqP(os.get(k))));
    return results;
  }
  async get(store, key) {
    return (await this.getMany(store, [key]))[0];
  }
  async putMany(store, entries) {
    const db = await openDatabase();
    const tx = db.transaction(store, 'readwrite');
    const os = tx.objectStore(store);
    for (const [k, v] of entries) os.put(v, k);
    await done(tx);
  }
  async put(store, key, value) {
    return this.putMany(store, [[key, value]]);
  }
  async delete(store, key) {
    const db = await openDatabase();
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).delete(key);
    await done(tx);
  }
  async clear(store) {
    const db = await openDatabase();
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).clear();
    await done(tx);
  }
  async count(store) {
    const db = await openDatabase();
    return reqP(db.transaction(store, 'readonly').objectStore(store).count());
  }
  async keys(store) {
    const db = await openDatabase();
    return reqP(db.transaction(store, 'readonly').objectStore(store).getAllKeys());
  }
  async all(store) {
    const db = await openDatabase();
    return reqP(db.transaction(store, 'readonly').objectStore(store).getAll());
  }
}
