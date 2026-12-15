// 目印2点を打つ画面。前回の目印を薄く表示して、同じ場所を打ちやすくする。
import { getPhoto, getRegion, listPhotos, putPhoto } from '../db';
import { loadImage, reprocessPhoto, reprocessRegion } from '../imaging/client';
import type { Photo, Point } from '../types';
import { regionName } from '../types';
import { h, LANDMARK_HINTS, openSheet, toast } from '../ui';

export function openLandmarkEditor(photoId: string, onDone?: () => void): void {
  void (async () => {
    const photo = await getPhoto(photoId);
    if (!photo) return;
    const region = await getRegion(photo.regionId);
    const isRef = region.referencePhotoId === photo.id;
    const all = await listPhotos(photo.regionId);
    // 薄く表示する目印: この写真より前で最後に目印を打った写真（なければ基準写真）
    const before = all.filter((p) => p.id !== photo.id && p.landmarks && p.takenAt <= photo.takenAt);
    const ghostSrc: Photo | undefined =
      before[before.length - 1] ?? all.find((p) => p.id === region.referencePhotoId && p.id !== photo.id && p.landmarks);
    const ghost: Point[] = ghostSrc?.landmarks
      ? ghostSrc.landmarks.map((q) => ({ x: (q.x / ghostSrc.width) * photo.width, y: (q.y / ghostSrc.height) * photo.height }))
      : [];
    const img = await loadImage(photo.image);
    let pts: Point[] = photo.landmarks ? photo.landmarks.map((p) => ({ ...p })) : [];

    openSheet((close) => {
      const canvas = h('canvas', { class: 'lm-canvas' });
      const ctx = canvas.getContext('2d')!;
      const hints = LANDMARK_HINTS[photo.regionId];
      const status = h('p', { class: 'small' });
      let dragging = -1;
      let pointer: Point | null = null;
      let scale = 1;

      function layout() {
        const maxW = Math.min(window.innerWidth - 24, 900);
        const maxH = window.innerHeight * 0.62;
        scale = Math.min(maxW / photo!.width, maxH / photo!.height);
        const dpr = window.devicePixelRatio || 1;
        canvas.style.width = `${photo!.width * scale}px`;
        canvas.style.height = `${photo!.height * scale}px`;
        canvas.width = Math.round(photo!.width * scale * dpr);
        canvas.height = Math.round(photo!.height * scale * dpr);
        draw();
      }

      function marker(p: Point, label: string, color: string, alpha: number) {
        const s = canvas.width / photo!.width;
        const x = p.x * s;
        const y = p.y * s;
        const r = 14 * (window.devicePixelRatio || 1);
        ctx.globalAlpha = alpha;
        ctx.strokeStyle = color;
        ctx.lineWidth = r / 5;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.moveTo(x - r * 1.6, y);
        ctx.lineTo(x - r * 0.4, y);
        ctx.moveTo(x + r * 0.4, y);
        ctx.lineTo(x + r * 1.6, y);
        ctx.moveTo(x, y - r * 1.6);
        ctx.lineTo(x, y - r * 0.4);
        ctx.moveTo(x, y + r * 0.4);
        ctx.lineTo(x, y + r * 1.6);
        ctx.stroke();
        ctx.fillStyle = color;
        ctx.font = `bold ${r * 1.2}px system-ui, sans-serif`;
        ctx.fillText(label, x + r * 1.1, y - r * 1.1);
        ctx.globalAlpha = 1;
      }

      function draw() {
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        ghost.forEach((g, i) => marker(g, i === 0 ? '①' : '②', '#ffd84d', 0.45));
        pts.forEach((p, i) => marker(p, i === 0 ? '①' : '②', '#3ee0ff', 1));
        // 指で隠れる場所を拡大して左上に表示
        if (dragging >= 0 && pointer) {
          const s = canvas.width / photo!.width;
          const R = canvas.width * 0.16;
          const zoom = 3;
          const cx = R + 8;
          const cy = R + 8;
          ctx.save();
          ctx.beginPath();
          ctx.arc(cx, cy, R, 0, Math.PI * 2);
          ctx.clip();
          const srcR = R / zoom / s;
          ctx.drawImage(img, pointer.x - srcR, pointer.y - srcR, srcR * 2, srcR * 2, cx - R, cy - R, R * 2, R * 2);
          ctx.strokeStyle = '#3ee0ff';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(cx - 12, cy);
          ctx.lineTo(cx + 12, cy);
          ctx.moveTo(cx, cy - 12);
          ctx.lineTo(cx, cy + 12);
          ctx.stroke();
          ctx.restore();
          ctx.strokeStyle = '#fff';
          ctx.beginPath();
          ctx.arc(cx, cy, R, 0, Math.PI * 2);
          ctx.stroke();
        }
        status.textContent =
          pts.length < 2 ? `次に打つ点: ${hints[pts.length]}` : '2点とも打ちました。ドラッグで微調整できます。';
      }

      function toImage(e: PointerEvent): Point {
        const r = canvas.getBoundingClientRect();
        return { x: (e.clientX - r.left) / scale, y: (e.clientY - r.top) / scale };
      }

      canvas.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        canvas.setPointerCapture(e.pointerId);
        const p = toImage(e);
        const hit = pts.findIndex((q) => Math.hypot(q.x - p.x, q.y - p.y) * scale < 36);
        if (hit >= 0) dragging = hit;
        else if (pts.length < 2) {
          pts.push(p);
          dragging = pts.length - 1;
        } else return;
        pointer = p;
        pts[dragging] = p;
        draw();
      });
      canvas.addEventListener('pointermove', (e) => {
        if (dragging < 0) return;
        const p = toImage(e);
        p.x = Math.max(0, Math.min(photo!.width, p.x));
        p.y = Math.max(0, Math.min(photo!.height, p.y));
        pts[dragging] = p;
        pointer = p;
        draw();
      });
      const end = () => {
        dragging = -1;
        pointer = null;
        draw();
      };
      canvas.addEventListener('pointerup', end);
      canvas.addEventListener('pointercancel', end);

      const saveBtn = h('button', { type: 'button', class: 'primary' }, '保存して位置合わせ');
      saveBtn.addEventListener('click', async () => {
        if (pts.length < 2) return toast('目印を2点打ってください');
        if (Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) < 20) return toast('2点が近すぎます。離れた2点を選んでください');
        saveBtn.disabled = true;
        saveBtn.textContent = '計算中…';
        try {
          const cur = (await getPhoto(photo!.id))!;
          await putPhoto({ ...cur, landmarks: [pts[0], pts[1]] });
          if (isRef) await reprocessRegion(photo!.regionId);
          else await reprocessPhoto(photo!.id);
          toast(isRef ? '基準写真の目印を保存し、全写真を位置合わせし直しました' : '位置合わせしました');
          close();
          onDone?.();
        } catch (e) {
          toast('位置合わせできませんでした: ' + (e as Error).message);
          saveBtn.disabled = false;
          saveBtn.textContent = '保存して位置合わせ';
        }
      });

      requestAnimationFrame(layout);
      return h(
        'div',
        { class: 'lm' },
        h('h2', {}, `目印を2点打つ（${regionName(photo!.regionId)}${isRef ? '・基準写真' : ''}）`),
        h('p', { class: 'small muted' }, `${hints[0]}／${hints[1]}。黄色は前回の目印です。`),
        canvas,
        status,
        h(
          'div',
          { class: 'buttons' },
          h('button', { type: 'button', onclick: () => { close(); onDone?.(); } }, 'あとで'),
          h('button', { type: 'button', onclick: () => { pts = []; draw(); } }, 'やり直し'),
          saveBtn,
        ),
      );
    });
  })();
}
