// 3D マップの地面: 標高の格子（65 × 65 点）に背景地図の絵を貼ったタイルを、近くほど細かく並べる（四分木）。
//
// - 読むのは、画面に要る細かさのタイル（葉）と、その間の代わりになる粗いタイル（3 段ごと）だけ。葉がそろうまでは、読めている
//   粗いタイルのその部分だけを描く（部分 = 同じ頂点の一部の三角形）。引いたときは、読めている細かいタイルをそのまま描く。
// - 高さを持たない形（2D と同じ見た目の面・線・画像の範囲）は、背景地図の絵の上に描いて貼る（Drape）。選択が変わったら上の絵だけ描き直す。
// - 縁の隙間は、下へ伸ばした縁（スカート）で隠す。高さの強調は場面の側（z の倍率）で掛けるので、ここは海抜 m のまま。
import * as THREE from "three";
import { WORLD } from "../map/world";
import { type Frame, HALF, tileBox, toLocal } from "./frame";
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
  readonly box: Box;
  constructor(readonly z: number, readonly x: number, readonly y: number, readonly parent: Tile | null, f: Frame) {
    this.box = tileBox(z, x, y);
    this.seat(f);
  }

  seat(f: Frame): void {
    [this.x0, this.y1] = toLocal(f, this.box[0], this.box[3]);
    this.size = (this.box[2] - this.box[0]) * f.k;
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
  private roots: Tile[] = [];
  private ready = new Set<Tile>();
  private tick = 0;
  private version = 0;
  private wetted = false;
  private gone = false;
  private drape: Drape | null = null;
  private ray = new THREE.Vector3();
  /** 描いたタイルの数・まだ読んでいる数。 */
  shown = 0;
  loading = 0;

  /**
   * changed: 描き直してほしい（loaded: タイルが読めたので。急がない）。grounded: 新しい標高が入った（地面に立つものを置き直す）。
   */
  constructor(private frame: Frame, private heights: Heights | null, private painter: Painter, private renderer: THREE.WebGLRenderer, private changed: (loaded?: boolean) => void, private grounded: () => void) {
    this.plant();
  }

  private plant(): void {
    const at = Math.floor((this.frame.x + HALF) / WORLD);
    this.roots = [at - 1, at, at + 1].map((x) => new Tile(0, x, 0, null, this.frame));
  }

  /** 真ん中を取り直す（タイルはそのまま使う）。 */
  setFrame(f: Frame): void {
    this.frame = f;
    const at = Math.floor((f.x + HALF) / WORLD);
    if (this.roots[1].x !== at) {
      const old = new Map(this.roots.map((r) => [r.x, r]));
      this.roots = [at - 1, at, at + 1].map((x) => {
        const kept = old.get(x);
        old.delete(x);
        return kept ?? new Tile(0, x, 0, null, f);
      });
      for (const r of old.values()) this.walk(r, (t) => this.forget(t));
    }
    for (const r of this.roots) this.walk(r, (t) => t.seat(f));
  }

  /** 背景地図を変えた: 絵を描き直す（標高は覚えているものを使う）。 */
  setPainter(p: Painter): void {
    this.painter = p;
    for (const r of this.roots) this.walk(r, (t) => this.forget(t));
    this.plant();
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
    const box = new THREE.Box3();
    const p = cam.position;
    const high = p.z - (this.zAt(p.x, p.y) ?? 0) * exaggeration;
    for (const m of this.group.children) m.visible = false;
    this.shown = this.loading = 0;
    const wet: Tile[] = [];

    const sees = (t: Tile): boolean => {
      const skirt = t.size * 0.02;
      box.min.set(t.x0, t.y1 - t.size, (t.low - skirt) * exaggeration);
      box.max.set(t.x0 + t.size, t.y1, t.top * exaggeration);
      return frustum.intersectsBox(box);
    };
    const away = (t: Tile): number => Math.max(1, Math.hypot(
      Math.max(0, t.x0 - p.x, p.x - t.x0 - t.size), Math.max(0, t.y1 - t.size - p.y, p.y - t.y1), Math.max(0, p.z - t.top * exaggeration),
    ));
    const draw = (t: Tile, m: THREE.Object3D): void => {
      m.visible = true;
      this.shown++;
      if (t.used !== this.tick) wet.push(t);
      t.used = this.tick;
    };
    const visit = (t: Tile, over: Tile | null): void => {
      if (!sees(t)) return;
      const dist = away(t);
      const slant = Math.sqrt(Math.max(FLATTEST, Math.min(1, high / dist)));
      if (t.z < DEEPEST && ((t.size / TILE_PX) * f * slant) / dist > COARSE_PX) {
        t.kids ??= [[0, 0], [1, 0], [0, 1], [1, 1]].map(([a, b]) => new Tile(t.z + 1, t.x * 2 + a, t.y * 2 + b, t, this.frame));
        for (const k of t.kids) if (k.state !== "ready") [k.low, k.top] = [t.low, t.top];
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
    for (const r of this.roots) visit(r, null);
    this.dress(wet);
    this.trim();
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
    eachVertex((k, i, j, down) => {
      pos.set(down ? [i / M + out(i), -j / M - out(j), at(i, j) - skirt] : [i / M, -j / M, at(i, j)], k * 3);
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
    t.mesh = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ map }));
    this.settle(t, t.mesh);
    [t.base, t.h, t.low, t.top, t.state] = [canvas, h, lo, hi, "ready"];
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
    let t = this.roots.find((r) => x >= r.x0 && x < r.x0 + r.size && y <= r.y1 && y > r.y1 - r.size) ?? null;
    let best: Tile | null = null;
    while (t) {
      if (t.state === "ready") best = t;
      if (!t.kids) break;
      const half = t.size / 2;
      t = t.kids[(x >= t.x0 + half ? 1 : 0) + (y <= t.y1 - half ? 2 : 0)];
    }
    return best ? heightIn(best.h!, ((x - best.x0) / best.size) * M, ((best.y1 - y) / best.size) * M) : null;
  }

  /** 視線が地面に当たる所（場面の座標。z は強調した高さ）。当たらなければ null。 */
  hit(ray: THREE.Ray, exaggeration: number, far: number): THREE.Vector3 | null {
    const above = (t: number): number => {
      ray.at(t, this.ray);
      return this.ray.z - (this.zAt(this.ray.x, this.ray.y) ?? 0) * exaggeration;
    };
    let t = 0;
    let gap = above(0);
    if (gap < 0) return null;
    for (let i = 0; i < 600 && t < far; i++) {
      // 地面までの高さに合わせて進む（近いほど細かく）
      const next = t + Math.max(0.5, t * 0.002, gap * 0.4);
      const g = above(next);
      if (g <= 0) {
        let [a, b] = [t, next];
        for (let k = 0; k < 24; k++) {
          const mid = (a + b) / 2;
          if (above(mid) > 0) a = mid;
          else b = mid;
        }
        return ray.at(b, new THREE.Vector3());
      }
      [t, gap] = [next, g];
    }
    return null;
  }

  dispose(): void {
    this.gone = true;
    for (const r of this.roots) this.walk(r, (t) => this.forget(t));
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
