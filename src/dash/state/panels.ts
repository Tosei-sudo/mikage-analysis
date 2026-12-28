// パネルの大きさと並び・見た目・足す・消す・写す。
import {
  type BoardSize, type DashItem, type Edges, type Layout, type Map3dOpts, type Panel, docked, builtPanel, compact, freeSpot, isTreeMode, map3dOf,
  moveTo, resizeBy, resizeEdges, panelId, paramsOf, boardSizeOf, OBS_KINDS, ofPanel, withLayers,
} from "../model";
import { crossDims } from "../cross";
import { type BoardLook, type PanelLook, lookOf, withPreset } from "../look";
import { item, layout, dirty, values, lookOpen, lookTab, lookPanel, selections, aoiSet, maximized, setResult } from "./core";
import { change, soft } from "./history";
import { full } from "./answers";
import { crossesTaxonomy } from "./selectors";
import { relink, setAoi } from "./load";
import { schedule, setKept } from "./run";
import { loadMasters, setPeriod } from "./values";

// ---- 大きさ・並び・見た目 ------------------------------------------------------------------------------

/** 動かす・大きさを変える。 */
export function place(id: string, box: { x: number; y: number; w: number; h: number }, from: Panel[] = layout.peek().panels): void {
  const before = layout.peek().panels.find((p) => p.id === id);
  if (before && before.x === box.x && before.y === box.y && before.w === box.w && before.h === box.h) return;
  change({ ...layout.peek(), panels: moveTo(from, id, box) });
}

const boxes = (ps: Panel[]) => ps.map((p) => `${p.id}:${p.x},${p.y},${p.w},${p.h}`).sort().join(" ");

/** 大きさを変える（決めた辺を動かし、接しているパネルの辺もいっしょに動かす。from は押したときの並び）。 */
export function resize(id: string, edges: Edges, from: Panel[] = layout.peek().panels): void {
  const next = resizeEdges(from, id, edges);
  if (boxes(next) !== boxes(layout.peek().panels)) change({ ...layout.peek(), panels: next });
}

/** 幅・高さを数で決める（右の欄。上に詰める）。 */
export function resizePanel(id: string, size: { w?: number; h?: number }): void {
  const next = compact(resizeBy(layout.peek().panels, id, size));
  if (boxes(next) !== boxes(layout.peek().panels)) soft(`size:${id}`, { ...layout.peek(), panels: next });
}

/** 画面全体の大きさ（横幅・段の高さ・パネルの間。undefined は標準）。 */
export function setBoardSize(patch: Partial<Record<keyof BoardSize, number | undefined>>): void {
  const { size: was, ...rest } = layout.peek();
  const size = boardSizeOf({ ...was, ...patch });
  if (JSON.stringify(size) === JSON.stringify(was)) return;
  soft(`board:${Object.keys(patch).join()}`, { ...rest, ...(size ? { size } : {}) });
}

const keysOf = (patch: object) => Object.keys(patch).sort().join();
/** 見た目を差し替えたパネル（なければ項目ごと消す）。 */
function looking(p: Panel, look: PanelLook | undefined): Panel {
  const { look: _was, ...rest } = p;
  return look ? { ...rest, look } : rest;
}

/** このパネルだけの見た目（undefined の項目は「全体と同じ」に戻す）。 */
export function setPanelLook(id: string, patch: { [K in keyof PanelLook]?: PanelLook[K] | undefined }): void {
  const l = layout.peek();
  const p = l.panels.find((x) => x.id === id);
  if (!p) return;
  const look = lookOf({ ...p.look, ...patch });
  if (JSON.stringify(look) === JSON.stringify(p.look)) return;
  soft(`look:${id}:${keysOf(patch)}`, { ...l, panels: l.panels.map((x) => (x.id === id ? looking(x, look) : x)) });
}

/** このパネルの見た目を標準（全体と同じ）に戻す。 */
export function clearPanelLook(id: string): void {
  const l = layout.peek();
  if (l.panels.find((x) => x.id === id)?.look) change({ ...l, panels: l.panels.map((x) => (x.id === id ? looking(x, undefined) : x)) });
}

/** ほかのパネル（上の欄・左の欄の条件を除く）にも、このパネルと同じ見た目を。 */
export function copyPanelLook(id: string): void {
  const l = layout.peek();
  const from = l.panels.find((x) => x.id === id);
  if (!from) return;
  change({ ...l, panels: l.panels.map((x) => (x.id === id || docked(x) ? x : looking(x, from.look && { ...from.look }))) });
}

function putBoardLook(key: string, look: BoardLook | undefined): void {
  const { look: was, ...rest } = layout.peek();
  if (JSON.stringify(look) === JSON.stringify(was)) return;
  soft(key, { ...rest, ...(look ? { look } : {}) });
}
/** 全体の見た目（undefined の項目は標準）。 */
export function setBoardLook(patch: { [K in keyof BoardLook]?: BoardLook[K] | undefined }): void {
  putBoardLook(`look:${keysOf(patch)}`, lookOf({ ...layout.peek().look, ...patch }, true));
}
/** 色のテンプレート（文字の大きさ・枠は残す）。 */
export const applyPreset = (id: string): void => putBoardLook(`preset:${id}`, withPreset(layout.peek().look, id));
/** 全体の大きさ・見た目を標準に戻す（パネルごとに決めたものは残す）。 */
export function clearBoardLook(): void {
  const { look, size, ...rest } = layout.peek();
  if (look || size) change(rest);
}

/** パネルを押した: 右の欄が開いていれば、そのパネルに切り替える。 */
export function chooseLook(id: string): void {
  if (!lookOpen.peek() || (lookPanel.peek() === id && lookTab.peek() === "panel")) return;
  lookPanel.value = id;
  lookTab.value = "panel";
}

/** 右の欄「大きさと見た目」を開く（パネルを渡せば、そのパネル）。 */
export function openLook(id = ""): void {
  lookTab.value = id || lookPanel.peek() ? "panel" : "board";
  if (id) lookPanel.value = id;
  lookOpen.value = true;
}

// ---- 足す・消す・写す・設定 ----------------------------------------------------------------------------

/** パネルを入れる（同じ id があれば置き換え、なければ空いているところに足す）。 */
export function putPanel(given: Panel): void {
  // データから項目と値を選んだパネルは、SQL・グラフをここで（テンプレート・言葉・式から入れたときも）
  const p = given.data && (given.build || given.cross) && !given.text.trim() ? builtPanel(given) : given;
  const panels = layout.peek().panels;
  const had = panels.find((x) => x.id === p.id);
  let next: Panel[];
  if (had) {
    next = panels.map((x) => (x.id === p.id ? p : x));
    // 重ねた・外した（上の欄・左の欄に置いた・戻したも）: 外したパネルは空いているところへ、空いた場所は詰める
    if (docked(had) && !docked(p)) {
      const others = next.filter((x) => x.id !== p.id);
      next = [...others, { ...p, ...freeSpot(others, p.w, p.h) }];
    }
    if (docked(had) !== docked(p)) next = compact(next);
  } else {
    const at = freeSpot(panels, p.w, p.h);
    next = [...panels, { ...p, ...at }];
  }
  change({ ...layout.peek(), panels: next });
  const kept = Object.fromEntries(paramsOf(next, layout.peek().params).map((x) => [x.name, values.peek()[x.name] ?? x.value]));
  values.value = kept;
  if ((p.kind === "selector" && p.selector && isTreeMode(p.selector.mode)) || OBS_KINDS.has(p.kind) || crossesTaxonomy(p)) loadMasters([p]);
  // 「はじめから表示範囲で絞り込む」を付けた・外したら、その場でも
  if (p.kind === "map" && Boolean(had?.mapOpts?.extent) !== Boolean(p.mapOpts?.extent)) {
    if (p.mapOpts?.extent) setAoi(p.id);
    else if (aoiSet.peek()?.panel === p.id) setAoi(null);
  }
  if (p.data) {
    full.delete(p.id);
    // 行・列を変えたクロス集計表の選択は、値の並びが合わないので外す
    const moved = had?.cross && p.cross && crossDims(had.cross).join("\u0001") !== crossDims(p.cross).join("\u0001");
    if (had?.data !== p.data || (had?.kind === "cross") !== (p.kind === "cross") || moved) selections.value = selections.peek().filter((x) => x.panel !== p.id);
    schedule([p.id]);
  } else if (!had || had.text !== p.text || had.lang !== p.lang || had.script !== p.script || had.kind !== p.kind || had.data || (had.tick ?? 0) !== (p.tick ?? 0)) schedule([p.id]);
  putLayers(had, p);
}

/** 3D マップの決め方を変える（パネルのメニューから。はじめの見え方・高さの強調・建物）。 */
export function setMap3d(id: string, patch: Partial<Map3dOpts>): void {
  const l = layout.peek();
  change({ ...l, panels: l.panels.map((p) => (p.id === id ? { ...p, map3d: map3dOf({ ...p.map3d, ...patch }) } : p)) });
}

/** 地図に重ねたレイヤーを変えた: 消したレイヤーの答え・選択を落とし、変えたレイヤーを問い直す。 */
function putLayers(had: Panel | undefined, p: Panel): void {
  const before = had ? withLayers([had]).slice(1) : [];
  const now = withLayers([p]).slice(1);
  const gone = before.filter((b) => !now.some((x) => x.id === b.id));
  for (const b of gone) {
    setResult(b.id, null);
    setKept(b.id, null);
  }
  const changed = now.filter((x) => {
    const b = before.find((y) => y.id === x.id);
    return !b || b.text !== x.text || b.lang !== x.lang || b.data !== x.data || (b.tick ?? 0) !== (x.tick ?? 0);
  });
  const dropped = new Set([...gone, ...changed.filter((x) => before.find((y) => y.id === x.id)?.data !== x.data)].map((x) => x.id));
  if (dropped.size && selections.peek().some((x) => dropped.has(x.panel))) selections.value = selections.peek().filter((x) => !dropped.has(x.panel));
  for (const x of changed) full.delete(x.id);
  if (changed.length) schedule(changed.map((x) => x.id));
  else if (gone.length) relink();
}

/** パネルを消す（空いた場所はその場で詰める。保存するときに詰めると、見えていた並びと変わるので）。 */
export function removePanel(id: string): void {
  // 重ねていたパネルは、空いているところ（消したパネルの場所）へ出す
  let panels = layout.peek().panels.filter((p) => p.id !== id);
  for (const q of panels.filter((x) => x.stack === id)) {
    const { stack: _drop, ...rest } = q;
    const others = panels.filter((x) => x.id !== q.id);
    panels = [...others, { ...rest, ...freeSpot(others, q.w, q.h) }];
  }
  if (maximized.peek() === id) maximized.value = null;
  const gone = withLayers(layout.peek().panels).filter((p) => ofPanel(p.id, id));
  change({ ...layout.peek(), panels: compact(panels) });
  for (const p of gone) {
    setResult(p.id, null);
    setKept(p.id, null);
  }
  if (selections.peek().some((x) => ofPanel(x.panel, id))) {
    selections.value = selections.peek().filter((x) => !ofPanel(x.panel, id));
    relink();
  }
  if (aoiSet.peek()?.panel === id) setAoi(null);
}

export function copyPanel(id: string): void {
  const p = layout.peek().panels.find((x) => x.id === id);
  if (!p) return;
  putPanel({ ...p, id: panelId(layout.peek().panels.map((x) => x.id)), title: p.title ? `${p.title}（コピー）` : "" });
}

export function setLayoutProps(patch: Partial<Pick<Layout, "refresh" | "height" | "theme" | "splash" | "period" | "use" | "level" | "cap">>): void {
  const before = layout.peek().period ?? "";
  change({ ...layout.peek(), ...patch });
  // 期間の切り替えを出した・やめた・はじめの期間を変えた: 今の期間もそれに
  if (patch.period !== undefined && patch.period !== before) setPeriod(patch.period ? patch.period : "");
}

export function setItemProps(patch: Partial<Pick<DashItem, "title" | "description" | "shared">>): void {
  if (!item.peek()) return;
  item.value = { ...item.peek()!, ...patch };
  dirty.value = true;
}
