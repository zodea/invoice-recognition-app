const CACHE_VERSION = 'ocr-v2';
const LIMIT = 2000;
export interface CachedOcr<T = Record<string,unknown>> { rawText:string, regions: ReturnType<typeof import('./recognition-regions.ts').ocrTextRegions>, parsedFields:T, note?:string, cacheable?:boolean }
let opening: Promise<IDBDatabase> | undefined;

function openCache() {
  if (!opening) {
    opening = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('invoice-ocr-cache', 1);
      request.onupgradeneeded = () => {
        const store = request.result.createObjectStore('results', { keyPath: 'key' });
        store.createIndex('ts', 'ts');
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => { db.close(); opening = undefined; };
        resolve(db);
      };
      request.onerror = () => reject(request.error);
    }).catch(error => { opening = undefined; throw error; });
  }
  return opening;
}

export async function getOcrCacheBatch<T = Record<string,unknown>>(hashes: string[]) {
  const hits = new Map<string, CachedOcr<T>>();
  if (!hashes.length) return hits;
  try {
    const db = await openCache();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('results', 'readonly');
      for (const hash of new Set(hashes.filter(Boolean))) {
        const request = tx.objectStore('results').get(CACHE_VERSION + ':' + hash);
        request.onsuccess = () => { if (request.result) hits.set(hash, request.result); };
      }
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
  } catch { hits.clear(); }
  return hits;
}

export async function putOcrCacheBatch<T>(items: { sha256:string; result:CachedOcr<T> }[]) {
  if (!items.length) return;
  try {
    const db = await openCache();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('results', 'readwrite');
      const store = tx.objectStore('results');
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
      for (const { sha256, result } of items) {
        if (sha256) store.put({ ...result, key: CACHE_VERSION + ':' + sha256, modelVersion: CACHE_VERSION, ts: Date.now() });
      }
      const count = store.count();
      count.onsuccess = () => {
        let excess = count.result - LIMIT;
        if (excess <= 0) return;
        const oldest = store.index('ts').openKeyCursor();
        oldest.onsuccess = () => {
          const cursor = oldest.result;
          if (!cursor) return;
          store.delete(cursor.primaryKey);
          if (--excess > 0) cursor.continue();
        };
      };
    });
  } catch { /* 缓存不可用时仍可识别 */ }
}

export const getOcrCache = <T = Record<string,unknown>>(sha256:string|undefined) => sha256 ? getOcrCacheBatch<T>([sha256]).then(hits => hits.get(sha256) ?? null) : Promise.resolve(null);
export const putOcrCache = <T>(sha256:string|undefined, result:CachedOcr<T>) => putOcrCacheBatch(sha256 ? [{ sha256, result }] : []);
