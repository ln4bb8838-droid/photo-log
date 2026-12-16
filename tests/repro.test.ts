// テスト3 再現性: 同じ日に数回撮り直したときの指標のばらつきの幅を測る（合成画像で手順を確かめる）
import { describe, expect, it } from 'vitest';
import {
  applySimilarity,
  invertSimilarity,
  isWithinNoise,
  noiseBandFrom,
  otsuThreshold,
  processPhoto,
  roiMask,
  similarityFrom2Points,
  warpSimilarity,
  normalizeBrightness,
  type Img,
} from '../src/imaging/core';
import type { Roi, Similarity } from '../src/types';
import { rng, scalpLike } from './synth';

const W = 240;
const H = 320;
const roi: Roi = { type: 'circle', cx: 0.5, cy: 0.5, r: 0.28 };
const q1 = { x: 120, y: 160 };
const q2 = { x: 125, y: 70 };

function retake(ref: Img, r: () => number) {
  // 撮り直しのたびに少しずつ角度・距離・位置・明るさが変わる
  const deg = (r() - 0.5) * 4;
  const s = 1 + (r() - 0.5) * 0.04;
  const t = (deg * Math.PI) / 180;
  const T: Similarity = { a: s * Math.cos(t), b: s * Math.sin(t), tx: (r() - 0.5) * 8, ty: (r() - 0.5) * 8 };
  const inv = invertSimilarity(T);
  const photo = warpSimilarity(ref, 1, inv, W, H, 1);
  const gain = 0.85 + r() * 0.3;
  for (let i = 0; i < photo.data.length; i += 4) for (let c = 0; c < 3; c++) photo.data[i + c] *= gain;
  // 目印は手で打つので 1 画素程度ずれる
  const jit = () => (r() - 0.5) * 2;
  const p1 = applySimilarity(inv, q1);
  const p2 = applySimilarity(inv, q2);
  return { photo, p1: { x: p1.x + jit(), y: p1.y + jit() }, p2: { x: p2.x + jit(), y: p2.y + jit() } };
}

function measure(threshold: number, shot: ReturnType<typeof retake>) {
  const T = similarityFrom2Points(shot.p1, shot.p2, q1, q2);
  return processPhoto({ src: shot.photo, srcScale: 1, transform: T, outW: W, outH: H, refScale: 1, roi, threshold }).scalpRatio;
}

describe('再現性とブレ幅', () => {
  const ref = scalpLike(W, H, 0.35, 5);
  // 基準値は基準写真で決めて固定する
  const threshold = otsuThreshold(normalizeBrightness(ref), roiMask(roi, W, H));

  it('撮り直し5回のブレ幅が小さく、その中の差は「変化なし」になる', () => {
    const r = rng(99);
    const values = Array.from({ length: 5 }, () => measure(threshold, retake(ref, r)));
    const band = noiseBandFrom(values);
    expect(band).toBeGreaterThan(0);
    expect(band).toBeLessThan(0.04);
    // どの2枚の差もブレ幅の内側（＝変化なし）
    for (const a of values) for (const b of values) expect(Math.abs(a - b) <= band).toBe(true);
  });

  it('頭皮の見える量が実際に増えた写真は、ブレ幅を超えて「変化あり」になる', () => {
    const r = rng(42);
    const values = Array.from({ length: 5 }, () => measure(threshold, retake(ref, r)));
    const band = noiseBandFrom(values);
    const thinner = scalpLike(W, H, 0.5, 5);
    const v = measure(threshold, retake(thinner, r));
    const diff = v - values[0];
    expect(diff).toBeGreaterThan(0);
    expect(isWithinNoise(diff, band)).toBe(false);
  });

  it('ブレ幅の求め方', () => {
    expect(noiseBandFrom([0.3, 0.3, 0.3])).toBe(0);
    // 2√2σ と 範囲 の大きい方。2枚なら σ = 範囲/√2 なので 2√2σ = 2×範囲
    expect(noiseBandFrom([0.3, 0.32])).toBeCloseTo(0.04, 10);
    // 外れが1つある場合は範囲の方が効く
    const v = [0.3, 0.3, 0.3, 0.3, 0.3, 0.3, 0.3, 0.3, 0.3, 0.33];
    expect(noiseBandFrom(v)).toBeCloseTo(0.03, 10);
    expect(() => noiseBandFrom([0.3])).toThrow();
    expect(isWithinNoise(0.01, undefined)).toBe(false);
  });
});
