import './style.css';
import { needsExportReminder } from './backup';
import { getSettings, listPhotos } from './db';
import { navigate } from './state';
import { setSoundMethod } from './sound';
import { captureView } from './views/capture';
import { compareView } from './views/compare';
import { graphView } from './views/graph';
import { historyView } from './views/history';
import { settingsView } from './views/settings';
import { clear, h } from './ui';

type View = (root: HTMLElement) => () => void;

// タブのアイコン（SVG を直接書き、外部から読み込まない）
const ICONS: Record<string, string> = {
  capture:
    '<path d="M4 8.5A2.5 2.5 0 0 1 6.5 6h1.6l1.3-1.8A1.5 1.5 0 0 1 10.6 3.5h2.8a1.5 1.5 0 0 1 1.2.7L15.9 6h1.6A2.5 2.5 0 0 1 20 8.5v8a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 16.5z"/><circle cx="12" cy="12.3" r="3.6"/>',
  history:
    '<rect x="4" y="4" width="7" height="7" rx="1.8"/><rect x="13" y="4" width="7" height="7" rx="1.8"/><rect x="4" y="13" width="7" height="7" rx="1.8"/><rect x="13" y="13" width="7" height="7" rx="1.8"/>',
  compare:
    '<rect x="3.5" y="5" width="17" height="14" rx="2.5"/><path d="M12 3v18"/><path d="M8 10l-2 2 2 2M16 10l2 2-2 2"/>',
  graph: '<path d="M4 4v15.5a.5.5 0 0 0 .5.5H20"/><path d="M7.5 15l3.5-4.5 3 2.5 5-6.5"/>',
  settings:
    '<circle cx="12" cy="12" r="3.2"/><path d="M12 2.8v2.4M12 18.8v2.4M21.2 12h-2.4M5.2 12H2.8M18.5 5.5l-1.7 1.7M7.2 16.8l-1.7 1.7M18.5 18.5l-1.7-1.7M7.2 7.2L5.5 5.5"/>',
};

const ROUTES: { id: string; label: string; view: View }[] = [
  { id: 'capture', label: '撮影', view: captureView },
  { id: 'history', label: '履歴', view: historyView },
  { id: 'compare', label: '比較', view: compareView },
  { id: 'graph', label: 'グラフ', view: graphView },
  { id: 'settings', label: '設定', view: settingsView },
];

const app = document.getElementById('app')!;
const banner = h('div', { class: 'banner hidden' });
const main = h('main');
const tabs = h('nav', { class: 'tabs' });
app.append(banner, main, tabs);

for (const r of ROUTES) {
  const a = h('a', { href: `#/${r.id}`, 'data-route': r.id }, h('span', { class: 'ic', 'aria-hidden': 'true' }), h('span', { class: 'lbl' }, r.label));
  a.querySelector('.ic')!.innerHTML =
    `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICONS[r.id]}</svg>`;
  tabs.append(a);
}

let cleanup: (() => void) | null = null;

function route() {
  const id = location.hash.replace(/^#\/?/, '') || 'capture';
  const r = ROUTES.find((x) => x.id === id) ?? ROUTES[0];
  cleanup?.();
  clear(main);
  tabs.querySelectorAll('a').forEach((a) => a.classList.toggle('on', a.dataset.route === r.id));
  cleanup = r.view(main);
  window.scrollTo(0, 0);
  void updateBanner();
}

async function updateBanner() {
  const [settings, photos] = await Promise.all([getSettings(), listPhotos()]);
  const show = needsExportReminder(settings, photos[0]?.takenAt);
  clear(banner);
  banner.classList.toggle('hidden', !show);
  if (show) {
    banner.append(
      h('span', {}, '最後の書き出しから30日以上たちました。バックアップを書き出しましょう。'),
      h('button', { type: 'button', onclick: () => navigate('settings') }, '書き出しへ'),
    );
  }
}

window.addEventListener('hashchange', route);
document.addEventListener('photolog:exported', () => void updateBanner());
void getSettings().then((s) => setSoundMethod(s.soundMethod));
route();

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  // 新しい版の Service Worker に切り替わったら、一度だけ読み込み直して新しい画面にする
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloaded) return;
    reloaded = true;
    location.reload();
  });
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register(import.meta.env.BASE_URL + 'sw.js', { updateViaCache: 'none' })
      .then((reg) => {
        // ホーム画面版は裏から戻っても読み込み直さないので、戻るたびに更新を確かめる
        const check = () => void reg.update().catch(() => undefined);
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') check();
        });
        check();
      })
      .catch(() => undefined);
  });
}
