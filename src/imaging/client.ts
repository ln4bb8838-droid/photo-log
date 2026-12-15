// 画面側から画像処理を呼ぶための窓口。画素の計算は Web Worker に任せる。
import { getPhoto, getRegion, getSettings, listPhotos, putPhoto, updateSettings } from '../db';
import type { Photo, RegionId } from '../types';
import { IDENTITY, similarityFrom2Points, type Img, type ProcessInput, type ProcessOutput } from './core';
import type { WorkerRequest } from './worker';

/** 処理用に長辺をこのサイズまで縮小する */
export const WORK_SIZE = 1024;

let worker: Worker | null = null;
let seq = 0;
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

function getWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = (e: MessageEvent<{ id: number; ok: boolean; result?: unknown; error?: string }>) => {
    const p = pending.get(e.data.id);
    if (!p) return;
    pending.delete(e.data.id);
    if (e.data.ok) p.resolve(e.data.result);
    else p.reject(new Error(e.data.error));
  };
  return worker;
}

type Dist<T> = T extends unknown ? Omit<T, 'id'> : never;

function call<T>(msg: Dist<WorkerRequest>, transfer: Transferable[] = []): Promise<T> {
  const id = ++seq;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
    getWorker().postMessage({ ...msg, id }, transfer);
  });
}

export function loadImage(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('画像を読み込めませんでした'));
    };
    img.src = url;
  });
}

export function fitSize(w: number, h: number, long: number): { w: number; h: number } {
  const s = Math.min(1, long / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * s)), h: Math.max(1, Math.round(h * s)) };
}

export function drawToImg(src: CanvasImageSource, sw: number, sh: number, w: number, h: number): Img {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(src, 0, 0, sw, sh, 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h);
  return { width: w, height: h, data: d.data };
}

export function imgToBlob(img: Img, quality = 0.9): Promise<Blob> {
  const c = document.createElement('canvas');
  c.width = img.width;
  c.height = img.height;
  c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
  return canvasToBlob(c, quality);
}

export function canvasToBlob(c: HTMLCanvasElement, quality = 0.9): Promise<Blob> {
  return new Promise((resolve, reject) =>
    c.toBlob((b) => (b ? resolve(b) : reject(new Error('画像を作れませんでした'))), 'image/jpeg', quality),
  );
}

export async function makeThumb(source: CanvasImageSource, w: number, h: number): Promise<Blob> {
  const t = fitSize(w, h, 320);
  const c = document.createElement('canvas');
  c.width = t.w;
  c.height = t.h;
  c.getContext('2d')!.drawImage(source, 0, 0, t.w, t.h);
  return canvasToBlob(c, 0.8);
}

export function pickSharpest(imgs: Img[]): Promise<number> {
  return call<number>({ kind: 'sharpest', imgs });
}

async function workingImg(p: Photo): Promise<{ img: Img; scale: number }> {
  const el = await loadImage(p.image);
  const { w, h } = fitSize(el.naturalWidth, el.naturalHeight, WORK_SIZE);
  return { img: drawToImg(el, el.naturalWidth, el.naturalHeight, w, h), scale: el.naturalWidth / w };
}

/**
 * 原寸の写真から、正規化・位置合わせ・指標の計算をやり直して保存する。
 * 目印がない写真は位置合わせ前の状態のまま（aligned と指標を消す）にする。
 */
export async function reprocessPhoto(photoId: string): Promise<Photo | undefined> {
  const photo = await getPhoto(photoId);
  if (!photo) return undefined;
  const region = await getRegion(photo.regionId);
  const ref = region.referencePhotoId ? await getPhoto(region.referencePhotoId) : undefined;
  const isRef = ref?.id === photo.id;
  let transform = isRef ? IDENTITY : undefined;
  if (!isRef && ref?.landmarks && photo.landmarks) {
    try {
      transform = similarityFrom2Points(photo.landmarks[0], photo.landmarks[1], ref.landmarks[0], ref.landmarks[1]);
    } catch {
      transform = undefined;
    }
  }
  if (!ref || !transform) {
    const { aligned: _a, transform: _t, ...rest } = photo;
    const cleared: Photo = { ...rest, metrics: {} };
    await putPhoto(cleared);
    return cleared;
  }
  const settings = await getSettings();
  const out = fitSize(ref.width, ref.height, WORK_SIZE);
  const { img, scale } = await workingImg(photo);
  const input: ProcessInput = {
    src: img,
    srcScale: scale,
    transform,
    outW: out.w,
    outH: out.h,
    refScale: ref.width / out.w,
    roi: region.roi,
    threshold: settings.threshold[photo.regionId],
  };
  if (input.threshold === undefined && region.roi) {
    input.threshold = await ensureThreshold(photo.regionId);
  }
  const res = await call<ProcessOutput>({ kind: 'process', input }, [img.data.buffer]);
  const updated: Photo = {
    ...photo,
    transform,
    aligned: await imgToBlob(res.aligned),
    metrics: region.roi ? { scalpRatio: res.scalpRatio } : {},
  };
  await putPhoto(updated);
  return updated;
}

/** 基準写真の領域内で大津の方法により基準値を決め、設定に固定する */
export async function ensureThreshold(regionId: RegionId, force = false): Promise<number | undefined> {
  const settings = await getSettings();
  if (!force && settings.threshold[regionId] !== undefined) return settings.threshold[regionId];
  const region = await getRegion(regionId);
  const ref = region.referencePhotoId ? await getPhoto(region.referencePhotoId) : undefined;
  if (!ref || !region.roi) return undefined;
  const out = fitSize(ref.width, ref.height, WORK_SIZE);
  const { img, scale } = await workingImg(ref);
  const res = await call<ProcessOutput>(
    {
      kind: 'process',
      input: { src: img, srcScale: scale, transform: IDENTITY, outW: out.w, outH: out.h, refScale: ref.width / out.w, roi: region.roi },
    },
    [img.data.buffer],
  );
  await updateSettings((s) => {
    s.threshold[regionId] = res.threshold;
  });
  return res.threshold;
}

/** 部位の全写真を計算し直す（基準写真・領域・基準値を変えたとき） */
export async function reprocessRegion(regionId: RegionId, onProgress?: (done: number, total: number) => void) {
  const photos = await listPhotos(regionId);
  let n = 0;
  for (const p of photos) {
    await reprocessPhoto(p.id);
    onProgress?.(++n, photos.length);
  }
}
