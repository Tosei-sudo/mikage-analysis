// 地図の層の決め方（分析ノートにも残す。列は名前で持つので、同じ問いを実行し直しても使える）。
import type { IconSpec } from "../icons/icons";
import { type ObsCols, obsColumns } from "../dash/obs";
import type { QlOrder } from "./quicklook";
export type DrawKind = "point" | "track" | "pair" | "area" | "heat" | "grid" | "obs"
  | "quicklook";

/** 位置の取り方: 形状の WKT の列・経度と緯度の列・地域の ID か地名の列（地域の形と結ぶ）。 */
export type Place =
  | { kind: "wkt"; col: string }
  | { kind: "lonlat"; lon: string; lat: string }
  | { kind: "area"; col: string };

/** hotspot・emerging は空間・時空間の分析の層（段 −3〜3、エマージングの種類の名前）。 */
export type ColorMode = "category" | "value" | "diverging" | "hotspot" | "emerging";

/** 記録のそばに出す文字（map/labels.ts）。 */
export interface LabelSpec {
  /** 書式（{列名} で値、\n で改行。格子は {値} がマスの値）。"" は出さない（観測記録の印の名札も消す）。 */
  text: string;
  /** 文字の大きさ（px。なしは 12）。 */
  size?: number;
  /** 文字の色（#rrggbb。なしは黒）。 */
  color?: string;
  /** この縮尺（1 画素の m）より寄ったときだけ出す（なしはいつも）。 */
  from?: number;
  /** 重なっても間引かない。 */
  all?: boolean;
}

/**
 * 3D マップでの高さ（map3d/rise.ts）。なければ、形に高さ（Z）があればその値（海抜 m）で、なければ地面に貼る。
 * 2D の地図・ヒートマップ・画像のクイックルックでは使わない。
 */
export interface HeightSpec {
  /** 高さの元: 形の Z・列の値・使わない（地面に貼る）。 */
  from: "z" | "column" | "none";
  /** from が column のときの列（面で top もあれば下限）。 */
  col?: string;
  /** 面を立体にする列: from が column なら上限、z なら厚み（Z からの高さ）。 */
  top?: string;
  /** 値の基準: 海抜か、地面から。 */
  base: "sea" | "ground";
  /** 値の単位（なしは m）。 */
  unit?: "ft";
  /** 高さの補正（m。楕円体高のデータなど）。 */
  add?: number;
  /** 地面まで下ろす: 下ろさない・幕（面は立体）・縦線（点と、線の頂点）。なしは形に合わせて（線は幕、点は縦線、面は下ろさない）。 */
  drop?: "none" | "wall" | "posts";
  /** 下ろした幕・立体の濃さ（0.05〜1）。 */
  fade?: number;
}

export interface LayerSpec {
  name: string;
  draw: DrawKind;
  /** 位置（線（2 点）は始まり）。 */
  place: Place;
  /** 線（2 点）の終わり。 */
  place2: Place | null;
  /** 時刻の列（""はなし）。 */
  time: string;
  /** 線（動き）でまとめる列（個体）。 */
  group: string;
  /** 色を決める列（""は 1 色）。 */
  color: string;
  colorMode: ColorMode;
  /** 点の大きさを決める列（""は同じ大きさ）。 */
  size: string;
  /** ヒートマップの重み・格子で足す列（""は件数）。 */
  weight: string;
  /** ヒートマップの半径（px）。 */
  radius: number;
  /** 格子の大きさ（km）。 */
  cell: number;
  cellShape: "hex" | "square";
  agg: "count" | "sum" | "mean";
  /** 近い点を件数でまとめる。 */
  cluster: boolean;
  opacity: number;
  visible: boolean;
  /** 点の記号（形・絵・画像。1 色のときは色も）。なければ丸。 */
  icon?: IconSpec;
  /** 種類の色分けの値ごとの記号と色（キーは値の文字）。 */
  icons?: Record<string, IconSpec>;
  /** 観測記録の印の列（見当と違うときだけ。書いていない役割は列の名前で見当）。 */
  obs?: Partial<ObsCols>;
  /** ラベル（なしは出さない。観測記録の印は、なしなら寄ったときに名札 = 分類名(名前)と活動）。 */
  label?: LabelSpec;
  /** 観測記録の印の名札を、名前と活動だけに（なしは分類名(名前)と活動。obs/title.ts）。 */
  tag?: "name";
  /** 画像のクイックルックの四隅の向き（map/quicklook.ts。なしは北西を左上）。 */
  ql?: { order: QlOrder };
  /** 3D マップでの高さ（なしは形の Z）。 */
  height?: HeightSpec;
}

export const DRAW_LABEL: Record<DrawKind, string> = {
  point: "点", track: "線（動き）", pair: "線（2 点を結ぶ）", area: "面", heat: "ヒートマップ", grid: "格子で集計", obs: "観測記録の印（MIKAGE）",
  quicklook: "画像のクイックルック（MIKAGE）",
};
export const DRAW_ORDER: DrawKind[] = ["point", "track", "pair", "area", "heat", "grid", "obs"];
/** 観測記録の印で描けるか（在不在の列がある）。 */
export const obsDrawable = (columns: string[]) => Boolean(obsColumns(columns).present);
export const AGG_LABEL = { count: "件数", sum: "合計", mean: "平均" } as const;

const SHAPE = /^SHAPE$/i;
const LON = /^(LON|LNG|LONGITUDE|X|経度)$|_(LON|LNG|LONGITUDE)$|経度$/i;
const LAT = /^(LAT|LATITUDE|Y|緯度)$|_(LAT|LATITUDE)$|緯度$/i;
// 地域の ID の列。地名（PLACE_NAME。MIKAGE の「ミカゲと話す」・言葉で作るの地名の列）でも地域の形と結ぶ。
const AREA = /^(NAMED_AREA_ID|AREA_ID|PLACE_NAME|AREA_NAME|地名)$|_NAMED_AREA_ID$/i;
const WKT = /^\s*(POINT|MULTIPOINT|LINESTRING|MULTILINESTRING|POLYGON|MULTIPOLYGON|GEOMETRYCOLLECTION)\s*(Z|M|ZM)?\s*\(/i;
const KIND_NAME = /KIND|TYPE|CATEGORY|CLASS|STATUS|STATE|種類|分類|区分|状態/i;
const DATE = /^\d{4}-\d{2}-\d{2}([ T]\d{2}:\d{2}(:\d{2})?)?/;

/** 列の空でない値を、はじめから n 個まで（はじめの行が空でも、その先の値で見る）。 */
function sample(rows: unknown[][], i: number, n = 200): unknown[] {
  const out: unknown[] = [];
  for (const r of rows) {
    const v = r[i];
    if (v === null || v === undefined || v === "") continue;
    out.push(v);
    if (out.length >= n) break;
  }
  return out;
}
const isNum = (v: unknown) => typeof v === "number" && Number.isFinite(v);

/** 列の種類（位置を探すため）。値のない列（0 件の結果・空の列）は名前で見る。 */
export function columnRoles(columns: string[], rows: unknown[][]) {
  const wkt: string[] = [];
  const lon: string[] = [];
  const lat: string[] = [];
  const area: string[] = [];
  const time: string[] = [];
  const num: string[] = [];
  const text: string[] = [];
  columns.forEach((c, i) => {
    const vals = sample(rows, i);
    if (!vals.length) {
      // 値がなくても、位置の列の名前なら位置の列とみなす（0 件でも「位置の列なし」としない）
      if (SHAPE.test(c)) wkt.push(c);
      else if (LON.test(c)) lon.push(c);
      else if (LAT.test(c)) lat.push(c);
      else if (AREA.test(c)) area.push(c);
      return;
    }
    if (vals.every((v) => typeof v === "string" && WKT.test(v))) wkt.push(c);
    else if (vals.every(isNum)) {
      num.push(c);
      if (LON.test(c) && vals.every((v) => Math.abs(v as number) <= 180)) lon.push(c);
      if (LAT.test(c) && vals.every((v) => Math.abs(v as number) <= 90)) lat.push(c);
    } else if (vals.every((v) => typeof v === "string" && DATE.test(v))) time.push(c);
    else {
      text.push(c);
      if (AREA.test(c)) area.push(c);
    }
  });
  if (wkt.length > 1) wkt.sort((a, b) => Number(SHAPE.test(b)) - Number(SHAPE.test(a)));
  return { wkt, lon, lat, area, time, num, text };
}

/** WKT の形の種類（最初の値）。 */
export function wktKind(rows: unknown[][], i: number): string {
  for (const v of sample(rows, i, 50)) {
    const m = typeof v === "string" ? /^\s*([A-Z]+)/i.exec(v) : null;
    if (m) return m[1].toUpperCase();
  }
  return "";
}

/** 結果から、いちばん合う層（位置の列がなければ null と理由）。 */
export function autoLayer(name: string, columns: string[], rows: unknown[][]): LayerSpec | string {
  const r = columnRoles(columns, rows);
  let place: Place | null = null;
  let draw: DrawKind = "point";
  if (r.wkt.length) {
    place = { kind: "wkt", col: r.wkt[0] };
    const k = wktKind(rows, columns.indexOf(r.wkt[0]));
    draw = k.includes("POLYGON") ? "area" : k.includes("LINESTRING") ? "pair" : "point";
    if (draw === "pair") draw = "area"; // 線の形はそのまま面の層で描く（塗りなし）
  } else if (r.lon.length && r.lat.length) {
    place = { kind: "lonlat", lon: r.lon[0], lat: r.lat[0] };
  } else if (r.area.length) {
    place = { kind: "area", col: r.area[0] };
    draw = "area";
  }
  if (!place) return "位置の列なし。SELECT * にするか、SHAPE・経度と緯度・地域の ID・地名のいずれかの列を SELECT に追加";
  const nums = r.num.filter((c) => !r.lon.includes(c) && !r.lat.includes(c) && !/^OBJECTID$/i.test(c));
  const cats = r.text.filter((c) => !r.area.includes(c) && !/(_ID|^ID)$/i.test(c));
  // 種類分けの色（2〜12 種類の列）: 値がくり返す列、種類らしい名前の列、種類の少ない列の順に選ぶ
  let cat = "";
  let best = Infinity;
  for (const c of cats) {
    const vals = sample(rows, columns.indexOf(c), 2000);
    const kinds = new Set(vals).size;
    if (kinds < 2 || kinds > 12) continue;
    const score = (kinds < vals.length ? 0 : 1000) + (KIND_NAME.test(c) ? 0 : 100) + kinds;
    if (score < best) [cat, best] = [c, score];
  }
  const color = draw === "area" ? (nums[0] ?? cat) : cat;
  // MIKAGE の観測記録（在不在の列がある点）は MIKAGE と同じ印（大分類の色・向きと長さ・消失の白抜き）
  if (draw === "point" && obsDrawable(columns)) {
    return {
      name, draw: "obs", place, place2: null, time: r.time[0] ?? "", group: "", color: "", colorMode: "category",
      size: "", weight: "", radius: 16, cell: 1, cellShape: "hex", agg: "count", cluster: false, opacity: 1, visible: true,
    };
  }
  return {
    name, draw, place, place2: null, time: r.time[0] ?? "", group: "", color, colorMode: color && color === nums[0] ? "value" : "category",
    size: "", weight: "", radius: 16, cell: 1, cellShape: "hex", agg: "count", cluster: false, opacity: 0.85, visible: true,
  };
}

const autoKept = new WeakMap<object, Map<string, LayerSpec[] | string>>();
/**
 * 描き方を決めていない層の描き方（答えの列から）。同じ答え・同じ題なら同じもの: 毎回作ると「描く組が変わった」ことになり、
 * 描く → 凡例を置く → 部品を出し直す → また描く、と、見えていなくても描き直しが止まらない（2026-12-25）。
 */
export function autoSpecs(title: string, a: { columns: string[]; rows: unknown[][] }): LayerSpec[] | string {
  const had = autoKept.get(a) ?? new Map<string, LayerSpec[] | string>();
  autoKept.set(a, had);
  let out = had.get(title);
  if (out === undefined) {
    const auto = autoLayer(title, a.columns, a.rows);
    had.set(title, (out = typeof auto === "string" ? auto : [auto]));
  }
  return out;
}

/** 決め方が結果の列で使えるか（使えない列の名前）。 */
export function missingColumns(spec: LayerSpec, columns: string[]): string[] {
  const has = new Set(columns);
  const used = [
    ...placeColumns(spec.place), ...(spec.place2 ? placeColumns(spec.place2) : []),
    spec.time, spec.group, spec.color, spec.size, spec.weight,
  ].filter(Boolean);
  return [...new Set(used.filter((c) => !has.has(c)))];
}

/** 今の結果に付いていく層の仮の名前（「残す」か、パネルにするときに、中身の分かる名前に替える）。 */
export const FOLLOW_NAME = "現在の結果";
/** 仮の名前を title に替える（title がなければそのまま）。 */
export const named = (spec: LayerSpec, title: string): LayerSpec => (title && spec.name === FOLLOW_NAME ? { ...spec, name: title } : spec);

/** 実行し直すたびに入れ替わる層の決め方。base: 自動で（またはノート・パネルから）決めたときのもの。draw: そのとき自動で選んだ描き方（決まっていなければ null）。 */
export interface Followed {
  spec: LayerSpec;
  base: LayerSpec;
  draw: DrawKind | null;
}

/**
 * 新しい結果（列 columns、自動の決め方 auto）に、前の決め方を引き継ぐ。位置の列がなくなった・形の種類が変わった（点 → 面）なら auto。
 * なくなった列（色・大きさなど）と、前は自動で決まらなかったもの（時刻・色）は、auto から入れる。
 */
export function carrySpec(had: Followed | null, auto: LayerSpec, columns: string[], hasRows: boolean): Followed {
  const fresh = { spec: auto, base: auto, draw: hasRows ? auto.draw : null };
  if (!had) return fresh;
  const has = new Set(columns);
  const { spec } = had;
  const places = [...placeColumns(spec.place), ...(spec.draw === "pair" && spec.place2 ? placeColumns(spec.place2) : [])];
  // 名前は、自分で付けたものなら残す
  const own = { ...auto, name: spec.name };
  if (places.some((c) => !has.has(c)) || (hasRows && had.draw && had.draw !== auto.draw)) return { ...fresh, spec: own, base: own };
  const patch: Partial<LayerSpec> = {};
  const gone = (c: string) => Boolean(c) && !has.has(c);
  const unset = (k: "time" | "color") => !spec[k] && !had.base[k];
  if (gone(spec.time) || unset("time")) patch.time = auto.time;
  if (spec.draw !== "obs" && (gone(spec.color) || (unset("color") && auto.color))) Object.assign(patch, { color: auto.color, colorMode: auto.colorMode });
  if (gone(spec.group)) patch.group = "";
  if (gone(spec.size)) patch.size = "";
  if (gone(spec.weight)) Object.assign(patch, { weight: "", agg: "count" });
  // 自分で変えていなければ、変えていないまま（base も同じだけ動かす）
  return { spec: { ...spec, ...patch }, base: { ...had.base, ...patch }, draw: hasRows ? auto.draw : had.draw };
}

export const placeColumns = (p: Place): string[] => (p.kind === "lonlat" ? [p.lon, p.lat] : [p.col]);

/** 描き方を変える（位置は前の決め方か、結果から見当を付ける）。位置の列がなければ理由の文字。 */
export function drawAs(draw: DrawKind, prev: LayerSpec | undefined, title: string, columns: string[], rows: unknown[][]): LayerSpec | string {
  const base = prev ?? autoLayer(title || "結果", columns, rows);
  if (typeof base === "string") return base;
  if (draw === "obs" && !obsDrawable(columns)) return "観測記録の列なし（在不在 PRESENT の列を SELECT に追加）";
  if (draw === "quicklook" && base.place.kind !== "wkt") return "画像の範囲（SHAPE の面）の列なし（画像カタログの SHAPE を SELECT に追加）";
  const spec: LayerSpec = { ...base, draw, place2: draw === "pair" ? base.place2 : null };
  // 格子のラベルはマスの値、ほかは列の値（行き来したら外す）
  if ((draw === "grid") !== (base.draw === "grid")) delete spec.label;
  if (draw === "track" && !spec.group) {
    // 線（動き）は個体ごとに: 値がくり返す文字の列のうち、値の種類がいちばん多い列（個体の ID・名前）でまとめる
    const roles = columnRoles(columns, rows);
    let best = 1;
    for (const c of roles.text) {
      if (roles.area.includes(c)) continue;
      const vals = sample(rows, columns.indexOf(c), 5000);
      const kinds = new Set(vals).size;
      if (kinds > best && kinds < vals.length) [spec.group, best] = [c, kinds];
    }
  }
  return spec;
}
