// 3D マップの記録: 地図のパネルと同じ「組」（MapInput。元の違うレイヤーごと）を、高さのあるものは立てて（線と幕・立体・縦線・印）、
// 高さのないものは地面に貼って描く。選択・強調は、形を作り直さずに色だけ塗り直す。
import Feature from "ol/Feature";
import type { FeatureLike } from "ol/Feature";
import { type Extent, createEmpty, extend, getCenter, isEmpty } from "ol/extent";
import Polygon from "ol/geom/Polygon";
import type SimpleGeometry from "ol/geom/SimpleGeometry";
import { Fill, Stroke, Style } from "ol/style";
import type { Group } from "three";
import type { Hit, LegendGroup, MapInput } from "../dash/panel-map";
import { type QuickSource, quicklookSource } from "../dash/quicklook";
import { build, centerOf, radiusOf } from "../map/build";
import { OTHER, colorsFrom, valueScale } from "../map/colors";
import { binPoints } from "../map/grid";
import { LABEL_COLOR, LABEL_SIZE, cellText, labelText, newest } from "../map/labels";
import { LABEL_RESOLUTION, type ObsMark } from "../map/obs-marks";
import { pointIcon } from "../map/point-icon";
import { Styles, colorsOf, ink, recordStyle, rgba, surface } from "../map/record-style";
import type { LayerSpec } from "../map/spec";
import { WORLD } from "../map/world";
import { leastOf, mostOf } from "../many";
import { type Draped, type DrapedLayer, drapedLayer } from "./drape";
import { type Frame, toLocal } from "./frame";
import { Faces, type P3, type Seg, area, curtain, split, cross, partsOf } from "./forms";
import { FaceSet, LineSet, MarkSet, type Screen, type Sheet } from "./gl";
import { type MarkLook, markCell } from "./looks";
import { type Rise, kindOf, riser } from "./rise";
import type { Project, Tag } from "./tags";

/** 幕・縦線・立体の下の端: 地面よりこれだけ下（m。地面の下は地形に隠れるので、地面の細かさが変わっても隙間ができない）。 */
const UNDER = 1000;
/** 地面からの高さで置く線を分ける長さ（m）と、線の束の区切りの上限。 */
const STEP_M = 30;
/** 長い線を分ける長さ（m。地球の丸みに沿うように）。 */
const ROUND_M = 50_000;
/** 広い面を分ける三角形の辺（m）と、1 つの面をいくつまでに分けるか（端から端まで）。 */
const FACE_M = 100_000;
const FACE_STEPS = 48;
const MOST_STEPS = 200_000;

export interface Stage {
  /** 色を読む要素（パネルごとに色を変えられる）。 */
  el: HTMLElement;
  world: Group;
  screen: Screen;
  sheet: Sheet;
  frame: () => Frame;
  /** 場面の点（z は海抜 m）→ 球の上（高さの強調も掛ける）。版は、変わったら曲げ直す。 */
  bend: (x: number, y: number, z: number) => P3;
  version: () => string;
  /** 場面の点の下の地面（海抜 m。まだなら null）。 */
  ground: (x: number, y: number) => number | null;
  changed: () => void;
  /** 地面に貼る形が変わった。 */
  redrape: () => void;
}

interface Item {
  f: Feature;
  row: number;
  rows: number[] | null;
  rise: Rise | null;
}
interface Mark {
  item: Item;
  x: number;
  y: number;
  /** 高さ（m）と基準。 */
  h: number;
  ground: boolean;
  /** 下ろす縦線。 */
  post: boolean;
}

/** 1 つの層。 */
class Layer3d {
  private items: Item[] = [];
  private marks: Mark[] = [];
  private forms: Item[] = [];
  private markSet: MarkSet | null = null;
  private posts: LineSet | null = null;
  private lines: LineSet | null = null;
  private faces: FaceSet | null = null;
  private segs: Seg[] = [];
  private solid = new Faces();
  draped: DrapedLayer | null = null;
  tags: Tag[] = [];
  private lookOf: (it: Item) => { css: string; alpha: number; sel: boolean; dim: boolean };
  /** 地面からの高さで置く線・面がある（地面が細かくなったら作り直す）。 */
  private standing = false;

  constructor(private st: Stage, private spec: LayerSpec, private input: () => MapInput, private flashed: (row: number) => boolean,
    features: Feature[], private sizeRange: [number, number] | null, private color: (v: unknown) => string, quick: () => QuickSource | null) {
    const { data } = input();
    const rise = riser(spec, data);
    const flat: Feature[] = [];
    const styles = new Styles();
    for (const f of features) {
      const rows = (f.get("rows") as number[] | undefined) ?? null;
      const g = f.getGeometry() as SimpleGeometry;
      const upright = spec.draw !== "grid" && spec.draw !== "quicklook";
      const it: Item = { f, row: rows ? rows[0] : (f.get("row") as number), rows, rise: upright ? rise(f) : null };
      this.items.push(it);
      if (upright && kindOf(g.getType()) === "point") this.stand(it, g);
      else if (it.rise) {
        this.forms.push(it);
        if (it.rise.base === "ground") this.standing = true;
      }
      // 高さのない線・面と、観測記録の外形・線・矢印
      if ((!it.rise && kindOf(g.getType()) !== "point") || f.get("obs")) flat.push(f);
    }
    this.lookOf = (it) => {
      const inp = this.input();
      const picked = (r: number) => inp.selected.has(r) || this.flashed(r);
      const sel = it.rows ? it.rows.some(picked) : picked(it.row);
      const look = it.rows ? null : inp.looks?.[it.row] ?? null;
      const dim = inp.selected.size > 0 && !sel;
      return { css: look?.color ?? this.color(it.f.get("c")), alpha: (look?.opacity ?? 1) * (dim ? 0.3 : 1), sel, dim };
    };
    if (flat.length) {
      const of = new Map<FeatureLike, Item>(this.items.map((x) => [x.f, x]));
      this.draped = drapedLayer(flat, {
        opacity: spec.opacity,
        picked: (f) => this.lookOf(of.get(f)!).sel,
        style: (f, resolution) => {
          const it = of.get(f)!;
          const { sel, dim } = this.lookOf(it);
          if (it.rows) return cellStyle(styles, this.color(f.get("value")), sel, dim);
          const got = recordStyle({ f, spec, look: this.input().looks?.[it.row] ?? null, sel, dim, color: this.color, sizeRange, thumb: () => quick()?.thumb(it.row) ?? null, resolution, styles });
          const all = Array.isArray(got) ? got : [got];
          if (f.get("obs")) {
            // 印そのものと名札は場面に立てる。ここは地面の上の外形・線・矢印だけ
            const at = f.getGeometry();
            return all.filter((s) => !s.getText() && s.getGeometry() && s.getGeometry() !== at);
          }
          return spec.draw === "quicklook" ? all.map(untitled) : all.filter((s) => !s.getText());
        },
      });
    }
    this.raise();
    this.placeMarks();
    this.paint();
  }

  /** 点・観測記録の印（いつも立てる。高さがなければ地面の上）。 */
  private stand(it: Item, g: SimpleGeometry): void {
    const flat = g.getFlatCoordinates();
    const stride = g.getStride();
    for (let i = 0, k = 0; i < flat.length; i += stride, k++) {
      const [x, y] = this.at(flat[i], flat[i + 1], flat[0]);
      this.marks.push({ item: it, x, y, h: it.rise?.z[k] ?? 0, ground: !it.rise || it.rise.base === "ground", post: Boolean(it.rise && it.rise.drop !== "none") });
    }
  }

  /** 地図の座標 → 場面（見ている世界へずらす。形の中では同じだけ: lead は形のはじめの x）。 */
  private at(x: number, y: number, lead: number): [number, number] {
    const f = this.st.frame();
    return toLocal(f, x + Math.round((f.x - lead) / WORLD) * WORLD, y);
  }

  /** 高さのある線・面を作る。 */
  private raise(): void {
    this.segs = [];
    this.solid = new Faces();
    this.bent = null;
    const most = Math.max(4, Math.min(400, Math.floor(MOST_STEPS / Math.max(1, this.forms.length))));
    const ground = (x: number, y: number) => this.st.ground(x, y) ?? 0;
    const bottom = (p: P3) => Math.min(ground(p[0], p[1]), p[2]) - UNDER;
    this.forms.forEach((it, owner) => {
      const r = it.rise!;
      const g = it.f.getGeometry() as SimpleGeometry;
      const parts = partsOf(g, r.z, (x, y, lead) => this.at(x, y, lead));
      if (kindOf(g.getType()) === "line") {
        for (const [raw] of parts) {
          const line = r.base === "ground" ? split(raw, STEP_M, most).map(([x, y, z]): P3 => [x, y, z + ground(x, y)]) : split(raw, ROUND_M, most);
          for (let i = 1; i < line.length; i++) this.segs.push({ a: line[i - 1], b: line[i], owner, role: "line" });
          if (r.drop === "wall") curtain(this.solid, line, bottom, r.fade, owner);
          if (r.drop === "posts") for (const [x, y, z] of raw) {
            const p: P3 = [x, y, r.base === "ground" ? z + ground(x, y) : z];
            this.segs.push({ a: p, b: [x, y, bottom(p)], owner, role: "post" });
          }
        }
        return;
      }
      for (const rings of parts) {
        // 「地面から」の面は、真ん中の地面からの平らな高さに
        const lift = r.base === "ground" ? ground(...middle(rings[0])) : 0;
        const up = rings.map((ring) => split(lift ? ring.map(([x, y, z]): P3 => [x, y, z + lift]) : ring, ROUND_M, most));
        const wide = Math.max(...[0, 1].map((k) => mostOf(up[0], (p) => p[k]) - leastOf(up[0], (p) => p[k])));
        area(this.solid, this.segs, up, { thick: r.thick, bottom: r.drop === "wall" ? bottom : null, fade: r.fade, owner, most: Math.max(FACE_M, wide / FACE_STEPS) });
      }
    });
    this.lines?.dispose();
    this.faces?.dispose();
    this.lines = this.segs.length ? new LineSet(this.segs.length, this.st.screen) : null;
    this.faces = this.solid.at.length ? new FaceSet(this.solid.at, this.st.screen) : null;
    if (this.lines) {
      this.segs.forEach((s, i) => {
        this.lines!.a.set(s.a, i * 3);
        this.lines!.b.set(s.b, i * 3);
      });
      this.st.world.add(this.lines.mesh);
    }
    if (this.faces) this.st.world.add(this.faces.mesh);
  }

  /** 印を今の地面の上に置く。 */
  private placeMarks(): void {
    const n = this.marks.length;
    if (!n) return;
    if (!this.markSet) {
      this.markSet = new MarkSet(n, this.st.screen, this.st.sheet);
      this.st.world.add(this.markSet.group);
      const posts = this.marks.filter((m) => m.post).length;
      if (posts) {
        this.posts = new LineSet(posts, this.st.screen);
        this.st.world.add(this.posts.mesh);
      }
    }
    let k = 0;
    this.marks.forEach((m, i) => {
      const z = this.markZ(m);
      this.markSet!.at.set([m.x, m.y, z], i * 3);
      if (m.post) {
        this.posts!.a.set([m.x, m.y, z], k * 3);
        this.posts!.b.set([m.x, m.y, Math.min(z, this.st.ground(m.x, m.y) ?? 0) - UNDER], k * 3);
        k++;
      }
    });
    this.markSet.touch("aAt");
    this.posts?.touch("aA", "aB");
  }

  private markZ(m: Mark): number {
    return m.h + (m.ground ? this.st.ground(m.x, m.y) ?? 0 : 0);
  }

  /** 地面が細かくなった: 地面からの高さのものを置き直す。 */
  reseat(): void {
    this.placeMarks();
    if (this.standing) {
      this.raise();
      this.paintForms();
    }
    this.name();
  }

  /** 色・印を塗る（選択・強調・点滅が変わるたび）。 */
  paint(): void {
    this.paintMarks();
    this.paintForms();
    this.name();
  }

  private markLook(it: Item): { look: MarkLook; alpha: number } {
    const { css, alpha, sel } = this.lookOf(it);
    const obs = it.f.get("obs") as ObsMark | undefined;
    const own = this.input().looks?.[it.row]?.size;
    const icon = pointIcon(this.spec, it.f.get("c")) ?? undefined;
    const r = it.f.get("vertex") ? 2.5 : own ?? radiusOf(it.f.get("s"), this.sizeRange);
    return { alpha, look: { icon, obs: obs?.state, color: rgba(css, 1), r: Math.max(r, icon?.min ?? 0), sel, ink: ink(), surface: surface() } };
  }

  private paintMarks(): void {
    if (!this.markSet) return;
    const { cell, look } = this.markSet;
    for (let round = 0; round < 2; round++) {
      const grown = this.st.sheet.grown;
      let k = 0;
      this.marks.forEach((m, i) => {
        const l = this.markLook(m.item);
        const c = markCell(this.st.sheet, l.look);
        cell.set([c.cell[0], c.cell[1], c.cell[2], c.cell[2]], i * 4);
        look.set([c.half, l.alpha * this.spec.opacity, m.post || !m.ground ? 0 : l.look.obs ? 8 : l.look.r], i * 3);
        if (m.post) {
          this.posts!.color.set(bytes(l.look.sel ? l.look.ink : l.look.color, 0.75 * l.alpha * this.spec.opacity), k * 4);
          this.posts!.look.set([l.look.sel ? 2.5 : 1.3, 0], k * 2);
          k++;
        }
      });
      // 途中で見本帳を大きくしたら、はじめのほうのますの位置が変わるのでもう一度
      if (grown === this.st.sheet.grown) break;
    }
    this.markSet.touch("aCell", "aLook");
    this.posts?.touch("aColor", "aLook");
  }

  private paintForms(): void {
    const o = this.spec.opacity;
    const looks = this.forms.map((it) => {
      const l = this.lookOf(it);
      const look = this.input().looks?.[it.row];
      return { ...l, line: rgba(l.css, l.alpha), fill: look?.fill ? rgba(look.fill, l.dim ? 0.3 : 1) : "", width: look?.size ?? 2, area: kindOf(it.f.getGeometry()!.getType()) === "area", gap: Boolean(it.f.get("gap")) };
    });
    if (this.lines) {
      const { color, look } = this.lines;
      const [on] = [ink()];
      this.segs.forEach((s, i) => {
        const l = looks[s.owner];
        const main = s.role === "line";
        color.set(bytes(l.sel ? on : l.line, (main ? 1 : 0.7) * o * (l.fill && !l.sel ? 0 : 1)), i * 4);
        look.set([main ? (l.area ? (l.sel ? 3 : 1.4) : l.sel ? 4 : l.width) : l.sel ? 2 : 1.2, l.gap && main ? 1 : 0], i * 2);
      });
      this.lines.touch("aColor", "aLook");
    }
    if (this.faces) {
      const { owner, shade, fade } = this.solid;
      const c = this.faces.color;
      for (let i = 0; i < owner.length; i++) {
        const l = looks[owner[i]];
        const [r, g, b, a] = l.fill ? bytes(l.fill, o) : bytes(l.line, fade[i] * (l.sel ? 1.3 : 1) * o);
        const s = shade[i];
        c[i * 4] = r * s;
        c[i * 4 + 1] = g * s;
        c[i * 4 + 2] = b * s;
        c[i * 4 + 3] = a;
      }
      this.faces.touch();
    }
  }

  /** ラベル（層のラベル、なければ式の見た目の文字と観測記録の名札）。 */
  private name(): void {
    const { spec } = this;
    const { data, looks } = this.input();
    const label = spec.label;
    this.tags = [];
    if (label && !label.text.trim()) return;
    if (!label && spec.draw !== "obs" && !looks?.some((l) => l?.label)) return;
    const text = (it: Item): string => {
      if (label && it.rows) return cellText(label.text, it.f.get("value") as number);
      if (it.rows) return "";
      return looks?.[it.row]?.label ?? (label ? labelText(label.text, data.columns, data.rows[it.row]) : (it.f.get("obs") as ObsMark | undefined)?.label ?? "");
    };
    const base = {
      size: label ? label.size ?? LABEL_SIZE : 11, color: label ? label.color || LABEL_COLOR : spec.draw === "obs" ? LABEL_COLOR : ink(), all: Boolean(label?.all),
      from: label ? label.from ?? 0 : spec.draw === "obs" ? LABEL_RESOLUTION : 0,
    };
    const last = label && spec.draw === "track" ? new Set(newest(this.items.map((i) => i.f))) : null;
    for (const m of this.marks) {
      if (last && !last.has(m.item.f)) continue;
      const t = text(m.item);
      if (!t) continue;
      const { sel, dim } = this.lookOf(m.item);
      const { look } = this.markLook(m.item);
      const r = look.obs ? 8 : look.r;
      this.tags.push({ ...base, text: t, sel, dim, x: m.x, y: m.y, z: this.markZ(m), over: r + (sel ? 4 : 0) + (m.post || !m.ground ? 0 : r) });
    }
    if (last) return;
    for (const it of this.items) {
      const g = it.f.getGeometry() as SimpleGeometry;
      if (kindOf(g.getType()) === "point") continue;
      const t = text(it);
      if (!t) continue;
      const { sel, dim } = this.lookOf(it);
      const c = spec.draw === "quicklook" ? [getCenter(g.getExtent())[0], g.getExtent()[3]] : centerOf(g);
      const [x, y] = this.at(c[0], c[1], g.getFlatCoordinates()[0]);
      const line = kindOf(g.getType()) === "line";
      const r = it.rise;
      const z = r ? (line && c.length > 2 && this.spec.height?.from !== "column" ? r.z[Math.floor(r.z.length / 2)] : r.z.reduce((a, b) => a + b, 0) / r.z.length) + (r.thick ?? 0) : 0;
      this.tags.push({ ...base, text: line ? t.replaceAll("\n", " ") : t, sel, dim, x, y, z: z + (!r || r.base === "ground" ? this.st.ground(x, y) ?? 0 : 0), over: line || r ? 2 : null });
    }
  }

  /** 画面の点の記録: 印・線（画面の距離が近いもの）。 */
  near(px: number, py: number, project: Project, lift: (x: number, y: number) => number): { row: number; d: number } | null {
    let best: { row: number; d: number } | null = null;
    const take = (row: number, d: number) => {
      if (!best || d < best.d) best = { row, d };
    };
    if (this.markSet) {
      const { at, look } = this.markSet;
      this.marks.forEach((m, i) => {
        const p = project(at[i * 3], at[i * 3 + 1], at[i * 3 + 2]);
        if (p && Math.hypot(p[0] - px, p[1] - look[i * 3 + 2] * lift(m.x, m.y) - py) <= Math.max(5, look[i * 3] - 2)) take(m.item.row, p[2]);
      });
    }
    this.segs.forEach((s) => {
      if (s.role !== "line") return;
      const [a, b] = [project(...s.a), project(...s.b)];
      if (!a || !b) return;
      const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
      const t = Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / (dx * dx + dy * dy || 1)));
      if (Math.hypot(a[0] + dx * t - px, a[1] + dy * t - py) <= 5) take(this.forms[s.owner].row, a[2] + (b[2] - a[2]) * t);
    });
    return best;
  }

  /** 視線が当たる幕・立体（球の上の座標で、o から単位の向き d）。t は視線の長さ（m）。 */
  through(o: P3, d: P3): { row: number; t: number } | null {
    const { owner } = this.solid;
    if (!owner.length) return null;
    const at = this.bentFaces();
    let [best, row] = [Infinity, -1];
    for (let i = 0; i < at.length; i += 9) {
      const t = cross(o, d, at, i);
      if (t < best) [best, row] = [t, this.forms[owner[i / 3]].row];
    }
    return row < 0 ? null : { row, t: best };
  }

  private bent: { key: string; at: Float64Array } | null = null;
  /** 幕・立体の三角形を球の上に置いたもの（押した所を調べるとき）。 */
  private bentFaces(): Float64Array {
    const key = this.st.version();
    if (this.bent?.key !== key) {
      const { at } = this.solid;
      const out = new Float64Array(at.length);
      for (let i = 0; i < at.length; i += 3) out.set(this.st.bend(at[i], at[i + 1], at[i + 2]), i);
      this.bent = { key, at: out };
    }
    return this.bent.at;
  }

  /** 色分けした層の、行ごとの色（色を決める列・色の決まりのない層は空）。 */
  colors(): Map<number, string> {
    const looks = this.input().looks;
    if (!this.spec.color && !looks?.some(Boolean)) return new Map();
    return new Map(this.items.filter((it) => !it.rows).map((it) => [it.row, this.lookOf(it).css]));
  }

  /** 行の範囲（Web メルカトル）と高さ。 */
  reach(ext: Extent, want: (row: number) => boolean): void {
    for (const it of this.items) if (it.rows ? it.rows.some(want) : want(it.row)) extend(ext, it.f.getGeometry()!.getExtent());
  }

  /** いちばん高い所（海抜 m か地面から。全体が入る距離を決める）。 */
  get top(): number {
    let z = 0;
    for (const it of this.items) if (it.rise) for (const v of it.rise.z) z = Math.max(z, v + (it.rise.thick ?? 0));
    return z;
  }

  dispose(): void {
    this.markSet?.dispose();
    for (const x of [this.posts, this.lines, this.faces]) x?.dispose();
  }
}

const middle = (ring: P3[]): [number, number] => {
  const [xs, ys] = [ring.map((p) => p[0]), ring.map((p) => p[1])];
  const mid = (v: number[]) => (v.reduce((a, b) => Math.min(a, b), Infinity) + v.reduce((a, b) => Math.max(a, b), -Infinity)) / 2;
  return [mid(xs), mid(ys)];
};

const byteKept = new Map<string, [number, number, number, number]>();
/** 色（CSS）→ [r, g, b, 濃さ]（0〜255）。 */
function bytes(css: string, alpha: number): [number, number, number, number] {
  const key = `${css}|${alpha}`;
  let v = byteKept.get(key);
  if (!v) {
    if (byteKept.size > 4000) byteKept.clear();
    const m = /rgba\((\d+),(\d+),(\d+),([\d.]+)\)/.exec(rgba(css, 1))!;
    v = [Number(m[1]), Number(m[2]), Number(m[3]), Math.round(Math.min(1, Number(m[4]) * alpha) * 255)];
    byteKept.set(key, v);
  }
  return v;
}

const cellStyle = (styles: Styles, color: string, sel: boolean, dim: boolean): Style => {
  const fill = rgba(color, dim ? 0.3 : 0.78);
  return styles.kept(`cell|${fill}|${sel}`, () => new Style({ fill: new Fill({ color: fill }), stroke: new Stroke({ color: sel ? ink() : rgba(surface(), 0.8), width: sel ? 2.5 : 0.6 }) }));
};
const untitled = (s: Style): Style => {
  if (s.getText()) s.setText(undefined as never);
  return s;
};

/** 1 つの組（パネルの問い・重ねたレイヤー）。 */
interface GroupOf {
  source: MapInput;
  input: MapInput;
  layers: Layer3d[];
  legend: LegendGroup[];
  notes: string[];
  extent: Extent;
}

/** すべての組。 */
export class Layers3d {
  private groups = new Map<string, GroupOf>();
  private flashing = new Map<string, Set<number>>();
  private flashOn = false;
  private timer = 0;

  constructor(private st: Stage) {}

  /** 描く（前と同じ入力の組はそのまま）。凡例と、描けない層の言葉を返す。 */
  set(inputs: MapInput[]): { legend: LegendGroup[]; notes: string[]; extent: Extent } {
    const next = new Map<string, GroupOf>();
    for (const input of inputs) {
      const had = this.groups.get(input.key);
      this.groups.delete(input.key);
      if (had && had.source === input) next.set(input.key, had);
      else {
        for (const l of had?.layers ?? []) l.dispose();
        next.set(input.key, this.make(input));
      }
    }
    for (const g of this.groups.values()) for (const l of g.layers) l.dispose();
    this.groups = next;
    this.st.redrape();
    this.st.changed();
    const extent = createEmpty();
    for (const g of next.values()) if (g.input.fit !== false && !isEmpty(g.extent)) extend(extent, g.extent);
    return { legend: [...next.values()].flatMap((g) => g.legend), notes: [...next.values()].flatMap((g) => g.notes), extent };
  }

  /** 場面の真ん中・画面の色が変わった: すべて作り直す。 */
  rebuild(): void {
    for (const [key, g] of this.groups) {
      for (const l of g.layers) l.dispose();
      const n = this.make(g.source);
      n.input = g.input;
      this.groups.set(key, n);
      for (const l of n.layers) l.paint();
    }
    this.st.redrape();
    this.st.changed();
  }

  private make(input: MapInput): GroupOf {
    colorsOf(this.st.el);
    return colorsFrom(this.st.el, () => {
      const g: GroupOf = { source: input, input, layers: [], legend: [], notes: [], extent: createEmpty() };
      const name = (n: string) => (input.title ? (n && n !== input.title ? `${input.title}: ${n}` : input.title) : n);
      for (const spec of input.specs) {
        if (!spec.visible) continue;
        if (spec.draw === "heat") {
          g.notes.push(`${name(spec.name)}: ヒートマップは 3D マップでは非対応（格子か点に変更）`);
          continue;
        }
        const built = build(spec, input.data, input.areas ?? undefined, true);
        if (!isEmpty(built.extent)) extend(g.extent, built.extent);
        let features = built.features;
        let color = built.scale.color;
        let quick: QuickSource | null = null;
        if (spec.draw === "grid") {
          const cells = binPoints(built.points.map((p) => [p[0], p[1], p[2], p[3]]), spec.cell, spec.cellShape, spec.weight ? spec.agg : "count");
          const scale = valueScale(cells.map((c) => c.value));
          color = (v) => scale.color(v) ?? OTHER;
          features = cells.map((c) => new Feature({ geometry: new Polygon([c.ring]), rows: c.rows, value: c.value }));
          g.legend.push({ name: name(spec.name), items: scale.legend });
        }
        if (!input.quiet) for (const f of features) f.set("g", input.key, true);
        if (spec.draw === "quicklook") quick = quicklookSource(input.data, () => this.st.redrape());
        if (spec.draw !== "grid") g.legend.push({ name: name(spec.name), items: input.legend ?? (quick?.note ? [...built.scale.legend, ["transparent", quick.note]] : built.scale.legend) });
        g.layers.push(new Layer3d(this.st, spec, () => g.input, (row) => this.flashOn && Boolean(this.flashing.get(input.key)?.has(row)), features, built.sizeRange, color, () => quick));
      }
      // 形もある組（日照域）の凡例は、形の層に付けた
      if (input.raster && !input.specs.length) g.legend.push({ name: input.title ?? "", items: input.legend ?? [] });
      return g;
    });
  }

  private *layers(): Generator<[string, Layer3d]> {
    for (const [key, g] of this.groups) for (const l of g.layers) yield [key, l];
  }

  /** 地面に貼る層（下から）。 */
  draped(): Draped[] {
    return [...this.groups].flatMap(([key, g]): Draped[] => [
      ...(g.input.raster ? [{ raster: g.input.raster, key }] : []), ...g.layers.flatMap((l) => (l.draped ? [l.draped] : [])),
    ]);
  }
  tags(): Tag[] {
    return [...this.layers()].flatMap(([, l]) => l.tags);
  }
  get top(): number {
    return Math.max(0, ...[...this.layers()].map(([, l]) => l.top));
  }

  select(key: string, selected: Set<number>): void {
    const g = this.groups.get(key);
    if (!g || g.input.selected === selected) return;
    g.input = { ...g.input, selected };
    this.repaint([key]);
  }

  private repaint(keys: Iterable<string>): void {
    colorsOf(this.st.el);
    let wet = false;
    for (const key of keys) {
      for (const l of this.groups.get(key)?.layers ?? []) {
        l.paint();
        if (l.draped) wet = true;
      }
    }
    if (wet) this.st.redrape();
    this.st.changed();
  }

  reseat(): void {
    for (const [, l] of this.layers()) l.reseat();
    this.st.changed();
  }

  /** 行の範囲（なければ空の範囲）。 */
  extentOf(rows: Map<string, Set<number>>): Extent {
    const ext = createEmpty();
    for (const [key, l] of this.layers()) {
      const want = rows.get(key);
      if (want?.size) l.reach(ext, (r) => want.has(r));
    }
    return ext;
  }

  /** 少しの間、点滅させる。 */
  flash(rows: Map<string, Set<number>>): void {
    window.clearInterval(this.timer);
    this.flashing = rows;
    let n = 0;
    this.timer = window.setInterval(() => {
      const on = n % 2 === 0 && n < 6;
      if (++n > 7) {
        window.clearInterval(this.timer);
        this.flashing = new Map();
      }
      if (on === this.flashOn) return;
      this.flashOn = on;
      this.repaint(rows.keys());
    }, 220);
  }

  /** 画面の点の印・線（d は奥行き m）。 */
  near(px: number, py: number, project: Project, lift: (x: number, y: number) => number): (Hit & { d: number }) | null {
    let best: (Hit & { d: number }) | null = null;
    for (const [key, l] of this.layers()) {
      const got = l.near(px, py, project, lift);
      if (got && (!best || got.d < best.d)) best = { key, row: got.row, d: got.d };
    }
    return best;
  }
  /** 視線が当たる幕・立体（球の上の座標。t は視線の長さ m）。 */
  through(o: P3, d: P3): (Hit & { t: number }) | null {
    let best: (Hit & { t: number }) | null = null;
    for (const [key, l] of this.layers()) {
      const got = l.through(o, d);
      if (got && (!best || got.t < best.t)) best = { key, row: got.row, t: got.t };
    }
    return best;
  }

  /** 組の記録の色（行の番号 → 色。上の層が優先）。 */
  colorsOf(key: string): Map<number, string> {
    return new Map((this.groups.get(key)?.layers ?? []).flatMap((l) => [...l.colors()]));
  }

  inputOf(key: string): MapInput | undefined {
    return this.groups.get(key)?.input;
  }

  dispose(): void {
    window.clearInterval(this.timer);
    for (const [, l] of this.layers()) l.dispose();
    this.groups.clear();
  }
}

