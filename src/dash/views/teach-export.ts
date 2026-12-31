// 表示の部品「AI教師データの書き出し」の決まり: 観測記録のデータを画像ごとにまとめた一覧、選んだ画像の足し引き、MIKAGE への頼み
// （何枚かずつ）、ZIP に入れるファイルの名前、終わったあとの言葉。GeoJSON を作るのは MIKAGE（mikage/view/teach_export/boxes。
// QGIS の「観測記録をピクセル座標で書き出す」と同じ中身）。DOM なし（単体テストが読む）。
import { obsColumns, obsRows } from "../obs";
import { pathOf } from "../trees";

/** 1 枚の画像と、その画像の観測記録（データにあるもの）。 */
export interface TeachImage {
  id: string;
  name: string;
  t: number | null;
  satellite: string;
  /** 在の記録の数（消失・不在・不可は書き出さない）。 */
  count: number;
}

export interface TeachList {
  images: TeachImage[];
  /** 在の記録の大分類（多い順）。 */
  kinds: string[];
  /** 一覧にできない理由（"" はなし）。 */
  problem: string;
}

const text = (v: unknown) => (v === null || v === undefined ? "" : String(v).trim());

/** 観測記録のデータの行 → 画像の一覧（撮像日時の新しい順）。imageColumn: 画像 ID の列。 */
export function teachImages(columns: string[], rows: unknown[][], imageColumn: string): TeachList {
  const cols = obsColumns(columns);
  const none = (problem: string): TeachList => ({ images: [], kinds: [], problem });
  if (!imageColumn || !columns.includes(imageColumn)) return none("画像 ID の列なし。観測記録のデータが必要（「編集…」で元のデータを選択）");
  if (!cols.present && !cols.unseen) return none("在不在（PRESENT）の列なし。観測記録のデータが必要（「編集…」で元のデータを選択）");
  const [idAt, nameAt, satAt] = [imageColumn, cols.image, cols.satellite].map((c) => (c ? columns.indexOf(c) : -1));
  const images = new Map<string, TeachImage>();
  const kinds = new Map<string, number>();
  for (const o of obsRows(columns, rows, cols)) {
    const row = rows[o.i];
    const id = text(row[idAt]);
    if (!id) continue;
    let x = images.get(id);
    if (!x) images.set(id, (x = { id, name: "", t: null, satellite: "", count: 0 }));
    x.name ||= nameAt >= 0 ? text(row[nameAt]) : "";
    x.satellite ||= satAt >= 0 ? text(row[satAt]) : "";
    x.t ??= o.t;
    if (o.state !== "在") continue;
    x.count++;
    const top = pathOf(o.kind)[0];
    if (top) kinds.set(top, (kinds.get(top) ?? 0) + 1);
  }
  const list = [...images.values()].map((x) => ({ ...x, name: x.name || x.id }));
  list.sort((a, b) => (b.t ?? -Infinity) - (a.t ?? -Infinity) || a.name.localeCompare(b.name, "ja") || (a.id < b.id ? -1 : 1));
  return { images: list, kinds: [...kinds].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "ja")).map(([k]) => k), problem: "" };
}

/** 一覧に出す画像: ほかのパネルの選択（hits: 画像 ID → 選択に合う記録の数。選んでいなければ null）と、画像名の検索で。 */
export function shownImages(images: TeachImage[], hits: ReadonlyMap<string, number> | null, search: string): TeachImage[] {
  const words = search.normalize("NFKC").toLowerCase().split(/\s+/).filter(Boolean);
  return images.filter((x) => (!hits || hits.has(x.id)) && words.every((w) => `${x.name} ${x.satellite}`.normalize("NFKC").toLowerCase().includes(w)));
}

/** 選んだ画像の足し引き（一覧から外れた画像の選択は残す: 分類や衛星を切り替えながら足せるように）。 */
export function withTicks(ticks: ReadonlySet<string>, ids: Iterable<string>, on: boolean): Set<string> {
  const out = new Set(ticks);
  for (const id of ids) {
    if (on) out.add(id);
    else out.delete(id);
  }
  return out;
}

// ---- MIKAGE への頼み --------------------------------------------------------------------------------------

/** 1 回に頼む画像の数（進みぐあいを出し、取り消しがすぐ効くように少しずつ）。 */
export const AT_ONCE = 4;

/** 頼みの中身（kind: 書く大分類。"" はすべて。measuredOnly: 長さを測っていない記録を書かない）。 */
export const askBody = (images: string[], kind: string, measuredOnly: boolean) => ({ images, kinds: kind ? [kind] : [], measuredOnly });

/** 1 枚の画像の答え（why が "" でなければ書けなかった理由で、ほかの値はない）。 */
export interface TeachAnswer {
  id: string;
  name: string;
  why: string;
  text?: string;
  count?: number;
  /** 書かなかった記録（理由 → 数）。 */
  skipped?: Record<string, number>;
  /** 位置合わせ（位置ずらし・自動位置補正）をした画像。 */
  moved?: boolean;
  /** ポリゴンのない（画素だけの）記録の数・点検で自動継続の（人が個別に見ていない）記録の数。 */
  unplaced?: number;
  unlooked?: number;
  /** 記録と画像でいちばん高い機密区分。 */
  level?: string;
  note?: string;
}

export function chunks<T>(list: T[], size = AT_ONCE): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

// ---- ZIP の中のファイル -------------------------------------------------------------------------------------

/** 画像ファイルの拡張子（GeoJSON の名前から除く。学習の道具は、拡張子の前が同じ名前どうしを組にする）。 */
const IMAGE_FILE = /\.(tiff?|jp2|j2k|jpe?g|png|img|ntf|nitf|vrt|ecw|sid|h5|hdf5?|nc|bil|bsq|pix)$/i;
const MOST_NAME = 150;

/** 画像ごとの GeoJSON のファイル名（画像名の拡張子の前 + .geojson。同じ名前は _2 から番号。大文字・小文字は区別しない）。 */
export function fileNames(names: string[]): string[] {
  const used = new Set<string>();
  return names.map((name) => {
    const base = name.trim().replace(IMAGE_FILE, "").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_").slice(0, MOST_NAME).replace(/[. ]+$/, "") || "無題";
    let out = base;
    for (let n = 2; used.has(out.toLowerCase()); n++) out = `${base}_${n}`;
    used.add(out.toLowerCase());
    return `${out}.geojson`;
  });
}

// ---- 終わったあとの言葉 ---------------------------------------------------------------------------------------

export interface TeachDone {
  /** 書いた画像・記録の数。 */
  images: number;
  records: number;
  /** 書けなかった画像（名前と理由）。 */
  failed: { name: string; why: string }[];
  /** 注意（書かなかった記録の理由と数など。1 行ずつ）。 */
  notes: string[];
}

const n = (x: number) => x.toLocaleString("ja-JP");

export function summaryOf(answers: TeachAnswer[]): TeachDone {
  const made = answers.filter((x) => !x.why);
  const sum = (of: (x: TeachAnswer) => number | undefined) => made.reduce((k, x) => k + (of(x) ?? 0), 0);
  const skipped = new Map<string, number>();
  for (const x of made) for (const [why, k] of Object.entries(x.skipped ?? {})) skipped.set(why, (skipped.get(why) ?? 0) + k);
  const [empty, moved, unplaced, unlooked] = [made.filter((x) => !x.count).length, made.filter((x) => x.moved).length, sum((x) => x.unplaced), sum((x) => x.unlooked)];
  return {
    images: made.length, records: sum((x) => x.count),
    failed: answers.filter((x) => x.why).map((x) => ({ name: x.name, why: x.why })),
    notes: [
      ...(skipped.size ? [`書き出しの対象外の記録: ${[...skipped].sort((a, b) => b[1] - a[1]).map(([why, k]) => `${why} ${n(k)} 件`).join("・")}`] : []),
      ...(empty ? [`記録 0 件の画像 ${n(empty)} 枚（対象のない画像として保存）`] : []),
      ...(moved ? [`位置合わせをした画像 ${n(moved)} 枚（座標は生画像の画素）`] : []),
      ...(unlooked ? [`点検で自動継続の記録（人が個別に見ていない）${n(unlooked)} 件（ai_continuation の値で判別し、学習から除外可能）`] : []),
      ...(unplaced ? [`ポリゴンなし（画素のみ）の記録 ${n(unplaced)} 件`] : []),
      ...made.flatMap((x) => (x.note ? [`${x.name}: ${x.note}`] : [])),
    ],
  };
}
