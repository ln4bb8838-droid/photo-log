// テスト2 位置合わせ: 同じ写真を回転・拡大した画像が、元の位置に戻るか確かめる
import { describe, expect, it } from 'vitest';
import {
  applySimilarity,
  invertSimilarity,
  similarityAngleDeg,
  similarityFrom2Points,
  similarityScale,
  warpSimilarity,
  type Img,
} from '../src/imaging/core';
import type { Similarity } from '../src/types';
import { meanAbsDiff, scalpLike } from './synth';

function rotScale(deg: number, s: number, tx: number, ty: number): Similarity {
  const t = (deg * Math.PI) / 180;
  return { a: s * Math.cos(t), b: s * Math.sin(t), tx, ty };
}

describe('相似変換', () => {
  it('2点から回転・拡大・移動が1通りに決まる', () => {
    const T = rotScale(17, 1.2, 30, -12);
    const p1 = { x: 10, y: 20 };
    const p2 = { x: 120, y: 80 };
    const est = similarityFrom2Points(p1, p2, applySimilarity(T, p1), applySimilarity(T, p2));
    expect(est.a).toBeCloseTo(T.a, 10);
    expect(est.b).toBeCloseTo(T.b, 10);
    expect(est.tx).toBeCloseTo(T.tx, 10);
    expect(est.ty).toBeCloseTo(T.ty, 10);
    expect(similarityAngleDeg(est)).toBeCloseTo(17, 8);
    expect(similarityScale(est)).toBeCloseTo(1.2, 10);
  });

  it('逆変換で元に戻る', () => {
    const T = rotScale(-33, 0.8, 5, 9);
    const p = { x: 42, y: -7 };
    const back = applySimilarity(invertSimilarity(T), applySimilarity(T, p));
    expect(back.x).toBeCloseTo(p.x, 10);
    expect(back.y).toBeCloseTo(p.y, 10);
  });

  it('2点が重なっているとエラー', () => {
    expect(() => similarityFrom2Points({ x: 1, y: 1 }, { x: 1, y: 1 }, { x: 0, y: 0 }, { x: 5, y: 5 })).toThrow();
  });
});

describe('画像の位置合わせ', () => {
  const W = 240;
  const H = 320;
  const ref = scalpLike(W, H, 0.35, 11);
  const q1 = { x: 120, y: 150 }; // 基準写真の目印（つむじ）
  const q2 = { x: 130, y: 60 }; // 基準写真の目印（前方の点）
  const center = (x: number, y: number) => Math.hypot(x - W / 2, y - H / 2) < 70;

  function shoot(T: Similarity): { photo: Img; p1: { x: number; y: number }; p2: { x: number; y: number } } {
    // T: 写真 → 基準 となるように、基準画像から「回転・拡大して撮った写真」を作る
    const photo = warpSimilarity(ref, 1, invertSimilarity(T), W, H, 1);
    const inv = invertSimilarity(T);
    return { photo, p1: applySimilarity(inv, q1), p2: applySimilarity(inv, q2) };
  }

  for (const [deg, s, tx, ty] of [
    [12, 1.15, 14, -9],
    [-8, 0.9, -10, 6],
    [25, 1.05, 3, 3],
  ] as const) {
    it(`回転${deg}°・拡大${s}倍の写真が元の位置に戻る`, () => {
      const T = rotScale(deg, s, tx, ty);
      const { photo, p1, p2 } = shoot(T);
      // 位置合わせ前は大きくずれている
      expect(meanAbsDiff(photo, ref, center)).toBeGreaterThan(10);
      const est = similarityFrom2Points(p1, p2, q1, q2);
      const aligned = warpSimilarity(photo, 1, est, W, H, 1);
      // 2回の補間による誤差だけが残る
      expect(meanAbsDiff(aligned, ref, center)).toBeLessThan(4);
    });
  }

  it('目印が1画素ずれても、ほぼ元に戻る', () => {
    const T = rotScale(10, 1.1, 8, -4);
    const { photo, p1, p2 } = shoot(T);
    const est = similarityFrom2Points({ x: p1.x + 1, y: p1.y - 1 }, { x: p2.x - 1, y: p2.y + 1 }, q1, q2);
    const aligned = warpSimilarity(photo, 1, est, W, H, 1);
    expect(meanAbsDiff(aligned, ref, center)).toBeLessThan(12);
  });

  it('縮小した作業画像と原寸座標の組み合わせでも戻る', () => {
    // 写真の原寸は作業画像の2倍とみなす（srcScale=2）。目印・変換は原寸座標
    const T = rotScale(-15, 1.0, 0, 0);
    const { photo, p1, p2 } = shoot(T);
    const est = similarityFrom2Points(
      { x: p1.x * 2, y: p1.y * 2 },
      { x: p2.x * 2, y: p2.y * 2 },
      { x: q1.x * 2, y: q1.y * 2 },
      { x: q2.x * 2, y: q2.y * 2 },
    );
    const aligned = warpSimilarity(photo, 2, est, W, H, 2);
    expect(meanAbsDiff(aligned, ref, center)).toBeLessThan(4);
  });
});
