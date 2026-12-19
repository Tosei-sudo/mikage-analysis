// 色のルール（表・グラフ・地図）: 列の値を比べて、文字と背景の色を決める（式なしで）。DOM なし（単体テストが読む）。
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import { cellText } from "../sql/csv";
import type { Look } from "./script";
import type { CellOp, CellRule } from "./model";

const NUM = /^\s*-?\d+(\.\d+)?([eE][-+]?\d+)?\s*$/;
const numOf = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : typeof v === "bigint" ? Number(v) : typeof v === "string" && NUM.test(v) ? Number(v) : null;

/** 値 v が target と op か（数どうしは数として、ほかは文字として。空の値は「と違う」だけ合う）。 */
export function ruleMatches(v: SqlValue | undefined, op: CellOp, target: string): boolean {
  if (v === null || v === undefined) return op === "!=" && target.trim() !== "";
  const text = cellText(v);
  if (op === "contains") return target !== "" && text.includes(target);
  const a = numOf(v);
  const b = numOf(target);
  const d = a !== null && b !== null ? a - b : text < target ? -1 : text > target ? 1 : 0;
  switch (op) {
    case ">": return d > 0;
    case ">=": return d >= 0;
    case "<": return d < 0;
    case "<=": return d <= 0;
    case "=": return d === 0;
    case "!=": return d !== 0;
  }
}

/**
 * 行ごとの見た目（色のルールから。合うものがなければ null）。行全体のルールは行の文字・背景、ほかはその列のマスの色。
 * 上から順に、最初に合ったルールの色（同じ行・同じマスに後のルールは重ねない）。
 */
export function ruleLooks(rules: CellRule[] | undefined, columns: string[], rows: SqlValue[][]): (Look | null)[] | null {
  if (!rules?.length) return null;
  const at = rules.map((r) => columns.indexOf(r.column));
  if (at.every((i) => i < 0)) return null;
  return rows.map((row) => {
    let look: Look | null = null;
    rules.forEach((r, k) => {
      const i = at[k];
      if (i < 0 || !ruleMatches(row[i], r.op, r.value)) return;
      look ??= {};
      if (r.row) {
        if (look.color === undefined && look.background === undefined) {
          if (r.color) look.color = r.color;
          if (r.background) look.background = r.background;
        }
      } else {
        look.cells ??= {};
        if (!look.cells[r.column]) look.cells[r.column] = { ...(r.color ? { color: r.color } : {}), ...(r.background ? { background: r.background } : {}) };
      }
    });
    return look;
  });
}

/** 印（グラフの棒・点、地図の記録）の色: 行の見た目のうち最初の色（文字の色、なければ背景の色）。 */
export function markColor(look: Look | null | undefined): string | undefined {
  if (!look) return undefined;
  if (look.color || look.background) return look.color || look.background;
  for (const c of Object.values(look.cells ?? {})) if (c.color || c.background) return c.color || c.background;
  return undefined;
}

/** 式の見た目を色のルールの上に重ねる（式が決めたものが勝つ）。 */
export function mergeLooks(base: (Look | null)[] | null, over: (Look | null)[] | null): (Look | null)[] | null {
  if (!base) return over;
  if (!over) return base;
  return base.map((b, i) => {
    const o = over[i] ?? null;
    if (!b) return o;
    if (!o) return b;
    return { ...b, ...o, cells: { ...b.cells, ...o.cells } };
  });
}
