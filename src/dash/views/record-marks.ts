// 「画像を見る」に重ねる観測記録の印（recording.ts の Board・Placed → OpenLayers の地物）: この画像の記録は実線、前後の画像の
// 対象物は白抜き（破線。AI の結果と確かに一致したものは緑）、AI の新規は紫、入力中の形・置いている点は黄。長さと向きがあれば
// 後端 → 前端の線と矢印（幅があれば外形も。AI の外形があればそれ）、なければ点。
import Feature from "ol/Feature";
import LineString from "ol/geom/LineString";
import Point from "ol/geom/Point";
import Polygon from "ol/geom/Polygon";
import { fromLonLat } from "ol/proj";
import { Circle as CircleStyle, Fill, RegularShape, Stroke, Style, Text } from "ol/style";
import { type Board, type Mark, type Placed, type Place, outlineOf, pointName } from "../recording";

type Look = "record" | "carried" | "sure" | "found" | "form";
const COLOR: Record<Look, string> = { record: "#fb2c56", carried: "#ffffff", sure: "#4ade80", found: "#c084fc", form: "#ffd21f" };
/** 名札の文字。 */
const INK: Record<Look, string> = { record: "#b0123a", carried: "#111827", sure: "#166534", found: "#6b21a8", form: "#111827" };
const hollow = (look: Look): boolean => look === "carried" || look === "sure";
const HALO = "rgba(0,0,0,0.55)";
/** 押せるように（塗りがないと、線の上でしか当たらない）。 */
const CLEAR = new Fill({ color: "rgba(255,255,255,0.01)" });

const lines = (look: Look): Style[] => {
  const dash = hollow(look) ? [7, 5] : undefined;
  return [new Style({ stroke: new Stroke({ color: HALO, width: 4 }), fill: CLEAR }), new Style({ stroke: new Stroke({ color: COLOR[look], width: 2, lineDash: dash }) })];
};

function dot(m: Mark, look: Look): Style {
  const color = COLOR[look];
  const stroke = new Stroke({ color, width: 2 });
  if (m.state === "消失") return new Style({ image: new RegularShape({ points: 4, radius: 8, fill: CLEAR, stroke }) });
  if (m.state === "不可") {
    return new Style({
      image: new CircleStyle({ radius: 8, fill: new Fill({ color: HALO }), stroke }),
      text: new Text({ text: "?", font: "700 11px sans-serif", fill: new Fill({ color }), declutterMode: "none" }),
    });
  }
  return new Style({ image: new CircleStyle({ radius: 5, fill: hollow(look) ? CLEAR : new Fill({ color }), stroke: new Stroke({ color: hollow(look) ? color : "#000", width: hollow(look) ? 2 : 1 }) }) });
}

const label = (text: string, look: Look): Style => new Style({
  text: new Text({
    text, font: "600 12px sans-serif", offsetY: 14, textBaseline: "top", padding: [2, 4, 1, 4],
    fill: new Fill({ color: INK[look] }), backgroundFill: new Fill({ color: look === "form" ? "rgba(255,236,150,0.95)" : "rgba(255,255,255,0.9)" }),
  }),
  zIndex: look === "form" ? 3 : 1,
});

/** 印 1 つの地物（押したときの印を mark に）。 */
export function markFeatures(m: Mark, look: Look): Feature[] {
  const c = fromLonLat([m.lon, m.lat]);
  const k = 1 / Math.cos((m.lat * Math.PI) / 180);
  const at = (p: Place) => [c[0] + p[0] * k, c[1] + p[1] * k];
  const shape = m.state === "不可" ? null : outlineOf(m);
  const out: Feature[] = [];
  const add = (f: Feature, style: Style | Style[]) => {
    f.setStyle(style);
    if (look !== "form") f.set("mark", { id: m.id, carried: hollow(look) });
    out.push(f);
  };
  const ring = m.state === "在" && m.ring && m.ring.length > 3 ? m.ring : null;
  if (ring) add(new Feature(new Polygon([ring.map((p) => fromLonLat(p))])), lines(look));
  if (shape) {
    if (shape.box && !ring) add(new Feature(new Polygon([[...shape.box, shape.box[0]].map(at)])), lines(look));
    add(new Feature(new LineString([at(shape.rear), at(shape.front)])), lines(look));
    add(new Feature(new Point(at(shape.front))), new Style({
      image: new RegularShape({ points: 3, radius: 7, rotation: ((m.heading ?? 0) * Math.PI) / 180, rotateWithView: true, fill: new Fill({ color: COLOR[look] }), stroke: new Stroke({ color: HALO, width: 1 }) }),
    }));
  }
  if (!shape && !ring || m.state === "消失") add(new Feature(new Point(c)), dot(m, look));
  if (m.label) add(new Feature(new Point(c)), label(m.label, look));
  return out;
}

/** 部品が置いた印（marks が false なら入力中の形だけ）。 */
export function boardFeatures(b: Board, marks: boolean): Feature[] {
  const out: Feature[] = [];
  if (marks) {
    for (const a of b.areas) {
      const f = new Feature(new Polygon([a.ring.map((p) => fromLonLat(p))]));
      f.setStyle(new Style({
        stroke: new Stroke({ color: "#d4d4d8", width: 1.5, lineDash: [3, 4] }), fill: new Fill({ color: "rgba(120,120,130,0.25)" }),
        text: new Text({ text: `不可（${a.unseen}）`, font: "600 12px sans-serif", fill: new Fill({ color: "#fff" }), stroke: new Stroke({ color: "#000", width: 3 }) }),
      }));
      out.push(f);
    }
    out.push(...b.carried.filter((m) => m.id !== b.open).flatMap((m) => markFeatures(m, m.ai === "sure" ? "sure" : "carried")));
    out.push(...b.found.filter((m) => m.id !== b.open).flatMap((m) => markFeatures(m, "found")));
    out.push(...b.records.filter((m) => m.id !== b.open).flatMap((m) => markFeatures(m, "record")));
  }
  if (b.form) out.push(...markFeatures(b.form, "form"));
  return out;
}

/** 置いている点（at: ポインターの位置。次の点までの線）。 */
export function sketchFeatures(p: Placed, count: number, at: Place | null): Feature[] {
  const out: Feature[] = [];
  const [rear, front] = p.points;
  const line = (a: Place, b: Place) => {
    const f = new Feature(new LineString([fromLonLat(a), fromLonLat(b)]));
    f.setStyle(lines("form"));
    out.push(f);
  };
  if (rear && front) line(rear, front);
  else if (rear && at) line(rear, at);
  p.points.forEach((x, i) => {
    const f = new Feature(new Point(fromLonLat(x)));
    f.setStyle(new Style({
      image: new CircleStyle({ radius: 5, fill: new Fill({ color: COLOR.form }), stroke: new Stroke({ color: "#000", width: 1.5 }) }),
      text: new Text({ text: `${i + 1} ${pointName(i, count)}`, offsetY: -14, font: "600 12px sans-serif", fill: new Fill({ color: "#111827" }), backgroundFill: new Fill({ color: "rgba(255,236,150,0.95)" }), padding: [1, 4, 0, 4] }),
    }));
    out.push(f);
  });
  return out;
}
