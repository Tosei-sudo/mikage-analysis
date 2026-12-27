// プロジェクトの設定（TBL_TICKET_SETTING の DEFINITION）の形と、読み取り・言葉・計算。DOM なし（単体テストが読む）。
// 計算するのは MIKAGE（core/tickets/rules.py）。ここは入力の画面と、入れたものを文で見せるため。
import type { Priority, Setting } from "../api";
import { DAY, HOUR, dayOf, weekday } from "../more/days";

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const texts = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const number = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** 画面の曜日（1 = 月 … 7 = 日）。 */
export const DAYS: [number, string][] = [[1, "月"], [2, "火"], [3, "水"], [4, "木"], [5, "金"], [6, "土"], [7, "日"]];
const dayName = (n: number): string => DAYS.find(([d]) => d === n)?.[1] ?? "";
/** その日の曜日（1 = 月 … 7 = 日）。 */
export const isoDay = (ms: number): number => weekday(ms) || 7;

// ---- 目標の時間 ---------------------------------------------------------------------------------------------

export interface Target { response: number | null; resolve: number | null }
export interface Sla {
  hours: { from: string; to: string; days: number[]; holidays: string[] };
  targets: Partial<Record<Priority, Target>>;
}
export const newSla = (): Sla => ({ hours: { from: "09:00", to: "18:00", days: [1, 2, 3, 4, 5], holidays: [] }, targets: {} });
export function readSla(body: unknown): Sla {
  const b = obj(body), h = obj(b.hours), t = obj(b.targets);
  const first = newSla();
  const targets: Sla["targets"] = {};
  for (const p of ["URGENT", "HIGH", "MIDDLE", "LOW"] as Priority[]) {
    const x = obj(t[p]);
    const [response, resolve] = [number(x.response), number(x.resolve)];
    if (response !== null || resolve !== null) targets[p] = { response, resolve };
  }
  return {
    hours: {
      from: str(h.from) || first.hours.from, to: str(h.to) || first.hours.to, holidays: texts(h.holidays).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort(),
      days: Array.isArray(h.days) ? h.days.filter((d): d is number => typeof d === "number" && d >= 1 && d <= 7) : first.hours.days,
    },
    targets,
  };
}
const minuteOf = (t: string): number | null => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(t);
  return m && Number(m[1]) <= 24 && Number(m[2]) < 60 ? Number(m[1]) * 60 + Number(m[2]) : null;
};
/** 1 日の営業時間（分）。直せない時刻・終わりが先なら null。 */
export function dayMinutes(h: Sla["hours"]): number | null {
  const [a, b] = [minuteOf(h.from), minuteOf(h.to)];
  return a !== null && b !== null && b > a ? b - a : null;
}
/** 分 → 営業日での言い方「約 1.8 営業日」（1 日より短ければ ""）。 */
export function workDays(minutes: number | null, h: Sla["hours"]): string {
  const one = dayMinutes(h);
  if (!minutes || !one || minutes < one) return "";
  return `${(Math.round((minutes / one) * 10) / 10).toLocaleString("ja-JP")} 営業日`;
}
/** 入力（時間。小数も）→ 分。空は null、数でなければ undefined。 */
export function minutesOf(text: string): number | null | undefined {
  const t = text.normalize("NFKC").trim();
  if (!t) return null;
  const v = Number(t);
  return Number.isFinite(v) && v > 0 ? Math.round(v * 60) : undefined;
}

/** 直すところ（なければ ""）。 */
export function slaProblem(s: Sla): string {
  if (dayMinutes(s.hours) === null) return "営業時間の終わりは、始まりより後の時刻に";
  if (!s.hours.days.length) return "営業日を 1 日以上選択";
  for (const t of Object.values(s.targets)) if (t.response !== null && t.resolve !== null && t.resolve < t.response) return "解決の目標は、初動の目標以上に";
  return "";
}

// ---- 進める順番 ---------------------------------------------------------------------------------------------

export interface Flow { moves: Record<string, string[]> }
export function readFlow(body: unknown): Flow {
  const m = obj(obj(body).moves);
  return { moves: Object.fromEntries(Object.entries(m).filter(([, v]) => Array.isArray(v)).map(([k, v]) => [k, texts(v)])) };
}
export const canMove = (f: Flow, from: string, to: string): boolean => !(from in f.moves) || f.moves[from].includes(to);
/** 1 マスを変える。すべての状態へ進めるなら、行ごと消す（制限なし）。 */
export function setMove(f: Flow, from: string, to: string, on: boolean, states: readonly string[]): Flow {
  const others = states.filter((s) => s !== from);
  const now = from in f.moves ? f.moves[from] : others;
  const next = others.filter((s) => (s === to ? on : now.includes(s)));
  const moves = { ...f.moves };
  if (next.length === others.length) delete moves[from];
  else moves[from] = next;
  return { moves };
}
/** 完了に入れない状態・どこへも進めない未完了の状態（決め方の間違いを知らせる）。 */
export function deadEnds(f: Flow, states: readonly { id: string; stateClass?: string }[]): string[] {
  return states.filter((s) => s.stateClass !== "DONE" && f.moves[s.id]?.length === 0).map((s) => s.id);
}

// ---- 項目 --------------------------------------------------------------------------------------------------

export type FieldType = "text" | "long" | "number" | "date" | "choice" | "multi" | "check" | "person";
export const FIELD_TYPES: [FieldType, string][] = [["text", "文字（1 行）"], ["long", "文字（複数行）"], ["number", "数値"], ["date", "日付"], ["choice", "選択肢から 1 つ"], ["multi", "選択肢からいくつか"], ["check", "チェック"], ["person", "人"]];
export interface Field { id: string; name: string; type: FieldType; choices?: string[]; kinds?: string[]; help?: string }
export interface Fields { fields: Field[]; required: Record<string, string[]>; hidden: string[] }
export function readFields(body: unknown): Fields {
  const b = obj(body);
  const types = new Set(FIELD_TYPES.map(([t]) => t));
  const fields = (Array.isArray(b.fields) ? b.fields : []).map(obj).filter((f) => str(f.id) && types.has(str(f.type) as FieldType)).map((f): Field => ({
    id: str(f.id), name: str(f.name), type: str(f.type) as FieldType, ...(texts(f.choices).length ? { choices: texts(f.choices) } : {}), ...(texts(f.kinds).length ? { kinds: texts(f.kinds) } : {}), ...(str(f.help) ? { help: str(f.help) } : {}),
  }));
  return { fields, required: Object.fromEntries(Object.entries(obj(b.required)).map(([k, v]) => [k, texts(v)]).filter(([, v]) => v.length)), hidden: texts(b.hidden) };
}
/** 必須にできる・隠せる今ある項目。 */
export const BUILT_IN: [string, string][] = [
  ["assignee", "担当"], ["due", "期限"], ["start", "開始日"], ["estimate", "見積もり"], ["part", "部品"], ["impact", "影響"], ["labels", "ラベル"], ["foundVersion", "発生バージョン"], ["fixedVersion", "修正バージョン"], ["sprint", "スプリント"], ["release", "リリース"], ["body", "内容"],
];
export const HIDEABLE = BUILT_IN.filter(([k]) => !["assignee", "body"].includes(k));
export const customKey = (id: string): string => `custom:${id}`;
/** 新しい項目の ID（F1・F2 …。使った番号は使い回さない）。 */
export const nextFieldId = (used: readonly string[]): string => `F${Math.max(0, ...used.map((id) => Number(/^F(\d+)$/.exec(id)?.[1] ?? 0))) + 1}`;
export function fieldsProblem(f: Fields): string {
  const names = f.fields.map((x) => x.name.trim());
  if (names.some((n) => !n)) return "名前のない項目あり";
  const twice = names.find((n, i) => names.indexOf(n) !== i);
  if (twice) return `同じ名前の項目: ${twice}`;
  const bare = f.fields.find((x) => (x.type === "choice" || x.type === "multi") && !x.choices?.length);
  return bare ? `「${bare.name}」の選択肢なし` : "";
}
/** この種類のチケットに出す独自の項目。 */
export const fieldsFor = (f: Fields, kind: string): Field[] => f.fields.filter((x) => !x.kinds?.length || x.kinds.includes(kind));
/** 値の文（詳細・CSV に出す形）。 */
export function valueWord(f: Field, v: unknown, person: (u: string) => string, day: (ms: number) => string): string {
  if (v === null || v === undefined || v === "") return "";
  if (f.type === "check") return v ? "はい" : "いいえ";
  if (f.type === "date") return typeof v === "number" ? day(v) : String(v);
  if (f.type === "person") return person(String(v));
  if (Array.isArray(v)) return v.join("・");
  return typeof v === "number" ? v.toLocaleString("ja-JP") : String(v);
}

// ---- 承認 --------------------------------------------------------------------------------------------------

/** users・teams が空なら、管理者が承認する。 */
export interface Approval { kinds: string[]; states: string[]; users: string[]; teams: string[]; count: number; self: boolean }
export function readApproval(body: unknown): Approval {
  const b = obj(body);
  return { kinds: texts(b.kinds), states: texts(b.states), users: texts(b.users), teams: texts(b.teams), count: Math.max(1, Math.round(number(b.count) ?? 1)), self: b.self === true };
}
export function approvalProblem(a: Approval): string {
  if (!a.states.length || a.teams.length || !a.users.length) return "";
  if (a.users.length < a.count) return `承認する人が ${a.users.length} 人のため、${a.count} 人の承認は不可`;
  return "";
}

// ---- 自動化 -------------------------------------------------------------------------------------------------

export type On = "CREATE" | "STATE" | "ASSIGN" | "COMMENT" | "REPLY" | "ATTACH" | "WORK" | "APPROVED" | "RETURNED" | "CHILDREN" | "UNBLOCKED" | "OVERDUE" | "STALE" | "DATA";
/** つないだ MIKAGE のデータの動き（on が DATA のとき）。 */
export type Data = "SHOT" | "MISSED" | "READ" | "OBSERVED" | "DETECTED" | "EDITED" | "REPORTED" | "TRAINED";
/** きっかけ（まとまりごと）: キー（データの動きは DATA:SHOT の形）・選ぶ言葉・決まりの文の言葉。MIKAGE の core/tickets/rules.py と facts.py にそろえる。 */
export const EVENTS: { title: string; list: [string, string, string][] }[] = [
  { title: "チケットの操作", list: [
    ["CREATE", "チケットが作られた", "作られたとき"], ["STATE", "状態が変わった", "状態が変わったとき"], ["ASSIGN", "担当が変わった", "担当が変わったとき"],
    ["APPROVED", "承認された", "承認されたとき"], ["RETURNED", "差し戻された", "差し戻されたとき"],
    ["CHILDREN", "サブチケットがすべて完了した", "サブチケットがすべて完了したとき"], ["UNBLOCKED", "先に終わらせるチケットがすべて完了した", "先に終わらせるチケットがすべて完了したとき"],
    ["COMMENT", "コメントが付いた", "コメントが付いたとき"], ["REPLY", "報告した人がコメントした", "報告した人がコメントしたとき"], ["ATTACH", "ファイルが添付された", "ファイルが添付されたとき"], ["WORK", "作業時間が記録された", "作業時間が記録されたとき"],
  ] },
  { title: "つないだ MIKAGE のデータ", list: [
    ["DATA:SHOT", "撮像依頼が撮像済みになった", "つないだ撮像依頼が撮像済みになったとき"], ["DATA:MISSED", "撮像依頼が未撮像になった", "つないだ撮像依頼が未撮像になったとき"],
    ["DATA:READ", "画像が判読済みになった", "つないだ画像が判読済みになったとき"], ["DATA:OBSERVED", "画像に観測記録が登録された", "つないだ画像に観測記録が登録されたとき"],
    ["DATA:DETECTED", "AI の検出結果が転記された", "つないだ画像の AI の検出結果が転記されたとき"], ["DATA:EDITED", "観測記録が修正された", "つないだ観測記録が修正されたとき"],
    ["DATA:REPORTED", "観測記録が通報された", "つないだ観測記録が通報されたとき"], ["DATA:TRAINED", "AI の学習が終わった", "このチケットの AI の学習が終わったとき"],
  ] },
  { title: "時間", list: [["OVERDUE", "期限を過ぎた", "期限を過ぎたとき"], ["STALE", "しばらく動いていない", "日動きがないとき"]] },
];
const EVENT = new Map(EVENTS.flatMap((g) => g.list).map((x) => [x[0], x]));
/** きっかけのキー（1 つの欄で選ぶ形）と、その逆。 */
export const eventOf = (r: { on: On; data?: Data }): string => (r.on === "DATA" ? `DATA:${r.data ?? ""}` : r.on);
export const onOf = (key: string): { on: On; data?: Data } => (key.startsWith("DATA:") ? { on: "DATA", data: key.slice(5) as Data } : { on: key as On });
/** 保存のその場でなく、定期処理（タスク スケジューラの外部ツール）が見つけるきっかけ。 */
export const byClock = (r: { on: On; data?: Data }): boolean => r.on === "OVERDUE" || r.on === "STALE" || (r.on === "DATA" && r.data !== "TRAINED");
export type Op = "is" | "not" | "in" | "has" | "empty" | "filled";
export interface If { field: string; op: Op; value?: unknown }
export type Then = { do: "set"; field: string; value: unknown } | { do: "label"; value: string } | { do: "comment"; text: string } | { do: "watch"; users: string[] }
  | { do: "notify"; users: string[]; teams: string[]; developers: boolean };
export interface Rule { on: On; data?: Data; state?: string; days?: number; if: If[]; then: Then[] }
export const newRule = (): Rule => ({ on: "CREATE", if: [], then: [] });
export function readRule(body: unknown): Rule {
  const b = obj(body);
  const key = b.on === "DATA" ? `DATA:${str(b.data)}` : str(b.on);
  const list = (v: unknown) => (Array.isArray(v) ? v.map(obj) : []);
  return {
    ...onOf(EVENT.has(key) ? key : "CREATE"), ...(str(b.state) ? { state: str(b.state) } : {}), ...(number(b.days) !== null ? { days: number(b.days)! } : {}),
    if: list(b.if).filter((x) => str(x.field) && str(x.op)).map((x) => ({ field: str(x.field), op: str(x.op) as Op, ...("value" in x ? { value: x.value } : {}) })),
    then: list(b.then).flatMap((x): Then[] => (x.do === "set" && str(x.field) ? [{ do: "set", field: str(x.field), value: x.value ?? null }] : x.do === "label" ? [{ do: "label", value: str(x.value) }]
      : x.do === "comment" ? [{ do: "comment", text: str(x.text) }] : x.do === "watch" ? [{ do: "watch", users: texts(x.users) }]
        : x.do === "notify" ? [{ do: "notify", users: texts(x.users), teams: texts(x.teams), developers: x.developers === true }] : [])),
  };
}
/** 条件・動作に使う項目。type は、値を選ぶ欄の出し方。 */
export type Pick = "kind" | "state" | "priority" | "impact" | "person" | "part" | "sprint" | "release" | "text" | "days" | "class";
export const RULE_FIELDS: { field: string; label: string; pick: Pick; if?: boolean; set?: boolean; ops: Op[] }[] = [
  { field: "kind", label: "種類", pick: "kind", if: true, set: true, ops: ["is", "not", "in"] },
  { field: "priority", label: "優先度", pick: "priority", if: true, set: true, ops: ["is", "not", "in"] },
  { field: "impact", label: "影響", pick: "impact", if: true, ops: ["is", "not", "in", "empty"] },
  { field: "state", label: "状態", pick: "state", if: true, set: true, ops: ["is", "not", "in"] },
  { field: "stateClass", label: "状態の区分", pick: "class", if: true, ops: ["is", "not"] },
  { field: "assignee", label: "担当", pick: "person", if: true, set: true, ops: ["is", "not", "empty", "filled"] },
  { field: "reporter", label: "報告者", pick: "person", if: true, ops: ["is", "not"] },
  { field: "part", label: "部品", pick: "part", if: true, set: true, ops: ["is", "not", "in", "empty", "filled"] },
  { field: "labels", label: "ラベル", pick: "text", if: true, ops: ["has", "empty", "filled"] },
  { field: "title", label: "題名", pick: "text", if: true, ops: ["has"] },
  { field: "errorCode", label: "エラーコード", pick: "text", if: true, ops: ["is", "empty", "filled"] },
  { field: "due", label: "期限", pick: "days", if: true, ops: ["empty", "filled"] },
  { field: "sprint", label: "スプリント", pick: "sprint", if: true, set: true, ops: ["is", "empty", "filled"] },
  { field: "release", label: "リリース", pick: "release", if: true, set: true, ops: ["is", "empty", "filled"] },
];
export const OPS: Record<Op, string> = { is: "が次と同じ", not: "が次以外", in: "が次のどれか", has: "に次を含む", empty: "が空", filled: "が入っている" };
const needsValue = (op: Op) => op !== "empty" && op !== "filled";

/** 決まりの文「状態が「確認待ち」になったとき、優先度が緊急なら、担当を佐藤に」。name は値の名前（項目・値 → 言葉）。 */
export function ruleWords(r: Rule, name: (field: string, value: unknown) => string): string {
  const label = (f: string) => RULE_FIELDS.find((x) => x.field === f)?.label ?? f;
  const said = EVENT.get(eventOf(r))?.[2] ?? "";
  const when = r.on === "STATE" && r.state ? `状態が「${name("state", r.state)}」になったとき` : r.on === "STALE" ? `${r.days ?? 7} ${said}` : said;
  const word = (c: If) => {
    const l = label(c.field);
    if (c.op === "empty") return `${l}が空`;
    if (c.op === "filled") return `${l}が入っている`;
    const v = (Array.isArray(c.value) ? c.value : [c.value]).map((x) => name(c.field, x)).join("・");
    return c.op === "is" ? `${l}が${v}` : c.op === "not" ? `${l}が${v}以外` : c.op === "in" ? `${l}が${v}のどれか` : `${l}に「${v}」を含む`;
  };
  const act = (t: Then) => (t.do === "set" ? (t.value === "" || t.value === null ? `${label(t.field)}を空に` : `${label(t.field)}を${name(t.field, t.value)}に`) : t.do === "label" ? `ラベル「${t.value}」を追加` : t.do === "comment" ? "コメントを追加"
    : t.do === "notify" ? `${[...t.users.map((u) => name("assignee", u)), ...t.teams.map((i) => name("team", i)), ...(t.developers ? ["開発者グループ"] : [])].join("・") || "（宛先なし）"}に知らせる` : `${t.users.map((u) => name("assignee", u)).join("・")}をウォッチに追加`);
  return `${when}${r.if.length ? `、${r.if.map(word).join("、かつ")}なら` : ""}: ${r.then.length ? r.then.map(act).join("、") : "動作なし"}`;
}
export function ruleProblem(r: Rule): string {
  if (r.on === "STALE" && !(r.days! >= 1)) return "動いていない日数を 1 以上に";
  if (r.if.some((c) => needsValue(c.op) && (c.value === undefined || c.value === "" || (Array.isArray(c.value) && !c.value.length)))) return "値のない条件あり";
  if (!r.then.length) return "動作を 1 つ以上追加";
  if (r.then.some((t) => (t.do === "label" && !t.value.trim()) || (t.do === "comment" && !t.text.trim()) || (t.do === "watch" && !t.users.length) || (t.do === "notify" && !t.users.length && !t.teams.length && !t.developers))) return "中身のない動作あり";
  return "";
}

// ---- テンプレート・繰り返し ------------------------------------------------------------------------------------

export interface Child { title: string; [key: string]: unknown }
export interface Template { set: Record<string, unknown>; children: Child[] }
const children = (v: unknown): Child[] => (Array.isArray(v) ? v.map(obj).map((c) => ({ ...c, title: str(c.title) })) : []);
export const readTemplate = (body: unknown): Template => ({ set: obj(obj(body).set), children: children(obj(body).children) });

export type Every = "DAY" | "WEEK" | "MONTH";
export interface Repeat extends Template { every: Every; n: number; days?: number[]; day?: number; at: string; from: number; until?: number; dueDays?: number }
export const newRepeat = (now: number): Repeat => ({ every: "WEEK", n: 1, days: [isoDay(now)], at: "09:00", from: dayOf(now), set: {}, children: [] });
export function readRepeat(body: unknown, now: number): Repeat {
  const b = obj(body);
  const every = (["DAY", "WEEK", "MONTH"] as Every[]).find((x) => x === b.every) ?? "WEEK";
  return {
    ...readTemplate(body), every, n: Math.max(1, Math.round(number(b.n) ?? 1)), at: minuteOf(str(b.at)) === null ? "09:00" : str(b.at), from: number(b.from) ?? dayOf(now),
    ...(every === "WEEK" ? { days: Array.isArray(b.days) ? b.days.filter((d): d is number => typeof d === "number") : [isoDay(now)] } : {}), ...(every === "MONTH" ? { day: number(b.day) ?? 1 } : {}),
    ...(number(b.until) !== null ? { until: number(b.until)! } : {}), ...(number(b.dueDays) !== null ? { dueDays: number(b.dueDays)! } : {}),
  };
}
/** 「2 週ごとの 月・水 9:00」。 */
export function repeatWords(r: Repeat): string {
  const time = r.at.replace(/^0/, "");
  if (r.every === "DAY") return `${r.n === 1 ? "毎日" : `${r.n} 日ごと`} ${time}`;
  if (r.every === "WEEK") return `${r.n === 1 ? "毎週" : `${r.n} 週ごとの`} ${[...(r.days ?? [])].sort((a, b) => a - b).map(dayName).join("・") || "（曜日なし）"} ${time}`;
  return `${r.n === 1 ? "毎月" : `${r.n} か月ごとの`} ${r.day === -1 ? "末日" : `${r.day} 日`} ${time}`;
}
// 繰り返しの日と時刻は、画面の時刻の表示に関係なく日本時間（MIKAGE の rules.occurrences と同じ）。
const JST = 9 * HOUR;
const jstDay = (ms: number): number => Math.floor((ms + JST) / DAY) * DAY - JST;
const jstWeek = (day: number): number => new Date(day + JST).getUTCDay() || 7;
/** 次に作る時刻（after より後の count 回）。週は from の週、月は from の月から数える。ない日（31 日など）は、その月の末日。 */
export function nextRuns(r: Repeat, after: number, count = 3): number[] {
  const minutes = minuteOf(r.at) ?? 540;
  const out: number[] = [];
  const first = jstDay(r.from);
  const add = (day: number) => {
    const at = day + minutes * 60_000;
    if (at >= r.from && at > after && (r.until === undefined || at <= r.until)) out.push(at);
  };
  if (r.every === "MONTH") {
    const p = new Date(first + JST);
    const at = (month: number, day: number) => Date.UTC(p.getUTCFullYear(), p.getUTCMonth() + month, day) - JST;
    for (let i = 0; i < 600 && out.length < count; i += r.n) {
      const last = new Date(at(i + 1, 0) + JST).getUTCDate();
      add(at(i, r.day === -1 ? last : Math.min(r.day ?? 1, last)));
    }
    return out;
  }
  const monday = first - (jstWeek(first) - 1) * DAY;
  for (let day = Math.max(first, jstDay(after)), i = 0; i < 4000 && out.length < count; i++, day += DAY) {
    if (r.every === "DAY" ? ((day - first) / DAY) % r.n === 0 : Math.floor((day - monday) / DAY / 7) % r.n === 0 && (r.days ?? []).includes(jstWeek(day))) add(day);
  }
  return out;
}
export function repeatProblem(r: Repeat): string {
  if (!str(r.set.title).trim()) return "題名を入力";
  if (r.every === "WEEK" && !r.days?.length) return "曜日を 1 つ以上選択";
  if (r.until !== undefined && r.until < r.from) return "終わりの日が、始まりの日より前";
  return "";
}

/** 1 プロジェクトに 1 行の設定（ほかは、いくつでも）。 */
export const SINGLE = ["SLA", "FLOW", "FIELD", "APPROVAL"] as const;
export const bodyOf = (s: Setting | undefined): unknown => s?.body ?? {};
