// データの名前を変えたとき、その名前で指しているところ（パネル・地図のレイヤー・問いの SQL・空間の集計・AI 結果の正解・
// 計算した指標）を新しい名前に。
import { renameTables } from "../sql/text";
import type { Metric } from "./metrics";
import { type MapLayer, type Panel, buildSql, builtPanel } from "./model";

/** 名前を変えたデータ（前 → 後）。 */
export type Renames = ReadonlyMap<string, string>;

/** 「前 → 後」の組（同じ名前・空は除く）。 */
export const renamesOf = (v: Record<string, string>): Renames => new Map(Object.entries(v).filter(([a, b]) => a && b && a !== b));

/** データの名前を表として使う SQL（データのパネル・レイヤーだけ。自分の問いの表は ArcGIS の表）。 */
const textOf = (x: Pick<Panel, "data" | "lang" | "text">, to: Renames) => (x.data && x.lang === "sql" ? renameTables(x.text, to) : x.text);

const layerWith = (l: MapLayer, to: Renames): MapLayer => ({ ...l, data: to.get(l.data) ?? l.data, text: textOf(l, to) });

/** パネル 1 枚を新しい名前に（変わらなければ同じもの）。 */
export function panelWith(p: Panel, to: Renames): Panel {
  const data = to.get(p.data) ?? p.data;
  const near = p.build?.spatial ? to.get(p.build.spatial.records) : undefined;
  const truth = typeof p.view?.opts?.truth === "string" ? to.get(p.view.opts.truth) : undefined;
  const next: Panel = {
    ...p, data,
    ...(near ? { build: { ...p.build!, spatial: { ...p.build!.spatial!, records: near } } } : {}),
    ...(truth ? { view: { ...p.view!, opts: { ...p.view!.opts, truth } } } : {}),
    ...(p.layers ? { layers: p.layers.map((l) => layerWith(l, to)) } : {}),
  };
  // データから作ったパネルは作り直し、書いた SQL は表の名前だけ
  if (!next.build && !next.cross) next.text = textOf(p, to);
  else if (data !== p.data || near) next.text = next.build ? buildSql(p.kind, data, next.build) : builtPanel(next).text;
  return JSON.stringify(next) === JSON.stringify(p) ? p : next;
}

/** 計算した指標を新しい名前に。 */
export const metricWith = (m: Metric, to: Renames): Metric => (m.data && to.has(m.data) ? { ...m, data: to.get(m.data)!, expr: renameTables(m.expr, to) } : m);
