// 3D マップの地面: 標高の格子（65 × 65 点）に背景地図の絵を貼ったタイルを、近くほど細かく並べる（四分木）。
//
// - 読むのは、画面に要る細かさのタイル（葉）と、その間の代わりになる粗いタイル（3 段ごと）だけ。葉がそろうまでは、読めている
//   粗いタイルのその部分だけを描く（部分 = 同じ頂点の一部の三角形）。引いたときは、読めている細かいタイルをそのまま描く。
// - 高さを持たない形（2D と同じ見た目の面・線・画像の範囲）は、背景地図の絵の上に描いて貼る（Drape）。選択が変わったら上の絵だけ描き直す。
// - 縁の隙間は、下へ伸ばした縁（スカート）で隠す。高さの強調は場面の側（z の倍率）で掛けるので、ここは海抜 m のまま。
import * as THREE from "three";
import { type Frame, tileBox, toLocal } from "./frame";
import { type Screen, rounded } from "./gl";
import { type Bend, R, type V3, bend, bendOf, horizonAngle, strike, unbend, upAt } from "./globe";
import { type Heights, N, heightIn } from "./heights";
import { type Painter, TILE_PX } from "./painter";

const M = N - 1;
const VERTS = N * N + 4 * N;
/** 絵の 1 画素が画面の何 px より大きくなったら細かくするか。斜めに見る所は縦に縮むので、そのぶん粗くてよい（下限つき）。 */
const COARSE_PX = 1.3;
const FLATTEST = 0.35;
const DEEPEST = 20;
/** 代わりに読む粗いタイルの段の間隔。 */
const STEP = 3;
/** 残す枚数（1 枚が約 2.5 MB）。 */
const KEEP = 80;
/** 1 コマで貼り直す時間の上限（ms）。 */
const DRAPE_MS = 14;
/** 極の代わりの縦の位置（Web メルカトル。緯度 89.99° あたり）。 */
const POLE = 9 * R;

type Box = [number, number, number, number];

/** 地面に貼る形。範囲は Web メルカトル（経度 180° を超えることがある）。 */
export interface Drape {
  touches(box: Box): boolean;
  paint(g: CanvasRenderingContext2D, box: Box, px: number): void;
}

/** 頂点の番号（タイル全体と縁のスカート。どのタイルも同じ）。 */
const FULL = (() => {
  const idx: number[] = [];
  for (let j = 0; j < M; j++) for (let i = 0; i < M; i++) idx.push(...cell(i, j));
  for (let e = 0; e < 4; e++) {
    for (let t = 1; t < N; t++) {
      const [a, b] = [rim(e, t - 1), rim(e, t)].map(([i, j]) => j * N + i);
      const k = N * N + e * N + t;
      idx.push(a, b, k - 1, b, k, k - 1); // 表は外側（裏から見ると暗く照らされるため）
    }
  }
  return new THREE.BufferAttribute(new Uint16Array(idx), 1);
})();
const UV = (() => {
  const uv = new Float32Array(VERTS * 2);
  eachVertex((k, i, j) => uv.set([i / M, 1 - j / M], k * 2));
  return new THREE.BufferAttribute(uv, 2);
})();

/** 格子の 1 ますの 2 つの三角形（対角線は北東と南西の角。heightIn と同じ分け方）。 */
function cell(i: number, j: number): number[] {
  const a = j * N + i;
  return [a, a + N, a + 1, a + 1, a + N, a + N + 1];
}
/** 縁の点（e: 北・東・南・西）。 */
function rim(e: number, t: number): [number, number] {
  return e === 0 ? [t, 0] : e === 1 ? [M, t] : e === 2 ? [M - t, M] : [0, M - t];
}
function eachVertex(put: (k: number, i: number, j: number, skirt: boolean) => void): void {
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) put(j * N + i, i, j, false);
  for (let e = 0; e < 4; e++) for (let t = 0; t < N; t++) put(N * N + e * N + t, ...rim(e, t), true);
}

class Tile {
  kids: Tile[] | null = null;
  state: "none" | "asked" | "ready" = "none";
  /** 最後に要った回・描いた回。 */
  need = -1;
  used = -1;
  rank = 0;
  /** 標高（m）。読めるまでは親の値の範囲。 */
  h: Float32Array | null = null;
  low = 0;
  top = 800;
  /** 一度読んで、標高の範囲が分かっている（消しても覚えておく。親の広い範囲に戻すと、見える → 読む → 見えない → 消す をくり返す）。 */
  known = false;
  base: HTMLCanvasElement | null = null;
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshLambertMaterial> | null = null;
  patches = new Map<string, THREE.Mesh>();
  /** 貼った形の版と、何か貼ってあるか。 */
  drape = -1;
  draped = false;
  /** 場面の中の範囲（北西の角と 1 辺）。 */
  x0 = 0;
  y1 = 0;
  size = 0;
  /** 地面での 1 辺の長さ（m。範囲の中でいちばん赤道に近い所）。 */
  span = 0;
  /** 球の上で囲む箱・真ん中の真上の向き・真ん中からの広がり（角度）。標高の範囲・強調が変わったら作り直す。 */
  round: { key: string; box: THREE.Box3; up: V3; wide: number } | null = null;
  readonly box: Box;
  constructor(readonly z: number, readonly x: number, readonly y: number, readonly parent: Tile | null, f: Frame) {
    this.box = tileBox(z, x, y);
    this.seat(f);
  }

  seat(f: Frame): void {
    [this.x0, this.y1] = toLocal(f, this.box[0], this.box[3]);
    this.size = (this.box[2] - this.box[0]) * f.k;
    const near = this.box[1] < 0 && this.box[3] > 0 ? 0 : Math.min(Math.abs(this.box[1]), Math.abs(this.box[3]));
    this.span = (this.box[2] - this.box[0]) / Math.cosh(near / R);
    this.round = null;
    for (const m of [this.mesh, ...this.patches.values()]) this.place(m);
  }

  place(m: THREE.Object3D | null): void {
    m?.position.set(this.x0, this.y1, 0);
    m?.scale.set(this.size, this.size, 1);
    m?.updateMatrix();
  }

  drop(): void {
    // 頂点の番号と絵の座標はどのタイルも同じものを使うので、消さない
    for (const m of [this.mesh, ...this.patches.values()] as (THREE.Mesh | null)[]) {
      if (!m) continue;
      m.removeFromParent();
      if (m === this.mesh) continue;
      m.geometry.index = null;
      m.geometry.deleteAttribute("position").deleteAttribute("normal").deleteAttribute("uv");
      m.geometry.dispose();
    }
    if (this.mesh) {
      this.mesh.geometry.index = null;
      this.mesh.geometry.deleteAttribute("uv");
      this.mesh.geometry.dispose();
      this.mesh.material.map?.dispose();
      this.mesh.material.dispose();
    }
    this.mesh = this.h = this.base = null;
    this.patches.clear();
    this.state = "none";
    this.drape = -1;
    this.draped = false;
  }
}

export class Terrain {
  readonly group = new THREE.Group();
  private root: Tile;
  private bend: Bend;
  private ready = new Set<Tile>();
  private tick = 0;
  private version = 0;
  private wetted = false;
  private gone = false;
  private drape: Drape | null = null;
  /** 描いたタイルの数・まだ読んでいる数。 */
  shown = 0;
  loading = 0;

  /**
   * changed: 描き直してほしい（loaded: タイルが読めたので。急がない）。grounded: 新しい標高が入った（地面に立つものを置き直す）。
   */
  constructor(private frame: Frame, private heights: Heights | null, private painter: Painter, private renderer: THREE.WebGLRenderer, private screen: Screen, private changed: (loaded?: boolean) => void, private grounded: () => void) {
    this.bend = bendOf(frame);
    this.root = new Tile(0, 0, 0, null, frame);
  }

  /** 真ん中を取り直す（タイルはそのまま使う）。 */
  setFrame(f: Frame): void {
    this.frame = f;
    this.bend = bendOf(f);
    this.walk(this.root, (t) => t.seat(f));
  }

  /** 背景地図を変えた: 絵を描き直す（標高は覚えているものを使う）。 */
  setPainter(p: Painter): void {
    this.painter = p;
    this.walk(this.root, (t) => this.forget(t));
    this.root = new Tile(0, 0, 0, null, this.frame);
    this.changed();
  }

  setDrape(d: Drape | null): void {
    this.drape = d;
    this.version++;
    this.changed();
  }

  private walk(t: Tile, f: (t: Tile) => void): void {
    f(t);
    for (const k of t.kids ?? []) this.walk(k, f);
  }

  private forget(t: Tile): void {
    this.ready.delete(t);
    t.drop();
  }

  /** 見えるタイルを決めて、足りないものを読む。exaggeration: 高さの強調（場面の z の倍率）。heightPx: 画面の高さ（CSS の px）。 */
  update(cam: THREE.PerspectiveCamera, heightPx: number, exaggeration: number): void {
    this.tick++;
    const f = heightPx / (2 * Math.tan((cam.fov * Math.PI) / 360));
    const frustum = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
    const p = cam.position;
    const eye = unbend(this.bend, [p.x, p.y, p.z]);
    const far = R + eye[2];
    const over_ = new THREE.Vector3(p.x, p.y, p.z + R).divideScalar(far);
    for (const m of this.group.children) m.visible = false;
    this.shown = this.loading = 0;
    const wet: Tile[] = [];

    /** 地球の中心で見た、カメラの真下からタイルのいちばん近い所までの角度。 */
    const angle = (t: Tile): number => {
      const { up, wide } = this.roundOf(t, exaggeration);
      return Math.max(0, Math.acos(Math.max(-1, Math.min(1, over_.x * up[0] + over_.y * up[1] + over_.z * up[2]))) - wide);
    };
    const sees = (t: Tile): boolean => frustum.intersectsBox(this.roundOf(t, exaggeration).box) && angle(t) <= horizonAngle(eye[2], Math.max(0, t.top) * exaggeration);
    const away = (t: Tile): [number, number] => {
      const a = angle(t);
      const s = Math.sin(a / 2);
      const round = Math.sqrt(eye[2] * eye[2] + 4 * R * far * s * s);
      const dist = Math.max(1, round - Math.max(0, t.top) * exaggeration, this.roundOf(t, exaggeration).box.distanceToPoint(p));
      // 地面から見上げたカメラの高さ（sin）
      return [dist, (eye[2] - 2 * far * s * s) / Math.max(1, round)];
    };
    const draw = (t: Tile, m: THREE.Object3D): void => {
      m.visible = true;
      this.shown++;
      if (t.used !== this.tick) wet.push(t);
      t.used = this.tick;
    };
    const visit = (t: Tile, over: Tile | null): void => {
      if (!sees(t)) return;
      const [dist, rise] = away(t);
      const slant = Math.sqrt(Math.max(FLATTEST, Math.min(1, rise)));
      if (t.z < DEEPEST && ((t.span / TILE_PX) * f * slant) / dist > COARSE_PX) {
        t.kids ??= [[0, 0], [1, 0], [0, 1], [1, 1]].map(([a, b]) => new Tile(t.z + 1, t.x * 2 + a, t.y * 2 + b, t, this.frame));
        for (const k of t.kids) if (!k.known) [k.low, k.top] = [t.low, t.top];
        for (const k of t.kids) visit(k, t.state === "ready" ? t : over);
        return;
      }
      if (t.state === "ready") return draw(t, t.mesh!);
      this.want(t, 1e9 + dist);
      const finer = this.finer(t, 3);
      if (finer) {
        for (const k of finer) if (sees(k)) draw(k, k.mesh!);
        return;
      }
      if (over && t.z - over.z <= 6) draw(over, this.patch(over, t));
      // 代わりになる粗いタイルがなければ、先にそれを読む
      if (!over || t.z - over.z > STEP) {
        let c = t.parent;
        while (c && c.z % STEP) c = c.parent;
        if (c && c.state !== "ready") this.want(c, dist);
      }
    };
    visit(this.root, null);
    this.dress(wet);
    this.trim();
  }

  /** タイルを球の上で囲む箱（格子の点を曲げて、間のふくらみを足す）。 */
  private roundOf(t: Tile, exaggeration: number): NonNullable<Tile["round"]> {
    const key = `${t.low}|${t.top}|${exaggeration}`;
    if (t.round?.key === key) return t.round;
    const n = t.z < 3 ? 8 : t.z < 6 ? 4 : 2;
    const box = new THREE.Box3();
    const at = new THREE.Vector3();
    const [cx, cy] = [t.x0 + t.size / 2, t.y1 - t.size / 2];
    const up = upAt(this.bend, cx, cy);
    let least = 1;
    for (let i = 0; i <= n; i++) {
      for (let j = 0; j <= n; j++) {
        const [x, y] = [t.x0 + (t.size * i) / n, t.y1 - (t.size * j) / n];
        for (const z of [(t.low - t.size * 0.02) * exaggeration, t.top * exaggeration]) box.expandByPoint(at.set(...bend(this.bend, x, y, z)));
        const u = upAt(this.bend, x, y);
        least = Math.min(least, up[0] * u[0] + up[1] * u[1] + up[2] * u[2]);
      }
    }
    // 極のタイルは、極まで
    if (t.y === 0 || t.y === 2 ** t.z - 1) box.expandByPoint(at.set(...bend(this.bend, cx, (t.y === 0 ? 1 : -1) * POLE * this.frame.k - this.frame.y * this.frame.k, 0)));
    const step = t.span / R / n;
    box.expandByScalar(R * (1 - Math.cos(Math.min(Math.PI, step) / 2)) * 1.5);
    return (t.round = { key, box, up, wide: t.z < 2 ? Math.PI : Math.acos(Math.max(-1, least)) + (t.y === 0 || t.y === 2 ** t.z - 1 ? 0.09 : 0) });
  }

  private want(t: Tile, rank: number): void {
    if (t.need === this.tick) {
      t.rank = Math.min(t.rank, rank);
      return;
    }
    t.need = this.tick;
    t.rank = rank;
    this.loading++;
    if (t.state !== "none") return;
    t.state = "asked";
    let grid: Promise<Float32Array> | null = null;
    const painter = this.painter;
    painter.add({
      box: t.box, rank: () => t.rank, wanted: () => t.need >= this.tick - 1,
      begin: () => {
        grid = this.heights?.grid(t.z, ((t.x % 2 ** t.z) + 2 ** t.z) % 2 ** t.z, t.y, N) ?? null;
      },
      done: (canvas) => {
        if (!canvas) {
          if (t.state === "asked") t.state = "none";
          return;
        }
        void (grid ?? Promise.resolve(new Float32Array(N * N))).then((h) => {
          if (this.gone || painter !== this.painter || t.state !== "asked") return;
          this.build(t, canvas, h);
          this.changed(true);
          this.grounded();
        });
      },
    });
  }

  /** 読めた 1 枚を場面に置く。 */
  private build(t: Tile, canvas: HTMLCanvasElement, h: Float32Array): void {
    const pos = new Float32Array(VERTS * 3);
    const nor = new Float32Array(VERTS * 3);
    const at = (i: number, j: number): number => h[Math.max(0, Math.min(M, j)) * N + Math.max(0, Math.min(M, i))];
    let [lo, hi] = [Infinity, -Infinity];
    for (const v of h) [lo, hi] = [Math.min(lo, v), Math.max(hi, v)];
    const skirt = t.size * 0.02;
    // スカートの裾は少し外へ（となりのタイルとの 1 画素の隙間から背景が見えないように）
    const out = (v: number): number => (v === 0 ? -0.004 : v === M ? 0.004 : 0);
    // いちばん北・南のタイルの縁は、極まで伸ばして穴をふさぐ（背景地図は緯度 85° まで）
    const [north, south] = [t.y === 0, t.y === 2 ** t.z - 1];
    const wide = t.box[2] - t.box[0];
    eachVertex((k, i, j, down) => {
      const e = Math.floor((k - N * N) / N);
      if (down && ((e === 0 && north) || (e === 2 && south))) pos.set([i / M, north && e === 0 ? (POLE - t.box[3]) / wide : -(t.box[3] + POLE) / wide, 0], k * 3);
      else pos.set(down ? [i / M + out(i), -j / M - out(j), at(i, j) - skirt] : [i / M, -j / M, at(i, j)], k * 3);
      const gx = ((at(i + 1, j) - at(i - 1, j)) * M) / (Math.min(M, i + 1) - Math.max(0, i - 1));
      const gy = ((at(i, j - 1) - at(i, j + 1)) * M) / (Math.min(M, j + 1) - Math.max(0, j - 1));
      const l = Math.hypot(gx, gy, 1);
      nor.set([-gx / l, -gy / l, 1 / l], k * 3);
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    g.setAttribute("normal", new THREE.BufferAttribute(nor, 3));
    g.setAttribute("uv", UV);
    g.setIndex(FULL);
    const map = new THREE.CanvasTexture(canvas);
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    t.mesh = new THREE.Mesh(g, rounded(new THREE.MeshLambertMaterial({ map }), this.screen));
    this.settle(t, t.mesh);
    [t.base, t.h, t.low, t.top, t.state] = [canvas, h, lo, hi, "ready"];
    t.known = true;
    this.ready.add(t);
  }

  private settle(t: Tile, m: THREE.Mesh): void {
    m.frustumCulled = false;
    m.matrixAutoUpdate = false;
    m.visible = false;
    t.place(m);
    this.group.add(m);
  }

  /** 読めた粗いタイルの、細かいタイル t の部分だけ。 */
  private patch(over: Tile, t: Tile): THREE.Mesh {
    const key = `${t.z}/${t.x}/${t.y}`;
    let m = over.patches.get(key);
    if (!m) {
      const n = 2 ** (t.z - over.z);
      const side = M / n;
      const [i0, j0] = [(t.x - over.x * n) * side, (t.y - over.y * n) * side];
      const idx: number[] = [];
      for (let j = 0; j < side; j++) for (let i = 0; i < side; i++) idx.push(...cell(i0 + i, j0 + j));
      const from = over.mesh!.geometry;
      const g = new THREE.BufferGeometry();
      for (const name of ["position", "normal", "uv"]) g.setAttribute(name, from.getAttribute(name));
      g.setIndex(new THREE.BufferAttribute(new Uint16Array(idx), 1));
      m = new THREE.Mesh(g, over.mesh!.material);
      this.settle(over, m);
      over.patches.set(key, m);
    }
    return m;
  }

  /** 読めている細かいタイルだけで t を覆えるなら、それら。 */
  private finer(t: Tile, deep: number): Tile[] | null {
    if (!t.kids || !deep) return null;
    const out: Tile[] = [];
    for (const k of t.kids) {
      const got = k.state === "ready" ? [k] : this.finer(k, deep - 1);
      if (!got) return null;
      out.push(...got);
    }
    return out;
  }

  /** 貼る形が変わったタイルの絵を描き直す（1 コマで描き切れなければ、次のコマで続き）。 */
  private dress(tiles: Tile[]): void {
    const start = performance.now();
    this.wetted = false;
    for (const t of tiles) {
      if (t.drape === this.version) continue;
      const has = Boolean(this.drape?.touches(t.box));
      if (!has && !t.draped) {
        t.drape = this.version;
        continue;
      }
      if (performance.now() - start > DRAPE_MS) {
        this.wetted = true;
        this.changed();
        return;
      }
      const map = t.mesh!.material.map!;
      if (has) {
        const c = scratch();
        const g = c.getContext("2d")!;
        g.setTransform(1, 0, 0, 1, 0, 0);
        g.globalAlpha = 1;
        g.drawImage(t.base!, 0, 0);
        g.save();
        this.drape!.paint(g, t.box, TILE_PX);
        g.restore();
        map.image = c;
      } else map.image = t.base!;
      map.needsUpdate = true;
      // 作業用の 1 枚を使い回すので、すぐ送る
      this.renderer.initTexture(map);
      if (has) map.image = t.base!;
      t.draped = has;
      t.drape = this.version;
    }
  }

  /** まだ貼り直す形が残っているか。 */
  get dressing(): boolean {
    return this.wetted;
  }

  private trim(): void {
    const keep = Math.max(KEEP, Math.round(this.shown * 1.5));
    if (this.ready.size <= keep) return;
    const old = [...this.ready].filter((t) => t.used !== this.tick).sort((a, b) => a.used - b.used);
    for (const t of old.slice(0, this.ready.size - keep)) this.forget(t);
  }

  /** 場面の点（x・y）の下の地面の高さ（海抜 m。読めている中でいちばん細かいタイルから。まだなら null）。 */
  zAt(x: number, y: number): number | null {
    // 経度はひと回りの中へ
    const x0 = this.root.x0;
    x = x0 + ((((x - x0) % this.root.size) + this.root.size) % this.root.size);
    let t: Tile | null = this.root;
    let best: Tile | null = null;
    while (t) {
      if (t.state === "ready") best = t;
      if (!t.kids) break;
      const half: number = t.size / 2;
      t = t.kids[(x >= t.x0 + half ? 1 : 0) + (y <= t.y1 - half ? 2 : 0)];
    }
    return best ? heightIn(best.h!, ((x - best.x0) / best.size) * M, ((best.y1 - y) / best.size) * M) : null;
  }

  /** 視線が地面に当たる所（平らな場面の座標。z は強調した高さ）と、そこまでの長さ。当たらなければ null。 */
  hit(ray: THREE.Ray, exaggeration: number): { x: number; y: number; z: number; t: number } | null {
    const [o, d]: V3[] = [[ray.origin.x, ray.origin.y, ray.origin.z], [ray.direction.x, ray.direction.y, ray.direction.z]];
    const at = (t: number): V3 => unbend(this.bend, [o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t]);
    const above = (t: number): number => {
      const [x, y, z] = at(t);
      return z - (this.zAt(x, y) ?? 0) * exaggeration;
    };
    // いちばん高い山より上は飛ばす
    const roof = Math.max(0, this.root.top, 9000) * exaggeration;
    let t = o[2] > roof ? strike(o, d, roof) ?? -1 : 0;
    if (t < 0) return null;
    let gap = above(t);
    if (gap < 0) return null;
    for (let i = 0; i < 600; i++) {
      // 地面までの高さに合わせて進む（近いほど細かく）
      const next = t + Math.max(0.5, t * 0.0005, gap * 0.4);
      const g = above(next);
      if (g <= 0) {
        let [a, b] = [t, next];
        for (let k = 0; k < 24; k++) {
          const mid = (a + b) / 2;
          if (above(mid) > 0) a = mid;
          else b = mid;
        }
        const [x, y] = at(b);
        return { x, y, z: (this.zAt(x, y) ?? 0) * exaggeration, t: b };
      }
      if (g > gap && g > roof) return null;
      [t, gap] = [next, g];
    }
    return null;
  }

  dispose(): void {
    this.gone = true;
    this.walk(this.root, (t) => this.forget(t));
  }
}

let work: HTMLCanvasElement | null = null;
/** 絵を重ねる作業用の 1 枚。 */
function scratch(): HTMLCanvasElement {
  if (!work) {
    work = document.createElement("canvas");
    work.width = work.height = TILE_PX;
  }
  return work;
}
