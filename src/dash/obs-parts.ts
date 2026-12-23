// 可動部: 分類の平面図（分類体系の PART_PLAN。既知の個体が自分の平面図を持てばそれ）の可動部ごとに、観測記録の可動部（TBL_OBS_PART、記録 ID で記録に結ぶ）を
// いまの一覧（対象物 × 可動部の最新の状態・角度、前の記録から変わったところに ●）・状態の推移（日・週ごとの対象物の数の積み上げと
// 平常との差）・変わった記録で見る。MIKAGE の core/obs/parts.py・part_stats.py（観測記録 ▸ 可動部の状態…）と同じ決まり。
// DOM なし（単体テストが読む）。
import { BASELINE, type StepUnit, type TrendRow, addStep, trendsOf } from "./obs-trend";
import { bucketStart } from "./obs";

/** よく使う状態の色（どの可動部でも同じ状態は同じ色。MIKAGE の STATE_COLORS）。 */
export const STATE_COLORS: Record<string, string> = {
  開: "#2f9e44", 開放: "#2f9e44", 閉: "#868e96", 閉鎖: "#868e96", 半開: "#f08c00",
  起立: "#d9480f", 伏せ: "#0a9396", 格納: "#7048e8", 展開: "#d9480f",
  上げ: "#1971c2", 下げ: "#e8590c", 下ろし: "#e8590c",
  点灯: "#f59f00", 消灯: "#495057", あり: "#2f9e44", なし: "#868e96",
  稼働: "#d9480f", 停止: "#868e96",
};
export const DEFAULT_STATE_COLORS = ["#d9480f", "#0a9396", "#7048e8", "#b08800", "#c2255c"];
export const OTHER_STATE_COLOR = "#6b7280";
/** 記録なし（その可動部を言っていない記録）。 */
export const UNSAID = "記録なし";
export const UNSAID_COLOR = "#9ca3af";
/** これだけ回れば変わったとみなす角度（度）。 */
export const TURN = 30;
/** 状態の推移のますの数の上限（1 年分の日）。 */
export const MAX_STEPS = 400;

export interface PartDef {
  id: string;
  name: string;
  states: string[];
  colors: string[];
  /** rect・circle・turn（角度を記録する）。 */
  shape: string;
  valueName: string;
  valueUnit: string;
}
const COLOR = /^#[0-9a-fA-F]{6}$/;

/** 状態の色（自分の色・よく使う状態の色・並びの既定の色。選べない状態は灰色）。 */
export function colorOf(d: PartDef, state: string): string {
  const i = d.states.indexOf(state);
  if (i < 0) return STATE_COLORS[state] ?? OTHER_STATE_COLOR;
  return d.colors[i] || STATE_COLORS[state] || DEFAULT_STATE_COLORS[i] || OTHER_STATE_COLOR;
}
/** 記録するものがあるか（状態・角度・数値。ないものは目印）。 */
export const records = (d: PartDef) => Boolean(d.states.length || d.shape === "turn" || d.valueName);

const words = (v: unknown): string[] => {
  const list = typeof v === "string" ? v.split(/[,、，\n]/) : Array.isArray(v) ? v : [];
  return [...new Set(list.filter((x): x is string => typeof x === "string").map((x) => x.trim()).filter(Boolean))];
};
const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);

/** 平面図（PART_PLAN の JSON: {outline, parts}。並びだけなら parts）→ 可動部（名前のないもの・同じ名前は除く）。読めなければ null。 */
export function planOf(v: unknown): PartDef[] | null {
  let x = v;
  if (typeof x === "string") {
    if (!x.trim()) return null;
    try {
      x = JSON.parse(x);
    } catch {
      return null;
    }
  }
  if (Array.isArray(x)) x = { parts: x };
  if (!isObj(x)) return null;
  const out: PartDef[] = [];
  const ids = new Set<string>();
  for (const p of Array.isArray(x.parts) ? x.parts : []) {
    if (!isObj(p) || typeof p.name !== "string" || !p.name.trim()) continue;
    const name = p.name.trim().slice(0, 100);
    if (out.some((d) => d.name === name)) continue;
    const states = words(p.states);
    const colors = (Array.isArray(p.colors) ? p.colors : []).slice(0, states.length).map((c) => (typeof c === "string" && COLOR.test(c.trim()) ? c.trim() : ""));
    const value = p.value;
    const valueName = typeof value === "string" ? value.trim() : isObj(value) && typeof value.name === "string" ? value.name.trim() : "";
    const valueUnit = isObj(value) && typeof value.unit === "string" ? value.unit.trim() : "";
    // ID のない可動部（設定ファイルに書いたもの）は名前で記録と結ぶ（match は名前でも結ぶ）
    let id = typeof p.id === "string" && p.id.trim() ? p.id.trim().slice(0, 64) : name;
    if (ids.has(id)) id = `${id}#${out.length}`;
    ids.add(id);
    out.push({ id, name, states, colors, shape: p.shape === "circle" || p.shape === "turn" ? p.shape : "rect", valueName: valueName.slice(0, 50), valueUnit: valueUnit.slice(0, 20) });
  }
  return out.length || (Array.isArray((x as { outline?: unknown }).outline) && ((x as { outline: unknown[] }).outline.length >= 3)) ? out : null;
}

/** 記録が言っている可動部の値（状態・角度・数値。何も言っていなければ持たない）。 */
export interface PartValue {
  id: string;
  name: string;
  state: string;
  angle: number | null;
  value: number | null;
}
export const says = (v: PartValue) => Boolean(v.state) || v.angle !== null || v.value !== null;

/** 記録の値を分類の可動部の ID で（ID が違えば名前で）。 */
export function match(values: PartValue[], defs: PartDef[]): Map<string, PartValue> {
  const out = new Map<string, PartValue>();
  for (const d of defs) {
    const v = values.find((x) => x.id && x.id === d.id) ?? values.find((x) => x.name === d.name);
    if (v) out.set(d.id, v);
  }
  return out;
}

/** 2 つの角度の開き（0〜180°）。 */
export function turned(a: number, b: number): number {
  const d = Math.abs((((a - b) % 360) + 360) % 360);
  return Math.min(d, 360 - d);
}

/** 前の記録から変わったか（状態・角度が turn 度以上・数値。両方が言っているものだけ）。 */
export function changed(now: PartValue | undefined, before: PartValue | undefined, turn = TURN): boolean {
  if (!now || !before) return false;
  if (now.state && before.state && now.state !== before.state) return true;
  if (now.angle !== null && before.angle !== null && turned(now.angle, before.angle) >= turn) return true;
  return now.value !== null && before.value !== null && Math.abs(now.value - before.value) > 1e-9;
}

/** 角度の言葉（前・後ろ・右 30°・左 45°。front があれば「船首から右 30°」「船首方向」）。 */
export function angleText(a: number | null, front = ""): string {
  if (a === null) return "";
  const d = ((Math.round(a) % 360) + 360) % 360;
  const named = front && front !== "前";
  if (d === 0) return named ? `${front}方向` : "前";
  if (d === 180) return named ? `${({ 船首: "船尾", 機首: "機尾" } as Record<string, string>)[front] ?? "後ろ"}方向` : "後ろ";
  const side = d < 180 ? `右 ${d}°` : `左 ${360 - d}°`;
  return named ? `${front}から${side}` : side;
}
const short = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(1));

/** どう変わったか（閉→開・角度 前→右 30°・数値 10→20）。 */
export function changeText(before: PartValue, now: PartValue, turn = TURN): string {
  const bits: string[] = [];
  if (now.state && before.state && now.state !== before.state) bits.push(`${before.state}→${now.state}`);
  if (now.angle !== null && before.angle !== null && turned(now.angle, before.angle) >= turn) bits.push(`角度 ${angleText(before.angle)}→${angleText(now.angle)}`);
  if (now.value !== null && before.value !== null && Math.abs(now.value - before.value) > 1e-9) bits.push(`数値 ${short(before.value)}→${short(now.value)}`);
  return bits.join("・");
}

/** 記録の値の言葉（起立・右 30°・仰角 60°）。 */
export function valueText(v: PartValue, d?: PartDef): string {
  const bits: string[] = [];
  if (v.state) bits.push(v.state);
  if (v.angle !== null) bits.push(angleText(v.angle));
  if (v.value !== null) bits.push(`${d?.valueName || "数値"} ${short(v.value)}${d?.valueUnit ?? ""}`);
  return bits.join("・");
}

// ---- 記録と可動部の表 --------------------------------------------------------------------------------

/** TBL_OBS_PART の 1 行（記録 ID・可動部 ID・名前・状態・角度・数値）。 */
export interface PartRow {
  record: string;
  id: string;
  name: string;
  state: string;
  angle: number | null;
  value: number | null;
}

const numOrNull = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
/** 表の行 → 可動部の値（名前のない行・何も言っていない行は除く）。 */
export function partRowOf(record: unknown, id: unknown, name: unknown, state: unknown, angle: unknown, value: unknown): PartRow | null {
  const r = String(record ?? "").trim();
  const n = String(name ?? "").trim();
  if (!r || !n) return null;
  const a = numOrNull(angle);
  const out: PartRow = { record: r, id: String(id ?? "").trim(), name: n, state: String(state ?? "").trim(), angle: a === null ? null : ((a % 360) + 360) % 360, value: numOrNull(value) };
  return says(out) ? out : null;
}

/** 記録 ID → その記録の可動部の値。 */
export function valuesByRecord(rows: PartRow[]): Map<string, PartValue[]> {
  const out = new Map<string, PartValue[]>();
  for (const r of rows) out.set(r.record, [...(out.get(r.record) ?? []), { id: r.id, name: r.name, state: r.state, angle: r.angle, value: r.value }]);
  return out;
}

/** 数える記録（在・不可でない・日時のある・1 つの対象物）。thing は対象物（モノ ID。なければ記録そのもの）。 */
export interface PartRec {
  i: number;
  /** モノ ID（"" はなし: 変わったかを見ない）。 */
  object: string;
  thing: string;
  name: string;
  kind: string;
  /** 記録の個体 ID（MEMBER_ID。列がなければなし）。 */
  member?: string;
  t: number;
  values: PartValue[];
}

const order = (a: PartRec, b: PartRec) => a.t - b.t || a.i - b.i;

export interface PartChange {
  rec: PartRec;
  part: string;
  partId: string;
  before: PartValue;
  after: PartValue;
  what: string;
}

/** 前の記録から変わったところ（start より後の記録の。新しい順）。 */
export function partChanges(recs: PartRec[], defs: PartDef[], start: number | null = null, turn = TURN): PartChange[] {
  const out: PartChange[] = [];
  const was = new Map<string, PartValue>();
  for (const o of [...recs].sort(order)) {
    if (!o.object) continue;
    const values = match(o.values, defs);
    for (const d of defs) {
      const v = values.get(d.id);
      if (!v) continue;
      const key = `${o.object}\u0000${d.id}`;
      const before = was.get(key);
      if (before && changed(v, before, turn) && (start === null || o.t >= start)) out.push({ rec: o, part: d.name, partId: d.id, before, after: v, what: changeText(before, v, turn) });
      was.set(key, {
        id: v.id, name: v.name, state: v.state || before?.state || "", angle: v.angle ?? before?.angle ?? null, value: v.value ?? before?.value ?? null,
      });
    }
  }
  return out.reverse();
}

/** いまの一覧の 1 行（対象物の期間の中の最後の記録と、その可動部）。 */
export interface NowRow {
  thing: string;
  name: string;
  rec: PartRec;
  values: Map<string, PartValue>;
  /** 前の記録からどう変わったか（可動部 ID → 閉→開）。 */
  changes: Map<string, string>;
  /** この対象物にない可動部（個体の平面図にない）の ID。記録なしとは別。 */
  lacks: Set<string>;
}

/** 記録の対象物が持つ可動部（個体の平面図が先。partsOf）。 */
export type OwnParts = (o: PartRec) => PartDef[];

/** defs のうち、その対象物にない可動部の ID（match と同じく ID か名前で）。 */
export function lacking(o: PartRec, defs: PartDef[], own?: OwnParts): Set<string> {
  if (!own) return new Set();
  const has = own(o);
  return new Set(defs.filter((d) => !has.some((h) => h.id === d.id || h.name === d.name)).map((d) => d.id));
}

/** 可動部 part を数える記録（その可動部のない対象物の記録は、値があるときだけ）。 */
export const having = (recs: PartRec[], part: PartDef, own?: OwnParts) =>
  own ? recs.filter((o) => match(o.values, [part]).size > 0 || !lacking(o, [part], own).size) : recs;

/** いまの一覧（期間の中の対象物ごとの最後の記録。変わったかは期間の前の記録とも比べる）。名前の順。 */
export function nowTable(recs: PartRec[], defs: PartDef[], start: number | null, end: number | null, turn = TURN, own?: OwnParts): NowRow[] {
  const seen = recs.filter((o) => end === null || o.t <= end).sort(order);
  const latest = new Map<string, PartRec>();
  for (const o of seen) if (start === null || o.t >= start) latest.set(o.thing, o);
  const ch = new Map(partChanges(seen, defs, null, turn).map((c) => [`${c.rec.i}\u0000${c.part}`, c.what]));
  const out: NowRow[] = [];
  for (const [thing, o] of latest) {
    const changes = new Map<string, string>();
    for (const d of defs) {
      const w = ch.get(`${o.i}\u0000${d.name}`);
      if (w) changes.set(d.id, w);
    }
    const values = match(o.values, defs);
    const lacks = new Set([...lacking(o, defs, own)].filter((id) => !values.has(id)));
    out.push({ thing, name: o.name || o.object || "（名前なし）", rec: o, values, changes, lacks });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, "ja", { numeric: true }) || (a.thing < b.thing ? -1 : 1));
}

export interface PartBoard {
  unit: StepUnit;
  starts: number[];
  /** 数える状態（可動部の状態の順、選べない状態、記録なし）。 */
  states: string[];
  /** 状態 → ますごとの対象物の数。 */
  counts: Map<string, number[]>;
  /** 状態ごとの平常との差（記録なしは除く）。 */
  trends: TrendRow[];
  changes: PartChange[];
  things: number;
  records: number;
}

/** 可動部 1 つの状態の推移（対象物はますごとに最後の記録で 1 回）。start・end は期間（null は記録の最初・最後）。 */
export function partBoard(recs: PartRec[], part: PartDef, unit: "day" | "week", start: number | null, end: number | null, turn = TURN): PartBoard {
  const board: PartBoard = { unit, starts: [], states: [], counts: new Map(), trends: [], changes: [], things: 0, records: 0 };
  const seen = [...recs].sort(order);
  const said = seen.map((o) => ({ o, v: match(o.values, [part]).get(part.id) }));
  const inside = said.filter(({ o }) => (start === null || o.t >= start) && (end === null || o.t <= end));
  board.records = inside.length;
  if (!inside.length) return board;
  const first = bucketStart(start ?? inside[0].o.t, unit);
  const last = bucketStart(end ?? inside[inside.length - 1].o.t, unit);
  const starts = [first];
  while (starts.length < MAX_STEPS && addStep(starts[starts.length - 1], unit, 1) <= last) starts.push(addStep(starts[starts.length - 1], unit, 1));
  board.starts = starts;
  const latest = new Map<string, { o: PartRec; v: PartValue | undefined; step: number }>();
  for (const x of inside) {
    const step = bucketStart(x.o.t, unit);
    latest.set(`${x.o.thing}\u0000${step}`, { ...x, step });
  }
  board.things = new Set([...latest.values()].map((x) => x.o.thing)).size;
  const met = [...latest.values()].map((x) => x.v?.state ?? "").filter((s) => s && !part.states.includes(s));
  const states = [...part.states, ...new Set(met)];
  const unsaid = [...latest.values()].some((x) => !x.v?.state);
  board.states = [...states, ...(unsaid ? [UNSAID] : [])];
  for (const s of board.states) board.counts.set(s, starts.map(() => 0));
  const index = new Map(starts.map((t, i) => [t, i]));
  for (const x of latest.values()) {
    const i = index.get(x.step);
    if (i !== undefined) board.counts.get(x.v?.state || UNSAID)![i]++;
  }
  if (part.states.length) {
    const items = [...latest.values()].filter((x) => x.v?.state).map((x) => ({ key: x.v!.state, label: x.v!.state, t: x.o.t, i: x.o.i }));
    const found = new Map(trendsOf(items, unit, end ?? inside[inside.length - 1].o.t, BASELINE).list.map((t) => [t.key, t]));
    board.trends = states.map((s) => found.get(s) ?? { key: s, label: s, counts: Array(BASELINE + 1).fill(0), rows: Array.from({ length: BASELINE + 1 }, () => []), normal: 0, spread: 1, score: 0, surge: false, latest: 0, change: 0 });
  }
  board.changes = partChanges(seen, [part], start, turn);
  return board;
}

// ---- 分類と平面図 --------------------------------------------------------------------------------------

/** 分類の道 → その分類の平面図（その分類になければ近い上の分類の）。 */
export interface PlanBook {
  /** 分類（「 > 」でつないだ道）→ 自分の平面図の可動部。 */
  plans: Map<string, PartDef[]>;
  /** 既知の個体（分類体系の個体の表 TBL_TAXONOMY_MEMBER の行。1 つも自分の平面図がなければ空でよい）。 */
  members?: PlanMember[];
}
/** 既知の個体。defs は自分の平面図（分類の写し）の可動部。null なら分類の平面図を使う。 */
export interface PlanMember {
  id: string;
  /** 個体の分類の道。 */
  path: string[];
  name: string;
  aliases: string[];
  defs: PartDef[] | null;
}
const SPLIT = /\s*[>›＞]\s*/;
export const kindPath = (kind: string) => String(kind ?? "").split(SPLIT).map((s) => s.trim()).filter(Boolean);
const kindKey = (path: string[]) => path.join(" > ");

/** 分類の平面図（自分のもの、なければ近い上の分類のもの）と、その分類の道。 */
export function planAt(book: PlanBook, kind: string): { defs: PartDef[]; at: string } | null {
  const path = kindPath(kind);
  for (let d = path.length; d > 0; d--) {
    const k = kindKey(path.slice(0, d));
    const defs = book.plans.get(k);
    if (defs) return { defs, at: k };
  }
  return null;
}

/** 個体の名前を比べる形（全角・半角、大文字・小文字、空白の違いを見ない。MIKAGE の same_name）。 */
export const sameName = (name: string) => String(name ?? "").normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();

const byName = new WeakMap<PlanMember[], Map<string, { m: PlanMember; own: boolean }[]>>();
function namesOf(members: PlanMember[]) {
  let out = byName.get(members);
  if (!out) {
    byName.set(members, (out = new Map()));
    for (const m of members) {
      for (const [k, name] of [m.name, ...m.aliases].entries()) {
        const key = sameName(name);
        if (key) out.set(key, [...(out.get(key) ?? []), { m, own: k === 0 }]);
      }
    }
  }
  return out;
}

/** 記録の対象物の名前（別名も）・種別・個体 ID → 既知の個体（MIKAGE の MemberIds.find と同じ決まり。1 つに決まらなければ null）。 */
export function memberOf(book: PlanBook, kind: string, name: string, memberId = ""): PlanMember | null {
  const members = book.members ?? [];
  let hits = sameName(name) ? namesOf(members).get(sameName(name)) ?? [] : [];
  const known = memberId ? members.find((m) => m.id === memberId) ?? null : null;
  if (known && hits.some((h) => h.m === known)) return known;
  const path = kindKey(kindPath(kind));
  if (path) hits = hits.filter((h) => under(kindKey(h.m.path), path) || under(path, kindKey(h.m.path)));
  if (hits.some((h) => h.own)) hits = hits.filter((h) => h.own);
  const exact = hits.filter((h) => kindKey(h.m.path) === path);
  const found = new Set((exact.length ? exact : hits).map((h) => h.m));
  if (found.size === 1) return [...found][0];
  // 名前を変えたあとの記録は、個体 ID が指す個体
  return found.size ? null : known;
}

/** 記録の対象物の平面図: 個体（名前・別名か個体 ID で）が自分の平面図を持てばそれ（member は個体名）、なければ分類の平面図（member は ""）。 */
export function planFor(book: PlanBook, kind: string, name: string, memberId = ""): { defs: PartDef[]; at: string; member: string } | null {
  if (!kindPath(kind).length) return null;
  const m = book.members?.length ? memberOf(book, kind, name, memberId) : null;
  if (m?.defs) return { defs: m.defs, at: kindKey(m.path), member: m.name };
  const p = planAt(book, kind);
  return p ? { ...p, member: "" } : null;
}

/** 記録の対象物が持つ可動部（個体の平面図が先）。 */
export const partsOf = (book: PlanBook, o: PartRec): PartDef[] => planFor(book, o.kind, o.name, o.member)?.defs ?? [];

/** いくつかの平面図の可動部を 1 つの並びに（ID か名前で 1 回ずつ。あとの平面図だけの状態・数値は足す。MIKAGE の joined_parts）。 */
export function joinedParts(plans: PartDef[][]): PartDef[] {
  const out: PartDef[] = [];
  for (const p of plans.flat()) {
    const i = out.findIndex((d) => d.id === p.id) >= 0 ? out.findIndex((d) => d.id === p.id) : out.findIndex((d) => d.name === p.name);
    if (i < 0) {
      out.push(p);
      continue;
    }
    const had = out[i];
    const more = p.states.filter((s) => !had.states.includes(s));
    const colors = had.states.map((_s, k) => had.colors[k] ?? "");
    out[i] = {
      ...had,
      ...(more.length ? { states: [...had.states, ...more], colors: [...colors, ...more.map((s) => colorOf(p, s))] } : {}),
      ...(p.valueName && !had.valueName ? { valueName: p.valueName, valueUnit: p.valueUnit } : {}),
    };
  }
  return out;
}

/** 分類 cls の対象物の可動部（記録するもの）: 分類の平面図のものと、同じ平面図を使う分類の個体だけが持つもの（MIKAGE の class_parts）。 */
export function classParts(book: PlanBook, cls: string): PartDef[] {
  const plan = planAt(book, cls);
  const own = (book.members ?? []).filter((m) => m.defs && under(kindKey(m.path), cls) && planAt(book, kindKey(m.path))?.at === plan?.at);
  return joinedParts([plan?.defs ?? [], ...own.map((m) => m.defs!)].map((defs) => defs.filter(records)));
}

/** 分類 kind（とその下）の記録か。 */
export function under(kind: string, cls: string): boolean {
  const a = kindPath(kind);
  const b = kindPath(cls);
  return b.length > 0 && b.length <= a.length && b.every((x, i) => x === a[i]);
}

/** 記録のある分類のうち、平面図（記録する可動部）のあるもの。個体だけが平面図を持つ分類も。記録の多い順（[道, 記録の数]）。 */
export function classesWithParts(book: PlanBook, recs: { kind: string; name?: string; member?: string }[]): [string, number][] {
  const counts = new Map<string, number>();
  const has = new Map<string, boolean>();
  for (const r of recs) {
    const p = planAt(book, r.kind) ?? planFor(book, r.kind, r.name ?? "", r.member);
    if (!p) continue;
    if (!has.has(p.at)) has.set(p.at, classParts(book, p.at).length > 0);
    if (has.get(p.at)) counts.set(p.at, (counts.get(p.at) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "ja"));
}

/** 対象物の前の言い方（船舶・艦船は船首、航空機は機首、ほかは前）。 */
export const frontOf = (kind: string) => ({ 船舶: "船首", 艦船: "船首", 航空機: "機首" } as Record<string, string>)[kindPath(kind)[0] ?? ""] ?? "前";
