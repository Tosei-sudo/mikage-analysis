// 表示の部品「対象物の流れ」（A8。設計 https://claude.ai/artifact/MPgqU5GP6bq2HtiNpbFUCk、tsudo 2026-12-20「ほな全部作って」）:
// 選んだ個体・対象物の記録を撮像日時の順に、画像から切り出した小さな絵で並べる。枠の色は在（活動の色）・消失・不在・不可
// （MIKAGE の観測記録ドックの流れと同じ決め方: obs.ts の obsRows）。押すとその記録を選ぶ。
// 絵は MIKAGE の表示の窓口（mikage/view/obs_flow/chip。QGIS_SKYWATCH の core/dash_views/obs_flow.py）が画像を GDAL で読んで
// 切り出し、画像補正と同じ計算で補正した PNG（ブラウザに残らない）。ページは記録の画像 ID・位置（記録の画素があればそれも）を渡す。
// DOM なし（単体テストが読む）。
import { type ObsCols, type ObsRow, type ObsState, byTime, obsColumns, obsRows } from "../obs";
import { pointOf } from "../obs-trend";
import type { ViewQuery } from "../views";

/** 流れに使う列（観測記録の列のほかに）。 */
export interface FlowCols extends ObsCols {
  /** 画像 ID（画像カタログの ID。記録の IMAGE_ID）。 */
  imageId: string;
  imageName: string;
  /** 記録の画素のファイルと画素（記録の IMAGE_FILE・PIXEL_X・PIXEL_Y）。 */
  file: string;
  px: string;
  py: string;
  /** 経度・緯度の列（形状の列がないとき）。 */
  lon: string;
  lat: string;
}

const FLOW_NAMES: Record<"imageId" | "imageName" | "file" | "px" | "py" | "lon" | "lat", string[]> = {
  imageId: ["IMAGE_ID", "画像ID"],
  imageName: ["IMAGE_NAME", "画像名"],
  file: ["IMAGE_FILE", "画像ファイル"],
  px: ["PIXEL_X", "画素X"],
  py: ["PIXEL_Y", "画素Y"],
  lon: ["LON", "LONGITUDE", "経度"],
  lat: ["LAT", "LATITUDE", "緯度"],
};

/** データの列から流れの列の見当を付ける（大文字・小文字は区別しない）。 */
export function flowColumns(columns: string[]): FlowCols {
  const upper = new Map(columns.map((c) => [c.toUpperCase(), c]));
  const find = (names: string[]) => names.map((n) => upper.get(n.toUpperCase())).find(Boolean) ?? "";
  const out = { ...obsColumns(columns) } as FlowCols;
  for (const [role, names] of Object.entries(FLOW_NAMES)) (out as unknown as Record<string, string>)[role] = find(names);
  return out;
}

/** 流れの 1 件（観測記録の 1 行）。 */
export interface FlowRecord {
  /** データの行。 */
  i: number;
  /** 記録 ID（"" はなし: 選べない）。 */
  id: string;
  t: number | null;
  state: ObsState;
  activity: string;
  /** 画像 ID・画像名・衛星名。 */
  image: string;
  imageName: string;
  satellite: string;
  /** 記録の位置（null は位置なし: 切り出せない）。 */
  lon: number | null;
  lat: number | null;
  length: number | null;
  width: number | null;
  heading: number | null;
  /** 記録の画素のファイルと画素。 */
  file: string;
  px: number | null;
  py: number | null;
  /** 1 つ前の在の記録からの距離（m。どちらかが在でなければ null）。 */
  moved: number | null;
}

/** 流れ（1 つの個体・対象物）。 */
export interface FlowThing {
  who: string;
  name: string;
  kind: string;
  /** 撮像日時の順（古い方から）。多いときは新しい方の MOST_RECORDS 件。 */
  records: FlowRecord[];
  /** 省いた古い記録の数。 */
  cut: number;
  /** 最後の記録の時刻。 */
  last: number | null;
}

/** 1 つの流れに出す記録の数・一度に出す流れの数の上限。 */
export const MOST_RECORDS = 60;
export const MOST_THINGS = 6;
/** 動いたとみなす距離（m。MIKAGE の flows.MOVE_METRES）。 */
export const MOVE_METRES = 30;

const text = (v: unknown) => (v === null || v === undefined ? "" : String(v).trim());
const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(String(v).trim());
  return Number.isFinite(n) ? n : null;
};

/** 2 点の距離（m。MIKAGE の geo.get_distance と同じ球の半径）。 */
export function metres(a: [number, number], b: [number, number]): number {
  const R = 6371008.8;
  const f1 = (a[1] * Math.PI) / 180;
  const f2 = (b[1] * Math.PI) / 180;
  const df = f2 - f1;
  const dl = ((b[0] - a[0]) * Math.PI) / 180;
  const s = Math.sin(df / 2) ** 2 + Math.cos(f1) * Math.cos(f2) * Math.sin(dl / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** データの行 → 流れの記録（状態は obsRows: 削除した記録・在不在の分からない記録は除く）と、行をまとめる鍵。 */
export function flowRecords(columns: string[], rows: unknown[][], cols: FlowCols, names: Map<string, string> = new Map()): { list: ObsRow[]; records: Map<number, FlowRecord> } {
  const list = obsRows(columns, rows, cols, names);
  const at = (c: string) => (c ? columns.indexOf(c) : -1);
  const [idI, imI, inI, saI, shI, lnI, ltI, leI, wiI, heI, fiI, pxI, pyI] = [
    cols.record, cols.imageId || cols.image, cols.imageName, cols.satellite, cols.shape, cols.lon, cols.lat, cols.length, cols.width, cols.heading, cols.file, cols.px, cols.py,
  ].map(at);
  const records = new Map<number, FlowRecord>();
  for (const o of list) {
    const r = rows[o.i];
    const p = shI >= 0 ? pointOf(r[shI]) : null;
    const lon = p ? p[0] : lnI >= 0 ? num(r[lnI]) : null;
    const lat = p ? p[1] : ltI >= 0 ? num(r[ltI]) : null;
    records.set(o.i, {
      i: o.i, id: idI >= 0 ? text(r[idI]) : "", t: o.t, state: o.state, activity: o.activity,
      image: imI >= 0 ? text(r[imI]) : "", imageName: inI >= 0 ? text(r[inI]) : "", satellite: saI >= 0 ? text(r[saI]) : "",
      lon: lon !== null && lat !== null ? lon : null, lat: lon !== null && lat !== null ? lat : null,
      length: leI >= 0 ? num(r[leI]) : null, width: wiI >= 0 ? num(r[wiI]) : null, heading: heI >= 0 ? num(r[heI]) : null,
      file: fiI >= 0 ? text(r[fiI]) : "", px: pxI >= 0 ? num(r[pxI]) : null, py: pyI >= 0 ? num(r[pyI]) : null, moved: null,
    });
  }
  return { list, records };
}

/** 個体・対象物の一覧（対象の選び方。最後の記録が新しい順）。 */
export function thingsOf(list: ObsRow[]): { who: string; name: string; kind: string; last: number | null; count: number }[] {
  const m = new Map<string, { who: string; name: string; kind: string; last: number | null; count: number }>();
  for (const o of [...list].sort(byTime)) {
    const had = m.get(o.who) ?? { who: o.who, name: o.name, kind: o.kind, last: null, count: 0 };
    had.count++;
    if (o.t !== null) had.last = o.t;
    had.name = o.name || had.name;
    had.kind = o.kind || had.kind;
    m.set(o.who, had);
  }
  return [...m.values()].sort((a, b) => (b.last ?? -Infinity) - (a.last ?? -Infinity) || a.name.localeCompare(b.name, "ja", { numeric: true }));
}

/** 個体・対象物の流れ（whos の順。記録は撮像日時の順、新しい方の most 件）。 */
export function flowsOf(list: ObsRow[], records: Map<number, FlowRecord>, whos: string[], most = MOST_RECORDS): FlowThing[] {
  const out: FlowThing[] = [];
  for (const who of whos) {
    const mine = list.filter((o) => o.who === who).sort(byTime);
    if (!mine.length) continue;
    const top = mine[mine.length - 1];
    const named = [...mine].reverse().find((o) => o.name) ?? top;
    const kinded = [...mine].reverse().find((o) => o.kind) ?? top;
    const all = mine.map((o) => ({ ...records.get(o.i)! }));
    // 動いた距離: 在の記録どうし（MIKAGE の流れの「移動」と同じ）
    let prev: FlowRecord | null = null;
    for (const r of all) {
      if (r.state !== "在") continue;
      if (prev && prev.lon !== null && prev.lat !== null && r.lon !== null && r.lat !== null) r.moved = metres([prev.lon, prev.lat], [r.lon, r.lat]);
      prev = r;
    }
    const cut = Math.max(0, all.length - most);
    out.push({ who, name: named.name, kind: kinded.kind, records: cut ? all.slice(cut) : all, cut, last: top.t });
  }
  return out;
}

/** 選んだ行（ほかのパネルの選択で絞った行）の個体・対象物（記録の新しい順、most まで）。 */
export function whosOf(list: ObsRow[], rows: Set<number>, most = MOST_THINGS): { whos: string[]; more: number } {
  const seen: string[] = [];
  for (const o of [...list].sort(byTime).reverse()) if (rows.has(o.i) && !seen.includes(o.who)) seen.push(o.who);
  return { whos: seen.slice(0, most), more: Math.max(0, seen.length - most) };
}

// ---- 見え方 --------------------------------------------------------------------------------------------

/** 切り出す広さ（自動 = 長さの 2.5 倍・なければ 200 m）。 */
export const SPANS: [number | "auto", string][] = [["auto", "自動（長さの 2.5 倍）"], [50, "50 m"], [100, "100 m"], [200, "200 m"], [500, "500 m"], [1000, "1 km"], [2000, "2 km"], [5000, "5 km"]];
/** 絵の大きさ（画面の px）。 */
export const SIZES: [number, string][] = [[80, "小"], [112, "中"], [160, "大"], [224, "特大"]];
export const AUTO_SPAN = { times: 2.5, none: 200, least: 60, most: 5000 };

export interface FlowOpts {
  span: number | "auto";
  size: number;
  /** 前端を上に（向きのある記録の絵を回す）。 */
  turn: boolean;
  /** 記録の印を重ねる。 */
  marks: boolean;
  /** 明るさの合わせ方: 画像全体（MIKAGE で画像を開いたとき）か、絵ごと（DRA）。 */
  stretch: FlowStretch;
}

export type FlowStretch = "image" | "chip";
/** 明るさの合わせ方（MIKAGE の chip の stretch）。 */
export const STRETCHES: [FlowStretch, string][] = [["image", "画像全体で合わせる（MIKAGE で開いたとき）"], ["chip", "絵ごとに合わせる（DRA）"]];

/** 見え方（パネルの view.opts。読めない値は既定）。 */
export function flowOpts(v: Record<string, unknown> | undefined): FlowOpts {
  const span = SPANS.find(([k]) => k === v?.span)?.[0] ?? "auto";
  const size = SIZES.find(([k]) => k === v?.size)?.[0] ?? 112;
  return { span, size, turn: v?.turn === true, marks: v?.marks !== false, stretch: v?.stretch === "chip" ? "chip" : "image" };
}

/** 既定と違うものだけ残す（view.opts に書く値）。 */
export function flowOptsToSave(o: FlowOpts): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (o.span !== "auto") out.span = o.span;
  if (o.size !== 112) out.size = o.size;
  if (o.turn) out.turn = true;
  if (!o.marks) out.marks = false;
  if (o.stretch !== "image") out.stretch = o.stretch;
  return out;
}

/** 流れの絵の広さ（m）: 決めた広さ、自動は流れの中でいちばん長い記録の 2.5 倍（なければ 200 m）。 */
export function spanOf(thing: FlowThing, o: FlowOpts): number {
  if (o.span !== "auto") return o.span;
  const longest = Math.max(0, ...thing.records.map((r) => Math.max(r.length ?? 0, r.width ?? 0)));
  if (!longest) return AUTO_SPAN.none;
  return Math.round(Math.min(AUTO_SPAN.most, Math.max(AUTO_SPAN.least, longest * AUTO_SPAN.times)));
}

/** 回すとき（前端を上に）に読む広さの倍（回しても四隅が空かない: √2）。 */
export const TURN_MORE = Math.SQRT2;

/** 絵を回す角度（度。前端を上に。向きのない記録・回さないときは 0）。 */
export const turnOf = (r: FlowRecord, o: FlowOpts): number => (o.turn && r.heading !== null ? -r.heading : 0);

/** 1 件の絵の問い（MIKAGE の chip）。位置・画像のない記録は null（切り出せない）。 */
export function chipQuery(r: FlowRecord, span: number, px: number, turned: boolean, stretch: FlowStretch = "image"): ViewQuery | null {
  if (r.lon === null || r.lat === null || !(r.image || r.imageName)) return null;
  const more = turned ? TURN_MORE : 1;
  const q: ViewQuery = {
    image: r.image || r.imageName, name: r.imageName && r.imageName !== r.image ? r.imageName : null,
    lon: Number(r.lon.toFixed(7)), lat: Number(r.lat.toFixed(7)), span: Math.round(span * more * 10) / 10, size: Math.min(512, Math.max(32, Math.round(px * more))),
  };
  if (r.file && r.px !== null && r.py !== null) {
    q.file = r.file;
    q.px = r.px;
    q.py = r.py;
  }
  if (stretch !== "image") q.stretch = stretch;
  return q;
}

/** 問いの鍵（同じ絵は 1 回だけ読む）。 */
export const chipKey = (q: ViewQuery): string => Object.entries(q).filter(([, v]) => v !== null && v !== undefined && v !== "").map(([k, v]) => `${k}=${v}`).join("&");

/**
 * 記録の印（絵の中の座標。中心が記録、上が北か前端）: 長さと向きがあれば後端 → 前端の線、なければ点。
 * size: 絵の一辺（px）、span: 絵の広さ（m）。
 */
export function markOf(r: FlowRecord, span: number, size: number, turned: boolean): { cx: number; cy: number; front: [number, number] | null; rear: [number, number] | null; width: number | null } {
  const c = size / 2;
  const per = size / span;
  if (r.length === null || r.heading === null || !(r.length > 0)) return { cx: c, cy: c, front: null, rear: null, width: null };
  const h = ((turned ? 0 : r.heading) * Math.PI) / 180;
  const half = (r.length / 2) * per;
  const dx = Math.sin(h) * half;
  const dy = -Math.cos(h) * half;
  const round = (v: number) => Math.round(v * 100) / 100;
  return { cx: c, cy: c, front: [round(c + dx), round(c + dy)], rear: [round(c - dx), round(c - dy)], width: r.width !== null && r.width > 0 ? round(r.width * per) : null };
}

/** 距離の言葉（MIKAGE の流れの移動: 1 km 以上は km で小数 1 桁）。 */
export const distanceText = (m: number): string => (m >= 1000 ? `${(Math.round(m / 100) / 10).toFixed(1)} km` : `${Math.round(m)} m`);
