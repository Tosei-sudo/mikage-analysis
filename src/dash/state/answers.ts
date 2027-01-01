// 読んだデータの置き場（ページの中の SQLite）と、データのパネルの答え（期間・選択・範囲で絞る）。
import { batch, computed, signal } from "@preact/signals-react";
import { type DayRange, type Want, contains, covered } from "../../sql/narrow";
import * as sql from "../../ui/sql/state";
import * as script from "../script";
import { DataStore } from "../data";
import { directWant, ignoresPeriod, wantOf } from "../need";
import { type Selection, condsFor, dimsOf, matching, nearestLinked, tuplesOf } from "../link";
import { parameters, referenced } from "../../sql/text";
import { dateNames } from "../../sql/dates";
import { type DataDef, type Layout, type Panel, KIND_LABEL, compareOf, ofPanel, withLayers } from "../model";
import { crossDims } from "../cross";
import { asOf } from "../../sql/engine";
import { asksClock } from "../clock-links";
import { clockAt, goLive } from "../page-clock";
import { rangeOf } from "../selector";
import { periodRange, periodWhere } from "../period";
import { type Metric, expandMetrics, metricsFor } from "../metrics";
import { drillSql } from "../drill";
import { compareRange, shiftOf } from "../compare";
import { aoiReady, aoiVersion, usesAoi } from "../../sql/aoi";
import { type PanelResult, type DataResult, layout, values, results, dataResults, selections, aoiSet, aoi, period, drills } from "./core";

// ---- 置き場 --------------------------------------------------------------------------------------------

/** データの置き場（開いているダッシュボードの分だけ）。 */
export let store = new DataStore();
export const dataStore = () => store;

// ---- パネルの問い --------------------------------------------------------------------------------------

/**
 * パネルの問い（実行するもの）: ドリルダウン中はたどった段の集計に、指標(名前) は登録した式に（第 4 弾）。
 * 指標がなければ MetricError。
 */
export function panelText(p: Panel): string {
  const path = drills.peek()[p.id];
  const text = path?.length && p.data && p.build && p.drill ? drillSql(p.kind, p.data, p.build, p.drill, path) : p.text;
  return p.lang === "sql" ? expandMetrics(text, metricsFor(layout.peek().metrics ?? [], p.data)) : text;
}

/** パネルの問い（実行するもの）が test に合うか。消した指標を使う問いは、答えも出ないので合わない（ほかのパネルの問い直しを止めない）。 */
export function panelAsks(p: Panel, test: (text: string) => boolean): boolean {
  try {
    return test(panelText(p));
  } catch {
    return false;
  }
}

/** パネルの計算の「今」（ページの時刻に連動していて、今に追従でないとき。ほかは null: 実際の時刻）。 */
export const clockOf = (p: Panel): number | null => (asksClock(p) ? clockAt() : null);

// ---- データの範囲と、パネルの答え ----------------------------------------------------------------------

/** データのパネルの全体の答え（絞る前。データを入れ直す・パネルを変えるまで覚える）。 */
export const full = new Map<string, { sig: string; answer: sql.Answer }>();
export let dataEpoch = 0;

/** 範囲を決めて読んだデータの、最後に読んだときの範囲（同じ範囲を続けて読み直さない）。 */
export const loads = new Map<string, Want>();
/** 「すべて読む」を押したデータ・パネル（開いている間だけ）。 */
export const wholeData = new Set<string>();
export const wholePanels = new Set<string>();
/** データを読んだときの表の更新日時の組（データの名前 → 組）。 */
export const stamps = new Map<string, string>();
/** 地図を動かし終えて問い直すまでの待ち（load.ts の moveAoi が入れ、データを入れ直すと取り消す）。 */
export let aoiTimer = 0;
export const setAoiTimer = (id: number): void => { aoiTimer = id; };

export function resetData(): void {
  dataEpoch++;
  store.close();
  store = new DataStore();
  full.clear();
  loads.clear();
  wholeData.clear();
  wholePanels.clear();
  window.clearTimeout(aoiTimer);
  batch(() => {
    dataResults.value = {};
    selections.value = [];
    aoiSet.value = null;
    goLive();
  });
}

export function setData(name: string, r: DataResult | null): void {
  const next = { ...dataResults.peek() };
  if (r) next[name] = r;
  else delete next[name];
  dataResults.value = next;
}

/** 画像カタログを読むデータか（SPARQL は種類の名前で読むので、読むとみなす）。 */
const readsCatalog = (d: DataDef) => d.lang === "sparql" || referenced(d.text, sql.tables.peek().filter((t) => t.kind === "TBL_IMAGE_CATALOG").map((t) => t.name)).length > 0;

/** 画像カタログを読むデータと、日時の列を決めた SQL のデータに今要る範囲（ほかのデータは null: すべて読む）。 */
export function wantFor(d: DataDef, l: Layout = layout.peek(), span: string = period.peek(), sels: Selection[] = selections.peek()): Want | null {
  if (!readsCatalog(d) && !(d.lang === "sql" && d.time && d.time !== "-")) return null;
  const time = timeColumnOf(d.name);
  const picks = sels.flatMap((x): DayRange[] => {
    const s = x.data === d.name && x.pick ? l.panels.find((p) => p.id === x.panel)?.selector : null;
    return s?.mode === "date" && s.column === time ? [rangeOf(s, x.pick!)] : [];
  });
  const more = Object.values(extraDays.value).flatMap((x) => (x.data === d.name ? x.ranges : []));
  return wantOf(d.name, l, span, { picks, more, whole: wholeData.has(d.name) });
}

/** 期間のほかに見ている日の範囲（増減の要因の窓・パネルが比べる期間。名前はその窓・パネル）。 */
export const extraDays = signal<Record<string, { data: string; ranges: DayRange[] }>>({});

/** 期間を広げた・パネルを足したなどで、読んだ範囲では足りなくなったデータ。 */
export function lacking(): string[] {
  return layout.peek().data.filter((d) => {
    const had = loads.get(d.name);
    const r = dataResults.peek()[d.name];
    if (!had || !r || r.state === "running") return false;
    const want = wantFor(d);
    // 期間の列を「自動」「なし」に変えた: 範囲で絞って読んだなら、すべてを読み直す
    if (!want) return Boolean(r.span);
    if (JSON.stringify(had) === JSON.stringify(want)) return false;
    return r.state !== "done" || !covered(r.span, had, want);
  }).map((d) => d.name);
}

/** 画像カタログの直近だけを読んだもの（上の欄に「直近 90 日」と「すべて読む」を出す。期間の中がすべて読めていれば出さない）。 */
export const recentOnly = computed((): { name: string; panel?: string; label: string }[] => {
  const l = layout.value;
  const all = results.value;
  const data = l.data.flatMap((d) => {
    const r = dataResults.value[d.name];
    if (r?.state !== "done" || !r.span?.recent) return [];
    const want = wantFor(d, l, period.value, selections.value);
    return want?.exact && r.span.by === r.span.timeBy && contains(r.span.ranges, want.exact) ? [] : [{ name: d.name, label: r.span.recent }];
  });
  // 上・横に出した条件のパネル（中に書くところがない）
  const side = l.panels.flatMap((p) => {
    const label = p.dock && !p.data ? all[p.id]?.answer?.span?.recent : "";
    return label ? [{ name: p.title || KIND_LABEL[p.kind], panel: p.id, label }] : [];
  });
  return [...data, ...side];
});

/** 試しに実行（画像カタログに条件がなければ直近だけ。何行か・どこまで読んだかの言葉は triedText）。 */
export const tryQuery = (lang: "sql" | "sparql", text: string, shape = false): Promise<sql.Answer> => sql.query(lang, text, values.peek(), { force: true, shape, want: directWant() });
export const spanNote = (a: Pick<sql.Answer, "span">): string => (a.span?.recent ? `（画像は${a.span.recent}）` : "");

/** データを使うパネルを「実行中」に（答えは残したまま）。 */
export function markRunning(names: string[]): void {
  const set = new Set(names);
  const next = { ...results.peek() };
  for (const p of withLayers(layout.peek().panels)) if (p.data && set.has(p.data)) next[p.id] = { ...next[p.id], state: "running" };
  results.value = next;
}

/** データ n の列（つなぐ列の分類のつなぎ方を決める）。 */
const columnsOf = (n: string): string[] => store.columns(n);

/** データ n の期間で絞る日時の列（決めた列か見当。ないときは ""）。 */
export function timeColumnOf(n: string): string {
  const d = layout.peek().data.find((x) => x.name === n);
  const column = d?.time === "-" ? "" : d?.time || store.timeColumn(n);
  return column && store.columns(n).includes(column) ? column : "";
}

/** データ n を期間 v（既定は今の期間）で絞る条件（期間の切り替えを出していて、日時の列があるとき）。 */
export function periodConds(n: string, v: string = period.peek()): string[] {
  if (!v || v === "all") return [];
  const column = timeColumnOf(n);
  const where = column ? periodWhere(column, v) : "";
  return where ? [where] : [];
}

/** パネルを期間で絞る条件（目標・見通しのパネルは期間の始めから見るので絞らない）。 */
const noPeriod = (_n: string): string[] => [];
// 動静表・個体のカードも期間で絞らずに読む（期間の前の記録で消失・不在を決める。ますとカードは期間の中だけ）。
// カレンダーも絞らない（月を出しているのに「7 日」で欠けないように。見ている期間で上の欄の期間を決める側）
const periodFor = (p: Panel) => (ignoresPeriod(p) ? noPeriod : (n: string) => periodOf(n));
const periodOf = (n: string, v?: string) => periodConds(n, v);

/** データをそのまま出す問い（SELECT * FROM データ。列で並べるだけのものも）。 */
const NAME = String.raw`(?:"[^"]+"|[^\s"(),;]+)`;
const WHOLE = new RegExp(String.raw`^\s*SELECT\s+\*\s+FROM\s+${NAME}(?:\s+ORDER\s+BY\s+${NAME}(?:\s+(?:ASC|DESC))?)?\s*$`, "i");
/** データのパネルの全体の答え（期間の中の全部。覚えていればそれ）。 */
function fullAnswer(p: Panel, vals: Record<string, string>): sql.Answer {
  const periodConds = periodFor(p);
  const span = JSON.stringify(store.names().map((n) => periodConds(n)));
  const text = panelText(p);
  const sig = `${store.version}|${text}|${JSON.stringify(vals)}|${span}|${usesAoi(text) ? aoiVersion() : ""}|${clockOf(p) ?? ""}`;
  const had = full.get(p.id);
  if (had?.sig === sig) return had.answer;
  // データをそのまま出すパネル（AI 結果・地図など）が並ぶとき、同じ行をパネルの数だけ持たない（時刻で変わる式のない問いだけ）
  const same = WHOLE.test(text) ? [...full.values()].find((x) => x.sig === sig)?.answer : undefined;
  const t = same ?? store.run(text, vals, periodConds);
  const answer = { ...t, at: Date.now() };
  full.set(p.id, { sig, answer });
  return answer;
}

/** 印を付ける行（除いた選択は、除かずに残った行）。 */
function marksOf(a: sql.Answer, own: Selection | undefined): Set<number> {
  if (!own) return new Set();
  const hit = matching(a.columns, a.rows, own.dims, own.tuples);
  if (!own.not) return hit;
  const out = new Set<number>();
  a.rows.forEach((_r, i) => { if (!hit.has(i)) out.add(i); });
  return out;
}

/** パネル p のデータを絞る条件: ほかのパネルの選択（except のパネルのものは除く）と、範囲（地図の見えている範囲・条件「地域」の「位置」）。 */
export function pickedConds(p: Panel, except: string | null, base: (n: string) => string[]): (n: string) => string[] {
  const sels = selections.peek().filter((x) => !x.zone);
  const zones = selections.peek().filter((x) => x.zone && x.panel !== except).map((x) => x.panel);
  const links = layout.peek().links;
  const table = (n: string) => store.table(n);
  const conds = (n: string, from: Selection[], always: (n: string) => string[]) => condsFor(n, from, links, except, table, new Set([n]), always, columnsOf);
  // 範囲を決めている地図とそのレイヤーは、範囲では絞らない（動かした先の記録も見えるように）
  const a = aoi.peek();
  const seen = a && !ofPanel(p.id, a.panel);
  if (!seen && !zones.length) return (n) => conds(n, sels, base);
  const own = (n: string) => [...(seen ? [store.aoiCond(n)] : []), ...zones.map((z) => store.zoneCond(n, z))].filter(Boolean);
  return (n) => {
    // つないだ相手の選択は、相手の範囲の中の記録で
    const out = conds(n, sels, (x) => [...base(x), ...own(x)]);
    if (own(n).length) return [...out, ...own(n)];
    // 位置のないデータ: つなぐ列で一番近い、位置のあるデータの範囲の中の記録につながるもの
    const near = nearestLinked(n, links, (x) => store.has(x) && own(x).length > 0);
    return near ? [...out, ...conds(n, [{ panel: "", data: near, dims: [], tuples: [], where: own(near).join(" AND "), label: "" }], base)] : out;
  };
}

/** 「絞り込む」のパネル p の値を絞っている条件（期間のほか。増減の要因が、パネルの値と同じ記録を数える）。 */
export function linkConds(p: Panel): (n: string) => string[] {
  if (p.link !== "filter") return () => [];
  const within = selections.peek().find((x) => x.panel === p.id)?.within;
  const conds = pickedConds(p, p.id, periodFor(p));
  return (n) => [...conds(n), ...(within && n === p.data ? [within] : [])];
}

/** データのパネルの今の答え（ほかの選択で絞る・強調する）。 */
export const linkedResult = (p: Panel): PanelResult => asOf(clockOf(p), () => linkedNow(p));
function linkedNow(p: Panel): PanelResult {
  const d = layout.peek().data.find((x) => x.name === p.data);
  if (!d) return { state: "error", error: `データ「${p.data}」なし（「データ…」で追加）` };
  const dr = dataResults.peek()[p.data];
  if (!dr || dr.state === "running") return { ...results.peek()[p.id], state: "running" };
  if (dr.state !== "done") return { state: "error", error: `データ「${p.data}」: ${dr.error ?? "読み込みに失敗"}` };
  const vals = Object.fromEntries(parameters(p.text).map((n) => [n, values.peek()[n] ?? ""]));
  try {
    const all = fullAnswer(p, vals);
    const dims = p.kind === "cross" && p.cross ? crossDims(p.cross) : dimsOf(all.columns, store.columns(p.data), d.key);
    const own = selections.peek().find((x) => x.panel === p.id);
    const text = panelText(p);
    // このパネルの問いが読むデータだけ（読まないデータの条件まで数えると、つながりのないパネルにも「絞り込み中」が付く）
    const names = referenced(text, store.names());
    const ownMarks = (a: sql.Answer) => marksOf(a, own);
    const periodConds = periodFor(p);
    // 選択と地図の範囲の条件（期間はいつもの条件として前に。全体 = 期間の中の全部）
    const picked = (except: string | null) => pickedConds(p, except, periodConds);
    const withPeriod = (c: (n: string) => string[]) => (n: string) => [...periodConds(n), ...c(n)];
    // 前の期間と比べる（同じ絞り込みで、期間だけずらして）
    const prevOf = (c: (n: string) => string[]): PanelResult["prev"] => {
      const how = compareOf(p);
      if (!how) return undefined;
      const span = period.peek();
      const range = periodRange(span);
      const back = span && span !== "all" ? compareRange(range, how) : null;
      const shift = back ? shiftOf(range, how) : null;
      if (!back || !shift) return { how, why: "比較には期間の選択が必要（上の欄の期間）" };
      const v = `${back[0]}~${back[1]}`;
      const t = store.run(text, vals, (n) => [...periodOf(n, v), ...c(n)]);
      return { how, range: back, shift, answer: { ...t, at: Date.now() } };
    };
    const none = () => [] as string[];
    if (p.link === "filter") {
      // 分類のツリーの「組織」は、そのパネル自身の件数も絞る
      const self = own?.within;
      const conds = self ? (n: string) => [...picked(p.id)(n), ...(n === p.data ? [self] : [])] : picked(p.id);
      if (!names.some((n) => conds(n).length)) return { state: "done", answer: all, dims, marked: ownMarks(all), prev: prevOf(none) };
      const t = store.run(text, vals, withPeriod(conds));
      const answer = { ...t, at: Date.now() };
      return { state: "done", answer, base: all, dims, marked: ownMarks(answer), prev: prevOf(conds) };
    }
    if (p.link === "highlight") {
      const conds = picked(null);
      if (!names.some((n) => conds(n).length)) return { state: "done", answer: all, dims, marked: new Set(), prev: prevOf(none) };
      if (!dims.length) return { state: "done", answer: all, dims, marked: new Set(), prev: prevOf(none) };
      const t = store.run(text, vals, withPeriod(conds));
      return { state: "done", answer: all, dims, marked: matching(all.columns, all.rows, dims, tuplesOf(t.columns, t.rows, t.rows.map((_r, i) => i), dims)), prev: prevOf(none) };
    }
    return { state: "done", answer: all, dims, marked: ownMarks(all), prev: prevOf(none) };
  } catch (e) {
    return { state: "error", error: (e as Error).message };
  }
}

// ---- データの中を見る・試しに問う ----------------------------------------------------------------------

/** データの列（読めていれば）。 */
export const dataColumns = (name: string) => store.columns(name);
/** 問いに出てくる表・データの日時の列か（日時の列どうしの引き算の注意に）。 */
export function isDateFor(text: string): (name: string) => boolean {
  const names = sql.dateColumnsIn(text);
  for (const n of referenced(text, store.names())) for (const [c, k] of Object.entries(store.kinds(n))) if (k === "date") names.push(c);
  return dateNames(names);
}

/** データの列の種類（数・日時・文字。読めていれば）。 */
export const dataKinds = (name: string) => store.kinds(name);
/** データの列の文字の値（多い順。入力の候補に）。 */
export const dataValues = (name: string, column: string) => store.values(name, column);
/** データの数の列の最小・最大（幅の見当）。 */
export const dataRange = (name: string, column: string) => store.range(name, column);

/** データのパネルを試しに問う（編集の窓。ページの中の SQLite で）。 */
export function tryLocal(text: string): sql.Answer {
  const vals = Object.fromEntries(parameters(text).map((n) => [n, values.peek()[n] ?? ""]));
  return { ...store.run(text, vals), at: Date.now() };
}
/** 同じく、人が書いた問い（IN_AOI の関心地域を読んでから）。 */
export async function tryHere(text: string): Promise<sql.Answer> {
  await aoiReady(text, values.peek());
  return tryLocal(text);
}

/** 画面にないパネルを試しに問う（合わせて保存の窓で、それぞれのものを見せる。データは今読んであるもの。読み込みが多ければ投げる）。 */
export async function tryPanel(p: Panel, metrics: Metric[] = []): Promise<sql.Answer> {
  const text = p.lang === "sql" ? expandMetrics(p.text, metricsFor(metrics, p.data)) : p.text;
  const a = p.data ? await tryHere(text) : await sql.query(p.lang, text, values.peek(), { want: directWant() });
  const t = p.script.trim() ? await script.transform(p.script, a.columns, a.rows).catch(() => null) : null;
  return t ? { ...a, ...t, cut: a.cut || t.cut } : a;
}
