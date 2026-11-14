/** Minimaler Key-Value-Speicher auf IndexedDB (ein Store). Fällt still auf Speicher im RAM zurück, wenn IDB fehlt. */
const DB_NAME = 'dawntune';
const STORE = 'kv';

let dbPromise: Promise<IDBDatabase | null> | null = null;
const memory = new Map<string, unknown>();

function open(): Promise<IDBDatabase | null> {
  dbPromise ??= new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') return resolve(null);
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
  return dbPromise;
}

function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  return open().then((db) => new Promise<T | undefined>((resolve, reject) => {
    if (!db) return resolve(undefined);
    const r = fn(db.transaction(STORE, mode).objectStore(STORE));
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  }));
}

export async function kvGet<T>(key: string): Promise<T | undefined> {
  const db = await open();
  if (!db) return memory.get(key) as T | undefined;
  return (await tx<T>('readonly', (s) => s.get(key) as IDBRequest<T>)) ?? undefined;
}

export async function kvSet(key: string, value: unknown): Promise<void> {
  const db = await open();
  if (!db) { memory.set(key, value); return; }
  await tx('readwrite', (s) => s.put(JSON.parse(JSON.stringify(value)) as unknown, key));
}

/** Löscht alle gespeicherten App-Daten (eigene Profile/Targets, Recents, Einstellungen, letztes Profil). */
export async function kvClear(): Promise<void> {
  const db = await open();
  if (!db) { memory.clear(); return; }
  await tx('readwrite', (s) => s.clear());
}

export async function kvAll(): Promise<Record<string, unknown>> {
  const db = await open();
  if (!db) return Object.fromEntries(memory);
  const keys = (await tx<IDBValidKey[]>('readonly', (s) => s.getAllKeys())) ?? [];
  const out: Record<string, unknown> = {};
  for (const k of keys) out[String(k)] = await kvGet(String(k));
  return out;
}
