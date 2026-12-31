// 編集の「整える」: 段ごとに幅・高さをそろえる、横の隙間を詰める。DOM なし（単体テストが読む）。
import { COLS, MAX_H, STEP, compact, docked, type Panel, type PanelKind } from "./model";

export type Arrange = "widths" | "heights" | "gaps";
export const ARRANGES: [Arrange, string][] = [["widths", "幅をそろえる（段ごとに等分）"], ["heights", "高さをそろえる（段ごとに最も高いパネルに合わせる）"], ["gaps", "横の隙間を詰める"]];

/** 格子のパネルを、上の端（y）が同じものの組に（左から順）。 */
function bands<T extends Panel>(panels: T[]): T[][] {
  const by = new Map<number, T[]>();
  for (const p of panels) if (!docked(p)) by.set(p.y, [...(by.get(p.y) ?? []), p]);
  return [...by.entries()].sort((a, b) => a[0] - b[0]).map(([, list]) => list.sort((a, b) => a.x - b.x));
}

// ---- 幅をそろえる --------------------------------------------------------------------------------------
// 横に切れ目のない段ごとに、縦の列（上下に積んだものは 1 列）を同じ幅にする。列の高さが近ければ、低い列のいちばん下のパネルを
// 伸ばして下の端をそろえる。背の高いパネルが混ざって高さの違う列が並ぶ段は、高さの近いパネルどうしの段に分ける。
// どちらも段の下にすき間を残さず、パネルを読めない幅にしない。

/** 高さが近い（2 段か 1/4 までの違い）。 */
const near = (a: number, b: number): boolean => Math.abs(a - b) <= Math.max(2, Math.max(a, b) / 4);
/** 読める幅の下限（列。もとからこれより細いパネルは、今の幅まで）。ほかの種類は 3。 */
const LEAST: Partial<Record<PanelKind, number>> = { number: 1.5, selector: 1.5, gauge: 2, text: 2 };
const fits = (p: Panel, w: number): boolean => w >= Math.min(p.w, LEAST[p.kind] ?? 3);
/** 幅 w を n 個に等分（刻みに乗らない分は左から）。 */
function share(w: number, n: number): number[] {
  const units = Math.round(w / STEP);
  return Array.from({ length: n }, (_, i) => (Math.floor(units / n) + (i < units % n ? 1 : 0)) * STEP);
}
/** 切れ目（どのパネルもまたがない所）で分ける。 */
function cut<T extends Panel>(ps: T[], at: "x" | "y", size: "w" | "h"): T[][] {
  const out: T[][] = [];
  let end = -1;
  for (const p of [...ps].sort((a, b) => a[at] - b[at] || a.y - b.y || a.x - b.x)) {
    if (p[at] >= end) out.push([]);
    out[out.length - 1].push(p);
    end = Math.max(end, p[at] + p[size]);
  }
  return out;
}
const bottomOf = (ps: Panel[]): number => Math.max(...ps.map((p) => p.y + p.h));
/** 横 1 段に並べる（低いものは下へ伸ばして、下の端をそろえる）。 */
function level<T extends Panel>(columns: T[][]): T[] {
  const bottom = bottomOf(columns.flat());
  return columns.flatMap((c) => {
    const end = bottomOf(c);
    return c.map((p) => (p.y + p.h === end ? { ...p, h: Math.min(MAX_H, bottom - p.y) } : p));
  });
}

/** 段・列の組み合わせのまま、列を同じ幅に（x, y から幅 w の中へ）。高さの違う列が並ぶ・読めない幅になる・切れ目がないなら null。 */
function evenly<T extends Panel>(ps: T[], x: number, y: number, w: number): T[] | null {
  if (ps.length === 1) return fits(ps[0], w) ? [{ ...ps[0], x, y, w }] : null;
  const rows = cut(ps, "y", "h");
  if (rows.length > 1) {
    const out: T[] = [];
    for (const row of rows) {
      const got = evenly(row, x, out.length ? bottomOf(out) : y, w);
      if (!got) return null;
      out.push(...got);
    }
    return out;
  }
  const columns = cut(ps, "x", "w");
  if (columns.length === 1) return null;
  const made: T[][] = [];
  let left = x;
  for (const [i, width] of share(w, columns.length).entries()) {
    const got = evenly(columns[i], left, y, width);
    if (!got) return null;
    made.push(got);
    left += width;
  }
  const ends = made.map((c) => bottomOf(c) - y);
  return ends.every((h) => near(h, Math.max(...ends))) ? level(made) : null;
}

/** 高さの近いパネルどうしを同じ段に（左上から順。1 段に読める幅で入らなければ、数の近い段に分ける）。 */
function byHeight<T extends Panel>(ps: T[], y: number): T[] {
  const groups: T[][] = [];
  for (const p of [...ps].sort((a, b) => a.y - b.y || a.x - b.x)) {
    const g = groups.find((list) => list.every((q) => near(q.h, p.h)));
    if (g) g.push(p);
    else groups.push([p]);
  }
  const out: T[] = [];
  const place = (row: T[]) => {
    const top = out.length ? bottomOf(out) : y;
    let x = 0;
    const widths = share(COLS, row.length);
    out.push(...level(row.map((p, i) => {
      x += widths[i];
      return [{ ...p, x: x - widths[i], y: top, w: widths[i] }];
    })));
  };
  for (const g of groups) {
    let rows = [g];
    for (let n = 2; n <= g.length && !rows.every((row) => row.every((p) => fits(p, COLS / row.length))); n++) {
      let from = 0;
      rows = Array.from({ length: n }, (_, i) => g.slice(from, (from += Math.floor(g.length / n) + (i < g.length % n ? 1 : 0))));
    }
    rows.forEach(place);
  }
  return out;
}

function widths<T extends Panel>(panels: T[]): T[] {
  const out: T[] = [];
  for (const band of cut(panels.filter((p) => !docked(p)), "y", "h")) {
    const y = out.length ? bottomOf(out) : 0;
    out.push(...(evenly(band, 0, y, COLS) ?? byHeight(band, y)));
  }
  return out;
}

/** 整える（ほかのパネルと重なれば下へ送り、上に詰める）。 */
export function arrange<T extends Panel>(panels: T[], how: Arrange): T[] {
  if (how === "widths") return compact([...widths(panels), ...panels.filter(docked)]);
  const next = new Map<string, T>();
  for (const band of bands(panels)) {
    if (how === "heights") {
      const h = Math.max(...band.map((p) => p.h));
      for (const p of band) next.set(p.id, { ...p, h });
    } else {
      let x = 0;
      for (const p of band) {
        next.set(p.id, { ...p, x: Math.min(x, COLS - p.w) });
        x += p.w;
      }
    }
  }
  return compact(panels.map((p) => next.get(p.id) ?? p));
}
