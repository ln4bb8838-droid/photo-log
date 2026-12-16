// グラフ画面: 指標の推移を SVG の折れ線で表示する（外部ライブラリなし）。
import { getSettings, listPhotos } from '../db';
import { state } from '../state';
import type { Photo } from '../types';
import { regionName } from '../types';
import { clear, fmtDate, fmtPct, h, regionPicker, scoreStars } from '../ui';

const NS = 'http://www.w3.org/2000/svg';

function s<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}, text?: string) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  if (text !== undefined) el.textContent = text;
  return el;
}

interface Series {
  photos: Photo[];
  value: (p: Photo) => number | undefined;
  yMin: number;
  yMax: number;
  yTicks: number[];
  yLabel: (v: number) => string;
  band?: number;
}

function chart(
  ser: Series,
  xMin: number,
  xMax: number,
  startDate: number | undefined,
  onPick: (p: Photo) => void,
): SVGSVGElement {
  const W = 360;
  const H = 220;
  const L = 44;
  const R = 12;
  const T = 14;
  const B = 30;
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img' });
  const x = (t: number) => L + ((t - xMin) / Math.max(1, xMax - xMin)) * (W - L - R);
  const y = (v: number) => T + (1 - (v - ser.yMin) / (ser.yMax - ser.yMin)) * (H - T - B);

  for (const v of ser.yTicks) {
    svg.append(s('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), class: 'grid' }));
    svg.append(s('text', { x: L - 6, y: y(v) + 4, 'text-anchor': 'end', class: 'axis' }, ser.yLabel(v)));
  }
  // x 軸の目盛り（最大5つ）
  const n = 4;
  for (let i = 0; i <= n; i++) {
    const t = xMin + ((xMax - xMin) * i) / n;
    const d = new Date(t);
    svg.append(s('text', { x: x(t), y: H - 10, 'text-anchor': 'middle', class: 'axis' }, `${d.getMonth() + 1}/${d.getDate()}`));
  }
  if (startDate !== undefined && startDate >= xMin && startDate <= xMax) {
    svg.append(s('line', { x1: x(startDate), x2: x(startDate), y1: T, y2: H - B, class: 'start' }));
    svg.append(s('text', { x: x(startDate) + 4, y: T + 10, class: 'start-label' }, '服薬開始'));
  }
  const pts = ser.photos
    .map((p) => ({ p, v: ser.value(p) }))
    .filter((d): d is { p: Photo; v: number } => d.v !== undefined && Number.isFinite(d.v));
  if (pts.length) {
    if (ser.band !== undefined) {
      // ブレ幅を薄い帯で表示（この中の上下は「変化なし」）
      const up = pts.map((d) => `${x(d.p.takenAt)},${y(Math.min(ser.yMax, d.v + ser.band!))}`);
      const dn = pts.map((d) => `${x(d.p.takenAt)},${y(Math.max(ser.yMin, d.v - ser.band!))}`).reverse();
      svg.append(s('polygon', { points: [...up, ...dn].join(' '), class: 'band' }));
    }
    svg.append(s('polyline', { points: pts.map((d) => `${x(d.p.takenAt)},${y(d.v)}`).join(' '), class: 'line' }));
    for (const d of pts) {
      const cx = x(d.p.takenAt);
      const cy = y(d.v);
      const hollow = d.p.conditions.light === 'other';
      const cls = 'pt' + (hollow ? ' hollow' : '');
      // 洗髪後は四角、それ以外は丸。別の照明は白抜き
      const mark = d.p.conditions.washed
        ? s('rect', { x: cx - 4.5, y: cy - 4.5, width: 9, height: 9, class: cls })
        : s('circle', { cx, cy, r: 5, class: cls });
      const hit = s('circle', { cx, cy, r: 14, class: 'hit' });
      hit.addEventListener('click', () => onPick(d.p));
      svg.append(mark, hit);
    }
  }
  return svg;
}

export function graphView(root: HTMLElement): () => void {
  const body = h('div');

  async function render() {
    clear(body);
    const photos = await listPhotos(state.region);
    const settings = await getSettings();
    const startDate = settings.startDate ? new Date(settings.startDate + 'T00:00:00').getTime() : undefined;
    const detail = h('p', { class: 'small pick-detail' }, '点をタップすると詳しく表示します。');
    const onPick = (p: Photo) => {
      detail.textContent = `${fmtDate(p.takenAt, true)}  頭皮の見える割合 ${fmtPct(p.metrics.scalpRatio)}  ${scoreStars(p.selfScore)}  ${
        p.conditions.washed ? '洗髪後 ' : ''
      }${p.conditions.light === 'other' ? '別の照明 ' : ''}${p.note}`;
    };
    if (photos.length === 0) {
      body.append(h('p', { class: 'muted' }, `${regionName(state.region)}の写真はまだありません。`));
      return;
    }
    const times = photos.map((p) => p.takenAt);
    if (startDate !== undefined) times.push(startDate);
    let xMin = Math.min(...times);
    let xMax = Math.max(...times);
    if (xMax - xMin < 7 * 86400_000) {
      const mid = (xMin + xMax) / 2;
      xMin = mid - 3.5 * 86400_000;
      xMax = mid + 3.5 * 86400_000;
    }
    const ratios = photos.map((p) => p.metrics.scalpRatio).filter((v): v is number => v !== undefined && Number.isFinite(v));
    const band = settings.noiseBand[state.region];
    let yMax = 0.1;
    if (ratios.length) yMax = Math.min(1, Math.ceil((Math.max(...ratios) + (band ?? 0) + 0.02) * 10) / 10);
    let yMin = 0;
    if (ratios.length) yMin = Math.max(0, Math.floor((Math.min(...ratios) - (band ?? 0) - 0.02) * 10) / 10);
    if (yMax - yMin < 0.1) yMax = Math.min(1, yMin + 0.1);
    const ticks = [0, 1, 2, 3, 4].map((i) => yMin + ((yMax - yMin) * i) / 4);

    body.append(
      h('h2', {}, '頭皮の見える割合'),
      ratios.length
        ? chart({ photos, value: (p) => p.metrics.scalpRatio, yMin, yMax, yTicks: ticks, yLabel: (v) => `${Math.round(v * 100)}%`, band }, xMin, xMax, startDate, onPick)
        : h('p', { class: 'muted small' }, 'まだ指標がありません。目印を打ち、履歴で領域を指定してください。'),
      h('h2', {}, '自分の評価（5段階）'),
      chart({ photos, value: (p) => p.selfScore, yMin: 1, yMax: 5, yTicks: [1, 2, 3, 4, 5], yLabel: (v) => String(v) }, xMin, xMax, startDate, onPick),
      detail,
      h(
        'div',
        { class: 'legend small' },
        h('span', {}, '● いつもの条件'),
        h('span', {}, '■ 洗髪後'),
        h('span', {}, '○ 別の照明'),
        band !== undefined ? h('span', {}, `帯: ブレ幅 ±${(band * 100).toFixed(1)}pt`) : null,
      ),
      h('p', { class: 'small muted' }, '1回ごとの上下ではなく、数週間の傾向で見ます。'),
    );
  }

  root.append(
    h('h1', {}, 'グラフ'),
    h('p', { class: 'disclaimer' }, 'この数値は自分の写真どうしを比べるための目安で、医学的な判定ではありません。照明や髪の状態でも動きます。効果の判断は医師の診察と合わせて行ってください。'),
    regionPicker(state.region, (r) => {
      state.region = r;
      void render();
    }),
    body,
  );
  void render();
  return () => undefined;
}
