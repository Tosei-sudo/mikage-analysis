// 3D マップの WebGL の部品（Three.js の ShaderMaterial）: 線（幅は画面の px、記録ごとの色・濃さ・点線）、幕・立体（記録ごとの色と
// 濃さ）、立てた印（絵を 1 枚にまとめた「見本帳」から、いつもこちら向きに）。色は sRGB の値をそのまま出す（2D の地図と同じ色）。
import * as THREE from "three";
import { BEND_GLSL } from "./globe";

/**
 * どの部品も同じものを使う値: 画面の大きさ（CSS の px）、地球の丸み（globe.ts の bend）、空の色と、地球の縁を空の色にかすませる濃さ
 * （低い所から見るときは 0）。
 */
export const screen = () => ({
  uSize: { value: new THREE.Vector2(1, 1) }, uBend: { value: new THREE.Vector4() }, uSky: { value: new THREE.Color() }, uHaze: { value: 0 },
});
export type Screen = ReturnType<typeof screen>;

/** 平らな場面の点 → カメラから見た位置。 */
const SEEN = /* glsl */ `
vec4 seen(vec3 p) { return viewMatrix * vec4(bend((modelMatrix * vec4(p, 1.0)).xyz), 1.0); }
`;

/** 光の当たる材質（地面・建物）を、地球の丸みに合わせて曲げる。向き（法線）は平らなままなので、どこも同じ明るさ。 */
export function rounded<M extends THREE.MeshLambertMaterial>(m: M, s: Screen): M {
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, { uBend: s.uBend, uSky: s.uSky, uHaze: s.uHaze });
    sh.vertexShader = `${BEND_GLSL}${SEEN}varying float vFace;\n${sh.vertexShader.replace("#include <project_vertex>", `
      vec4 mvPosition = seen(transformed);
      gl_Position = projectionMatrix * mvPosition;
      vFace = dot(normalize(-mvPosition.xyz), mat3(viewMatrix) * bendUp((modelMatrix * vec4(transformed, 1.0)).xy));`)}`;
    sh.fragmentShader = `uniform vec3 uSky;\nuniform float uHaze;\nvarying float vFace;\n${sh.fragmentShader.replace("#include <fog_fragment>", `
      #include <fog_fragment>
      gl_FragColor.rgb = mix(gl_FragColor.rgb, uSky, uHaze * pow(1.0 - clamp(vFace, 0.0, 1.0), 3.0));`)}`;
  };
  m.customProgramCacheKey = () => "rounded";
  return m;
}

const SKY_FRAG = /* glsl */ `
uniform vec3 uSky;
uniform vec3 uSpace;
uniform vec3 uFrom;
uniform mat4 uBack;
varying vec2 vAt;
void main() {
  // 視線が地球の中心にいちばん近づく所の高さで、空の色 → 宇宙の色
  vec4 far = uBack * vec4(vAt, 1.0, 1.0);
  vec3 d = normalize(far.xyz / far.w);
  float along = max(0.0, -dot(uFrom, d));
  float high = max(0.0, length(uFrom + d * along) - 1.0);
  float glow = exp(-high / 0.02);
  gl_FragColor = vec4(mix(uSpace, uSky, glow), 1.0);
}`;
/** 空と宇宙: 地球の縁から外へ、空の色が薄れる。低い所からは一面の空。 */
export class Sky {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  constructor(s: Screen) {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    this.mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
      vertexShader: "varying vec2 vAt; void main() { vAt = position.xy; gl_Position = vec4(position.xy, 1.0, 1.0); }", fragmentShader: SKY_FRAG,
      uniforms: { uSky: s.uSky, uSpace: { value: new THREE.Color() }, uFrom: { value: new THREE.Vector3() }, uBack: { value: new THREE.Matrix4() } }, depthTest: false, depthWrite: false,
    }));
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -10;
  }
  /** from: 地球の中心から見たカメラ（半径 = 1）。 */
  look(cam: THREE.PerspectiveCamera, from: THREE.Vector3): void {
    const u = this.mesh.material.uniforms;
    u.uFrom.value.copy(from);
    u.uBack.value.copy(cam.matrixWorld).setPosition(0, 0, 0).multiply(cam.projectionMatrixInverse);
  }
}

// ---- 線 ----------------------------------------------------------------------------------------------

const LINE_VERT = /* glsl */ `${BEND_GLSL}${SEEN}
attribute vec3 aA;
attribute vec3 aB;
attribute vec4 aColor;
attribute vec2 aLook;
uniform vec2 uSize;
varying vec4 vColor;
varying vec3 vAt;
varying float vLong;
varying vec2 vLook;
void main() {
  vec4 a = seen(aA);
  vec4 b = seen(aB);
  // 手前で切る（カメラの後ろへ続く線）
  float near = -projectionMatrix[3][2] / (projectionMatrix[2][2] - 1.0) * 1.01;
  if (a.z > near && b.z > near) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  if (a.z > near) a = mix(b, a, (near - b.z) / (a.z - b.z));
  if (b.z > near) b = mix(a, b, (near - a.z) / (b.z - a.z));
  // 地面・幕と重なるときに負けないよう、少し手前に（画面の位置は変わらない）
  a.xyz *= 0.998;
  b.xyz *= 0.998;
  vec4 ca = projectionMatrix * a;
  vec4 cb = projectionMatrix * b;
  vec2 sa = ca.xy / ca.w * uSize * 0.5;
  vec2 sb = cb.xy / cb.w * uSize * 0.5;
  vec2 dir = sb - sa;
  float l = length(dir);
  dir = l > 0.001 ? dir / l : vec2(1.0, 0.0);
  float w = max(aLook.x, 1.0) * 0.5 + 1.0;
  float end = position.y;
  vec2 off = vec2(-dir.y, dir.x) * position.x * w + dir * (end < 0.5 ? -w : w);
  vec4 c = end < 0.5 ? ca : cb;
  c.xy += off / (uSize * 0.5) * c.w;
  gl_Position = c;
  // 画面の px は奥行きで曲げずに渡す
  vAt = vec3((end < 0.5 ? -w : l + w) * c.w, position.x * w * c.w, c.w);
  vLong = l;
  vColor = aColor;
  vLook = aLook;
}`;
const LINE_FRAG = /* glsl */ `
varying vec4 vColor;
varying vec3 vAt;
varying float vLong;
varying vec2 vLook;
void main() {
  vec2 p = vAt.xy / vAt.z;
  float d = length(vec2(p.x - clamp(p.x, 0.0, vLong), p.y));
  float half_ = max(vLook.x, 1.0) * 0.5;
  float a = vColor.a * clamp(half_ + 0.5 - d, 0.0, 1.0) * min(1.0, vLook.x);
  if (vLook.y > 0.5 && mod(p.x, 10.0) > 5.0) discard;
  if (a < 0.02) discard;
  gl_FragColor = vec4(vColor.rgb, a);
}`;

/** 線の束。n 本ぶんの置き場を 1 つの描画で。 */
export class LineSet {
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  readonly a: Float32Array;
  readonly b: Float32Array;
  readonly color: Uint8Array;
  readonly look: Float32Array;
  constructor(readonly n: number, s: Screen) {
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(new Float32Array([-1, 0, 0, 1, 0, 0, -1, 1, 0, 1, 1, 0]), 3));
    g.setIndex([0, 1, 2, 2, 1, 3]);
    this.a = new Float32Array(n * 3);
    this.b = new Float32Array(n * 3);
    this.color = new Uint8Array(n * 4);
    this.look = new Float32Array(n * 2);
    g.setAttribute("aA", new THREE.InstancedBufferAttribute(this.a, 3));
    g.setAttribute("aB", new THREE.InstancedBufferAttribute(this.b, 3));
    g.setAttribute("aColor", new THREE.InstancedBufferAttribute(this.color, 4, true));
    g.setAttribute("aLook", new THREE.InstancedBufferAttribute(this.look, 2));
    g.instanceCount = n;
    this.mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({ vertexShader: LINE_VERT, fragmentShader: LINE_FRAG, uniforms: { ...s }, transparent: true, depthWrite: false, side: THREE.DoubleSide }));
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
  }
  touch(...names: ("aA" | "aB" | "aColor" | "aLook")[]): void {
    for (const k of names) this.mesh.geometry.getAttribute(k).needsUpdate = true;
  }
  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}

// ---- 幕・立体 ------------------------------------------------------------------------------------------

const FACE_VERT = /* glsl */ `${BEND_GLSL}${SEEN}
attribute vec4 aColor;
varying vec4 vColor;
void main() {
  vColor = aColor;
  vec4 p = seen(position);
  p.xyz *= 0.9995;
  gl_Position = projectionMatrix * p;
}`;
const FACE_FRAG = /* glsl */ `
uniform float uSolid;
varying vec4 vColor;
void main() {
  // 透けない面（uSolid 1）と透ける面（0）を分けて描く
  if ((vColor.a > 0.99) != (uSolid > 0.5)) discard;
  gl_FragColor = vColor;
}`;

/** 三角形の束（色は頂点ごと）。透けない面は奥行きも書いて先に、透ける面はその後に重ねる。 */
export class FaceSet {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private solid: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  readonly color: Uint8Array;
  constructor(at: ArrayLike<number>, s: Screen) {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(Float32Array.from(at), 3));
    this.color = new Uint8Array((at.length / 3) * 4);
    g.setAttribute("aColor", new THREE.BufferAttribute(this.color, 4, true));
    const part = (solid: boolean) => {
      const m = new THREE.Mesh(g, new THREE.ShaderMaterial({ vertexShader: FACE_VERT, fragmentShader: FACE_FRAG, uniforms: { ...s, uSolid: { value: solid ? 1 : 0 } }, transparent: !solid, depthWrite: solid, side: THREE.DoubleSide }));
      m.frustumCulled = false;
      m.renderOrder = 1;
      return m;
    };
    this.mesh = part(false);
    this.solid = part(true);
    this.mesh.add(this.solid);
  }
  touch(): void {
    this.mesh.geometry.getAttribute("aColor").needsUpdate = true;
  }
  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.solid.material.dispose();
  }
}

// ---- 印 ----------------------------------------------------------------------------------------------

const MARK_VERT = /* glsl */ `${BEND_GLSL}${SEEN}
attribute vec3 aAt;
attribute vec4 aCell;
attribute vec3 aLook;
uniform vec2 uSize;
varying vec2 vUv;
varying float vAlpha;
// 地球の向こう側か（カメラと印を結ぶ線が、海面より下を通る）
bool beyond(vec3 at) {
  vec3 from = cameraPosition / RADIUS + vec3(0.0, 0.0, 1.0);
  vec3 to = at / RADIUS + vec3(0.0, 0.0, 1.0) - from;
  float k = -dot(from, to) / dot(to, to);
  return k > 0.0 && k < 1.0 && length(from + to * k) < 0.999;
}
void main() {
  vec4 c = seen(aAt);
  if (aLook.x <= 0.0 || beyond(bend((modelMatrix * vec4(aAt, 1.0)).xyz))) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  // 印の全体を、足元の奥行きで隠すか決める（少し手前に）
  c.xyz *= 0.99;
  vec4 p = projectionMatrix * c;
  // 地面に立つ印は、斜めに見るほど上げて（真上からは真ん中に）、下の端が場所を指す
  float down = abs((mat3(viewMatrix) * bendUp((modelMatrix * vec4(aAt, 1.0)).xy)).z);
  float up = aLook.z * (1.0 - down * down);
  p.xy += (position.xy * aLook.x + vec2(0.0, up)) / (uSize * 0.5) * p.w;
  gl_Position = p;
  vUv = aCell.xy + (vec2(position.x, -position.y) * 0.5 + 0.5) * aCell.zw;
  vAlpha = aLook.y;
}`;
const MARK_FRAG = /* glsl */ `
uniform sampler2D uSheet;
uniform float uFaint;
varying vec2 vUv;
varying float vAlpha;
void main() {
  vec4 t = texture2D(uSheet, vUv);
  float a = t.a * vAlpha;
  if (a < 0.08) discard;
  gl_FragColor = vec4(t.rgb / max(t.a, 0.001), a * uFaint);
}`;

/** 斜めに見たとき印を上げる割合（MARK_VERT の up と同じ。押した所を調べるとき）。up は印の場所の真上の向き。 */
export function liftOf(viewMatrix: THREE.Matrix4, up: [number, number, number]): number {
  const e = viewMatrix.elements;
  return 1 - (e[2] * up[0] + e[6] * up[1] + e[10] * up[2]) ** 2;
}

/** 印の絵の見本帳: 見た目ごとに 1 ます。2 倍の細かさで描く。 */
export class Sheet {
  readonly texture: THREE.CanvasTexture;
  private canvas = document.createElement("canvas");
  private cells = new Map<string, [number, number, number]>();
  private x = 0;
  private y = 0;
  private row = 0;
  /** 大きくした回数（変わったら、ますの位置を置き直す）。 */
  grown = 0;
  constructor() {
    this.canvas.width = this.canvas.height = 1024;
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.generateMipmaps = false;
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.premultiplyAlpha = true;
    this.texture.flipY = false;
  }

  /** 見た目のます（half は 1 辺の半分の px）: [左, 上, 1 辺]（0〜1）。draw は真ん中が原点の絵を描く。 */
  cell(key: string, half: number, draw: (g: CanvasRenderingContext2D) => void): [number, number, number] {
    let c = this.cells.get(key);
    if (!c) {
      const side = Math.ceil(half * 4) + 2;
      if (this.x + side > this.canvas.width) [this.x, this.y, this.row] = [0, this.y + this.row, 0];
      if (this.y + side > this.canvas.height && !this.grow()) return this.scaled([0, 0, 0]);
      const g = this.canvas.getContext("2d")!;
      g.save();
      g.translate(this.x + side / 2, this.y + side / 2);
      g.scale(2, 2);
      draw(g);
      g.restore();
      c = [this.x + 1, this.y + 1, side - 2];
      this.cells.set(key, c);
      this.x += side;
      this.row = Math.max(this.row, side);
      this.texture.needsUpdate = true;
    }
    return this.scaled(c);
  }

  private scaled([x, y, s]: [number, number, number]): [number, number, number] {
    const w = this.canvas.width;
    return [x / w, y / w, s / w];
  }

  private grow(): boolean {
    const w = this.canvas.width;
    if (w >= 4096) return false;
    const old = document.createElement("canvas");
    old.width = old.height = w;
    old.getContext("2d")!.drawImage(this.canvas, 0, 0);
    this.canvas.width = this.canvas.height = w * 2;
    this.canvas.getContext("2d")!.drawImage(old, 0, 0);
    // 大きさが変わったので、GPU の側は作り直す
    this.texture.dispose();
    this.grown++;
    return true;
  }

  dispose(): void {
    this.texture.dispose();
  }
}

/** 印の束。山や建物の陰になるものは、薄く透けて見える（向こうにもあると分かる）。地球の裏側のものは出さない。 */
export class MarkSet {
  readonly group = new THREE.Group();
  readonly at: Float32Array;
  readonly cell: Float32Array;
  readonly look: Float32Array;
  private geometry = new THREE.InstancedBufferGeometry();
  constructor(readonly n: number, s: Screen, sheet: Sheet) {
    const g = this.geometry;
    g.setAttribute("position", new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0]), 3));
    g.setIndex([0, 1, 2, 2, 1, 3]);
    this.at = new Float32Array(n * 3);
    this.cell = new Float32Array(n * 4);
    this.look = new Float32Array(n * 3);
    g.setAttribute("aAt", new THREE.InstancedBufferAttribute(this.at, 3));
    g.setAttribute("aCell", new THREE.InstancedBufferAttribute(this.cell, 4));
    g.setAttribute("aLook", new THREE.InstancedBufferAttribute(this.look, 3));
    g.instanceCount = n;
    const uSheet = { value: sheet.texture };
    for (const hidden of [true, false]) {
      const m = new THREE.Mesh(g, new THREE.ShaderMaterial({
        vertexShader: MARK_VERT, fragmentShader: MARK_FRAG, uniforms: { ...s, uSheet, uFaint: { value: hidden ? 0.3 : 1 } },
        transparent: true, depthWrite: !hidden, depthFunc: hidden ? THREE.GreaterDepth : THREE.LessEqualDepth, side: THREE.DoubleSide,
      }));
      m.frustumCulled = false;
      m.renderOrder = hidden ? 3 : 4;
      this.group.add(m);
    }
  }
  touch(...names: ("aAt" | "aCell" | "aLook")[]): void {
    for (const k of names) this.geometry.getAttribute(k).needsUpdate = true;
  }
  dispose(): void {
    this.group.removeFromParent();
    this.geometry.dispose();
    for (const m of this.group.children) ((m as THREE.Mesh).material as THREE.Material).dispose();
  }
}
