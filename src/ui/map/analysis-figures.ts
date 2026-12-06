// 分析の図の中身（DOM を使わない）: リフトの図の並び、ノックス検定の表、PowerPoint のグラフ・図形の中身。
import type { ChartDeck, Scene } from "../../export/pptx";
import type { KResult } from "../../stats/kfunc";
import type { KnoxResult, MantelResult } from "../../stats/knox";

const fixed = (v: number, d = 3) => (Number.isFinite(v) ? v.toLocaleString("ja-JP", { maximumFractionDigits: d, minimumFractionDigits: 0 }) : "—");
const pText = (p: number | null) => (p === null ? "—" : p < 0.001 ? "< 0.001" : fixed(p, 3));
const meters = (m: number) => (m >= 1000 ? `${fixed(m / 1000, 2)} km` : `${fixed(m, 0)} m`);
const fmt = (n: number) => n.toLocaleString("ja-JP");
const num = (v: number) => (Number.isFinite(v) ? v : null);

// ---- リフトの図 ---------------------------------------------------------------------------------

export const LIFT_SIZE = { w: 400, h: 300 };
export interface LiftLayout {
  nodes: { n: number; x: number; y: number; r: number; labelY: number }[];
  edges: { a: number; b: number; lift: number; width: number; x1: number; y1: number; x2: number; y2: number }[];
}

/** 円に並べる（線の太さがリフト、点の大きさがまとまりの数）。 */
export function liftLayout(counts: number[], edges: [number, number, number][]): LiftLayout {
  const used = [...new Set(edges.flatMap(([a, b]) => [a, b]))];
  const { w, h } = LIFT_SIZE;
  const cx = w / 2, cy = h / 2, R = Math.min(w, h) / 2 - 50;
  const pos = new Map(used.map((n, k) => [n, [cx + R * Math.cos((2 * Math.PI * k) / used.length - Math.PI / 2), cy + R * Math.sin((2 * Math.PI * k) / used.length - Math.PI / 2)]]));
  const maxLift = Math.max(...edges.map((e) => e[2]));
  const maxCount = Math.max(...used.map((n) => counts[n]));
  return {
    nodes: used.map((n) => {
      const [x, y] = pos.get(n)!;
      return { n, x, y, r: 5 + 9 * Math.sqrt(counts[n] / maxCount), labelY: y + (y < cy ? -18 : 26) };
    }),
    edges: edges.map(([a, b, lift]) => {
      const [x1, y1] = pos.get(a)!, [x2, y2] = pos.get(b)!;
      return { a, b, lift, width: 1 + (5 * (lift - 1)) / Math.max(1e-9, maxLift - 1), x1, y1, x2, y2 };
    }),
  };
}

/** リフトの図を PowerPoint の図形に（点・線・名前・リフトの値）。 */
export function liftScene(lay: LiftLayout, names: string[], c: { background: string; node: string; edge: string; ink: string; muted: string }): Scene {
  return {
    ...LIFT_SIZE, background: c.background, legend: [],
    edges: lay.edges.map((e) => ({ x1: e.x1, y1: e.y1, x2: e.x2, y2: e.y2, width: e.width, color: c.edge })),
    nodes: lay.nodes.map((n) => ({ x: n.x, y: n.y, r: n.r, icon: { shape: "circle" }, color: c.node })),
    texts: [
      ...lay.edges.map((e) => ({ text: fixed(e.lift, 2), x: (e.x1 + e.x2) / 2 - 30, y: (e.y1 + e.y2) / 2 - 15, w: 60, size: 11, color: c.muted, align: "center" as const })),
      ...lay.nodes.map((n) => ({ text: names[n.n], x: n.x - 70, y: n.labelY - 12, w: 140, size: 12, color: c.ink, align: "center" as const })),
    ],
  };
}

// ---- ノックス検定 -------------------------------------------------------------------------------

/** 期待より多く p ≤ 0.1・0.05・0.01 で 1〜3（塗りの濃さ）。 */
export const knoxTone = (c: { p: number; ratio: number }) => (c.ratio > 1 && c.p <= 0.01 ? 3 : c.ratio > 1 && c.p <= 0.05 ? 2 : c.ratio > 1 && c.p <= 0.1 ? 1 : 0);
export const KNOX_FILL = ["", "#fbe3e0", "#f6bdb7", "#ee968d"];

/** ノックス検定の表（行が場所の近さ、列が時間の近さ。ますは比・観測 / 期待・p）。 */
export function knoxTable(knox: KnoxResult): { head: string[]; rows: string[][]; fill: (r: number, c: number) => string | null } {
  const ds = [...new Set(knox.cells.map((c) => c.ds))], dt = [...new Set(knox.cells.map((c) => c.dt))];
  const cell = (a: number, b: number) => knox.cells.find((c) => c.ds === a && c.dt === b)!;
  return {
    head: ["場所 ＼ 時間", ...dt.map((b) => `${fixed(b / 86400000, 2)} 日以内`)],
    rows: ds.map((a) => [`${meters(a)} 以内`, ...dt.map((b) => {
      const c = cell(a, b);
      return `${fixed(c.ratio, 2)} 倍\n${fmt(c.observed)} / ${fixed(c.expected, 1)}\np ${pText(c.p)}`;
    })]),
    fill: (r, c) => (c === 0 ? null : KNOX_FILL[knoxTone(cell(ds[r], dt[c - 1]))] || null),
  };
}

// ---- グラフ --------------------------------------------------------------------------------------

/** K 関数: 観測の L(r) − r と包絡線の上下（km の図は横軸も km）。 */
export function kDeck(k: KResult, c: { line: string; band: string }): ChartDeck {
  const km = k.r[k.r.length - 1] >= 5000;
  return {
    kind: "xy", lines: true, xs: k.r.map((r) => (km ? r / 1000 : r)), xTitle: km ? "距離（km）" : "距離（m）", yTitle: "L(r) − r（m）",
    series: [
      { name: "L(r) − r（観測）", values: Array.from(k.l, num), color: c.line },
      ...(k.nsim ? [
        { name: "包絡線の下", values: Array.from(k.lo, num), color: c.band },
        { name: "包絡線の上", values: Array.from(k.hi, num), color: c.band },
      ] : []),
    ],
  };
}

/** マンテル検定の散布図（抜き出した組）。 */
export function mantelDeck(m: MantelResult, color: string): ChartDeck {
  return { kind: "xy", lines: false, xs: m.sample.map((p) => p[0]), xTitle: "場所の距離（km）", yTitle: "時間の差（日）", series: [{ name: "組", values: m.sample.map((p) => p[1]), color }] };
}

/** ある格子の Gi* の z の並び（時刻の折れ線）。 */
export function giDeck(starts: number[], z: ArrayLike<number>, stepMs: number, color: string): ChartDeck {
  return { kind: "time", times: starts, withTime: stepMs < 86400000, markers: true, xTitle: "時間", yTitle: "Gi* の z", series: [{ name: "Gi* の z", values: Array.from(z, num), color }] };
}
