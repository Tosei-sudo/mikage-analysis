// 3D マップの印の絵（見本帳に描く 1 ます）: 点の丸・記号と、観測記録の印（在の丸・消失と不在のひし形・不可の「?」）。2D の地図の
// 印（map/record-style.ts・map/obs-marks.ts）と同じ形・大きさ。
import type { ObsState } from "../dash/obs";
import { markCanvas } from "../icons/icons";
import { UNSEEN_COLOR } from "../map/obs-marks";
import type { PointIcon } from "../map/point-icon";
import type { Sheet } from "./gl";

/** 絵を描いておく大きさ（半径の px）。間の大きさは伸び縮みさせる。 */
const SIZES = [3, 5, 7, 9, 12, 16, 22, 30, 44];
const TAU = Math.PI * 2;

export interface MarkLook {
  /** 点の記号・ふつうの丸・観測記録。 */
  icon?: PointIcon;
  obs?: ObsState;
  /** 色（rgba。濃さは別に掛ける）。 */
  color: string;
  /** 半径（px）。 */
  r: number;
  sel: boolean;
  ink: string;
  surface: string;
}

/** 見た目 → 見本帳のますと、画面での 1 辺の半分（px）。 */
export function markCell(sheet: Sheet, m: MarkLook): { cell: [number, number, number]; half: number } {
  const r = m.obs ? 8 : m.r + (m.sel ? 2 : 0);
  const at = m.obs ? r : SIZES.find((s) => s >= r - 0.5) ?? SIZES[SIZES.length - 1];
  const half = m.obs ? 16 : Math.ceil(at * (m.icon ? 1.4 : 1) + (m.icon && m.sel ? 9 : 4));
  const key = `${m.icon ? m.icon.key : m.obs ?? ""}|${m.color}|${at}|${m.sel}|${m.ink}|${m.surface}`;
  const cell = sheet.cell(key, half, (g) => {
    if (m.obs) obs(g, m);
    else if (m.icon) {
      const c = markCanvas(m.icon.icon, at, { fill: m.color, edge: m.surface, ring: m.sel ? m.ink : undefined, ringWidth: 2.5 }, 2);
      g.drawImage(c, -c.width / 4, -c.height / 4, c.width / 2, c.height / 2);
    } else circle(g, at, m.color, m.sel ? m.ink : m.surface, m.sel ? 2.5 : 1.2);
  });
  return { cell, half: (half * r) / at };
}

function circle(g: CanvasRenderingContext2D, r: number, fill: string, edge: string, width: number): void {
  g.beginPath();
  g.arc(0, 0, r, 0, TAU);
  g.fillStyle = fill;
  g.fill();
  g.lineWidth = width;
  g.strokeStyle = edge;
  g.stroke();
}

function obs(g: CanvasRenderingContext2D, m: MarkLook): void {
  if (m.sel) {
    g.beginPath();
    g.arc(0, 0, 13, 0, TAU);
    g.lineWidth = 3;
    g.strokeStyle = m.ink;
    g.stroke();
  }
  if (m.obs === "在") return circle(g, m.sel ? 9 : 7, m.color, "#ffffff", 2);
  if (m.obs === "不可") {
    g.setLineDash([2, 1.5]);
    circle(g, m.sel ? 9 : 7, "rgba(255,255,255,0.67)", UNSEEN_COLOR, 2);
    g.setLineDash([]);
    g.fillStyle = UNSEEN_COLOR;
    g.font = "bold 11px system-ui, sans-serif";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText("?", 0, 0.5);
    return;
  }
  const r = m.sel ? 10 : 8;
  for (const [color, width] of [["#ffffff", 5], [m.color, 3]] as [string, number][]) {
    g.beginPath();
    g.moveTo(0, -r);
    g.lineTo(r, 0);
    g.lineTo(0, r);
    g.lineTo(-r, 0);
    g.closePath();
    g.lineWidth = width;
    g.strokeStyle = color;
    g.stroke();
  }
}
