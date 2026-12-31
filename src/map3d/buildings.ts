// 3D マップの建物: 建物台帳の外形と高さ・屋根の形と、3D の表（LOD1〜3）から、見ているまわりの建物だけを読んで立てる。形の決め方と色は
// 「建物の立体」（b3d/）と同じ。まわりは台帳の値だけ（箱か屋根の形）、近くの建物は 3D の表も読む。足元は、外形の下の地面の低いところ。
import * as THREE from "three";
import { fromLonLat, toLonLat } from "ol/proj";
import { ledgerIn, read3d, tableOf } from "../b3d/read";
import { KINDS, type Palette, faceColor, meshOf, rgbOf } from "../b3d/paint";
import { type LedgerBuilding, type ThreeDRow, centreOf, shownOf } from "../b3d/scene";
import { M_LAT, M_LON, type P2 } from "../b3d/shape";
import { mostOf } from "../many";
import { WORLD } from "../map/world";
import { type Frame, HALF, tileBox, toLocal, toMap } from "./frame";
import type { P3 } from "./forms";
import { type Screen, rounded } from "./gl";

/** 読む区切りの段（1 辺 約 1 km）。 */
const Z = 15;
/** カメラがこれより離れたら建物を出さない（m）・建物を読む広さ（m）。 */
export const FAR = 12_000;
const REACH = 3000;
/** 3D の表まで読む広さ（m）と棟数（読み取りの置き場 300 棟と同じ）。 */
const NEAR = 700;
const NEAR_MOST = 300;
/** 1 つの区切りの上限・覚えておく区切り・一度に読む数。 */
const MOST = 6000;
const KEEP = 40;
const AT_ONCE = 3;
/** 建物の形を続けて作る時間（ms。これを超えたら画面の動きに譲る）。 */
const SLICE = 30;
/** 選んだ建物の色。 */
const PICKED = "#f59e0b";

interface Spot {
  b: LedgerBuilding;
  /** 三角形の位置の範囲（頂点の番号）。 */
  from: number;
  to: number;
  /** 真ん中と広がり（場面）。 */
  x: number;
  y: number;
  r: number;
  foot: number;
  outline: P2[];
}
/** 建物の形（区切りの真ん中のまわりの m。色は面の種類から）。 */
interface Form {
  lod: number;
  at: Float32Array;
  kind: Uint8Array;
  outline: P2[];
}
interface Cell {
  key: string;
  origin: P2;
  list: LedgerBuilding[] | null;
  /** 3D の表を読んだ建物の形（行がなければ null = 台帳の値で）。区切りを作り直すときに使い回す。 */
  forms: Map<string, Form | null>;
  spots: Spot[];
  /** 足元からの高さ（頂点ごと）。 */
  rise: Float32Array;
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshLambertMaterial> | null;
  used: number;
}

export interface BuildingStage {
  screen: Screen;
  world: THREE.Group;
  frame: () => Frame;
  ground: (x: number, y: number) => number | null;
  palette: () => Palette;
  changed: () => void;
  /** 建物の様子（読めなかった理由・離れすぎ）。 */
  say: (note: string) => void;
}

export class Buildings {
  private cells = new Map<string, Cell>();
  private busy = 0;
  private wanted: { cell: Cell; d: number }[] = [];
  private tick = 0;
  private picked = new Set<string>();
  /** つないだ記録の色（建物の ID → 色）。 */
  private colors = new Map<string, string>();
  private gone = false;
  private detailing = false;
  private problem = "";
  /** 3D の表の形を作れず、台帳の値で立てた建物。 */
  private plain = new Set<string>();

  constructor(private st: BuildingStage) {}

  /** 出している棟数。 */
  get count(): number {
    return [...this.cells.values()].reduce((n, c) => n + (c.mesh?.visible ? c.spots.length : 0), 0);
  }
  get loading(): boolean {
    return this.busy > 0 || this.detailing;
  }

  /** 見ている所（場面の点）とカメラまでの距離に合わせて、建物を読む・出す。 */
  look(x: number, y: number, dist: number): void {
    this.tick++;
    for (const c of this.cells.values()) if (c.mesh) c.mesh.visible = false;
    this.wanted = [];
    if (!tableOf("TBL_BUILDING")) return this.st.say("建物台帳（TBL_BUILDING）なし");
    if (dist > FAR) return this.st.say("拡大すると建物を表示（約 10 km まで）");
    this.st.say(this.note());
    const reach = Math.min(REACH, dist * 1.2 + 400);
    const f = this.st.frame();
    const side = WORLD / 2 ** Z;
    const at = ([lx, ly]: [number, number]): [number, number] => {
      const [mx, my] = toMap(f, lx, ly);
      return [Math.floor((mx + HALF) / side), Math.floor((HALF - my) / side)];
    };
    const [x0, y0] = at([x - reach, y + reach]);
    const [x1, y1] = at([x + reach, y - reach]);
    for (let i = x0; i <= x1; i++) {
      for (let j = y0; j <= y1; j++) {
        const box = tileBox(Z, i, j);
        const [w, n] = toLocal(f, box[0], box[3]);
        const s = side * f.k;
        const d = Math.hypot(Math.max(0, w - x, x - w - s), Math.max(0, n - s - y, y - n));
        if (d > reach) continue;
        const key = `${i}/${j}`;
        let c = this.cells.get(key);
        if (!c) {
          const mid = toLonLat([(box[0] + box[2]) / 2, (box[1] + box[3]) / 2]) as P2;
          c = { key, origin: mid, list: null, forms: new Map(), spots: [], rise: new Float32Array(), mesh: null, used: 0 };
          this.cells.set(key, c);
        }
        c.used = this.tick;
        if (c.mesh) c.mesh.visible = true;
        if (!c.list) this.wanted.push({ cell: c, d });
      }
    }
    this.wanted.sort((a, b) => a.d - b.d);
    this.next();
    void this.detail(x, y, dist);
    this.trim();
    this.st.changed();
  }

  private note(): string {
    return this.problem || (this.plain.size ? `${this.plain.size} 棟は 3D の表からの形状の作成に失敗し、台帳の高さで表示` : "");
  }

  private next(): void {
    while (this.busy < AT_ONCE && this.wanted.length) {
      const { cell } = this.wanted.shift()!;
      if (cell.list) continue;
      this.busy++;
      cell.list = [];
      const [i, j] = cell.key.split("/").map(Number);
      const n = 2 ** Z;
      const b = tileBox(Z, ((i % n) + n) % n, j);
      const [w, s] = toLonLat([b[0], b[1]]);
      const [e, nn] = toLonLat([b[2], b[3]]);
      void ledgerIn([w, s, e, nn], MOST).then((list) => {
        cell.list = list;
        this.problem = "";
        if (!this.gone) this.build(cell);
      }, (err: Error) => {
        cell.list = null;
        this.wanted = [];
        this.problem = `建物台帳の読み込みに失敗（${err.message}）`;
        this.st.say(this.problem);
      }).finally(() => {
        this.busy--;
        if (this.gone) return;
        this.next();
        if (!this.busy && this.last) void this.detail(...this.last);
      });
    }
  }

  private last: [number, number, number] | null = null;
  /** 近くの建物の、3D の表の形（LOD2・LOD3）を読む。 */
  private async detail(x: number, y: number, dist: number): Promise<void> {
    this.last = [x, y, dist];
    if (this.detailing || this.busy || !tableOf("TBL_BUILDING_3D") || dist > 4 * NEAR) return;
    const near: { c: Cell; s: Spot; d: number }[] = [];
    for (const c of this.cells.values()) if (c.used === this.tick) for (const s of c.spots) {
      const d = Math.hypot(s.x - x, s.y - y);
      if (d < NEAR) near.push({ c, s, d });
    }
    near.sort((a, b) => a.d - b.d);
    const by = new Map<Cell, LedgerBuilding[]>();
    for (const { c, s } of near.slice(0, NEAR_MOST)) if (!c.forms.has(s.b.id)) by.set(c, [...(by.get(c) ?? []), s.b]);
    if (!by.size) return;
    this.detailing = true;
    try {
      for (const [c, list] of by) {
        const got = await read3d(list.map((b) => b.id), c.origin);
        let start = performance.now();
        for (const b of list) {
          if (this.gone) return;
          const rows = got.get(b.id) ?? [];
          c.forms.set(b.id, rows.length ? this.detailed(b, rows, c.origin) : null);
          if (performance.now() - start < SLICE) continue;
          await new Promise((ok) => setTimeout(ok));
          start = performance.now();
        }
        if (this.gone) return;
        if (list.some((b) => c.forms.get(b.id))) this.build(c);
      }
      // 読んでいる間に離れて建物を消していれば、そのことを言ったまま
      if (this.plain.size && this.count) this.st.say(this.note());
    } catch (e) {
      this.problem = `建物の 3D の読み込みに失敗（${(e as Error).message}）`;
      this.st.say(this.problem);
    } finally {
      this.detailing = false;
    }
    if (this.last && (this.last[0] !== x || this.last[1] !== y)) void this.detail(...this.last);
  }

  /** 3D の行からの形。作れなければ null（台帳の値で立てる。1 棟のために、まわりの建物の細部まで消さない）。 */
  private detailed(b: LedgerBuilding, rows: ThreeDRow[], origin: P2): Form | null {
    try {
      const form = formOf(b, rows, origin);
      this.plain.delete(b.id);
      return form;
    } catch (e) {
      console.warn(`建物 ${b.id} の 3D の形状の作成に失敗`, e);
      this.plain.add(b.id);
      return null;
    }
  }

  /** 1 つの区切りの建物を作る（前の形と入れ替える）。 */
  private build(c: Cell): void {
    const f = this.st.frame();
    const palette = this.st.palette();
    // 面の種類ごとの色。屋根の形の分からない箱（LOD1）は、街ごと並ぶと赤い屋根がうるさいので 1 色に
    const paints = (p: Palette) => KINDS.map((kind) => linear(rgbOf(faceColor({ kind, rings: [] }, p))));
    const [full, box] = [paints(palette), paints({ ...palette, roof: palette.wall })];
    const forms = (c.list ?? []).map((b) => ({ b, form: c.forms.get(b.id) ?? formOf(b, [], c.origin) })).filter((x) => x.form.kind.length);
    const count = forms.reduce((n, x) => n + x.form.kind.length, 0);
    const at = new Float32Array(count * 3);
    const color = new Float32Array(count * 3);
    const rise = new Float32Array(count);
    // localOf の m（経度・緯度の 1 度あたりの長さ）→ 場面
    const [ox, oy] = this.originOf(c, f);
    const lat = (c.origin[1] * Math.PI) / 180;
    const deg = (WORLD / 360) * f.k;
    const sx = deg / (M_LON * Math.cos(lat));
    const sy = deg / Math.cos(lat) / M_LAT;
    c.spots = [];
    let v = 0;
    for (const { b, form } of forms) {
      const from = v;
      const paint = form.lod < 2 ? box : full;
      for (let i = 0; i < form.kind.length; i++, v++) {
        at[v * 3] = ox + form.at[i * 3] * sx;
        at[v * 3 + 1] = oy + form.at[i * 3 + 1] * sy;
        rise[v] = form.at[i * 3 + 2];
        color.set(paint[form.kind[i]], v * 3);
      }
      const outline = form.outline.map(([x, y]): P2 => [ox + x * sx, oy + y * sy]);
      const m = centreOf([outline]) ?? [ox, oy];
      c.spots.push({ b, from, to: v, x: m[0], y: m[1], r: Math.max(0, mostOf(outline, (p) => Math.hypot(p[0] - m[0], p[1] - m[1]))) + 2, foot: NaN, outline });
    }
    const shown = c.mesh?.visible ?? c.used === this.tick;
    this.dropMesh(c);
    c.rise = rise;
    if (!count) return this.st.changed();
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(at, 3));
    g.setAttribute("color", new THREE.BufferAttribute(color, 3));
    c.mesh = new THREE.Mesh(g, rounded(new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }), this.st.screen));
    c.mesh.frustumCulled = false;
    c.mesh.visible = shown;
    c.mesh.userData.plain = color.slice();
    this.seat(c);
    this.tint(c);
    this.st.world.add(c.mesh);
    this.st.changed();
  }

  private originOf(c: Cell, f: Frame): [number, number] {
    const [mx, my] = fromLonLat(c.origin);
    return toLocal(f, mx + Math.round((f.x - mx) / WORLD) * WORLD, my);
  }

  /** 足元を今の地面に合わせる（変わったか）。 */
  private seat(c: Cell): boolean {
    const p = c.mesh!.geometry.getAttribute("position") as THREE.BufferAttribute;
    const a = p.array as Float32Array;
    let moved = false;
    for (const s of c.spots) {
      let foot = Infinity;
      for (const [x, y] of s.outline) foot = Math.min(foot, this.st.ground(x, y) ?? Infinity);
      if (!Number.isFinite(foot)) foot = 0;
      if (Math.abs(foot - s.foot) < 0.05) continue;
      s.foot = foot;
      moved = true;
      for (let i = s.from; i < s.to; i++) a[i * 3 + 2] = foot + c.rise[i];
    }
    if (moved) {
      p.needsUpdate = true;
      c.mesh!.geometry.computeVertexNormals();
    }
    return moved;
  }

  reseat(): void {
    let moved = false;
    for (const c of this.cells.values()) if (c.mesh?.visible && this.seat(c)) moved = true;
    if (moved) this.st.changed();
  }

  /** 建物（ID）に色を付ける: 選んでいるものと、つないだ記録の色。 */
  paint(picked: Set<string>, colors: Map<string, string>): void {
    if (picked.size === this.picked.size && [...picked].every((i) => this.picked.has(i)) && colors.size === this.colors.size && [...colors].every(([i, c]) => this.colors.get(i) === c)) return;
    [this.picked, this.colors] = [picked, colors];
    for (const c of this.cells.values()) if (c.mesh) this.tint(c);
    this.st.changed();
  }

  private tint(c: Cell): void {
    const a = c.mesh!.geometry.getAttribute("color") as THREE.BufferAttribute;
    const plain = c.mesh!.userData.plain as Float32Array;
    const out = a.array as Float32Array;
    out.set(plain);
    for (const s of c.spots) {
      const own = this.colors.get(s.b.id);
      const picked = this.picked.has(s.b.id);
      if (!own && !picked) continue;
      const [r, g, b] = linear(rgbOf(own ?? PICKED));
      // 色分けの中の選択は、ほかの建物の色を薄く（色は状態などの意味を持つので、選んだものも色を変えない）
      const k = own && this.picked.size && !picked ? 0.25 : 0.8;
      for (let i = s.from; i < s.to; i++) out.set([r * k + plain[i * 3] * (1 - k), g * k + plain[i * 3 + 1] * (1 - k), b * k + plain[i * 3 + 2] * (1 - k)], i * 3);
    }
    a.needsUpdate = true;
  }

  /** 視線（o から d の向き。z は海抜 m）が当たる建物。 */
  through(o: P3, d: P3, cross: (o: P3, d: P3, at: ArrayLike<number>, i: number) => number): { b: LedgerBuilding; t: number } | null {
    let best: { b: LedgerBuilding; t: number } | null = null;
    const l2 = d[0] ** 2 + d[1] ** 2 || 1e-12;
    for (const c of this.cells.values()) {
      if (!c.mesh?.visible) continue;
      const a = c.mesh.geometry.getAttribute("position").array;
      for (const s of c.spots) {
        // 上から見て視線の近くを通らない建物は調べない
        const k = Math.max(0, ((s.x - o[0]) * d[0] + (s.y - o[1]) * d[1]) / l2);
        if (Math.hypot(o[0] + d[0] * k - s.x, o[1] + d[1] * k - s.y) > s.r) continue;
        for (let i = s.from; i < s.to; i += 3) {
          const t = cross(o, d, a, i * 3);
          if (t < (best?.t ?? Infinity)) best = { b: s.b, t };
        }
      }
    }
    return best;
  }

  /** 場面の真ん中が変わった・色が変わった: 作り直す。 */
  rebuild(): void {
    for (const c of this.cells.values()) if (c.list) this.build(c);
  }

  private dropMesh(c: Cell): void {
    c.mesh?.removeFromParent();
    c.mesh?.geometry.dispose();
    c.mesh?.material.dispose();
    c.mesh = null;
  }

  private trim(): void {
    if (this.cells.size <= KEEP) return;
    const old = [...this.cells.values()].filter((c) => c.used !== this.tick).sort((a, b) => a.used - b.used);
    for (const c of old.slice(0, this.cells.size - KEEP)) {
      this.dropMesh(c);
      this.cells.delete(c.key);
    }
  }

  dispose(): void {
    this.gone = true;
    this.wanted = [];
    for (const c of this.cells.values()) this.dropMesh(c);
    this.cells.clear();
  }
}

function formOf(b: LedgerBuilding, rows: ThreeDRow[], origin: P2): Form {
  const s = shownOf(b, rows, [], origin);
  return { lod: s.lod, ...meshOf(s), outline: s.outline };
}

const tone = new THREE.Color();
/** sRGB の色（0〜1）→ 光の計算に使う線形の値。 */
function linear(c: [number, number, number]): [number, number, number] {
  tone.setRGB(c[0], c[1], c[2], THREE.SRGBColorSpace);
  return [tone.r, tone.g, tone.b];
}
