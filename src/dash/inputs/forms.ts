// 入力の部品の 3 段目（観測記録の直し・通報・撮像依頼（簡易）・衛星の障害情報）の値の作り方。DOM なし（単体テストが読む）。
import { msOfText } from "../../core/zone";

// ---- 観測記録の直し ----------------------------------------------------------------------------------

/** 直す値（変えるものだけ。備考は null なら変えない、"" なら消す）。 */
export function changeOf(v: { kind: string; activity: string; confidence: string; quantity: string; name: string; note: string | null }): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  if (v.kind) out.kind = v.kind;
  if (v.activity) out.activity = v.activity;
  if (v.confidence) out.confidence = v.confidence;
  if (v.quantity.trim()) out.quantity = Number(v.quantity);
  if (v.name.trim()) out.name = v.name.trim();
  if (v.note !== null) out.note = v.note;
  return out;
}

/** 選び直したあとも同じ記録を含むか（選択を広げた・狭めた。含まなければ別の記録）。 */
export const sameTarget = (before: string[], after: string[]): boolean => before.some((id) => after.includes(id));

/** 数量の欄（空は変えない）が 1 以上の整数か。 */
export const quantityOk = (text: string): boolean => !text.trim() || (Number.isInteger(Number(text)) && Number(text) >= 1);

// ---- 通報 ------------------------------------------------------------------------------------------

/** 通報の書式（MIKAGE の state）。 */
export interface AlertFormatInfo {
  name: string;
  clipboard: boolean;
  file: boolean;
}

/** 読み直したあとの行（直した行は、元の行が変わっていなければ残す）。 */
export function keepLines(before: { id: string; line: string }[], lines: string[], after: { id: string; line: string }[]): string[] {
  const edited = new Map(before.map((x, i) => [x.id, { from: x.line, to: lines[i] ?? x.line }]));
  return after.map((x) => {
    const e = edited.get(x.id);
    return e && e.from === x.line ? e.to : x.line;
  });
}

/** 「記録してコピー」の出し先（書式のとおり）。 */
export function outputsOf(f: AlertFormatInfo | undefined, log: boolean): string {
  const out = [...(log ? ["通報の表"] : []), ...(f?.clipboard ? ["クリップボード"] : []), ...(f?.file ? ["ファイル"] : [])];
  return out.length ? out.join("・") : "出力先なし";
}

// ---- 撮像依頼（簡易） --------------------------------------------------------------------------------

/** 衛星の木（撮像計画と同じ。葉の key を送る）。 */
export interface SatNode {
  key: string;
  name: string;
  children?: SatNode[];
}

/** 木の葉の key（その下すべて）。 */
export function leavesOf(n: SatNode): string[] {
  return n.children ? n.children.flatMap(leavesOf) : [n.key];
}

/** 日（YYYY-MM-DD）に days を足す。 */
export function addDays(day: string, days: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return day;
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** 選んだ衛星の言葉（すべて選んだまとまりはその名前。何も選ばなければ「指定なし」）。 */
export function satText(tree: SatNode[], keys: Set<string>): string {
  if (!keys.size) return "指定なし（どの衛星でも）";
  const names: string[] = [];
  const walk = (n: SatNode) => {
    if (leavesOf(n).every((k) => keys.has(k))) names.push(n.name);
    else n.children?.forEach(walk);
  };
  tree.forEach(walk);
  return names.join("・");
}

// ---- 衛星の障害情報 ------------------------------------------------------------------------------------

/** 障害（MIKAGE の value_of と同じ形。日時は ms）。 */
export interface OutageValue {
  id?: string;
  target?: string;
  forSystem: boolean;
  satellite: string;
  sensor: string;
  mode: string;
  system: string;
  reason: string;
  start: number | null;
  expected: number | null;
  recovered: number | null;
  stop: boolean;
  closed: string[];
  maxOffNadir: number | null;
  maxPerDay: number | null;
  scenesPerPass: number | null;
  minInterval: number | null;
  ordersPerDay: number | null;
  scenesPerDay: number | null;
  noNight: boolean;
  other: string;
  note: string;
  status?: string;
  open?: boolean;
  impacts?: string;
  short?: string;
}

/** 上限（役割・言葉・単位・整数か・システムだけか）。MIKAGE の障害のフォームと同じ並び。 */
export const LIMITS: [keyof OutageValue, string, string, boolean, boolean][] = [
  ["ordersPerDay", "1 日の件数の上限", "件", true, true],
  ["scenesPerDay", "1 日の枚数の上限", "枚", true, true],
  ["maxOffNadir", "オフナディア角の上限", "°", false, false],
  ["maxPerDay", "1 日の撮像回数の上限", "回", true, false],
  ["scenesPerPass", "1 パスのシーン数の上限", "シーン", true, false],
  ["minInterval", "撮像間隔の下限", "分", false, false],
];

/** 上限の欄 → 値（空はなし: null）。読めなければ理由（bad）。 */
export function limitOf(text: string, label: string, whole: boolean): { value: number | null; bad: string } {
  const t = text.normalize("NFKC").trim();
  if (!t) return { value: null, bad: "" };
  if (!/^\d+(\.\d+)?$/.test(t)) return { value: null, bad: `${label}は 0 以上の数で入力` };
  if (whole && !Number.isInteger(Number(t))) return { value: null, bad: `${label}は整数で入力` };
  return { value: Number(t), bad: "" };
}

/** 新しい障害（発生日時は今の分）。 */
export const blankOutage = (now: number): OutageValue => ({
  forSystem: false, satellite: "", sensor: "", mode: "", system: "", reason: "", start: Math.floor(now / 60_000) * 60_000, expected: null, recovered: null,
  stop: false, closed: [], maxOffNadir: null, maxPerDay: null, scenesPerPass: null, minInterval: null, ordersPerDay: null, scenesPerDay: null, noNight: false, other: "", note: "",
});

/** 日時の欄（YYYY-MM-DD HH:MM。空はなし: null）→ ms。読めなければ undefined。 */
export function timeOf(text: string): number | null | undefined {
  if (!text.trim()) return null;
  const ms = msOfText(text.trim());
  return ms === null ? undefined : ms;
}

/** 直すときに送る項目: 開いたときと違うものだけ（開いている間にほかの人が直した項目を、前の値に戻さない）。 */
export function changesOf<T extends object>(now: T, opened: T): Partial<T> {
  const out = { ...now } as Partial<T>;
  for (const k of Object.keys(now) as (keyof T)[]) if (JSON.stringify(now[k]) === JSON.stringify(opened[k])) delete out[k];
  return out;
}

/** 保存した（読み直した）値を欄に: 送ったときのままの欄は今の値に、答えを待つ間に直した欄は残す。 */
export function keepTyped<T extends object>(now: T, sent: T, saved: T): T {
  const out = { ...saved };
  for (const k of Object.keys(now) as (keyof T)[]) if (JSON.stringify(now[k]) !== JSON.stringify(sent[k])) out[k] = now[k];
  return out;
}

/** 保存のあとに空にする欄: 送った値のままなら empty に、答えを待つ間に打ち直していれば残す（setState に渡す）。 */
export const unlessTyped = <T,>(sent: T, empty: T) => (now: T): T => (now === sent ? empty : now);

// ---- 引き継ぎメモの期間 ------------------------------------------------------------------------------

/** 期間の 2 つの欄の文字。 */
export interface PeriodTexts {
  start: string;
  end: string;
}

/**
 * 作成に使う期間: 手で直していない（入れた文字 given のままの）欄は、始まりは前回のメモの終わり（start。読み直したもの）、終わりは今（end）。
 * 直した欄はその日時。ページは何時間も開いたままなので、開いたときの「今」のままにしない。読めない日時があれば undefined。
 */
export function periodOf(texts: PeriodTexts, given: PeriodTexts, start: number, end: number): { start: number; end: number } | undefined {
  const s = texts.start === given.start ? start : msOfText(texts.start);
  const e = texts.end === given.end ? end : msOfText(texts.end);
  return s === null || e === null ? undefined : { start: s, end: e };
}
