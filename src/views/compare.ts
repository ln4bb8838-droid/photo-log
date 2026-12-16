// 比較画面: 2枚を 並べる／スライダー／点滅 で見比べ、指標の差を出す。
import { getRegion, getSettings, listPhotos } from '../db';
import { isWithinNoise } from '../imaging/core';
import { state } from '../state';
import type { Photo, Roi } from '../types';
import { regionName } from '../types';
import { clear, fmtDate, fmtPct, h, regionPicker, scoreStars, segmented, UrlBag } from '../ui';

type Mode = 'side' | 'slider' | 'blink';

function roiSvg(roi: Roi | undefined, w: number, hgt: number): SVGSVGElement | null {
  if (!roi) return null;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${w} ${hgt}`);
  svg.setAttribute('class', 'roi-svg');
  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  let shape: SVGElement;
  if (roi.type === 'circle') {
    shape = document.createElementNS(ns, 'circle');
    shape.setAttribute('cx', String(roi.cx * w));
    shape.setAttribute('cy', String(roi.cy * hgt));
    shape.setAttribute('r', String(roi.r * Math.min(w, hgt)));
  } else {
    shape = document.createElementNS(ns, 'polygon');
    shape.setAttribute('points', roi.points.map((p) => `${p.x * w},${p.y * hgt}`).join(' '));
  }
  svg.append(shape);
  return svg;
}

/** 狭い画面の選択欄に収まるよう短く: 今年なら年を省く */
function fmtShort(t: number): string {
  const d = new Date(t);
  const pad = (n: number) => String(n).padStart(2, '0');
  const md = `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return d.getFullYear() === new Date().getFullYear() ? md : `${d.getFullYear()}/${md}`;
}

export function compareView(root: HTMLElement): () => void {
  const urls = new UrlBag();
  const body = h('div');
  let mode: Mode = 'side';
  let timer: number | undefined;
  let showRoi = true;

  const stopBlink = () => {
    if (timer !== undefined) clearInterval(timer);
    timer = undefined;
  };

  async function render() {
    stopBlink();
    urls.revoke();
    clear(body);
    const photos = await listPhotos(state.region);
    const region = await getRegion(state.region);
    const settings = await getSettings();
    if (photos.length < 2) {
      body.append(h('p', { class: 'muted' }, `${regionName(state.region)}の写真が2枚以上になると比較できます。`));
      return;
    }
    const byId = new Map(photos.map((p) => [p.id, p]));
    if (!state.compare.a || byId.get(state.compare.a)?.regionId !== state.region)
      state.compare.a = (byId.get(region.referencePhotoId ?? '') ?? photos[0]).id;
    if (!state.compare.b || byId.get(state.compare.b)?.regionId !== state.region)
      state.compare.b = photos[photos.length - 1].id;
    if (state.compare.a === state.compare.b) state.compare.a = photos[0].id === state.compare.b ? photos[1].id : photos[0].id;
    const A = byId.get(state.compare.a)!;
    const B = byId.get(state.compare.b)!;

    const sel = (cur: Photo, set: (id: string) => void) => {
      const s = h('select', {}) as HTMLSelectElement;
      for (const p of photos) {
        const o = h('option', { value: p.id }, `${fmtShort(p.takenAt)}${p.id === region.referencePhotoId ? '（基準）' : ''}`);
        if (p.id === cur.id) o.selected = true;
        s.append(o);
      }
      s.addEventListener('change', () => {
        set(s.value);
        void render();
      });
      return s;
    };

    const aligned = !!(A.aligned && B.aligned);
    const srcA = urls.url(aligned ? A.aligned! : A.image);
    const srcB = urls.url(aligned ? B.aligned! : B.image);
    // ROI の枠は位置合わせ後の画像の座標なので、その大きさを読み取ってから描く
    const frame = h('div', { class: 'cmp-frame' });
    const overlayRoi = (box: HTMLElement, img: HTMLImageElement) => {
      if (!aligned || !showRoi) return;
      const put = () => {
        const svg = roiSvg(region.roi, img.naturalWidth, img.naturalHeight);
        if (svg) box.append(svg);
      };
      if (img.complete && img.naturalWidth) put();
      else img.addEventListener('load', put, { once: true });
    };

    if (mode === 'side') {
      const ia = h('img', { src: srcA, alt: 'A' });
      const ib = h('img', { src: srcB, alt: 'B' });
      const ba = h('div', { class: 'cmp-box' }, ia, h('span', { class: 'tag' }, 'A'));
      const bb = h('div', { class: 'cmp-box' }, ib, h('span', { class: 'tag' }, 'B'));
      overlayRoi(ba, ia);
      overlayRoi(bb, ib);
      frame.append(h('div', { class: 'side' }, ba, bb));
    } else if (mode === 'slider') {
      const ia = h('img', { src: srcA, alt: 'A' });
      const ib = h('img', { src: srcB, alt: 'B', class: 'top' });
      const line = h('div', { class: 'split-line' });
      const box = h('div', { class: 'cmp-box stack' }, ia, ib, line, h('span', { class: 'tag' }, 'A｜B'));
      const range = h('input', { type: 'range', min: 0, max: 100, step: 0.5, value: 50 }) as HTMLInputElement;
      const apply = () => {
        const v = Number(range.value);
        ib.style.clipPath = `inset(0 0 0 ${v}%)`;
        line.style.left = `${v}%`;
      };
      range.addEventListener('input', apply);
      apply();
      overlayRoi(box, ia);
      frame.append(box, range, h('p', { class: 'small muted' }, '左が A、右が B。スライダーで境目を動かします。'));
    } else {
      const ia = h('img', { src: srcA, alt: 'A' });
      const ib = h('img', { src: srcB, alt: 'B', class: 'top' });
      const tag = h('span', { class: 'tag' }, 'A');
      const box = h('div', { class: 'cmp-box stack' }, ia, ib, tag);
      let showB = false;
      let interval = 700;
      const flip = () => {
        showB = !showB;
        ib.style.opacity = showB ? '1' : '0';
        tag.textContent = showB ? 'B' : 'A';
      };
      ib.style.opacity = '0';
      const start = () => {
        stopBlink();
        timer = window.setInterval(flip, interval);
      };
      start();
      overlayRoi(box, ia);
      frame.append(
        box,
        h('div', { class: 'field' }, h('span', {}, '切り替えの速さ'), segmented(
          [
            { value: '400', label: '速い' },
            { value: '700', label: 'ふつう' },
            { value: '1200', label: 'ゆっくり' },
          ],
          '700',
          (v) => {
            interval = Number(v);
            start();
          },
        )),
      );
    }

    // 指標の差
    const ra = A.metrics.scalpRatio;
    const rb = B.metrics.scalpRatio;
    const band = settings.noiseBand[state.region];
    let verdict: HTMLElement;
    if (ra === undefined || rb === undefined) {
      verdict = h('p', { class: 'muted small' }, '指標がまだありません（目印を打ち、履歴で領域を指定すると計算されます）。');
    } else {
      const diff = rb - ra;
      const pt = (diff * 100).toFixed(1);
      const sign = diff > 0 ? '+' : '';
      if (Math.abs(diff) < 0.0005) {
        verdict = h('p', { class: 'verdict same' }, '差なし（0.0pt）');
      } else if (isWithinNoise(diff, band)) {
        verdict = h('p', { class: 'verdict same' }, `変化なし（差 ${sign}${pt}pt はブレ幅 ±${(band! * 100).toFixed(1)}pt の内側）`);
      } else {
        const dir = diff > 0 ? '頭皮の見える割合が増えた' : '頭皮の見える割合が減った';
        verdict = h(
          'p',
          { class: 'verdict ' + (diff > 0 ? 'up' : 'down') },
          `${dir}（${sign}${pt}pt）`,
          band === undefined ? h('span', { class: 'small muted' }, ' ※ブレ幅が未測定です（設定の再現性テスト）') : null,
        );
      }
    }
    const scoreLine =
      A.selfScore || B.selfScore
        ? h('p', { class: 'small' }, `自分の評価: A ${scoreStars(A.selfScore) || '—'} → B ${scoreStars(B.selfScore) || '—'}`)
        : null;

    body.append(h('div', {},
      h('div', { class: 'pick' }, h('label', {}, 'A ', sel(A, (id) => (state.compare.a = id))), h('label', {}, 'B ', sel(B, (id) => (state.compare.b = id)))),
      segmented(
        [
          { value: 'side', label: '並べる' },
          { value: 'slider', label: 'スライダー' },
          { value: 'blink', label: '点滅' },
        ],
        mode,
        (v) => {
          mode = v as Mode;
          void render();
        },
      ),
      aligned ? null : h('p', { class: 'warn small' }, '位置合わせ前の写真を表示しています。履歴から目印を2点打つと位置がそろいます。'),
      frame,
      aligned && region.roi
        ? h('label', { class: 'row small' }, h('input', { type: 'checkbox', checked: showRoi, onchange: (e: Event) => { showRoi = (e.target as HTMLInputElement).checked; void render(); } }), ' 調べる領域の枠を表示')
        : null,
      h(
        'div',
        { class: 'card' },
        h('div', { class: 'metrics' },
          h('div', {}, h('div', { class: 'small muted' }, `A ${fmtDate(A.takenAt)}`), h('div', { class: 'num' }, fmtPct(ra))),
          h('div', {}, h('div', { class: 'small muted' }, `B ${fmtDate(B.takenAt)}`), h('div', { class: 'num' }, fmtPct(rb))),
        ),
        verdict,
        scoreLine,
        h('p', { class: 'small muted' }, '頭皮の見える割合は目安で、医学的な判定ではありません。'),
      ),
    ));
  }

  root.append(
    h('h1', {}, '比較'),
    regionPicker(state.region, (r) => {
      state.region = r;
      void render();
    }),
    body,
  );
  void render();
  return () => {
    stopBlink();
    urls.revoke();
  };
}
