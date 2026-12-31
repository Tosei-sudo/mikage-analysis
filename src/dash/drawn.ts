// 地図のパネルで置いた点・描いた範囲（手元用ダッシュボードの入力の部品が使う。2026-12-19）。
// 入力の部品が「地図で置く」「地図で描く」を押すと、ダッシュボードの地図のパネルが描く道具になる（どの地図でもよい）。
// 描いた形は部品（owner）ごとに 1 つ持ち、部品が読む。保存・取り消しで部品が消す。地図のパネルは、描いた形と
// 部品が見せたい今の形（直す前のイベントの範囲など）を重ねて描く。座標は経度・緯度（WGS 84）。
// 点・範囲の言い方は MIKAGE の「関心地域・地点」と同じ（地点 139.65000, 35.28000・地域（2 か所・頂点 9））。
// 範囲は輪の並び（穴も輪のまま。どれが穴かは入れ子で決まる: MIKAGE と同じ）。「足す」は重なる部分を 1 つにまとめ
// （MIKAGE の「部分を足す」と同じ）、「頂点を直す」は地図で頂点を動かし、「部分を消す」は地図で押した部分を外す
// （共有の関心地域の部品から: 2026-12-19）。
import polygonClipping from "polygon-clipping";
import { signal } from "@preact/signals-react";

export type DrawKind = "point" | "polygon";

/** 描いた形（点は point、範囲は rings: 1 つの輪が 1 か所。輪は閉じない頂点の並び）。 */
export interface Shape {
  kind: DrawKind;
  point?: [number, number];
  rings?: [number, number][][];
}

/**
 * 地図でどうするか: new 新しく描く（置き換える）・add 範囲を足す（今の範囲に足し、重なる部分は 1 つに）・
 * vertices 頂点を直す（ドラッグで動かす・辺をドラッグで足す・ダブルクリックで消す）・remove 部分を消す（押した部分を外す）。
 */
export type DrawHow = "new" | "add" | "vertices" | "remove";

/** 部品が地図に頼んでいる描き方。 */
export interface DrawAsk {
  owner: string;
  kind: DrawKind;
  /** 地図の上の案内に出す部品の名前（「参考情報の場所」など）。 */
  label: string;
  how: DrawHow;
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

/** 地図で置く・描くを頼む（同じ頼みをもう一度押したらやめる。add: 今の範囲に足す）。 */
export function askDraw(owner: string, kind: DrawKind, label: string, add = false): void {
  const how: DrawHow = add ? "add" : "new";
  const now = drawAsk.peek();
  if (now && now.owner === owner && now.kind === kind && now.how === how) {
    drawAsk.value = null;
    return;
  }
  drawAsk.value = { owner, kind, label, how };
}

/** 部品の今の形（描いた形、なければ見せている形）。 */
export const shapeNow = (owner: string): Shape | null => drawnShapes.peek()[owner] ?? shownShapes.peek()[owner] ?? null;

/**
 * 範囲を地図で直すのを頼む（同じ頼みをもう一度押したらやめる）。vertices: 頂点を直す（描いた形がなければ今の形を写して
 * 直す）。remove: 部分を消す（部分が 2 つ以上のときだけ）。直せる範囲がなければ何もしない（false）。
 */
export function askEdit(owner: string, how: "vertices" | "remove", label: string): boolean {
  const now = drawAsk.peek();
  if (now && now.owner === owner && now.how === how) {
    drawAsk.value = null;
    return true;
  }
  const shape = shapeNow(owner);
  if (shape?.kind !== "polygon" || !hasShape(shape)) return false;
  if (how === "remove" && partsOf(shape.rings ?? []).length < 2) return false;
  if (!drawnShapes.peek()[owner]) setDrawn(owner, { kind: "polygon", rings: (shape.rings ?? []).map((r) => r.map((p) => [p[0], p[1]] as [number, number])) });
  drawAsk.value = { owner, kind: "polygon", label, how };
  return true;
}

/** 地図で頂点を直した（頼んだ部品の描いた形にする。頼みはそのまま: 続けて直す）。 */
export function editShape(shape: Shape): void {
  const ask = drawAsk.peek();
  if (!ask || ask.how !== "vertices" || !hasShape(shape)) return;
  setDrawn(ask.owner, shape);
}

/**
 * 地図で押した部分（partsOf の順の番号）を外す（最後の 1 つは外さない: false）。1 つになったら頼みを終える
 * （MIKAGE の「部分を消す」と同じ）。
 */
export function removePart(index: number): boolean {
  const ask = drawAsk.peek();
  if (!ask || ask.how !== "remove") return false;
  const shape = shapeNow(ask.owner);
  const parts = shape?.kind === "polygon" ? partsOf(shape.rings ?? []) : [];
  if (parts.length < 2 || index < 0 || index >= parts.length) return false;
  const left = parts.filter((_p, i) => i !== index);
  setDrawn(ask.owner, { kind: "polygon", rings: left.flat() });
  if (left.length < 2) drawAsk.value = null;
  return true;
}

/** 地図の上の案内（何をすればよいか）。 */
export function askText(ask: Pick<DrawAsk, "kind" | "how">): string {
  if (ask.kind === "point") return "地図をクリックして指定";
  if (ask.how === "add") return "追加する範囲の頂点をクリック、ダブルクリックで終了（重なる部分は 1 つに結合）";
  if (ask.how === "vertices") return "頂点をドラッグで移動・辺をドラッグで追加・ダブルクリックで削除";
  if (ask.how === "remove") return "削除する部分をクリック";
  return "頂点をクリック、ダブルクリックで終了";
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
  const add = ask.how === "add";
  const had = drawnShapes.peek()[ask.owner] ?? (add ? shownShapes.peek()[ask.owner] : undefined);
  const next = add && had?.kind === "polygon" && shape.kind === "polygon" ? { kind: "polygon" as const, rings: joinRings(had.rings ?? [], shape.rings ?? []) } : shape;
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

/** 形を言葉で（MIKAGE の shape_text・parts_text と同じ言い方。範囲は「地域」の代わりに word）。 */
export function shapeText(s: Shape | null | undefined, word = "範囲"): string {
  if (!s || !hasShape(s)) return "形なし";
  if (s.kind === "point") return `地点 ${s.point![0].toFixed(5)}, ${s.point![1].toFixed(5)}`;
  const rings = s.rings!.filter((r) => r.length >= 3);
  const n = rings.reduce((a, r) => a + r.length, 0);
  const parts = partsOf(rings).length;
  const holes = rings.length - parts;
  const bits = [...(parts > 1 ? [`${parts} か所`] : []), `頂点 ${n}`, ...(holes ? [`穴 ${holes}`] : [])];
  return `${word}（${bits.join("・")}）`;
}

// ---- 部分（入れ子の輪）・重なりをまとめる -----------------------------------------------------------------

/** 点が輪の中か（輪の上は問わない: 偶奇で）。 */
function inRing(ring: [number, number][], x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

const ringSize = (r: [number, number][]): number => {
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] + r[i][0]) * (r[j][1] - r[i][1]);
  return Math.abs(a / 2);
};

/**
 * 輪の並び → 部分（外の輪と、その穴の輪）。入れ子の深さが偶数の輪が外、奇数の輪は、それを含むいちばん小さな外の輪の穴
 * （MIKAGE の polygons_of と同じ決め方）。順は外の輪の並びの順。
 */
export function partsOf(rings: [number, number][][]): [number, number][][][] {
  const list = rings.filter((r) => r.length >= 3);
  const holders = list.map((r, i) => list.map((o, j) => (j !== i && inRing(o, r[0][0], r[0][1]) ? j : -1)).filter((j) => j >= 0));
  const outer = holders.map((h) => h.length % 2 === 0);
  const parts = new Map<number, [number, number][][]>();
  list.forEach((r, i) => { if (outer[i]) parts.set(i, [r]); });
  list.forEach((r, i) => {
    if (outer[i]) return;
    const owner = holders[i].filter((j) => outer[j]).sort((a, b) => ringSize(list[a]) - ringSize(list[b]))[0];
    if (owner === undefined) parts.set(i, [r]);
    else parts.get(owner)!.push(r);
  });
  return [...parts.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
}

/** 範囲に範囲を足す（重なる部分は 1 つにまとめる。まとめられない形はそのまま並べる）。 */
export function joinRings(a: [number, number][][], b: [number, number][][]): [number, number][][] {
  const pa = partsOf(a);
  const pb = partsOf(b);
  if (!pa.length) return b;
  if (!pb.length) return a;
  try {
    const joined = polygonClipping.union(pa, pb);
    const out = joined.flatMap((poly) => openRings(poly));
    if (out.length) return out;
  } catch {
    // 自分と交わる線などでまとめられない: 並べるだけ
  }
  return [...a, ...b];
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
