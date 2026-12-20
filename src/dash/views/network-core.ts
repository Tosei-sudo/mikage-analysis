// 表示の部品「ネットワーク図」の中身（DOM なし。単体テストで使う）: データの行から点と線を作る。
// 点 = 選んだ列の値（列ごとに別の点。「同じ値は同じ点」なら列をまたいで 1 つ）。線 = 同じ行の値どうし
// （つなぎ方「順に」は 1 列目–2 列目–3 列目…、「1 列目から」は 1 列目とほかの列）。点・線は元の行の番号を持ち、
// 押した点の行を選ぶ・ほかのパネルの選択で印の付いた行の点を強調するのに使う。

export type NetHow = "chain" | "star";
export type NetLabels = "auto" | "all" | "none";

export interface NetOpts {
  /** 点にする列（2〜4）。空なら自動。 */
  cols: string[];
  how: NetHow;
  /** 列が違っても同じ値なら同じ点。 */
  same: boolean;
  /** 点の上限（多ければ行の多い点から）。 */
  max: number;
  labels: NetLabels;
  /** 値を分ける文字（「A,B」を 2 つの値に。空は分けない）。 */
  split: string;
}

export const MAX_COLS = 4;
export const NET_DEFAULT: NetOpts = { cols: [], how: "chain", same: false, max: 1500, labels: "auto", split: "" };

/** 保存した見え方（p.view.opts）から、足りないものを既定で。 */
export function netOpts(v: Record<string, unknown>): NetOpts {
  const o = { ...NET_DEFAULT };
  if (Array.isArray(v.cols)) o.cols = v.cols.filter((c): c is string => typeof c === "string" && c !== "").slice(0, MAX_COLS);
  if (v.how === "star" || v.how === "chain") o.how = v.how;
  if (typeof v.same === "boolean") o.same = v.same;
  if (typeof v.max === "number" && Number.isFinite(v.max) && v.max >= 10) o.max = Math.min(5000, Math.floor(v.max));
  if (v.labels === "all" || v.labels === "none" || v.labels === "auto") o.labels = v.labels;
  if (typeof v.split === "string") o.split = v.split.slice(0, 4);
  return o;
}

export interface NetNode {
  /** 点の ID（列の番号と値。「同じ値は同じ点」は値だけ）。 */
  id: string;
  value: string;
  /** 色を決める列（cols の番号。「同じ値は同じ点」は最初に出た列）。 */
  col: number;
  /** その値の行（元の答えの行の番号。昇順）。 */
  rows: number[];
  /** つながる線の数。 */
  degree: number;
}

export interface NetEdge {
  a: number;
  b: number;
  /** 両方の値を持つ行（昇順）。 */
  rows: number[];
}

export interface Net {
  cols: string[];
  nodes: NetNode[];
  edges: NetEdge[];
  /** 上限で省いた点の数。 */
  cut: number;
  /** 値のない行の数（どの列も空）。 */
  empty: number;
}

const ID_LIKE = /(^|_)(ID|CODE|NO|NUM)$|番号|ＩＤ|ID$/i;
const SKIP = /^(SHAPE|OBJECTID|FID|GLOBALID|OID|CREATED_|LAST_EDITED_|GDB_)/i;

/** 値の文字（空・null は null）。 */
export function valueText(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : null;
  if (typeof v === "boolean") return v ? "1" : "0";
  const t = String(v).trim();
  return t === "" ? null : t;
}

/** 列の値の種類の数と、空でない行の数（最大 limit 行まで見る）。 */
function profile(columns: string[], rows: unknown[][], c: string, limit = 5000) {
  const i = columns.indexOf(c);
  const seen = new Set<string>();
  let filled = 0, numeric = 0, long = 0;
  const n = Math.min(rows.length, limit);
  for (let r = 0; r < n; r++) {
    const t = valueText(rows[r][i]);
    if (t === null) continue;
    filled++;
    seen.add(t);
    if (typeof rows[r][i] === "number") numeric++;
    if (t.length > 60) long++;
  }
  return { distinct: seen.size, filled, n, numeric, long };
}

/**
 * 自動で選ぶ列（2 つ）: 個体（MEMBER_ID・CLASS_ID）と画像（IMAGE_ID）のように、値がほどよく重なる列。
 * なければ、値の種類が 2 以上で行の数より少ない文字の列から、ID らしい列を先に。
 */
export function guessCols(columns: string[], rows: unknown[][]): string[] {
  const has = (c: string) => columns.find((x) => x.toUpperCase() === c);
  const known = [["MEMBER_ID", "IMAGE_ID"], ["CLASS_ID", "IMAGE_ID"], ["OBJECT_ID", "IMAGE_ID"], ["REQUEST_ID", "SATELLITE"], ["KIND", "IMAGE_ID"]];
  for (const [a, b] of known) {
    const x = has(a), y = has(b);
    if (x && y && profile(columns, rows, x).distinct > 0 && profile(columns, rows, y).distinct > 0) return [x, y];
  }
  const scored: [string, number][] = [];
  for (const c of columns) {
    if (SKIP.test(c)) continue;
    const p = profile(columns, rows, c);
    if (p.filled < 2 || p.distinct < 2 || p.long > p.filled / 2) continue;
    // ほぼ全部ちがう値（行の ID）・数の列は、点にしても線がつながらない
    if (p.distinct >= p.filled * 0.95 && p.filled > 10) continue;
    if (p.numeric > p.filled / 2 && !ID_LIKE.test(c)) continue;
    const share = p.distinct / p.filled;
    scored.push([c, (ID_LIKE.test(c) ? 2 : 0) + (p.filled / Math.max(1, p.n)) - Math.abs(share - 0.2)]);
  }
  scored.sort((a, b) => b[1] - a[1]);
  return scored.slice(0, 2).map(([c]) => c);
}

/** 使う列（選んだ列のうち答えにあるもの。なければ自動）。 */
export function netCols(o: NetOpts, columns: string[], rows: unknown[][]): string[] {
  const chosen = o.cols.filter((c) => columns.includes(c));
  return chosen.length >= 2 ? chosen : chosen.length === 1 ? [chosen[0], ...guessCols(columns, rows).filter((c) => c !== chosen[0])].slice(0, 2) : guessCols(columns, rows);
}

/** 点と線を作る。 */
export function buildNet(columns: string[], rows: unknown[][], cols: string[], o: Pick<NetOpts, "how" | "same" | "max" | "split">): Net {
  const at = cols.map((c) => columns.indexOf(c));
  const index = new Map<string, number>();
  const nodes: NetNode[] = [];
  const edgeAt = new Map<number, number>();
  const pairs: [number, number, number][] = []; // 点 a・点 b・行
  let empty = 0;
  const nodeOf = (k: number, value: string) => {
    const id = o.same ? `v\u0001${value}` : `${k}\u0001${value}`;
    let n = index.get(id);
    if (n === undefined) {
      n = nodes.length;
      index.set(id, n);
      nodes.push({ id, value, col: k, rows: [], degree: 0 });
    }
    return n;
  };
  const parts = (t: string | null): string[] => {
    if (t === null) return [];
    if (!o.split) return [t];
    return [...new Set(t.split(o.split).map((x) => x.trim()).filter(Boolean))];
  };
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    const per: number[][] = at.map((i, k) => (i < 0 ? [] : parts(valueText(row[i])).map((v) => nodeOf(k, v))));
    let any = false;
    for (const ns of per) {
      for (const n of ns) {
        const list = nodes[n].rows;
        if (list[list.length - 1] !== r) list.push(r);
        any = true;
      }
    }
    if (!any) {
      empty++;
      continue;
    }
    // 値のある列だけを順に（空の列は飛ばしてつなぐ）
    const present = per.filter((ns) => ns.length);
    const link = (xs: number[], ys: number[]) => {
      for (const a of xs) for (const b of ys) if (a !== b) pairs.push([a, b, r]);
    };
    if (o.how === "star") for (let k = 1; k < present.length; k++) link(present[0], present[k]);
    else for (let k = 1; k < present.length; k++) link(present[k - 1], present[k]);
  }
  const edges: NetEdge[] = [];
  for (const [x, y, r] of pairs) {
    const a = Math.min(x, y), b = Math.max(x, y);
    const key = a * nodes.length + b;
    let e = edgeAt.get(key);
    if (e === undefined) {
      e = edges.length;
      edgeAt.set(key, e);
      edges.push({ a, b, rows: [] });
    }
    const list = edges[e].rows;
    if (list[list.length - 1] !== r) list.push(r);
  }
  for (const e of edges) { nodes[e.a].degree++; nodes[e.b].degree++; }
  if (nodes.length <= o.max) return { cols, nodes, edges, cut: 0, empty };
  // 多すぎる: 行の多い点から上限まで（同じなら線の多い点）
  const order = nodes.map((_n, i) => i).sort((i, j) => nodes[j].rows.length - nodes[i].rows.length || nodes[j].degree - nodes[i].degree || i - j);
  const keep = new Int32Array(nodes.length).fill(-1);
  const kept: NetNode[] = [];
  for (const i of order.slice(0, o.max).sort((i, j) => i - j)) {
    keep[i] = kept.length;
    kept.push({ ...nodes[i], degree: 0 });
  }
  const keptEdges: NetEdge[] = [];
  for (const e of edges) {
    const a = keep[e.a], b = keep[e.b];
    if (a < 0 || b < 0) continue;
    keptEdges.push({ a, b, rows: e.rows });
    kept[a].degree++;
    kept[b].degree++;
  }
  return { cols, nodes: kept, edges: keptEdges, cut: nodes.length - kept.length, empty };
}

/** 印の付いた行（marked）に触れる点・線（印がなければ null）。 */
export function touched(net: Net, marked: Set<number> | undefined): { nodes: Uint8Array; edges: Uint8Array } | null {
  if (!marked || !marked.size) return null;
  const nodes = new Uint8Array(net.nodes.length);
  const edges = new Uint8Array(net.edges.length);
  const hit = (rows: number[]) => {
    for (const r of rows) if (marked.has(r)) return true;
    return false;
  };
  net.nodes.forEach((n, i) => { if (hit(n.rows)) nodes[i] = 1; });
  net.edges.forEach((e, i) => { if (hit(e.rows)) edges[i] = 1; });
  return { nodes, edges };
}

/** 点の大きさ（行の数で。半径 px）。 */
export const nodeRadius = (n: NetNode) => Math.min(20, 4 + 2.2 * Math.log2(1 + n.rows.length));
/** 線の太さ（行の数で。px）。 */
export const edgeWidth = (e: NetEdge) => Math.min(5, 0.8 + 0.7 * Math.log2(e.rows.length));

/** 配置の線の強さ（graph.js と同じ: 長さ・強さ 1/少ない方の線の数・偏り）。 */
export function layoutLinks(net: Net): { s: number; t: number; dist: number; strength: number; bias: number }[] {
  const cnt = new Float64Array(net.nodes.length);
  for (const e of net.edges) { cnt[e.a]++; cnt[e.b]++; }
  return net.edges.map((e) => ({
    s: e.a, t: e.b,
    dist: 26 + nodeRadius(net.nodes[e.a]) + nodeRadius(net.nodes[e.b]),
    strength: 1 / Math.min(cnt[e.a], cnt[e.b]),
    bias: cnt[e.a] / (cnt[e.a] + cnt[e.b]),
  }));
}

/** 中身の目印（同じなら作り直さない: 連動で答えが作り直されても、行と値が同じなら配置を続ける）。 */
export function netKey(columns: string[], rows: unknown[][], cols: string[], o: Pick<NetOpts, "how" | "same" | "max" | "split">): string {
  const at = cols.map((c) => columns.indexOf(c));
  let h = 0x811c9dc5;
  const mix = (s: string) => {
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
    h = Math.imul(h ^ 0x1f, 0x01000193);
  };
  for (const row of rows) for (const i of at) mix(i < 0 ? "" : valueText(row[i]) ?? "");
  return `${cols.join("\u0001")}|${o.how}|${o.same ? 1 : 0}|${o.max}|${o.split}|${rows.length}|${(h >>> 0).toString(36)}`;
}

/** 点の言葉（列: 値）。 */
export const nodeLabel = (net: Net, n: NetNode, same: boolean) => (same ? n.value : `${net.cols[n.col]}: ${n.value}`);
