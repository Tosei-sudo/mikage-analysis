// 可動部: 分類の平面図（分類体系の PART_PLAN。既知の個体が自分の平面図を持てばそれ）の可動部ごとに、観測記録の可動部（TBL_OBS_PART、記録 ID で記録に結ぶ）を
// いまの一覧（対象物 × 可動部の最新の状態・角度・レール上の位置、前の記録から変わったところに ●）・状態の推移（日・週ごとの対象物の数の積み上げと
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
/** レールの上をこれだけ（%）動けば変わったとみなす（移動部品）。 */
export const MOVE = 10;
/** 位置が定位置にこれだけ（%）近ければ、その定位置にいる。 */
const AT_PLACE = 0.5;
/** 状態の推移のますの数の上限（1 年分の日）。 */
export const MAX_STEPS = 400;

export interface PartDef {
  id: string;
  name: string;
  states: string[];
  colors: string[];
  /** rect・circle・turn（角度を記録する）・rail（移動部品: レール上の位置を記録する）。 */
  shape: string;
  /**
   * 平面図での場所（前が右、y は下）。四角 [x, y, 幅, 高さ]・丸 [中心 x, y, 半径]・回る部品 [軸 x, y, 長さ]・
   * 移動部品 [x0, y0, x1, y1, …]（レールの折れ線、0% の端から）。置いていなければ空。
   */
  at: number[];
  /** 移動部品の腕の長さ（0 は腕なし。あれば角度も記録する）。 */
  arm: number;
  /** 移動部品の大きさ（レールに沿う長さ・幅）。 */
  body: [number, number];
  /** 位置の記録がないときに描く位置（%）。 */
  stand: number;
  /** レールの端の名前（0%・100%。"" はなし）。 */
  ends: [string, string];
  /** レールの全長（m。0 は % だけ）。 */
  lengthM: number;
  /** 定位置（名前・%。位置の順）。 */
  stops: [string, number][];
  valueName: string;
  valueUnit: string;
  /** 回る部品・移動部品の腕: 角度の記録がないときに描く角度（度）。 */
  rest: number;
}
/** 分類の平面図（輪郭と可動部。描き方は parts-plan.ts）。 */
export interface PartPlan {
  /** 輪郭の角（なければ空）。 */
  outline: [number, number][];
  defs: PartDef[];
}
const COLOR = /^#[0-9a-fA-F]{6}$/;

/** 状態の色（自分の色・よく使う状態の色・並びの既定の色。選べない状態は灰色）。 */
export function colorOf(d: PartDef, state: string): string {
  const i = d.states.indexOf(state);
  if (i < 0) return STATE_COLORS[state] ?? OTHER_STATE_COLOR;
  return d.colors[i] || STATE_COLORS[state] || DEFAULT_STATE_COLORS[i] || OTHER_STATE_COLOR;
}
/** 記録するものがあるか（状態・角度・位置・数値。ないものは目印）。 */
export const records = (d: PartDef) => Boolean(d.states.length || d.shape === "turn" || d.shape === "rail" || d.valueName);

const words = (v: unknown): string[] => {
  const list = typeof v === "string" ? v.split(/[,、，\n]/) : Array.isArray(v) ? v : [];
  return [...new Set(list.filter((x): x is string => typeof x === "string").map((x) => x.trim()).filter(Boolean))];
};
const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

const positive = (v: unknown) => (isNum(v) && v > 0 ? v : 0);
const clamp = (v: number) => Math.min(100, Math.max(0, v));

/** 部品の場所（形に合う数の並びで、大きさがあるものだけ。合わなければ置いていないことにして空）。 */
function placeOf(shape: string, written: unknown): number[] {
  let at: unknown[] = Array.isArray(written) ? written : [];
  if (shape === "rail" && at.length && at.every((v) => Array.isArray(v) && v.length === 2)) at = at.flat();
  if (!at.every(isNum)) return [];
  if (shape === "rail") return at.length >= 4 && at.length % 2 === 0 && at.some((v, i) => i > 1 && v !== at[i - 2]) ? at : [];
  const round = shape === "circle" || shape === "turn";
  return at.length === (round ? 3 : 4) && at[2] > 0 && (round || at[3] > 0) ? at : [];
}

/** 移動部品の定義（大きさ・腕・端の名前・全長・定位置）。ほかの形は既定の値。 */
function railOf(p: Record<string, unknown>): Pick<PartDef, "arm" | "body" | "stand" | "ends" | "lengthM" | "stops"> {
  const rail = p.shape === "rail";
  const body = Array.isArray(p.body) && p.body.length === 2 && p.body.every((v) => isNum(v) && v > 0) ? (p.body as [number, number]) : null;
  const ends = Array.isArray(p.ends) && p.ends.length === 2 ? p.ends.map((e) => (typeof e === "string" ? e.trim().slice(0, 50) : "")) : ["", ""];
  const stops = new Map<string, number>();
  for (const s of rail && Array.isArray(p.stops) ? p.stops : []) {
    if (!Array.isArray(s) || s.length !== 2 || typeof s[0] !== "string" || !isNum(s[1]) || s[1] < 0 || s[1] > 100) continue;
    const name = s[0].trim().slice(0, 50);
    if (name && !stops.has(name)) stops.set(name, s[1]);
  }
  return {
    arm: rail ? positive(p.arm) : 0, body: (rail && body) || [26, 18], stand: rail && isNum(p.stand) ? clamp(p.stand) : 50,
    ends: rail ? [ends[0], ends[1]] : ["", ""], lengthM: rail ? positive(p.length) : 0, stops: [...stops].sort((a, b) => a[1] - b[1]).slice(0, 20),
  };
}

/** 平面図（PART_PLAN の JSON: {outline, parts}。並びだけなら parts）→ 輪郭と可動部（名前のないもの・同じ名前は除く）。読めなければ null。 */
export function planOf(v: unknown): PartPlan | null {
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
    const shape = p.shape === "circle" || p.shape === "turn" || p.shape === "rail" ? p.shape : "rect";
    out.push({
      id, name, states, colors, shape, at: placeOf(shape, p.at), rest: isNum(p.rest) ? p.rest : 0, ...railOf(p),
      valueName: valueName.slice(0, 50), valueUnit: valueUnit.slice(0, 20),
    });
  }
  const corners = (Array.isArray(x.outline) ? x.outline : []).filter((c): c is [number, number] => Array.isArray(c) && c.length === 2 && c.every(isNum));
  const outline = corners.length >= 3 ? corners : [];
  return out.length || outline.length ? { outline, defs: out } : null;
}

// ---- 移動部品のレール（MIKAGE の core/obs/parts.py の along・places・place_at・end_names・pos_text と同じ） --------------

/** レールの角（0% の端から）。 */
export function railPoints(d: PartDef): [number, number][] {
  const out: [number, number][] = [];
  if (d.shape === "rail") for (let i = 0; i + 1 < d.at.length; i += 2) out.push([d.at[i], d.at[i + 1]]);
  return out;
}

/** レールの位置（%。null は記録がないときに描く位置）の x・y と、そこでのレールの向き（度）。折れ線の長さに沿う。 */
export function along(d: PartDef, pos: number | null = null): [number, number, number] {
  const points = railPoints(d);
  const legs = points.slice(1).map((b, i) => ({ a: points[i], b, d: Math.hypot(b[0] - points[i][0], b[1] - points[i][1]) })).filter((s) => s.d > 0);
  let left = (legs.reduce((s, x) => s + x.d, 0) * clamp(pos ?? d.stand)) / 100;
  let at: [number, number, number] = points.length ? [points[0][0], points[0][1], 0] : [0, 0, 0];
  for (const s of legs) {
    const t = Math.min(1, left / s.d);
    at = [s.a[0] + (s.b[0] - s.a[0]) * t, s.a[1] + (s.b[1] - s.a[1]) * t, (Math.atan2(s.b[1] - s.a[1], s.b[0] - s.a[0]) * 180) / Math.PI];
    if (left <= s.d) break;
    left -= s.d;
  }
  return at;
}

/** 名前のある位置（名前を付けた端「閉」「陸側の端」と定位置）。位置の順。 */
export function places(d: PartDef): [string, number][] {
  const [first, last] = d.ends.map((e) => (e.endsWith("側") ? `${e}の端` : e));
  const ends = ([[first, 0], [last, 100]] as [string, number][]).filter(([n, p]) => n && !d.stops.some(([, q]) => Math.abs(p - q) <= AT_PLACE));
  return [...ends, ...d.stops].sort((a, b) => a[1] - b[1]);
}

/** 位置にある定位置の名前（"" はなし）。 */
export function placeAt(d: PartDef, pos: number): string {
  const near = places(d).filter(([, p]) => Math.abs(pos - p) <= AT_PLACE);
  return near.sort((a, b) => Math.abs(pos - a[1]) - Math.abs(pos - b[1]))[0]?.[0] ?? "";
}

/** レールの端の呼び方（0%・100%）: 付けた名前、なければ平面図での向き（船尾側・船首側、左側・右側）。 */
export function endNames(d: PartDef, front = "前"): [string, string] {
  const points = railPoints(d);
  if (!points.length) return d.ends;
  const dx = points.at(-1)![0] - points[0][0];
  const dy = points.at(-1)![1] - points[0][1];
  const flat = Math.abs(dx) >= Math.abs(dy);
  const pair = flat ? [`${BACKS[front] ?? "後ろ"}側`, `${front || "前"}側`] : ["左側", "右側"];
  if ((flat ? dx : dy) < 0) pair.reverse();
  return [d.ends[0] || pair[0], d.ends[1] || pair[1]];
}

/** 位置の言葉（65%・全長があれば 65%（156 m）・定位置なら 格納位置（0%））。 */
export function posText(pos: number | null, d?: PartDef): string {
  if (pos === null) return "";
  const percent = `${short(pos)}%`;
  const name = d ? placeAt(d, pos) : "";
  if (name) return `${name}（${percent}）`;
  return d && d.lengthM > 0 ? `${percent}（${short((pos * d.lengthM) / 100)} m）` : percent;
}

/** 記録が言っている可動部の値（状態・位置・角度・数値。何も言っていなければ持たない）。 */
export interface PartValue {
  id: string;
  name: string;
  state: string;
  angle: number | null;
  value: number | null;
  /** 移動部品のレール上の位置（レールの端から 0〜100%）。 */
  pos: number | null;
}
export const says = (v: PartValue) => Boolean(v.state) || v.angle !== null || v.value !== null || v.pos !== null;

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

/** 位置がレールの MOVE % 以上動いたか（両方が言っているとき）。 */
export const moved = (now: PartValue, before: PartValue) => now.pos !== null && before.pos !== null && Math.abs(now.pos - before.pos) >= MOVE - 1e-9;

/** 前の記録から変わったか（状態・位置が MOVE % 以上・角度が turn 度以上・数値。両方が言っているものだけ）。 */
export function changed(now: PartValue | undefined, before: PartValue | undefined, turn = TURN): boolean {
  if (!now || !before) return false;
  if (now.state && before.state && now.state !== before.state) return true;
  if (moved(now, before)) return true;
  if (now.angle !== null && before.angle !== null && turned(now.angle, before.angle) >= turn) return true;
  return now.value !== null && before.value !== null && Math.abs(now.value - before.value) > 1e-9;
}

const BACKS: Record<string, string> = { 船首: "船尾", 機首: "機尾" };

/** 角度の言葉（前・後ろ・右 30°・左 45°。front があれば「船首から右 30°」「船首方向」）。 */
export function angleText(a: number | null, front = ""): string {
  if (a === null) return "";
  const d = ((Math.round(a) % 360) + 360) % 360;
  const named = front && front !== "前";
  if (d === 0) return named ? `${front}方向` : "前";
  if (d === 180) return named ? `${BACKS[front] ?? "後ろ"}方向` : "後ろ";
  const side = d < 180 ? `右 ${d}°` : `左 ${360 - d}°`;
  return named ? `${front}から${side}` : side;
}
const short = (v: number) => v.toFixed(1).replace(/\.0$/, "");

/** 言っていないところ（状態・位置・角度・数値）は前の値のまま（次の記録と比べる値）。 */
export const carried = (v: PartValue, before: PartValue | undefined): PartValue => ({
  id: v.id, name: v.name, state: v.state || before?.state || "", angle: v.angle ?? before?.angle ?? null, value: v.value ?? before?.value ?? null,
  pos: v.pos ?? before?.pos ?? null,
});

/** どう変わったか（閉→開・位置 30%→65%・角度 前→右 30°・数値 10→20）。d はその可動部（定位置の名前と m のため）。 */
export function changeText(before: PartValue, now: PartValue, turn = TURN, d?: PartDef): string {
  const bits: string[] = [];
  if (now.state && before.state && now.state !== before.state) bits.push(`${before.state}→${now.state}`);
  if (moved(now, before)) bits.push(`位置 ${posText(before.pos, d)}→${posText(now.pos, d)}`);
  if (now.angle !== null && before.angle !== null && turned(now.angle, before.angle) >= turn) bits.push(`角度 ${angleText(before.angle)}→${angleText(now.angle)}`);
  if (now.value !== null && before.value !== null && Math.abs(now.value - before.value) > 1e-9) bits.push(`数値 ${short(before.value)}→${short(now.value)}`);
  return bits.join("・");
}

/** 記録の値の言葉（起立・右 30°・仰角 60°、稼働・65%（156 m））。 */
export function valueText(v: PartValue, d?: PartDef): string {
  const bits: string[] = [];
  if (v.state) bits.push(v.state);
  if (v.pos !== null) bits.push(posText(v.pos, d));
  if (v.angle !== null) bits.push(angleText(v.angle));
  if (v.value !== null) bits.push(`${d?.valueName || "数値"} ${short(v.value)}${d?.valueUnit ?? ""}`);
  return bits.join("・");
}

// ---- 記録と可動部の表 --------------------------------------------------------------------------------

/** TBL_OBS_PART の 1 行（記録 ID・可動部 ID・名前・状態・角度・数値・レール上の位置）。 */
export interface PartRow {
  record: string;
  id: string;
  name: string;
  state: string;
  angle: number | null;
  value: number | null;
  pos: number | null;
}

const numOrNull = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
/** 表の行 → 可動部の値（名前のない行・何も言っていない行は除く）。 */
export function partRowOf(record: unknown, id: unknown, name: unknown, state: unknown, angle: unknown, value: unknown, pos: unknown = null): PartRow | null {
  const r = String(record ?? "").trim();
  const n = String(name ?? "").trim();
  if (!r || !n) return null;
  const a = numOrNull(angle);
  const at = numOrNull(pos);
  const out: PartRow = { record: r, id: String(id ?? "").trim(), name: n, state: String(state ?? "").trim(), angle: a === null ? null : ((a % 360) + 360) % 360, value: numOrNull(value), pos: at === null ? null : clamp(at) };
  return says(out) ? out : null;
}

/** 記録 ID → その記録の可動部の値。 */
export function valuesByRecord(rows: PartRow[]): Map<string, PartValue[]> {
  const out = new Map<string, PartValue[]>();
  for (const r of rows) out.set(r.record, [...(out.get(r.record) ?? []), { id: r.id, name: r.name, state: r.state, angle: r.angle, value: r.value, pos: r.pos }]);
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

/** 記録の順（撮像日時、同じならデータの順）。 */
export const order = (a: PartRec, b: PartRec) => a.t - b.t || a.i - b.i;

export interface PartChange {
  rec: PartRec;
  part: string;
  partId: string;
  before: PartValue;
  after: PartValue;
  what: string;
}

/** 前の記録から変わったところ（start より後の記録の。新しい順）。own は記録の対象物が持つ可動部（言い方はそれで）。 */
export function partChanges(recs: PartRec[], defs: PartDef[], start: number | null = null, turn = TURN, own?: OwnParts): PartChange[] {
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
      if (before && changed(v, before, turn) && (start === null || o.t >= start)) out.push({ rec: o, part: d.name, partId: d.id, before, after: v, what: changeText(before, v, turn, ownPart(o, d, own)) });
      was.set(key, carried(v, before));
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
  /** この対象物の平面図での可動部（ownPart）。 */
  parts: Map<string, PartDef>;
}

/** 記録の対象物が持つ可動部（個体の平面図が先。partsOf）。 */
export type OwnParts = (o: PartRec) => PartDef[];

/** defs のうち、その対象物にない可動部の ID（match と同じく ID か名前で）。 */
export function lacking(o: PartRec, defs: PartDef[], own?: OwnParts): Set<string> {
  if (!own) return new Set();
  const has = own(o);
  return new Set(defs.filter((d) => !has.some((h) => h.id === d.id || h.name === d.name)).map((d) => d.id));
}

/** 可動部 d の、その対象物の平面図での定義（レールの全長・定位置・色が分類と違うことがある）。なければ d。 */
export function ownPart(o: PartRec, d: PartDef, own?: OwnParts): PartDef {
  const has = own?.(o) ?? [];
  return has.find((h) => h.id === d.id) ?? has.find((h) => h.name === d.name) ?? d;
}

/** 可動部 part を数える記録（その可動部のない対象物の記録は、値があるときだけ）。 */
export const having = (recs: PartRec[], part: PartDef, own?: OwnParts) =>
  own ? recs.filter((o) => match(o.values, [part]).size > 0 || !lacking(o, [part], own).size) : recs;

/** いまの一覧（期間の中の対象物ごとの最後の記録。変わったかは期間の前の記録とも比べる）。名前の順。 */
export function nowTable(recs: PartRec[], defs: PartDef[], start: number | null, end: number | null, turn = TURN, own?: OwnParts): NowRow[] {
  const seen = recs.filter((o) => end === null || o.t <= end).sort(order);
  const latest = new Map<string, PartRec>();
  for (const o of seen) if (start === null || o.t >= start) latest.set(o.thing, o);
  const ch = new Map(partChanges(seen, defs, null, turn, own).map((c) => [`${c.rec.i}\u0000${c.part}`, c.what]));
  const out: NowRow[] = [];
  for (const [thing, o] of latest) {
    const changes = new Map<string, string>();
    for (const d of defs) {
      const w = ch.get(`${o.i}\u0000${d.name}`);
      if (w) changes.set(d.id, w);
    }
    const values = match(o.values, defs);
    const lacks = new Set([...lacking(o, defs, own)].filter((id) => !values.has(id)));
    out.push({ thing, name: o.name || o.object || "（名前なし）", rec: o, values, changes, lacks, parts: new Map(defs.map((d) => [d.id, ownPart(o, d, own)])) });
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
  /** 分類（「 > 」でつないだ道）→ 自分の平面図。 */
  plans: Map<string, PartPlan>;
  /** 既知の個体（分類体系の個体の表 TBL_TAXONOMY_MEMBER の行。1 つも自分の平面図がなければ空でよい）。 */
  members?: PlanMember[];
}
/** 既知の個体。plan は自分の平面図（分類の写し）。null なら分類の平面図を使う。 */
export interface PlanMember {
  id: string;
  /** 個体の分類の道。 */
  path: string[];
  name: string;
  aliases: string[];
  plan: PartPlan | null;
}
const SPLIT = /\s*[>›＞]\s*/;
export const kindPath = (kind: string) => String(kind ?? "").split(SPLIT).map((s) => s.trim()).filter(Boolean);
const kindKey = (path: string[]) => path.join(" > ");

/** 分類の平面図（自分のもの、なければ近い上の分類のもの）と、その分類の道。 */
export function planAt(book: PlanBook, kind: string): (PartPlan & { at: string }) | null {
  const path = kindPath(kind);
  for (let d = path.length; d > 0; d--) {
    const k = kindKey(path.slice(0, d));
    const plan = book.plans.get(k);
    if (plan) return { ...plan, at: k };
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
export function planFor(book: PlanBook, kind: string, name: string, memberId = ""): (PartPlan & { at: string; member: string }) | null {
  if (!kindPath(kind).length) return null;
  const m = book.members?.length ? memberOf(book, kind, name, memberId) : null;
  if (m?.plan) return { ...m.plan, at: kindKey(m.path), member: m.name };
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
  const own = (book.members ?? []).filter((m) => m.plan && under(kindKey(m.path), cls) && planAt(book, kindKey(m.path))?.at === plan?.at);
  return joinedParts([plan?.defs ?? [], ...own.map((m) => m.plan!.defs)].map((defs) => defs.filter(records)));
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
