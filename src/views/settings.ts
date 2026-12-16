// 設定画面: 服薬開始日、撮影からの日数、再現性テスト、基準値、書き出し・読み込み・全削除。
import { backupFileName, exportZip, importZip } from '../backup';
import { clearAll, getSettings, listPhotos, listRegions, updateSettings } from '../db';
import { ensureThreshold, reprocessRegion } from '../imaging/client';
import { noiseBandFrom } from '../imaging/core';
import { state } from '../state';
import { REGIONS } from '../types';
import { play, playTest, setSoundMethod, soundDiagnostics, unlockAudio, type SoundMethod } from '../sound';
import { clear, daysBetween, fmtDate, fmtPct, h, regionPicker, segmented, toast } from '../ui';

async function saveZip(data: Uint8Array, name: string): Promise<'shared' | 'downloaded' | 'cancelled'> {
  const file = new File([data as BlobPart], name, { type: 'application/zip' });
  const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
  if (nav.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return 'shared';
    } catch (e) {
      if ((e as Error).name === 'AbortError') return 'cancelled';
    }
  }
  const url = URL.createObjectURL(file);
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return 'downloaded';
}

export function settingsView(root: HTMLElement): () => void {
  const body = h('div');

  async function render() {
    clear(body);
    const settings = await getSettings();
    const regions = await listRegions();
    const all = await listPhotos();

    // 服薬開始日
    const start = h('input', { type: 'date', value: settings.startDate ?? '' }) as HTMLInputElement;
    start.addEventListener('change', async () => {
      await updateSettings((s) => {
        if (start.value) s.startDate = start.value;
        else delete s.startDate;
      });
      toast('服薬開始日を保存しました');
    });

    // シャッターの音
    const soundOn = settings.shutterSound !== false;
    const soundBox = h('input', { type: 'checkbox', checked: soundOn }) as HTMLInputElement;
    soundBox.addEventListener('change', async () => {
      const on = soundBox.checked;
      if (on) {
        unlockAudio();
        play('shutter');
      }
      await updateSettings((s) => {
        s.shutterSound = on;
      });
      toast(on ? 'シャッターの音をオンにしました' : 'シャッターの音をオフにしました');
    });
    const testBtn = h('button', { type: 'button' }, '音を試す');
    const diag = h('p', { class: 'small muted' }, soundDiagnostics());
    testBtn.addEventListener('click', () => {
      playTest();
      setTimeout(() => (diag.textContent = soundDiagnostics()), 1200);
    });
    const methodSeg = segmented(
      [
        { value: 'auto', label: '自動' },
        { value: 'element', label: '方式A' },
        { value: 'webaudio', label: '方式B' },
      ],
      settings.soundMethod ?? 'auto',
      async (v) => {
        setSoundMethod(v as SoundMethod);
        await updateSettings((s) => {
          if (v === 'auto') delete s.soundMethod;
          else s.soundMethod = v as SoundMethod;
        });
        diag.textContent = soundDiagnostics();
      },
    );

    // 前回の撮影から
    const since = REGIONS.map((r) => {
      const ps = all.filter((p) => p.regionId === r.id);
      const last = ps[ps.length - 1];
      const d = last ? daysBetween(last.takenAt, Date.now()) : undefined;
      return h('div', { class: 'row-between' }, h('span', {}, r.name), h('span', { class: d !== undefined && d >= 7 ? 'warn' : '' }, d === undefined ? 'まだ撮影していません' : `${d}日前（${fmtDate(last!.takenAt)}）`));
    });

    // 再現性テスト
    const repro = h('div');
    const renderRepro = async () => {
      clear(repro);
      const ps = (await listPhotos(state.region)).filter((p) => p.metrics.scalpRatio !== undefined);
      const band = (await getSettings()).noiseBand[state.region];
      repro.append(h('p', { class: 'small' }, `現在のブレ幅: ${band === undefined ? '未測定' : `±${(band * 100).toFixed(1)}pt`}`));
      if (ps.length < 2) {
        repro.append(h('p', { class: 'small muted' }, '同じ日に同じ条件で数回（3〜5回）撮り直し、目印を打ってから、ここで選んで測ります。'));
        return;
      }
      const lastDay = new Date(ps[ps.length - 1].takenAt).toDateString();
      const boxes = ps
        .slice()
        .reverse()
        .map((p) => {
          const cb = h('input', { type: 'checkbox', value: p.id, checked: new Date(p.takenAt).toDateString() === lastDay }) as HTMLInputElement;
          return { p, cb, row: h('label', { class: 'row small' }, cb, ` ${fmtDate(p.takenAt, true)}  ${fmtPct(p.metrics.scalpRatio, 2)}`) };
        });
      const result = h('p', { class: 'small' });
      const measure = h('button', { type: 'button', class: 'primary' }, '測って保存');
      measure.addEventListener('click', async () => {
        const vals = boxes.filter((b) => b.cb.checked).map((b) => b.p.metrics.scalpRatio!);
        try {
          const b = noiseBandFrom(vals);
          await updateSettings((s) => {
            s.noiseBand[state.region] = b;
          });
          result.textContent = `${vals.length}枚: 最小 ${fmtPct(Math.min(...vals), 2)}／最大 ${fmtPct(Math.max(...vals), 2)} → ブレ幅 ±${(b * 100).toFixed(1)}pt を保存しました。比較画面で差がこれより小さいと「変化なし」と表示します。`;
          void renderRepro();
          toast('ブレ幅を保存しました');
        } catch (e) {
          result.textContent = (e as Error).message;
        }
      });
      repro.append(
        h('div', { class: 'checklist' }, boxes.map((b) => b.row)),
        h('div', { class: 'buttons' }, measure),
        result,
      );
    };

    // 基準値
    const thr = h('div');
    const renderThr = async () => {
      clear(thr);
      const s = await getSettings();
      const t = s.threshold[state.region];
      const recalc = h('button', { type: 'button' }, '基準写真から決め直して全部計算し直す');
      recalc.addEventListener('click', async () => {
        recalc.disabled = true;
        try {
          await ensureThreshold(state.region, true);
          await reprocessRegion(state.region, (d, n) => (recalc.textContent = `計算中… ${d}/${n}`));
          toast('計算し直しました');
        } catch (e) {
          toast('計算できませんでした: ' + (e as Error).message);
        }
        void renderThr();
      });
      thr.append(
        h('p', { class: 'small' }, `明るい・暗いを分ける基準値: ${t === undefined ? '未設定（領域を指定すると決まります）' : t}`),
        h('div', { class: 'buttons' }, recalc),
      );
    };

    const reproRegion = regionPicker(state.region, (r) => {
      state.region = r;
      void renderRepro();
      void renderThr();
    });

    // データ
    const exportBtn = h('button', { type: 'button', class: 'primary' }, '書き出す（zip）');
    exportBtn.addEventListener('click', async () => {
      exportBtn.disabled = true;
      exportBtn.textContent = '作成中…';
      try {
        const now = Date.now();
        const zip = await exportZip(now);
        const r = await saveZip(zip, backupFileName(new Date(now)));
        if (r !== 'cancelled') {
          await updateSettings((s) => {
            s.lastExportAt = now;
          });
          toast('書き出しました。保存先は「このiPhone内」を選ぶとクラウドに上がりません', 4000);
          document.dispatchEvent(new Event('photolog:exported'));
          void render();
          return;
        }
      } catch (e) {
        toast('書き出せませんでした: ' + (e as Error).message);
      }
      exportBtn.disabled = false;
      exportBtn.textContent = '書き出す（zip）';
    });
    const fileIn = h('input', { type: 'file', accept: '.zip,application/zip', class: 'hidden' }) as HTMLInputElement;
    fileIn.addEventListener('change', async () => {
      const f = fileIn.files?.[0];
      fileIn.value = '';
      if (!f) return;
      if (!confirm('いまの端末のデータを、選んだ zip の中身で置き換えます。よろしいですか？')) return;
      try {
        const r = await importZip(new Uint8Array(await f.arrayBuffer()));
        toast(`読み込みました（写真 ${r.photos}枚）`);
        document.dispatchEvent(new Event('photolog:exported'));
        void render();
      } catch (e) {
        toast('読み込めませんでした: ' + (e as Error).message, 4000);
      }
    });
    const importBtn = h('button', { type: 'button', onclick: () => fileIn.click() }, '読み込む');
    const wipeBtn = h('button', { type: 'button', class: 'danger' }, '全削除');
    wipeBtn.addEventListener('click', async () => {
      if (!confirm('写真・数値・設定をすべて削除します。先に書き出しましたか？')) return;
      if (!confirm('本当に削除しますか？元に戻せません。')) return;
      await clearAll();
      toast('すべて削除しました');
      document.dispatchEvent(new Event('photolog:exported'));
      void render();
    });

    let persisted = false;
    try {
      persisted = (await navigator.storage?.persisted?.()) ?? false;
    } catch {
      persisted = false;
    }

    body.append(
      h('section', { class: 'card' }, h('h2', {}, '服薬を始めた日'), start, h('p', { class: 'small muted' }, 'グラフに縦線で表示します。')),
      h(
        'section',
        { class: 'card' },
        h('h2', {}, 'シャッターの音'),
        h('label', { class: 'row' }, soundBox, ' 撮影のときに音で知らせる'),
        h('p', { class: 'small muted' }, 'タイマーのカウント、シャッターが切れた瞬間（カシャ）、連写の終わり（高い音）で鳴らします。画面が見えない頭頂部の撮影向けです。'),
        h('div', { class: 'buttons' }, testBtn),
        h('p', { class: 'small muted' }, 'iPhone では、撮影画面で「カメラを起動」やシャッターをタップしたあとに鳴ります。音が小さいときは本体の音量ボタンで上げてください。'),
        h('div', { class: 'field' }, h('span', {}, '鳴らし方（鳴らないときに切り替えて「音を試す」）'), methodSeg),
        h('p', { class: 'small muted' }, '方式A は audio 要素、方式B は Web Audio。自動はホーム画面版なら方式A、Safari なら方式B です。'),
        diag,
      ),
      h(
        'section',
        { class: 'card' },
        h('h2', {}, '前回の撮影から'),
        since,
        h('p', { class: 'small muted' }, 'リマインドは iPhone の「リマインダー」アプリで、毎週同じ曜日・時刻の繰り返しを設定してください（このアプリからは通知を送りません）。'),
      ),
      h('section', { class: 'card' }, h('h2', {}, '再現性テスト（ブレ幅）'), reproRegion, repro, thr),
      h(
        'section',
        { class: 'card' },
        h('h2', {}, 'データ'),
        h('p', { class: 'small' }, `写真 ${all.length}枚（${regions.map((r) => `${r.name} ${all.filter((p) => p.regionId === r.id).length}`).join('・')}）`),
        h('p', { class: 'small' }, `最後の書き出し: ${settings.lastExportAt ? fmtDate(settings.lastExportAt, true) : 'まだありません'}`),
        h('div', { class: 'buttons' }, exportBtn, importBtn, wipeBtn),
        fileIn,
        h('p', { class: 'small muted' }, '書き出した zip は暗号化されていません。ファイルアプリで「このiPhone内」に保存するとクラウドには上がりません。ホーム画面のアイコンを消すとデータも消えるので、定期的に書き出してください。'),
        h('p', { class: 'small muted' }, `端末の永続保存: ${persisted ? '許可済み' : '未許可（ホーム画面に追加して使うと消されにくくなります）'}`),
      ),
      h(
        'section',
        { class: 'card' },
        h('h2', {}, 'このアプリについて'),
        h('p', { class: 'small muted' }, '写真と数値はこの端末の中（IndexedDB）だけに保存し、外部へは一切送りません。アクセス解析や広告もありません。数値は自分の写真どうしを比べるための目安で、医学的な判定ではありません。'),
        h('p', { class: 'small muted' }, `版: ${__APP_BUILD__}`),
      ),
    );
    void renderRepro();
    void renderThr();
  }

  root.append(h('h1', {}, '設定'), body);
  void render();
  return () => undefined;
}
