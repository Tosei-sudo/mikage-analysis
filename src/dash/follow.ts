// 表示の部品「MIKAGE と連動」（B1。tsudo 2026-12-20 の設計「MIKAGE で開いた画像・選んだ記録・地図の範囲に、
// ダッシュボードの選択と地図が付いてくる（手元用）」）。これまではダッシュボード → MIKAGE の地図の向きだけだった。
// MIKAGE（mikage/view/follow/now。QGIS_SKYWATCH の mikage/core/dash_views/follow.py）が QGIS の今を答え、
// ページは変わったときだけ、ダッシュボードの選択（観測記録で選んだ記録、なければ開いた画像）と地図の範囲を合わせる。
// DOM なし（単体テストが読む）。
import { signal } from "@preact/signals-react";
import { referenced } from "../sql/text";

/** QGIS の今（MIKAGE の答え）。 */
export interface FollowNow {
  /** 見ているものが同じなら同じ（変わったときだけ合わせる）。 */
  key: string;
  /** 観測記録で記録している画像（なしは null）。 */
  image: { id: string; name: string; time: number | null; satellite: string } | null;
  /** 観測記録の一覧で選んだ記録（その画像）。 */
  records: { id: string; image: string }[];
  /** QGIS の地図の範囲（経緯度 [西, 南, 東, 北]。なしは null）。 */
  extent: [number, number, number, number] | null;
}

/** 合わせるもの（パネルの見え方 view.opts。なしは合わせる）。 */
export interface FollowOpts {
  records: boolean;
  image: boolean;
  map: boolean;
}

export function followOpts(v: Record<string, unknown> | undefined): FollowOpts {
  return { records: v?.records !== false, image: v?.image !== false, map: v?.map !== false };
}

/** ダッシュボードのデータ 1 つの、合わせるのに使う列（なしは ""）。 */
export interface FollowData {
  name: string;
  /** 読む MIKAGE の表の種類（TBL_…。わからなければ ""）。 */
  kind: string;
  /** 行の ID の列（画像カタログは画像 ID、観測記録は記録 ID）。 */
  idColumn: string;
  /** 画像 ID の列（観測記録など。画像カタログは idColumn）。 */
  imageColumn: string;
}

const IMAGE = "TBL_IMAGE_CATALOG";
const OBS = "TBL_OBSERVATION";
const IMAGE_GUESSES = ["IMAGE_ID", "IMG_ID"];
const OBS_GUESSES = ["OBS_ID", "RECORD_ID", "OBSERVATION_ID"];

const pick = (columns: string[], wanted: (string | undefined)[]): string => {
  for (const w of wanted) {
    if (!w) continue;
    const hit = columns.find((c) => c.toUpperCase() === w.toUpperCase());
    if (hit) return hit;
  }
  return "";
};

/**
 * データごとの列（`first` のデータを先に: パネルのデータ）。表の種類は問いが読む MIKAGE の表、列は答えの列から
 * 役割（設定ファイルの fields）・データの ID の列・名前の候補の順に。
 */
export function followDatas(
  defs: { name: string; text: string; key?: string }[],
  tables: { name: string; kind: string; roles: Record<string, string> }[],
  columnsOf: (name: string) => string[],
  first = "",
): FollowData[] {
  const ordered = [...defs.filter((d) => d.name === first), ...defs.filter((d) => d.name !== first)];
  return ordered.map((d) => {
    const used = referenced(d.text, tables.map((t) => t.name));
    const t = tables.find((x) => used.includes(x.name) && (x.kind === OBS || x.kind === IMAGE)) ?? tables.find((x) => used.includes(x.name));
    const cols = columnsOf(d.name);
    const kind = t?.kind ?? "";
    const idColumn = kind === IMAGE ? pick(cols, [t?.roles.id, d.key, ...IMAGE_GUESSES]) : kind === OBS ? pick(cols, [t?.roles.id, d.key, ...OBS_GUESSES]) : pick(cols, [d.key]);
    const imageColumn = kind === IMAGE ? idColumn : pick(cols, [t?.roles.imageId, ...IMAGE_GUESSES]);
    return { name: d.name, kind, idColumn, imageColumn };
  });
}

/** 合わせる選択（どのデータのどの列をどの値で）。 */
export interface FollowPick {
  data: string;
  column: string;
  keys: string[];
  label: string;
}

/**
 * QGIS の今 → ダッシュボードの選択: 観測記録で選んだ記録があれば、観測記録を読むデータでその記録。なければ開いた画像を、
 * 画像カタログを読むデータの画像 ID か、画像 ID の列のあるデータで。合わせるものがなければ null（選択を外す）。
 */
export function followPick(now: FollowNow, datas: FollowData[], o: FollowOpts): FollowPick | null {
  if (o.records && now.records.length) {
    const d = datas.find((x) => x.kind === OBS && x.idColumn);
    if (d) {
      const keys = now.records.map((r) => r.id);
      return { data: d.name, column: d.idColumn, keys, label: `MIKAGE で選択した記録（${keys.length.toLocaleString("ja-JP")} 件）` };
    }
  }
  if (o.image && now.image) {
    const d = datas.find((x) => x.kind === IMAGE && x.idColumn) ?? datas.find((x) => x.imageColumn);
    if (d) return { data: d.name, column: d.kind === IMAGE ? d.idColumn : d.imageColumn, keys: [now.image.id], label: `MIKAGE の画像 ${now.image.name || now.image.id}` };
  }
  return null;
}

export const samePick = (a: FollowPick | null, b: FollowPick | null): boolean =>
  a === b || (a !== null && b !== null && a.data === b.data && a.column === b.column && a.keys.length === b.keys.length && a.keys.every((k, i) => k === b.keys[i]));

/** 地図のパネルが寄せる範囲（MIKAGE と連動の「地図」。at が変わるたびに寄せる）。 */
export const followExtent = signal<{ box: [number, number, number, number]; at: number } | null>(null);
