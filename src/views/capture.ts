// 撮影画面: ライブ映像に前回の写真を半透明で重ね、タイマーと連写で撮る。
import { getRegion, getSettings, listPhotos, newId, putPhoto, putRegion, requestPersist } from '../db';
import { drawToImg, fitSize, makeThumb, canvasToBlob, pickSharpest } from '../imaging/client';
import { play, playTest, unlockAudio } from '../sound';
import { state } from '../state';
import type { Conditions, Photo, RegionId } from '../types';
import { regionName } from '../types';
import { clear, h, regionPicker, segmented, toast, UrlBag, daysBetween, fmtDate } from '../ui';
import { openLandmarkEditor } from './landmarks';

const BURST = 5;
const BURST_GAP_MS = 120;

type Facing = 'environment' | 'user';

interface Tilt {
  beta: number;
  gamma: number;
}

export function captureView(root: HTMLElement): () => void {
  const urls = new UrlBag();
  let stream: MediaStream | null = null;
  let facing: Facing = state.region === 'crown' ? 'environment' : 'user';
  let timerSec = state.region === 'crown' ? 5 : 0;
  let opacity = 0.4;
  let tilt: Tilt | null = null;
  let prev: Photo | undefined;
  let busy = false;
  let disposed = false;

  const video = h('video', { playsinline: true, muted: true, autoplay: true, class: 'cam' }) as HTMLVideoElement;
  video.setAttribute('playsinline', '');
  video.muted = true;
  const overlay = h('img', { class: 'cam overlay', alt: '' });
  const countdown = h('div', { class: 'countdown' });
  const level = h('div', { class: 'level hidden' }, h('div', { class: 'level-dot' }));
  const levelText = h('div', { class: 'level-text' });
  const stage = h('div', { class: 'stage' }, video, overlay, level, countdown);
  const startBtn = h('button', { type: 'button', class: 'primary big' }, 'カメラを起動');
  const shutter = h('button', { type: 'button', class: 'shutter', 'aria-label': '撮影', disabled: true });
  const info = h('p', { class: 'muted small' });
  const soundInfo = h('p', { class: 'muted small' });
  void getSettings().then((st) => {
    soundInfo.textContent = `シャッターの音: ${st.shutterSound !== false ? 'オン' : 'オフ'}（設定で切り替え）`;
  });

  const onOrient = (e: DeviceOrientationEvent) => {
    if (e.beta === null || e.gamma === null) return;
    tilt = { beta: e.beta, gamma: e.gamma };
    updateLevel();
  };

  function updateLevel() {
    if (!tilt) return;
    level.classList.remove('hidden');
    // 前回の撮影時の傾きがあればそれとの差、なければ水平（平置き/直立）からの差
    const target = prev?.tilt ?? { beta: Math.abs(tilt.beta) > 45 ? 90 * Math.sign(tilt.beta) : 0, gamma: 0 };
    const db = tilt.beta - target.beta;
    const dg = tilt.gamma - target.gamma;
    const dot = level.firstElementChild as HTMLElement;
    const clamp = (v: number) => Math.max(-20, Math.min(20, v));
    dot.style.transform = `translate(${clamp(dg) * 2}px, ${clamp(db) * 2}px)`;
    const ok = Math.abs(db) < 3 && Math.abs(dg) < 3;
    level.classList.toggle('ok', ok);
    levelText.textContent = `${prev?.tilt ? '前回との差' : '水平からの差'}  前後 ${db.toFixed(0)}°  左右 ${dg.toFixed(0)}°`;
  }

  async function enableTilt() {
    const DOE = DeviceOrientationEvent as unknown as { requestPermission?: () => Promise<string> };
    try {
      if (typeof DOE.requestPermission === 'function') {
        const r = await DOE.requestPermission();
        if (r !== 'granted') {
          toast('傾きの取得が許可されませんでした');
          return;
        }
      }
      window.addEventListener('deviceorientation', onOrient);
      tiltBtn.textContent = '傾きガイド：オン';
      tiltBtn.disabled = true;
    } catch {
      toast('この端末では傾きを取得できません');
    }
  }

  const tiltBtn = h('button', { type: 'button', onclick: () => void enableTilt() }, '傾きガイドを使う');

  async function loadPrev() {
    const photos = await listPhotos(state.region);
    prev = photos[photos.length - 1];
    urls.revoke();
    if (prev) {
      overlay.src = urls.url(prev.image);
      overlay.style.display = '';
      info.textContent = `前回: ${fmtDate(prev.takenAt)}（${daysBetween(prev.takenAt, Date.now())}日前）を重ねて表示しています`;
    } else {
      overlay.removeAttribute('src');
      overlay.style.display = 'none';
      info.textContent = `${regionName(state.region)}の最初の写真です。この写真が基準写真になります。`;
    }
    applyMirror();
    updateLevel();
  }

  function applyMirror() {
    const m = facing === 'user' ? 'scaleX(-1)' : '';
    video.style.transform = m;
    overlay.style.transform = m;
    overlay.style.opacity = String(opacity);
  }

  function stopStream() {
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    video.srcObject = null;
  }

  async function startCamera() {
    unlockAudio();
    stopStream();
    if (!navigator.mediaDevices?.getUserMedia) {
      toast('このブラウザではカメラを使えません（HTTPS で開いているか確認してください）', 4000);
      return;
    }
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: facing }, width: { ideal: 1920 }, height: { ideal: 1440 } },
      });
      if (disposed) return stopStream();
      video.srcObject = stream;
      await video.play().catch(() => undefined);
      // ズームは使わず等倍に固定する（対応している端末のみ）
      const track = stream.getVideoTracks()[0];
      const caps = (track.getCapabilities?.() ?? {}) as Record<string, unknown>;
      if ('zoom' in caps) await track.applyConstraints({ advanced: [{ zoom: 1 } as MediaTrackConstraintSet] }).catch(() => undefined);
      startBtn.textContent = 'カメラを再起動';
      shutter.disabled = false;
      applyMirror();
    } catch (e) {
      toast('カメラを起動できませんでした: ' + (e as Error).message, 4000);
    }
  }

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  async function shoot() {
    if (busy || !stream) return;
    busy = true;
    // タップの中で（await より前に）音を解錠しておく。iOS ではこれがないとタイマー後に鳴らない
    unlockAudio();
    shutter.disabled = true;
    try {
      const sound = (await getSettings()).shutterSound !== false;
      for (let s = timerSec; s > 0; s--) {
        if (disposed) return;
        countdown.textContent = String(s);
        if (sound) play('tick');
        await sleep(1000);
      }
      countdown.textContent = '';
      const w = video.videoWidth;
      const hgt = video.videoHeight;
      if (!w || !hgt) throw new Error('映像がまだ届いていません');
      const tiltAtShot = tilt ? { ...tilt } : undefined;
      const frames: HTMLCanvasElement[] = [];
      const smalls = [];
      const sm = fitSize(w, hgt, 320);
      if (sound) play('shutter');
      for (let i = 0; i < BURST; i++) {
        const c = document.createElement('canvas');
        c.width = w;
        c.height = hgt;
        c.getContext('2d')!.drawImage(video, 0, 0, w, hgt);
        frames.push(c);
        smalls.push(drawToImg(c, w, hgt, sm.w, sm.h));
        if (i < BURST - 1) await sleep(BURST_GAP_MS);
      }
      if (sound) play('done');
      const best = await pickSharpest(smalls);
      review(frames[best], tiltAtShot);
    } catch (e) {
      toast('撮影できませんでした: ' + (e as Error).message);
    } finally {
      busy = false;
      shutter.disabled = !stream;
      countdown.textContent = '';
    }
  }

  function review(canvas: HTMLCanvasElement, tiltAtShot: Tilt | undefined) {
    const regionId: RegionId = state.region;
    const preview = h('img', { class: 'review-img', alt: '撮影した写真' });
    let previewUrl = '';
    void canvasToBlob(canvas, 0.92).then((b) => {
      previewUrl = URL.createObjectURL(b);
      preview.src = previewUrl;
    });
    const note = h('textarea', { rows: 2, placeholder: 'メモ（例: 洗面所の照明、整髪料なし）' }) as HTMLTextAreaElement;
    const washed = h('input', { type: 'checkbox' }) as HTMLInputElement;
    let light: Conditions['light'] = 'usual';
    let score: number | undefined;
    const scoreSeg = segmented(
      [{ value: '', label: '—' }, ...[1, 2, 3, 4, 5].map((n) => ({ value: String(n), label: String(n) }))],
      '',
      (v) => (score = v ? Number(v) : undefined),
    );
    const saveBtn = h('button', { type: 'button', class: 'primary' }, '保存');
    const retakeBtn = h('button', { type: 'button' }, '撮り直し');
    const panel = h(
      'div',
      { class: 'review' },
      preview,
      h('label', { class: 'row' }, washed, ' 洗髪後'),
      h('div', { class: 'field' }, h('span', {}, '照明'), segmented(
        [
          { value: 'usual', label: 'いつもの' },
          { value: 'other', label: '別の照明' },
        ],
        'usual',
        (v) => (light = v as Conditions['light']),
      )),
      h('div', { class: 'field' }, h('span', {}, '自分の見た目の評価（5段階・任意）'), scoreSeg),
      note,
      h('div', { class: 'buttons' }, retakeBtn, saveBtn),
    );
    stage.style.display = 'none';
    controls.style.display = 'none';
    root.append(panel);
    const closeReview = () => {
      panel.remove();
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      stage.style.display = '';
      controls.style.display = '';
    };
    retakeBtn.addEventListener('click', closeReview);
    saveBtn.addEventListener('click', async () => {
      saveBtn.disabled = true;
      try {
        const image = await canvasToBlob(canvas, 0.92);
        const thumb = await makeThumb(canvas, canvas.width, canvas.height);
        const photo: Photo = {
          id: newId(),
          takenAt: Date.now(),
          regionId,
          image,
          width: canvas.width,
          height: canvas.height,
          thumb,
          metrics: {},
          ...(score ? { selfScore: score } : {}),
          note: note.value.trim(),
          conditions: { washed: washed.checked, light },
          ...(tiltAtShot ? { tilt: tiltAtShot } : {}),
        };
        await putPhoto(photo);
        const region = await getRegion(regionId);
        if (!region.referencePhotoId) await putRegion({ ...region, referencePhotoId: photo.id });
        void requestPersist();
        closeReview();
        toast('保存しました');
        await loadPrev();
        stopStream();
        shutter.disabled = true;
        startBtn.textContent = 'カメラを起動';
        openLandmarkEditor(photo.id);
      } catch (e) {
        saveBtn.disabled = false;
        toast('保存できませんでした: ' + (e as Error).message);
      }
    });
  }

  const opacityRange = h('input', { type: 'range', min: 0, max: 0.9, step: 0.05, value: String(opacity) }) as HTMLInputElement;
  opacityRange.addEventListener('input', () => {
    opacity = Number(opacityRange.value);
    overlay.style.opacity = String(opacity);
  });

  startBtn.addEventListener('click', () => void startCamera());
  shutter.addEventListener('click', () => void shoot());

  const timerSeg = () =>
    segmented(
      [0, 3, 5, 10].map((s) => ({ value: String(s), label: s ? `${s}秒` : 'なし' })),
      String(timerSec),
      (v) => (timerSec = Number(v)),
    );
  const camSeg = () =>
    segmented(
      [
        { value: 'environment', label: '背面' },
        { value: 'user', label: '前面' },
      ],
      facing,
      (v) => {
        facing = v as Facing;
        applyMirror();
        if (stream) void startCamera();
      },
    );
  const timerBox = h('div', { class: 'field' }, h('span', {}, 'タイマー（連写して一番ブレの少ない1枚を選びます）'), timerSeg());
  const camBox = h('div', { class: 'field' }, h('span', {}, 'カメラ'), camSeg());

  const controls = h(
    'div',
    { class: 'controls' },
    h('div', { class: 'shutter-row' }, startBtn, shutter),
    h('div', { class: 'field' }, h('span', {}, '前回の写真の濃さ'), opacityRange),
    timerBox,
    camBox,
    h('div', { class: 'row' }, tiltBtn, levelText),
    info,
    h('div', { class: 'row' }, soundInfo, h('button', { type: 'button', onclick: () => playTest() }, '音を試す')),
  );

  const picker = regionPicker(state.region, (r) => {
    state.region = r;
    facing = r === 'crown' ? 'environment' : 'user';
    timerSec = r === 'crown' ? 5 : 0;
    clear(timerBox.lastElementChild!.parentElement!);
    timerBox.append(h('span', {}, 'タイマー（連写して一番ブレの少ない1枚を選びます）'), timerSeg());
    clear(camBox);
    camBox.append(h('span', {}, 'カメラ'), camSeg());
    void loadPrev();
    if (stream) void startCamera();
  });

  root.append(h('h1', {}, '撮影'), picker, stage, controls);
  void loadPrev();

  return () => {
    disposed = true;
    stopStream();
    window.removeEventListener('deviceorientation', onOrient);
    urls.revoke();
  };
}
