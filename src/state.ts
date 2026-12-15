import type { RegionId } from './types';

/** 画面をまたいで共有する、いま選んでいる部位 */
export const state = {
  region: 'crown' as RegionId,
  /** 比較画面で最初に選ぶ写真 */
  compare: { a: undefined as string | undefined, b: undefined as string | undefined },
};

export function navigate(route: string): void {
  location.hash = '#/' + route;
}
