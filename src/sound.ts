// 撮影の合図音。
// iOS Safari では、ユーザーの操作（タップ）の中で AudioContext を作って鳴らし始めないと音が出ない。
// そのため「カメラを起動」「シャッター」「音を試す」のタップの中で unlockAudio() を呼んでおき、
// タイマー後のシャッターの瞬間には、その解錠済みの AudioContext で鳴らす。
let ctx: AudioContext | null = null;

export function unlockAudio(): void {
  try {
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    // iOS 17 以降: 消音スイッチがオンでも合図音が聞こえるようにする
    const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
    if (session) session.type = 'playback';
    if (!ctx) ctx = new AC();
    void ctx.resume();
    // 無音を一瞬鳴らして解錠を確実にする
    const buf = ctx.createBuffer(1, 1, 22050);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(ctx.destination);
    src.start(0);
  } catch {
    ctx = null;
  }
}

export function beep(freq = 880, ms = 120, volume = 0.3): void {
  if (!ctx) return;
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.frequency.value = freq;
  o.connect(g).connect(ctx.destination);
  const t = ctx.currentTime;
  g.gain.setValueAtTime(volume, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + ms / 1000);
  o.start(t);
  o.stop(t + ms / 1000 + 0.02);
}

/** シャッターが切れた瞬間の音（短い「カシャ」） */
export function shutterClick(volume = 0.6): void {
  if (!ctx) return;
  const len = Math.floor(ctx.sampleRate * 0.09);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) {
    // 2回の短い雑音（カ・シャ）
    const t = i / len;
    const env = t < 0.35 ? Math.exp(-t * 30) : 0.7 * Math.exp(-(t - 0.35) * 18);
    d[i] = (Math.random() * 2 - 1) * env;
  }
  const src = ctx.createBufferSource();
  src.buffer = buf;
  const f = ctx.createBiquadFilter();
  f.type = 'bandpass';
  f.frequency.value = 2500;
  f.Q.value = 0.8;
  const g = ctx.createGain();
  g.gain.value = volume;
  src.connect(f).connect(g).connect(ctx.destination);
  src.start();
}
