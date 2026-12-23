// 3D マップの場面: 地面（terrain.ts）・記録（layers.ts）・建物（buildings.ts）・ラベル（tags.ts）を 1 つのカメラ（eye.ts）で描く。引くと
// 地球儀、寄ると標高の起伏と建物。描くのは変わったときだけ。GPU のない PC では、動かしている間だけ
// 粗く描く。WebGL が使えなければ作れない（投げる）。形は frame.ts の
// 平らな座標（真ん中のまわりの m）で作り、描くときに globe.ts で球の上へ曲げる。高さの強調は、曲げる前の world の z の倍率で掛ける。
import { type Extent, getCenter, isEmpty } from "ol/extent";
import { fromLonLat, toLonLat } from "ol/proj";
import * as THREE from "three";
import { LIGHT, paletteOf } from "../b3d/paint";
import type { LedgerBuilding } from "../b3d/scene";
import { textScale } from "../core/look";
import type { View3d } from "../dash/model";
import type { Hit, LegendGroup, MapInput } from "../dash/panel-map";
import type { BaseMap } from "../map/basemap";
import { gpuName, isRealGpu } from "../map/gpu";
import { recordOf } from "../map/raster";
import { WORLD, nearTo } from "../map/world";
import { Buildings } from "./buildings";
import { Drapes } from "./drape";
import { type P3, cross } from "./forms";
import { Eye, FARTHEST, LOWEST } from "./eye";
import { type Frame, frameAt, toLocal, toMap } from "./frame";
import { Sheet, Sky, liftOf, screen } from "./gl";
import { type Bend, R, bend, bendOf, horizonAngle, unbend, upAt } from "./globe";
import type { HeightSource } from "./heights";
import { Heights } from "./heights";
import { Layers3d } from "./layers";
import { Painter } from "./painter";
import { type Project, type Tag, Tags } from "./tags";
import { Terrain } from "./terrain";

const FOV = 40;
const RAD = Math.PI / 180;
/** カメラと地面の間（m）。 */
const CLEAR = 4;
/** 寄せるときのいちばん近い距離（m。点 1 つのとき）。 */
const CLOSEST = 1500;
/** 記録の広がりがこれより大きければ、地球の全体を見せる（地球の中心で見た角度の半分）と、ひと回りしているときの正面。 */
const WHOLE = 1;
const HOME = { lon: 138, lat: 20 };
/** 動かし終えてから、細かく描き直すまで（ms）。 */
const STILL_MS = 180;
/** 地面に立つものを置き直す間隔（ms）。 */
const SEAT_MS = 250;
/** 読めたタイルをまとめて描く間隔（ms。GPU のない PC では、描く間は次のタイルを読めないので長く）。 */
const LOAD_MS = { gpu: 50, slow: 300 };

/** 見ている所（パネルを作り直したときに引き継ぐ）。 */
export interface Seat3d {
  view: View3d;
  fitted: string;
  fittedData: string;
  moved: boolean;
}

export interface Handlers {
  /** 押した（記録か、記録にない建物）。何もなければ null。 */
  onPick: (hit: Hit | null, building: LedgerBuilding | null, add: boolean, pixel: [number, number]) => void;
  onHover: (text: string, x: number, y: number) => void;
  onMove: () => void;
  /** 読めなかった理由・建物の様子（変わるたび）。 */
  onNotes: (notes: Notes) => void;
}
export interface Notes {
  base: string;
  dem: string;
  buildings: string;
  /** 出典（HTML）。 */
  credit: string;
}

const SKY = { light: "#dbe6f0", dark: "#121a22" };
/** 高い所から見たときの、地球の外の色。 */
const SPACE = { light: "#0d1828", dark: "#0a0f16" };
const GROUND = { light: "#d5dbd3", dark: "#2a3138" };

export class Map3d {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private world = new THREE.Group();
  private camera = new THREE.PerspectiveCamera(FOV, 1, 1, 1e6);
  private eye: Eye;
  private bend: Bend;
  private screen = screen();
  private sky = new Sky(this.screen);
  private sheet = new Sheet();
  private tags = new Tags();
  private off = document.createElement("div");
  private frame: Frame = frameAt(...(fromLonLat([137.5, 37.5]) as [number, number]));
  private painter: Painter;
  private terrain: Terrain;
  private layers: Layers3d;
  private buildings: Buildings | null = null;
  private heights: Heights | null = null;
  private ro: ResizeObserver;
  private w = 0;
  private h = 0;
  private dark = false;
  private toned = false;
  private exaggeration = 1;
  private slow = !isRealGpu(gpuName());
  private moving = false;
  private queued = 0;
  private stillTimer = 0;
  private seatTimer = 0;
  private loadTimer = 0;
  private extent: Extent | null = null;
  private fitted = "";
  private fittedData = "";
  private moved = false;
  private fitLater = false;
  /** 寄せたときの見え方（地面の高さが分かったら、人が動かすまでは高さを合わせ直す）。 */
  private pose: View3d | null = null;
  private start: View3d | null = null;
  private base: BaseMap | null = null;
  private notes: Notes = { base: "", dem: "", buildings: "", credit: "" };
  private down: { x: number; y: number; at: number } | null = null;
  private pointer: [number, number] | null = null;
  private gone = false;
  /** 記録にある建物（建物 ID → 組と行）。 */
  private linked = new Map<string, Hit>();
  /** 描いた回数・かかった時間（テスト・計測）。 */
  frames = 0;
  lastMs = 0;

  constructor(private host: HTMLElement, private on: Handlers) {
    this.renderer = new THREE.WebGLRenderer({ antialias: !this.slow, preserveDrawingBuffer: true, powerPreference: "high-performance" });
    this.off.className = "map3dPainter";
    this.off.setAttribute("aria-hidden", "true");
    this.off.style.cssText = "position:fixed;left:-4000px;top:0;visibility:hidden;pointer-events:none";
    document.body.appendChild(this.off);
    const el = this.renderer.domElement;
    el.className = "map3dCanvas absolute inset-0 block h-full w-full touch-none outline-none";
    el.setAttribute("aria-label", "3D マップ（ドラッグで移動・右ドラッグで回転・ホイールで拡大縮小）");
    host.append(el, this.tags.canvas);
    this.scene.fog = new THREE.Fog(SKY.light, 1, 2);
    // 起伏のない地面が、背景地図のそのままの色になる明るさ（π = 空の光 + 太陽の光 × 上向きの割合）
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(...LIGHT);
    this.scene.add(new THREE.AmbientLight(0xffffff, Math.PI - (1.6 * LIGHT[2]) / Math.hypot(...LIGHT)), sun, this.world);
    this.scene.add(this.sky.mesh);
    this.bend = bendOf(this.frame);
    this.screen.uBend.value.set(this.bend.rate, this.bend.y0, this.bend.sin0, this.bend.cos0);
    this.eye = new Eye(this.camera, el, this.frame, {
      start: () => {
        this.moved = true;
        this.pose = null;
        this.on.onMove();
        this.on.onHover("", 0, 0);
      },
      change: () => this.stir(), ground: (px, py) => this.terrain.hit(this.eye.rayAt(px, py), this.exaggeration), at: (e) => this.at(e), size: () => [this.w, this.h],
    });
    this.painter = this.newPainter();
    this.terrain = this.newTerrain();
    this.world.add(this.terrain.group);
    const ground = (x: number, y: number) => this.terrain.zAt(x, y);
    this.layers = new Layers3d({
      el: host, world: this.world, screen: this.screen, sheet: this.sheet, frame: () => this.frame, ground, bend: (x, y, z) => bend(this.bend, x, y, z * this.exaggeration),
      version: () => `${this.frame.x},${this.frame.y},${this.exaggeration}`, changed: () => this.draw(),
      redrape: () => this.terrain.setDrape(new Drapes(this.layers?.draped() ?? [])),
    });
    this.place({ lon: 137.5, lat: 37.5, dist: 3e6, az: 0, el: 75 });
    this.listen(el);
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(host);
    this.resize();
  }

  private at(e: MouseEvent): [number, number] {
    const b = this.renderer.domElement.getBoundingClientRect();
    // 中身を拡大しているパネルでは、画面の px と中の px が違う
    return [((e.clientX - b.left) / (b.width || 1)) * this.w, ((e.clientY - b.top) / (b.height || 1)) * this.h];
  }

  private listen(el: HTMLElement): void {
    el.addEventListener("pointerdown", (e) => { this.down = e.button === 0 ? { x: e.clientX, y: e.clientY, at: e.timeStamp } : null; });
    el.addEventListener("pointerup", (e) => {
      const d = this.down;
      this.down = null;
      if (!d || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4) return;
      const p = this.at(e);
      const got = this.pick(...p);
      this.on.onPick(got?.hit ?? null, got?.building ?? null, e.ctrlKey || e.metaKey || e.shiftKey, p);
    });
    el.addEventListener("pointermove", (e) => {
      if (e.buttons) return;
      const first = !this.pointer;
      this.pointer = this.at(e);
      if (first) requestAnimationFrame(() => this.hover());
    });
    el.addEventListener("pointerleave", () => {
      this.pointer = null;
      this.on.onHover("", 0, 0);
    });
    el.addEventListener("webglcontextlost", (e) => e.preventDefault());
    el.addEventListener("webglcontextrestored", () => {
      this.terrain.setDrape(new Drapes(this.layers.draped()));
      this.draw();
    });
  }

  private hover(): void {
    const p = this.pointer;
    this.pointer = null;
    if (!p || this.gone || this.moving) return;
    const got = this.pick(...p);
    this.renderer.domElement.style.cursor = got ? "pointer" : "";
    this.on.onHover(got ? this.tipOf(got) : "", ...p);
  }

  private tipOf(got: { hit: Hit | null; building: LedgerBuilding | null }): string {
    const lines: string[] = [];
    const b = got.building;
    if (got.hit) {
      const input = this.layers.inputOf(got.hit.key);
      const found = input ? recordOf(input, got.hit.row) : null;
      if (input && found) {
        const label = input.looks?.[got.hit.row]?.label ?? input.title;
        if (label) lines.push(label);
        for (const [i, c] of found.columns.entries()) {
          if (/^SHAPE$/i.test(c)) continue;
          if (lines.length > 6) break;
          const v = found.row[i];
          const t = v === null || v === undefined ? "" : String(v);
          lines.push(`${c}: ${t.length > 40 ? `${t.slice(0, 40)}…` : t}`);
        }
      }
    } else if (b) lines.push(b.name || b.id, ...[b.state, b.height !== null ? `高さ ${b.height.toLocaleString("ja-JP")} m` : ""].filter(Boolean));
    return lines.join("\n");
  }

  // ---- 地面・背景地図・建物 ----------------------------------------------------------------------------

  private newPainter(): Painter {
    return new Painter(this.off, this.base, this.dark ? GROUND.dark : GROUND.light, (problem) => this.tell({ base: problem }));
  }
  private newTerrain(): Terrain {
    return new Terrain(this.frame, this.heights, this.painter, this.renderer, this.screen, (loaded) => (loaded ? this.loaded() : this.draw()), () => this.grounded());
  }
  private repaint(): void {
    this.painter.dispose();
    this.painter = this.newPainter();
    this.terrain.setPainter(this.painter);
  }

  setBase(b: BaseMap | null): void {
    if (b?.id === this.base?.id) return;
    this.base = b;
    this.tell({ base: "" });
    this.repaint();
    this.credit();
  }

  /** 標高の読み先（null は起伏のない地面）。読み先を決められなかったら理由。 */
  setHeights(source: HeightSource | null, problem = ""): void {
    this.heights = source ? new Heights(source, (why) => this.tell({ dem: why })) : null;
    this.tell({ dem: problem });
    this.terrain.dispose();
    this.terrain.group.removeFromParent();
    this.terrain = this.newTerrain();
    this.terrain.setDrape(new Drapes(this.layers.draped()));
    this.world.add(this.terrain.group);
    this.credit();
    this.grounded();
    this.draw();
  }

  private credit(): void {
    // 背景地図の出典は設定の HTML（2D の地図と同じくリンクつき）、標高はサービスの文字だけ
    const dem = (this.heights?.credit ?? "").replace(/<[^>]*>/g, "").trim();
    this.tell({ credit: [this.base?.attributions ?? "", dem ? `標高: ${dem}` : ""].filter(Boolean).join("・") });
  }

  setExaggeration(x: number): void {
    if (x === this.exaggeration) return;
    // 見ている所の高さが変わるので、カメラも同じだけ上げ下げする
    this.eye.z += (this.terrain.zAt(this.eye.x, this.eye.y) ?? 0) * (x - this.exaggeration);
    this.exaggeration = x;
    this.world.scale.z = x;
    this.world.updateMatrixWorld(true);
    this.eye.aim();
    this.stir();
  }

  setBuildings(on: boolean): void {
    if (on === Boolean(this.buildings)) return;
    if (on) {
      this.buildings = new Buildings({
        world: this.world, screen: this.screen, frame: () => this.frame, ground: (x, y) => this.terrain.zAt(x, y), palette: () => paletteOf(this.dark),
        changed: () => this.draw(), say: (buildings) => this.tell({ buildings }),
      });
      this.markBuildings();
      this.stir();
    } else {
      this.buildings?.dispose();
      this.buildings = null;
      this.tell({ buildings: "" });
      this.draw();
    }
  }

  /** 画面の色が変わった（明暗・パネルの色）。 */
  setDark(dark: boolean): void {
    if (dark === this.dark && this.toned) return;
    this.dark = dark;
    const sky = new THREE.Color(dark ? SKY.dark : SKY.light);
    this.screen.uSky.value.setStyle(dark ? SKY.dark : SKY.light, THREE.LinearSRGBColorSpace);
    this.sky.mesh.material.uniforms.uSpace.value.setStyle(dark ? SPACE.dark : SPACE.light, THREE.LinearSRGBColorSpace);
    this.toned = true;
    (this.scene.fog as THREE.Fog).color.copy(sky);
    if (!this.base) this.repaint();
    this.buildings?.rebuild();
    this.draw();
  }

  /** 地面が細かくなった: 地面に立つものと、寄せたばかりのカメラを合わせる（まとめて）。 */
  private grounded(): void {
    if (this.seatTimer || this.gone) return;
    this.seatTimer = window.setTimeout(() => {
      this.seatTimer = 0;
      if (this.gone) return;
      this.reseat();
      this.layers.reseat();
      this.buildings?.reseat();
      this.tags.list = this.layers.tags();
      this.draw();
    }, SEAT_MS);
  }

  private tell(part: Partial<Notes>): void {
    const next = { ...this.notes, ...part };
    if ((Object.keys(next) as (keyof Notes)[]).every((k) => next[k] === this.notes[k])) return;
    this.notes = next;
    this.on.onNotes(next);
  }

  // ---- 記録 ------------------------------------------------------------------------------------------

  /** 描く（panel-map.ts の set と同じ決まりで寄せる）。凡例と、描けない層の言葉を返す。 */
  set(inputs: MapInput[], fitKey: string, dataKey: string): { legend: LegendGroup[]; notes: string[] } {
    const { legend, notes, extent } = this.layers.set(inputs);
    this.tags.list = this.layers.tags();
    this.extent = isEmpty(extent) ? null : extent;
    this.link(inputs);
    const key = `${fitKey}|${inputs.filter((x) => x.fit !== false).map((x) => x.specs.length).join(",")}`;
    if ((this.extent || this.start) && (key !== this.fitted || (dataKey !== this.fittedData && !this.moved))) {
      this.fitted = key;
      this.fittedData = dataKey;
      this.moved = false;
      this.home();
    }
    this.draw();
    return { legend, notes };
  }

  /** 建物 ID の列のある記録を、建物とつなぐ（色分けした記録なら、建物もその色）。 */
  private link(inputs: MapInput[]): void {
    this.linked.clear();
    for (const input of inputs) {
      const i = input.data.columns.findIndex((c) => /^BUILDING_ID$/i.test(c));
      if (i >= 0) input.data.rows.forEach((r, row) => { if (r[i]) this.linked.set(String(r[i]), { key: input.key, row }); });
    }
    this.markBuildings();
  }
  private markBuildings(): void {
    if (!this.buildings) return;
    const picked = new Set<string>();
    const colors = new Map<string, string>();
    const of = new Map([...new Set([...this.linked.values()].map((h) => h.key))].map((key) => [key, this.layers.colorsOf(key)]));
    for (const [id, h] of this.linked) {
      if (this.layers.inputOf(h.key)?.selected.has(h.row)) picked.add(id);
      const css = of.get(h.key)?.get(h.row);
      if (css) colors.set(id, css);
    }
    this.buildings.paint(picked, colors);
  }

  select(key: string, selected: Set<number>): void {
    this.layers.select(key, selected);
    this.tags.list = this.layers.tags();
    this.markBuildings();
  }

  /** 行の範囲へ寄せて光らせる（寄せる行がなければ何もしない）。 */
  zoomTo(rows: Map<string, Iterable<number>>, flash = true): boolean {
    const want = new Map([...rows].map(([k, v]) => [k, new Set(v)] as const).filter(([, v]) => v.size));
    const ext = this.layers.extentOf(want);
    if (isEmpty(ext)) return false;
    const now = this.view();
    this.fit(ext, now.az, now.el);
    if (flash) this.layers.flash(want);
    return true;
  }

  /** 画面の色・真ん中が変わった: 記録を作り直す。 */
  rebuild(): void {
    this.layers.rebuild();
    this.tags.list = this.layers.tags();
    this.draw();
  }

  // ---- カメラ ----------------------------------------------------------------------------------------

  /** はじめの見え方（決めていれば、寄せるときにこれへ）。 */
  setStart(v: View3d | null): void {
    const same = JSON.stringify(v) === JSON.stringify(this.start);
    this.start = v;
    if (!same && v && !this.moved) this.home();
  }

  /** 全体に戻す（決めた見え方か、すべての記録が入る範囲）。 */
  home(): void {
    this.moved = false;
    if (this.start) this.place(this.start, true);
    else if (this.extent) this.fit(this.extent);
  }

  /** 経緯度の範囲 [西, 南, 東, 北] へ寄せる（MIKAGE と連動）。 */
  fitLonLat(box: [number, number, number, number]): void {
    const [a, b] = [fromLonLat([box[0], box[1]]), fromLonLat([box[2], box[3]])];
    if (![...a, ...b].every(Number.isFinite)) return;
    this.fit([a[0], a[1], b[0], b[1]]);
    this.moved = true;
  }

  private fit(extent: Extent, az = 0, el?: number): void {
    this.fitLater = !this.w || !this.h;
    if (this.fitLater) return;
    const ext = nearTo(extent, this.frame.x);
    const [x, y] = getCenter(ext);
    const k = frameAt(x, y).k;
    const [w, d] = [(ext[2] - ext[0]) * k, (ext[3] - ext[1]) * k];
    const top = Math.max(0, this.layers.top) * this.exaggeration;
    const half = Math.min(FOV * RAD, 2 * Math.atan(Math.tan((FOV * RAD) / 2) * this.camera.aspect)) / 2;
    const [lon, lat] = toLonLat([x, y]);
    // 地球の中心で見た広がり。半球に近ければ、地球の全体が入るように正面から（ひと回りしていれば日本の側から）
    const wide = Math.hypot(w, d) / 2 / R;
    if (wide > WHOLE) {
      const around = ext[2] - ext[0] > WORLD * 0.9;
      const dist = ((R + top) * 1.08) / Math.sin(half) - R;
      this.place({ ...(around ? HOME : { lon, lat: Math.max(-60, Math.min(60, lat)) }), dist: Math.min(FARTHEST, dist), az, el: el ?? 90 }, true);
      return;
    }
    const r = Math.max(wide * R, top);
    const dist = Math.max(CLOSEST, (r * 1.05) / Math.sin(half), R * (1 / Math.cos(wide) - 1) * 1.3);
    this.place({ lon, lat, dist: Math.min(FARTHEST, dist), az, el: el ?? (r > 300_000 ? Math.min(90, 75 + wide * 30) : 45) }, true);
  }

  /** カメラを置く。hold: 地面の高さが分かったら合わせ直す。 */
  private place(v: View3d, hold = false): void {
    if (hold) this.pose = v;
    const [mx, my] = fromLonLat([v.lon, Math.max(-85, Math.min(85, v.lat))]);
    const x0 = mx + Math.round((this.frame.x - mx) / WORLD) * WORLD;
    if (this.strayed(x0, my, v.dist)) this.reframe(frameAt(mx, my));
    const e = this.eye;
    [e.x, e.y] = toLocal(this.frame, mx + Math.round((this.frame.x - mx) / WORLD) * WORLD, my);
    e.z = (this.terrain?.zAt(e.x, e.y) ?? 0) * this.exaggeration;
    [e.dist, e.az, e.el] = [v.dist, v.az * RAD, Math.max(LOWEST, Math.min(Math.PI / 2, v.el * RAD))];
    e.aim();
    this.stir();
  }

  /** 見ている所（Web メルカトル）が、場面の真ん中から離れすぎたか（GPU の数の細かさが足りなくなる。遠くから見るときは離れてよい）。 */
  private strayed(x: number, y: number, dist: number): boolean {
    return Math.hypot(x - this.frame.x, y - this.frame.y) * this.frame.k > Math.max(50_000, dist * 20) && dist < 1e6;
  }

  /** 寄せたばかり（人がまだ動かしていない）なら、分かった地面の高さにカメラを合わせる。 */
  private reseat(): void {
    if (!this.pose) return;
    const z = (this.terrain.zAt(this.eye.x, this.eye.y) ?? 0) * this.exaggeration;
    if (Math.abs(z - this.eye.z) < this.pose.dist * 2e-4) return;
    this.eye.z = z;
    this.eye.aim();
  }

  private reframe(f: Frame): void {
    this.frame = f;
    this.bend = bendOf(f);
    this.screen.uBend.value.set(this.bend.rate, this.bend.y0, this.bend.sin0, this.bend.cos0);
    this.eye.setFrame(f);
    this.terrain?.setFrame(f);
    this.layers?.rebuild();
    this.buildings?.rebuild();
    if (this.layers) this.tags.list = this.layers.tags();
  }

  /** 今の見え方。 */
  view(): View3d {
    const e = this.eye;
    const [lon, lat] = toLonLat(toMap(this.frame, e.x, e.y));
    const round = (v: number, n: number) => Math.round(v * n) / n;
    return { lon: round(((((lon + 180) % 360) + 360) % 360) - 180, 1e6), lat: round(lat, 1e6), dist: Math.round(e.dist), az: (round(e.az / RAD, 10) % 360 + 360) % 360, el: round(e.el / RAD, 10) };
  }

  /** 北を上に。 */
  north(): void {
    this.turn({ az: 0 });
  }
  /** 真上から・斜めからを切り替える。 */
  tilt(): void {
    this.turn({ el: this.view().el > 80 ? 40 : 90 });
  }
  private turn(part: Partial<View3d>): void {
    this.pose = null;
    this.moved = true;
    this.place({ ...this.view(), ...part });
  }

  seat(): Seat3d | null {
    return this.fitted && !this.fitLater ? { view: this.view(), fitted: this.fitted, fittedData: this.fittedData, moved: this.moved } : null;
  }
  resume(s: Seat3d): void {
    [this.fitted, this.fittedData, this.moved] = [s.fitted, s.fittedData, s.moved];
    this.place(s.view, true);
  }

  private resize(): void {
    const [w, h] = [this.host.clientWidth, this.host.clientHeight];
    if (!w || !h || (w === this.w && h === this.h)) return;
    const first = !this.w;
    [this.w, this.h] = [w, h];
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.screen.uSize.value.set(w, h);
    this.sharpen();
    if (first && this.fitLater) this.home();
    this.stir();
  }

  private get ratio(): number {
    const full = Math.min(this.slow ? 1 : 2, window.devicePixelRatio || 1);
    return this.slow && this.moving ? full / 2 : full;
  }
  private sharpen(): void {
    this.renderer.setPixelRatio(this.ratio);
    this.renderer.setSize(this.w, this.h, false);
    this.tags.size(this.w, this.h, Math.min(2, window.devicePixelRatio || 1));
  }

  /** 動いた: 粗く描き、止まったら細かく描き直す。 */
  private stir(): void {
    if (!this.moving) {
      this.moving = true;
      if (this.slow && this.w) this.sharpen();
    }
    window.clearTimeout(this.stillTimer);
    this.stillTimer = window.setTimeout(() => this.still(), STILL_MS);
    this.draw();
  }

  private still(): void {
    if (this.gone) return;
    this.moving = false;
    if (this.slow && this.w) this.sharpen();
    // 回す・寄る真ん中を、視線の先の地面に取り直す（見え方は変わらない）
    const e = this.eye;
    const hit = this.pose ? null : this.terrain.hit(e.rayAt(this.w / 2, this.h / 2), this.exaggeration);
    if (hit) {
      e.settle(hit);
      e.aim();
    }
    const [mx, my] = toMap(this.frame, e.x, e.y);
    if (this.strayed(mx, my, e.dist)) {
      const [v, held] = [this.view(), this.pose];
      this.reframe(frameAt(((((mx + WORLD / 2) % WORLD) + WORLD) % WORLD) - WORLD / 2, my));
      this.place(v, Boolean(held));
      return;
    }
    this.buildings?.look(e.x, e.y, e.dist);
    this.draw();
  }

  // ---- 描く ------------------------------------------------------------------------------------------

  /** タイルが読めた: まとめて描く。 */
  private loaded(): void {
    if (this.loadTimer || this.queued || this.gone) return;
    this.loadTimer = window.setTimeout(() => {
      this.loadTimer = 0;
      this.draw();
    }, this.slow ? LOAD_MS.slow : LOAD_MS.gpu);
  }

  draw(): void {
    if (this.queued || this.gone) return;
    this.queued = requestAnimationFrame(() => {
      this.queued = 0;
      if (!this.gone && this.w && this.h) this.render();
    });
  }

  private render(): void {
    const start = performance.now();
    const p = this.camera.position;
    let [x, y, z] = unbend(this.bend, [p.x, p.y, p.z]);
    const ground = (this.terrain.zAt(x, y) ?? 0) * this.exaggeration;
    if (z < ground + CLEAR) {
      z = ground + CLEAR;
      p.set(...bend(this.bend, x, y, z));
      this.camera.up.set(...upAt(this.bend, x, y));
      this.camera.lookAt(...bend(this.bend, this.eye.x, this.eye.y, this.eye.z));
    }
    const high = z - ground;
    this.camera.near = Math.max(0.5, Math.min(high, this.eye.dist) * 0.05);
    // 見えるのは水平線まで（その先に頭を出す山と、空にあるものは、その高さの分だけ先まで）
    const top = Math.max(9000, this.layers?.top ?? 0) * this.exaggeration;
    this.camera.far = Math.min(R * 2 + z + top, (R + Math.max(z, top)) * horizonAngle(z, top)) * 1.02 + 3000;
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
    // 低い所から: 遠くは空の色にかすむ。高い所から: 地球の縁だけ
    const fog = this.scene.fog as THREE.Fog;
    const horizon = Math.sqrt(2 * R * Math.max(z, 0));
    const lofty = Math.max(0, Math.min(1, (z - 50_000) / 400_000));
    [fog.near, fog.far] = lofty >= 1 ? [1e12, 2e12] : [horizon * (0.5 + lofty * 3) + this.eye.dist, horizon * (1.25 + lofty * 12) + this.eye.dist * 1.5 + 3000];
    this.screen.uHaze.value = lofty * 0.75;
    this.sky.look(this.camera, new THREE.Vector3(p.x, p.y, p.z + R).divideScalar(R));
    this.terrain.update(this.camera, this.h, this.exaggeration);
    this.renderer.render(this.scene, this.camera);
    this.tags.draw(this.w, this.h, Math.min(2, window.devicePixelRatio || 1), textScale(this.host), this.project(), this.perPx, (t) => this.behind(t));
    this.frames++;
    this.lastMs = performance.now() - start;
  }

  /** 奥行き 1 m の所の、1 px の m。 */
  private get perPx(): number {
    return (2 * Math.tan((FOV * RAD) / 2)) / this.h;
  }

  private project(): Project {
    const m = new THREE.Matrix4().multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse).elements;
    const [w, h, up] = [this.w / 2, this.h / 2, this.exaggeration];
    return (fx, fy, fz) => {
      const [x, y, z] = bend(this.bend, fx, fy, fz * up);
      const d = m[3] * x + m[7] * y + m[11] * z + m[15];
      if (d <= 0) return null;
      return [w + ((m[0] * x + m[4] * y + m[8] * z + m[12]) / d) * w, h - ((m[1] * x + m[5] * y + m[9] * z + m[13]) / d) * h, d];
    };
  }

  /** ラベルの場所が、山か地球の陰にあるか。 */
  private behind(t: Tag): boolean {
    const p = this.camera.position;
    const [x, y, z] = bend(this.bend, t.x, t.y, t.z * this.exaggeration);
    const far = Math.hypot(x - p.x, y - p.y, z - p.z);
    for (let i = 1; i < 28; i++) {
      const k = i / 28;
      const [fx, fy, fz] = unbend(this.bend, [p.x + (x - p.x) * k, p.y + (y - p.y) * k, p.z + (z - p.z) * k]);
      if (fz < -far * 0.004) return true;
      const g = this.terrain.zAt(fx, fy);
      if (g !== null && g * this.exaggeration > fz + far * 0.004) return true;
    }
    return false;
  }

  /** 球の上の点 → 平らな場面（z は強調する前の高さ）。 */
  private flat(p: THREE.Vector3): P3 {
    const [x, y, z] = unbend(this.bend, [p.x, p.y, p.z]);
    return [x, y, z / this.exaggeration];
  }

  /** 画面の点の記録か建物（手前のもの）。 */
  private pick(px: number, py: number): { hit: Hit | null; building: LedgerBuilding | null } | null {
    const ray = this.eye.rayAt(px, py);
    const { origin, direction } = ray;
    const x = this.exaggeration;
    const project = this.project();
    const land = this.terrain.hit(ray, x);
    // 建物（近くだけ）は、平らな場面で調べる（視線はカメラから、地面に当たる所か先のほうまでの直線で）
    const o = this.flat(origin);
    const e = this.flat(origin.clone().addScaledVector(direction, land ? land.t : Math.min(this.camera.far, this.eye.dist * 2)));
    const d: P3 = [e[0] - o[0], e[1] - o[1], e[2] - o[2]];
    const depth = (t: number) => project(o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t)?.[2] ?? Infinity;
    const house = this.buildings?.through(o, d, cross) ?? null;
    const wall = this.layers.through([origin.x, origin.y, origin.z], [direction.x, direction.y, direction.z]);
    const tg = land ? project(land.x, land.y, land.z / x)?.[2] ?? Infinity : Infinity;
    // 奥行き（project の 3 つめ）は、視線の長さのうちカメラの正面の向きの分
    const ahead = direction.dot(this.camera.getWorldDirection(new THREE.Vector3()));
    const [tw, th] = [wall ? wall.t * ahead : Infinity, house ? depth(house.t) : Infinity];
    const back = Math.min(tg, th);
    const near = this.layers.near(px, py, project, (lx, ly) => liftOf(this.camera.matrixWorldInverse, upAt(this.bend, lx, ly)));
    // 地面・建物の陰にない印・線
    if (near && near.d <= back * 1.02 + 2) return { hit: { key: near.key, row: near.row }, building: null };
    if (wall && tw <= Math.min(th, tg)) return { hit: { key: wall.key, row: wall.row }, building: null };
    if (house && th <= tg * 1.001 + 0.5) return { hit: this.linked.get(house.b.id) ?? null, building: house.b };
    if (!land) return null;
    const [mx, my] = toMap(this.frame, land.x, land.y);
    const hit = new Drapes(this.layers.draped()).at(mx, my, (tg * this.perPx * 5) / this.frame.k);
    return hit ? { hit, building: null } : null;
  }

  /** 様子（テスト・計測）: 読み待ちのタイル、棟数、ラベル。 */
  state(): { loading: number; tiles: number; buildings: number; labels: string[]; busy: boolean; heights: number; frames: number; lastMs: number; triangles: number } {
    const busy = this.terrain.loading > 0 || this.terrain.dressing || Boolean(this.buildings?.loading) || this.moving || this.queued > 0 || this.loadTimer > 0 || this.seatTimer > 0;
    return { loading: this.terrain.loading, tiles: this.terrain.shown, buildings: this.buildings?.count ?? 0, labels: this.tags.shown, busy, heights: this.heights?.reads ?? 0, frames: this.frames, lastMs: this.lastMs, triangles: this.renderer.info.render.triangles };
  }
  /** 経度・緯度・高さ（海抜 m）→ 画面の px（テスト）。 */
  pixelOf(lon: number, lat: number, z?: number): [number, number] | null {
    const [mx, my] = fromLonLat([lon, lat]);
    const [x, y] = toLocal(this.frame, mx + Math.round((this.frame.x - mx) / WORLD) * WORLD, my);
    this.camera.updateMatrixWorld();
    const p = this.project()(x, y, z ?? this.terrain.zAt(x, y) ?? 0);
    return p ? [p[0], p[1]] : null;
  }
  /** 画面の px の下の、経度・緯度（テスト）。 */
  lonLatAt(px: number, py: number): [number, number] | null {
    const p = this.terrain.hit(this.eye.rayAt(px, py), this.exaggeration);
    return p ? (toLonLat(toMap(this.frame, p.x, p.y)) as [number, number]) : null;
  }
  /** 地面の高さ（海抜 m。テスト）。 */
  groundAt(lon: number, lat: number): number | null {
    const [mx, my] = fromLonLat([lon, lat]);
    return this.terrain.zAt(...toLocal(this.frame, mx + Math.round((this.frame.x - mx) / WORLD) * WORLD, my));
  }

  dispose(): void {
    this.gone = true;
    cancelAnimationFrame(this.queued);
    window.clearTimeout(this.stillTimer);
    window.clearTimeout(this.seatTimer);
    window.clearTimeout(this.loadTimer);
    this.ro.disconnect();
    this.layers.dispose();
    this.buildings?.dispose();
    this.terrain.dispose();
    this.painter.dispose();
    this.sheet.dispose();
    this.off.remove();
    this.renderer.dispose();
    // 持てる WebGL の数に限りがあるので、すぐ返す
    this.renderer.forceContextLoss();
    this.renderer.domElement.remove();
    this.tags.canvas.remove();
  }
}
