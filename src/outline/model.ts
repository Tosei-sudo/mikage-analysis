// 「外形の入力」の計算（DOM なし）: 点から長さ・幅・向き、外形の四角、見える範囲、次に囲む記録。
// 点は、切り出しの中心からの距離（東・北、m）。切り出しは Web メルカトルで北が上（MIKAGE の core/dash_views/obs_flow.py の chip）。
import type { Before, Cut, Rec, Where } from "./api";

export type Pt = [number, number];
/** 切り出しの 1 m は、MIKAGE が測る 1 m より 0.1% 長い（地図は長半径、MIKAGE は平均半径の球で測る）。 */
const PER = 6371008.8 / 6378137;
/** 1 つの対象物として記録できる大きさ（m。MIKAGE と同じ）。 */
const LONGEST = 5000;
export const NAMES = ["後端", "前端", "側面"] as const;

export interface Size { length: number; heading: number; width: number | null }
/** 後端・前端（と側面）→ 長さ・向き・幅（幅は、前後を結ぶ線から側面までの 2 倍）。 */
export function sizeOf(points: readonly Pt[]): Size | null {
  const [rear, front, side] = points;
  if (!rear || !front) return null;
  const [e, n] = [front[0] - rear[0], front[1] - rear[1]];
  const length = Math.hypot(e, n);
  const heading = ((Math.atan2(e, n) * 180) / Math.PI + 360) % 360;
  return { length: length * PER, heading, width: side && length ? 2 * across(rear, front, side) * PER : null };
}
/** 前後を結ぶ線からの距離。 */
export function across(rear: Pt, front: Pt, side: Pt): number {
  const [e, n] = [front[0] - rear[0], front[1] - rear[1]];
  return Math.abs(e * (side[1] - rear[1]) - n * (side[0] - rear[0])) / (Math.hypot(e, n) || 1);
}
/** 外形の四角の 4 つの角。 */
export function cornersOf([rear, front, side]: readonly Pt[]): Pt[] {
  const half = across(rear, front, side);
  const long = Math.hypot(front[0] - rear[0], front[1] - rear[1]) || 1;
  const [ve, vn] = [((front[1] - rear[1]) / long) * half, (-(front[0] - rear[0]) / long) * half];
  return [[rear[0] + ve, rear[1] + vn], [front[0] + ve, front[1] + vn], [front[0] - ve, front[1] - vn], [rear[0] - ve, rear[1] - vn]];
}
/** 記録の元の場所（切り出しの中心）が、囲んだ外形の中にあるか。外なら、隣の物を囲んだおそれがある。 */
export function holdsPlace(points: readonly Pt[]): boolean {
  const [rear, front, side] = points;
  const [e, n] = [front[0] - rear[0], front[1] - rear[1]];
  const long = Math.hypot(e, n) || 1;
  const along = (-rear[0] * e - rear[1] * n) / long;
  return along >= 0 && along <= long && across(rear, front, [0, 0]) <= across(rear, front, side);
}
/** 中心の場所に、長さ・向き・幅から置いた点（長さと向きがなければ、なし。幅がなければ後端と前端だけ）。 */
export function pointsOf(s: { length: number | null; heading: number | null; width: number | null }): Pt[] {
  if (s.length === null || s.heading === null) return [];
  const h = (s.heading * Math.PI) / 180;
  const half = s.length / 2 / PER;
  const ends: Pt[] = [[-Math.sin(h) * half, -Math.cos(h) * half], [Math.sin(h) * half, Math.cos(h) * half]];
  return s.width === null ? ends : [...ends, [(Math.cos(h) * s.width) / 2 / PER, (-Math.sin(h) * s.width) / 2 / PER]];
}
/** 前回の外形を、この記録に置いた形（2 点の記録は、長さと向きは今のまま）。 */
export const fromBefore = (r: Rec, b: Before): Pt[] => pointsOf(r.points === 1 ? b : { length: r.length, heading: r.heading, width: b.width });
/** 置けない理由（"" は置ける）。near: 画面の数画素（m）。押し間違い・二重の押しを点にしない。 */
export function slipOf(points: readonly Pt[], near: number): string {
  const [rear, front, side] = points;
  if (!front) return "";
  const long = Math.hypot(front[0] - rear[0], front[1] - rear[1]);
  const wide = side ? 2 * across(rear, front, side) : null;
  if (long < near) return "前端は、後端から離れた所をクリック";
  if (wide !== null && wide < near) return "側面は、後端と前端を結ぶ線から離れた所をクリック";
  const most = Math.max(long, wide ?? 0);
  return most > LONGEST ? `${Math.round(most).toLocaleString("ja-JP")} m は 1 つの対象物として記録不可` : "";
}

const metres = (v: number): string => `${v < 10 ? v.toFixed(1) : Math.round(v).toLocaleString("ja-JP")} m`;
const degrees = (v: number): string => `${String(Math.round(v) % 360).padStart(3, "0")}°`;
/** 「54 m × 62 m・242°」（幅がなければ「54 m・242°」、長さがなければ ""）。 */
export const sizeText = (s: { length: number | null; heading: number | null; width: number | null } | null): string =>
  (!s || s.length === null ? "" : [s.width === null ? metres(s.length) : `${metres(s.length)} × ${metres(s.width)}`, s.heading === null ? "" : degrees(s.heading)].filter(Boolean).join("・"));

// ---- 見える範囲 ------------------------------------------------------------------------------------------------

/** 見ている所: 真ん中（東・北、m）と、短い方の辺の広さ（m）。 */
export interface Look { x: number; y: number; reach: number }
export interface Box { w: number; h: number }
/** MIKAGE が切り出す広さ（横）の範囲と、真ん中のずれの限り（m）。 */
const SPAN: Pt = [10, 20_000];
const FAR = 15_000;
const REACH = 200;
/** 横の広さ（m）。 */
export const spanOf = (v: Look, b: Box): number => (v.reach * b.w) / Math.min(b.w, b.h);
const fit = (reach: number): number => Math.min(6000, Math.max(SPAN[0], reach));
/** はじめに見せる広さ: 長さ（なければ前回の長さ）が収まる広さ、なければ、その分類でさっき見ていた広さ。 */
export function firstLook(r: Rec, reach: number | undefined): Look {
  const long = r.length ?? r.before?.length ?? null;
  return { x: 0, y: 0, reach: fit(long ? Math.max(long, r.before?.width ?? 0) * 1.7 : reach ?? REACH) };
}
/** 画面の点 → 切り出しの中心からの距離。 */
export function placeAt(v: Look, b: Box, x: number, y: number): Pt {
  const per = spanOf(v, b) / b.w;
  return [v.x + (x - b.w / 2) * per, v.y - (y - b.h / 2) * per];
}
export function pixelAt(v: Look, b: Box, [e, n]: Pt): Pt {
  const per = spanOf(v, b) / b.w;
  return [b.w / 2 + (e - v.x) / per, b.h / 2 - (n - v.y) / per];
}
const near = (v: number): number => Math.min(FAR, Math.max(-FAR, v));
/** 押さえた所（画面の点）を動かさずに、広さを by 倍に。 */
export function zoomed(v: Look, b: Box, x: number, y: number, by: number): Look {
  const at = placeAt(v, b, x, y);
  const next = { ...v, reach: fit(v.reach * by) };
  const now = placeAt(next, b, x, y);
  return { ...next, x: near(next.x + at[0] - now[0]), y: near(next.y + at[1] - now[1]) };
}
/** 画面で dx・dy だけ引いた。 */
export function dragged(v: Look, b: Box, dx: number, dy: number): Look {
  const per = spanOf(v, b) / b.w;
  return { ...v, x: near(v.x - dx * per), y: near(v.y + dy * per) };
}

// ---- 並び -------------------------------------------------------------------------------------------------------

/**
 * todo: これから、saving: 送っている、saved: 記録した、failed: 送れなかった、skipped: 後回し、left: 一覧の取得後に変わっていて書かなかった、
 * unread: 画像を読めない。
 */
export type State = "todo" | "saving" | "saved" | "failed" | "skipped" | "left" | "unread";
export interface Entry {
  /** 並びの番号（同じ記録を、もう一度並べることもある）。 */
  n: number;
  r: Rec;
  /** 切り出しの中心（記録し直して記録の場所が動いても、同じ絵の上で測る）。 */
  cut: Cut;
  state: State;
  why: string;
  /** 置いた点。 */
  points: Pt[];
  /** 後端と前端は、記録にあるもの（側面だけ送る）。 */
  own: boolean;
  /** 記録した外形の 3 点。 */
  shape: Pt[] | null;
  look: Look | null;
}
export const entryOf = (n: number, r: Rec): Entry =>
  ({ n, r, cut: { lon: r.lon, lat: r.lat, file: r.file, px: r.px, py: r.py }, state: "todo", why: "", points: pointsOf({ ...r, width: null }), own: r.points === 2, shape: null, look: null });
/** 入力したもの（戻って直せる）。 */
export const isDone = (e: Entry): boolean => e.state === "saving" || e.state === "saved" || e.state === "failed" || e.state === "skipped";
/** 3 点そろえたが、元の点が外形の外にあるため、保存の前で止まっている（Enter で記録、Esc で囲み直し）。 */
export const isHeld = (e: Entry): boolean => e.points.length > 2;
/** 戻ったときに置いてある点（記録したものは側面だけ取って、1 回のクリックで直せる）。 */
export const reopened = (e: Entry): Pt[] => (e.shape ? e.shape.slice(0, 2) : pointsOf({ ...e.r, width: null }));

/** 新しい一覧から、まだ並んでいない記録（一覧の取得後に変わったものは、今の中身で並べ直す）。 */
export function newOnes(entries: readonly Entry[], records: readonly Rec[]): Rec[] {
  const here = new Set(entries.filter((e) => e.state !== "left").map((e) => e.r.id));
  return records.filter((r) => !here.has(r.id));
}
/** 今記録した外形を、同じ対象物のこれからの記録の「前回の外形」に（撮像日時が今のものより近ければ）。 */
export function withBefore(e: Entry, saved: Rec): Entry {
  if (e.state !== "todo" || e.r.objectId !== saved.objectId || e.r.id === saved.id || saved.points !== 3) return e;
  const gap = (t: number | null): number => (t === null || e.r.imageTime === null ? Infinity : Math.abs(t - e.r.imageTime));
  if (e.r.before && e.r.before.id !== saved.id && gap(e.r.before.imageTime) <= gap(saved.imageTime)) return e;
  const { id, imageId, imageName, imageTime, lon, lat, length, width, heading, file, px, py } = saved;
  return { ...e, r: { ...e.r, before: { id, imageId, imageName, imageTime, lon, lat, length, width, heading, file, px, py } } };
}

// ---- 条件 -------------------------------------------------------------------------------------------------------

export const ALL: Where = { points: [1, 2], kinds: [], from: null, to: null, satellites: [], observers: [], area: "" };
export const POINTS: [number, string][] = [[1, "1 点（場所のみ）"], [2, "2 点（長さ・向きあり）"]];
/** 分類ごとの数を、上の分類に下の分も足したもの（条件は下の分類も含む）。 */
export function belowToo(kinds: readonly { name: string; rows: number }[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const { name, rows } of kinds) {
    const parts = name.split(" > ");
    for (let i = 1; i <= parts.length; i++) {
      const at = parts.slice(0, i).join(" > ");
      out.set(at, (out.get(at) ?? 0) + rows);
    }
  }
  return out;
}
