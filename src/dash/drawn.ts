// 地図のパネルで置いた点・描いた範囲（手元用ダッシュボードの入力の部品が使う。2026-12-19）。
// 入力の部品が「地図で置く」「地図で描く」を押すと、ダッシュボードの地図のパネルが描く道具になる（どの地図でもよい）。
// 描いた形は部品（owner）ごとに 1 つ持ち、部品が読む。保存・取り消しで部品が消す。地図のパネルは、描いた形と
// 部品が見せたい今の形（直す前のイベントの範囲など）を重ねて描く。座標は経度・緯度（WGS 84）。
// 点・範囲の言い方は MIKAGE の「関心地域・地点」と同じ（地点 139.65000, 35.28000・地域（2 か所・頂点 9））。
import { signal } from "@preact/signals-react";

export type DrawKind = "point" | "polygon";

/** 描いた形（点は point、範囲は rings: 1 つの輪が 1 か所。輪は閉じない頂点の並び）。 */
export interface Shape {
  kind: DrawKind;
  point?: [number, number];
  rings?: [number, number][][];
}

/** 部品が地図に頼んでいる描き方。add: 範囲を足す（今の範囲に 1 か所足す）。 */
export interface DrawAsk {
  owner: string;
  kind: DrawKind;
  /** 地図の上の案内に出す部品の名前（「参考情報の場所」など）。 */
  label: string;
  add?: boolean;
}

/** 今の頼み（null: 描いていない）。 */
export const drawAsk = signal<DrawAsk | null>(null);
/** 部品ごとの描いた形。 */
export const drawnShapes = signal<Record<string, Shape>>({});
/** 部品ごとの見せるだけの形（今の値。描いた形があればそちらを出す）。 */
export const shownShapes = signal<Record<string, Shape>>({});

/** 「地図で見る」: 増えたら地図のパネルが描いた形・今の形へ寄せる。 */
export const focusShapes = signal(0);
export const focusOnMap = (): void => { focusShapes.value += 1; };

/** 地図で置く・描くを頼む（同じ頼みをもう一度押したらやめる）。 */
export function askDraw(owner: string, kind: DrawKind, label: string, add = false): void {
  const now = drawAsk.peek();
  if (now && now.owner === owner && now.kind === kind && Boolean(now.add) === add) {
    drawAsk.value = null;
    return;
  }
  drawAsk.value = { owner, kind, label, add };
}

/** 描くのをやめる（Esc。部品を閉じたとき）。owner を渡せばその部品の頼みだけ。 */
export function stopDraw(owner?: string): void {
  const now = drawAsk.peek();
  if (now && (!owner || now.owner === owner)) drawAsk.value = null;
}

/** 地図で描き終えた（頼んだ部品の形にする。足すときは今の範囲に足す）。 */
export function finishDraw(shape: Shape): void {
  const ask = drawAsk.peek();
  if (!ask) return;
  drawAsk.value = null;
  const had = drawnShapes.peek()[ask.owner] ?? (ask.add ? shownShapes.peek()[ask.owner] : undefined);
  const next = ask.add && had?.kind === "polygon" && shape.kind === "polygon" ? { kind: "polygon" as const, rings: [...(had.rings ?? []), ...(shape.rings ?? [])] } : shape;
  setDrawn(ask.owner, next);
}

/** 部品の描いた形を置く・消す（null）。 */
export function setDrawn(owner: string, shape: Shape | null): void {
  const next = { ...drawnShapes.peek() };
  if (shape && hasShape(shape)) next[owner] = shape;
  else delete next[owner];
  drawnShapes.value = next;
}

/** 部品の今の形を見せる・消す（null）。 */
export function showShape(owner: string, shape: Shape | null): void {
  const had = shownShapes.peek()[owner];
  if (!shape && !had) return;
  if (shape && had && JSON.stringify(shape) === JSON.stringify(had)) return;
  const next = { ...shownShapes.peek() };
  if (shape && hasShape(shape)) next[owner] = shape;
  else delete next[owner];
  shownShapes.value = next;
}

/** 部品の描いた形（なければ null）。 */
export const drawnOf = (owner: string): Shape | null => drawnShapes.value[owner] ?? null;

/** 部品を閉じた: 頼み・描いた形・見せる形を消す。 */
export function forget(owner: string): void {
  stopDraw(owner);
  setDrawn(owner, null);
  showShape(owner, null);
}

/** 形があるか（点は 2 つの数、範囲は頂点 3 つ以上の輪が 1 つ以上）。 */
export function hasShape(s: Shape | null | undefined): boolean {
  if (!s) return false;
  if (s.kind === "point") return Boolean(s.point && s.point.every((v) => Number.isFinite(v)));
  return Boolean(s.rings?.some((r) => r.length >= 3));
}

/** 形を言葉で（MIKAGE の shape_text と同じ言い方。範囲は「地域」の代わりに word）。 */
export function shapeText(s: Shape | null | undefined, word = "範囲"): string {
  if (!s || !hasShape(s)) return "形なし";
  if (s.kind === "point") return `地点 ${s.point![0].toFixed(5)}, ${s.point![1].toFixed(5)}`;
  const rings = s.rings!.filter((r) => r.length >= 3);
  const n = rings.reduce((a, r) => a + r.length, 0);
  return rings.length > 1 ? `${word}（${rings.length} か所・頂点 ${n}）` : `${word}（頂点 ${n}）`;
}

/** 閉じた輪（最初の頂点を最後にもう一度。Esri・GeoJSON の形）。 */
export const closedRings = (s: Shape): [number, number][][] =>
  (s.rings ?? []).filter((r) => r.length >= 3).map((r) => (r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1] ? r : [...r, r[0]]));

/** 閉じた輪から（終わりの重なりを外す。MIKAGE から読んだ形を描いた形に）。 */
export function openRings(rings: unknown): [number, number][][] {
  if (!Array.isArray(rings)) return [];
  const out: [number, number][][] = [];
  for (const r of rings) {
    if (!Array.isArray(r)) continue;
    const pts = r.filter((p): p is [number, number] => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1])).map((p) => [Number(p[0]), Number(p[1])] as [number, number]);
    if (pts.length > 1 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1]) pts.pop();
    if (pts.length >= 3) out.push(pts);
  }
  return out;
}

// Esc で描くのをやめる（ダッシュボードの Esc は選択をすべて外すので、描いている間はその前に受けて止める。窓・メニューが開いていれば窓のもの）
if (typeof window !== "undefined") {
  window.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !drawAsk.peek() || document.querySelector("[role=dialog],[role=menu],[role=listbox]")) return;
    drawAsk.value = null;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);
}
