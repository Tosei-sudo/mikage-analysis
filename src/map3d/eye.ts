// 3D マップのカメラ: 地球のまわりから、見ている所（場面の平らな座標）を、距離・方位・見下ろす角度で見る。左ドラッグはつかんだ所が
// 指について来るように地球を回し（北は上のまま）、右ドラッグ（Ctrl・Shift + ドラッグ）で向きと角度を変え、ホイールは指した所へ寄る。
// 指 2 本では、広げて寄る・ひねって回す。
import * as THREE from "three";
import type { Frame } from "./frame";
import { type Bend, R, type V3, axesAt, bend, bendOf, strike, unbend } from "./globe";

const RAD = Math.PI / 180;
/** 真横に近づける角度の下限・距離の範囲（m）。 */
export const LOWEST = 3 * RAD;
const NEAREST = 10;
export const FARTHEST = 5e7;
/** ホイール 1 目盛りの距離の倍率、右ドラッグ 1 px の角度。 */
const NOTCH = 0.82;
const TURN = 0.3 * RAD;
/** 見ている所の緯度の限り（Web メルカトルの端）。 */
const EDGE = 85 * RAD;

interface Grab {
  /** つかんだ所（平らな座標。z は強調した高さ）。null は、つかめない所（空・遠すぎる地面）から = 画面の動きの分だけずらす。 */
  at: V3 | null;
  px: number;
  py: number;
}

export class Eye {
  /** 見ている所（平らな場面の座標。z は強調した高さ）。 */
  x = 0;
  y = 0;
  z = 0;
  dist = 3e6;
  /** 方位（0 は北を上に）・見下ろす角度（ラジアン）。 */
  az = 0;
  el = 75 * RAD;
  private b: Bend;
  private hands = new Map<number, [number, number]>();
  private grab: Grab | null = null;
  private turning = false;

  constructor(private cam: THREE.PerspectiveCamera, private el_: HTMLElement, frame: Frame, private on: {
    start: () => void;
    change: () => void;
    /** 画面の点の下の地面（平らな座標）。なければ null。 */
    ground: (px: number, py: number) => { x: number; y: number; z: number; t: number } | null;
    /** 画面の点（要素の中の px）と大きさ。 */
    at: (e: MouseEvent) => [number, number];
    size: () => [number, number];
  }) {
    this.b = bendOf(frame);
    this.listen();
  }

  setFrame(f: Frame): void {
    this.b = bendOf(f);
  }

  /** カメラを今の見え方に置く。 */
  aim(): void {
    const t = bend(this.b, this.x, this.y, this.z);
    const { east, north, up } = axesAt(this.b, this.x, this.y);
    const [sa, ca, se, ce] = [Math.sin(this.az), Math.cos(this.az), Math.sin(this.el), Math.cos(this.el)];
    const v = (f: (i: number) => number) => new THREE.Vector3(f(0), f(1), f(2));
    const back = v((i) => ce * (-sa * east[i] - ca * north[i]) + se * up[i]);
    const right = v((i) => ca * east[i] - sa * north[i]);
    const over = back.clone().cross(right);
    this.cam.position.set(...t).addScaledVector(back, this.dist);
    this.cam.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(right, over, back));
    this.cam.updateMatrixWorld();
  }

  /** 視線の先の地面を、見ている所にする（見え方は変わらない）。 */
  settle(p: { x: number; y: number; z: number; t: number }): void {
    const { east, north, up } = axesAt(this.b, p.x, p.y);
    const e = this.cam.matrixWorld.elements;
    const dot = (a: V3, k: number) => a[0] * e[k] + a[1] * e[k + 1] + a[2] * e[k + 2];
    this.el = Math.max(LOWEST, Math.min(Math.PI / 2, Math.asin(Math.max(-1, Math.min(1, dot(up, 8))))));
    // 右の向きから方位を（真上から見ていても決まる）
    this.az = Math.atan2(-dot(north, 0), dot(east, 0));
    [this.x, this.y, this.z, this.dist] = [p.x, p.y, p.z, p.t];
  }

  /** 画面の点の視線。 */
  rayAt(px: number, py: number): THREE.Ray {
    const [w, h] = this.on.size();
    const r = new THREE.Raycaster();
    this.cam.updateMatrixWorld();
    r.setFromCamera(new THREE.Vector2((px / w) * 2 - 1, 1 - (py / h) * 2), this.cam);
    return r.ray;
  }

  /** 平らな場面の縦の座標を、緯度の限りの中へ。 */
  private clampY(y: number): number {
    const most = Math.atanh(Math.sin(EDGE));
    return (Math.max(-most, Math.min(most, y * this.b.rate + this.b.y0)) - this.b.y0) / this.b.rate;
  }

  /** つかんだ所 g が画面の点に来るように、見ている所を動かす。 */
  private pull(g: V3, px: number, py: number): void {
    const lat = (y: number) => Math.atan(Math.sinh(y * this.b.rate + this.b.y0));
    const flat = (phi: number) => (Math.asinh(Math.tan(Math.max(-EDGE, Math.min(EDGE, phi)))) - this.b.y0) / this.b.rate;
    const turn = (2 * Math.PI) / this.b.rate;
    for (let i = 0; i < 4; i++) {
      this.aim();
      const { origin: o, direction: d } = this.rayAt(px, py);
      const [oo, dd]: V3[] = [[o.x, o.y, o.z], [d.x, d.y, d.z]];
      let t = strike(oo, dd, g[2]);
      if (t === null) {
        // 地球の外: いちばん近い縁
        t = Math.max(0, -(o.x * d.x + o.y * d.y + (o.z + R) * d.z));
      }
      const p = unbend(this.b, [o.x + d.x * t, o.y + d.y * t, o.z + d.z * t]);
      let dx = g[0] - p[0];
      dx -= Math.round(dx / turn) * turn;
      const dphi = lat(g[1]) - lat(p[1]);
      this.x += dx;
      this.y = flat(lat(this.y) + dphi);
      if (Math.abs(dx) * this.b.rate < 1e-9 && Math.abs(dphi) < 1e-9) break;
    }
  }

  /** 画面の px の分だけ、見ている所をずらす。 */
  private slide(dx: number, dy: number): void {
    const px = (2 * Math.tan((this.cam.fov * RAD) / 2) * this.dist) / this.on.size()[1];
    const cos = 1 / Math.cosh(this.y * this.b.rate + this.b.y0);
    const k = (px * this.b.cos0) / cos;
    const [r, u] = [-dx * k, (dy * k) / Math.max(0.35, Math.sin(this.el))];
    this.x += r * Math.cos(this.az) + u * Math.sin(this.az);
    this.y = this.clampY(this.y - r * Math.sin(this.az) + u * Math.cos(this.az));
  }

  private take(px: number, py: number): Grab {
    const g = this.on.ground(px, py);
    return { at: g && g.t < this.dist * 6 ? [g.x, g.y, g.z] : null, px, py };
  }

  private drag(px: number, py: number): void {
    const g = this.grab;
    if (!g) return;
    if (g.at) this.pull(g.at, px, py);
    else this.slide(px - g.px, py - g.py);
    [g.px, g.py] = [px, py];
  }

  /** 画面の点の下の地面へ寄る・離れる。 */
  zoom(by: number, px: number, py: number): void {
    const g = this.take(px, py);
    this.dist = Math.max(NEAREST, Math.min(FARTHEST, this.dist * by));
    if (g.at) this.pull(g.at, px, py);
  }

  private rotate(dx: number, dy: number): void {
    this.az -= dx * TURN;
    this.el = Math.max(LOWEST, Math.min(Math.PI / 2, this.el + dy * TURN));
  }

  private listen(): void {
    const el = this.el_;
    const mid = (): [number, number, number, number] => {
      const [a, b] = [...this.hands.values()];
      return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, Math.hypot(a[0] - b[0], a[1] - b[1]), Math.atan2(b[1] - a[1], b[0] - a[0])];
    };
    const changed = () => {
      this.aim();
      this.on.change();
    };
    el.addEventListener("contextmenu", (e) => e.preventDefault());
    el.addEventListener("pointerdown", (e) => {
      if (e.button === 1) return;
      el.setPointerCapture(e.pointerId);
      const p = this.on.at(e);
      this.hands.set(e.pointerId, p);
      this.on.start();
      this.turning = e.button === 2 || e.ctrlKey || e.metaKey || e.shiftKey;
      this.grab = this.hands.size === 1 && !this.turning ? this.take(...p) : null;
    });
    el.addEventListener("pointermove", (e) => {
      const was = this.hands.get(e.pointerId);
      if (!was) return;
      const p = this.on.at(e);
      if (this.hands.size === 1) {
        this.hands.set(e.pointerId, p);
        if (this.turning) this.rotate(p[0] - was[0], p[1] - was[1]);
        else this.drag(...p);
        return changed();
      }
      if (this.hands.size !== 2) return;
      const [x0, y0, l0, a0] = mid();
      this.hands.set(e.pointerId, p);
      const [x1, y1, l1, a1] = mid();
      const g = this.take(x0, y0);
      this.dist = Math.max(NEAREST, Math.min(FARTHEST, this.dist * (l0 / Math.max(1, l1))));
      this.az -= a1 - a0;
      if (g.at) this.pull(g.at, x1, y1);
      changed();
    });
    const up = (e: PointerEvent) => {
      if (!this.hands.delete(e.pointerId)) return;
      // 指 1 本に戻ったら、そこからつかみ直す
      const left = [...this.hands.values()][0];
      this.grab = left ? this.take(...left) : null;
    };
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
    el.addEventListener("wheel", (e) => {
      e.preventDefault();
      if (this.hands.size) return;
      this.on.start();
      const lines = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaMode === 2 ? e.deltaY * 100 : e.deltaY;
      this.zoom(NOTCH ** (-Math.max(-300, Math.min(300, lines)) / 100), ...this.on.at(e));
      changed();
    }, { passive: false });
  }
}
