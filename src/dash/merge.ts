// 同時に編集したダッシュボードを合わせる決まり（2026-12-23 tsudo の選択「全部作る」。DOM なし、単体テストが読む）。
// 元（編集を始めた版）・自分・相手（先に保存した版）の 3 つを、パネルごと・設定ごとに比べる。
//
// - 片方だけが変えたところは、変えたほうを残す。同じパネルでも、置き方（位置・大きさ・タブ）と中身は別に見る。
// - 両方が動かしたパネルは、自分の位置に（重なれば下へずらす）。上にパネルを足すだけで下のパネルも動くので、選ばせない。
// - 同じパネルの中身・同じ設定を両方が変えたとき、片方が消してもう片方が中身を変えたときは、どちらを残すかを人が選ぶ（Clash）。
// - 残るパネルが使うデータ・指標は、片方が消していても残す（パネルが読めなくならないように）。
//
// 保存の流れは together.ts、窓は MergeDialog.tsx。
import { type Cap, capName } from "../core/limit";
import { referenced } from "../sql/text";
import { CHART_KINDS } from "../ui/sql/chart-model";
import { type AlertRule, ALERT_LEVELS, MAX_ALERTS } from "./alerts";
import { type Metric, MAX_METRICS, metricRefs } from "./metrics";
import {
  type Bookmark, type DataDef, type Layout, type Panel, type Param, DASH_USES, HEIGHT_MODES, KIND_LABEL, MAX_BOOKMARKS, MAX_DATA, MAX_PANELS, MAX_WEB_MAPS, THEMES, layoutValue, paramsOf, withLayers,
} from "./model";
import { periodLabel } from "./period";
import { type Version, NO_CHANGES, PLACE, bodyWords, describeChanges, even, labelIn, nameOf, same } from "./revisions";
import type { WebMapRef } from "./webmap";

export type Side = "mine" | "theirs";

/** どちらかを選ぶところ。値の undefined は「ない」（消した）。 */
export interface Clash {
  key: string;
  /** 題名など（item）・設定（set）・名前のあるものの並び。 */
  at: "item" | "set" | keyof typeof LISTS;
  id: string;
  /** 「グラフ「種類ごとの件数」」。 */
  name: string;
  mine: unknown;
  theirs: unknown;
  /** それぞれが何をしたか（「見せ方を変更」「削除」「追加」）。 */
  did: Record<Side, string>;
}

export interface Merged {
  /** 合わせたもの（選ぶところは自分のもの。まだそろえていない: decide で仕上げる）。 */
  raw: Version;
  clashes: Clash[];
  /** 両方を残す変更の文。 */
  kept: Record<Side, string[]>;
  /** 両方が動かしたパネル（自分の位置に）。 */
  moved: string[];
  /** 両方が変えた共通の条件のはじめの値（自分の値に。保存のときの値がはじめの値になるだけなので、選ばせない）。 */
  own: string[];
  /** 消していても、使うパネルが残れば戻すもの。 */
  spare: { data: DataDef[]; metrics: Metric[]; links: Layout["links"] };
}

/** 仕上げた版と、上限を超えた理由（"" は保存できる）・消さずに残したものの文。 */
export interface Decided { version: Version; over: string; notes: string[] }

// ---- 名前のあるものの並び ------------------------------------------------------------------------------

interface ListOf<T> { id: (x: T) => string; name: (x: T, panels: Panel[]) => string; words: (x: T) => string }
const list = <T>(x: ListOf<T>) => x as unknown as ListOf<unknown>;
/** パネルの見せ方の言葉（「横棒グラフ・値の大きい順」）。 */
const SORTED: Record<string, string> = { value: "・値の大きい順", valueAsc: "・値の小さい順", name: "・名前の順", data: "・データの順" };
function panelWords(p: Panel): string {
  if (p.kind !== "chart" || !p.chart) return KIND_LABEL[p.kind];
  const { kind, opts } = p.chart;
  return `${kind === "bar" && opts?.orient ? (opts.orient === "h" ? "横" : "縦") : ""}${CHART_KINDS.find(([k]) => k === kind)?.[1] ?? ""}${KIND_LABEL.chart}${SORTED[opts?.sort ?? ""] ?? ""}`;
}
const LISTS = {
  panels: list<Panel>({ id: (p) => p.id, name: nameOf, words: panelWords }),
  data: list<DataDef>({ id: (d) => d.name, name: (d) => `データ「${d.name}」`, words: (d) => d.text }),
  metrics: list<Metric>({ id: (m) => m.name, name: (m) => `指標「${m.name}」`, words: (m) => m.expr }),
  bookmarks: list<Bookmark>({ id: (b) => b.name, name: (b) => `条件の組「${b.name}」`, words: (b) => [...(b.period ? [periodLabel(b.period)] : []), ...Object.entries(b.values).map(([k, v]) => `${k}: ${v}`), ...b.sels.flatMap((x) => (x.label ? [x.label] : []))].join("・") || "条件なし" }),
  params: list<Param>({ id: (x) => x.name, name: (x) => `共通の条件「${x.name}」の初期値`, words: (x) => x.value || "（空）" }),
  alerts: list<AlertRule>({ id: (a) => a.id, name: (a, panels) => { const p = panels.find((x) => x.id === a.panel); return `${p ? `${nameOf(p)}の` : ""}通知`; }, words: (a) => `${a.op} ${a.value}・${labelIn(ALERT_LEVELS, a.level)}${a.text ? `「${a.text}」` : ""}` }),
  webMaps: list<WebMapRef>({ id: (m) => m.url.toLowerCase(), name: (m) => `Web マップ「${m.title}」`, words: (m) => m.title }),
};
type ListKey = keyof typeof LISTS;
const LIST_KEYS = Object.keys(LISTS) as ListKey[];

/** 1 つずつの設定の言葉（ここにないものは「設定」）。 */
const SETTINGS: Record<string, [string, ((v: never) => string)?]> = {
  period: ["期間の初期値", (v: string) => periodLabel(v)],
  refresh: ["自動更新", (v: number) => (v ? `${v} 分ごと` : "なし")],
  height: ["高さ", (v: string) => labelIn(HEIGHT_MODES, v)],
  theme: ["明るさ", (v: string) => labelIn(THEMES, v)],
  use: ["使い方", (v: string) => labelIn(DASH_USES, v)],
  splash: ["開いたときの案内", (v: string) => v],
  level: ["機密区分", (v: string) => v], cap: ["表示の上限", (v: Cap) => capName(v)],
  size: ["画面の大きさ"], look: ["画面全体の見た目"], timebar: ["期間の再生"], clockBar: ["ページの時刻の欄", (v: boolean) => (v ? "表示" : "非表示")], sky: ["天気アイコンの段"],
};
/** 中の 1 つずつを別の設定とみるもの（横幅と段の高さ、背景と文字の大きさ）。 */
const PARTS = new Set(["size", "look"]);
const ITEM: Record<string, string> = { title: "題名", description: "説明", shared: "一覧に表示する相手" };

/** 選ぶところの、それぞれの中身の言葉（"" は言葉にしにくいもの）。 */
export function clashWords(c: Clash, side: Side): string {
  const v = c[side];
  if (c.at === "item") return c.id === "shared" ? (v ? "全員の一覧に表示" : "自分のみ") : String(v ?? "") || "（なし）";
  if (v === undefined) return c.at === "set" ? "標準" : c.did[side] || "なし";
  if (c.at === "set") return SETTINGS[c.id]?.[1]?.(v as never) ?? "";
  return LISTS[c.at].words(v);
}

/** 選ぶところの理由（「両方で見せ方を変更」「自分は削除、相手は問いを変更」）。 */
export const clashWhy = (c: Clash): string => (c.did.mine === c.did.theirs ? `両方で${c.did.mine}` : `自分は${c.did.mine}、相手は${c.did.theirs}`);

// ---- 合わせる ----------------------------------------------------------------------------------------

type Three<T> = { b?: T; m?: T; t?: T };
/** 片方だけが変えた・同じに変えたなら、その値（決まらなければ null）。 */
const settled = <T>({ b, m, t }: Three<T>): { value: T | undefined } | null => (same(m, b) ? { value: t } : same(t, b) || same(m, t) ? { value: m } : null);
const act = (b: unknown, v: unknown, words = ""): string => (v === undefined ? "削除" : b === undefined ? "追加" : words ? `${words}を変更` : "変更");

/** 並びの順: 相手が並べ替えていれば相手の、ほかは自分の順に、もう片方だけにあるものを後ろへ。 */
function order(b: string[], m: string[], t: string[]): string[] {
  const both = b.filter((x) => m.includes(x) && t.includes(x));
  const turned = same(m.filter((x) => both.includes(x)), both) && !same(t.filter((x) => both.includes(x)), both);
  return [...new Set(turned ? [...t, ...m] : [...m, ...t])];
}

const placeOf = (p: Panel) => Object.fromEntries(Object.entries(p).filter(([k]) => PLACE.has(k))) as Pick<Panel, "x" | "y" | "w" | "h" | "dock" | "stack">;
const bodyOf = (p: Panel) => Object.fromEntries(Object.entries(p).filter(([k]) => !PLACE.has(k))) as unknown as Panel;

/** 元・自分・相手の 3 つを合わせる。 */
export function mergeVersions(base: Version, mine: Version, theirs: Version): Merged {
  const [B, M, T] = [base, mine, theirs].map((v): Version => ({ title: v.title, description: v.description, shared: v.shared, layout: even(v.layout) }));
  const clashes: Clash[] = [];
  const clash = (c: Omit<Clash, "key">): void => { clashes.push({ key: `${c.at}:${c.id}`, ...c }); };
  const moved = new Map<string, string>();
  /** 片方が消し、もう片方は動かしただけのパネル（消す）。 */
  const gone = new Set<string>();
  const own: string[] = [];

  const item = (k: "title" | "description" | "shared") => {
    const got = settled({ b: B[k], m: M[k], t: T[k] } as Three<unknown>);
    if (!got) clash({ at: "item", id: k, name: ITEM[k], mine: M[k], theirs: T[k], did: { mine: "変更", theirs: "変更" } });
    return got ? got.value : M[k];
  };

  /** 名前のあるもの 1 つ。答えは残す値（選ぶところは自分のもの）。 */
  const one = (at: ListKey, id: string, { b, m, t }: Three<unknown>): unknown => {
    const name = LISTS[at].name(b ?? m ?? t, T.layout.panels);
    if (at !== "panels" || !m || !t) {
      // 片方が消したパネル: もう片方が動かしただけなら消す
      if (at === "panels" && b && (m || t) && same(bodyOf(b as Panel), bodyOf((m ?? t) as Panel))) { gone.add(id); return undefined; }
      const got = settled({ b, m, t });
      // :名前 はパネルの問いから決まる（使わなくなったものは、残すほうの値に）
      if (!got && at === "params") {
        if (m && t) own.push(id);
        return m ?? t;
      }
      const words = (v: unknown) => (at === "panels" && b && v ? bodyWords(b as Panel, v as Panel) : "");
      if (!got) clash({ at, id, name, mine: m, theirs: t, did: { mine: act(b, m, words(m)), theirs: act(b, t, words(t)) } });
      return got ? got.value : m;
    }
    const [p, q, was] = [m as Panel, t as Panel, b as Panel | undefined];
    const spot = settled({ b: was && placeOf(was), m: placeOf(p), t: placeOf(q) });
    if (!spot) moved.set(id, nameOf(p));
    const at0 = spot?.value ?? placeOf(p);
    const body = settled({ b: was && bodyOf(was), m: bodyOf(p), t: bodyOf(q) });
    const [ours, other] = [{ ...bodyOf(p), ...at0 }, { ...bodyOf(q), ...at0 }];
    if (!body) clash({ at, id, name: nameOf(was ?? p), mine: ours, theirs: other, did: { mine: act(was, p, was && bodyWords(was, p)), theirs: act(was, q, was && bodyWords(was, q)) } });
    return body ? { ...body.value!, ...at0 } : ours;
  };

  const [b, m, t] = [B, M, T].map((v) => v.layout as unknown as Record<string, unknown>);
  const out: Record<string, unknown> = {};
  for (const at of LIST_KEYS) {
    const by = [b, m, t].map((l) => new Map(((l[at] ?? []) as unknown[]).map((x) => [LISTS[at].id(x), x])));
    const ids = order(...(by.map((x) => [...x.keys()]) as [string[], string[], string[]]));
    out[at] = ids.map((id) => one(at, id, { b: by[0].get(id), m: by[1].get(id), t: by[2].get(id) })).filter((x) => x !== undefined);
  }
  // つなぐ列: どちらかが足したものを足し、どちらかが外したものを外す
  const has = (l: Layout["links"], x: Layout["links"][number]) => l.some((y) => same(x, y));
  const [lb, lm, lt] = [B, M, T].map((v) => v.layout.links);
  out.links = [...lt.filter((x) => has(lm, x) || !has(lb, x)), ...lm.filter((x) => !has(lt, x) && !has(lb, x))];
  // ほかの設定（あとで足した項目も）
  const [lists, links] = [new Set<string>(LIST_KEYS), "links"];
  for (const k of new Set([b, m, t].flatMap((l) => Object.keys(l)))) {
    if (lists.has(k) || k === links) continue;
    const got = settled({ b: b[k], m: m[k], t: t[k] });
    const parts = got || !PARTS.has(k) ? null : partly(b[k] as object, m[k] as object, t[k] as object);
    if (!got && !(parts && same(parts.mine, parts.theirs))) {
      clash({ at: "set", id: k, name: SETTINGS[k]?.[0] ?? "設定", mine: parts ? parts.mine : m[k], theirs: parts ? parts.theirs : t[k], did: { mine: "変更", theirs: "変更" } });
    }
    const v = got ? got.value : parts ? parts.mine : m[k];
    if (v !== undefined) out[k] = v;
  }
  const raw: Version = { title: item("title") as string, description: item("description") as string, shared: item("shared") as boolean, layout: out as unknown as Layout };

  // 両方を残す変更: 選ぶところを元のままにした版との違い
  const skip = new Set(clashes.filter((c) => c.at === "panels").map((c) => c.id));
  const told = (v: Version, side: Side): string[] => {
    const spots = [...clashes.filter((c) => c.at !== "panels"), ...(side === "theirs" ? own.map((id): Spot => ({ at: "params", id })) : [])];
    const rest = spots.reduce((x, c) => put(x, c, valueIn(B, c)), v);
    return describeChanges(B, rest, { skip, still: new Set([...gone, ...(side === "theirs" ? moved.keys() : [])]) }).filter((x) => x !== NO_CHANGES);
  };
  const spare = <X extends { name: string }>(of: (l: Layout) => X[]): X[] => [...new Map([B, M, T].flatMap((v) => of(v.layout)).map((x) => [x.name, x])).values()];
  return {
    raw, clashes, kept: { mine: told(M, "mine"), theirs: told(T, "theirs") }, moved: [...moved.values()], own,
    spare: { data: spare((l) => l.data), metrics: spare((l) => l.metrics ?? []), links: [...lm, ...lt.filter((x) => !has(lm, x)), ...lb.filter((x) => !has(lm, x) && !has(lt, x))] },
  };
}

/** 中の 1 つずつを合わせる（両方が変えたところは、それぞれのほうを優先したもの）。 */
function partly(b: object = {}, m: object = {}, t: object = {}): Record<Side, object | undefined> {
  const [x, y, z] = [b, m, t] as Record<string, unknown>[];
  const take = (first: Record<string, unknown>): object | undefined => {
    const out = Object.fromEntries([...new Set([...Object.keys(x), ...Object.keys(y), ...Object.keys(z)])].map((k) => {
      const got = settled({ b: x[k], m: y[k], t: z[k] });
      return [k, got ? got.value : first[k]] as const;
    }).filter(([, v]) => v !== undefined));
    return Object.keys(out).length ? out : undefined;
  };
  return { mine: take(y), theirs: take(z) };
}

type Spot = Pick<Clash, "at" | "id">;
/** 版の中の、選ぶところの値。 */
function valueIn(v: Version, c: Spot): unknown {
  if (c.at === "item") return v[c.id as "title"];
  const l = v.layout as unknown as Record<string, unknown>;
  return c.at === "set" ? l[c.id] : ((l[c.at] ?? []) as unknown[]).find((x) => LISTS[c.at as ListKey].id(x) === c.id);
}

/** 版の中の、選ぶところの値を替える（undefined は消す）。 */
function put(v: Version, c: Spot, value: unknown): Version {
  if (c.at === "item") return { ...v, [c.id]: value };
  const l = { ...v.layout } as unknown as Record<string, unknown>;
  if (c.at === "set") l[c.id] = value;
  else {
    const { id } = LISTS[c.at];
    const all = (l[c.at] ?? []) as unknown[];
    l[c.at] = value === undefined ? all.filter((x) => id(x) !== c.id) : all.some((x) => id(x) === c.id) ? all.map((x) => (id(x) === c.id ? value : x)) : [...all, value];
  }
  return { ...v, layout: l as unknown as Layout };
}

// ---- 仕上げる ----------------------------------------------------------------------------------------

/** 選んだとおりに仕上げる（選んでいないところは自分のもの）。 */
export function decide(m: Merged, picks: Record<string, Side> = {}): Decided {
  const v = m.clashes.reduce((x, c) => (picks[c.key] === "theirs" ? put(x, c, c.theirs) : x), m.raw);
  const l = { ...v.layout };
  const notes: string[] = [];
  // 使うものを残す: 指標（指標の中の指標も）→ データ
  const names = (xs: { name: string }[]) => new Set(xs.map((x) => x.name));
  let metrics = l.metrics ?? [];
  for (;;) {
    const have = names(metrics);
    const refs = new Set([...withLayers(l.panels).filter((p) => p.lang === "sql").flatMap((p) => metricRefs(p.text)), ...metrics.flatMap((x) => metricRefs(x.expr))]);
    const back = m.spare.metrics.filter((x) => refs.has(x.name) && !have.has(x.name));
    if (!back.length) break;
    metrics = [...metrics, ...back];
    notes.push(...back.map((x) => `指標「${x.name}」は、使用するパネルがあるため保持`));
  }
  const have = names(l.data);
  const lost = m.spare.data.filter((d) => !have.has(d.name));
  const used = new Set(withLayers(l.panels).filter((p) => p.data).flatMap((p) => [p.data, ...referenced(p.text, lost.map((d) => d.name))]));
  const back = lost.filter((d) => used.has(d.name));
  const data = [...l.data, ...back];
  notes.push(...back.map((d) => `データ「${d.name}」は、使用するパネルがあるため保持`));
  const all = names(data);
  const again = names(back);
  const links = [...l.links, ...m.spare.links.filter((x) => (again.has(x.from) || again.has(x.to)) && !l.links.some((y) => same(x, y)))].filter((x) => all.has(x.from) && all.has(x.to));

  const over = ([["パネル", l.panels, MAX_PANELS, "枚"], ["データ", data, MAX_DATA, "個"], ["指標", metrics, MAX_METRICS, "個"], ["条件の組", l.bookmarks ?? [], MAX_BOOKMARKS, "個"], ["通知", l.alerts ?? [], MAX_ALERTS, "個"], ["Web マップ", l.webMaps ?? [], MAX_WEB_MAPS, "個"]] as const)
    .filter(([, xs, most]) => xs.length > most).map(([what, xs, most, unit]) => `合わせると${what}が ${xs.length} ${unit}（上限 ${most}）`).join("、");
  const layout = layoutValue({ ...l, data, links, metrics, params: paramsOf(l.panels, l.params) });
  return { version: { ...v, layout: over ? layout : even(layout) }, over, notes };
}
