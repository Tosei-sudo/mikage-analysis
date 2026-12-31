// 建物の立体を Three.js（WebGL）で描く: 建物ごとの三角形（面の色・光の当たり方で陰影）、面の境の線、地面の 10 m の格子と
// 選んだ建物の外形（状態の色）。左ドラッグで回す・ホイールで寄る・右ドラッグ（Shift + ドラッグ）で動かす（MIKAGE の「立体」と同じ）。
// 変化の前後は 1 つの絵を左右に分けて同じカメラで描く。描くのは動かしたときだけ。WebGL が使えなければ作れない（Canvas に切り替え）。
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import type { Shown } from "./scene";
import { type Palette, LIGHT, extentOf, rgbOf, trianglesOf } from "./paint";

/** 描く場面（変化の前後は 2 つ）。 */
export interface Stage {
  label: string;
  buildings: Shown[];
  /** 選んだ建物の ID と、その外形を引く色（状態の色）。 */
  selected: string;
  outlineColor: string;
}

const GRID = 10;
const EDGE_ANGLE = 25;

/** WebGL が使えるか（作って捨てる）。 */
export function webglOk(): boolean {
  try {
    const c = document.createElement("canvas");
    const gl = c.getContext("webgl2") ?? c.getContext("webgl");
    if (!gl) return false;
    (gl as WebGLRenderingContext).getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch {
    return false;
  }
}

export class ThreeView {
  private renderer: THREE.WebGLRenderer;
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private scenes: { scene: THREE.Scene; stage: Stage; meshes: THREE.Mesh[] }[] = [];
  private ro: ResizeObserver;
  private frame = 0;
  private fitted = "";
  private ray = new THREE.Raycaster();

  constructor(private host: HTMLElement, private palette: Palette, private onHover: (s: Shown | null, x: number, y: number) => void) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.renderer.setScissorTest(true);
    const el = this.renderer.domElement;
    el.className = "b3dCanvas block h-full w-full";
    el.setAttribute("aria-label", "建物の立体（ドラッグで回転・ホイールで拡大縮小・右ドラッグで移動）");
    host.appendChild(el);
    this.camera = new THREE.PerspectiveCamera(40, 1, 0.5, 20000);
    this.camera.up.set(0, 0, 1);
    this.controls = new OrbitControls(this.camera, el);
    this.controls.enableDamping = false;
    this.controls.maxPolarAngle = Math.PI / 2 - 0.02;
    this.controls.addEventListener("change", () => this.draw());
    el.addEventListener("pointermove", (e) => this.hover(e));
    el.addEventListener("pointerleave", () => this.onHover(null, 0, 0));
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(host);
    this.resize();
  }

  set(stages: Stage[], palette: Palette): void {
    this.palette = palette;
    this.clear();
    for (const stage of stages) {
      const scene = new THREE.Scene();
      scene.background = new THREE.Color().setRGB(...rgbOf(palette.bg), THREE.SRGBColorSpace);
      scene.add(new THREE.AmbientLight(0xffffff, 1.9));
      const sun = new THREE.DirectionalLight(0xffffff, 1.5);
      sun.position.set(LIGHT[0] * 100, LIGHT[1] * 100, LIGHT[2] * 100);
      scene.add(sun);
      const meshes: THREE.Mesh[] = [];
      for (const s of stage.buildings) {
        const t = trianglesOf(s, palette, s.id !== stage.selected);
        if (!t.positions.length) continue;
        const g = new THREE.BufferGeometry();
        g.setAttribute("position", new THREE.Float32BufferAttribute(t.positions, 3));
        // 色は sRGB の値: 光の計算は線形で
        const c = new THREE.Color();
        const lin = t.colors.slice();
        for (let i = 0; i < lin.length; i += 3) {
          c.setRGB(lin[i], lin[i + 1], lin[i + 2], THREE.SRGBColorSpace);
          lin[i] = c.r; lin[i + 1] = c.g; lin[i + 2] = c.b;
        }
        g.setAttribute("color", new THREE.Float32BufferAttribute(lin, 3));
        g.computeVertexNormals();
        const mesh = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }));
        mesh.userData.shown = s;
        scene.add(mesh);
        meshes.push(mesh);
        const [er, eg, eb] = rgbOf(palette.edge);
        const edges = new THREE.LineSegments(new THREE.EdgesGeometry(g, EDGE_ANGLE), new THREE.LineBasicMaterial({ color: new THREE.Color().setRGB(er, eg, eb, THREE.SRGBColorSpace), transparent: true, opacity: s.id === stage.selected ? 0.55 : 0.3 }));
        scene.add(edges);
      }
      this.ground(scene, stage);
      this.scenes.push({ scene, stage, meshes });
    }
    if (stages[0] && this.fitted !== stages[0].selected) this.fit();
    this.draw();
  }

  /** 地面の 10 m の格子と、選んだ建物・ほかの建物の外形（地面に）。 */
  private ground(scene: THREE.Scene, stage: Stage): void {
    const e = extentOf(stage.buildings);
    const half = Math.max(30, Math.ceil(Math.max(e.x1 - e.x0, e.y1 - e.y0) / 2 / GRID + 2) * GRID);
    const cx = Math.round((e.x0 + e.x1) / 2 / GRID) * GRID;
    const cy = Math.round((e.y0 + e.y1) / 2 / GRID) * GRID;
    const pts: number[] = [];
    for (let v = -half; v <= half; v += GRID) {
      pts.push(cx + v, cy - half, 0, cx + v, cy + half, 0, cx - half, cy + v, 0, cx + half, cy + v, 0);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
    const [r, gg, b] = rgbOf(this.palette.grid);
    const alpha = Number(/,\s*([\d.]+)\)$/.exec(this.palette.grid)?.[1] ?? 0.2);
    scene.add(new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: new THREE.Color().setRGB(r, gg, b, THREE.SRGBColorSpace), transparent: true, opacity: alpha })));
    for (const s of stage.buildings) {
      if (s.outline.length < 3) continue;
      const ring = [...s.outline, s.outline[0]].flatMap((q) => [q[0], q[1], 0.05]);
      const lg = new THREE.BufferGeometry();
      lg.setAttribute("position", new THREE.Float32BufferAttribute(ring, 3));
      const mine = s.id === stage.selected;
      const color = mine ? stage.outlineColor : this.palette.edge;
      scene.add(new THREE.Line(lg, new THREE.LineBasicMaterial({ color: new THREE.Color().setRGB(...rgbOf(color), THREE.SRGBColorSpace), transparent: !mine, opacity: mine ? 1 : 0.5 })));
    }
  }

  /** 選んだ建物が真ん中、場面全体が入る向き（北東の上から）。 */
  fit(): void {
    const first = this.scenes[0];
    if (!first) return;
    const sel = first.stage.buildings.find((s) => s.id === first.stage.selected);
    const e = extentOf(sel ? [sel] : first.stage.buildings);
    const all = extentOf(first.stage.buildings);
    const tx = (e.x0 + e.x1) / 2;
    const ty = (e.y0 + e.y1) / 2;
    const size = Math.max(all.x1 - all.x0, all.y1 - all.y0, e.top * 2, 30);
    const dist = Math.min(4000, Math.max(Math.max(e.x1 - e.x0, e.y1 - e.y0, e.top) * 2.5, size * 1.5, 40));
    const yaw = (35 * Math.PI) / 180;
    const pitch = (30 * Math.PI) / 180;
    this.controls.target.set(tx, ty, Math.min(e.top / 2, 20));
    this.camera.position.set(tx + dist * Math.cos(pitch) * Math.sin(yaw) * -1, ty - dist * Math.cos(pitch) * Math.cos(yaw), this.controls.target.z + dist * Math.sin(pitch));
    this.controls.update();
    this.fitted = first.stage.selected;
  }

  private resize(): void {
    const w = Math.max(1, this.host.clientWidth);
    const h = Math.max(1, this.host.clientHeight);
    this.renderer.setSize(w, h, false);
    this.draw();
  }

  draw(): void {
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => {
      const w = Math.max(1, this.host.clientWidth);
      const h = Math.max(1, this.host.clientHeight);
      const n = Math.max(1, this.scenes.length);
      const each = w / n;
      this.camera.aspect = each / h;
      this.camera.updateProjectionMatrix();
      this.scenes.forEach((x, i) => {
        this.renderer.setViewport(i * each, 0, each, h);
        this.renderer.setScissor(i * each, 0, each, h);
        this.renderer.render(x.scene, this.camera);
      });
      if (!this.scenes.length) {
        this.renderer.setScissor(0, 0, w, h);
        this.renderer.setClearColor(new THREE.Color().setRGB(...rgbOf(this.palette.bg), THREE.SRGBColorSpace));
        this.renderer.clear();
      }
    });
  }

  /** カメラの北からの向き（度。北の矢印を回す）。 */
  heading(): number {
    const d = new THREE.Vector3().subVectors(this.controls.target, this.camera.position);
    return (Math.atan2(d.x, d.y) * 180) / Math.PI;
  }

  onChange(fn: () => void): void {
    this.controls.addEventListener("change", fn);
  }

  private hover(e: PointerEvent): void {
    if (e.buttons) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const n = Math.max(1, this.scenes.length);
    const each = rect.width / n;
    const i = Math.min(n - 1, Math.floor((e.clientX - rect.left) / each));
    const x = ((e.clientX - rect.left - i * each) / each) * 2 - 1;
    const y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    const s = this.scenes[i];
    if (!s) return;
    this.ray.setFromCamera(new THREE.Vector2(x, y), this.camera);
    const hit = this.ray.intersectObjects(s.meshes, false)[0];
    this.onHover(hit ? (hit.object.userData.shown as Shown) : null, e.clientX - rect.left, e.clientY - rect.top);
  }

  private clear(): void {
    for (const x of this.scenes) {
      x.scene.traverse((o) => {
        const m = o as THREE.Mesh;
        m.geometry?.dispose();
        const mat = m.material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(mat)) mat.forEach((q) => q.dispose());
        else mat?.dispose();
      });
    }
    this.scenes = [];
  }

  dispose(): void {
    cancelAnimationFrame(this.frame);
    this.ro.disconnect();
    this.controls.dispose();
    this.clear();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.renderer.domElement.remove();
  }
}
