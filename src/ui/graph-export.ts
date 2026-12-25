// ネットワーク図の保存: PNG（凡例つき）・PowerPoint（点と線を図形で）・点と線の一覧（CSV）。
import { S, graphUsed } from "../core/data.js";
import { levelOf } from "../core/classification";
import { KINDS, KIND_ORDER } from "../core/schema.js";
import { status } from "../core/esri.js";
import * as graph from "../graph/graph.js";
import { kindNow } from "../icons/picker";
import { glyphPng, loadImages, type IconSpec } from "../icons/icons";
import { pptxMaker } from "../export/parts";
import type { Scene, SceneLegend } from "../export/pptx";
import { hex, opaque } from "../map/colors";
import { drawCorners, sourceNote } from "../export/figure";
import { csvText } from "../sql/csv";
import { fileStamp, saveBlob, saveCanvas, saveCsv, type Source } from "../export/save";

const KIND = KINDS as Record<string, { label: string }>;
// graph.js は型のない JS: 使う分だけ型を付ける
const C = () => graph.C as unknown as { surface: string; edge: string };
const size = () => ({ W: graph.W as number, H: graph.H as number });
// 使うときに取る（graph.js とは互いに読み合うので、読み込みの時点ではまだないことがある）
const draw = (g: CanvasRenderingContext2D, w: number, h: number, dpr: number, forExport: boolean, scene?: unknown) =>
  (graph.draw as (...a: unknown[]) => void)(g, w, h, dpr, forExport, scene);
const colorOf = (kind: string) => (graph.colorOf as (kind: string) => string)(kind);
const edgeText = (e: unknown) => (graph.edgeText as (e: unknown) => string)(e);
interface ViewNode { id: string; kind: string; label: string; sub?: string; deg: number; count: number; stub?: boolean; missing?: boolean; merged?: string[]; group?: unknown; kindNode?: boolean; node?: { key: string } }
interface ViewEdge { a: string; b: string; labels: Map<string, number>; n: number }
const view = () => S.view as { nodes: ViewNode[]; edges: ViewEdge[]; byId: Map<string, ViewNode>; kinds: boolean } | null;
const empty = () => {
  const v = view();
  if (v && v.nodes.length) return false;
  status("図が空。先にデータを取得", "warn");
  return true;
};
/** 図の出どころ（図に読んだ表）。 */
const source = (count?: number): Source => ({ what: "web-graph", used: graphUsed(), count });
const kindsInView = (): string[] => KIND_ORDER.filter((k: string) => view()!.nodes.some((n) => n.kind === k));
const imagesInView = () => kindsInView().map((k) => kindNow(k).image).filter((s): s is string => Boolean(s));

function canvasOf(w: number, h: number, scale: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = Math.round(w * scale);
  c.height = Math.round(h * scale);
  return c;
}

/** PNG（2 倍の細かさ、凡例と題を下に）。 */
export async function graphPng(): Promise<void> {
  if (empty()) return;
  await loadImages(imagesInView());
  const { W, H } = size();
  const c = canvasOf(W, H, 2);
  const g = c.getContext("2d")!;
  draw(g, W, H, 2, true);
  g.setTransform(2, 0, 0, 2, 0, 0);
  drawCorners(g, levelOf(graphUsed()), W, H);
  await saveCanvas(`データのつながり_${fileStamp()}.png`, c, source());
}

/** PowerPoint: 見えている点・線・名前を図形で（多すぎるときは画像）。 */
export async function graphPptx(): Promise<void> {
  if (empty()) return;
  const { PPTX_TYPE, pptxBytes, sceneDeck } = await pptxMaker();
  await loadImages(imagesInView());
  const { W, H } = size();
  const scene: Scene & { edgeColor: string } = { w: W, h: H, background: C().surface, nodes: [], edges: [], texts: [], legend: [], edgeColor: opaque(C().edge, C().surface) };
  draw(canvasOf(W, H, 1).getContext("2d")!, W, H, 1, false, scene);
  const pic = canvasOf(W, H, 2);
  draw(pic.getContext("2d")!, W, H, 2, true);
  const glyphs = new Map<string, string>();
  const glyph = (id: string, color: string) => {
    const key = `${id}|${color}`;
    if (!glyphs.has(key)) glyphs.set(key, glyphPng(id, color));
    return glyphs.get(key)!;
  };
  const paint = (icon: IconSpec, color: string, hollow = false) => (icon.image ? { imagePng: icon.image } : icon.glyph ? { glyphPng: glyph(icon.glyph, hollow ? `#${hex(color)}` : "#ffffff") } : {});
  for (const n of scene.nodes) if (n.r >= 5 || n.icon.image) Object.assign(n, paint(n.icon, n.color, n.hollow));
  scene.legend = kindsInView().map((k): SceneLegend => ({ label: KIND[k].label, icon: kindNow(k), color: colorOf(k), ...paint(kindNow(k), colorOf(k)) }));
  const v = view()!;
  const { pptx, shapes } = sceneDeck(scene, {
    title: "データのつながり",
    subtitle: `点 ${v.nodes.length.toLocaleString("ja-JP")}・線 ${v.edges.length.toLocaleString("ja-JP")}${v.kinds ? "（種類ごとに集約した図）" : ""}`,
    note: sourceNote(S.fileName),
    level: levelOf(graphUsed()),
  }, { png: pic.toDataURL("image/png"), w: W, h: H });
  saveBlob(`データのつながり_${fileStamp()}.pptx`, new Blob([await pptxBytes(pptx) as BlobPart], { type: PPTX_TYPE }), source());
  status(shapes ? "PowerPoint で保存（点・線・名前は図形）" : "点が多いため、図を画像で PowerPoint に保存");
}

const stateOf = (v: ViewNode) => (v.kindNode ? "種類の集約" : v.group ? "集約した点" : v.stub ? (v.missing ? "表にない ID" : "ID のみ") : "");

/** 図に出ている点の一覧。 */
export function nodesCsv(): void {
  if (empty()) return;
  const v = view()!;
  const rows = v.nodes.map((n) => [n.id, KIND[n.kind].label, n.label, n.sub ?? "", n.node?.key ?? "", n.deg, n.kindNode || n.group ? n.count : 1 + (n.merged?.length ?? 0), stateOf(n)]);
  saveCsv(`データのつながり_点_${fileStamp()}.csv`, csvText(["点の ID", "種類", "名前", "補足", "キー", "線の数", "件数", "状態"], rows), source(rows.length));
}

/** 図に出ている線の一覧（Excel・Gephi で読める元・先の形）。 */
export function edgesCsv(): void {
  if (empty()) return;
  const v = view()!;
  const name = (id: string) => v.byId.get(id)?.label ?? id;
  const rows = v.edges.map((e) => [e.a, name(e.a), e.b, name(e.b), [...e.labels.keys()].join("・") || edgeText(e), e.n]);
  saveCsv(`データのつながり_線_${fileStamp()}.csv`, csvText(["元の ID", "元の名前", "先の ID", "先の名前", "関係", "件数"], rows), source(rows.length));
}
