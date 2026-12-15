// 書き出しと読み込み。写真と数値を1つの zip にまとめる（暗号化なし）。
import { clearAll, getSettings, listPhotos, listRegions, putPhoto, putRegion, putSettings } from './db';
import type { Photo, Region, Settings } from './types';
import { createZip, readZip, type ZipEntry } from './zip';

const FORMAT = 'photo-log-backup';
const FORMAT_VERSION = 1;

type PhotoMeta = Omit<Photo, 'image' | 'thumb' | 'aligned'> & { hasAligned: boolean };

interface Manifest {
  format: string;
  version: number;
  exportedAt: number;
  photos: PhotoMeta[];
  regions: Region[];
  settings: Settings;
}

async function bytes(b: Blob): Promise<Uint8Array> {
  return new Uint8Array(await b.arrayBuffer());
}

export async function exportZip(now = Date.now()): Promise<Uint8Array> {
  const photos = await listPhotos();
  const regions = await listRegions();
  const settings = await getSettings();
  const entries: ZipEntry[] = [];
  const metas: PhotoMeta[] = [];
  for (const p of photos) {
    const { image, thumb, aligned, ...rest } = p;
    metas.push({ ...rest, hasAligned: !!aligned });
    entries.push({ name: `images/${p.id}.jpg`, data: await bytes(image) });
    entries.push({ name: `thumbs/${p.id}.jpg`, data: await bytes(thumb) });
    if (aligned) entries.push({ name: `aligned/${p.id}.jpg`, data: await bytes(aligned) });
  }
  const manifest: Manifest = {
    format: FORMAT,
    version: FORMAT_VERSION,
    exportedAt: now,
    photos: metas,
    regions,
    settings: { ...settings, lastExportAt: now },
  };
  entries.unshift({ name: 'data.json', data: new TextEncoder().encode(JSON.stringify(manifest, null, 1)) });
  return createZip(entries, new Date(now));
}

/** zip の中身で端末のデータを置き換える */
export async function importZip(buf: Uint8Array): Promise<{ photos: number }> {
  const entries = readZip(buf);
  const byName = new Map(entries.map((e) => [e.name, e.data]));
  const json = byName.get('data.json');
  if (!json) throw new Error('data.json が見つかりません。このアプリで書き出した zip を選んでください');
  const m = JSON.parse(new TextDecoder().decode(json)) as Manifest;
  if (m.format !== FORMAT) throw new Error('このアプリで書き出した zip ではありません');
  if (m.version > FORMAT_VERSION) throw new Error('新しい版のアプリで書き出された zip です');
  const jpeg = (d: Uint8Array) => new Blob([d as BlobPart], { type: 'image/jpeg' });
  // 先に全部そろっているか確かめてから消す
  const photos: Photo[] = m.photos.map(({ hasAligned, ...meta }) => {
    const image = byName.get(`images/${meta.id}.jpg`);
    const thumb = byName.get(`thumbs/${meta.id}.jpg`);
    if (!image || !thumb) throw new Error(`写真 ${meta.id} が zip に入っていません`);
    const aligned = hasAligned ? byName.get(`aligned/${meta.id}.jpg`) : undefined;
    return { ...meta, image: jpeg(image), thumb: jpeg(thumb), ...(aligned ? { aligned: jpeg(aligned) } : {}) };
  });
  await clearAll();
  for (const p of photos) await putPhoto(p);
  for (const r of m.regions) await putRegion(r);
  await putSettings(m.settings);
  return { photos: photos.length };
}

export function backupFileName(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `photo-log-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}.zip`;
}

/** 最後の書き出しから30日たったら催促する */
export const EXPORT_REMIND_DAYS = 30;

export function needsExportReminder(
  settings: Settings,
  oldestPhotoAt: number | undefined,
  now = Date.now(),
): boolean {
  if (oldestPhotoAt === undefined) return false;
  const since = settings.lastExportAt ?? oldestPhotoAt;
  return now - since >= EXPORT_REMIND_DAYS * 86400_000;
}
