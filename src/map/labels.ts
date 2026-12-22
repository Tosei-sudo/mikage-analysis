// 地図のラベル: 記録のそばに出す文字（選んだ列の値か、{列名} の書式）。印の層とは別の 1 枚の層に描く
// （印を薄くしてもラベルは薄くならない。ほかのレイヤーの印の下に隠れない）。
// 点は上・線は線に沿う・線（動き）は個体のいちばん新しい位置だけ・面は中・クイックルックは範囲の上の辺・格子はマスの値。
// 重なるものは間引く（OpenLayers の declutter。選んだ記録が先）。
import type Feature from "ol/Feature";
import type { FeatureLike } from "ol/Feature";
import type Geometry from "ol/geom/Geometry";
import Point from "ol/geom/Point";
import { getCenter } from "ol/extent";
import type VectorImageLayer from "ol/layer/VectorImage";
import { Fill, Stroke, Style, Text } from "ol/style";
import { fill } from "../dash/values";
import { centerOf } from "./build";
import { rgb, withAlpha } from "./colors";
import type { DrawKind, LabelSpec } from "./spec";
import { stillLayer, topmost } from "./still";

/** 文字の色の既定（観測記録の名札と同じく、画面が暗くても黒い文字に白い縁。背景地図は明るいものが多いため）。 */
export const LABEL_COLOR = "#111111";
/** 大きさの既定（px）。 */
export const LABEL_SIZE = 12;
/** 格子のマスの値を差し込む名前（{値}）。 */
export const CELL_VALUE = "値";
/** 1 行の文字数と行数の上限（長い備考で地図を埋めない）。 */
const MAX_CHARS = 40;
const MAX_LINES = 4;

/** 列 1 つの書式と、書式が列 1 つだけのときのその列（ほかは null）。 */
export const labelOfColumn = (column: string): string => `{${column}}`;
export const columnOfLabel = (text: string): string | null => /^\{([^{}]+)\}$/.exec(text.trim())?.[1].trim() ?? null;

/** ID・番号・コードの列（数でも桁区切りを付けない）。 */
const CODE = /(^|_)(ID|OBJECTID|CODE|NO)$|番号|コード/i;

/** 1 行の記録のラベル（書式の \n は改行。結果にない列は空。長い行は「…」）。 */
export function labelText(text: string, columns: string[], row: readonly unknown[], vars: Record<string, string> = {}): string {
  const own: Record<string, string> = { ...vars };
  for (const [, name] of text.matchAll(/\{([^{}]+)\}/g)) {
    const key = name.trim();
    if (key in own) continue;
    const i = columns.indexOf(key);
    const v = row[i];
    if (i < 0) own[key] = "";
    else if (typeof v === "number" && Number.isInteger(v)) own[key] = CODE.test(key) ? String(v) : v.toLocaleString("ja-JP");
  }
  return fill(text.replaceAll("\\n", "\n"), own, columns, row).split("\n").map((l) => l.trim()).filter(Boolean).slice(0, MAX_LINES)
    .map((l) => ([...l].length > MAX_CHARS ? `${[...l].slice(0, MAX_CHARS).join("")}…` : l)).join("\n");
}

/** 格子のマスのラベル（{値} がマスの値）。 */
export const cellText = (text: string, value: number): string =>
  labelText(text, [], [], { [CELL_VALUE]: value.toLocaleString("ja-JP", { maximumFractionDigits: 1 }) });

/** 文字の縁の色（決めた文字の色が明るければ暗く、暗ければ明るく）。 */
export function haloOf(color: string): string {
  const [r, g, b] = rgb(color);
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? "#1d2433" : "#ffffff";
}

export interface LabelLook {
  /** 選んでいる（太く、間引きで先に残す）。 */
  sel: boolean;
  /** ほかの記録を選んでいる（薄く）。 */
  dim: boolean;
}

export interface LabelInput {
  spec: LabelSpec;
  draw: DrawKind;
  features: Feature[];
  /** 形のラベルの文字（"" は出さない）。 */
  text: (f: Feature) => string;
  /** 見た目（null は今は出さない: 件数でまとめた点）。 */
  look: (f: FeatureLike) => LabelLook | null;
  /** 点の印の半径（px。ラベルをその上に置く）。 */
  radius: (f: FeatureLike) => number;
  /** 文字の倍率（描くたびに聞く。パネルの見た目で変わる）。 */
  scale: () => number;
}

interface Item {
  text: string;
  /** 置き方: 点の上・線に沿う・面の中（格子のマスも）・範囲の上の辺。 */
  way: "over" | "line" | "in" | "top";
  /** ラベルを置く点（線に沿うものは undefined = 線そのもの）。 */
  at: Point | undefined;
}

function itemOf(f: Feature, draw: DrawKind, text: string): Item | null {
  const g = f.getGeometry() as Geometry | undefined;
  if (!g || !text) return null;
  const type = g.getType();
  if (draw === "track") return { text, way: "over", at: g as Point };
  if (draw === "quicklook") {
    const e = g.getExtent();
    return { text, way: "top", at: new Point([(e[0] + e[2]) / 2, e[3]]) };
  }
  if (type === "LineString" || type === "MultiLineString") return { text: text.replaceAll("\n", " "), way: "line", at: undefined };
  return { text, way: type === "Point" || type === "MultiPoint" ? "over" : "in", at: new Point(centerOf(g)) };
}

/** 線（動き）でラベルを出す形: 個体のいちばん新しい位置だけ（位置ごとに出すと埋まる。時刻のない位置は古いとみなす）。 */
export function newest(features: Feature[]): Feature[] {
  const last = new Map<unknown, Feature>();
  for (const f of features) {
    if (!f.get("vertex")) continue;
    const had = last.get(f.get("who"));
    if (!had || (f.get("t") ?? -Infinity) >= (had.get("t") ?? -Infinity)) last.set(f.get("who"), f);
  }
  return [...last.values()];
}

/** ラベルの層（出すものがなければ null）。 */
export function labelLayer(input: LabelInput): VectorImageLayer | null {
  const { spec, draw } = input;
  const items = new Map<FeatureLike, Item & { i: number }>();
  const features: Feature[] = [];
  const xy: number[][] = [];
  for (const f of draw === "track" ? newest(input.features) : input.features) {
    const item = itemOf(f, draw, input.text(f));
    if (!item) continue;
    items.set(f, { ...item, i: features.length });
    features.push(f);
    xy.push(item.at?.getCoordinates() ?? getCenter(f.getGeometry()!.getExtent()));
  }
  if (!features.length) return null;
  const size = spec.size ?? LABEL_SIZE;
  // 文字の高さより近いものは重なるので、大きさを測る前に外す（何万件でも軽い）
  const apart = spec.all ? () => true : topmost(xy, () => "ラベル");
  const color = spec.color || LABEL_COLOR;
  const halo = haloOf(color);
  return stillLayer(features, (f, resolution) => {
    const it = items.get(f);
    if (!it) return undefined;
    const look = input.look(f);
    if (!look) return undefined;
    const { sel, dim } = look;
    // 選んだ記録のラベルは、離れた縮尺でも出す
    if (!sel && ((spec.from && resolution > spec.from) || !apart(it.i, resolution * size))) return undefined;
    const alpha = dim ? 0.45 : 1;
    const px = Math.round(size * input.scale() * 10) / 10;
    return new Style({
      geometry: it.at,
      text: new Text({
        text: it.text, font: `${sel ? "bold" : "600"} ${px}px system-ui, sans-serif`,
        placement: it.way === "line" ? "line" : "point", overflow: true,
        textBaseline: it.way === "in" || it.way === "line" ? "middle" : "bottom",
        offsetY: it.way === "over" ? -(input.radius(f) + 3) : it.way === "top" ? -3 : it.way === "line" ? -(px * 0.5 + 5) : 0,
        fill: new Fill({ color: withAlpha(color, alpha) }), stroke: new Stroke({ color: withAlpha(halo, alpha), width: 3 }),
        declutterMode: spec.all ? "none" : "declutter",
      }),
      zIndex: sel ? 10 : 1,
    });
  }, true);
}
