// テスト1 指標の計算: 白と黒の割合がわかっている合成画像で、割合が合うか確かめる
import { describe, expect, it } from 'vitest';
import { IDENTITY, makeImg, otsuThreshold, processPhoto, roiMask, scalpRatio } from '../src/imaging/core';
import { fill, rng } from './synth';

describe('頭皮の見える割合', () => {
  it('白30%・黒70%の画像で 0.30 になる', () => {
    const w = 100;
    const h = 100;
    // 先頭 3000 画素を白、残りを黒にしてから並べ替える
    const r = rng(7);
    const order = Array.from({ length: w * h }, (_, i) => i).sort(() => r() - 0.5);
    const white = new Set(order.slice(0, 3000));
    const img = fill(makeImg(w, h), (x, y) => (white.has(y * w + x) ? [230, 220, 210] : [30, 25, 20]));
    expect(scalpRatio(img, roiMask(undefined, w, h), 128)).toBeCloseTo(0.3, 10);
  });

  it('円の領域の中だけで数える', () => {
    const w = 200;
    const h = 200;
    // 左半分が白、右半分が黒。中心の円ならちょうど半分
    const img = fill(makeImg(w, h), (x) => (x < 100 ? [240, 240, 240] : [10, 10, 10]));
    const mask = roiMask({ type: 'circle', cx: 0.5, cy: 0.5, r: 0.3 }, w, h);
    expect(scalpRatio(img, mask, 128)).toBeCloseTo(0.5, 2);
    // 左側だけにかかる円なら 100%
    const left = roiMask({ type: 'circle', cx: 0.25, cy: 0.5, r: 0.2 }, w, h);
    expect(scalpRatio(img, left, 128)).toBe(1);
  });

  it('多角形の領域の中だけで数える', () => {
    const w = 100;
    const h = 100;
    const img = fill(makeImg(w, h), (_x, y) => (y < 25 ? [240, 240, 240] : [10, 10, 10]));
    // 上半分の長方形 → そのうち半分（y<25）が白
    const mask = roiMask(
      { type: 'polygon', points: [ { x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 0.5 }, { x: 0, y: 0.5 } ] },
      w,
      h,
    );
    expect(scalpRatio(img, mask, 128)).toBeCloseTo(0.5, 2);
  });

  it('大津の方法が明暗の間の基準値を選ぶ', () => {
    const img = fill(makeImg(50, 50), (x) => (x < 20 ? [200, 200, 200] : [40, 40, 40]));
    const t = otsuThreshold(img, roiMask(undefined, 50, 50));
    expect(t).toBeGreaterThanOrEqual(40);
    expect(t).toBeLessThan(200);
  });

  it('明るさの正規化を通しても割合は変わらない（暗く写った写真でも同じ値）', () => {
    const w = 120;
    const h = 120;
    const r = rng(3);
    const pattern = Array.from({ length: w * h }, () => r() < 0.25);
    const make = (gain: number) =>
      fill(makeImg(w, h), (x, y) => (pattern[y * w + x] ? [220 * gain, 210 * gain, 200 * gain] : [35 * gain, 30 * gain, 28 * gain]));
    const base = { srcScale: 1, transform: IDENTITY, outW: w, outH: h, refScale: 1, threshold: 128 };
    const bright = processPhoto({ ...base, src: make(1) });
    const dark = processPhoto({ ...base, src: make(0.6) });
    expect(bright.scalpRatio).toBeCloseTo(0.25, 1);
    expect(dark.scalpRatio).toBeCloseTo(bright.scalpRatio, 10);
  });
});
