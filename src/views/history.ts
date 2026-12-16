// 履歴画面: 部位ごとのサムネイル一覧と、写真ごとの操作。
import { deletePhoto, getPhoto, getRegion, listPhotos, putPhoto, putRegion } from '../db';
import { ensureThreshold, reprocessRegion } from '../imaging/client';
import { navigate, state } from '../state';
import type { Conditions, Photo } from '../types';
import { regionName } from '../types';
import { clear, fmtDate, fmtPct, h, openSheet, regionPicker, scoreStars, segmented, toast, UrlBag } from '../ui';
import { openLandmarkEditor } from './landmarks';
import { openRoiEditor } from './roi';

export function historyView(root: HTMLElement): () => void {
  const urls = new UrlBag();
  const list = h('div');

  async function render() {
    urls.revoke();
    clear(list);
    const region = await getRegion(state.region);
    const photos = (await listPhotos(state.region)).reverse();
    const ref = photos.find((p) => p.id === region.referencePhotoId);
    const head = h(
      'div',
      { class: 'card' },
      h('div', { class: 'small' }, `基準写真: ${ref ? fmtDate(ref.takenAt) : 'なし'}${ref && !ref.landmarks ? '（目印がまだありません）' : ''}`),
      h('div', { class: 'small' }, `調べる領域: ${region.roi ? (region.roi.type === 'circle' ? '円' : '多角形') : '未指定'}`),
      h(
        'div',
        { class: 'buttons' },
        h('button', { type: 'button', disabled: !ref?.aligned, onclick: () => openRoiEditor(state.region, render) }, '領域を指定'),
        h('button', { type: 'button', onclick: () => navigate('compare') }, '比較へ'),
      ),
    );
    list.append(head);
    if (photos.length === 0) {
      list.append(h('p', { class: 'muted' }, `${regionName(state.region)}の写真はまだありません。撮影タブから撮りましょう。`));
      return;
    }
    const grid = h('div', { class: 'grid' });
    for (const p of photos) {
      const isRef = p.id === region.referencePhotoId;
      grid.append(
        h(
          'button',
          { type: 'button', class: 'thumb', onclick: () => openDetail(p.id) },
          h('img', { src: urls.url(p.thumb), alt: fmtDate(p.takenAt), loading: 'lazy' }),
          h('div', { class: 'thumb-meta' },
            h('div', {}, fmtDate(p.takenAt)),
            h('div', {}, fmtPct(p.metrics.scalpRatio), ' ', h('span', { class: 'star' }, scoreStars(p.selfScore))),
            h('div', { class: 'badges' },
              isRef ? h('span', { class: 'badge ref' }, '基準') : null,
              !p.aligned ? h('span', { class: 'badge warn' }, '未位置合わせ') : null,
              p.conditions.washed ? h('span', { class: 'badge' }, '洗髪後') : null,
              p.conditions.light === 'other' ? h('span', { class: 'badge' }, '別照明') : null,
            ),
            p.note ? h('div', { class: 'note' }, p.note) : null,
          ),
        ),
      );
    }
    list.append(grid);
  }

  function openDetail(id: string) {
    void (async () => {
      const p = await getPhoto(id);
      if (!p) return;
      const region = await getRegion(p.regionId);
      const isRef = region.referencePhotoId === p.id;
      const bag = new UrlBag();
      openSheet(
        (close) => {
          const img = h('img', { class: 'detail-img', src: bag.url(p.image), alt: '' });
          const viewSeg = p.aligned
            ? segmented(
                [
                  { value: 'orig', label: '元の写真' },
                  { value: 'aligned', label: '位置合わせ後' },
                ],
                'orig',
                (v) => (img.src = bag.url(v === 'orig' ? p.image : p.aligned!)),
              )
            : null;
          const note = h('textarea', { rows: 2 }) as HTMLTextAreaElement;
          note.value = p.note;
          const washed = h('input', { type: 'checkbox', checked: p.conditions.washed }) as HTMLInputElement;
          let light: Conditions['light'] = p.conditions.light;
          let score = p.selfScore;
          const done = () => {
            close();
            void render();
          };
          const save = async () => {
            const cur = (await getPhoto(p.id))!;
            const next: Photo = { ...cur, note: note.value.trim(), conditions: { washed: washed.checked, light } };
            if (score) next.selfScore = score;
            else delete next.selfScore;
            await putPhoto(next);
            toast('保存しました');
            done();
          };
          const setRef = async () => {
            if (!confirm('この写真を基準写真にします。全写真の位置合わせと指標を計算し直し、基準値も決め直します。')) return;
            await putRegion({ ...(await getRegion(p.regionId)), referencePhotoId: p.id });
            close();
            if (!p.landmarks) {
              toast('基準写真に目印を2点打ってください');
              openLandmarkEditor(p.id, () => void render());
              return;
            }
            await ensureThreshold(p.regionId, true);
            await reprocessRegion(p.regionId);
            toast('基準写真を変えて計算し直しました');
            void render();
          };
          const del = async () => {
            if (!confirm(`${fmtDate(p.takenAt, true)} の写真を削除します。元に戻せません。`)) return;
            await deletePhoto(p.id);
            toast('削除しました');
            done();
          };
          const compareWith = () => {
            state.compare.b = p.id;
            close();
            navigate('compare');
          };
          return h(
            'div',
            { class: 'detail' },
            h('h2', {}, `${regionName(p.regionId)} ${fmtDate(p.takenAt, true)}${isRef ? '（基準）' : ''}`),
            viewSeg,
            img,
            h('p', { class: 'small' }, `頭皮の見える割合: ${fmtPct(p.metrics.scalpRatio)}`),
            h('label', { class: 'row' }, washed, ' 洗髪後'),
            h('div', { class: 'field' }, h('span', {}, '照明'), segmented(
              [
                { value: 'usual', label: 'いつもの' },
                { value: 'other', label: '別の照明' },
              ],
              light,
              (v) => (light = v as Conditions['light']),
            )),
            h('div', { class: 'field' }, h('span', {}, '自分の評価（5段階）'), segmented(
              [{ value: '', label: '—' }, ...[1, 2, 3, 4, 5].map((n) => ({ value: String(n), label: String(n) }))],
              score ? String(score) : '',
              (v) => (score = v ? Number(v) : undefined),
            )),
            note,
            h('div', { class: 'buttons' },
              h('button', { type: 'button', onclick: () => { close(); openLandmarkEditor(p.id, () => void render()); } }, p.landmarks ? '目印を打ち直す' : '目印を打つ'),
              h('button', { type: 'button', onclick: compareWith }, 'これと比較'),
              isRef ? null : h('button', { type: 'button', onclick: () => void setRef() }, '基準写真にする'),
            ),
            h('div', { class: 'buttons' },
              h('button', { type: 'button', class: 'danger', onclick: () => void del() }, '削除'),
              h('button', { type: 'button', onclick: () => close() }, '閉じる'),
              h('button', { type: 'button', class: 'primary', onclick: () => void save() }, '保存'),
            ),
          );
        },
        () => bag.revoke(),
      );
    })();
  }

  root.append(
    h('h1', {}, '履歴'),
    regionPicker(state.region, (r) => {
      state.region = r;
      void render();
    }),
    list,
  );
  void render();
  return () => urls.revoke();
}
