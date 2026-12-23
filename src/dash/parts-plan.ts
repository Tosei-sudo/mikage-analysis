// 可動部のパネルの見せ方「平面図」: 観測記録 1 件の時点の平面図（輪郭と、状態の色・角度の可動部）と、対象物ごとの前後の記録。
// 描き方は MIKAGE の ui/plan_view.py・core/obs/parts.py（Plan.laid_out・bounds、PartDef.tip）と同じ決まり。図は PlanFigure.tsx、
// 画面は PartsPlan.tsx。平面図は分類体系の今の 1 枚だけなので、前の記録も今の形に当てて描く。DOM なし（単体テストが読む）。
import {
  type PartDef, type PartPlan, type PartRec, type PartValue, type PlanBook, TURN, carried, changeText, changed, match, order, planAt, records, valueText,
} from "./obs-parts";

// ---- 平面図の形 ----------------------------------------------------------------------------------------

export type Box = [number, number, number, number];

/** 可動部の占める範囲（回る部品は届く所すべて）。 */
export function boxOf(d: PartDef): Box {
  const [x, y, a, b] = d.at;
  return d.shape === "rect" ? [x, y, x + a, y + b] : [x - a, y - a, x + a, y + a];
}

function outlineBox(outline: PartPlan["outline"]): Box {
  if (!outline.length) return [0, 0, 200, 100];
  const xs = outline.map((c) => c[0]);
  const ys = outline.map((c) => c[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** 置いていない可動部を、輪郭の下に並べた平面図。 */
export function laidOut<P extends PartPlan>(plan: P): P {
  if (plan.defs.every((d) => d.at.length)) return plan;
  const [x0, , x1, bottom] = outlineBox(plan.outline);
  const y1 = Math.max(bottom, ...plan.defs.filter((d) => d.at.length).map((d) => boxOf(d)[3]));
  const [w, h, gap] = [64, 36, 12];
  const perRow = Math.max(1, Math.floor((Math.max(x1 - x0, 4 * (w + gap)) + gap) / (w + gap)));
  let k = 0;
  const defs = plan.defs.map((d) => {
    if (d.at.length) return d;
    const x = x0 + (k % perRow) * (w + gap);
    const y = y1 + 20 + Math.floor(k / perRow) * (h + gap);
    k++;
    return { ...d, at: d.shape === "rect" ? [x, y, w, h] : [x + w / 2, y + h / 2, h / 2] };
  });
  return { ...plan, defs };
}

/** 平面図の範囲（輪郭と、置いた可動部）。 */
export function boundsOf(plan: PartPlan): Box {
  const boxes = plan.defs.filter((d) => d.at.length).map(boxOf);
  if (plan.outline.length) boxes.push(outlineBox(plan.outline));
  if (!boxes.length) return [0, 0, 200, 100];
  return [Math.min(...boxes.map((b) => b[0])), Math.min(...boxes.map((b) => b[1])), Math.max(...boxes.map((b) => b[2])), Math.max(...boxes.map((b) => b[3]))];
}

/** 回る部品の先（角度は前から時計回り。null は記録なし: 置いたときの向き）。 */
export function tipOf(d: PartDef, angle: number | null): [number, number] {
  const a = ((angle ?? d.rest) * Math.PI) / 180;
  return [d.at[0] + d.at[2] * Math.cos(a), d.at[1] + d.at[2] * Math.sin(a)];
}

/** 図の大きさに収める倍率とずらし（画面の x = ox + k × x）。top は「◀ 船尾　船首 ▶」の行。 */
export function fitTo(b: Box, w: number, h: number, margin: number, top = 0): { k: number; ox: number; oy: number } {
  const bw = Math.max(1, b[2] - b[0]);
  const bh = Math.max(1, b[3] - b[1]);
  const k = Math.max(0.05, Math.min((w - 2 * margin) / bw, (h - top - 2 * margin) / bh));
  return { k, ox: (w - k * bw) / 2 - k * b[0], oy: top + (h - top - k * bh) / 2 - k * b[1] };
}

// ---- 図の文字 ------------------------------------------------------------------------------------------

/** 文字の幅の見当（全角は 1 文字分、半角は 0.6）。 */
export const textWidth = (s: string, px: number) => [...s].reduce((n, c) => n + (/[\u0020-\u007e\u00b0\uff61-\uff9f]/.test(c) ? 0.6 : 1), 0) * px;

/** 可動部の名前と、記録が言っていること（目印は名前だけ）。 */
export const labelOf = (d: PartDef, v: PartValue | undefined): string[] => (records(d) ? [d.name, (v && valueText(v, d)) || "記録なし"] : [d.name]);

/** 部品の中に入る文字: 名前と状態 → 名前 → 短い名前（「ハッチ 3」は 3）→ なし（色が状態を言う）。 */
export function fitLabel(d: PartDef, v: PartValue | undefined, w: number, h: number, px: number): string[] {
  const lines = labelOf(d, v);
  const short = /(\d+)\s*$/.exec(d.name)?.[1] ?? [...d.name][0];
  for (const x of [lines, lines.slice(0, 1), [short]]) {
    if (Math.max(...x.map((s) => textWidth(s, px))) + 4 <= w && x.length * px * 1.25 <= h + 2) return x;
  }
  return [];
}

const overlap = (a: Box, b: Box) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));

/**
 * 回る部品の名前の場所（px の枠）: 先のまわりの、ほかの部品・腕・「!」といちばん重ならない所（同じなら腕の反対側の下・上から）。
 * w・h は文字の枠、size は図の大きさ、top より上には置かない。
 */
export function armLabelBox(from: [number, number], tip: [number, number], w: number, h: number, size: { w: number; h: number }, top: number, busy: Box[]): Box {
  const right = tip[0] >= from[0];
  const below = tip[1] >= from[1];
  const arm: Box[] = Array.from({ length: 9 }, (_, i) => [from[0] + ((tip[0] - from[0]) * i) / 8, from[1] + ((tip[1] - from[1]) * i) / 8]).map(([x, y]) => [x - 5, y - 5, x + 5, y + 5]);
  const spots: Box[] = [];
  for (const dy of below ? [4, -4 - h, -h / 2] : [-4 - h, 4, -h / 2]) {
    for (const dx of right ? [8, -8 - w] : [-8 - w, 8]) {
      const x = Math.max(2, Math.min(size.w - w - 2, tip[0] + dx));
      const y = Math.max(top, Math.min(size.h - h - 2, tip[1] + dy));
      spots.push([x, y, x + w, y + h]);
    }
  }
  const cost = spots.map((s) => [...busy, ...arm].reduce((n, b) => n + overlap(s, b), 0));
  return spots[cost.indexOf(Math.min(...cost))];
}

/** 明るい色か（上の文字を濃くする）。 */
export function isLight(color: string): boolean {
  const n = parseInt(color.slice(1), 16);
  return 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255) > 170;
}

// ---- 対象物ごとの記録 ----------------------------------------------------------------------------------

/** 記録（id は記録 ID。"" は選べない。key は見分ける鍵）。 */
export interface PlanRec extends PartRec {
  id: string;
  key: string;
}
/** 記録 1 件の時点。 */
export interface PlanStep {
  rec: PlanRec;
  plan: PartPlan;
  /** 可動部 ID → この記録の値。 */
  values: Map<string, PartValue>;
  /** 可動部 ID → この記録より前に最後に言った値と、その日時。 */
  before: Map<string, { value: PartValue; t: number }>;
  /** 可動部 ID → 前からどう変わったか（閉→開）。 */
  changes: Map<string, string>;
  /** 前の記録の日時（null は前の記録なし）。 */
  prev: number | null;
  /** 記録にあって、今の平面図にない可動部。 */
  gone: PartValue[];
}

/** 対象物 → 記録の順の時点（end より後の記録は除く。平面図のない分類の記録も除く）。変わったかは partChanges と同じ決まり。 */
export function stepsByThing(book: PlanBook, recs: PlanRec[], end: number | null = null, turn = TURN): Map<string, PlanStep[]> {
  const out = new Map<string, PlanStep[]>();
  const was = new Map<string, Map<string, { value: PartValue; t: number }>>();
  const plans = new Map<string, PartPlan | null>();
  for (const rec of recs.filter((o) => end === null || o.t <= end).sort(order)) {
    if (!plans.has(rec.kind)) {
      const found = planAt(book, rec.kind);
      plans.set(rec.kind, found && laidOut(found));
    }
    const plan = plans.get(rec.kind);
    if (!plan) continue;
    const values = match(rec.values, plan.defs.filter(records));
    const before: PlanStep["before"] = new Map((rec.object && was.get(rec.object)) || []);
    const changes = new Map<string, string>();
    const after = new Map(before);
    for (const [id, v] of values) {
      const b = before.get(id)?.value;
      if (b && changed(v, b, turn)) changes.set(id, changeText(b, v, turn));
      after.set(id, { value: carried(v, b), t: rec.t });
    }
    if (rec.object) was.set(rec.object, after);
    const used = new Set(values.values());
    const steps = out.get(rec.thing) ?? [];
    steps.push({ rec, plan, values, before, changes, prev: steps.at(-1)?.rec.t ?? null, gone: rec.values.filter((v) => !used.has(v)) });
    out.set(rec.thing, steps);
  }
  return out;
}

/** 見ているもの: 対象物と記録の鍵（thing "" はすべての対象物、key "" は最後の記録）。 */
export interface PlanPick {
  thing: string;
  key: string;
}
/** 並べる対象物（期間の中の、絞り込みに合う最後の記録）。 */
export interface PlanThing {
  thing: string;
  name: string;
  last: PlanStep;
}

/** 対象物の一覧（名前の順）。focus はほかのパネルで絞った記録の鍵（null は絞り込みなし）。絞った記録が期間の外だけなら、期間の外も。 */
export function thingsIn(all: Map<string, PlanStep[]>, start: number | null, focus: Set<string> | null): PlanThing[] {
  const list = (from: number | null) => {
    const out: PlanThing[] = [];
    for (const [thing, steps] of all) {
      const last = steps.findLast((s) => (from === null || s.rec.t >= from) && (!focus || focus.has(s.rec.key)));
      if (last) out.push({ thing, name: last.rec.name || last.rec.object || "（名前なし）", last });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name, "ja", { numeric: true }) || (a.thing < b.thing ? -1 : 1));
  };
  const inside = list(start);
  return inside.length || !focus ? inside : list(null);
}

/** 1 つの対象物を見ているときの、前後の記録（期間の中と、今見ている記録）と今の位置。すべての対象物を並べるときは null。 */
export function shownOf(all: Map<string, PlanStep[]>, things: PlanThing[], start: number | null, pick: PlanPick | null): { steps: PlanStep[]; at: number } | null {
  const thing = pick ? pick.thing : things.length === 1 ? things[0].thing : "";
  const own = all.get(thing);
  if (!thing || !own?.length) return null;
  const last = things.find((x) => x.thing === thing)?.last;
  const now = own.find((s) => s.rec.key === pick?.key) ?? last ?? own[own.length - 1];
  const steps = own.filter((s) => s === now || start === null || s.rec.t >= start);
  return { steps, at: steps.indexOf(now) };
}

/** ほかのパネルの絞り込みが変わったとき: 見ている記録が合えばそのまま、対象物が合えばその最後の記録、合わなければ選び直す（null）。 */
export function followed(pick: PlanPick | null, all: Map<string, PlanStep[]>, focus: Set<string> | null): PlanPick | null {
  if (!pick?.thing) return null;
  if (!focus || focus.has(pick.key)) return pick;
  return all.get(pick.thing)?.some((s) => focus.has(s.rec.key)) ? { thing: pick.thing, key: "" } : null;
}

/** 同じ絞り込みか。 */
export const sameKeys = (a: Set<string> | null, b: Set<string> | null) => a === b || (a !== null && b !== null && a.size === b.size && [...a].every((k) => b.has(k)));
