// 日時の列の引き算の見張り。日時は SQLite に文字「YYYY-MM-DD HH:MM:SS」で入るため、`REG_TIME - ACQ_TIME` は
// 文字の頭の数（年）どうしの引き算になり、黙って 0 などになる。見つけたら注意を出し、DAYS_BETWEEN(始め, 終わり) に直す。
// DOM なし（単体テストが読む）。
import { fold, spans, tokName, type Span } from "./text";

/** 日時の列どうしの引き算 1 つ。 */
export interface DateMinus {
  /** SQL の中の位置（左の列の始め〜右の列の終わり）。 */
  start: number;
  end: number;
  /** 書いたままの文字（「REG_TIME - ACQ_TIME」）。 */
  text: string;
  /** 直した形（「DAYS_BETWEEN(ACQ_TIME, REG_TIME)」）。 */
  fix: string;
}

/** 列の名前の前に来てよい字句（ここで式が始まる）: 括弧・カンマ・キーワード・比べる記号・文の始め。 */
function opensExpression(t: Span | undefined): boolean {
  if (!t) return true;
  if (t[0] === "kw") return t[1] !== "COLLATE";
  if (t[0] === "punct") return t[1] === "(" || t[1] === ",";
  if (t[0] === "op") return ["=", "==", "<", ">", "<=", ">=", "<>", "!="].includes(t[1]);
  return false;
}

/** 列の名前の後ろに来てよい字句（引き算より強く結ぶ * / % || -> ( . は不可）。 */
function closesOperand(t: Span | undefined): boolean {
  if (!t) return true;
  if (t[0] === "other") return t[1] === "+" || t[1] === "-";
  if (t[0] === "punct") return t[1] === ")" || t[1] === "," || t[1] === ";";
  if (t[0] === "op") return ["=", "==", "<", ">", "<=", ">=", "<>", "!="].includes(t[1]);
  return t[0] === "kw";
}

const isName = (t: Span | undefined) => !!t && (t[0] === "word" || t[0] === "qid");

/** i から始まる列の参照（「名前」か「別名.名前」）の終わりの字句の番号と、列の名前。列でなければ null。 */
function columnAt(toks: Span[], i: number): { last: number; name: string } | null {
  if (!isName(toks[i])) return null;
  if (toks[i + 1]?.[0] === "punct" && toks[i + 1][1] === "." && isName(toks[i + 2])) return { last: i + 2, name: tokName(toks[i + 2][0], toks[i + 2][1]) };
  return { last: i, name: tokName(toks[i][0], toks[i][1]) };
}

/**
 * SQL の中の、日時の列どうしの引き算（`a - b` の a・b がともに日時の列）。isDate は列の名前が日時の列か。
 * 掛け算などと混ざった式（`x * a - b`・`a - b * 2`）は、引き算の両側が列そのものでないので数えない。
 */
export function dateMinus(sql: string, isDate: (name: string) => boolean): DateMinus[] {
  const toks = spans(sql);
  if (!toks) return [];
  const out: DateMinus[] = [];
  for (let i = 0; i < toks.length; i++) {
    if (!opensExpression(toks[i - 1])) continue;
    const left = columnAt(toks, i);
    if (!left || !isDate(left.name)) continue;
    const minus = toks[left.last + 1];
    if (!minus || minus[0] !== "other" || minus[1] !== "-") continue;
    const right = columnAt(toks, left.last + 2);
    if (!right || !isDate(right.name) || !closesOperand(toks[right.last + 1])) continue;
    const start = toks[i][2];
    const end = toks[right.last][3];
    const a = sql.slice(start, toks[left.last][3]);
    const b = sql.slice(toks[left.last + 2][2], end);
    out.push({ start, end, text: sql.slice(start, end), fix: `DAYS_BETWEEN(${b}, ${a})` });
    i = right.last;
  }
  return out;
}

/** 見つけた引き算を DAYS_BETWEEN に直した SQL。 */
export function fixDateMinus(sql: string, found: DateMinus[]): string {
  let out = sql;
  for (const f of [...found].sort((x, y) => y.start - x.start)) out = out.slice(0, f.start) + f.fix + out.slice(f.end);
  return out;
}

/** 名前の集まり → isDate（SQLite と同じく a〜z だけ大文字・小文字を問わない）。 */
export function dateNames(names: Iterable<string>): (name: string) => boolean {
  const set = new Set([...names].map(fold));
  return (name) => set.has(fold(name));
}
