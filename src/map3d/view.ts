// 3D マップの場面: 地面（terrain.ts）・記録（layers.ts）・建物（buildings.ts）・ラベル（tags.ts）を 1 つのカメラで描く。左ドラッグで
// 動かす・右ドラッグ（Ctrl・Shift + ドラッグ）で回す・ホイールで寄る。描くのは変わったときだけ。GPU のない PC では、動かしている間だけ
// 粗く描く。WebGL が使えなければ作れない（投げる）。座標は frame.ts（真ん中のまわりの m）、高さの強調は world の z の倍率で掛ける。
import { type Extent, getCenter, isEmpty } from "ol/extent";
import { fromLonLat, toLonLat } from "ol/proj";
import * as THREE from "three";
import { MapControls } from "three/addons/controls/MapControls.js";
import { LIGHT, paletteOf } from "../b3d/paint";
import type { LedgerBuilding } from "../b3d/scene";
import { textScale } from "../core/look";
import type { View3d } from "../dash/model";
import type { Hit, LegendGroup, MapInput } from "../dash/panel-map";
import type { BaseMap } from "../map/basemap";
import { gpuName, isRealGpu } from "../map/gpu";
import { WORLD, nearTo } from "../map/world";
import { Buildings } from "./buildings";
import { Drapes } from "./drape";
import { type P3, cross } from "./forms";
import { type Frame, farFrom, frameAt, toLocal, toMap } from "./frame";
import { Sheet, liftOf, screen } from "./gl";
import type { HeightSource } from "./heights";
import { Heights } from "./heights";
import { Layers3d } from "./layers";
import { Painter } from "./painter";
import { type Project, type Tag, Tags } from "./tags";
import { Terrain } from "./terrain";

const FOV = 40;
const RAD = Math.PI / 180;
/** カメラと地面の間（m）・真横に近づける角度の上限。 */
const CLEAR = 4;
const LOWEST = 3 * RAD;
/** 寄せるときのいちばん近い距離（m。点 1 つのとき）。 */
const CLOSEST = 1500;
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
const GROUND = { light: "#d5dbd3", dark: "#2a3138" };

export class Map3d {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private world = new THREE.Group();
  private camera = new THREE.PerspectiveCamera(FOV, 1, 1, 1e6);
  private controls: MapControls;
  private screen = screen();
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
  private ray = new THREE.Raycaster();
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
    this.camera.up.set(0, 0, 1);
    this.scene.fog = new THREE.Fog(SKY.light, 1, 2);
    // 平らな地面が、背景地図のそのままの色になる明るさ（π = 空の光 + 太陽の光 × 上向きの割合）
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(...LIGHT);
    this.scene.add(new THREE.AmbientLight(0xffffff, Math.PI - (1.6 * LIGHT[2]) / Math.hypot(...LIGHT)), sun, this.world);
    this.controls = new MapControls(this.camera, el);
    this.controls.enableDamping = false;
    this.controls.zoomToCursor = true;
    this.controls.minDistance = 10;
    this.controls.maxDistance = 4e7;
    this.controls.maxPolarAngle = Math.PI / 2 - LOWEST;
    this.controls.addEventListener("start", () => {
      this.moved = true;
      this.pose = null;
      this.on.onMove();
      this.on.onHover("", 0, 0);
    });
    this.controls.addEventListener("change", () => this.stir());
    this.painter = this.newPainter();
    this.terrain = this.newTerrain();
    this.world.add(this.terrain.group);
    const ground = (x: number, y: number) => this.terrain.zAt(x, y);
    this.layers = new Layers3d({
      el: host, world: this.world, screen: this.screen, sheet: this.sheet, frame: () => this.frame, ground, changed: () => this.draw(),
      redrape: () => this.terrain.setDrape(new Drapes(this.layers?.draped() ?? [])),
    });
    this.place({ lon: 137.5, lat: 37.5, dist: 3e6, az: 0, el: 75 });
    this.listen(el);
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(host);
    this.resize();
  }

  private listen(el: HTMLElement): void {
    const at = (e: PointerEvent): [number, number] => {
      const b = el.getBoundingClientRect();
      // 中身を拡大しているパネルでは、画面の px と中の px が違う
      return [((e.clientX - b.left) / (b.width || 1)) * this.w, ((e.clientY - b.top) / (b.height || 1)) * this.h];
    };
    el.addEventListener("pointerdown", (e) => { this.down = e.button === 0 ? { x: e.clientX, y: e.clientY, at: e.timeStamp } : null; });
    el.addEventListener("pointerup", (e) => {
      const d = this.down;
      this.down = null;
      if (!d || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4) return;
      const p = at(e);
      const got = this.pick(...p);
      this.on.onPick(got?.hit ?? null, got?.building ?? null, e.ctrlKey || e.metaKey || e.shiftKey, p);
    });
    el.addEventListener("pointermove", (e) => {
      if (e.buttons) return;
      const first = !this.pointer;
      this.pointer = at(e);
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
      const row = input?.data.rows[got.hit.row];
      if (input && row) {
        const label = input.looks?.[got.hit.row]?.label ?? input.title;
        if (label) lines.push(label);
        for (const [i, c] of input.data.columns.entries()) {
          if (/^SHAPE$/i.test(c)) continue;
          if (lines.length > 6) break;
          const v = row[i];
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
    return new Terrain(this.frame, this.heights, this.painter, this.renderer, (loaded) => (loaded ? this.loaded() : this.draw()), () => this.grounded());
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

  /** 標高の読み先（null は平らな地面）。読み先を決められなかったら理由。 */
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
    const t = this.controls.target;
    const lift = (this.terrain.zAt(t.x, t.y) ?? 0) * (x - this.exaggeration);
    this.exaggeration = x;
    this.world.scale.z = x;
    this.world.updateMatrixWorld(true);
    t.z += lift;
    this.camera.position.z += lift;
    this.controls.update();
    this.stir();
  }

  setBuildings(on: boolean): void {
    if (on === Boolean(this.buildings)) return;
    if (on) {
      this.buildings = new Buildings({
        world: this.world, frame: () => this.frame, ground: (x, y) => this.terrain.zAt(x, y), palette: () => paletteOf(this.dark),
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
    if (dark === this.dark && this.scene.background) return;
    this.dark = dark;
    const sky = new THREE.Color(dark ? SKY.dark : SKY.light);
    this.scene.background = sky;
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
    const r = Math.max(Math.hypot(w, d) / 2, top);
    const narrow = Math.min(FOV * RAD, 2 * Math.atan(Math.tan((FOV * RAD) / 2) * this.camera.aspect));
    const [lon, lat] = toLonLat([x, y]);
    this.place({ lon, lat, dist: Math.min(3e7, Math.max(CLOSEST, (r * 1.05) / Math.sin(narrow / 2))), az, el: el ?? (r > 300_000 ? 75 : 45) }, true);
  }

  /** カメラを置く。hold: 地面の高さが分かったら合わせ直す。 */
  private place(v: View3d, hold = false): void {
    if (hold) this.pose = v;
    const [mx, my] = fromLonLat([v.lon, Math.max(-85, Math.min(85, v.lat))]);
    const x0 = mx + Math.round((this.frame.x - mx) / WORLD) * WORLD;
    if (farFrom(this.frame, x0, my)) this.reframe(frameAt(x0, my));
    const [x, y] = toLocal(this.frame, x0, my);
    const z = (this.terrain?.zAt(x, y) ?? 0) * this.exaggeration;
    const [az, el] = [v.az * RAD, Math.max(LOWEST, Math.min(Math.PI / 2 - 1e-3, v.el * RAD))];
    this.controls.target.set(x, y, z);
    this.camera.position.set(x - v.dist * Math.cos(el) * Math.sin(az), y - v.dist * Math.cos(el) * Math.cos(az), z + v.dist * Math.sin(el));
    this.controls.update();
    this.stir();
  }

  /** 寄せたばかり（人がまだ動かしていない）なら、分かった地面の高さにカメラを合わせる。 */
  private reseat(): void {
    if (!this.pose) return;
    const t = this.controls.target;
    const lift = (this.terrain.zAt(t.x, t.y) ?? 0) * this.exaggeration - t.z;
    if (Math.abs(lift) < this.pose.dist * 2e-4) return;
    t.z += lift;
    this.camera.position.z += lift;
    this.camera.updateMatrixWorld();
  }

  private reframe(f: Frame): void {
    this.frame = f;
    this.terrain?.setFrame(f);
    this.layers?.rebuild();
    this.buildings?.rebuild();
    if (this.layers) this.tags.list = this.layers.tags();
  }

  /** 今の見え方。 */
  view(): View3d {
    const t = this.controls.target;
    const d = this.camera.position.clone().sub(t);
    const [lon, lat] = toLonLat(toMap(this.frame, t.x, t.y));
    const dist = d.length();
    const round = (v: number, n: number) => Math.round(v * n) / n;
    return { lon: round(((lon + 540) % 360) - 180, 1e6), lat: round(lat, 1e6), dist: Math.round(dist), az: (round(Math.atan2(-d.x, -d.y) / RAD, 10) + 360) % 360, el: round(Math.asin(d.z / dist) / RAD, 10) };
  }

  /** 北を上に。 */
  north(): void {
    this.turn({ az: 0 });
  }
  /** 真上から・斜めからを切り替える。 */
  tilt(): void {
    this.turn({ el: this.view().el > 80 ? 40 : 89.9 });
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
    const d = new THREE.Vector3();
    this.camera.getWorldDirection(d);
    const hit = this.terrain.hit(new THREE.Ray(this.camera.position.clone(), d), this.exaggeration, this.camera.far);
    if (hit && !this.pose) this.controls.target.copy(hit);
    const t = this.controls.target;
    const [mx, my] = toMap(this.frame, t.x, t.y);
    if (farFrom(this.frame, mx, my)) {
      const [v, held] = [this.view(), this.pose];
      this.reframe(frameAt(mx, my));
      this.place(v, Boolean(held));
      return;
    }
    this.buildings?.look(t.x, t.y, this.camera.position.distanceTo(t));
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
    const ground = (this.terrain.zAt(p.x, p.y) ?? 0) * this.exaggeration;
    if (p.z < ground + CLEAR) {
      p.z = ground + CLEAR;
      this.camera.lookAt(this.controls.target);
    }
    const high = p.z - ground;
    const dist = p.distanceTo(this.controls.target);
    this.camera.near = Math.max(0.5, Math.min(high, dist) * 0.05);
    // 見えるのは水平線の少し先まで（地球の丸みで、低いほど近い）
    this.camera.far = Math.sqrt(2 * 6.4e6 * high) * 1.3 + dist * 3 + 3000;
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
    const fog = this.scene.fog as THREE.Fog;
    [fog.near, fog.far] = [this.camera.far * 0.55, this.camera.far * 0.98];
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
    const m = new THREE.Matrix4().multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse).multiply(this.world.matrixWorld).elements;
    const [w, h] = [this.w / 2, this.h / 2];
    return (x, y, z) => {
      const d = m[3] * x + m[7] * y + m[11] * z + m[15];
      if (d <= 0) return null;
      return [w + ((m[0] * x + m[4] * y + m[8] * z + m[12]) / d) * w, h - ((m[1] * x + m[5] * y + m[9] * z + m[13]) / d) * h, d];
    };
  }

  /** ラベルの場所が、山の陰にあるか。 */
  private behind(t: Tag): boolean {
    const p = this.camera.position;
    const z = t.z * this.exaggeration;
    const far = Math.hypot(t.x - p.x, t.y - p.y, z - p.z);
    for (let i = 1; i < 28; i++) {
      const k = i / 28;
      const g = this.terrain.zAt(p.x + (t.x - p.x) * k, p.y + (t.y - p.y) * k);
      if (g !== null && g * this.exaggeration > p.z + (z - p.z) * k + far * 0.004) return true;
    }
    return false;
  }

  /** 画面の点の記録か建物（手前のもの）。 */
  private pick(px: number, py: number): { hit: Hit | null; building: LedgerBuilding | null } | null {
    this.camera.updateMatrixWorld();
    this.ray.setFromCamera(new THREE.Vector2((px / this.w) * 2 - 1, 1 - (py / this.h) * 2), this.camera);
    const { origin, direction } = this.ray.ray;
    const x = this.exaggeration;
    const project = this.project();
    const depth = (p: THREE.Vector3) => project(p.x, p.y, p.z / x)?.[2] ?? Infinity;
    const at = (t: number) => origin.clone().addScaledVector(direction, t);
    const land = this.terrain.hit(this.ray.ray, x, this.camera.far);
    const [o, d]: [P3, P3] = [[origin.x, origin.y, origin.z / x], [direction.x, direction.y, direction.z / x]];
    const house = this.buildings?.through(o, d, cross) ?? null;
    const wall = this.layers.through(o, d);
    const back = Math.min(land ? depth(land) : Infinity, house ? depth(at(house.t)) : Infinity);
    const near = this.layers.near(px, py, project, liftOf(this.camera.matrixWorldInverse));
    // 地面・建物の陰にない印・線
    if (near && near.d <= back * 1.02 + 2) return { hit: { key: near.key, row: near.row }, building: null };
    const [tw, th] = [wall ? depth(at(wall.t)) : Infinity, house ? depth(at(house.t)) : Infinity];
    const tg = land ? depth(land) : Infinity;
    if (wall && tw <= Math.min(th, tg)) return { hit: { key: wall.key, row: wall.row }, building: null };
    if (house && th <= tg * 1.001 + 0.5) return { hit: this.linked.get(house.b.id) ?? null, building: house.b };
    if (!land) return null;
    const [mx, my] = toMap(this.frame, land.x, land.y);
    const f = new Drapes(this.layers.draped()).at(mx, my, (tg * this.perPx * 5) / this.frame.k);
    if (!f) return null;
    const rows = f.get("rows") as number[] | undefined;
    return { hit: { key: f.get("g") as string, row: rows ? rows[0] : (f.get("row") as number) }, building: null };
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
    this.controls.dispose();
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
