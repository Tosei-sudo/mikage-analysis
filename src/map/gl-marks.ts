// 点と観測記録の印を WebGL で描く層（GPU のある PC で、記録が多いとき）。見た目は Canvas の印（obs-marks.ts と点）と同じ。
// 記録は 1 度だけ GPU に送り、動かす・拡大縮小のたびの描き直しは GPU が全部の印を描くだけ（CPU の仕事は記録の数によらない）。
// OpenLayers の WebGLVectorLayer は、地図が止まるたびに全部の形を作り直して送り直すので使わない（1 万件で Canvas と変わらない）。
// 名札と「不可」の印は描かない（上に重ねる Canvas の層: panel-map.ts）。
import type { FrameState } from "ol/Map";
import type Feature from "ol/Feature";
import type Point from "ol/geom/Point";
import Layer from "ol/layer/Layer";
import VectorSource from "ol/source/Vector";
import { alphaOf, rgb } from "./colors";
import type { ObsMark } from "./obs-marks";
import { glBroken } from "./gpu";

/** 1 件の見た目（印を変えるたびに聞く）。 */
export interface GlLook {
  /** rgba(…)（薄さも）。 */
  color: string;
  sel: boolean;
  /** 点の半径（px。観測記録では使わない）。 */
  radius: number;
}

const VERTEX = `#version 300 es
precision highp float;
in vec2 a_corner;
in vec4 a_at;      // 位置（大きい桁・小さい桁に分けて、寄っても揺れないように）
in vec4 a_body;    // 前端への向き・長さの半分・幅の半分（地図の座標）
in vec4 a_color;
in vec3 a_look;    // 形（0 点・1 在・2 消失と不在）・選んでいるか・半径
uniform vec4 u_center;
uniform vec2 u_half;     // 画面の半分（画素）
uniform vec2 u_rot;
uniform float u_scale;   // 地図の 1 m が何画素か
uniform float u_pr;
uniform float u_pass;    // 0 外形・線・矢印、1 丸・ひし形
uniform float u_sel;
out vec2 v_p;
flat out vec2 v_body;
flat out vec4 v_color;
flat out vec3 v_look;
void main() {
  vec2 body = a_body.zw * u_scale / u_pr;
  // 離れた縮尺では、丸に隠れる外形・線・矢印を描かない（obs-marks.ts と同じ）
  bool hidden = a_look.y != u_sel || (u_pass < 0.5 && (a_look.x < 0.5 || body.x <= 0.0 || (a_look.x < 1.5 && u_sel < 0.5 && body.x < 1.5)));
  if (hidden) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec2 rel = ((a_at.xy - u_center.xy) + (a_at.zw - u_center.zw)) * u_scale;
  vec2 at = vec2(rel.x * u_rot.x - rel.y * u_rot.y, rel.x * u_rot.y + rel.y * u_rot.x);
  vec2 size = u_pass < 0.5 ? vec2(body.x + 11.0, max(body.y + 5.0, 10.0)) : vec2(a_look.z + 8.0);
  v_p = a_corner * size;
  v_body = body;
  v_color = a_color;
  v_look = a_look;
  vec2 q = v_p;
  if (u_pass < 0.5) {
    vec2 d = vec2(a_body.x * u_rot.x - a_body.y * u_rot.y, a_body.x * u_rot.y + a_body.y * u_rot.x);
    q = vec2(v_p.x * d.x - v_p.y * d.y, v_p.x * d.y + v_p.y * d.x);
  }
  gl_Position = vec4((at + q * u_pr) / u_half, 0.0, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
in vec2 v_p;
flat in vec2 v_body;
flat in vec4 v_color;
flat in vec3 v_look;
uniform float u_pass;
uniform float u_pr;
uniform vec3 u_ink;
uniform vec3 u_surface;
out vec4 color;
vec4 acc = vec4(0.0);
/** 距離 d（負が中）の形を重ねる。縁は 1 画素でぼかす。 */
void over(float d, vec3 c, float a) {
  float k = clamp(0.5 - d * u_pr, 0.0, 1.0) * a;
  acc = vec4(c * k, k) + acc * (1.0 - k);
}
float box(vec2 p, vec2 b) { vec2 d = abs(p) - b; return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0); }
/** 右を向いた正三角形（外接円の半径 r）。 */
float tri(vec2 p, float r) { return max(-p.x, max(dot(p, vec2(0.5, 0.8660254)), dot(p, vec2(0.5, -0.8660254)))) - r * 0.5; }
void main() {
  vec3 c = v_color.rgb;
  float a = v_color.a;
  bool sel = v_look.y > 0.5;
  float white = min(1.0, a + 0.2);
  if (u_pass < 0.5) {
    // 丸に隠れる長さなら矢印だけ
    bool shown = v_look.x > 1.5 || sel || v_body.x > 6.0;
    if (shown && v_body.y > 0.0 && v_look.x < 1.5) {
      float d = box(v_p, v_body);
      if (sel) over(abs(d) - 4.0, u_ink, 1.0);
      over(abs(d) - 2.0, vec3(1.0), white);
      over(d, c, (sel ? 0.35 : 0.18) * a);
      over(abs(d) - (sel ? 1.5 : 1.0), c, a);
    }
    // 線（端は丸い）
    float line = length(vec2(max(abs(v_p.x) - v_body.x, 0.0), v_p.y));
    if (sel) over(line - 4.5, u_ink, 1.0);
    if (shown) {
      over(line - 3.0, vec3(1.0), white);
      over(line - 1.5, c, a);
    }
    float t = tri(v_p - vec2(v_body.x, 0.0), 7.0);
    over(t, c, a);
    over(abs(t) - 0.75, vec3(1.0), white);
  } else if (v_look.x < 0.5) {
    float d = length(v_p) - v_look.z;
    over(d, c, a);
    over(abs(d) - (sel ? 1.25 : 0.6), sel ? u_ink : u_surface, 1.0);
  } else {
    float r = length(v_p);
    if (sel) over(abs(r - 13.0) - 1.5, u_ink, 1.0);
    if (v_look.x < 1.5) {
      over(r - v_look.z, c, a);
      over(abs(r - v_look.z) - 1.0, vec3(1.0), white);
    } else {
      float d = (abs(v_p.x) + abs(v_p.y) - v_look.z) * 0.7071068;
      over(abs(d) - 2.5, vec3(1.0), white);
      over(abs(d) - 1.5, c, a);
    }
  }
  if (acc.a < 0.002) discard;
  color = acc;
}`;

/** 1 件の数: 位置 4・からだ 4（float32）と、見た目 7（形・選択・半径は float32、色は 4 バイト）。 */
const SHAPE_BYTES = 32;
const LOOK_BYTES = 16;

/** 描く道具（canvas と WebGL）。ブラウザは 1 ページに 16 個ほどしか WebGL を持てないので、使い回す。 */
class Painter {
  readonly canvas = document.createElement("canvas");
  readonly gl: WebGL2RenderingContext;
  private u: Record<string, WebGLUniformLocation | null> = {};
  private shape: WebGLBuffer;
  private look: WebGLBuffer;
  onLost: () => void = () => {};

  constructor() {
    // preserveDrawingBuffer: 画面を PNG・報告書に写すとき（board-export.ts）に絵が残っているように
    const gl = this.canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, preserveDrawingBuffer: true });
    if (!gl) throw new Error("WebGL2 を使えない");
    this.gl = gl;
    this.canvas.className = "glMarks";
    this.canvas.style.cssText = "position:absolute;left:0;top:0;pointer-events:none";
    this.canvas.addEventListener("webglcontextlost", () => { glBroken(); this.onLost(); });
    const program = gl.createProgram();
    for (const [type, text] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, text);
      gl.compileShader(s);
      gl.attachShader(program, s);
    }
    const names = ["a_corner", "a_at", "a_body", "a_look", "a_color"];
    names.forEach((n, i) => gl.bindAttribLocation(program, i, n));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(`WebGL の準備に失敗: ${gl.getProgramInfoLog(program) ?? ""}`);
    gl.useProgram(program);
    for (const n of ["u_center", "u_half", "u_rot", "u_scale", "u_pr", "u_pass", "u_sel", "u_ink", "u_surface"]) this.u[n] = gl.getUniformLocation(program, n);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.shape = gl.createBuffer();
    this.look = gl.createBuffer();
    const attr = (buffer: WebGLBuffer, list: [number, number, number, boolean, number][], stride: number) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      for (const [i, size, type, norm, at] of list) {
        gl.enableVertexAttribArray(i);
        gl.vertexAttribPointer(i, size, type, norm, stride, at);
        gl.vertexAttribDivisor(i, 1);
      }
    };
    attr(this.shape, [[1, 4, gl.FLOAT, false, 0], [2, 4, gl.FLOAT, false, 16]], SHAPE_BYTES);
    attr(this.look, [[3, 3, gl.FLOAT, false, 0], [4, 4, gl.UNSIGNED_BYTE, true, 12]], LOOK_BYTES);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  send(what: "shape" | "look", data: ArrayBuffer): void {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this[what]);
    gl.bufferData(gl.ARRAY_BUFFER, data, what === "shape" ? gl.STATIC_DRAW : gl.DYNAMIC_DRAW);
  }

  /** 1 つの世界（日付変更線をまたぐとき・離れたときは何度か）を描く。 */
  draw(n: number, anySel: boolean, view: { center: number[]; rotation: number; resolution: number }, pr: number): void {
    const gl = this.gl;
    const [cx, cy] = view.center;
    const [hx, hy] = [Math.fround(cx), Math.fround(cy)];
    gl.uniform4f(this.u.u_center, hx, hy, cx - hx, cy - hy);
    gl.uniform2f(this.u.u_half, this.canvas.width / 2, this.canvas.height / 2);
    gl.uniform2f(this.u.u_rot, Math.cos(-view.rotation), Math.sin(-view.rotation));
    gl.uniform1f(this.u.u_scale, pr / view.resolution);
    gl.uniform1f(this.u.u_pr, pr);
    // 選んだものは、ほかの印の上に
    for (const sel of anySel ? [0, 1] : [0]) {
      gl.uniform1f(this.u.u_sel, sel);
      for (const pass of [0, 1]) {
        gl.uniform1f(this.u.u_pass, pass);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n);
      }
    }
  }

  clear(w: number, h: number, ink: string, surface: string): void {
    const gl = this.gl;
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const unit = (c: string) => rgb(c).map((v) => v / 255) as [number, number, number];
    gl.uniform3f(this.u.u_ink, ...unit(ink));
    gl.uniform3f(this.u.u_surface, ...unit(surface));
  }
}

const idle: Painter[] = [];
let made = 0;
/** 同時に持つ WebGL の数（建物の立体なども WebGL を使うので、ブラウザの上限の半分）。 */
const MAX_PAINTERS = 8;
function take(): Painter | null {
  const kept = idle.pop();
  if (kept) return kept;
  if (made >= MAX_PAINTERS) return null;
  try {
    const p = new Painter();
    made++;
    return p;
  } catch {
    glBroken();
    return null;
  }
}

export interface GlMarksInput {
  /** 点の形（Point）。観測記録は f.get("obs") に印（ObsMark）。 */
  features: Feature[];
  look: (f: Feature) => GlLook;
  ink: () => string;
  surface: () => string;
  /** 描画が途切れた（Canvas で描き直す）。 */
  onLost: () => void;
}

export class GlMarks extends Layer<VectorSource> {
  private n: number;
  private sent = -1;
  private anySel = false;
  private released = false;
  private looks: GlLook[] = [];
  /** 押せる大きさ（px と地図の座標）。 */
  private bodies: Float32Array;
  private longest = 0;
  private widest = 0;

  private constructor(private input: GlMarksInput, private painter: Painter) {
    super({ source: new VectorSource({ features: input.features }) });
    this.n = input.features.length;
    const shape = new Float32Array(this.n * 8);
    this.bodies = new Float32Array(this.n * 4);
    input.features.forEach((f, i) => {
      f.set("k", i, true);
      const [x, y] = (f.getGeometry() as Point).getFlatCoordinates();
      const m = f.get("obs") as ObsMark | undefined;
      const [hx, hy] = [Math.fround(x), Math.fround(y)];
      let body = [1, 0, 0, 0];
      if (m?.ends) {
        const [front, rear] = m.ends;
        const [dx, dy] = [front[0] - rear[0], front[1] - rear[1]];
        const len = Math.hypot(dx, dy) || 1;
        const wide = m.outline ? Math.hypot(m.outline[1][0] - m.outline[2][0], m.outline[1][1] - m.outline[2][1]) : 0;
        body = [dx / len, dy / len, len / 2, wide / 2];
      }
      shape.set([hx, hy, x - hx, y - hy, ...body], i * 8);
      this.bodies.set(body, i * 4);
      this.longest = Math.max(this.longest, body[2] + body[3]);
    });
    painter.send("shape", shape.buffer);
    painter.onLost = input.onLost;
  }

  /** 作る（WebGL を持てなければ null: Canvas で描く）。 */
  static make(input: GlMarksInput): GlMarks | null {
    const painter = take();
    return painter && new GlMarks(input, painter);
  }

  /** 見た目を聞き直して送る（選択・点滅が変わったとき）。 */
  private sendLooks(): void {
    const buffer = new ArrayBuffer(this.n * LOOK_BYTES);
    const nums = new Float32Array(buffer);
    const bytes = new Uint8Array(buffer);
    this.anySel = false;
    this.widest = 0;
    const colors = new Map<string, number[]>();
    this.looks = this.input.features.map((f, i) => {
      const l = this.input.look(f);
      const m = f.get("obs") as ObsMark | undefined;
      const kind = !m ? 0 : m.state === "在" ? 1 : 2;
      const radius = kind === 0 ? l.radius + (l.sel ? 2 : 0) : (kind === 1 ? 7 : 8) + (l.sel ? 2 : 0);
      let c = colors.get(l.color);
      if (!c) colors.set(l.color, (c = [...rgb(l.color), Math.round(alphaOf(l.color) * 255)]));
      nums.set([kind, l.sel ? 1 : 0, radius], i * 4);
      bytes.set(c, i * LOOK_BYTES + 12);
      this.anySel ||= l.sel;
      this.widest = Math.max(this.widest, radius);
      return { ...l, radius };
    });
    this.painter.send("look", buffer);
  }

  override render(frame: FrameState | null): HTMLElement | null {
    if (!frame || !this.n || this.released) return null;
    if (this.sent !== this.getRevision()) {
      this.sent = this.getRevision();
      this.sendLooks();
    }
    const pr = frame.pixelRatio;
    const [w, h] = frame.size;
    const p = this.painter;
    p.clear(Math.round(w * pr), Math.round(h * pr), this.input.ink(), this.input.surface());
    p.canvas.style.width = `${w}px`;
    p.canvas.style.height = `${h}px`;
    p.canvas.style.opacity = String(frame.layerStatesArray[frame.layerIndex].opacity);
    const view = frame.viewState;
    const world = view.projection.getExtent();
    const width = world[2] - world[0];
    const ext = frame.extent!;
    for (let k = Math.floor((ext[0] - world[0]) / width); k <= Math.floor((ext[2] - world[0]) / width); k++) {
      p.draw(this.n, this.anySel, { center: [view.center[0] - k * width, view.center[1]], rotation: view.rotation, resolution: view.resolution }, pr);
    }
    return p.canvas;
  }

  /** 押したところの記録（いちばん上: 選んだもの・丸・並びの後ろの順）。at は地図の座標。 */
  hit(at: number[], resolution: number, tolerance: number): Feature | null {
    const world = [-20037508.342789244, 20037508.342789244];
    const width = world[1] - world[0];
    const x = at[0] - Math.floor((at[0] - world[0]) / width) * width;
    const reach = (this.widest + 2 + tolerance) * resolution + this.longest;
    let best: Feature | null = null;
    let rank = -1;
    this.getSource()!.forEachFeatureInExtent([x - reach, at[1] - reach, x + reach, at[1] + reach], (f) => {
      const i = f.get("k") as number;
      const [fx, fy] = (f.getGeometry() as Point).getFlatCoordinates();
      const [dx, dy] = [(x - fx) / resolution, (at[1] - fy) / resolution];
      const l = this.looks[i];
      if (!l) return;
      let on = Math.hypot(dx, dy) <= l.radius + 1 + tolerance ? 2 : 0;
      const half = this.bodies[i * 4 + 2] / resolution;
      if (!on && half > 1.5) {
        const [ux, uy] = [this.bodies[i * 4], this.bodies[i * 4 + 1]];
        const [along, side] = [Math.abs(dx * ux + dy * uy), Math.abs(dy * ux - dx * uy)];
        if (along <= half + tolerance && side <= Math.max(this.bodies[i * 4 + 3] / resolution, 3) + tolerance) on = 1;
      }
      if (!on) return;
      const r = ((l.sel ? 2 : 0) + (on - 1)) * this.n + i;
      if (r > rank) {
        rank = r;
        best = f as Feature;
      }
    });
    return best;
  }

  /** もう描かない: WebGL の道具を返す（次に作る層が使う）。 */
  release(): void {
    if (this.released) return;
    this.released = true;
    this.painter.onLost = () => {};
    // 途切れた道具は戻さない
    if (!this.painter.gl.isContextLost()) idle.push(this.painter);
  }

  protected override disposeInternal(): void {
    this.release();
    super.disposeInternal();
  }
}
