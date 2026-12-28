// パネルの編集の窓: 種類・元のデータ・作り方を変えたときの決め方と、「反映」する形（DOM なし）。
import { dateMinus } from "../sql/dates";
import type { NoteChart } from "../notes/note";
import type * as sql from "../ui/sql/state";
import { newCalendar } from "./calendar";
import { choosesTime, clockable } from "./clock-links";
import { crossFromBuild } from "./CrossFields";
import { crossOf, newCross } from "./cross";
import type { ColumnKind } from "./data";
import { FACET_KINDS } from "./facet";
import { newGoal } from "./forecast";
import { INPUT_PARTS } from "./inputs";
import {
  COMPARED, DEFAULT_SIZE, EMPTY_KINDS, LAYERED, MIKAGE_VIEWS, OBS_KINDS, RECORDS, RULED, binOf, buildChart, buildKinds, builtPanel, defaultLink, isTreeMode, measureName, newGauge, newList,
  newSelector, selectorSql, type BuildSpec, type Panel, type PanelKind,
} from "./model";
import * as st from "./state";
import { treeSelector } from "./trees";
import { VIEW_PARTS } from "./views";

/** 編集中のパネルと、窓の欄が使う値（描くたびに作る）。 */
export interface PanelDraft {
  p: Panel;
  set: (patch: Partial<Panel>) => void;
  /** 項目と値（SQL で書くとき・選べない種類は null）。 */
  b: BuildSpec | null;
  setBuild: (patch: Partial<BuildSpec>) => void;
  chart: NoteChart;
  /** 開いたとき・「試しに実行」の答えと、その列。 */
  answer: sql.Answer | null;
  columns: string[];
  /** 元のデータの列と種類。 */
  dcols: string[];
  dkinds: Record<string, ColumnKind>;
}

export const EMPTY_BUILD: BuildSpec = { group: "", time: "", measure: "count", of: "", split: "" };
const PLAIN_CHART: NoteChart = { kind: "bar", x: "", ys: [], color: "" };
/** グラフの決め方（まだなければ棒）。 */
export const chartOf = (p: Panel): NoteChart => p.chart ?? PLAIN_CHART;

/** 項目と値を選んで作れる種類（文字・条件は SQL か決め方から）。 */
export const buildable = (kind: PanelKind) => kind !== "text" && kind !== "selector" && kind !== "cross" && !MIKAGE_VIEWS.has(kind);
/** 更新の間隔を決められるパネル（問いのあるもの。自分の SPARQL の問いは除く）。 */
export const tickable = (p: Panel) => p.kind !== "text" && p.kind !== "selector" && !(!p.data && p.lang === "sparql");

/** その種類にするなら、今の決め方か新しいもの。ほかの種類なら今のまま（種類を戻したときのため）。 */
const keep = <T,>(on: boolean, now: T, fresh: () => NonNullable<T>): T => (on ? now ?? fresh() : now);

/** 種類を変える。 */
export function kindPatch(p: Panel, kind: PanelKind): Partial<Panel> {
  const [w, h] = DEFAULT_SIZE[kind];
  const toBuild = kind !== "text" && kind !== "selector" && kind !== "cross";
  const freshBuild = () => (p.text.trim() && p.kind !== "cross" ? null : { ...EMPTY_BUILD });
  return {
    kind, link: p.link === defaultLink(p.kind) ? defaultLink(kind) : p.link,
    number: keep(kind === "number", p.number, () => ({ value: "", reference: "", unit: "" })),
    gauge: keep(kind === "gauge", p.gauge, newGauge), list: keep(kind === "list", p.list, newList),
    selector: keep(kind === "selector", p.selector, newSelector), dock: kind === "selector" ? p.dock ?? "" : undefined,
    goal: keep(kind === "goal", p.goal, newGoal),
    obs: keep(OBS_KINDS.has(kind), p.obs, () => ({})),
    input: keep(kind === "input", p.input, () => ({ part: INPUT_PARTS[0].id })),
    view: keep(kind === "view", p.view, () => ({ part: VIEW_PARTS[0]?.id ?? "" })),
    calendar: keep(kind === "calendar", p.calendar, newCalendar),
    cross: keep(kind === "cross", p.cross, () => crossFromBuild(p.build)),
    build: toBuild && p.data ? p.build ?? freshBuild() : null,
    ...(p.text || p.body ? {} : { w, h }),
  };
}

/** 元のデータを変えたときの、条件のパネルの決め方。 */
function selectorPatch(p: Panel, data: string): Partial<Panel> {
  const s = p.selector;
  if (p.kind !== "selector" || !s) return {};
  if (!isTreeMode(s.mode)) return !data && !s.param ? { selector: { ...s, param: "値" } } : {};
  // 分類のツリー・衛星: 新しいデータの列で見当を付け直す
  return data ? { selector: { ...treeSelector(s.mode, st.dataColumns(data), { column: s.column }, st.timeColumnOf(data)), look: s.look, all: s.all, ...(s.group ? { group: s.group } : {}) } } : {};
}

/** 元のデータを変える（"" は自分の問い）。 */
export const dataPatch = (p: Panel, data: string): Partial<Panel> => ({
  data, build: data && buildable(p.kind) ? p.build ?? { ...EMPTY_BUILD } : null, text: data && !p.build ? "" : p.text, lang: data ? "sql" : p.lang,
  ...selectorPatch(p, data),
});

/** 作り方を変える（SQL で書くなら、項目と値から作った問いから始める）。 */
export const howPatch = (p: Panel, build: boolean): Partial<Panel> => (build ? { build: { ...EMPTY_BUILD } } : { build: null, text: p.build ? builtPanel(p).text : p.text });

/** 項目と値の決め方を変える。まとめ方を変えたら、合う形に（日・時ごとは折れ線、月・年ごとは棒）。 */
export function buildPatch(p: Panel, b: BuildSpec | null, patch: Partial<BuildSpec>): Partial<Panel> {
  const next = { ...(b ?? EMPTY_BUILD), ...patch };
  if (p.kind !== "chart" || binOf(next) === binOf(b)) return { build: next, chart: p.chart };
  const was = chartOf(p);
  const same = buildKinds(next).includes(was.kind) && !(b && was.kind === buildKinds(b)[0]);
  return { build: next, chart: buildChart(next, same ? was : { ...was, kind: buildKinds(next)[0] }) };
}

/** 色のルールの列: 今の答えの列（まだなら、データから作るときの答えの列の見当）。 */
export function ruleColumns(p: Panel, b: BuildSpec | null, columns: string[], dataColumns: string[]): string[] {
  if (columns.length || !p.data || !b) return columns;
  if (RECORDS.has(p.kind) || (p.kind === "table" && !b.group)) return dataColumns;
  return [b.group, p.kind === "chart" ? b.split : "", measureName(b)].filter(Boolean);
}

/** 問いの中の、日時の列どうしの引き算（SQL だけ）。 */
export const minusOf = (p: Panel, b: BuildSpec | null) => ((p.data || p.lang === "sql") && p.text.trim() && !b ? dateMinus(p.text, st.isDateFor(p.text)) : []);

// ---- 反映する形 ------------------------------------------------------------------------------------

const SELECTOR_TITLES: Record<string, string> = { taxonomy: "分類", satellite: "衛星", area: "地域", team: "チーム・人", event: "イベント" };

/** 種類ごとの形（データから項目・値を選んだときは SQL・グラフ・数値の列をここで作る）。b: 項目と値（選べる種類のとき）。 */
function shaped(p: Panel, b: BuildSpec | null): Panel {
  if (p.kind === "selector") {
    const s = p.selector ?? newSelector();
    return {
      ...p, build: null, pick: null, ...(p.data ? { lang: "sql" as const, text: selectorSql(p.data, s, st.dataStore().columns(p.data)) } : {}),
      title: p.title.trim() ? p.title : SELECTOR_TITLES[s.mode] ?? s.column,
    };
  }
  if (!p.data) return { ...p, data: "", build: null };
  const base = { ...p, lang: "sql" as const, pick: null };
  if (p.kind === "cross") return builtPanel({ ...base, cross: crossOf(p.cross) });
  return b ? builtPanel({ ...base, build: b }) : { ...base, build: null };
}

/** 値があるときだけ、その鍵を持つ。 */
const only = <K extends keyof Panel>(key: K, on: unknown, value: Panel[K]): Partial<Panel> => (on ? { [key]: value } : {});

/** 決め方のうち、その種類で使うもの（目標・観測記録・押したとき・前の期間・カレンダー・クロス集計表・分けて並べる）。 */
function kindParts(p: Panel): { before: Partial<Panel>; after: Partial<Panel> } {
  const grouped = p.kind === "chart" || p.kind === "table";
  const levels = (p.drill?.levels ?? []).filter((l) => l.column);
  const plain = !p.build?.spatial && !p.build?.records;
  return {
    before: {
      ...only("goal", p.kind === "goal", p.goal ?? newGoal()),
      ...only("obs", OBS_KINDS.has(p.kind), p.obs ?? {}),
      ...only("drill", levels.length && grouped && p.data && p.build && !p.build.spatial, { levels }),
      ...only("through", p.through && grouped, p.through),
      ...only("compare", p.compare && COMPARED.has(p.kind) && p.data, p.compare),
    },
    after: {
      ...only("calendar", p.kind === "calendar", p.calendar ?? newCalendar()),
      ...only("cross", p.kind === "cross", p.cross ?? newCross()),
      ...only("facet", p.facet && p.kind === "chart" && (!p.chart || FACET_KINDS.has(p.chart.kind)) && plain, p.facet),
    },
  };
}

/** 空の説明・行がないときの文字・重ねる先を落とす（条件のパネルは重ねない）。 */
function tidy(p: Panel): Panel {
  const { note, empty, stack, rules, goal: _g, drill: _d, through: _t, compare: _c, tick, clock, clockFrom, layers, obs: _o, calendar: _l, cross: _x, facet: _f, ...rest } = p;
  // 問いのないレイヤーは落とす
  const usedLayers = (layers ?? []).filter((l) => l.data || l.text.trim());
  const kept = (rules ?? []).filter((r) => r.column && (r.color || r.background));
  const { before, after } = kindParts(p);
  return {
    ...rest,
    ...before,
    ...only("note", note?.trim(), note),
    ...only("empty", empty?.trim() && EMPTY_KINDS.has(p.kind), empty),
    ...only("stack", stack && p.kind !== "selector", stack),
    ...only("rules", kept.length && RULED.has(p.kind), kept),
    ...only("tick", tick && tickable(p), tick),
    ...only("clock", clock !== undefined && clockable(p), clock),
    ...only("clockFrom", clockFrom && choosesTime(p), clockFrom),
    ...only("layers", usedLayers.length && LAYERED.has(p.kind), usedLayers.map((l) => (l.lang === "sparql" && !l.data ? { ...l, tick: undefined } : l))),
    ...after,
  };
}

/** 「反映」する形。 */
export const finished = (p: Panel, b: BuildSpec | null): Panel => tidy(shaped(p, b));
