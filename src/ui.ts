// 小さな DOM ヘルパー。フレームワークは使わない。
import type { RegionId } from './types';
import { REGIONS } from './types';

type Attrs = Record<string, string | number | boolean | undefined | null | EventListener>;
type Child = Node | string | number | null | undefined | false;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Attrs = {},
  ...children: (Child | Child[])[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'class') el.className = String(v);
    else if (k in el && typeof v !== 'string') (el as unknown as Record<string, unknown>)[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : String(c));
  }
  return el;
}

export function clear(el: Element): void {
  while (el.firstChild) el.firstChild.remove();
}

/** Blob から一時URLを作り、ビューを離れるときにまとめて解放する */
export class UrlBag {
  private urls: string[] = [];
  url(b: Blob): string {
    const u = URL.createObjectURL(b);
    this.urls.push(u);
    return u;
  }
  revoke(): void {
    this.urls.forEach((u) => URL.revokeObjectURL(u));
    this.urls = [];
  }
}

export function segmented<T extends string>(
  options: { value: T; label: string }[],
  current: T,
  onChange: (v: T) => void,
): HTMLElement {
  const wrap = h('div', { class: 'seg', role: 'tablist' });
  for (const o of options) {
    const b = h('button', { type: 'button', class: o.value === current ? 'on' : '', role: 'tab' }, o.label);
    b.addEventListener('click', () => {
      wrap.querySelectorAll('button').forEach((x) => x.classList.remove('on'));
      b.classList.add('on');
      onChange(o.value);
    });
    wrap.append(b);
  }
  return wrap;
}

export function regionPicker(current: RegionId, onChange: (r: RegionId) => void): HTMLElement {
  return segmented(
    REGIONS.map((r) => ({ value: r.id, label: r.name })),
    current,
    onChange,
  );
}

export function fmtDate(t: number, withTime = false): string {
  const d = new Date(t);
  const pad = (n: number) => String(n).padStart(2, '0');
  const s = `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())}`;
  return withTime ? `${s} ${pad(d.getHours())}:${pad(d.getMinutes())}` : s;
}

export function fmtPct(v: number | undefined, digits = 1): string {
  return v === undefined || !Number.isFinite(v) ? '—' : `${(v * 100).toFixed(digits)}%`;
}

export function daysBetween(a: number, b: number): number {
  return Math.floor((b - a) / 86400_000);
}

export function toast(msg: string, ms = 2500): void {
  document.querySelectorAll('.toast').forEach((x) => x.remove());
  const t = h('div', { class: 'toast', role: 'status' }, msg);
  document.body.append(t);
  setTimeout(() => t.remove(), ms);
}

/** 全画面のシート（モーダル）を開く。閉じる関数を返す */
export function openSheet(build: (close: () => void) => Node, onClose?: () => void): () => void {
  const back = h('div', { class: 'sheet-back' });
  const sheet = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true' });
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    back.remove();
    onClose?.();
  };
  sheet.append(build(close));
  back.append(sheet);
  document.body.append(back);
  return close;
}

export function scoreStars(v: number | undefined): string {
  return v ? '★'.repeat(v) + '☆'.repeat(5 - v) : '';
}

export const LANDMARK_HINTS: Record<RegionId, [string, string]> = {
  crown: ['① つむじの中心', '② つむじから前方の見つけやすい点（ほくろ・分け目の端など）'],
  hairline: ['① 左の生え際の角', '② 右の生え際の角'],
};
