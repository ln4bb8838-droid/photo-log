export type RegionId = 'crown' | 'hairline';

export interface Point {
  x: number;
  y: number;
}

/** 相似変換 (回転・拡大・平行移動)。 x' = a*x - b*y + tx, y' = b*x + a*y + ty */
export interface Similarity {
  a: number;
  b: number;
  tx: number;
  ty: number;
}

export interface Conditions {
  /** 洗髪後か */
  washed: boolean;
  /** 照明: いつもの / 別の */
  light: 'usual' | 'other';
}

export interface Photo {
  id: string;
  takenAt: number;
  regionId: RegionId;
  /** 原寸の写真。消さずに残し、あとから計算し直せるようにする */
  image: Blob;
  width: number;
  height: number;
  thumb: Blob;
  /** 位置合わせ後（正規化済み・基準写真の作業サイズ）の画像 */
  aligned?: Blob;
  /** 原寸座標での目印2点 */
  landmarks?: [Point, Point];
  /** 原寸座標 → 基準写真の原寸座標 への変換 */
  transform?: Similarity;
  metrics: { scalpRatio?: number };
  selfScore?: number;
  note: string;
  conditions: Conditions;
  /** 撮影時の端末の傾き（度） */
  tilt?: { beta: number; gamma: number };
}

export type Roi =
  | { type: 'circle'; cx: number; cy: number; r: number }
  | { type: 'polygon'; points: Point[] };

export interface Region {
  id: RegionId;
  name: string;
  referencePhotoId?: string;
  /** 位置合わせ後の画像上の正規化座標 (0..1)。円の r は短辺に対する割合 */
  roi?: Roi;
}

export interface Settings {
  /** 服薬開始日 (YYYY-MM-DD) */
  startDate?: string;
  lastExportAt?: number;
  /** 明るい・暗いを分ける基準値 (0..255)。基準写真で決めて固定 */
  threshold: Partial<Record<RegionId, number>>;
  /** 再現性テストで測った指標のブレ幅（割合, 0..1） */
  noiseBand: Partial<Record<RegionId, number>>;
  /** シャッターの音（タイマーのカウント・シャッターの瞬間・連写の終わり）。未設定はオン */
  shutterSound?: boolean;
  /** 音の鳴らし方。未設定は自動（ホーム画面版は audio 要素、ブラウザは Web Audio） */
  soundMethod?: 'auto' | 'webaudio' | 'element';
}

export const REGIONS: { id: RegionId; name: string }[] = [
  { id: 'crown', name: '頭頂部' },
  { id: 'hairline', name: '生え際' },
];

export function regionName(id: RegionId): string {
  return REGIONS.find((r) => r.id === id)?.name ?? id;
}
