// WebGL が使えない PC の建物の立体: Canvas に面を奥から順に塗る（MIKAGE の「立体」タブの速い描き方と同じ。光の当たり方で陰影、
// 面の縁を線で、地面の 10 m の格子と選んだ建物の外形）。動かし方は Three.js の絵と同じ（左ドラッグで回す・ホイールで寄る・
// 右ドラッグか Shift + ドラッグで動かす）。
import type { Shown } from "./scene";
import { type P3, newell } from "./shape";
import { type Palette, AROUND_FADE, LIGHT, cssOf, extentOf, faceColor, mix, rgbOf } from "./paint";
import type { Stage } from "./three-view";

const GRID = 10;
const FOV = (40 * Math.PI) / 180;
const NEAR = 0.5;
/** 開口部の板を壁より手前に塗る差（m）。 */
const BOARD_BIAS = 0.05;

interface Cam {
  yaw: number;
  pitch: number;
  dist: number;
  target: P3;
}

type Basis = { pos: P3; f: P3; r: P3; u: P3; focal: number; cx: number; cy: number };

const sub = (a: readonly number[], b: readonly number[]): P3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a: P3): P3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const SUN = unit([...LIGHT] as P3);

export class CanvasView {
  private canvas: HTMLCanvasElement;
  private cam: Cam = { yaw: 35, pitch: 30, dist: 120, target: [0, 0, 5] };
  private stages: Stage[] = [];
  private drawn: { path: Path2D; s: Shown; half: number }[] = [];
  private ro: ResizeObserver;
  private frame = 0;
  private fitted = "";
  private listeners: (() => void)[] = [];
  private drag: { x: number; y: number; pan: boolean } | null = null;

  constructor(private host: HTMLElement, private palette: Palette, private onHover: (s: Shown | null, x: number, y: number) => void) {
    this.canvas = document.createElement("canvas");
    this.canvas.className = "b3dCanvas block h-full w-full touch-none";
    this.canvas.setAttribute("aria-label", "建物の立体（ドラッグで回転・ホイールで拡大縮小・右ドラッグで移動）");
    host.appendChild(this.canvas);
    const c = this.canvas;
    c.addEventListener("contextmenu", (e) => e.preventDefault());
    c.addEventListener("pointerdown", (e) => {
      c.setPointerCapture(e.pointerId);
      this.drag = { x: e.clientX, y: e.clientY, pan: e.button === 2 || e.shiftKey };
    });
    c.addEventListener("pointerup", () => { this.drag = null; });
    c.addEventListener("pointermove", (e) => {
      if (!this.drag) {
        this.hover(e);
        return;
      }
      const dx = e.clientX - this.drag.x;
      const dy = e.clientY - this.drag.y;
      this.drag.x = e.clientX;
      this.drag.y = e.clientY;
      if (this.drag.pan) {
        const k = this.cam.dist / 600;
        const y = (this.cam.yaw * Math.PI) / 180;
        const r: P3 = [Math.cos(y), -Math.sin(y), 0];
        const fwd: P3 = [Math.sin(y), Math.cos(y), 0];
        this.cam.target = [this.cam.target[0] - (r[0] * dx - fwd[0] * dy) * k, this.cam.target[1] - (r[1] * dx - fwd[1] * dy) * k, this.cam.target[2]];
      } else {
        this.cam.yaw = (this.cam.yaw - dx * 0.4 + 360) % 360;
        this.cam.pitch = Math.min(89, Math.max(2, this.cam.pitch + dy * 0.3));
      }
      this.changed();
    });
    c.addEventListener("pointerleave", () => this.onHover(null, 0, 0));
    c.addEventListener("wheel", (e) => {
      e.preventDefault();
      this.cam.dist = Math.min(5000, Math.max(5, this.cam.dist * Math.exp(e.deltaY * 0.001)));
      this.changed();
    }, { passive: false });
    this.ro = new ResizeObserver(() => this.draw());
    this.ro.observe(host);
  }

  set(stages: Stage[], palette: Palette): void {
    this.stages = stages;
    this.palette = palette;
    if (stages[0] && this.fitted !== stages[0].selected) this.fit();
    this.draw();
  }

  fit(): void {
    const first = this.stages[0];
    if (!first) return;
    const sel = first.buildings.find((s) => s.id === first.selected);
    const e = extentOf(sel ? [sel] : first.buildings);
    const all = extentOf(first.buildings);
    const size = Math.max(all.x1 - all.x0, all.y1 - all.y0, e.top * 2, 30);
    this.cam = {
      yaw: 35, pitch: 30, dist: Math.min(4000, Math.max(Math.max(e.x1 - e.x0, e.y1 - e.y0, e.top) * 2.5, size * 1.5, 40)),
      target: [(e.x0 + e.x1) / 2, (e.y0 + e.y1) / 2, Math.min(e.top / 2, 20)],
    };
    this.fitted = first.selected;
  }

  heading(): number {
    return this.cam.yaw;
  }

  onChange(fn: () => void): void {
    this.listeners.push(fn);
  }

  private changed(): void {
    this.draw();
    for (const fn of this.listeners) fn();
  }

  private basis(w: number, h: number, ox: number): Basis {
    const y = (this.cam.yaw * Math.PI) / 180;
    const p = (this.cam.pitch * Math.PI) / 180;
    const f: P3 = [Math.sin(y) * Math.cos(p), Math.cos(y) * Math.cos(p), -Math.sin(p)];
    const r: P3 = [Math.cos(y), -Math.sin(y), 0];
    const u: P3 = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
    const t = this.cam.target;
    return { pos: [t[0] - f[0] * this.cam.dist, t[1] - f[1] * this.cam.dist, t[2] - f[2] * this.cam.dist], f, r, u, focal: h / 2 / Math.tan(FOV / 2), cx: ox + w / 2, cy: h / 2 };
  }

  private view(b: Basis, q: readonly number[]): P3 {
    const d = sub(q, b.pos);
    return [dot(d, b.r), dot(d, b.u), dot(d, b.f)];
  }

  private screen(b: Basis, v: P3): [number, number] {
    return [b.cx + (v[0] / v[2]) * b.focal, b.cy - (v[1] / v[2]) * b.focal];
  }

  /** 手前の面（NEAR）で切った線分を引く。 */
  private segment(ctx: CanvasRenderingContext2D, b: Basis, a: P3, c: P3): void {
    let va = this.view(b, a);
    let vc = this.view(b, c);
    if (va[2] < NEAR && vc[2] < NEAR) return;
    if (va[2] < NEAR || vc[2] < NEAR) {
      const t = (NEAR - va[2]) / (vc[2] - va[2]);
      const m: P3 = [va[0] + (vc[0] - va[0]) * t, va[1] + (vc[1] - va[1]) * t, NEAR];
      if (va[2] < NEAR) va = m;
      else vc = m;
    }
    const [x0, y0] = this.screen(b, va);
    const [x1, y1] = this.screen(b, vc);
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
  }

  draw(): void {
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => this.paint());
  }

  private paint(): void {
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const W = Math.max(1, this.host.clientWidth);
    const H = Math.max(1, this.host.clientHeight);
    if (this.canvas.width !== Math.round(W * ratio) || this.canvas.height !== Math.round(H * ratio)) {
      this.canvas.width = Math.round(W * ratio);
      this.canvas.height = Math.round(H * ratio);
    }
    const ctx = this.canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    const p = this.palette;
    ctx.fillStyle = p.bg;
    ctx.fillRect(0, 0, W, H);
    this.drawn = [];
    const n = Math.max(1, this.stages.length);
    const each = W / n;
    this.stages.forEach((stage, half) => {
      ctx.save();
      ctx.beginPath();
      ctx.rect(half * each, 0, each, H);
      ctx.clip();
      const b = this.basis(each, H, half * each);
      // 格子
      const e = extentOf(stage.buildings);
      const size = Math.max(30, Math.ceil(Math.max(e.x1 - e.x0, e.y1 - e.y0) / 2 / GRID + 2) * GRID);
      const cx = Math.round((e.x0 + e.x1) / 2 / GRID) * GRID;
      const cy = Math.round((e.y0 + e.y1) / 2 / GRID) * GRID;
      ctx.beginPath();
      for (let v = -size; v <= size; v += GRID) {
        this.segment(ctx, b, [cx + v, cy - size, 0], [cx + v, cy + size, 0]);
        this.segment(ctx, b, [cx - size, cy + v, 0], [cx + size, cy + v, 0]);
      }
      ctx.strokeStyle = p.grid;
      ctx.lineWidth = 1;
      ctx.stroke();
      // 外形
      for (const s of stage.buildings) {
        if (s.outline.length < 3) continue;
        ctx.beginPath();
        s.outline.forEach((q, i) => this.segment(ctx, b, [q[0], q[1], 0.05], [s.outline[(i + 1) % s.outline.length][0], s.outline[(i + 1) % s.outline.length][1], 0.05]));
        const mine = s.id === stage.selected;
        ctx.strokeStyle = mine ? stage.outlineColor : p.edge;
        ctx.lineWidth = mine ? 2 : 1;
        ctx.stroke();
      }
      // 面（奥から）
      const bg = rgbOf(p.bg);
      const faces: { depth: number; pts: [number, number][][]; color: string; s: Shown }[] = [];
      for (const s of stage.buildings) {
        const around = s.id !== stage.selected;
        for (const f of s.faces) {
          const rings = f.rings.filter((r) => r.length >= 3);
          if (!rings.length) continue;
          const views = rings.map((r) => r.map((q) => this.view(b, q)));
          if (views.flat().some((v) => v[2] < NEAR)) continue;
          const depth = views[0].reduce((sum, v) => sum + v[2], 0) / views[0].length - (f.kind === "opening" ? BOARD_BIAS : 0);
          let nrm = newell(rings[0]);
          const toCam = sub(b.pos, rings[0][0]);
          if (dot(nrm, toCam) < 0) nrm = [-nrm[0], -nrm[1], -nrm[2]];
          const light = 0.62 + 0.38 * Math.max(0, dot(nrm, SUN));
          let c = rgbOf(faceColor(f, p));
          if (around) c = mix(c, bg, AROUND_FADE);
          faces.push({ depth, pts: views.map((r) => r.map((v) => this.screen(b, v))), color: cssOf([c[0] * light, c[1] * light, c[2] * light]), s });
        }
      }
      faces.sort((a, c) => c.depth - a.depth);
      ctx.lineJoin = "round";
      for (const f of faces) {
        const path = new Path2D();
        for (const r of f.pts) {
          r.forEach(([x, y], i) => (i ? path.lineTo(x, y) : path.moveTo(x, y)));
          path.closePath();
        }
        ctx.fillStyle = f.color;
        ctx.fill(path, "evenodd");
        ctx.strokeStyle = p.edge;
        ctx.lineWidth = 0.75;
        ctx.stroke(path);
        this.drawn.push({ path, s: f.s, half });
      }
      ctx.restore();
    });
  }

  private hover(e: PointerEvent): void {
    const rect = this.canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const ctx = this.canvas.getContext("2d");
    if (!ctx) return;
    const half = Math.min(this.stages.length - 1, Math.floor((x / rect.width) * Math.max(1, this.stages.length)));
    const ratio = this.canvas.width / Math.max(1, rect.width);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    let found: Shown | null = null;
    for (let i = this.drawn.length - 1; i >= 0; i--) {
      const d = this.drawn[i];
      if (d.half === half && ctx.isPointInPath(d.path, x * ratio, y * ratio, "evenodd")) {
        found = d.s;
        break;
      }
    }
    this.onHover(found, x, y);
  }

  dispose(): void {
    cancelAnimationFrame(this.frame);
    this.ro.disconnect();
    this.canvas.remove();
  }
}
