// テスト用の合成画像。実際の写真や個人情報は使わない。
import { makeImg, type Img } from '../src/imaging/core';

/** 決まった乱数（再現できるように） */
export function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

export function fill(img: Img, f: (x: number, y: number) => [number, number, number]): Img {
  for (let y = 0; y < img.height; y++)
    for (let x = 0; x < img.width; x++) {
      const [r, g, b] = f(x, y);
      const i = (y * img.width + x) * 4;
      img.data[i] = r;
      img.data[i + 1] = g;
      img.data[i + 2] = b;
      img.data[i + 3] = 255;
    }
  return img;
}

/**
 * 頭皮（明るい）と髪（暗い）の模様に見立てた画像。
 * 滑らかな模様なので、位置合わせ後の比較に向く。scalp は頭皮の見える量の目安 (0..1)。
 */
export function scalpLike(w: number, h: number, scalp = 0.35, seed = 1): Img {
  const r = rng(seed);
  const blobs = Array.from({ length: 40 }, () => ({ x: r() * w, y: r() * h, s: 6 + r() * 18 }));
  return fill(makeImg(w, h), (x, y) => {
    // 中心ほど頭皮が見える（つむじのイメージ）+ ランダムな斑点
    const d = Math.hypot(x - w / 2, y - h / 2) / (Math.min(w, h) / 2);
    let v = (1 - d) * scalp * 2.2 + 0.15 * Math.sin(x / 5) * Math.cos(y / 7);
    for (const b of blobs) v += 0.25 * Math.exp(-((x - b.x) ** 2 + (y - b.y) ** 2) / (2 * b.s * b.s));
    const g = v > 0.5 ? 200 + 30 * Math.min(1, v - 0.5) : 30 + 40 * Math.max(0, v);
    return [g * 1.05, g * 0.95, g * 0.85];
  });
}

export function meanAbsDiff(a: Img, b: Img, region: (x: number, y: number) => boolean): number {
  let sum = 0;
  let n = 0;
  for (let y = 0; y < a.height; y++)
    for (let x = 0; x < a.width; x++) {
      if (!region(x, y)) continue;
      const i = (y * a.width + x) * 4;
      if (a.data[i + 3] === 0 || b.data[i + 3] === 0) continue;
      sum += Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) + Math.abs(a.data[i + 2] - b.data[i + 2]);
      n += 3;
    }
  return sum / n;
}
