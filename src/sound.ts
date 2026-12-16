// 撮影の合図音（カウントのピッ／シャッターのカシャ／連写の終わりの高いピッ）。
//
// iOS では、ユーザーのタップの中で一度鳴らし始めた音源でないと、あとから（タイマー後に）鳴らせない。
// そのため「カメラを起動」「シャッター」「音を試す」のタップで unlockAudio() を呼んでおく。
//
// 鳴らし方は2通り:
//  - webaudio: AudioContext で鳴らす。Safari のタブではこれで鳴る
//  - element : <audio> 要素で WAV を鳴らす。ホーム画面に追加した版（standalone）では
//              AudioContext がカメラ起動や画面の切り替えで止まったまま（interrupted）になり
//              鳴らないことがあるため、こちらを使う
// 「自動」はホーム画面版なら element、Safari なら webaudio。設定画面で手動でも切り替えられる。

export type SoundMethod = 'auto' | 'webaudio' | 'element';
type Kind = 'tick' | 'shutter' | 'done';

const RATE = 44100;
let method: SoundMethod = 'auto';

export function setSoundMethod(m: SoundMethod | undefined): void {
  method = m ?? 'auto';
}

export function isStandalone(): boolean {
  return (
    window.matchMedia?.('(display-mode: standalone)').matches === true ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

export function effectiveMethod(): 'webaudio' | 'element' {
  if (method !== 'auto') return method;
  return isStandalone() ? 'element' : 'webaudio';
}

// ---------- 音の波形（両方の方式で共通） ----------

function tone(freq: number, ms: number, volume: number): Float32Array {
  const n = Math.floor((RATE * ms) / 1000);
  const d = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / RATE;
    const env = Math.min(1, i / (RATE * 0.003)) * Math.exp((-5 * i) / n);
    d[i] = Math.sin(2 * Math.PI * freq * t) * env * volume;
  }
  return d;
}

function click(volume: number): Float32Array {
  const n = Math.floor(RATE * 0.09);
  const d = new Float32Array(n);
  // 2回の短い雑音（カ・シャ）を、簡単な帯域フィルターで軽くする
  let lp = 0;
  let prev = 0;
  for (let i = 0; i < n; i++) {
    const t = i / n;
    const env = t < 0.35 ? Math.exp(-t * 30) : 0.7 * Math.exp(-(t - 0.35) * 18);
    const x = Math.random() * 2 - 1;
    lp += 0.5 * (x - lp);
    const hp = lp - prev;
    prev = lp;
    d[i] = Math.max(-1, Math.min(1, hp * 2.2 * env * volume));
  }
  return d;
}

const WAVES: Record<Kind, () => Float32Array> = {
  tick: () => tone(660, 110, 0.5),
  shutter: () => click(0.9),
  done: () => tone(1320, 220, 0.5),
};

// ---------- 方式1: Web Audio ----------

let ctx: AudioContext | null = null;

function ctxUsable(c: AudioContext | null): c is AudioContext {
  return !!c && (c.state as string) !== 'closed' && (c.state as string) !== 'interrupted';
}

function unlockWebAudio(): void {
  const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  if (!AC) return;
  // カメラ起動やアプリの切り替えで止まった AudioContext は resume() で戻らないことがあるので作り直す
  if (!ctxUsable(ctx)) {
    const old = ctx as AudioContext | null;
    void old?.close().catch(() => undefined);
    ctx = new AC();
  }
  void ctx.resume().catch(() => undefined);
  const src = ctx.createBufferSource();
  src.buffer = ctx.createBuffer(1, 1, 22050);
  src.connect(ctx.destination);
  src.start(0);
}

function playWebAudio(kind: Kind): void {
  if (!ctxUsable(ctx)) return;
  if (ctx.state !== 'running') void ctx.resume().catch(() => undefined);
  const wave = WAVES[kind]();
  const buf = ctx.createBuffer(1, wave.length, RATE);
  buf.getChannelData(0).set(wave);
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.connect(ctx.destination);
  src.start();
}

// ---------- 方式2: <audio> 要素 ----------

function wavUrl(wave: Float32Array): string {
  const buf = new ArrayBuffer(44 + wave.length * 2);
  const v = new DataView(buf);
  const str = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF');
  v.setUint32(4, 36 + wave.length * 2, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, RATE, true);
  v.setUint32(28, RATE * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, 'data');
  v.setUint32(40, wave.length * 2, true);
  for (let i = 0; i < wave.length; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, wave[i])) * 0x7fff, true);
  return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
}

interface Player {
  el: HTMLAudioElement;
  /** タップの中で一度再生して、あとから鳴らせる状態にしたか */
  unlocked: boolean;
  /** 解錠のための無音再生の途中に、本当に鳴らす依頼が来たか */
  wanted: boolean;
}

const players: Partial<Record<Kind, Player>> = {};

function player(kind: Kind): Player {
  let p = players[kind];
  if (!p) {
    const el = new Audio(wavUrl(WAVES[kind]()));
    el.preload = 'auto';
    el.setAttribute('playsinline', '');
    p = { el, unlocked: false, wanted: false };
    players[kind] = p;
  }
  return p;
}

function unlockElements(): void {
  for (const kind of Object.keys(WAVES) as Kind[]) {
    const p = player(kind);
    if (p.unlocked) continue;
    // タップの中で消音のまま再生を始め、すぐ止める（これで以後はタップなしで鳴らせる）
    p.el.muted = true;
    p.wanted = false;
    const r = p.el.play();
    const after = () => {
      p.unlocked = true;
      if (p.wanted) {
        p.el.muted = false;
        return;
      }
      p.el.pause();
      p.el.currentTime = 0;
      p.el.muted = false;
    };
    if (r) r.then(after, () => (p.el.muted = false));
    else after();
  }
}

function playElement(kind: Kind): void {
  const p = player(kind);
  p.el.muted = false;
  p.el.currentTime = 0;
  if (!p.unlocked) p.wanted = true;
  void p.el.play().catch(() => undefined);
}

// ---------- 公開する関数 ----------

/** タップの中で呼ぶ。await より前に呼ぶこと */
export function unlockAudio(): void {
  try {
    const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
    if (effectiveMethod() === 'webaudio') {
      // Safari のタブ: iOS 17 以降は消音スイッチがオンでも聞こえるようにする
      if (session) session.type = 'playback';
      unlockWebAudio();
    } else {
      // <audio> 要素はもともと消音スイッチに左右されない。カメラ使用中と食い違わないよう自動に戻す
      if (session && session.type !== 'auto') session.type = 'auto';
      unlockElements();
    }
  } catch {
    // 音が鳴らなくても撮影は続ける
  }
}

export function play(kind: Kind): void {
  try {
    if (effectiveMethod() === 'webaudio') playWebAudio(kind);
    else playElement(kind);
  } catch {
    // 音が鳴らなくても撮影は続ける
  }
}

/** 3つの音を順に鳴らす（タップの中で呼ぶ） */
export function playTest(): void {
  unlockAudio();
  play('tick');
  setTimeout(() => play('shutter'), 450);
  setTimeout(() => play('done'), 950);
}

/** 設定画面に出す診断 */
export function soundDiagnostics(): string {
  const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
  const m = effectiveMethod();
  const parts = [
    `表示: ${isStandalone() ? 'ホーム画面版' : 'ブラウザ'}`,
    `方式: ${m === 'webaudio' ? 'Web Audio' : 'audio要素'}${method === 'auto' ? '（自動）' : ''}`,
  ];
  if (m === 'webaudio') parts.push(`状態: ${ctx ? ctx.state : '未作成'}`);
  else parts.push(`解錠: ${(Object.keys(WAVES) as Kind[]).filter((k) => players[k]?.unlocked).length}/3`);
  parts.push(`audioSession: ${session ? session.type : 'なし'}`);
  return parts.join('／');
}

// アプリが裏に回って戻ってきたら、次のタップで作り直せるよう止まった AudioContext を捨てる
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && ctx && ctx.state !== 'running') {
    void ctx.close().catch(() => undefined);
    ctx = null;
  }
});
