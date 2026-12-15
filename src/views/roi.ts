// 調べる領域を基準写真の上で円か多角形で指定する。
import { getPhoto, getRegion, putRegion } from '../db';
import { ensureThreshold, loadImage, reprocessRegion } from '../imaging/client';
import type { Point, RegionId, Roi } from '../types';
import { regionName } from '../types';
import { h, openSheet, segmented, toast } from '../ui';

export function openRoiEditor(regionId: RegionId, onDone?: () => void): void {
  void (async () => {
    const region = await getRegion(regionId);
    const ref = region.referencePhotoId ? await getPhoto(region.referencePhotoId) : undefined;
    if (!ref) return toast('先に基準写真を撮ってください');
    if (!ref.aligned) return toast('先に基準写真に目印を2点打ってください');
    const img = await loadImage(ref.aligned);
    const W = img.naturalWidth;
    const H = img.naturalHeight;
    let roi: Roi =
      region.roi ?? { type: 'circle', cx: 0.5, cy: 0.5, r: 0.3 };
    let polyDraft: Point[] = roi.type === 'polygon' ? roi.points.map((p) => ({ ...p })) : [];
    let circle = roi.type === 'circle' ? { ...roi } : { type: 'circle' as const, cx: 0.5, cy: 0.5, r: 0.3 };
    let mode: Roi['type'] = roi.type;

    openSheet((close) => {
      const canvas = h('canvas', { class: 'lm-canvas' });
      const ctx = canvas.getContext('2d')!;
      const radius = h('input', { type: 'range', min: 0.05, max: 0.7, step: 0.01, value: String(circle.r) }) as HTMLInputElement;
      const circleCtl = h('div', { class: 'field' }, h('span', {}, '円の大きさ'), radius);
      const polyCtl = h(
        'div',
        { class: 'buttons' },
        h('button', { type: 'button', onclick: () => { polyDraft.pop(); draw(); } }, '1点戻す'),
        h('button', { type: 'button', onclick: () => { polyDraft = []; draw(); } }, '全部消す'),
      );
      const hint = h('p', { class: 'small muted' });
      let dragging = false;

      function layout() {
        const maxW = Math.min(window.innerWidth - 24, 900);
        const maxH = window.innerHeight * 0.58;
        const s = Math.min(maxW / W, maxH / H);
        const dpr = window.devicePixelRatio || 1;
        canvas.style.width = `${W * s}px`;
        canvas.style.height = `${H * s}px`;
        canvas.width = Math.round(W * s * dpr);
        canvas.height = Math.round(H * s * dpr);
        draw();
      }

      function draw() {
        const cw = canvas.width;
        const ch = canvas.height;
        ctx.drawImage(img, 0, 0, cw, ch);
        ctx.fillStyle = 'rgba(0,0,0,0.45)';
        ctx.beginPath();
        ctx.rect(0, 0, cw, ch);
        if (mode === 'circle') {
          ctx.arc(circle.cx * cw, circle.cy * ch, circle.r * Math.min(cw, ch), 0, Math.PI * 2, true);
        } else if (polyDraft.length >= 3) {
          ctx.moveTo(polyDraft[0].x * cw, polyDraft[0].y * ch);
          for (let i = polyDraft.length - 1; i >= 1; i--) ctx.lineTo(polyDraft[i].x * cw, polyDraft[i].y * ch);
          ctx.closePath();
        }
        ctx.fill('evenodd');
        ctx.strokeStyle = '#3ee0ff';
        ctx.lineWidth = 2 * (window.devicePixelRatio || 1);
        ctx.beginPath();
        if (mode === 'circle') ctx.arc(circle.cx * cw, circle.cy * ch, circle.r * Math.min(cw, ch), 0, Math.PI * 2);
        else {
          polyDraft.forEach((p, i) => (i ? ctx.lineTo(p.x * cw, p.y * ch) : ctx.moveTo(p.x * cw, p.y * ch)));
          if (polyDraft.length >= 3) ctx.closePath();
        }
        ctx.stroke();
        if (mode === 'polygon') {
          ctx.fillStyle = '#3ee0ff';
          for (const p of polyDraft) {
            ctx.beginPath();
            ctx.arc(p.x * cw, p.y * ch, 5 * (window.devicePixelRatio || 1), 0, Math.PI * 2);
            ctx.fill();
          }
        }
        circleCtl.style.display = mode === 'circle' ? '' : 'none';
        polyCtl.style.display = mode === 'polygon' ? '' : 'none';
        hint.textContent =
          mode === 'circle' ? 'タップかドラッグで円の中心を動かします。' : `タップで頂点を足します（${polyDraft.length}点。3点以上）。`;
      }

      function norm(e: PointerEvent): Point {
        const r = canvas.getBoundingClientRect();
        return {
          x: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)),
          y: Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)),
        };
      }
      canvas.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        const p = norm(e);
        if (mode === 'circle') {
          canvas.setPointerCapture(e.pointerId);
          dragging = true;
          circle.cx = p.x;
          circle.cy = p.y;
        } else polyDraft.push(p);
        draw();
      });
      canvas.addEventListener('pointermove', (e) => {
        if (!dragging) return;
        const p = norm(e);
        circle.cx = p.x;
        circle.cy = p.y;
        draw();
      });
      canvas.addEventListener('pointerup', () => (dragging = false));
      radius.addEventListener('input', () => {
        circle.r = Number(radius.value);
        draw();
      });

      const saveBtn = h('button', { type: 'button', class: 'primary' }, '保存して計算');
      saveBtn.addEventListener('click', async () => {
        if (mode === 'polygon' && polyDraft.length < 3) return toast('多角形は3点以上必要です');
        roi = mode === 'circle' ? { ...circle } : { type: 'polygon', points: polyDraft };
        saveBtn.disabled = true;
        saveBtn.textContent = '計算中…';
        try {
          await putRegion({ ...(await getRegion(regionId)), roi });
          // 領域が変わったら、基準写真で基準値を決め直して固定する
          await ensureThreshold(regionId, true);
          await reprocessRegion(regionId, (d, t) => (saveBtn.textContent = `計算中… ${d}/${t}`));
          toast('領域を保存し、全写真の指標を計算しました');
          close();
          onDone?.();
        } catch (e) {
          toast('計算できませんでした: ' + (e as Error).message);
          saveBtn.disabled = false;
          saveBtn.textContent = '保存して計算';
        }
      });

      requestAnimationFrame(layout);
      return h(
        'div',
        { class: 'lm' },
        h('h2', {}, `調べる領域（${regionName(regionId)}）`),
        segmented(
          [
            { value: 'circle', label: '円' },
            { value: 'polygon', label: '多角形' },
          ],
          mode,
          (v) => {
            mode = v as Roi['type'];
            draw();
          },
        ),
        canvas,
        hint,
        circleCtl,
        polyCtl,
        h('p', { class: 'small muted' }, '基準写真（位置合わせ・正規化後）の上で指定します。全写真に同じ範囲を当てはめ、指標はその中だけで計算します。'),
        h('div', { class: 'buttons' }, h('button', { type: 'button', onclick: () => close() }, 'キャンセル'), saveBtn),
      );
    });
  })();
}
