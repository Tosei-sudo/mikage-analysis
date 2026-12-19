// 編集の「整える」: 同じ段から始まるパネルの幅・高さをそろえる、横の隙間を詰める。DOM なし（単体テストが読む）。
import { COLS, compact, docked, type Panel } from "./model";

export type Arrange = "widths" | "heights" | "gaps";
export const ARRANGES: [Arrange, string][] = [["widths", "幅をそろえる（段ごとに等分）"], ["heights", "高さをそろえる（段ごとに高いほうへ）"], ["gaps", "横の隙間を詰める"]];

/** 格子のパネルを、上の端（y）が同じものの組に（左から順）。 */
function bands<T extends Panel>(panels: T[]): T[][] {
  const by = new Map<number, T[]>();
  for (const p of panels) if (!docked(p)) by.set(p.y, [...(by.get(p.y) ?? []), p]);
  return [...by.entries()].sort((a, b) => a[0] - b[0]).map(([, list]) => list.sort((a, b) => a.x - b.x));
}

/** 整える（ほかのパネルと重なれば下へ送り、上に詰める）。 */
export function arrange<T extends Panel>(panels: T[], how: Arrange): T[] {
  const next = new Map<string, T>();
  for (const band of bands(panels)) {
    if (how === "widths") {
      const n = Math.min(band.length, COLS);
      let x = 0;
      band.forEach((p, i) => {
        const w = i < n ? Math.floor(COLS / n) + (i < COLS % n ? 1 : 0) : 1;
        next.set(p.id, { ...p, x: Math.min(x, COLS - w), w });
        x += w;
      });
    } else if (how === "heights") {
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
