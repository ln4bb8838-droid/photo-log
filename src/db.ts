// 端末内の IndexedDB だけに保存する。外部へは送らない。
import type { Photo, Region, RegionId, Settings } from './types';
import { REGIONS } from './types';

const DB_NAME = 'photo-log';
const DB_VERSION = 1;

let dbPromise: Promise<IDBDatabase> | null = null;

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('aborted'));
  });
}

export function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const r = indexedDB.open(DB_NAME, DB_VERSION);
    r.onupgradeneeded = () => {
      const db = r.result;
      const photos = db.createObjectStore('photos', { keyPath: 'id' });
      photos.createIndex('regionId', 'regionId');
      db.createObjectStore('regions', { keyPath: 'id' });
      db.createObjectStore('settings');
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  return dbPromise;
}

/** テスト用: 接続を閉じて次回開き直す */
export async function closeDb(): Promise<void> {
  if (dbPromise) (await dbPromise).close();
  dbPromise = null;
}

export async function putPhoto(p: Photo): Promise<void> {
  const db = await openDb();
  const tx = db.transaction('photos', 'readwrite');
  tx.objectStore('photos').put(p);
  await done(tx);
}

export async function getPhoto(id: string): Promise<Photo | undefined> {
  const db = await openDb();
  return req(db.transaction('photos').objectStore('photos').get(id));
}

/** 撮影日の古い順 */
export async function listPhotos(regionId?: RegionId): Promise<Photo[]> {
  const db = await openDb();
  const store = db.transaction('photos').objectStore('photos');
  const all: Photo[] = regionId
    ? await req(store.index('regionId').getAll(regionId))
    : await req(store.getAll());
  return all.sort((a, b) => a.takenAt - b.takenAt);
}

export async function deletePhoto(id: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(['photos', 'regions'], 'readwrite');
  tx.objectStore('photos').delete(id);
  const regions = tx.objectStore('regions');
  const all: Region[] = await req(regions.getAll());
  for (const r of all) {
    if (r.referencePhotoId === id) regions.put({ ...r, referencePhotoId: undefined });
  }
  await done(tx);
}

export async function getRegion(id: RegionId): Promise<Region> {
  const db = await openDb();
  const r: Region | undefined = await req(db.transaction('regions').objectStore('regions').get(id));
  return r ?? { id, name: REGIONS.find((x) => x.id === id)!.name };
}

export async function listRegions(): Promise<Region[]> {
  return Promise.all(REGIONS.map((r) => getRegion(r.id)));
}

export async function putRegion(r: Region): Promise<void> {
  const db = await openDb();
  const tx = db.transaction('regions', 'readwrite');
  tx.objectStore('regions').put(r);
  await done(tx);
}

const DEFAULT_SETTINGS: Settings = { threshold: {}, noiseBand: {} };

export async function getSettings(): Promise<Settings> {
  const db = await openDb();
  const s: Settings | undefined = await req(db.transaction('settings').objectStore('settings').get('main'));
  return { ...DEFAULT_SETTINGS, ...s, threshold: { ...s?.threshold }, noiseBand: { ...s?.noiseBand } };
}

export async function putSettings(s: Settings): Promise<void> {
  const db = await openDb();
  const tx = db.transaction('settings', 'readwrite');
  tx.objectStore('settings').put(s, 'main');
  await done(tx);
}

export async function updateSettings(patch: (s: Settings) => void): Promise<Settings> {
  const s = await getSettings();
  patch(s);
  await putSettings(s);
  return s;
}

export async function clearAll(): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(['photos', 'regions', 'settings'], 'readwrite');
  tx.objectStore('photos').clear();
  tx.objectStore('regions').clear();
  tx.objectStore('settings').clear();
  await done(tx);
}

/** Safari に消されにくくするため、永続保存の許可を求める */
export async function requestPersist(): Promise<boolean> {
  try {
    if (!navigator.storage?.persist) return false;
    if (await navigator.storage.persisted()) return true;
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}

export function newId(): string {
  return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
}
