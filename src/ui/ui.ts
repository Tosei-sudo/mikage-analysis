// ネットワーク図の動き（設定ファイル・探す・読み方・保存）。画面は ui/graph/GraphView.tsx（S が変わったら redrawPanels で描き直す）。
import { KINDS, KIND_ORDER, STORE_LAST, STORE_OPTS } from "../core/schema";
import { attr, isNum, isObj, loadJsonc, localTime, plain, store, withoutTokens } from "../core/util";
import { configUrls, openExtra, parseConfig } from "../core/config";
import { DATE_TYPES, esri, modal, serverRoot, showSignState, signIn, status } from "../core/esri";
import { mikage, mikageSettings, takeSettings, type MikageSettings } from "../core/mikage";
import { COLUMN_TITLES, classificationOf, current, rowSays } from "../core/classification";
import { wayLines } from "../core/direct";
import { setZone } from "../core/zone";
import { part } from "../core/parts";
import { S, loadAll, loadKind, neighbors, note, preload, retrace, searchAll, startFrom, type GraphNode, type GraphState, type Row } from "../core/data";
import type { LayerField, Source } from "../core/sources";
import { fit, loop, readColors, refresh, select } from "../graph/graph";
import { edgesCsv, graphPng, graphPptx, nodesCsv } from "./graph-export";
import { onIcons } from "../icons/prefs";
import { onImageReady } from "../icons/icons";
import { chooseDrawWay, drawNote, drawWay } from "../map/gpu";
import { el, fmt } from "../core/util";
import * as G from "./graph/state";

// ---------------------------------------------------------------- 描き直し（画面の部品へ合図）

export function renderLegend(): void { G.redrawPanels(); }
export function renderDetail(): void { G.redrawPanels(); }
export function renderInfo(): void { G.redrawPanels(); }
export function renderNotes(): void { G.redrawPanels(); }

// ---------------------------------------------------------------- 左: 種類とまとめ方

export async function toggleKind(k: string): Promise<void> {
  if (S.hiddenKinds.has(k)) {
    S.hiddenKinds.delete(k);
    if (S.cfg) await loadKind(k);
  } else S.hiddenKinds.add(k);
  refresh(0.4);
}
/** まとめ方を変える（まとめた点の開き具合は戻す）。 */
export function setOpt<K extends keyof GraphState["opts"]>(key: K, value: GraphState["opts"][K]): void {
  S.opts[key] = value;
  if (key === "groupLeaves" || key === "groupMin") S.openGroups.clear();
  refresh(0.4);
}
export function clearNotes(): void { S.notes = []; G.redrawPanels(); }

// ---------------------------------------------------------------- 右: 選んだ点

export function attrValue(src: Source, f: LayerField, v: unknown): string | null {
  if (v === null || v === undefined || v === "") return null;
  if (isNum(v) && DATE_TYPES.has(f.type)) return localTime(v);
  const s = String(v);
  return s.length > 400 ? `${s.slice(0, 400)}…` : s;
}
export const SKIP_ATTRS = new Set(["shape", "shape_length", "shape_area", "shape.starea()", "shape.stlength()", "globalid"]);
/** 属性の行: [表, 項目, 列名, 値]（表ごとに 1 度）。 */
export function attrRows(rows: { src: Source; a: Row }[]): [string, string, string, string][] {
  const out: [string, string, string, string][] = [];
  const seen = new Set<Source>();
  for (const { src, a } of rows) {
    if (seen.has(src)) continue;
    seen.add(src);
    const table = (src.info && src.info.name) || src.spec.t;
    const row = rowSays({ roles: src.fields || {}, words: src.words });
    const said: Map<string, any> = row ? row.of((name) => attr(a, name)) : new Map();
    for (const f of (src.info && src.info.fields) || []) {
      if (SKIP_ATTRS.has(f.name.toLowerCase()) || f.type === "esriFieldTypeGeometry") continue;
      const v = attrValue(src, f, said.has(f.name.toLowerCase()) ? said.get(f.name.toLowerCase()) : attr(a, f.name));
      if (v === null) continue;
      out.push([table, f.alias && f.alias !== f.name ? f.alias : f.name, f.name, v]);
      said.delete(f.name.toLowerCase());
    }
    // 外部のカタログの対比表で振り分けた区分（カタログにない列）
    for (const [name, part] of row ? row.made : []) if (said.get(name.toLowerCase())) out.push([table, COLUMN_TITLES[part], name, said.get(name.toLowerCase())]);
  }
  return out;
}
/** 点へ移る（図になければ出す）。 */
export function goTo(id: string): void {
  if (S.view!.byId.has(id)) { select(id, true); return; }
  const n = S.nodes.get(id);
  if (!n) return;
  S.shown.add(id);
  S.walked.delete(id);
  S.hiddenNodes.delete(id);
  if (S.hiddenKinds.has(n.kind)) S.hiddenKinds.delete(n.kind);
  for (const gid of S.view!.nodes.filter((v) => v.group && v.group.ids.includes(id)).map((v) => v.id)) S.openGroups.add(gid);
  refresh(0.3);
  const vid = S.view!.byId.has(id) ? id : (S.view!.nodes.find((v) => v.merged && v.merged.includes(id)) || ({} as { id?: string })).id;
  if (vid) {
    if (!S.pos.get(vid) || Number.isNaN(S.pos.get(vid)!.x)) return;
    select(vid, true);
  }
}
/** 点のつながり: 種類ごとに [相手の ID, 関係の名前と件数] の一覧（種類の順、名前の順）。 */
export function linksOf(nodes: GraphNode[]): [string, [string, string][]][] {
  const own = new Set(nodes.map((n) => n.id));
  const byKind = new Map<string, Map<string, Map<string, number>>>();
  for (const n of nodes) {
    for (const key of S.adj.get(n.id) || []) {
      const e = S.edges.get(key)!;
      let other = e.a === n.id ? e.b : e.a;
      if (S.opts.mergeObs && S.nodes.get(other)!.kind === "obs") other = neighbors(other).find((x) => S.nodes.get(x)!.kind === "thing") || other;
      if (own.has(other)) continue;
      const o = S.nodes.get(other)!;
      if (!byKind.has(o.kind)) byKind.set(o.kind, new Map());
      const m = byKind.get(o.kind)!;
      const prev = m.get(other) || new Map<string, number>();
      for (const [l, c] of e.labels) prev.set(l, (prev.get(l) || 0) + c);
      m.set(other, prev);
    }
  }
  const out: [string, [string, string][]][] = [];
  for (const k of KIND_ORDER) {
    const m = byKind.get(k);
    if (!m) continue;
    const items = [...m.entries()].sort((x, y) => (S.nodes.get(x[0])!.label || "").localeCompare(S.nodes.get(y[0])!.label || "", "ja"))
      .map(([id, labels]): [string, string] => [id, [...labels.entries()].map(([l, c]) => (c > 1 ? `${l} ×${c}` : l)).join("・")]);
    out.push([k, items]);
  }
  return out;
}

// ---------------------------------------------------------------- 上: 読み方・探す・保存

export function setMode(mode: GraphState["mode"]): void {
  S.mode = mode;
  G.mode.value = mode;
  S.dirty = true;
}
export async function loadAllNow(): Promise<void> {
  if (S.busy) return;
  await loadAll();
  S.sel = null; S.path = null;
  refresh(true);
  S.autoFit = true;
}
export function setByKind(on: boolean): void {
  S.byKind = on;
  G.byKind.value = on;
  S.sel = null; S.path = null;
  refresh(true);
  S.autoFit = true;
}
export function fitAll(): void { fit(); }
export function clearGraph(): void {
  S.shown.clear(); S.starts.clear(); S.walked = new Set(); S.hiddenNodes.clear(); S.openGroups.clear(); S.sel = null; S.path = null; S.pos.clear();
  for (const n of S.nodes.values()) n.queried = false;
  S.cam = { x: 0, y: 0, k: 1 };
  refresh(true);
}
/** 保存のメニューの動き。 */
export const SAVES = { png: graphPng, pptx: graphPptx, nodes: nodesCsv, edges: edgesCsv };
export async function saveGraph(kind: keyof typeof SAVES): Promise<void> {
  try { await SAVES[kind](); } catch (e) { status(`保存に失敗: ${(e as Error).message}`, "bad"); }
}
// アイコンを変えたら図・凡例を描き直す（大きさが変わるので少し並べ直す）。画像が読めたら描き直す
onIcons(() => { if (S.view) refresh(0.1); else renderLegend(); S.dirty = true; });
onImageReady(() => { S.dirty = true; });

let searchTimer: ReturnType<typeof setTimeout> | number = 0;
/** 起点の検索: 入れるたびに少し待って探す。 */
export function searchFor(q: string): void {
  clearTimeout(searchTimer);
  // 打ったらすぐ「探しています」に（前の答えを出したままにしない）
  G.search.value = { ...G.search.peek(), text: q, open: Boolean(q.trim()), hits: null, cur: -1 };
  if (!q.trim()) return;
  searchTimer = setTimeout(async () => {
    const token = ++S.searchToken;
    G.search.value = { ...G.search.peek(), hits: null, open: true };
    const hits = await searchAll(q, token);
    if (token === S.searchToken) G.search.value = { ...G.search.peek(), hits: sortHits(hits, q), cur: hits.length ? 0 : -1, open: true };
  }, 300);
}
/** 結果の並び: 名前がよく合う種類を先に、同じ種類の中もよく合う順。 */
function sortHits(hits: GraphNode[], text: string): GraphNode[] {
  const q = plain(text);
  const score = (n: GraphNode) => { const t = plain(n.label || n.key); return t === q || plain(n.key) === q ? 0 : t.startsWith(q) ? 1 : 2; };
  const best = new Map<string, number>();
  for (const n of hits) best.set(n.kind, Math.min(best.has(n.kind) ? best.get(n.kind)! : 9, score(n)));
  return hits.sort((a, b) => best.get(a.kind)! - best.get(b.kind)! || KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || score(a) - score(b));
}
export function closeHits(): void { G.search.value = { ...G.search.peek(), open: false }; }
export function moveHit(step: number): void {
  const s = G.search.peek();
  if (!s.hits || !s.hits.length) return;
  G.search.value = { ...s, cur: (s.cur + step + s.hits.length) % s.hits.length };
}
export async function pickHit(n: GraphNode): Promise<void> {
  closeHits();
  if (S.hiddenKinds.has(n.kind)) S.hiddenKinds.delete(n.kind);
  await startFrom(n);
  S.autoFit = true;
}

// ---------------------------------------------------------------- 設定ファイル・はじめの画面

export async function openConfigText(src: string, name: string, remember = true): Promise<void> {
  let value: unknown;
  try { value = loadJsonc(src); } catch (e) { return status(`${name}: ${(e as Error).message}`, "bad"); }
  // 読み込み直し: 読んだ点・線は捨てる。
  Object.assign(S, { nodes: new Map(), edges: new Map(), adj: new Map(), seenRows: new Set(), rowNode: new Map(), rowLevels: new Map(), shown: new Set(), starts: new Set(), walked: new Set(),
    hiddenNodes: new Set(), openGroups: new Set(), loadedAll: new Set(), areaByOid: new Map(), classByPath: new Map(), notes: [], pos: new Map(), sel: null, path: null });
  S.cfg = parseConfig(value);
  // 機密区分は、画面を出す前に（チケットなどは、下の答えを待たずに出る）
  current.value = classificationOf(S.cfg.raw?.classification, []);
  // analysisTables（ビューなど）のサービスの中を、表の一覧を作る前に聞く（共有のリンクで開くダッシュボードがすぐ使うため）。
  await openExtra(S.cfg, (url) => esri(url, {}));
  S.fileName = name;
  G.fileName.value = name;
  G.configReady.value = true;
  window.dispatchEvent(new CustomEvent("mikage:config"));
  for (const p of S.cfg.problems) note(p.level, p.text);
  if (remember) store.set(STORE_LAST, JSON.stringify({ name, at: Date.now(), config: withoutTokens(value) }));
  refresh(true);
  await preload();
  const tables = [...S.cfg.srcs.values()].flat().length + S.cfg.extra.length;
  status(`${name}: ${tables} 表、基礎情報 ${fmt(S.nodes.size)} 件を取得`);
  refresh(true);
  document.getElementById("search")?.focus();
}
export async function openConfigFile(file: File | undefined): Promise<void> {
  if (file) await openConfigText(await file.text(), file.name);
}
/** 前回の設定ファイル（ブラウザに控えたもの。トークンは控えない）。 */
export function lastConfig(): { name: string; at: number; config: unknown } | null {
  try { return JSON.parse(store.get(STORE_LAST) || "null"); } catch (e) { return null; }
}
/** MIKAGE の設定（mikage/config）の値で画面を合わせる（設定ファイルは開かない）。 */
export function takeMikage(m: MikageSettings): void {
  // 日時は MIKAGE の「時刻の表示」（日本時間・UTC）で出す・読む。表の日時の文字がそろうように、表を読む前に。
  setZone(m.timeZone);
  takeSettings(m);
  G.etlOn.value = mikage.etl;
  G.logsOn.value = mikage.logs;
  G.ticketsOn.value = mikage.tickets;
  G.knowledgeOn.value = mikage.knowledge;
  G.manageOn.value = mikage.dataManage;
  G.outlineOn.value = mikage.outline;
  G.fromMikage.value = true;
  showSignState();
}
/** 開いた MIKAGE の設定ファイルの中身（つなぎ直したとき、変わったかを見る）。 */
let openedText = "";
export const sameSettings = (m: MikageSettings): boolean => Boolean(S.cfg) && JSON.stringify([m.name, m.config]) === openedText;
/**
 * MIKAGE から開いたとき: MIKAGE の設定ファイルで開く（ファイルを選ぶ・サインインのボタンは出さない）。MIKAGE から開いていなければ false。
 * given: もう聞いた設定（つなぎ直したとき。ui/reconnect.ts）。
 */
export async function openFromMikage(given?: MikageSettings): Promise<boolean> {
  const m = given ?? await mikageSettings();
  if (!m) return false;
  takeMikage(m);
  if (!m.config) {
    G.fileName.value = "MIKAGE（設定ファイルなし）";
    G.welcomeNote.value = { title: "MIKAGE から起動", help: `${m.problem || "MIKAGE に設定ファイルなし"}。MIKAGE で設定ファイルを読み込むと、このページにも自動で反映` };
    return true;
  }
  G.welcomeNote.value = { title: "MIKAGE の設定ファイルを取得中…" };
  openedText = JSON.stringify([m.name, m.config]);
  await openConfigText(JSON.stringify(m.config), `MIKAGE: ${m.name}`, false);
  return true;
}
export async function signInAll(): Promise<void> {
  const roots = [...new Set(configUrls(S.cfg!).map((u) => serverRoot(u)))];
  for (const root of roots) await signIn(root, "", root);
}
/** 「このツールについて」: 版・動き方・同梱したライブラリとライセンスの全文。 */
export function about(): void {
  const note = el("span", { text: drawNote() });
  // ライセンスの全文（140 KB）は、開いたときに読む
  const licenses = el("pre", { class: "licenses", text: "読み込み中…" });
  void part(() => import("../../THIRD_PARTY_LICENSES?raw")).then((m) => { licenses.textContent = m.default; }, (e) => { licenses.textContent = e.message; });
  modal("このツールについて", [
    el("p", {}, el("b", { text: "MIKAGE 統合データ分析" }), el("span", { class: "note", text: ` 版 ${__MIKAGE_ANALYSIS_VERSION__}` })),
    el("p", { class: "note", text: !mikage.on
      ? "MIKAGE なしで起動中。設定ファイルを選択し、サーバーにはこのページからサインインして取得（読み取りのみ）"
      : mikage.direct
        ? "MIKAGE から起動中。設定ファイルは MIKAGE のものを使い、サーバーからは MIKAGE が発行したトークンでこのページから直接取得（読み取りのみ。直接取得できないサーバーは MIKAGE 経由）。MIKAGE を閉じるとトークンの更新不可（起動すると自動で再接続）"
        : "MIKAGE から起動中。設定ファイルは MIKAGE のものを使い、サーバーからの取得も MIKAGE 経由（読み取りのみ）。MIKAGE を閉じると取得不可（起動すると自動で再接続）" }),
    mikage.on && wayLines.value.length ? el("p", { class: "note", text: `通信: ${wayLines.value.join(" / ")}` }) : null,
    el("p", { class: "note" }, "ダッシュボードの地図の描画: ", note, " ",
      el("select", { "aria-label": "地図の描画", style: "font-size:12px;height:24px;padding:0 4px", onchange: (e: any) => { chooseDrawWay(e.target.value); note.textContent = drawNote(); } },
        el("option", { value: "auto", text: "自動（GPU があれば WebGL）", selected: drawWay.peek() === "auto" }),
        el("option", { value: "canvas", text: "Canvas のみ", selected: drawWay.peek() === "canvas" }))),
    el("p", { class: "note", text: "取得したデータはこのページの中のみにあり、閉じると消去。残すには「作業データを保存」。使い方は MIKAGE のヘルプ「データを分析する（統合データ分析）」" }),
    el("p", { text: "同梱したライブラリ: SQLite（@sqlite.org/sqlite-wasm）・Oxigraph・React・shadcn/ui（Radix UI・Tailwind CSS）・OpenLayers・ol-mapbox-style ほか。ライセンスの全文:" }),
    licenses,
  ], [{ label: "閉じる", value: null }]);
}
export function saveOpts(): void {
  store.set(STORE_OPTS, JSON.stringify({ opts: S.opts, hidden: [...S.hiddenKinds], mode: S.mode, steps: G.steps.peek(), period: G.period.peek(), cap: G.cap.peek() }));
}
type ChoiceId = "steps" | "period" | "cap";
const CHOICES: Record<ChoiceId, string[]> = { steps: ["1", "2", "3"], period: ["7", "30", "90", "365", "0"], cap: ["1000", "5000", "20000"] };
export function loadOpts(): void {
  try {
    const o = JSON.parse(store.get(STORE_OPTS) || "null");
    if (!o) return;
    if (isObj(o.opts)) for (const k of Object.keys(S.opts) as (keyof GraphState["opts"])[]) if (typeof o.opts[k] === typeof S.opts[k]) (S.opts as Record<string, unknown>)[k] = o.opts[k];
    if (Array.isArray(o.hidden)) S.hiddenKinds = new Set(o.hidden.filter((k: string) => k in KINDS));
    for (const id of ["steps", "period", "cap"] as const) if (CHOICES[id].includes(o[id])) G[id].value = o[id];
    if (o.mode === "all" || o.mode === "start") setMode(o.mode);
  } catch (e) { /* 既定のまま */ }
}
/** 上の欄の選び方（段数・期間・上限）を変えたら控える。段数は、図が出ていればすぐ描き直す。 */
export function setChoice(id: ChoiceId, value: string): void {
  G[id].value = value;
  saveOpts();
  if (id === "steps") void changeSteps(value);
}
async function changeSteps(value: string): Promise<void> {
  try {
    const changed = await retrace();
    if (changed === null) return;
    S.autoFit = true;
    if (!changed) status(`段数 ${value}: 図の点は変わらず`);
  } catch (e) {
    status(`つながりの取得に失敗: ${(e as Error).message}`, "bad");
  }
}
// 部品に入った直後（dragover の前）に離しても drop が来るように、dragenter も受ける
document.addEventListener("dragenter", (e) => { e.preventDefault(); });
document.addEventListener("dragover", (e) => { e.preventDefault(); document.body.classList.add("dragging"); });
document.addEventListener("dragleave", (e) => { if (!e.relatedTarget) document.body.classList.remove("dragging"); });
document.addEventListener("drop", async (e) => {
  e.preventDefault();
  document.body.classList.remove("dragging");
  await openConfigFile(e.dataTransfer!.files[0]);
});
/** 画面を動かし始める（すべてのモジュールを読み終えてから呼ぶ） */
export function start(): void {
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", readColors);
  readColors();
  loadOpts();
  renderLegend();
  requestAnimationFrame(loop);
}
