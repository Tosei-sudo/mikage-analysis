import { KINDS, KIND_ORDER } from "../core/schema";
import { el, fmt, localTime } from "../core/util";
import { status } from "../core/esri";
import { NODE_LIMIT, S, busy, expandStep, neighbors, note, type GraphEdge, type GraphNode, type Placed, type ViewNode } from "../core/data";
import { renderDetail, renderInfo, renderLegend, saveOpts } from "../ui/ui";
import type { Scene } from "../export/pptx";
import { drawMark, shapePath, shapePoints, type IconSpec, type Shape } from "../icons/icons";
import { kindNow, kindSlot } from "../icons/picker";
import { fixNode, heat, lay, pumpLocal, releaseNode, startLayout, type SimLink } from "./layout-ctl";

// ---------------------------------------------------------------- 図に出すもの（まとめ方）

export const isGroupId = (id: string): boolean => id.startsWith("g|");
/** 図に出す点と線（観測記録を対象物にまとめる・多い葉をまとめる・つながりのない点を除く）。 */
export function computeView(): void {
  const vis = (id: string) => { const n = S.nodes.get(id); return n && !S.hiddenKinds.has(n.kind) && !S.hiddenNodes.has(id); };
  const rep = new Map<string, string>();
  const merged = new Map<string, string[]>();
  const thingOf = (id: string) => neighbors(id).find((x) => S.nodes.get(x)!.kind === "thing" && vis(x));
  for (const id of S.shown) {
    if (!vis(id)) continue;
    const n = S.nodes.get(id)!;
    let to = id;
    if (S.opts.mergeObs && n.kind === "obs") { const t = thingOf(id); if (t) to = t; }
    rep.set(id, to);
    if (to !== id) { if (!merged.has(to)) merged.set(to, []); merged.get(to)!.push(id); }
  }
  for (const to of merged.keys()) if (!rep.has(to)) rep.set(to, to);
  const vedges = new Map<string, GraphEdge>();
  const vadj = new Map<string, Set<string>>();
  const addEdge = (a: string, b: string, labels: Map<string, number>, n: number) => {
    const [x, y] = a < b ? [a, b] : [b, a];
    const k = `${x}\u0000${y}`;
    let ve = vedges.get(k);
    if (!ve) {
      vedges.set(k, (ve = { key: k, a: x, b: y, labels: new Map(), n: 0 }));
      for (const id of [x, y]) { let s = vadj.get(id); if (!s) vadj.set(id, (s = new Set())); s.add(k); }
    }
    for (const [l, c] of labels) ve.labels.set(l, (ve.labels.get(l) || 0) + c);
    ve.n += n;
  };
  for (const e of S.edges.values()) {
    const a = rep.get(e.a), b = rep.get(e.b);
    if (!a || !b || a === b) continue;
    addEdge(a, b, e.labels, e.n);
  }
  const ids = new Set(rep.values());
  const deg = (id: string) => (vadj.get(id) ? vadj.get(id)!.size : 0);
  if (!S.opts.isolated) for (const id of [...ids]) if (!deg(id) && !S.starts.has(id) && id !== S.sel) ids.delete(id);
  const groups = new Map<string, NonNullable<ViewNode["group"]>>();
  if (S.opts.groupLeaves) {
    const leaves = new Map<string, NonNullable<ViewNode["group"]>>();
    for (const id of ids) {
      if (deg(id) !== 1 || S.starts.has(id) || id === S.sel) continue;
      const ek = [...vadj.get(id)!][0];
      const e = vedges.get(ek)!;
      const parent = e.a === id ? e.b : e.a;
      if (deg(parent) === 1) continue;
      const gk = `${parent}|${S.nodes.get(id)!.kind}`;
      if (!leaves.has(gk)) leaves.set(gk, { parent, kind: S.nodes.get(id)!.kind, ids: [] });
      leaves.get(gk)!.ids.push(id);
    }
    for (const [gk, g] of leaves) {
      const gid = `g|${gk}`;
      if (g.ids.length < S.opts.groupMin || S.openGroups.has(gid)) continue;
      const labels = new Map<string, number>();
      let n = 0;
      for (const id of g.ids) {
        const ek = [...vadj.get(id)!][0];
        const e = vedges.get(ek)!;
        for (const [l, c] of e.labels) labels.set(l, (labels.get(l) || 0) + c);
        n += e.n;
        vedges.delete(ek);
        vadj.get(g.parent)!.delete(ek);
        ids.delete(id);
      }
      groups.set(gid, g);
      ids.add(gid);
      addEdge(g.parent, gid, labels, n);
    }
  }
  let list = [...ids];
  if (list.length > NODE_LIMIT) {
    list.sort((x, y) => deg(y) - deg(x));
    note("warn", `図の点が ${fmt(list.length)} あるため、つながりの多い ${fmt(NODE_LIMIT)} 点のみ表示。種類の非表示か、集約の件数の引き下げで軽減`);
    list = list.slice(0, NODE_LIMIT);
  }
  const keep = new Set(list);
  const nodes = list.map((id): ViewNode => {
    if (isGroupId(id)) {
      const g = groups.get(id)!;
      return { id, kind: g.kind, label: `${KINDS[g.kind].label} ×${fmt(g.ids.length)}`, sub: "", group: g, count: g.ids.length, deg: deg(id) };
    }
    const n = S.nodes.get(id)!;
    const m = merged.get(id) || [];
    return { id, kind: n.kind, label: n.label || n.key, sub: n.sub, stub: n.stub, missing: n.missing, merged: m, count: 1, deg: deg(id), node: n };
  });
  const edges = [...vedges.values()].filter((e) => keep.has(e.a) && keep.has(e.b));
  S.view = { nodes, edges, byId: new Map(nodes.map((n) => [n.id, n])), adj: vadj, edgeByKey: vedges, kinds: false };
}
/** 種類でまとめた図（表ごとに 1 点、表どうしの線に件数）。 */
export function computeKindView(): void {
  const count = new Map<string, number>(), pairs = new Map<string, GraphEdge>(), self = new Map<string, number>();
  const vis = (n: GraphNode | undefined): n is GraphNode => (n && S.shown.has(n.id) && !S.hiddenKinds.has(n.kind) && !S.hiddenNodes.has(n.id)) as boolean;
  for (const id of S.shown) { const n = S.nodes.get(id); if (vis(n)) count.set(n.kind, (count.get(n.kind) || 0) + 1); }
  for (const e of S.edges.values()) {
    const a = S.nodes.get(e.a), b = S.nodes.get(e.b);
    if (!vis(a) || !vis(b)) continue;
    if (a.kind === b.kind) { self.set(a.kind, (self.get(a.kind) || 0) + 1); continue; }
    const [x, y] = a.kind < b.kind ? [a.kind, b.kind] : [b.kind, a.kind];
    const k = `k|${x}\u0000k|${y}`;
    let p = pairs.get(k);
    if (!p) pairs.set(k, (p = { key: k, a: `k|${x}`, b: `k|${y}`, labels: new Map(), n: 0 }));
    for (const [l, c] of e.labels) p.labels.set(l, (p.labels.get(l) || 0) + c);
    p.n += 1;
  }
  const nodes = KIND_ORDER.filter((k) => count.get(k)).map((k): ViewNode => ({
    id: `k|${k}`, kind: k, label: `${KINDS[k].label} ${fmt(count.get(k))}`, sub: self.get(k) ? `同じ種類どうしの線 ${fmt(self.get(k))}` : "",
    count: count.get(k)!, deg: 0, kindNode: true,
  }));
  const edges = [...pairs.values()];
  const adj = new Map<string, Set<string>>();
  for (const e of edges) for (const id of [e.a, e.b]) { let s = adj.get(id); if (!s) adj.set(id, (s = new Set())); s.add(e.key); }
  for (const n of nodes) n.deg = adj.get(n.id) ? adj.get(n.id)!.size : 0;
  S.view = { nodes, edges, byId: new Map(nodes.map((n) => [n.id, n])), adj, edgeByKey: new Map(edges.map((e) => [e.key, e])), kinds: true };
}
export function viewNeighbors(id: string): string[] {
  const out: string[] = [];
  for (const k of (S.view && S.view.adj.get(id)) || []) {
    const e = S.view!.edgeByKey.get(k);
    if (!e || !S.view!.byId.has(e.a) || !S.view!.byId.has(e.b)) continue;
    out.push(e.a === id ? e.b : e.a);
  }
  return out;
}
export function viewEdge(a: string, b: string): GraphEdge | undefined {
  const [x, y] = a < b ? [a, b] : [b, a];
  return S.view!.edgeByKey.get(`${x}\u0000${y}`);
}
/** 図の点を求め直して、配置を動かす。reheat は配置をどれだけ動かし直すか（true は最初から、数は 0〜1）。 */
export function refresh(reheat: boolean | number = false): void {
  if (S.byKind) computeKindView(); else computeView();
  if (S.sel && !S.view!.byId.has(S.sel)) S.sel = null;
  if (S.path && S.path.some((id) => !S.view!.byId.has(id))) S.path = null;
  setupSim(reheat === true ? 1 : reheat || 0.3);
  renderLegend();
  renderDetail();
  renderInfo();
  saveOpts();
}

// ---------------------------------------------------------------- 配置（力学モデル）

/** 図の点（S.pos の物）と線。位置の計算は layout-ctl（ワーカー）。 */
export const sim: { nodes: Placed[]; links: SimLink[] } = { nodes: [], links: [] };
export function radiusOf(v: ViewNode): number {
  if (v.kindNode) return Math.min(64, 9 + 2.6 * Math.sqrt(v.count));
  if (v.group) return Math.min(30, 7 + 1.8 * Math.sqrt(v.count));
  // 絵・画像のアイコンは、絵が見える大きさに
  const icon = kindNow(v.kind);
  const base = icon.glyph || icon.image ? 8 : v.kind === "obs" || v.kind === "ai" || v.kind === "shot" ? 4 : 5.5;
  return Math.min(26, base + 1.5 * Math.sqrt(Math.max(0, v.deg - 1)) + (v.merged && v.merged.length ? 1.2 * Math.sqrt(v.merged.length) : 0));
}
export function setupSim(reheat: number): void {
  const V = S.view!;
  const index = new Map<string, number>();
  const spread = 20 * Math.sqrt(V.nodes.length + 1);
  const placed: ViewNode[] = [];
  V.nodes.forEach((v, i) => {
    index.set(v.id, i);
    let p = S.pos.get(v.id);
    if (!p) { p = { x: NaN, y: NaN, vx: 0, vy: 0, fx: null, fy: null } as Placed; S.pos.set(v.id, p); placed.push(v); }
    p.r = radiusOf(v);
    p.w = 30 + p.r * 4;
    p.v = v;
  });
  // 新しい点は、置いてある隣の点のそばに。
  for (let round = 0; round < 3; round++) {
    for (const v of placed) {
      const p = S.pos.get(v.id)!;
      if (!Number.isNaN(p.x)) continue;
      const near = (v.group ? [v.group.parent] : viewNeighbors(v.id)).map((id) => S.pos.get(id)).find((q) => q && !Number.isNaN(q.x));
      if (near) {
        const a = Math.random() * Math.PI * 2, d = 20 + Math.random() * 30;
        p.x = near.x + Math.cos(a) * d; p.y = near.y + Math.sin(a) * d;
      } else if (round === 2) {
        const a = Math.random() * Math.PI * 2, d = Math.sqrt(Math.random()) * spread;
        p.x = Math.cos(a) * d; p.y = Math.sin(a) * d;
      }
    }
  }
  sim.nodes = V.nodes.map((v) => S.pos.get(v.id)!);
  const cnt = new Float64Array(sim.nodes.length);
  const links: SimLink[] = [];
  for (const e of V.edges) {
    const s = index.get(e.a), t = index.get(e.b);
    if (s === undefined || t === undefined) continue;
    links.push({ s, t } as SimLink);
    cnt[s]++; cnt[t]++;
  }
  for (const l of links) {
    const a = sim.nodes[l.s], b = sim.nodes[l.t];
    l.dist = (V.kinds ? 120 : 26) + a.r + b.r + (a.v.group || b.v.group ? 20 : 0);
    l.strength = 1 / Math.min(cnt[l.s], cnt[l.t]);
    l.bias = cnt[l.s] / (cnt[l.s] + cnt[l.t]);
  }
  sim.links = links;
  simIndex = index;
  startLayout(sim.nodes, links, V.kinds ? 0.02 : 0.012, Math.max(lay.running ? lay.alpha : 0, reheat));
  S.dirty = true;
}
/** 点の ID → sim.nodes の番号。 */
export let simIndex = new Map<string, number>();
/** 固定を外す（右の欄のボタン）。 */
export function releaseFixed(p: Placed): void {
  p.fx = null; p.fy = null;
  const i = sim.nodes.indexOf(p);
  if (i >= 0) releaseNode(i);
  heat(0.2);
}

// ---------------------------------------------------------------- 描く

/** 図の色（styles.css の変数から。readColors で読む）。 */
interface Colors { surface: string; edge: string; strong: string; text: string; muted: string; accent: string; line: string; series: string[] }
export let C = {} as Colors;
export function readColors(): void {
  const cs = getComputedStyle(document.documentElement);
  const v = (n: string) => cs.getPropertyValue(n).trim();
  C = { surface: v("--surface"), edge: v("--edge"), strong: v("--edge-strong"), text: v("--foreground"), muted: v("--muted-foreground"), accent: v("--primary"), line: v("--border"),
        series: [1, 2, 3, 4, 5, 6, 7, 8].map((i) => v(`--s${i}`)) };
  S.dirty = true;
}
/** 種類の色（アイコンで選んだ色、なければまとまりの色）。 */
export const colorOf = (kind: string): string => kindNow(kind).color || C.series[kindSlot(kind) - 1];
/** 選んだ点などの輪（画像のアイコンは丸で）。 */
const ringShape = (icon: IconSpec): Shape | undefined => (icon.image ? "circle" : icon.shape);
const ringR = (icon: IconSpec, r: number) => (icon.image ? r * 1.25 : r);
// 図の canvas と、指した点の札は、ここで作る（画面の部品 GraphView が図の欄に入れる）
export const canvas = document.createElement("canvas");
canvas.id = "graph";
canvas.className = "grab absolute inset-0 block size-full touch-none";
export const tipBox = el("div", { id: "tip", class: "hidden pointer-events-none absolute z-[4] max-w-[360px] rounded-md border bg-popover px-2 py-1 text-xs text-popover-foreground shadow-md" });
export const ctx = canvas.getContext("2d")!;
// 上に重ねる絵（指している点の輪と名前）と、最後に描いた図の控え（動かす間はこれをずらして見せる）
const over = document.createElement("canvas");
over.id = "graphOver";
over.style.cssText = "position:absolute;inset:0;width:100%;height:100%;pointer-events:none";
/** 図の欄に canvas・重ねる絵・札を入れる（画面の部品が呼ぶ）。 */
export function mountGraph(box: HTMLElement): void {
  box.prepend(canvas, over, tipBox);
  resize();
}
const octx = over.getContext("2d")!;
const base = document.createElement("canvas");
const bctx = base.getContext("2d")!;
/** 控えを描いたときの見る位置（なければ控えなし）と、いま画面に出ている見る位置。 */
let baseCam: { x: number; y: number; k: number; W: number; H: number } | null = null;
let shownKey = "";
const camKey = () => `${S.cam.x},${S.cam.y},${S.cam.k}`;
/** 控えの絵には、指している点の輪を入れない。 */
let baseMode = false;
let overDirty = false;
let lastGesture = 0;
/** 描き直しを始めた時刻（次のコマで、塗りまで含めた重さを測る）。 */
let drawAt = 0;
let seenVersion = -1;
/** 描き直しの重さ（間引き・控えを使うかを決める。速さのテストも読む）。 */
export const perf = { lastDraw: 0, cost: 0, lastFull: 0, fulls: 0, blits: 0, maxDraw: 0 };
export let W = 0, H = 0, DPR = 1;
export function resize(): void {
  const r = (canvas.parentElement || canvas).getBoundingClientRect();
  DPR = window.devicePixelRatio || 1;
  W = Math.max(1, r.width); H = Math.max(1, r.height);
  canvas.width = Math.round(W * DPR); canvas.height = Math.round(H * DPR);
  over.width = canvas.width; over.height = canvas.height;
  baseCam = null;
  overDirty = true;
  S.dirty = true;
}
export const toScreen = (x: number, y: number): [number, number] => [(x - S.cam.x) * S.cam.k + W / 2, (y - S.cam.y) * S.cam.k + H / 2];
export const toWorld = (sx: number, sy: number): [number, number] => [(sx - W / 2) / S.cam.k + S.cam.x, (sy - H / 2) / S.cam.k + S.cam.y];
export function edgeText(e: Pick<GraphEdge, "labels">): string {
  const parts = [...e.labels.entries()].sort((x, y) => y[1] - x[1]).map(([l, c]) => (c > 1 ? `${l} ×${fmt(c)}` : l));
  return parts.slice(0, 3).join("・") + (parts.length > 3 ? "…" : "");
}
export function focusSet(): Set<string> | null {
  if (S.path) return new Set(S.path);
  if (!S.sel || !S.view!.byId.has(S.sel)) return null;
  return new Set([S.sel, ...viewNeighbors(S.sel)]);
}
/** 四角: 左・上・幅・高さ。 */
type Box = [number, number, number, number];
/** 画面上の四角の重なりを速く調べる（64px の升目）。 */
export class BoxGrid {
  declare cells: Map<string, Box[]>;
  constructor() { this.cells = new Map(); }
  *keys(b: Box) {
    for (let i = Math.floor(b[0] / 64); i <= Math.floor((b[0] + b[2]) / 64); i++)
      for (let j = Math.floor(b[1] / 64); j <= Math.floor((b[1] + b[3]) / 64); j++) yield `${i},${j}`;
  }
  add(b: Box): void { for (const key of this.keys(b)) { let c = this.cells.get(key); if (!c) this.cells.set(key, (c = [])); c.push(b); } }
  hits(b: Box): boolean {
    for (const key of this.keys(b)) for (const q of this.cells.get(key) || [])
      if (b[0] < q[0] + q[2] && b[0] + b[2] > q[0] && b[1] < q[1] + q[3] && b[1] + b[3] > q[1]) return true;
    return false;
  }
}
/** 点の色と、アイコン。 */
interface KindLook { color: string; icon: IconSpec }
type ExportScene = Scene & { edgeColor: string };
/** 1 回分の描く先: 大きさ・見る位置・強調する点。 */
interface Frame {
  g: CanvasRenderingContext2D;
  w: number;
  h: number;
  /** 見る位置の拡大率と、図の位置 → 描く先の位置。 */
  k: number;
  sx: (x: number) => number;
  sy: (y: number) => number;
  view: NonNullable<typeof S.view>;
  /** 強調する点（なければ、すべて同じ濃さ）。 */
  focus: Set<string> | null;
  /** 指している点（控えの絵には入れない）。 */
  hover: string | null;
  kindOf: (kind: string) => KindLook;
  scene: ExportScene | null;
}
/** 描く点: 点・位置・半径（どれも描く先の px）。 */
interface Mark { v: ViewNode; x: number; y: number; r: number }

/** 端からこれだけ外の点は描かない。 */
const PAD = 40;
const outside = (f: Frame, x: number, y: number) => x < -PAD || y < -PAD || x > f.w + PAD || y > f.h + PAD;

function frameOf(g: CanvasRenderingContext2D, w: number, h: number, view: Frame["view"], scene: ExportScene | null): Frame {
  const { x: cx, y: cy, k } = S.cam;
  const looks = new Map<string, KindLook>();
  const kindOf = (kind: string) => { let o = looks.get(kind); if (!o) looks.set(kind, (o = { color: colorOf(kind), icon: kindNow(kind) })); return o; };
  return { g, w, h, k, sx: (x) => (x - cx) * k + w / 2, sy: (y) => (y - cy) * k + h / 2, view, focus: focusSet(), hover: baseMode ? null : S.hover, kindOf, scene };
}

/** 図がないときの案内。 */
function drawEmpty(g: CanvasRenderingContext2D, w: number, h: number): void {
  g.fillStyle = C.muted;
  g.font = "14px system-ui, sans-serif";
  g.textAlign = "center";
  g.fillText(S.mode === "all" ? "「取得」で期間内の記録と基礎情報を取得" : "上の検索で、起点にする地域・組織・建物・対象物・依頼などを選択", w / 2, h / 2);
  g.textAlign = "left";
}

/** 強調する線か（道の線・選んだ点の線）。 */
function strongEdge(): (e: GraphEdge) => boolean {
  if (!S.path) return (e) => e.a === S.sel || e.b === S.sel;
  const keys = new Set<string>();
  for (let i = 1; i < S.path.length; i++) { const e = viewEdge(S.path[i - 1], S.path[i]); if (e) keys.add(e.key); }
  return (e) => keys.has(e.key);
}

/** 線をまとめて引く（太さと色は g に入れてある）。sceneColor: 書き出す図形の色。 */
function strokeEdges({ g, sx, sy, scene }: Frame, list: GraphEdge[], sceneColor: string): void {
  g.beginPath();
  for (const e of list) {
    const a = S.pos.get(e.a)!, b = S.pos.get(e.b)!;
    g.moveTo(sx(a.x), sy(a.y)); g.lineTo(sx(b.x), sy(b.y));
    if (scene) scene.edges.push({ x1: sx(a.x), y1: sy(a.y), x2: sx(b.x), y2: sy(b.y), width: g.lineWidth, color: sceneColor });
  }
  g.stroke();
}

/** 線を描く（件数の多い線ほど太く。強調する線は上に）。強調した線を返す。 */
function drawEdges(f: Frame): GraphEdge[] {
  const { g, focus, scene } = f;
  const buckets: GraphEdge[][] = [[], [], []];
  const strong: GraphEdge[] = [];
  const isStrong = focus ? strongEdge() : () => false;
  for (const e of f.view.edges) {
    if (!S.pos.get(e.a) || !S.pos.get(e.b)) continue;
    if (isStrong(e)) strong.push(e);
    else buckets[e.n >= 20 ? 2 : e.n >= 3 ? 1 : 0].push(e);
  }
  g.globalAlpha = focus ? 0.35 : 1;
  g.strokeStyle = C.edge;
  buckets.forEach((list, i) => {
    if (!list.length) return;
    g.lineWidth = [1, 1.8, 2.8][i];
    strokeEdges(f, list, scene?.edgeColor ?? "");
  });
  g.globalAlpha = 1;
  if (strong.length) {
    g.strokeStyle = S.path ? C.accent : C.strong;
    g.lineWidth = S.path ? 3 : 1.6;
    strokeEdges(f, strong, g.strokeStyle as string);
  }
  return strong;
}

/** 色と形ごとにまとめて塗る、小さく見える点。 */
interface Dots { color: string; shape: Shape | "dot"; dim: boolean; xy: number[] }

/** 1 つずつ描く点か（まとまり・種類の点・ID だけの点・選んだ点・指した点・起点・道の点）。 */
const alone = (f: Frame, v: ViewNode) => Boolean(v.group || v.kindNode || v.stub) || v.id === S.sel || v.id === f.hover || S.starts.has(v.id) || Boolean(S.path?.includes(v.id));

/** 点を、まとめて塗るもの（lod）と 1 つずつ描くものに分ける。 */
function sortNodes(f: Frame, lod: boolean): { dots: Dots[]; marks: Mark[] } {
  const dots = new Map<string, Dots>();
  const marks: Mark[] = [];
  const zoom = Math.min(1.6, Math.max(0.55, Math.sqrt(f.k)));
  for (const v of f.view.nodes) {
    const p = S.pos.get(v.id)!;
    const x = f.sx(p.x), y = f.sy(p.y), r = Math.max(2.5, p.r * zoom);
    if (outside(f, x, y)) continue;
    p.sr = r;
    // 小さく見える点（画面で半径 5.5 px 未満）は、色と形ごとにまとめて塗る（縁取りをしない。とても小さい点は四角）
    if (lod && r < 5.5 && !alone(f, v)) {
      const { color, icon } = f.kindOf(v.kind);
      if (!icon.image && !(icon.glyph && r >= 5)) {
        const dim = Boolean(f.focus && !f.focus.has(v.id));
        const shape = r <= 3.2 ? "dot" : icon.shape || "circle";
        const key = `${color}|${shape}|${dim}`;
        let list = dots.get(key);
        if (!list) dots.set(key, (list = { color, shape, dim, xy: [] }));
        list.xy.push(x, y, r);
        continue;
      }
    }
    marks.push({ v, x, y, r });
  }
  return { dots: [...dots.values()], marks };
}

function drawDots(g: CanvasRenderingContext2D, dots: Dots[]): void {
  for (const d of dots) {
    g.globalAlpha = d.dim ? 0.22 : 1;
    g.fillStyle = d.color;
    g.beginPath();
    for (let i = 0; i < d.xy.length; i += 3) addShape(g, d.shape, d.xy[i], d.xy[i + 1], d.xy[i + 2]);
    g.fill();
  }
}

/** 点を 1 つ描く（アイコン・まとまりの輪・選んだ点の輪・起点の印）。 */
function drawNode(f: Frame, { v, x, y, r }: Mark): void {
  const { g, focus, scene } = f;
  const dim = focus && !focus.has(v.id);
  g.globalAlpha = dim ? 0.22 : 1;
  const { color, icon } = f.kindOf(v.kind);
  drawMark(g, icon, x, y, r, { fill: color, edge: C.surface, hollow: Boolean(v.stub), dash: v.missing ? [2, 2] : [] });
  if (scene) scene.nodes.push({ x, y, r, icon, color, hollow: Boolean(v.stub) });
  if (v.group || v.kindNode) { shapePath(g, ringShape(icon), x, y, ringR(icon, r) + 3); g.lineWidth = 1.2; g.strokeStyle = color; g.stroke(); }
  if (v.id === S.sel || v.id === f.hover || (S.path && (v.id === S.path[0] || v.id === S.path[S.path.length - 1]))) {
    shapePath(g, ringShape(icon), x, y, ringR(icon, r) + 4.5);
    g.lineWidth = 2.2; g.strokeStyle = v.id === S.sel ? C.strong : C.muted; g.stroke();
  }
  if (S.starts.has(v.id)) { g.beginPath(); g.arc(x, y, 2, 0, Math.PI * 2); g.fillStyle = C.surface; g.fill(); }
}

/** 名前を出す順（大きいほど先。強調する点があるとき、ほかの点は null = 出さない）。 */
function rankOf(f: Frame, v: ViewNode, p: Placed): number | null {
  if (v.id === S.sel) return 1e6;
  if (v.id === f.hover) return 9e5;
  if (S.path?.includes(v.id)) return 8e5;
  if (f.focus) return f.focus.has(v.id) ? 7e5 + p.r : null;
  if (S.starts.has(v.id)) return 6e5;
  return p.r * 10 + (v.group || v.kindNode ? 50 : 0) + (v.stub ? -20 : 0);
}

/** 縁取りのある文字（左下が x・y）。 */
function strokeName(g: CanvasRenderingContext2D, text: string, x: number, y: number, color: string): void {
  g.lineWidth = 3; g.strokeStyle = C.surface; g.strokeText(text, x, y);
  g.fillStyle = color; g.fillText(text, x, y);
}

/** 点の名前（重ならないものだけ）。点と名前の置いてある所を返す。 */
function drawNames(f: Frame): BoxGrid {
  const { g, k, scene } = f;
  g.lineJoin = "round";
  g.font = "12px system-ui, sans-serif";
  const cands: (Mark & { rank: number })[] = [];
  // 名前は点にも、ほかの名前にも重ねない（右・左・下・上の順に空いている所。選んだ点のまわりは空かなくても右に出す）
  const boxes = new BoxGrid();
  for (const v of f.view.nodes) {
    const p = S.pos.get(v.id)!;
    const x = f.sx(p.x), y = f.sy(p.y), r = p.sr || p.r, around = r + 1;
    if (outside(f, x, y)) continue;
    boxes.add([x - around, y - around, 2 * around, 2 * around]);
    const rank = rankOf(f, v, p);
    if (rank === null || (rank < 5e5 && !v.kindNode && k * p.r < 7 && k < 1.6)) continue;
    cands.push({ rank, v, x, y, r });
  }
  cands.sort((a, b) => b.rank - a.rank);
  let shown = 0;
  for (const { rank, v, x, y, r } of cands) {
    if (shown > 450) break;
    const name = v.label || "";
    const t = name.length > 28 ? `${name.slice(0, 27)}…` : name;
    const tw = g.measureText(t).width;
    const spots = [[x + r + 4, y - 8], [x - r - 4 - tw, y - 8], [x - tw / 2, y + r + 2], [x - tw / 2, y - r - 18]];
    const spot = spots.find(([bx, by]) => !boxes.hits([bx, by, tw, 16])) ?? (rank < 7e5 ? null : spots[0]);
    if (!spot) continue;
    const [bx, by] = spot;
    boxes.add([bx, by, tw, 16]);
    strokeName(g, t, bx, by + 12, v.stub ? C.muted : C.text);
    if (scene) scene.texts.push({ text: t, x: bx, y: by, w: tw, size: 12, color: g.fillStyle as string });
    shown++;
  }
  return boxes;
}

/** 線の名前（点の名前・ほかの線の名前と重ならない位置に。置けなければ出さない＝右の欄に出る）。 */
function drawEdgeNames(f: Frame, edges: GraphEdge[], boxes: BoxGrid): void {
  const { g, w, h, sx, sy, scene } = f;
  g.font = "11px system-ui, sans-serif";
  for (const e of edges) {
    const a = S.pos.get(e.a)!, b = S.pos.get(e.b)!;
    const t = edgeText(e);
    const tw = g.measureText(t).width;
    for (const at of [0.5, 0.36, 0.64, 0.24, 0.76]) {
      const x = sx(a.x) + (sx(b.x) - sx(a.x)) * at - tw / 2, y = sy(a.y) + (sy(b.y) - sy(a.y)) * at;
      const box: Box = [x - 2, y - 7, tw + 4, 14];
      if (x < 0 || y < 8 || x + tw > w || y > h - 4) continue;
      if (boxes.hits(box)) continue;
      boxes.add(box);
      strokeName(g, t, x, y + 4, C.muted);
      if (scene) scene.texts.push({ text: t, x, y: y - 6, w: tw, size: 11, color: C.muted });
      break;
    }
  }
}

/**
 * 図を描く。scene を渡すと、描いた点・線・名前を入れる（PowerPoint の図形にする）。
 */
export function draw(target = ctx, w = W, h = H, dpr = DPR, forExport = false, scene: ExportScene | null = null): void {
  const g = target;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = C.surface;
  g.fillRect(0, 0, w, h);
  const V = S.view;
  if (!V || !V.nodes.length) {
    if (S.cfg && !forExport) drawEmpty(g, w, h);
    return;
  }
  const f = frameOf(g, w, h, V, scene);
  const strong = drawEdges(f);
  const { dots, marks } = sortNodes(f, !forExport && !scene);
  drawDots(g, dots);
  for (const m of marks) drawNode(f, m);
  g.globalAlpha = 1;
  const boxes = drawNames(f);
  drawEdgeNames(f, strong.length ? strong : (S.opts.edgeLabels && f.k >= 0.8 ? V.edges.slice(0, 400) : []), boxes);
  if (forExport) drawKey(g, w, h);
}
/** PNG に入れる凡例。 */
export function drawKey(g: CanvasRenderingContext2D, w: number, h: number): void {
  const kinds = KIND_ORDER.filter((k) => S.view!.nodes.some((v) => v.kind === k));
  g.font = "12px system-ui, sans-serif";
  const rowH = 18, colW = 150, cols = Math.max(1, Math.min(4, Math.floor((w - 24) / colW)));
  const rows = Math.ceil(kinds.length / cols);
  const x0 = 12, y0 = h - rows * rowH - 34;
  g.globalAlpha = 0.92; g.fillStyle = C.surface; g.fillRect(x0 - 6, y0 - 22, cols * colW + 12, rows * rowH + 46); g.globalAlpha = 1;
  g.fillStyle = C.text; g.font = "600 12px system-ui, sans-serif";
  g.fillText(`データのつながり（${S.fileName}・${localTime(Date.now())}）`, x0, y0 - 6);
  g.font = "12px system-ui, sans-serif";
  kinds.forEach((kind, i) => {
    const x = x0 + (i % cols) * colW, y = y0 + Math.floor(i / cols) * rowH + 8;
    drawMark(g, kindNow(kind), x + 6, y, 6, { fill: colorOf(kind), edge: C.surface });
    g.fillStyle = C.text; g.fillText(KINDS[kind].label, x + 16, y + 4);
  });
}
export function fit(ids?: string[]): void {
  const list = (ids || S.view!.nodes.map((v) => v.id)).map((id) => S.pos.get(id)).filter((p): p is Placed => (p && !Number.isNaN(p.x)) as boolean);
  if (!list.length) return;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of list) { x0 = Math.min(x0, p.x - p.r); y0 = Math.min(y0, p.y - p.r); x1 = Math.max(x1, p.x + p.r); y1 = Math.max(y1, p.y + p.r); }
  S.cam.x = (x0 + x1) / 2; S.cam.y = (y0 + y1) / 2;
  S.cam.k = Math.max(0.03, Math.min(2.2, Math.min((W - 80) / Math.max(1, x1 - x0), (H - 80) / Math.max(1, y1 - y0))));
  S.dirty = true;
}
/** 毎コマ: 届いた位置を受け取り、要るときだけ描く。 */
export function loop(): void {
  frame();
  requestAnimationFrame(loop);
}
/** 位置が届いたら、全体を表示し続ける（見る位置を動かしたらやめる）。 */
function followLayout() {
  if (lay.version === seenVersion) return false;
  seenVersion = lay.version;
  if (S.autoFit) fit(Array.isArray(S.autoFit) ? S.autoFit : undefined);
  if (!lay.running) S.autoFit = false;
  return true;
}
/**
 * 描くのが重い（8 ms より長い）図は、動かしている間は控えの絵をずらして見せ、止めて 0.15 秒たったら描き直す。
 * 配置が動いている間は、描き直しを間引く（3,000 点より多いと 0.2 秒に 1 回まで）。
 */
function frame() {
  // 描き直しの重さは、塗りが終わって次のコマが来るまでで測る（Canvas の塗りはあとでまとめて行われるため、描く関数の時間だけでは短く出る）
  if (drawAt) { perf.cost = Math.max(perf.lastDraw, performance.now() - drawAt - 16); perf.maxDraw = Math.max(perf.maxDraw, perf.cost); drawAt = 0; }
  pumpLocal();
  if (followLayout()) S.dirty = true;
  const now = performance.now();
  if (S.dirty) {
    const moving = now - lastGesture < 150 || (drag && drag.kind === "pan" && drag.moved);
    const wait = lay.running && now - perf.lastFull < Math.max(2 * perf.cost, sim.nodes.length > 3000 ? 200 : 0);
    if (baseCam && baseCam.W === W && baseCam.H === H && (moving || wait)) {
      // 控えをずらすのは、人が動かしているときだけ（配置に合わせて全体を表示し続ける動きは、次の描き直しを待つ）
      if (moving && camKey() !== shownKey) { blit(); shownKey = camKey(); overDirty = true; }
    } else fullDraw();
  }
  if (overDirty) drawOver();
}
function fullDraw() {
  const t0 = performance.now();
  baseMode = true;
  try { draw(); } finally { baseMode = false; }
  const dt = performance.now() - t0;
  perf.lastDraw = dt; perf.lastFull = performance.now(); perf.fulls++; perf.maxDraw = Math.max(perf.maxDraw, dt);
  drawAt = t0;
  S.dirty = false;
  if (Math.max(dt, perf.cost) > 8) {
    if (base.width !== canvas.width || base.height !== canvas.height) { base.width = canvas.width; base.height = canvas.height; }
    bctx.setTransform(1, 0, 0, 1, 0, 0);
    bctx.drawImage(canvas, 0, 0);
    baseCam = { x: S.cam.x, y: S.cam.y, k: S.cam.k, W, H };
  } else baseCam = null;
  shownKey = camKey();
  overDirty = true;
}
/** 控えの絵を、いまの見る位置に合わせて置く。 */
function blit() {
  const f = S.cam.k / baseCam!.k;
  const tx = (W / 2) * (1 - f) + (baseCam!.x - S.cam.x) * S.cam.k;
  const ty = (H / 2) * (1 - f) + (baseCam!.y - S.cam.y) * S.cam.k;
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  ctx.fillStyle = C.surface;
  ctx.fillRect(0, 0, W, H);
  ctx.drawImage(base, 0, 0, base.width, base.height, tx, ty, W * f, H * f);
  perf.blits++;
}
/** 指している点の輪と名前を、上の絵に描く（図全体は描き直さない）。 */
function drawOver() {
  overDirty = false;
  const g = octx;
  g.setTransform(DPR, 0, 0, DPR, 0, 0);
  g.clearRect(0, 0, W, H);
  if (!S.view || !S.hover || S.hover === S.sel) return;
  const v = S.view.byId.get(S.hover), p = S.pos.get(S.hover);
  if (!v || !p) return;
  const [x, y] = toScreen(p.x, p.y);
  const r = Math.max(2.5, p.r * Math.min(1.6, Math.max(0.55, Math.sqrt(S.cam.k))));
  const icon = kindNow(v.kind), color = colorOf(v.kind);
  drawMark(g, icon, x, y, r, { fill: color, edge: C.surface, hollow: Boolean(v.stub), dash: v.missing ? [2, 2] : [] });
  shapePath(g, ringShape(icon), x, y, ringR(icon, r) + 4.5);
  g.lineWidth = 2.2; g.strokeStyle = C.muted; g.stroke();
  let t = v.label || "";
  if (t.length > 28) t = `${t.slice(0, 27)}…`;
  g.font = "12px system-ui, sans-serif"; g.lineJoin = "round";
  g.lineWidth = 3; g.strokeStyle = C.surface; g.strokeText(t, x + r + 6, y + 4);
  g.fillStyle = C.text; g.fillText(t, x + r + 6, y + 4);
}
// ---------------------------------------------------------------- 操作

export function hitTest(sx: number, sy: number): ViewNode | null {
  if (!S.view) return null;
  let best: ViewNode | null = null, bd = Infinity;
  for (const v of S.view.nodes) {
    const p = S.pos.get(v.id)!;
    const [x, y] = toScreen(p.x, p.y);
    const r = (p.sr || p.r) + 4;
    const d = (x - sx) ** 2 + (y - sy) ** 2;
    if (d <= r * r && d < bd) { best = v; bd = d; }
  }
  return best;
}
/** つかんでいるもの: 点（位置を動かす）か、図（見る位置を動かす）。 */
type Drag = { x0: number; y0: number; moved: boolean } & ({ kind: "node"; id: string; wasFixed: boolean; i: number | undefined } | { kind: "pan"; cx: number; cy: number });
export let drag: Drag | null = null;
canvas.addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return;
  canvas.setPointerCapture(e.pointerId);
  const v = hitTest(e.offsetX, e.offsetY);
  if (v) {
    const p = S.pos.get(v.id)!;
    drag = { kind: "node", id: v.id, x0: e.offsetX, y0: e.offsetY, moved: false, wasFixed: p.fx !== null, i: simIndex.get(v.id) };
  } else drag = { kind: "pan", x0: e.offsetX, y0: e.offsetY, cx: S.cam.x, cy: S.cam.y, moved: false };
  canvas.classList.add("grabbing");
});
canvas.addEventListener("pointermove", (e) => {
  if (drag) {
    const dx = e.offsetX - drag.x0, dy = e.offsetY - drag.y0;
    if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
    if (drag.kind === "pan") { if (drag.moved) S.autoFit = false; S.cam.x = drag.cx - dx / S.cam.k; S.cam.y = drag.cy - dy / S.cam.k; S.dirty = true; lastGesture = performance.now(); }
    else if (drag.moved) {
      const p = S.pos.get(drag.id)!;
      [p.fx, p.fy] = toWorld(e.offsetX, e.offsetY);
      p.x = p.fx; p.y = p.fy;
      if (drag.i !== undefined) fixNode(drag.i, p.fx, p.fy);
      S.dirty = true;
    }
    tipBox.classList.add("hidden");
    return;
  }
  const v = hitTest(e.offsetX, e.offsetY);
  const id = v ? v.id : null;
  if (id !== S.hover) { S.hover = id; overDirty = true; }
  canvas.classList.toggle("point", Boolean(v));
  const tip = tipBox;
  if (!v) { tip.classList.add("hidden"); return; }
  tip.replaceChildren(el("b", { text: v.label }), el("div", { class: "text-muted-foreground", text: [v.kindNode ? "種類" : KINDS[v.kind].label, v.sub, v.stub ? (v.missing ? "表にない ID" : "ID のみ（ダブルクリックで取得）") : "", v.merged && v.merged.length ? `観測記録 ${fmt(v.merged.length)} 件` : ""].filter(Boolean).join("・") }));
  tip.classList.remove("hidden");
  const tx = Math.min(e.offsetX + 14, W - tip.offsetWidth - 8), ty = Math.min(e.offsetY + 14, H - tip.offsetHeight - 8);
  tip.style.left = `${tx}px`; tip.style.top = `${ty}px`;
});
canvas.addEventListener("pointerup", (e) => {
  canvas.classList.remove("grabbing");
  if (!drag) return;
  const d = drag;
  drag = null;
  if (d.kind === "node" && d.moved) heat(0, 0);
  if (d.kind === "node") {
    const p = S.pos.get(d.id)!;
    if (!d.moved) {
      if (!d.wasFixed) { p.fx = null; p.fy = null; if (d.i !== undefined) releaseNode(d.i); }
      if (e.shiftKey && S.sel && S.sel !== d.id) findPath(S.sel, d.id);
      else select(d.id);
    }
    renderDetail();
  } else if (!d.moved) { select(null); }
});
canvas.addEventListener("pointerleave", () => { if (S.hover) { S.hover = null; overDirty = true; } tipBox.classList.add("hidden"); });
canvas.addEventListener("dblclick", (e) => {
  const v = hitTest(e.offsetX, e.offsetY);
  if (v) expandView(v);
});
canvas.addEventListener("wheel", (e) => {
  e.preventDefault();
  S.autoFit = false;
  const [wx, wy] = toWorld(e.offsetX, e.offsetY);
  const k = Math.max(0.02, Math.min(8, S.cam.k * Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.0015))));
  S.cam.k = k;
  S.cam.x = wx - (e.offsetX - W / 2) / k;
  S.cam.y = wy - (e.offsetY - H / 2) / k;
  S.dirty = true;
  lastGesture = performance.now();
}, { passive: false });
document.addEventListener("keydown", (e) => {
  if ((e.target as Element).closest && (e.target as Element).closest("input, textarea, select, dialog")) return;
  if (e.key === "Escape") { select(null); S.path = null; renderDetail(); }
  else if ((e.key === "Delete" || e.key === "Backspace") && S.sel) hideNode(S.sel);
  else if (e.key === "Enter" && S.sel) expandView(S.view!.byId.get(S.sel));
  else if (e.key.toLowerCase() === "f") fit();
});
export function select(id: string | null, center = false): void {
  S.sel = id;
  if (id) S.path = null;
  S.dirty = true;
  renderDetail();
  if (id && center) {
    S.autoFit = false;
    const p = S.pos.get(id);
    if (p) { S.cam.x = p.x; S.cam.y = p.y; if (S.cam.k < 0.6) S.cam.k = 0.9; }
  }
}
/** 形を、いまの線の続きに足す（まとめて 1 回で塗るため）。 */
const unitPts = new Map<Shape, [number, number][]>();
function addShape(g: CanvasRenderingContext2D, shape: Shape | "dot", x: number, y: number, r: number): void {
  if (shape === "dot") { g.rect(x - r, y - r, 2 * r, 2 * r); return; }
  if (shape === "circle") { g.moveTo(x + r, y); g.arc(x, y, r, 0, Math.PI * 2); return; }
  if (shape === "square") { const s = r * 0.88; g.rect(x - s, y - s, 2 * s, 2 * s); return; }
  let pts = unitPts.get(shape);
  if (!pts) unitPts.set(shape, (pts = shapePoints(shape, 1)));
  g.moveTo(x + pts[0][0] * r, y + pts[0][1] * r);
  for (let i = 1; i < pts.length; i++) g.lineTo(x + pts[i][0] * r, y + pts[i][1] * r);
  g.closePath();
}
/** 図の点の、もとの点（まとめた観測記録も）。 */
export function underlying(v: ViewNode): GraphNode[] {
  if (v.group) return v.group.ids.map((id) => S.nodes.get(id)!);
  if (v.kindNode) return [];
  return [v.node, ...(v.merged || []).map((id) => S.nodes.get(id))].filter(Boolean) as GraphNode[];
}
export async function expandView(v: ViewNode | null | undefined): Promise<void> {
  if (!v || S.busy) return;
  if (v.kindNode) { status("種類ごとに集約した図では展開不可。「種類ごとに集約」を解除", "warn"); return; }
  if (v.group) { S.openGroups.add(v.id); refresh(0.5); return; }
  const before = S.shown.size;
  await busy(`「${v.label}」のつながりを取得中…`, () => expandStep(underlying(v)));
  refresh(0.6);
  const added = S.shown.size - before;
  status(added ? `「${v.label}」につながる ${fmt(added)} 点を追加` : `「${v.label}」に他のつながりなし`, added ? "ok" : "warn");
}
export function hideNode(id: string): void {
  const v = S.view!.byId.get(id);
  if (!v) return;
  if (v.group) for (const x of v.group.ids) S.hiddenNodes.add(x);
  else if (v.kindNode) S.hiddenKinds.add(v.kind);
  else for (const n of underlying(v)) S.hiddenNodes.add(n.id);
  S.sel = null;
  refresh(0.2);
}
/** 2 点の間の、いちばん少ない線でつながる道（図に出ている点の中で）。 */
export function findPath(from: string, to: string): void {
  const prev = new Map<string, string | null>([[from, null]]);
  const q = [from];
  while (q.length) {
    const id = q.shift()!;
    if (id === to) break;
    for (const n of viewNeighbors(id)) if (!prev.has(n)) { prev.set(n, id); q.push(n); }
  }
  if (!prev.has(to)) { status("図の中ではこの 2 点のつながりなし。展開してから再試行", "warn"); return; }
  const path: string[] = [];
  for (let id: string | null = to; id !== null; id = prev.get(id)!) path.unshift(id);
  S.path = path;
  S.sel = null;
  S.dirty = true;
  renderDetail();
}
