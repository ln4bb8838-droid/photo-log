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

const ROUTES: { id: string; label: string; icon: string; view: View }[] = [
  { id: 'capture', label: '撮影', icon: '◉', view: captureView },
  { id: 'history', label: '履歴', icon: '▦', view: historyView },
  { id: 'compare', label: '比較', icon: '◧', view: compareView },
  { id: 'graph', label: 'グラフ', icon: '⟋', view: graphView },
  { id: 'settings', label: '設定', icon: '⚙', view: settingsView },
];

const app = document.getElementById('app')!;
const banner = h('div', { class: 'banner hidden' });
const main = h('main');
const tabs = h('nav', { class: 'tabs' });
app.append(banner, main, tabs);

for (const r of ROUTES) {
  tabs.append(
    h('a', { href: `#/${r.id}`, 'data-route': r.id }, h('span', { class: 'ic', 'aria-hidden': 'true' }, r.icon), h('span', {}, r.label)),
  );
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
  window.addEventListener('load', () => {
    navigator.serviceWorker.register(import.meta.env.BASE_URL + 'sw.js').catch(() => undefined);
  });
}
