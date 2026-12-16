// テスト5 データ: 書き出し、全削除、読み込みの順で元に戻るか確かめる
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { exportZip, importZip, needsExportReminder } from '../src/backup';
import { clearAll, getSettings, listPhotos, listRegions, putPhoto, putRegion, putSettings } from '../src/db';
import type { Photo } from '../src/types';
import { crc32, createZip, readZip } from '../src/zip';

const bytes = (...n: number[]) => new Uint8Array(n);
const jpeg = (seed: number, len = 64) => new Blob([Uint8Array.from({ length: len }, (_, i) => (i * 31 + seed) & 255)], { type: 'image/jpeg' });

async function blobBytes(b: Blob) {
  return Array.from(new Uint8Array(await b.arrayBuffer()));
}

describe('zip', () => {
  it('CRC32 が正しい', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
  });
  it('書いて読むと同じ中身になる', () => {
    const entries = [
      { name: 'data.json', data: new TextEncoder().encode('{"a":1}') },
      { name: 'images/日本語.jpg', data: bytes(1, 2, 3, 255) },
      { name: 'empty', data: bytes() },
    ];
    const back = readZip(createZip(entries));
    expect(back.map((e) => e.name)).toEqual(entries.map((e) => e.name));
    back.forEach((e, i) => expect(Array.from(e.data)).toEqual(Array.from(entries[i].data)));
  });
  it('壊れた zip はエラー', () => {
    const z = createZip([{ name: 'a', data: bytes(1, 2, 3) }]);
    z[30 + 1] ^= 0xff; // 中身を壊す
    expect(() => readZip(z)).toThrow();
    expect(() => readZip(bytes(1, 2, 3))).toThrow();
  });
});

describe('書き出し → 全削除 → 読み込み', () => {
  beforeEach(async () => {
    await clearAll();
  });

  it('写真・領域・設定が元に戻る', async () => {
    const p1: Photo = {
      id: 'p1',
      takenAt: 1_700_000_000_000,
      regionId: 'crown',
      image: jpeg(1, 200),
      width: 1920,
      height: 1440,
      thumb: jpeg(2),
      aligned: jpeg(3),
      landmarks: [ { x: 100, y: 200 }, { x: 300, y: 50 } ],
      transform: { a: 1, b: 0, tx: 0, ty: 0 },
      metrics: { scalpRatio: 0.3123 },
      selfScore: 3,
      note: '洗面所・整髪料なし',
      conditions: { washed: true, light: 'usual' },
      tilt: { beta: 1.5, gamma: -2 },
    };
    const p2: Photo = {
      id: 'p2',
      takenAt: 1_700_600_000_000,
      regionId: 'hairline',
      image: jpeg(4, 150),
      width: 1440,
      height: 1920,
      thumb: jpeg(5),
      metrics: {},
      note: '',
      conditions: { washed: false, light: 'other' },
    };
    await putPhoto(p1);
    await putPhoto(p2);
    await putRegion({ id: 'crown', name: '頭頂部', referencePhotoId: 'p1', roi: { type: 'circle', cx: 0.5, cy: 0.4, r: 0.25 } });
    await putSettings({ startDate: '2026-10-01', threshold: { crown: 117 }, noiseBand: { crown: 0.012 } });

    const zip = await exportZip(1_701_000_000_000);
    await clearAll();
    expect(await listPhotos()).toHaveLength(0);
    expect((await getSettings()).startDate).toBeUndefined();

    const r = await importZip(zip);
    expect(r.photos).toBe(2);
    const photos = await listPhotos();
    expect(photos.map((p) => p.id)).toEqual(['p1', 'p2']);
    const [b1, b2] = photos;
    const { image: _i, thumb: _t, aligned: _a, ...m1 } = p1;
    const { image: _i2, thumb: _t2, ...m2 } = p2;
    expect({ ...b1, image: undefined, thumb: undefined, aligned: undefined }).toEqual({ ...m1, image: undefined, thumb: undefined, aligned: undefined });
    expect({ ...b2, image: undefined, thumb: undefined }).toEqual({ ...m2, image: undefined, thumb: undefined });
    expect(b2.aligned).toBeUndefined();
    expect(await blobBytes(b1.image)).toEqual(await blobBytes(p1.image));
    expect(await blobBytes(b1.thumb)).toEqual(await blobBytes(p1.thumb));
    expect(await blobBytes(b1.aligned!)).toEqual(await blobBytes(p1.aligned!));
    expect(await blobBytes(b2.image)).toEqual(await blobBytes(p2.image));

    const regions = await listRegions();
    expect(regions.find((x) => x.id === 'crown')).toEqual({ id: 'crown', name: '頭頂部', referencePhotoId: 'p1', roi: { type: 'circle', cx: 0.5, cy: 0.4, r: 0.25 } });
    const s = await getSettings();
    expect(s).toEqual({ startDate: '2026-10-01', threshold: { crown: 117 }, noiseBand: { crown: 0.012 }, lastExportAt: 1_701_000_000_000 });
  });

  it('このアプリの zip でなければ読み込まず、データも消さない', async () => {
    await putSettings({ startDate: '2026-01-01', threshold: {}, noiseBand: {} });
    await expect(importZip(createZip([{ name: 'x.txt', data: bytes(1) }]))).rejects.toThrow();
    expect((await getSettings()).startDate).toBe('2026-01-01');
  });
});

describe('書き出しの催促', () => {
  const day = 86400_000;
  const now = 100 * day;
  it('写真がなければ催促しない', () => {
    expect(needsExportReminder({ threshold: {}, noiseBand: {} }, undefined, now)).toBe(false);
  });
  it('最後の書き出しから30日で催促する', () => {
    expect(needsExportReminder({ threshold: {}, noiseBand: {}, lastExportAt: now - 29 * day }, 0, now)).toBe(false);
    expect(needsExportReminder({ threshold: {}, noiseBand: {}, lastExportAt: now - 30 * day }, 0, now)).toBe(true);
  });
  it('一度も書き出していなければ最初の写真から30日で催促する', () => {
    expect(needsExportReminder({ threshold: {}, noiseBand: {} }, now - 10 * day, now)).toBe(false);
    expect(needsExportReminder({ threshold: {}, noiseBand: {} }, now - 31 * day, now)).toBe(true);
  });
});
