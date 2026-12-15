// 画像処理の中身。DOM に依存しない純粋な関数だけを置き、Web Worker とテストの両方から使う。
import type { Point, Roi, Similarity } from '../types';

export interface Img {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export function makeImg(width: number, height: number): Img {
  return { width, height, data: new Uint8ClampedArray(width * height * 4) };
}

// ---------- 相似変換 ----------

/** 2点 p1,p2 を q1,q2 に移す相似変換。2点あれば回転・拡大・移動が1通りに決まる */
export function similarityFrom2Points(p1: Point, p2: Point, q1: Point, q2: Point): Similarity {
  const dpx = p2.x - p1.x;
  const dpy = p2.y - p1.y;
  const dqx = q2.x - q1.x;
  const dqy = q2.y - q1.y;
  const den = dpx * dpx + dpy * dpy;
  if (den < 1e-9) throw new Error('目印の2点が重なっています');
  // c = dq / dp (複素数の割り算)
  const a = (dqx * dpx + dqy * dpy) / den;
  const b = (dqy * dpx - dqx * dpy) / den;
  const tx = q1.x - (a * p1.x - b * p1.y);
  const ty = q1.y - (b * p1.x + a * p1.y);
  return { a, b, tx, ty };
}

export function applySimilarity(s: Similarity, p: Point): Point {
  return { x: s.a * p.x - s.b * p.y + s.tx, y: s.b * p.x + s.a * p.y + s.ty };
}

export function invertSimilarity(s: Similarity): Similarity {
  const den = s.a * s.a + s.b * s.b;
  const a = s.a / den;
  const b = -s.b / den;
  const tx = -(a * s.tx - b * s.ty);
  const ty = -(b * s.tx + a * s.ty);
  return { a, b, tx, ty };
}

export function similarityScale(s: Similarity): number {
  return Math.hypot(s.a, s.b);
}

export function similarityAngleDeg(s: Similarity): number {
  return (Math.atan2(s.b, s.a) * 180) / Math.PI;
}

// ---------- 前処理 ----------

/** 画像全体の平均で明るさと色を正規化する（各チャンネルの平均を target に合わせる） */
export function normalizeBrightness(src: Img, target = 128): Img {
  const { width, height, data } = src;
  const sum = [0, 0, 0];
  let n = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) continue;
    sum[0] += data[i];
    sum[1] += data[i + 1];
    sum[2] += data[i + 2];
    n++;
  }
  const out = makeImg(width, height);
  if (n === 0) {
    out.data.set(data);
    return out;
  }
  const gain = sum.map((s) => {
    const mean = s / n;
    return mean < 1 ? 1 : Math.min(4, Math.max(0.25, target / mean));
  });
  for (let i = 0; i < data.length; i += 4) {
    out.data[i] = data[i] * gain[0];
    out.data[i + 1] = data[i + 1] * gain[1];
    out.data[i + 2] = data[i + 2] * gain[2];
    out.data[i + 3] = data[i + 3];
  }
  return out;
}

// ---------- 位置合わせ ----------

/**
 * src を相似変換 T で基準写真の座標系に移した画像を作る。
 * T は「この写真の原寸座標 → 基準写真の原寸座標」。
 * srcScale = この写真の原寸幅 / src.width、refScale = 基準写真の原寸幅 / outW。
 * 写真の外にはみ出た画素は透明 (alpha=0) にし、指標の計算から外す。
 */
export function warpSimilarity(
  src: Img,
  srcScale: number,
  T: Similarity,
  outW: number,
  outH: number,
  refScale: number,
): Img {
  const inv = invertSimilarity(T);
  const out = makeImg(outW, outH);
  const { width: sw, height: sh, data: sd } = src;
  const od = out.data;
  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      const rx = (x + 0.5) * refScale;
      const ry = (y + 0.5) * refScale;
      const px = (inv.a * rx - inv.b * ry + inv.tx) / srcScale - 0.5;
      const py = (inv.b * rx + inv.a * ry + inv.ty) / srcScale - 0.5;
      const o = (y * outW + x) * 4;
      if (px < -0.5 || py < -0.5 || px > sw - 0.5 || py > sh - 0.5) continue;
      const x0 = Math.max(0, Math.min(sw - 1, Math.floor(px)));
      const y0 = Math.max(0, Math.min(sh - 1, Math.floor(py)));
      const x1 = Math.min(sw - 1, x0 + 1);
      const y1 = Math.min(sh - 1, y0 + 1);
      const fx = Math.max(0, Math.min(1, px - x0));
      const fy = Math.max(0, Math.min(1, py - y0));
      const i00 = (y0 * sw + x0) * 4;
      const i10 = (y0 * sw + x1) * 4;
      const i01 = (y1 * sw + x0) * 4;
      const i11 = (y1 * sw + x1) * 4;
      for (let c = 0; c < 4; c++) {
        const top = sd[i00 + c] * (1 - fx) + sd[i10 + c] * fx;
        const bot = sd[i01 + c] * (1 - fx) + sd[i11 + c] * fx;
        od[o + c] = top * (1 - fy) + bot * fy;
      }
    }
  }
  return out;
}

// ---------- 領域と指標 ----------

export function pointInPolygon(x: number, y: number, pts: Point[]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i];
    const b = pts[j];
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** 正規化座標の領域を w×h の画素マスクにする（1=領域内） */
export function roiMask(roi: Roi | undefined, w: number, h: number): Uint8Array {
  const m = new Uint8Array(w * h);
  if (!roi) return m.fill(1);
  if (roi.type === 'circle') {
    const cx = roi.cx * w;
    const cy = roi.cy * h;
    const r = roi.r * Math.min(w, h);
    const r2 = r * r;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const dx = x + 0.5 - cx;
        const dy = y + 0.5 - cy;
        if (dx * dx + dy * dy <= r2) m[y * w + x] = 1;
      }
  } else {
    const pts = roi.points.map((p) => ({ x: p.x * w, y: p.y * h }));
    if (pts.length < 3) return m;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) if (pointInPolygon(x + 0.5, y + 0.5, pts)) m[y * w + x] = 1;
  }
  return m;
}

export function gray(d: Uint8ClampedArray, i: number): number {
  return 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
}

/** 領域内（かつ写真の内側）の明るさのヒストグラム */
export function histogram(img: Img, mask: Uint8Array): { hist: Float64Array; total: number } {
  const hist = new Float64Array(256);
  let total = 0;
  const d = img.data;
  for (let p = 0, i = 0; p < mask.length; p++, i += 4) {
    if (!mask[p] || d[i + 3] === 0) continue;
    hist[Math.min(255, Math.round(gray(d, i)))]++;
    total++;
  }
  return { hist, total };
}

/** 大津の方法で明るい・暗いを分ける基準値を求める。基準写真で1回だけ使い、以後は固定する */
export function otsuThreshold(img: Img, mask: Uint8Array): number {
  const { hist, total } = histogram(img, mask);
  if (total === 0) return 128;
  let sumAll = 0;
  for (let t = 0; t < 256; t++) sumAll += t * hist[t];
  let wB = 0;
  let sumB = 0;
  let best = 0;
  let bestT = 128;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sumAll - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) {
      best = between;
      bestT = t;
    }
  }
  return bestT;
}

/** 頭皮の見える割合: 領域内で基準値より明るい画素の割合 (0..1) */
export function scalpRatio(img: Img, mask: Uint8Array, threshold: number): number {
  const { hist, total } = histogram(img, mask);
  if (total === 0) return NaN;
  let bright = 0;
  for (let t = Math.floor(threshold) + 1; t < 256; t++) bright += hist[t];
  return bright / total;
}

// ---------- 連写からの選択 ----------

/** ピントの鋭さ: ラプラシアンの分散。大きいほどブレが少ない */
export function sharpness(img: Img): number {
  const { width: w, height: h, data: d } = img;
  const g = new Float32Array(w * h);
  for (let p = 0, i = 0; p < g.length; p++, i += 4) g[p] = gray(d, i);
  let sum = 0;
  let sum2 = 0;
  let n = 0;
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const p = y * w + x;
      const lap = g[p - 1] + g[p + 1] + g[p - w] + g[p + w] - 4 * g[p];
      sum += lap;
      sum2 += lap * lap;
      n++;
    }
  if (n === 0) return 0;
  const mean = sum / n;
  return sum2 / n - mean * mean;
}

export function pickSharpest(imgs: Img[]): number {
  let best = 0;
  let bestV = -Infinity;
  imgs.forEach((im, i) => {
    const v = sharpness(im);
    if (v > bestV) {
      bestV = v;
      best = i;
    }
  });
  return best;
}

// ---------- 再現性 ----------

/**
 * 同じ日に撮り直した写真の指標から、ブレ幅を求める。
 * 比較画面では「2枚の差」をこの幅と比べるので、同じ状態を2回撮ったときの差が収まる幅にする:
 * 2枚の差の標準偏差は √2·σ なので、その2倍 (≒95%) の 2√2·σ と、
 * 実際に出た最大値−最小値 の大きい方。
 */
export function noiseBandFrom(values: number[]): number {
  const v = values.filter((x) => Number.isFinite(x));
  if (v.length < 2) throw new Error('ブレ幅を測るには同じ条件の写真が2枚以上必要です');
  const mean = v.reduce((s, x) => s + x, 0) / v.length;
  const sd = Math.sqrt(v.reduce((s, x) => s + (x - mean) ** 2, 0) / (v.length - 1));
  const range = Math.max(...v) - Math.min(...v);
  return Math.max(2 * Math.SQRT2 * sd, range);
}

/** 2つの値の差がブレ幅の内側なら「変化なし」 */
export function isWithinNoise(diff: number, band: number | undefined): boolean {
  return band !== undefined && Math.abs(diff) < band;
}

// ---------- まとめ ----------

export interface ProcessInput {
  /** この写真を作業サイズに縮小したもの */
  src: Img;
  /** この写真の原寸幅 / src.width */
  srcScale: number;
  /** この写真の原寸座標 → 基準写真の原寸座標。基準写真そのものなら恒等変換 */
  transform: Similarity;
  outW: number;
  outH: number;
  /** 基準写真の原寸幅 / outW */
  refScale: number;
  roi?: Roi;
  /** 固定した基準値。未設定なら大津の方法で求めて返す */
  threshold?: number;
}

export interface ProcessOutput {
  aligned: Img;
  threshold: number;
  scalpRatio: number;
}

export const IDENTITY: Similarity = { a: 1, b: 0, tx: 0, ty: 0 };

/** 正規化 → 位置合わせ → 指標 を通しで行う */
export function processPhoto(inp: ProcessInput): ProcessOutput {
  const norm = normalizeBrightness(inp.src);
  const aligned = warpSimilarity(norm, inp.srcScale, inp.transform, inp.outW, inp.outH, inp.refScale);
  const mask = roiMask(inp.roi, inp.outW, inp.outH);
  const threshold = inp.threshold ?? otsuThreshold(aligned, mask);
  return { aligned, threshold, scalpRatio: scalpRatio(aligned, mask, threshold) };
}
