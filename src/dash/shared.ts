// 共通の指標（2026-12-23 tsudo「2 つとも作る」、設計 https://claude.ai/artifact/WE4i2w6nZSGvZ95tKHa4AG）: 「撮像率」などの式と、その元のデータ（SQL）を、
// 全ダッシュボードで 1 つの定義にする。定義は MIKAGE が表 TBL_DASHBOARD_METRIC に持つ（core/dashboard_metrics.py）。DOM なし（単体テストが読む）。
//
// ダッシュボードは、どの定義か（shared: { id, revision }）と、最後に読んだ定義の控え（いつものデータと指標のまま）を持つ。開いたとき・更新のときに
// 今の定義を読んで控えを置き換える（applyShared）。定義を読めないときは控えで計算する。SQL からの呼び方は、ダッシュボードだけの指標と同じ 指標(名前)。
import { quoteName } from "../sql/text";
import { isDataName } from "./link";
import { MAX_EXPR, MAX_METRICS, type Metric, isMetricName, metricRefs, metricsFor, metricsIn, outside } from "./metrics";
import { MAX_DATA, type DataDef, type Layout, type Panel, builtPanel, withLayers } from "./model";

export type SharedKind = "data" | "metric";

/** 値の意味を決めるもの（変わると、ダッシュボードの値が変わる）。 */
export interface Meaning {
  revision: number;
  source: string;
  text: string;
  time: string;
  unit: string;
}

/** 共通の定義 1 つ（今の版）。 */
export interface SharedItem {
  id: string;
  revision: number;
  kind: SharedKind;
  name: string;
  /** 指標の元のデータの ID（データは ""）。 */
  source: string;
  /** データの SQL か、指標の式。 */
  text: string;
  /** データの ID の列・期間で使う日時の列（指標は ""）。 */
  key: string;
  time: string;
  unit: string;
  digits: number | null;
  note: string;
  /** 廃止（使っているところは動く。新しくは選べない）。 */
  retired: boolean;
  /** この版にした理由・人・日時。 */
  reason: string;
  user: string;
  at: number | null;
  /** 値の意味が最後に変わった版と、その前の定義（一度も変わっていなければ null）。 */
  changed?: { revision: number; user: string; at: number | null; reason: string; before: Meaning } | null;
}

/** 今の定義の一覧。canEdit は、足す・変える・廃止できる人（担当「管理者」）か。 */
export interface SharedBook {
  canEdit: boolean;
  items: SharedItem[];
}

export const KIND_WORD: Record<SharedKind, string> = { data: "共通のデータ", metric: "共通の指標" };
export const NAME_MAX = 64;
export const NOTE_MAX = 400;
export const REASON_MAX = 1000;
export const MAX_SQL = 20_000;
/** 定義の変更を、題の横の印で知らせる日数。 */
export const NEWS_DAYS = 30;

/** 変更から 30 日の間か。 */
export const isNews = (x: Pick<SharedItem, "changed"> | undefined, now: number = Date.now()): boolean =>
  Boolean(x?.changed?.at && now - x.changed.at < NEWS_DAYS * 86_400_000);

/** 新しく選べるもの（名前の順）。 */
export const usable = (items: SharedItem[], kind: SharedKind): SharedItem[] => items.filter((x) => x.kind === kind && !x.retired).sort((a, b) => a.name.localeCompare(b.name, "ja"));

// ---- 控え -------------------------------------------------------------------------------------------

/** 共通の定義を使っているダッシュボードか。 */
export const isLinked = (l: Layout): boolean => l.data.some((d) => d.shared) || Boolean(l.metrics?.some((m) => m.shared));

/** 共通のデータの控え（名前・計算する列・読み直す間隔・NOW() の時刻はダッシュボードのもの）。 */
export const dataCopy = (x: SharedItem, d: Pick<DataDef, "name" | "calc" | "reload" | "clock">): DataDef => ({
  name: d.name, lang: "sql", text: x.text, key: x.key, ...(x.time ? { time: x.time } : {}), ...(d.calc ? { calc: d.calc } : {}), ...(d.reload ? { reload: d.reload } : {}), ...(d.clock ? { clock: d.clock } : {}),
  shared: { id: x.id, revision: x.revision },
});
const metricCopy = (x: SharedItem, data: string): Metric => ({
  name: x.name, data, expr: x.text, unit: x.unit, digits: x.digits, note: x.note, shared: { id: x.id, revision: x.revision },
});

/** 同じ中身か（決め方の並びによらない）。 */
const sameData = (a: DataDef, b: DataDef) => a.lang === b.lang && a.text === b.text && a.key === b.key && (a.time ?? "") === (b.time ?? "") && a.shared?.id === b.shared?.id && a.shared?.revision === b.shared?.revision;
const sameMetric = (a: Metric, b: Metric) => a.data === b.data && a.expr === b.expr && a.unit === b.unit && a.digits === b.digits && a.note === b.note && a.shared?.revision === b.shared?.revision;

/** 空いているデータの名前。 */
export function freeName(name: string, data: { name: string }[]): string {
  let use = name;
  for (let n = 2; data.some((d) => d.name === use); n++) use = `${name}${n}`;
  return use;
}

/** SQL の比べ方（空白・終わりの ; の違いは同じとみなす）。 */
export const plainSql = (sql: string): string => sql.replace(/\s+/g, " ").replace(/\s*;\s*$/, "").trim();

/**
 * 控えを今の定義に（変わらなければ同じ l を返す）。定義が見つからないものは、控えのまま。
 * 指標の元のデータが別の共通のデータになったら、そのデータを足して、指標を使うパネルを移す。
 */
export function applyShared(l: Layout, items: SharedItem[]): Layout {
  if (!isLinked(l)) return l;
  const by = new Map(items.map((x) => [x.id, x]));
  let changed = false;
  let data = l.data.map((d) => {
    const x = d.shared && by.get(d.shared.id);
    if (x?.kind !== "data") return d;
    const next = dataCopy(x, d);
    if (sameData(d, next)) return d;
    changed = true;
    return next;
  });
  let panels = l.panels;
  const metrics = (l.metrics ?? []).map((m) => {
    const x = m.shared && by.get(m.shared.id);
    if (x?.kind !== "metric") return m;
    let from = data.find((d) => d.name === m.data && d.shared?.id === x.source) ?? data.find((d) => d.shared?.id === x.source);
    const src = by.get(x.source);
    if (!from && src?.kind === "data" && data.length < MAX_DATA) {
      from = dataCopy(src, { name: freeName(src.name, data) });
      data = [...data, from];
    }
    // 元のデータを置けない（データの上限など）: 前の定義のまま
    if (!from) return m;
    const next = metricCopy(x, from.name);
    if (from.name !== m.data) panels = movePanels(panels, m, from.name, l.metrics ?? []).panels;
    if (sameMetric(m, next)) return m;
    changed = true;
    return next;
  });
  return changed ? { ...l, data, metrics, panels } : l;
}

/** SQL の表の名前 from を to に（文字列・コメントの外）。 */
function renameTable(sql: string, from: string, to: string): string {
  return outside(sql, (code) => code.replace(/"((?:[^"]|"")+)"|([\p{L}\p{M}_][\p{L}\p{M}\p{N}_]*)/gu, (all, quoted: string | undefined, bare: string | undefined) =>
    (quoted !== undefined ? quoted.replace(/""/g, '"') : bare) === from ? quoteName(to) : all));
}

/** 指標 m を使うパネルを、データ to に移す。同じデータのほかの指標もいっしょに使うパネルは移せないので、そのまま（left に題）。 */
function movePanels(panels: Panel[], m: Metric, to: string, metrics: Metric[]): { panels: Panel[]; left: string[] } {
  const left: string[] = [];
  const own = metricsFor(metrics, m.data);
  const next = panels.map((p) => {
    if (p.data !== m.data || !metricRefs(p.text).includes(m.name)) return p;
    if (metricsIn(p.text, own).some((x) => x.name !== m.name && x.data === m.data)) {
      left.push(p.title || p.id);
      return p;
    }
    return p.build || p.cross ? builtPanel({ ...p, data: to }) : { ...p, data: to, text: renameTable(p.text, m.data, to) };
  });
  return { panels: next, left };
}

/** ダッシュボードに足せない理由。 */
export class SharedError extends Error {}

/** 共通のデータをダッシュボードに（もうあればそのまま、同じ SQL・ID・日時のデータがあればそれを共通のものに）。答えの name は、ここでの名前。 */
export function addSharedData(l: Layout, items: SharedItem[], id: string): { layout: Layout; name: string } {
  const x = items.find((y) => y.id === id && y.kind === "data");
  if (!x) throw new SharedError("共通のデータなし");
  const had = l.data.find((d) => d.shared?.id === id);
  if (had) return { layout: l, name: had.name };
  const same = l.data.find((d) => !d.shared && isSameData(d, x));
  if (same) return { layout: { ...l, data: l.data.map((d) => (d === same ? dataCopy(x, d) : d)) }, name: same.name };
  if (l.data.length >= MAX_DATA) throw new SharedError(`データは ${MAX_DATA} 個まで`);
  const name = freeName(x.name, l.data);
  return { layout: { ...l, data: [...l.data, dataCopy(x, { name })] }, name };
}

/** データ d が共通のデータ x と同じ記録・同じ期間の見方か。 */
const isSameData = (d: DataDef, x: SharedItem) => d.lang === "sql" && plainSql(d.text) === plainSql(x.text) && (d.time ?? "") === x.time;

/** 共通の指標をダッシュボードに（元のデータも）。答えは、ここでのデータの名前と指標の名前。 */
export function addShared(l: Layout, items: SharedItem[], id: string): { layout: Layout; data: string; metric: string } {
  const x = items.find((y) => y.id === id && y.kind === "metric");
  if (!x) throw new SharedError("共通の指標なし");
  const had = l.metrics?.find((m) => m.shared?.id === id);
  if (had) return { layout: l, data: had.data, metric: had.name };
  if (l.metrics?.some((m) => m.name === x.name)) throw new SharedError(`このダッシュボードだけの指標「${x.name}」あり。「指標…」で「共通に置き換える」か、名前を変更`);
  if ((l.metrics?.length ?? 0) >= MAX_METRICS) throw new SharedError(`指標は ${MAX_METRICS} 個まで`);
  const { layout, name } = addSharedData(l, items, x.source);
  return { layout: { ...layout, metrics: [...(layout.metrics ?? []), metricCopy(x, name)] }, data: name, metric: x.name };
}

/** データ name の行で使える、まだこのダッシュボードにない共通の指標（元のデータが同じもの）。 */
export function offered(l: Layout, items: SharedItem[], name: string): SharedItem[] {
  const d = l.data.find((x) => x.name === name);
  if (!d) return [];
  const same = (x: SharedItem | undefined) => Boolean(x) && (d.shared ? d.shared.id === x!.id : !l.data.some((y) => y.shared?.id === x!.id) && isSameData(d, x!));
  return usable(items, "metric").filter((m) => !l.metrics?.some((y) => y.shared?.id === m.id || y.name === m.name) && same(items.find((x) => x.id === m.source)));
}

// ---- 同じ名前で定義が違うもの ----------------------------------------------------------------------------------

/**
 * 共通の指標と同じ名前で、共通のものでないもの。metric はダッシュボードだけの指標、panel は SQL に式を直接書いた数値・ゲージ
 * （はじめのテンプレートの「撮像率」など。題か値の列が同じ名前のもの）。
 */
export interface Clash {
  item: SharedItem;
  kind: "metric" | "panel";
  /** 指標の名前か、パネルの id。 */
  at: string;
  /** 見せる言葉（パネルの題）。 */
  title: string;
  /** same: 式も元のデータも同じ、expr: 式が違う、data: 元のデータの SQL が違う、sql: 式を SQL に直接書いたもの。 */
  how: "same" | "expr" | "data" | "sql";
  /** 今の式か SQL。 */
  text: string;
}

export const CLASH_WORDS: Record<Clash["how"], string> = { same: "定義は同じ（共通の指標につながっていない）", expr: "式が違う", data: "元のデータの SQL が違う", sql: "SQL に式を直接書いたもの" };

export function clashesOf(l: Layout, items: SharedItem[]): Clash[] {
  const out: Clash[] = [];
  const names = new Map(usable(items, "metric").map((x) => [x.name, x]));
  const source = (x: SharedItem) => items.find((y) => y.id === x.source);
  for (const m of l.metrics ?? []) {
    const x = names.get(m.name);
    if (m.shared || !x) continue;
    const [d, s] = [l.data.find((y) => y.name === m.data), source(x)];
    const how = plainSql(m.expr) !== plainSql(x.text) ? "expr" : !d || !s || !isSameData(d, s) ? "data" : "same";
    out.push({ item: x, kind: "metric", at: m.name, title: m.name, how, text: m.expr });
  }
  for (const p of l.panels) {
    if ((p.kind !== "number" && p.kind !== "gauge") || p.build || !p.text.trim() || p.lang !== "sql") continue;
    const x = names.get(p.title.trim()) ?? names.get((p.kind === "gauge" ? p.gauge?.value : p.number?.value) ?? "");
    if (x && !metricRefs(p.text).includes(x.name)) out.push({ item: x, kind: "panel", at: p.id, title: p.title.trim() || x.name, how: "sql", text: p.text });
  }
  return out;
}

/** 「共通に置き換える」。left は移せなかったパネルの題（同じデータのほかの指標もいっしょに使うもの）。 */
export function replaceClash(l: Layout, c: Clash, items: SharedItem[]): { layout: Layout; left: string[] } {
  if (c.kind === "panel") {
    // 同じ名前のダッシュボードだけの指標もあれば、先にそれを
    const own = clashesOf(l, items).find((x) => x.kind === "metric" && x.item.id === c.item.id);
    const before = own ? replaceClash(l, own, items) : { layout: l, left: [] };
    const { layout, data, metric } = addShared(before.layout, items, c.item.id);
    const panels = layout.panels.map((p) => (p.id === c.at ? viaMetric(p, data, metric) : p));
    return { layout: { ...layout, panels }, left: before.left };
  }
  const m = l.metrics?.find((x) => x.name === c.at && !x.shared);
  if (!m) return { layout: l, left: [] };
  const { layout, name } = addSharedData(l, items, c.item.source);
  const moved = name === m.data ? { panels: layout.panels, left: [] } : movePanels(layout.panels, m, name, layout.metrics ?? []);
  return { layout: { ...layout, panels: moved.panels, metrics: layout.metrics!.map((x) => (x === m ? metricCopy(c.item, name) : x)) }, left: moved.left };
}

/** 数値・ゲージのパネルを、データの行から指標で作るものに。単位と小数は指標のもの（パネルで決めていれば、そのまま）。 */
export function viaMetric(p: Panel, data: string, metric: string): Panel {
  return builtPanel({
    ...p, data, link: p.data ? p.link : "filter", build: { group: "", time: "", measure: "count", of: "", split: "", metric },
    ...(p.number ? { number: { ...p.number, reference: "" } } : {}),
  });
}

// ---- 使っているところ ----------------------------------------------------------------------------------------

/** パネル p が使う共通の指標（重ねたレイヤーは見ない）。 */
export const sharedIn = (p: Panel, metrics: Metric[] | undefined): Metric[] =>
  (p.lang === "sql" && metrics?.some((m) => m.shared) ? metricsIn(p.text, metricsFor(metrics, p.data)).filter((m) => m.shared) : []);

/** 共通の定義の ID → それを使うパネルの id（共通のデータは、そのデータから作ったパネル）。 */
export function usesOf(l: Layout): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const put = (id: string, panel: string) => { out.set(id, (out.get(id) ?? new Set()).add(panel)); };
  for (const p of withLayers(l.panels)) {
    const id = p.host ?? p.id;
    for (const m of sharedIn(p, l.metrics)) put(m.shared!.id, id);
    const d = p.data ? l.data.find((x) => x.name === p.data)?.shared : undefined;
    if (d) put(d.id, id);
  }
  return out;
}

// ---- 登録する前に確かめる ---------------------------------------------------------------------------------------

/** 書いている定義（id があれば変更、なければ登録）。 */
export interface Draft extends Pick<SharedItem, "kind" | "name" | "source" | "text" | "key" | "time" | "unit" | "digits" | "note" | "retired" | "reason"> {
  id?: string;
  revision?: number;
}

export const newDraft = (kind: SharedKind, source = ""): Draft => ({ kind, name: "", source, text: "", key: "", time: "", unit: "", digits: null, note: "", retired: false, reason: "" });
export const draftOf = ({ id, revision, kind, name, source, text, key, time, unit, digits, note, retired }: SharedItem): Draft => ({ id, revision, kind, name, source, text, key, time, unit, digits, note, retired, reason: "" });

const CONTENT = ["source", "text", "key", "time", "unit", "digits", "note", "retired"] as const;
/** 今の版から変えたところがあるか（理由は見ない）。 */
export const isChanged = (d: Draft, now: SharedItem | undefined): boolean => !now || CONTENT.some((k) => d[k] !== now[k]);
/** 値が変わりうる変更か。 */
export const changesValue = (d: Draft, now: SharedItem | undefined): boolean => !now || (["source", "text", "time"] as const).some((k) => d[k] !== now[k]);

/** 保存できない理由（"" は保存できる）。動くかどうかは試して確かめる。 */
export function draftProblem(d: Draft, items: SharedItem[]): string {
  const word = d.kind === "data" ? "SQL" : "式";
  if (!d.name) return "名前を入力";
  if (!(d.kind === "data" ? isDataName(d.name) : isMetricName(d.name)) || d.name.length > NAME_MAX) return `名前は文字で始まり、文字・数字・_ のみ（${NAME_MAX} 文字まで）`;
  if (!d.id && items.some((x) => x.kind === d.kind && x.name.toLowerCase() === d.name.toLowerCase())) return `「${d.name}」は登録済み（廃止したものも含めて、同じ名前は 1 つだけ）`;
  if (d.kind === "metric" && !items.some((x) => x.id === d.source && x.kind === "data")) return "元のデータを選択";
  if (!d.text.trim()) return `${word}を入力`;
  if (d.text.length > (d.kind === "data" ? MAX_SQL : MAX_EXPR)) return `${word}が長すぎ（${(d.kind === "data" ? MAX_SQL : MAX_EXPR).toLocaleString("ja-JP")} 文字まで）`;
  let outer = "";
  outside(d.text, (code) => { outer += code; return code; });
  if (d.kind === "data" && /(^|[^:\w]):[\p{L}_]/u.test(outer)) return "共通のデータの SQL に :名前（ダッシュボードの共通の条件）は使用不可";
  if (d.kind === "metric" && (/\b(SELECT|FROM)\b/i.test(outer) || metricRefs(d.text).length)) return "共通の指標の式は、元のデータの行の集計だけ（SELECT・FROM・指標(…) は使用不可）。ほかの表は元のデータの SQL で";
  return "";
}

/** 行ごとの違い（前の版 → 今の版。順は、消した行が先）。 */
export function lineDiff(before: string, after: string): { how: "same" | "add" | "del"; text: string }[] {
  const [a, b] = [before.split("\n"), after.split("\n")];
  // 最長の共通の並び（式と SQL は長くても数百行）
  const n = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) n[i][j] = a[i] === b[j] ? n[i + 1][j + 1] + 1 : Math.max(n[i + 1][j], n[i][j + 1]);
  const out: { how: "same" | "add" | "del"; text: string }[] = [];
  let [i, j] = [0, 0];
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { out.push({ how: "same", text: a[i++] }); j++; }
    else if (i < a.length && (j >= b.length || n[i + 1][j] >= n[i][j + 1])) out.push({ how: "del", text: a[i++] });
    else out.push({ how: "add", text: b[j++] });
  }
  return out;
}
