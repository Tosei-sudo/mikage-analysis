// 押して選ぶ（データと連動）・つなぎ方・ページの時刻との連動。
import { status } from "../../core/esri";
import { type Selection, labelOf, notWhere, tuplesOf, whereOf } from "../link";
import { type Layout, type LinkMode, type Panel, binOf, LAYER_SEP, MAPS } from "../model";
import { type CrossShow, crossLabel, crossWhere } from "../cross";
import { clockValue } from "../clock-links";
import { layout, editing, results, selections, aoiSet, panelById } from "./core";
import { change } from "./history";
import { relink, setAoi } from "./load";

/** パネルで行を選ぶ（add: Ctrl・Shift で足す・外す。行なしで解除）。 */
export function selectRows(p: Panel, rows: number[], add = false, range = false): void {
  const r = results.peek()[p.id];
  const a = r?.answer;
  const dims = r?.dims ?? [];
  const d = layout.peek().data.find((x) => x.name === p.data);
  if (!a || !d) return;
  if (rows.length && !dims.length) {
    status("この結果では選択不可（データと同じ名前の列なし）", "warn");
    return;
  }
  selectTuples(p, dims, tuplesOf(a.columns, a.rows, rows, dims), add, range);
}

/** 値の組で選ぶ（dims: 答えの列。分けて並べたグラフの 1 つの名前のように、行を見分ける列の一部だけでも）。 */
export function selectTuples(p: Panel, dims: string[], given: Selection["tuples"], add = false, range = false): void {
  const idKey = layout.peek().data.find((x) => x.name === p.data)?.key ?? "";
  const others = selections.peek().filter((x) => x.panel !== p.id);
  // 別の列で選んだものには足せない（選び直す）
  const own = selections.peek().find((x) => x.panel === p.id && x.dims.join("\u0001") === dims.join("\u0001"));
  let tuples = given;
  // もう選んでいるものをもう一度押したら外す。何行かをまとめた棒・行も同じ（範囲・地図の囲みは 1 件のときだけ。何件もなら足す・選び直すだけ）
  if (own) {
    const key = (t: unknown[]) => JSON.stringify(t, (_k, v) => (typeof v === "bigint" ? String(v) : v));
    const had = new Set(own.tuples.map(key));
    const clicked = new Set(tuples.map(key));
    const again = clicked.size > 0 && (clicked.size === 1 || (!range && !MAPS.has(p.kind))) && [...clicked].every((k) => had.has(k));
    if (add) tuples = again ? own.tuples.filter((t) => !clicked.has(key(t))) : [...own.tuples, ...tuples.filter((t) => !had.has(key(t)))];
    else if (!add && again && clicked.size === had.size) tuples = [];
  }
  const sel: Selection | null = tuples.length
    ? { panel: p.id, data: p.data, dims, tuples, where: whereFor(p, dims, tuples), label: wordsFor(p, dims, tuples, idKey, range && !(add && own)) }
    : null;
  selections.value = sel ? [...others, sel] : others;
  relink();
}

/** 行を選び、選択の言葉を label に（動静表・個体のカード: 「しらせ 2026-12-17」。足すときは件数の言葉のまま）。 */
export function selectRowsAs(p: Panel, rows: number[], label: string, add = false): void {
  selectRows(p, rows, add);
  if (add) return;
  const own = selections.peek().find((x) => x.panel === p.id);
  if (own && label) selections.value = selections.peek().map((x) => (x === own ? { ...x, label } : x));
}

/**
 * 部品から行を選ぶ（データの列 column の値 keys。撮像依頼の有効・無効のカード。add: Ctrl で足す・外す。keys なし・同じ 1 つを
 * もう一度で解除）。label は 1 つのときの上の欄の言葉（依頼の名前）。
 */
export function selectKeys(p: Panel, column: string, keys: string[], label = "", add = false): void {
  const own = selections.peek().find((x) => x.panel === p.id);
  const others = selections.peek().filter((x) => x.panel !== p.id);
  const had = own && own.dims.length === 1 && own.dims[0] === column && !own.not ? own.tuples.map((t) => String(t[0])) : [];
  let list = keys;
  if (add && had.length) list = keys.length === 1 && had.includes(keys[0]) ? had.filter((k) => k !== keys[0]) : [...had, ...keys.filter((k) => !had.includes(k))];
  else if (!add && had.length === 1 && keys.length === 1 && had[0] === keys[0]) list = [];
  const tuples = list.map((k) => [k]);
  const sel: Selection | null = tuples.length && p.data && column
    ? { panel: p.id, data: p.data, dims: [column], tuples, where: whereOf([column], tuples), label: list.length === 1 && label && !add ? label : labelOf([column], tuples, column) }
    : null;
  selections.value = sel ? [...others, sel] : others;
  relink();
}

/**
 * パネルの選択をその値にする（同じ値を選び直しても外さない。空なら外す）。`p.data` のデータの `column` で絞る
 * （表示の部品「MIKAGE と連動」: QGIS で選んだもの。パネルのデータでないデータも p に入れて渡す）。
 */
export function selectExactly(p: Panel, column: string, keys: string[], label = ""): void {
  const others = selections.peek().filter((x) => x.panel !== p.id);
  const tuples = [...new Set(keys)].map((k) => [k]);
  const sel: Selection | null = tuples.length && p.data && column
    ? { panel: p.id, data: p.data, dims: [column], tuples, where: whereOf([column], tuples), label: label || labelOf([column], tuples, column) }
    : null;
  selections.value = sel ? [...others, sel] : others;
  relink();
}

/** パネルの今の答えの行を見分ける値の組の、データのまとめ方（日ごと・月ごとのグラフ）。 */
const binsOf = (p: Panel) => { const bin = binOf(p.build); return bin !== "" && p.build!.group ? { [p.build!.group]: bin } : {}; };

/** 選んだ行の値 → データの条件と、選択の言葉（クロス集計表は、ますの段に合わせて）。 */
export const whereFor = (p: Panel, dims: string[], tuples: Selection["tuples"]) => (p.kind === "cross" && p.cross ? crossWhere(p.cross, tuples) : whereOf(dims, tuples, binsOf(p)));
export const wordsFor = (p: Panel, dims: string[], tuples: Selection["tuples"], key: string, range = false) => (p.kind === "cross" && p.cross ? crossLabel(p.cross, tuples) : labelOf(dims, tuples, key, range));

/** 「これを除く」: 押した行の値を除く（もう除いていれば足す）。 */
export function excludeRows(p: Panel, rows: number[]): void {
  const r = results.peek()[p.id];
  const a = r?.answer;
  const dims = r?.dims ?? [];
  const d = layout.peek().data.find((x) => x.name === p.data);
  if (!a || !d || !dims.length || !rows.length) return;
  const own = selections.peek().find((x) => x.panel === p.id);
  const key = (t: unknown[]) => JSON.stringify(t);
  const fresh = tuplesOf(a.columns, a.rows, rows, dims);
  const tuples = own?.not ? [...own.tuples, ...fresh.filter((t) => !own.tuples.some((o) => key(o) === key(t)))] : fresh;
  const sel: Selection = { panel: p.id, data: p.data, dims, tuples, where: notWhere(whereFor(p, dims, tuples)), label: `除外: ${wordsFor(p, dims, tuples, d.key)}`, not: true };
  selections.value = [...selections.peek().filter((x) => x.panel !== p.id), sel];
  relink();
}

/** ほかのパネルの選択への反応を変える（見ているときは保存しない一時の変更）。 */
export function setLink(id: string, link: LinkMode): void {
  const l = layout.peek();
  const [host, layer] = id.split(LAYER_SEP);
  const panels = l.panels.map((p) => (p.id === id ? { ...p, link }
    : layer && p.id === host ? { ...p, layers: (p.layers ?? []).map((x) => (x.id === layer ? { ...x, link } : x)) } : p));
  if (editing.peek()) change({ ...l, panels });
  else layout.value = { ...l, panels };
  relink([id]);
}

/** ページの時刻への連動を付ける・外す（地図に重ねたレイヤーも。見ているときは保存しない一時の変更）。問い直すのは clock-state.ts。 */
export function setClock(id: string, on: boolean): void {
  const l = layout.peek();
  const p = panelById(id);
  if (!p) return;
  const clock = clockValue(p, on);
  const put = <T extends { clock?: boolean }>(x: T): T => { const { clock: _was, ...rest } = x; return (clock === undefined ? rest : { ...rest, clock }) as T; };
  const [host, layer] = id.split(LAYER_SEP);
  const panels = l.panels.map((x) => (x.id === id ? put(x) : layer && x.id === host ? { ...x, layers: (x.layers ?? []).map((y) => (y.id === layer ? put(y) : y)) } : x));
  if (editing.peek()) change({ ...l, panels });
  else layout.value = { ...l, panels };
}

/** 選んだ行の日時へページの時刻を動かすか（column は日時の列。"" は動かさない。見ているときは保存しない一時の変更）。 */
export function setClockFrom(id: string, column: string): void {
  const l = layout.peek();
  const panels = l.panels.map((x) => {
    if (x.id !== id) return x;
    const { clockFrom: _was, ...rest } = x;
    return column ? { ...rest, clockFrom: column } : rest;
  });
  if (editing.peek()) change({ ...l, panels });
  else layout.value = { ...l, panels };
}

/** ページの時刻の欄を出す・出さない（見ているときは保存しない一時の変更）。 */
export function setClockBar(on: boolean): void {
  const { clockBar: _was, ...rest } = layout.peek();
  const next: Layout = on ? { ...rest, clockBar: true } : rest;
  if (editing.peek()) change(next);
  else layout.value = next;
}

/** クロス集計表の見せ方（値・行の % …）を変える（見ているときは保存しない一時の変更）。 */
export function setCrossShow(id: string, show: CrossShow): void {
  const l = layout.peek();
  const next = { ...l, panels: l.panels.map((p) => (p.id === id && p.cross ? { ...p, cross: { ...p.cross, show } } : p)) };
  if (editing.peek()) change(next);
  else layout.value = next;
  relink([id]);
}

/** 選択を外す（panel なしはすべて。地図の範囲の絞り込みも）。 */
export function clearSelection(panel?: string): void {
  if (!panel && aoiSet.peek()) {
    selections.value = [];
    setAoi(null);
    return;
  }
  if (!selections.peek().length) return;
  selections.value = panel ? selections.peek().filter((x) => x.panel !== panel) : [];
  relink();
}
