// @ts-nocheck — data_network.html（QGIS_SKYWATCH）から移したコード。型は付けていない
import { GROUP_OF, KINDS, KIND_ORDER } from "../core/schema.js";
import { $, el, fmt, localTime, pad, text } from "../core/util.js";
import { status } from "../core/esri.js";
import { NODE_LIMIT, S, busy, expandStep, neighbors, note } from "../core/data.js";
import { renderDetail, renderInfo, renderLegend, saveOpts } from "../ui/ui.js";

// ---------------------------------------------------------------- 図に出すもの（まとめ方）

export const isGroupId = (id) => id.startsWith("g|");
export const isKindId = (id) => id.startsWith("k|");
/** 図に出す点と線（観測記録をモノにまとめる・多い葉をまとめる・つながりのない点を除く）。 */
export function computeView() {
  const vis = (id) => { const n = S.nodes.get(id); return n && !S.hiddenKinds.has(n.kind) && !S.hiddenNodes.has(id); };
  const rep = new Map();
  const merged = new Map();
  const thingOf = (id) => neighbors(id).find((x) => S.nodes.get(x).kind === "thing" && vis(x));
  for (const id of S.shown) {
    if (!vis(id)) continue;
    const n = S.nodes.get(id);
    let to = id;
    if (S.opts.mergeObs && n.kind === "obs") { const t = thingOf(id); if (t) to = t; }
    rep.set(id, to);
    if (to !== id) { if (!merged.has(to)) merged.set(to, []); merged.get(to).push(id); }
  }
  for (const to of merged.keys()) if (!rep.has(to)) rep.set(to, to);
  const vedges = new Map();
  const vadj = new Map();
  const addEdge = (a, b, labels, n) => {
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
  const deg = (id) => (vadj.get(id) ? vadj.get(id).size : 0);
  if (!S.opts.isolated) for (const id of [...ids]) if (!deg(id) && !S.starts.has(id) && id !== S.sel) ids.delete(id);
  const groups = new Map();
  if (S.opts.groupLeaves) {
    const leaves = new Map();
    for (const id of ids) {
      if (deg(id) !== 1 || S.starts.has(id) || id === S.sel) continue;
      const ek = [...vadj.get(id)][0];
      const e = vedges.get(ek);
      const parent = e.a === id ? e.b : e.a;
      if (deg(parent) === 1) continue;
      const gk = `${parent}|${S.nodes.get(id).kind}`;
      if (!leaves.has(gk)) leaves.set(gk, { parent, kind: S.nodes.get(id).kind, ids: [] });
      leaves.get(gk).ids.push(id);
    }
    for (const [gk, g] of leaves) {
      const gid = `g|${gk}`;
      if (g.ids.length < S.opts.groupMin || S.openGroups.has(gid)) continue;
      const labels = new Map();
      let n = 0;
      for (const id of g.ids) {
        const ek = [...vadj.get(id)][0];
        const e = vedges.get(ek);
        for (const [l, c] of e.labels) labels.set(l, (labels.get(l) || 0) + c);
        n += e.n;
        vedges.delete(ek);
        vadj.get(g.parent).delete(ek);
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
    note("warn", `図の点が ${fmt(list.length)} あるので、つながりの多い ${fmt(NODE_LIMIT)} 点だけ出す（種類を隠すか、まとめる件数を下げる）`);
    list = list.slice(0, NODE_LIMIT);
  }
  const keep = new Set(list);
  const nodes = list.map((id) => {
    if (isGroupId(id)) {
      const g = groups.get(id);
      return { id, kind: g.kind, label: `${KINDS[g.kind].label} ×${fmt(g.ids.length)}`, sub: "", group: g, count: g.ids.length, deg: deg(id) };
    }
    const n = S.nodes.get(id);
    const m = merged.get(id) || [];
    return { id, kind: n.kind, label: n.label || n.key, sub: n.sub, stub: n.stub, missing: n.missing, merged: m, count: 1, deg: deg(id), node: n };
  });
  const edges = [...vedges.values()].filter((e) => keep.has(e.a) && keep.has(e.b));
  S.view = { nodes, edges, byId: new Map(nodes.map((n) => [n.id, n])), adj: vadj, edgeByKey: vedges, kinds: false };
}
/** 種類でまとめた図（表ごとに 1 点、表どうしの線に件数）。 */
export function computeKindView() {
  const count = new Map(), pairs = new Map(), self = new Map();
  const vis = (n) => n && S.shown.has(n.id) && !S.hiddenKinds.has(n.kind) && !S.hiddenNodes.has(n.id);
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
  const nodes = KIND_ORDER.filter((k) => count.get(k)).map((k) => ({
    id: `k|${k}`, kind: k, label: `${KINDS[k].label} ${fmt(count.get(k))}`, sub: self.get(k) ? `同じ種類どうしの線 ${fmt(self.get(k))}` : "",
    count: count.get(k), deg: 0, kindNode: true,
  }));
  const edges = [...pairs.values()];
  const adj = new Map();
  for (const e of edges) for (const id of [e.a, e.b]) { let s = adj.get(id); if (!s) adj.set(id, (s = new Set())); s.add(e.key); }
  for (const n of nodes) n.deg = adj.get(n.id) ? adj.get(n.id).size : 0;
  S.view = { nodes, edges, byId: new Map(nodes.map((n) => [n.id, n])), adj, edgeByKey: new Map(edges.map((e) => [e.key, e])), kinds: true };
}
export function viewNeighbors(id) {
  const out = [];
  for (const k of (S.view && S.view.adj.get(id)) || []) {
    const e = S.view.edgeByKey.get(k);
    if (!e || !S.view.byId.has(e.a) || !S.view.byId.has(e.b)) continue;
    out.push(e.a === id ? e.b : e.a);
  }
  return out;
}
export function viewEdge(a, b) {
  const [x, y] = a < b ? [a, b] : [b, a];
  return S.view.edgeByKey.get(`${x}\u0000${y}`);
}
/** 図の点を求め直して、配置を動かす。 */
/** 図を作り直す。reheat は配置をどれだけ動かし直すか（true は最初から、数は 0〜1）。 @param {boolean | number} [reheat] */
export function refresh(reheat = false) {
  if (S.byKind) computeKindView(); else computeView();
  if (S.sel && !S.view.byId.has(S.sel)) S.sel = null;
  if (S.path && S.path.some((id) => !S.view.byId.has(id))) S.path = null;
  setupSim(reheat === true ? 1 : reheat || 0.3);
  renderLegend();
  renderDetail();
  renderInfo();
  $("welcome").classList.toggle("hidden", Boolean(S.cfg));
  saveOpts();
}

// ---------------------------------------------------------------- 配置（力学モデル）

export const ALPHA_MIN = 0.002;
export const ALPHA_DECAY = 1 - Math.pow(ALPHA_MIN, 1 / 300);
export const sim = { alpha: 0, target: 0, nodes: [], links: [] };
export function radiusOf(v) {
  if (v.kindNode) return Math.min(64, 9 + 2.6 * Math.sqrt(v.count));
  if (v.group) return Math.min(30, 7 + 1.8 * Math.sqrt(v.count));
  const base = v.kind === "obs" || v.kind === "ai" || v.kind === "shot" ? 4 : 5.5;
  return Math.min(26, base + 1.5 * Math.sqrt(Math.max(0, v.deg - 1)) + (v.merged && v.merged.length ? 1.2 * Math.sqrt(v.merged.length) : 0));
}
export function setupSim(reheat) {
  const V = S.view;
  const index = new Map();
  const spread = 20 * Math.sqrt(V.nodes.length + 1);
  const placed = [];
  V.nodes.forEach((v, i) => {
    index.set(v.id, i);
    let p = S.pos.get(v.id);
    if (!p) { p = { x: NaN, y: NaN, vx: 0, vy: 0, fx: null, fy: null }; S.pos.set(v.id, p); placed.push(v); }
    p.r = radiusOf(v);
    p.w = 30 + p.r * 4;
    p.v = v;
  });
  // 新しい点は、置いてある隣の点のそばに。
  for (let round = 0; round < 3; round++) {
    for (const v of placed) {
      const p = S.pos.get(v.id);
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
  sim.nodes = V.nodes.map((v) => S.pos.get(v.id));
  const cnt = new Float64Array(sim.nodes.length);
  const links = [];
  for (const e of V.edges) {
    const s = index.get(e.a), t = index.get(e.b);
    if (s === undefined || t === undefined) continue;
    links.push({ s, t });
    cnt[s]++; cnt[t]++;
  }
  for (const l of links) {
    const a = sim.nodes[l.s], b = sim.nodes[l.t];
    l.dist = (V.kinds ? 120 : 26) + a.r + b.r + (a.v.group || b.v.group ? 20 : 0);
    l.strength = 1 / Math.min(cnt[l.s], cnt[l.t]);
    l.bias = cnt[l.s] / (cnt[l.s] + cnt[l.t]);
  }
  sim.links = links;
  sim.alpha = Math.max(sim.alpha, reheat);
  S.dirty = true;
}
export function quad(x, y, s) { return { x, y, s, kids: null, pts: null, m: 0, cx: 0, cy: 0 }; }
export function qInsert(q, i, N, depth) {
  for (;;) {
    if (!q.kids) {
      if (!q.pts) { q.pts = [i]; return; }
      if (depth > 32) { q.pts.push(i); return; }
      const old = q.pts;
      q.pts = null;
      q.kids = [null, null, null, null];
      for (const j of old) qKid(q, j, N, depth);
    }
    const k = qIndex(q, N[i]);
    if (!q.kids[k]) { const h = q.s / 2; q.kids[k] = quad(q.x + (k & 1) * h, q.y + (k >> 1) * h, h); }
    q = q.kids[k];
    depth++;
  }
}
export function qIndex(q, p) { const h = q.s / 2; return (p.y >= q.y + h ? 2 : 0) + (p.x >= q.x + h ? 1 : 0); }
export function qKid(q, j, N, depth) {
  const k = qIndex(q, N[j]);
  if (!q.kids[k]) { const h = q.s / 2; q.kids[k] = quad(q.x + (k & 1) * h, q.y + (k >> 1) * h, h); }
  qInsert(q.kids[k], j, N, depth + 1);
}
export function qSum(q, N) {
  let m = 0, cx = 0, cy = 0;
  if (q.pts) for (const j of q.pts) { const p = N[j]; m += p.w; cx += p.x * p.w; cy += p.y * p.w; }
  else for (const c of q.kids) if (c) { qSum(c, N); m += c.m; cx += c.cx * c.m; cy += c.cy * c.m; }
  q.m = m; q.cx = m ? cx / m : 0; q.cy = m ? cy / m : 0;
}
export const THETA2 = 0.81, DIST_MIN2 = 4, DIST_MAX2 = 1400 * 1400;
export function qApply(q, i, p, N, alpha) {
  if (!q || !q.m) return;
  let dx = q.cx - p.x, dy = q.cy - p.y, l = dx * dx + dy * dy;
  if (q.pts) {
    for (const j of q.pts) {
      if (j === i) continue;
      const o = N[j];
      let ex = o.x - p.x, ey = o.y - p.y, d = ex * ex + ey * ey;
      if (d === 0) { ex = (Math.random() - 0.5) * 1e-3; ey = (Math.random() - 0.5) * 1e-3; d = ex * ex + ey * ey; }
      if (d > DIST_MAX2) continue;
      if (d < DIST_MIN2) d = Math.sqrt(DIST_MIN2 * d);
      const f = o.w * alpha / d;
      p.vx -= ex * f; p.vy -= ey * f;
    }
    return;
  }
  if ((q.s * q.s) / THETA2 < l) {
    if (l < DIST_MAX2) {
      if (l < DIST_MIN2) l = Math.sqrt(DIST_MIN2 * l);
      const f = q.m * alpha / l;
      p.vx -= dx * f; p.vy -= dy * f;
    }
    return;
  }
  for (const c of q.kids) if (c) qApply(c, i, p, N, alpha);
}
export function tick() {
  const N = sim.nodes, alpha = sim.alpha;
  if (!N.length) return;
  for (const l of sim.links) {
    const s = N[l.s], t = N[l.t];
    let dx = t.x + t.vx - s.x - s.vx, dy = t.y + t.vy - s.y - s.vy;
    let d = Math.sqrt(dx * dx + dy * dy) || 1e-6;
    const k = (d - l.dist) / d * alpha * l.strength;
    dx *= k; dy *= k;
    t.vx -= dx * l.bias; t.vy -= dy * l.bias;
    s.vx += dx * (1 - l.bias); s.vy += dy * (1 - l.bias);
  }
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of N) { if (p.x < x0) x0 = p.x; if (p.y < y0) y0 = p.y; if (p.x > x1) x1 = p.x; if (p.y > y1) y1 = p.y; }
  const root = quad(x0, y0, Math.max(x1 - x0, y1 - y0) + 1);
  for (let i = 0; i < N.length; i++) qInsert(root, i, N, 0);
  qSum(root, N);
  for (let i = 0; i < N.length; i++) qApply(root, i, N[i], N, alpha);
  const pull = S.view && S.view.kinds ? 0.02 : 0.012;
  for (const p of N) {
    p.vx -= p.x * pull * alpha; p.vy -= p.y * pull * alpha;
    if (p.fx !== null) { p.x = p.fx; p.vx = 0; } else { p.vx *= 0.6; p.x += p.vx; }
    if (p.fy !== null) { p.y = p.fy; p.vy = 0; } else { p.vy *= 0.6; p.y += p.vy; }
  }
  sim.alpha += (sim.target - sim.alpha) * ALPHA_DECAY;
}

// ---------------------------------------------------------------- 描く

export let C = {};
export function readColors() {
  const cs = getComputedStyle(document.documentElement);
  const v = (n) => cs.getPropertyValue(n).trim();
  C = { surface: v("--surface"), edge: v("--edge"), strong: v("--edge-strong"), text: v("--text"), muted: v("--muted"), accent: v("--accent"), line: v("--line"),
        series: [1, 2, 3, 4, 5, 6, 7, 8].map((i) => v(`--s${i}`)) };
  S.dirty = true;
}
export const colorOf = (kind) => C.series[GROUP_OF[KINDS[kind].group].slot - 1];
export function shapePath(ctx, shape, x, y, r) {
  ctx.beginPath();
  if (shape === "circle") ctx.arc(x, y, r, 0, Math.PI * 2);
  else if (shape === "square") { const s = r * 0.88; ctx.rect(x - s, y - s, 2 * s, 2 * s); }
  else if (shape === "diamond") { const s = r * 1.22; ctx.moveTo(x, y - s); ctx.lineTo(x + s, y); ctx.lineTo(x, y + s); ctx.lineTo(x - s, y); ctx.closePath(); }
  else { const s = r * 1.3; ctx.moveTo(x, y - s); ctx.lineTo(x + s * 0.92, y + s * 0.62); ctx.lineTo(x - s * 0.92, y + s * 0.62); ctx.closePath(); }
}
export function shapeSvg(kind, size = 14) {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("width", size); svg.setAttribute("height", size); svg.setAttribute("viewBox", "-7 -7 14 14");
  svg.setAttribute("aria-hidden", "true");
  const shape = KINDS[kind].shape;
  const fill = `var(--s${GROUP_OF[KINDS[kind].group].slot})`;
  let e;
  if (shape === "circle") { e = document.createElementNS(NS, "circle"); e.setAttribute("r", "5"); }
  else if (shape === "square") { e = document.createElementNS(NS, "rect"); e.setAttribute("x", "-4.4"); e.setAttribute("y", "-4.4"); e.setAttribute("width", "8.8"); e.setAttribute("height", "8.8"); }
  else if (shape === "diamond") { e = document.createElementNS(NS, "polygon"); e.setAttribute("points", "0,-6 6,0 0,6 -6,0"); }
  else { e = document.createElementNS(NS, "polygon"); e.setAttribute("points", "0,-6 5.6,4 -5.6,4"); }
  e.setAttribute("fill", fill);
  svg.append(e);
  return svg;
}
export const canvas = $("graph");
export const ctx = canvas.getContext("2d");
export let W = 0, H = 0, DPR = 1;
export function resize() {
  const r = $("main").getBoundingClientRect();
  DPR = window.devicePixelRatio || 1;
  W = Math.max(1, r.width); H = Math.max(1, r.height);
  canvas.width = Math.round(W * DPR); canvas.height = Math.round(H * DPR);
  S.dirty = true;
}
export const toScreen = (x, y) => [(x - S.cam.x) * S.cam.k + W / 2, (y - S.cam.y) * S.cam.k + H / 2];
export const toWorld = (sx, sy) => [(sx - W / 2) / S.cam.k + S.cam.x, (sy - H / 2) / S.cam.k + S.cam.y];
export function edgeText(e) {
  const parts = [...e.labels.entries()].sort((x, y) => y[1] - x[1]).map(([l, c]) => (c > 1 ? `${l} ×${fmt(c)}` : l));
  return parts.slice(0, 3).join("・") + (parts.length > 3 ? "…" : "");
}
export function focusSet() {
  if (S.path) return new Set(S.path);
  if (!S.sel || !S.view.byId.has(S.sel)) return null;
  return new Set([S.sel, ...viewNeighbors(S.sel)]);
}
/** 画面上の四角の重なりを速く調べる（64px の升目）。 */
export class BoxGrid {
  constructor() { this.cells = new Map(); }
  *keys(b) {
    for (let i = Math.floor(b[0] / 64); i <= Math.floor((b[0] + b[2]) / 64); i++)
      for (let j = Math.floor(b[1] / 64); j <= Math.floor((b[1] + b[3]) / 64); j++) yield `${i},${j}`;
  }
  add(b) { for (const key of this.keys(b)) { let c = this.cells.get(key); if (!c) this.cells.set(key, (c = [])); c.push(b); } }
  hits(b) {
    for (const key of this.keys(b)) for (const q of this.cells.get(key) || [])
      if (b[0] < q[0] + q[2] && b[0] + b[2] > q[0] && b[1] < q[1] + q[3] && b[1] + b[3] > q[1]) return true;
    return false;
  }
}
export function draw(target = ctx, w = W, h = H, dpr = DPR, forExport = false) {
  const g = target;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = C.surface;
  g.fillRect(0, 0, w, h);
  const V = S.view;
  if (!V || !V.nodes.length) {
    if (S.cfg && !forExport) {
      g.fillStyle = C.muted;
      g.font = "14px system-ui, sans-serif";
      g.textAlign = "center";
      g.fillText(S.mode === "all" ? "「読み込む」で期間の記録と基礎情報を読む" : "上の検索で、起点にする地域・組織・建物・モノ・依頼などを選ぶ", w / 2, h / 2);
      g.textAlign = "left";
    }
    return;
  }
  const k = S.cam.k;
  const sx = (x) => (x - S.cam.x) * k + w / 2, sy = (y) => (y - S.cam.y) * k + h / 2;
  const focus = focusSet();
  const pathEdges = new Set();
  if (S.path) for (let i = 1; i < S.path.length; i++) { const e = viewEdge(S.path[i - 1], S.path[i]); if (e) pathEdges.add(e.key); }
  const inFocus = (e) => focus && (S.path ? pathEdges.has(e.key) : (e.a === S.sel || e.b === S.sel));
  // 線
  const buckets = [[], [], []];
  const strong = [];
  for (const e of V.edges) {
    const a = S.pos.get(e.a), b = S.pos.get(e.b);
    if (!a || !b) continue;
    if (inFocus(e)) { strong.push(e); continue; }
    buckets[e.n >= 20 ? 2 : e.n >= 3 ? 1 : 0].push(e);
  }
  g.globalAlpha = focus ? 0.35 : 1;
  g.strokeStyle = C.edge;
  buckets.forEach((list, i) => {
    if (!list.length) return;
    g.lineWidth = [1, 1.8, 2.8][i];
    g.beginPath();
    for (const e of list) { const a = S.pos.get(e.a), b = S.pos.get(e.b); g.moveTo(sx(a.x), sy(a.y)); g.lineTo(sx(b.x), sy(b.y)); }
    g.stroke();
  });
  g.globalAlpha = 1;
  if (strong.length) {
    g.strokeStyle = S.path ? C.accent : C.strong;
    g.lineWidth = S.path ? 3 : 1.6;
    g.beginPath();
    for (const e of strong) { const a = S.pos.get(e.a), b = S.pos.get(e.b); g.moveTo(sx(a.x), sy(a.y)); g.lineTo(sx(b.x), sy(b.y)); }
    g.stroke();
  }
  // 点
  const pad = 40;
  for (const v of V.nodes) {
    const p = S.pos.get(v.id);
    const x = sx(p.x), y = sy(p.y), r = Math.max(2.5, p.r * Math.min(1.6, Math.max(0.55, Math.sqrt(k))));
    if (x < -pad || y < -pad || x > w + pad || y > h + pad) continue;
    const dim = focus && !focus.has(v.id);
    g.globalAlpha = dim ? 0.22 : 1;
    const color = colorOf(v.kind);
    shapePath(g, KINDS[v.kind].shape, x, y, r);
    if (v.stub) { g.fillStyle = C.surface; g.fill(); g.lineWidth = 1.6; g.strokeStyle = color; g.setLineDash(v.missing ? [2, 2] : []); g.stroke(); g.setLineDash([]); }
    else { g.fillStyle = color; g.fill(); g.lineWidth = 1.5; g.strokeStyle = C.surface; g.stroke(); }
    if (v.group || v.kindNode) { shapePath(g, KINDS[v.kind].shape, x, y, r + 3); g.lineWidth = 1.2; g.strokeStyle = color; g.stroke(); }
    if (v.id === S.sel || v.id === S.hover || (S.path && (v.id === S.path[0] || v.id === S.path[S.path.length - 1]))) {
      shapePath(g, KINDS[v.kind].shape, x, y, r + 4.5);
      g.lineWidth = 2.2; g.strokeStyle = v.id === S.sel ? C.strong : C.muted; g.stroke();
    }
    if (S.starts.has(v.id)) { g.beginPath(); g.arc(x, y, 2, 0, Math.PI * 2); g.fillStyle = C.surface; g.fill(); }
    p.sr = r;
  }
  g.globalAlpha = 1;
  // 点の名前（重ならないものだけ）
  g.lineJoin = "round";
  g.font = "12px system-ui, sans-serif";
  const cands = [];
  for (const v of V.nodes) {
    const p = S.pos.get(v.id);
    const x = sx(p.x), y = sy(p.y);
    if (x < -pad || y < -pad || x > w + pad || y > h + pad) continue;
    let pri;
    if (v.id === S.sel) pri = 1e6;
    else if (v.id === S.hover) pri = 9e5;
    else if (S.path && S.path.includes(v.id)) pri = 8e5;
    else if (focus && focus.has(v.id)) pri = 7e5 + p.r;
    else if (focus) continue;
    else if (S.starts.has(v.id)) pri = 6e5;
    else pri = p.r * 10 + (v.group || v.kindNode ? 50 : 0) + (v.stub ? -20 : 0);
    if (pri < 5e5 && !v.kindNode && k * p.r < 7 && k < 1.6) continue;
    cands.push([pri, v, x, y, p.sr || p.r]);
  }
  cands.sort((a, b) => b[0] - a[0]);
  // 名前は点にも、ほかの名前にも重ねない（右・左・下・上の順に空いている所。選んだ点のまわりは空かなくても右に出す）
  const boxes = new BoxGrid();
  for (const v of V.nodes) {
    const p = S.pos.get(v.id);
    const x = sx(p.x), y = sy(p.y), r = (p.sr || p.r) + 1;
    if (x >= -pad && y >= -pad && x <= w + pad && y <= h + pad) boxes.add([x - r, y - r, 2 * r, 2 * r]);
  }
  let shown = 0;
  for (const [pri, v, x, y, r] of cands) {
    if (shown > 450) break;
    let t = v.label || "";
    if (t.length > 28) t = `${t.slice(0, 27)}…`;
    const tw = g.measureText(t).width;
    const spots = [[x + r + 4, y - 8], [x - r - 4 - tw, y - 8], [x - tw / 2, y + r + 2], [x - tw / 2, y - r - 18]];
    let spot = spots.find(([bx, by]) => !boxes.hits([bx, by, tw, 16]));
    if (!spot) { if (pri < 7e5) continue; spot = spots[0]; }
    const [bx, by] = spot;
    boxes.add([bx, by, tw, 16]);
    g.lineWidth = 3; g.strokeStyle = C.surface; g.strokeText(t, bx, by + 12);
    g.fillStyle = v.stub ? C.muted : C.text; g.fillText(t, bx, by + 12);
    shown++;
  }
  // 線の名前（点の名前・ほかの線の名前と重ならない位置に。置けなければ出さない＝右の欄に出る）
  g.font = "11px system-ui, sans-serif";
  const edgeLabels = strong.length ? strong : (S.opts.edgeLabels && k >= 0.8 ? V.edges.slice(0, 400) : []);
  for (const e of edgeLabels) {
    const a = S.pos.get(e.a), b = S.pos.get(e.b);
    const t = edgeText(e);
    const tw = g.measureText(t).width;
    for (const f of [0.5, 0.36, 0.64, 0.24, 0.76]) {
      const x = sx(a.x) + (sx(b.x) - sx(a.x)) * f - tw / 2, y = sy(a.y) + (sy(b.y) - sy(a.y)) * f;
      const box = [x - 2, y - 7, tw + 4, 14];
      if (x < 0 || y < 8 || x + tw > w || y > h - 4) continue;
      if (boxes.hits(box)) continue;
      boxes.add(box);
      g.lineWidth = 3; g.strokeStyle = C.surface; g.strokeText(t, x, y + 4);
      g.fillStyle = C.muted; g.fillText(t, x, y + 4);
      break;
    }
  }
  if (forExport) drawKey(g, w, h);
}
/** PNG に入れる凡例。 */
export function drawKey(g, w, h) {
  const kinds = KIND_ORDER.filter((k) => S.view.nodes.some((v) => v.kind === k));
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
    shapePath(g, KINDS[kind].shape, x + 6, y, 5); g.fillStyle = colorOf(kind); g.fill();
    g.fillStyle = C.text; g.fillText(KINDS[kind].label, x + 16, y + 4);
  });
}
export function fit(ids) {
  const list = (ids || S.view.nodes.map((v) => v.id)).map((id) => S.pos.get(id)).filter((p) => p && !Number.isNaN(p.x));
  if (!list.length) return;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of list) { x0 = Math.min(x0, p.x - p.r); y0 = Math.min(y0, p.y - p.r); x1 = Math.max(x1, p.x + p.r); y1 = Math.max(y1, p.y + p.r); }
  S.cam.x = (x0 + x1) / 2; S.cam.y = (y0 + y1) / 2;
  S.cam.k = Math.max(0.03, Math.min(2.2, Math.min((W - 80) / Math.max(1, x1 - x0), (H - 80) / Math.max(1, y1 - y0))));
  S.dirty = true;
}
/** 読み込んだあと、配置が落ち着くまで全体を表示し続ける（見る位置を動かしたらやめる）。 */
export function loop() {
  const t0 = performance.now();
  if (sim.alpha > ALPHA_MIN || sim.target > 0) {
    do tick(); while (performance.now() - t0 < 14 && sim.alpha > ALPHA_MIN);
    S.dirty = true;
    if (S.autoFit) fit(Array.isArray(S.autoFit) ? S.autoFit : undefined); // true は全体、点の ID の並びはその点に寄せる
    if (sim.alpha <= ALPHA_MIN) S.autoFit = false;
  }
  if (S.dirty) { draw(); S.dirty = false; }
  requestAnimationFrame(loop);
}

// ---------------------------------------------------------------- 操作

export function hitTest(sx, sy) {
  if (!S.view) return null;
  let best = null, bd = Infinity;
  for (const v of S.view.nodes) {
    const p = S.pos.get(v.id);
    const [x, y] = toScreen(p.x, p.y);
    const r = (p.sr || p.r) + 4;
    const d = (x - sx) ** 2 + (y - sy) ** 2;
    if (d <= r * r && d < bd) { best = v; bd = d; }
  }
  return best;
}
export let drag = null;
canvas.addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return;
  canvas.setPointerCapture(e.pointerId);
  const v = hitTest(e.offsetX, e.offsetY);
  if (v) {
    const p = S.pos.get(v.id);
    drag = { kind: "node", id: v.id, x0: e.offsetX, y0: e.offsetY, moved: false, wasFixed: p.fx !== null };
  } else drag = { kind: "pan", x0: e.offsetX, y0: e.offsetY, cx: S.cam.x, cy: S.cam.y, moved: false };
  canvas.classList.add("grabbing");
});
canvas.addEventListener("pointermove", (e) => {
  if (drag) {
    const dx = e.offsetX - drag.x0, dy = e.offsetY - drag.y0;
    if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
    if (drag.kind === "pan") { if (drag.moved) S.autoFit = false; S.cam.x = drag.cx - dx / S.cam.k; S.cam.y = drag.cy - dy / S.cam.k; S.dirty = true; }
    else if (drag.moved) {
      const p = S.pos.get(drag.id);
      [p.fx, p.fy] = toWorld(e.offsetX, e.offsetY);
      sim.target = 0.25; sim.alpha = Math.max(sim.alpha, 0.25);
    }
    $("tip").classList.add("hidden");
    return;
  }
  const v = hitTest(e.offsetX, e.offsetY);
  const id = v ? v.id : null;
  if (id !== S.hover) { S.hover = id; S.dirty = true; }
  canvas.classList.toggle("point", Boolean(v));
  const tip = $("tip");
  if (!v) { tip.classList.add("hidden"); return; }
  tip.replaceChildren(el("b", { text: v.label }), el("div", { class: "k", text: [v.kindNode ? "種類" : KINDS[v.kind].label, v.sub, v.stub ? (v.missing ? "表にない ID" : "ID だけ（ダブルクリックで読む）") : "", v.merged && v.merged.length ? `観測記録 ${fmt(v.merged.length)} 件` : ""].filter(Boolean).join("・") }));
  tip.classList.remove("hidden");
  const tx = Math.min(e.offsetX + 14, W - tip.offsetWidth - 8), ty = Math.min(e.offsetY + 14, H - tip.offsetHeight - 8);
  tip.style.left = `${tx}px`; tip.style.top = `${ty}px`;
});
canvas.addEventListener("pointerup", (e) => {
  canvas.classList.remove("grabbing");
  if (!drag) return;
  const d = drag;
  drag = null;
  sim.target = 0;
  if (d.kind === "node") {
    const p = S.pos.get(d.id);
    if (!d.moved) {
      if (!d.wasFixed) { p.fx = null; p.fy = null; }
      if (e.shiftKey && S.sel && S.sel !== d.id) findPath(S.sel, d.id);
      else select(d.id);
    }
    renderDetail();
  } else if (!d.moved) { select(null); }
});
canvas.addEventListener("pointerleave", () => { if (S.hover) { S.hover = null; S.dirty = true; } $("tip").classList.add("hidden"); });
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
}, { passive: false });
document.addEventListener("keydown", (e) => {
  if (e.target.closest && e.target.closest("input, textarea, select, dialog")) return;
  if (e.key === "Escape") { select(null); S.path = null; renderDetail(); }
  else if ((e.key === "Delete" || e.key === "Backspace") && S.sel) hideNode(S.sel);
  else if (e.key === "Enter" && S.sel) expandView(S.view.byId.get(S.sel));
  else if (e.key.toLowerCase() === "f") fit();
});
export function select(id, center = false) {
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
/** 図の点の、もとの点（まとめた観測記録も）。 */
export function underlying(v) {
  if (v.group) return v.group.ids.map((id) => S.nodes.get(id));
  if (v.kindNode) return [];
  return [v.node, ...(v.merged || []).map((id) => S.nodes.get(id))].filter(Boolean);
}
export async function expandView(v) {
  if (!v || S.busy) return;
  if (v.kindNode) { status("種類でまとめた図では広げられない。「種類でまとめる」を外す", "warn"); return; }
  if (v.group) { S.openGroups.add(v.id); refresh(0.5); return; }
  const before = S.shown.size;
  await busy(`「${v.label}」のつながりを読み込み中…`, () => expandStep(underlying(v)));
  refresh(0.6);
  const added = S.shown.size - before;
  status(added ? `「${v.label}」につながる ${fmt(added)} 点を足した` : `「${v.label}」にほかのつながりはない`, added ? "ok" : "warn");
}
export function hideNode(id) {
  const v = S.view.byId.get(id);
  if (!v) return;
  if (v.group) for (const x of v.group.ids) S.hiddenNodes.add(x);
  else if (v.kindNode) S.hiddenKinds.add(v.kind);
  else for (const n of underlying(v)) S.hiddenNodes.add(n.id);
  S.sel = null;
  refresh(0.2);
}
/** 2 点の間の、いちばん少ない線でつながる道（図に出ている点の中で）。 */
export function findPath(from, to) {
  const prev = new Map([[from, null]]);
  const q = [from];
  while (q.length) {
    const id = q.shift();
    if (id === to) break;
    for (const n of viewNeighbors(id)) if (!prev.has(n)) { prev.set(n, id); q.push(n); }
  }
  if (!prev.has(to)) { status("図の中では、この 2 点はつながっていない（広げてから試す）", "warn"); return; }
  const path = [];
  for (let id = to; id !== null; id = prev.get(id)) path.unshift(id);
  S.path = path;
  S.sel = null;
  S.dirty = true;
  renderDetail();
}

