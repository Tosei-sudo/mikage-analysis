// 試作 B: ネットワーク図を Cytoscape.js で描く（比べるための試作。配置は試作 A と同じワーカーの計算）。
// 位置は 0.1 秒（描くのが重ければもっと長く）に 1 回まとめて渡す。選ぶ・つかむ・ダブルクリックは今の図と同じ動き。
import cytoscape from "cytoscape";
import { S as S0 } from "../core/data.js";
import { KINDS } from "../core/schema.js";
import { el, fmt } from "../core/util.js";
import { glyphPng } from "../icons/icons";
import { kindNow } from "../icons/picker";
import * as G from "./graph.js";
import { fixNode, heat } from "./layout-ctl";

type Any = any;
/** data.js の S（モジュールの読み込み順のため、図を作るときに受け取る）。 */
let S: Any = null;
const $ = (id: string) => document.getElementById(id)!;

let cy: cytoscape.Core | null = null;
let box: HTMLDivElement | null = null;
let programmatic = false;
let lastPush = 0;
let pushCost = 0;
let pendingPush = false;
let styleKey = "";
export const cperf = { pushes: 0, lastPush: 0, maxPush: 0, rebuild: 0 };

const SHAPE: Record<string, string> = { circle: "ellipse", square: "rectangle", diamond: "diamond", triangle: "triangle", hexagon: "hexagon", star: "star" };
const glyphCache = new Map<string, string>();
const glyphUrl = (id: string) => { let u = glyphCache.get(id); if (!u) glyphCache.set(id, (u = glyphPng(id, "#ffffff", 64))); return u; };


function style(): Any[] {
  const C = G.C as Any;
  return [
    { selector: "node", style: {
      // 大きさは Cytoscape のふつうの決め方（拡大・縮小にそのまま比例）。拡大のたびに付け直すと 1 万点で 1 秒止まるため
      width: "data(d)", height: "data(d)",
      shape: "data(shape)", "background-color": "data(color)", "border-width": 1.5, "border-color": C.surface,
      label: "data(label)", "font-size": 12, "font-family": "system-ui, sans-serif", color: C.text,
      "text-halign": "right", "text-valign": "center", "text-margin-x": 4,
      "text-outline-color": C.surface, "text-outline-width": 2, "min-zoomed-font-size": 9,
    } },
    { selector: "node[img]", style: { "background-image": "data(img)", "background-fit": "contain", "background-width": "62%", "background-height": "62%" } },
    { selector: "node.pic", style: { "background-opacity": 0, "border-width": 0, "background-width": "100%", "background-height": "100%" } },
    { selector: "node.stub", style: { "background-color": C.surface, "border-color": "data(color)", "border-width": 1.6, color: C.muted } },
    { selector: "node.missing", style: { "border-style": "dashed" } },
    { selector: "node.ring", style: { "outline-width": 1.2, "outline-color": "data(color)", "outline-offset": 2 } },
    { selector: "node.hover", style: { "outline-width": 2.2, "outline-color": C.muted, "outline-offset": 3, "z-index": 20 } },
    { selector: "node.sel", style: { "outline-width": 2.2, "outline-color": C.strong, "outline-offset": 3, "z-index": 30 } },
    { selector: "node.dim", style: { opacity: 0.22, "text-opacity": 0 } },
    { selector: "edge", style: { width: "data(wd)", "line-color": C.edge, "curve-style": "haystack", "haystack-radius": 0 } },
    { selector: "edge.dim", style: { opacity: 0.35 } },
    { selector: "edge.strong", style: { "line-color": C.strong, width: 1.6, "z-index": 10, label: "data(lbl)", "font-size": 11, color: C.muted, "text-outline-color": C.surface, "text-outline-width": 2 } },
    { selector: "edge.path", style: { "line-color": C.accent, width: 3 } },
  ];
}

export function create(main: HTMLElement): void {
  if (cy) return;
  S = S0;
  box = document.createElement("div");
  box.id = "cyGraph";
  box.style.cssText = "position:absolute;inset:0";
  main.insertBefore(box, $("tip"));
  cy = cytoscape({
    container: box, elements: [], style: style(), layout: { name: "preset" },
    minZoom: 0.02, maxZoom: 8, boxSelectionEnabled: false, autounselectify: true, pixelRatio: "auto",
    textureOnViewport: true, hideEdgesOnViewport: false, motionBlur: false,
  });
  const c = cy;
  c.on("tap", "node", (e: Any) => {
    const id = e.target.id();
    if (e.originalEvent && e.originalEvent.shiftKey && S.sel && S.sel !== id) G.findPath(S.sel, id);
    else G.select(id);
  });
  c.on("tap", (e: Any) => { if (e.target === c) G.select(null); });
  c.on("dbltap", "node", (e: Any) => { const v = S.view && S.view.byId.get(e.target.id()); if (v) G.expandView(v); });
  c.on("mouseover", "node", (e: Any) => { S.hover = e.target.id(); S.dirty = true; showTip(e.target.id(), e.renderedPosition); });
  c.on("mousemove", "node", (e: Any) => showTip(e.target.id(), e.renderedPosition));
  c.on("mouseout", "node", () => { S.hover = null; S.dirty = true; $("tip").classList.add("hidden"); });
  c.on("drag", "node", (e: Any) => {
    const id = e.target.id(), p = S.pos.get(id), i = G.simIndex.get(id);
    if (!p) return;
    const q = e.target.position();
    p.fx = p.x = q.x; p.fy = p.y = q.y;
    if (i !== undefined) fixNode(i, q.x, q.y);
    $("tip").classList.add("hidden");
  });
  c.on("free", "node", () => heat(0, 0));
  c.on("viewport", () => {
    const k = c.zoom(), pan = c.pan();
    S.cam.k = k; S.cam.x = (G.W / 2 - pan.x) / k; S.cam.y = (G.H / 2 - pan.y) / k;
    if (!programmatic) S.autoFit = false;
  });
  styleKey = "";
}

export function destroy(): void {
  if (!cy) return;
  cy.destroy();
  cy = null;
  box?.remove();
  box = null;
}

export function resize(): void { cy?.resize(); setCamera(); }

/** 見る位置を S.cam に合わせる。 */
export function setCamera(): void {
  if (!cy) return;
  programmatic = true;
  try { cy.viewport({ zoom: S.cam.k, pan: { x: G.W / 2 - S.cam.x * S.cam.k, y: G.H / 2 - S.cam.y * S.cam.k } }); }
  finally { programmatic = false; }
}

function showTip(id: string, at: { x: number; y: number }): void {
  const v = S.view && S.view.byId.get(id);
  const tip = $("tip");
  if (!v) { tip.classList.add("hidden"); return; }
  tip.replaceChildren(el("b", { text: v.label }), el("div", { class: "k", text: [v.kindNode ? "種類" : (KINDS as Any)[v.kind].label, v.sub, v.stub ? (v.missing ? "表にない ID" : "ID だけ（ダブルクリックで読む）") : "", v.merged && v.merged.length ? `観測記録 ${fmt(v.merged.length)} 件` : ""].filter(Boolean).join("・") }));
  tip.classList.remove("hidden");
  tip.style.left = `${Math.min(at.x + 14, G.W - tip.offsetWidth - 8)}px`;
  tip.style.top = `${Math.min(at.y + 14, G.H - tip.offsetHeight - 8)}px`;
}

/** 図の点と線を Cytoscape に渡す（増えた・減ったものだけ）。 */
export function rebuild(): void {
  if (!cy || !S.view) return;
  const t0 = performance.now();
  const V = S.view;
  const c = cy;
  const want = new Set<string>();
  const add: Any[] = [];
  const kinds = new Map<string, Any>();
  const kindData = (kind: string) => {
    let o = kinds.get(kind);
    if (!o) {
      const icon = kindNow(kind);
      o = { color: G.colorOf(kind), shape: SHAPE[icon.image ? "circle" : icon.shape ?? "circle"] ?? "ellipse", img: icon.image || (icon.glyph ? glyphUrl(icon.glyph) : undefined), pic: Boolean(icon.image) };
      kinds.set(kind, o);
    }
    return o;
  };
  c.batch(() => {
    for (const v of V.nodes) {
      want.add(v.id);
      const p = S.pos.get(v.id);
      const o = kindData(v.kind);
      const data: Any = { id: v.id, label: v.label || "", color: o.color, shape: o.shape, d: 2 * (o.pic ? p.r * 1.2 : p.r) };
      if (o.img) data.img = o.img;
      const classes = [v.stub ? "stub" : "", v.missing ? "missing" : "", v.group || v.kindNode ? "ring" : "", o.pic ? "pic" : ""].filter(Boolean).join(" ");
      const ele = c.getElementById(v.id);
      if (ele.nonempty()) { ele.data(data); ele.classes(classes); }
      else add.push({ group: "nodes", data, classes, position: { x: p.x, y: p.y } });
    }
    for (const e of V.edges) {
      want.add(e.key);
      const ele = c.getElementById(e.key);
      const data = { id: e.key, source: e.a, target: e.b, wd: e.n >= 20 ? 2.8 : e.n >= 3 ? 1.8 : 1, lbl: G.edgeText(e) };
      if (ele.nonempty()) ele.data(data);
      else add.push({ group: "edges", data });
    }
    c.elements().filter((x: Any) => !want.has(x.id())).remove();
    if (add.length) c.add(add);
  });
  styleKey = "";
  pendingPush = true;
  cperf.rebuild = performance.now() - t0;
}

/** 位置を渡す（配置が動いている間は間引く）。渡したら true。 */
export function pushPositions(running: boolean): boolean {
  if (!cy) return false;
  const now = performance.now();
  if (running && now - lastPush < Math.max(100, 3 * pushCost)) { pendingPush = true; return false; }
  const t0 = performance.now();
  cy.nodes().positions((n: Any) => {
    const p = S.pos.get(n.id());
    return n.grabbed() || !p ? n.position() : { x: p.x, y: p.y };
  });
  pushCost = performance.now() - t0;
  lastPush = performance.now();
  pendingPush = false;
  cperf.pushes++; cperf.lastPush = pushCost; cperf.maxPush = Math.max(cperf.maxPush, pushCost);
  return true;
}
export const pending = () => pendingPush;

/** 選んだ点・経路・指している点に合わせて、見た目のしるしを付け直す。 */
export function syncStyle(): void {
  if (!cy || !S.view) return;
  const key = `${S.sel}|${S.path ? S.path.join(",") : ""}|${S.hover}`;
  if (key === styleKey) return;
  const [oldSel, oldPath] = styleKey.split("|");
  styleKey = key;
  const c = cy;
  c.batch(() => {
    c.$(".hover").removeClass("hover");
    if (S.hover) c.getElementById(S.hover).addClass("hover");
    const selKey = `${S.sel}|${S.path ? S.path.join(",") : ""}`;
    if (`${oldSel}|${oldPath}` === selKey) return; // 指している点だけが変わった
    c.$(".sel").removeClass("sel");
    c.elements(".dim").removeClass("dim");
    c.edges(".strong").removeClass("strong path");
    const focus = G.focusSet();
    if (!focus) return;
    if (S.sel) c.getElementById(S.sel).addClass("sel");
    c.nodes().filter((n: Any) => !focus.has(n.id())).addClass("dim");
    const pathEdges = new Set<string>();
    if (S.path) for (let i = 1; i < S.path.length; i++) { const e = G.viewEdge(S.path[i - 1], S.path[i]); if (e) pathEdges.add(e.key); }
    c.edges().forEach((e: Any) => {
      const s = e.data("source"), t = e.data("target");
      const strong = S.path ? pathEdges.has(e.id()) : s === S.sel || t === S.sel;
      if (strong) e.addClass(S.path ? "strong path" : "strong");
      else e.addClass("dim");
    });
  });
}

/** 測るため。 */
export const core = () => cy;
