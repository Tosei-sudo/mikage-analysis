// 3D マップのラベル: 場面の上に重ねた 1 枚の Canvas に描く。選んだもの・近いものから置き、重なるものと、山や建物の陰のものは出さない。
import { haloOf } from "../map/labels";

export interface Tag {
  /** 場面の座標（z は海抜 m。強調は掛ける前）。 */
  x: number;
  y: number;
  z: number;
  text: string;
  size: number;
  color: string;
  sel: boolean;
  /** ほかの記録を選んでいる（薄く）。 */
  dim: boolean;
  /** 重なっても出す。 */
  all: boolean;
  /** この縮尺（1 px の m）より寄ったときだけ。0 はいつも。 */
  from: number;
  /** 印の上の端まで（px。文字はその上に）。null は真ん中に。 */
  over: number | null;
}

/** 場面 → 画面（[x, y, 奥行き m]。後ろなら null）。 */
export type Project = (x: number, y: number, z: number) => [number, number, number] | null;

/** 調べるラベルの数の上限（近い順）と、出す数の上限。 */
const MOST = 4000;
const SHOWN = 400;

export class Tags {
  readonly canvas = document.createElement("canvas");
  private wide = new Map<string, number>();
  list: Tag[] = [];
  /** 出したラベルの文字（テスト）。 */
  shown: string[] = [];

  constructor() {
    this.canvas.className = "map3dTags pointer-events-none absolute inset-0 h-full w-full";
  }

  size(w: number, h: number, ratio: number): void {
    this.canvas.width = Math.round(w * ratio);
    this.canvas.height = Math.round(h * ratio);
  }

  /** perPx: 奥行き 1 m あたりの、1 px の m。hidden: 陰にあるか。scale: パネルの文字の倍率。 */
  draw(w: number, h: number, ratio: number, scale: number, project: Project, perPx: number, hidden: (t: Tag) => boolean): void {
    const g = this.canvas.getContext("2d")!;
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    g.clearRect(0, 0, w, h);
    this.shown = [];
    if (!this.list.length) return;
    let near: { t: Tag; x: number; y: number; d: number }[] = [];
    for (const t of this.list) {
      const p = project(t.x, t.y, t.z);
      if (!p || p[0] < -80 || p[0] > w + 80 || p[1] < -20 || p[1] > h + 40) continue;
      if (!t.sel && t.from && p[2] * perPx > t.from) continue;
      near.push({ t, x: p[0], y: p[1], d: p[2] });
    }
    near.sort((a, b) => Number(b.t.sel) - Number(a.t.sel) || a.d - b.d);
    near = near.slice(0, MOST);
    const taken: [number, number, number, number][] = [];
    for (const { t, x, y } of near) {
      if (this.shown.length >= SHOWN) break;
      const px = Math.round(t.size * scale * 10) / 10;
      const font = `${t.sel ? "bold" : "600"} ${px}px system-ui, sans-serif`;
      const lines = t.text.split("\n");
      const wide = Math.max(...lines.map((l) => this.width(g, font, l)));
      const tall = lines.length * px * 1.2;
      const top = t.over === null ? y - tall / 2 : y - t.over - 3 - tall;
      const box: [number, number, number, number] = [x - wide / 2 - 2, top, x + wide / 2 + 2, top + tall];
      if (!t.all && taken.some((b) => b[0] < box[2] && box[0] < b[2] && b[1] < box[3] && box[1] < b[3])) continue;
      if (hidden(t)) continue;
      taken.push(box);
      this.shown.push(t.text);
      g.font = font;
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.lineJoin = "round";
      g.globalAlpha = t.dim ? 0.45 : 1;
      g.lineWidth = 3;
      g.strokeStyle = haloOf(t.color);
      g.fillStyle = t.color;
      lines.forEach((l, i) => {
        const ly = top + (i + 0.5) * px * 1.2;
        g.strokeText(l, x, ly);
        g.fillText(l, x, ly);
      });
      g.globalAlpha = 1;
    }
  }

  private width(g: CanvasRenderingContext2D, font: string, text: string): number {
    const key = `${font}|${text}`;
    let v = this.wide.get(key);
    if (v === undefined) {
      if (this.wide.size > 5000) this.wide.clear();
      g.font = font;
      this.wide.set(key, (v = g.measureText(text).width));
    }
    return v;
  }
}
