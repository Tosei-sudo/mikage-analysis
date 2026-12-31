// 元の記録を見る・MIKAGE の地図で見る。
import { status } from "../../core/esri";
import * as sql from "../../ui/sql/state";
import * as api from "../api";
import { tuplesOf } from "../link";
import { quoteName } from "../../sql/text";
import { type Panel, MAPS } from "../model";
import { periodLabel } from "../period";
import { item, layout, results, selections, period, records } from "./core";
import { store, periodConds, pickedConds } from "./answers";
import { whereFor, wordsFor } from "./select";

/**
 * データのパネルの元の記録（データの記録 1 件 1 行。期間・ほかのパネルの選択で絞ったうえで、rows の行の値の記録。
 * rows なしはパネルの今の選択、選択もなければパネルの今の答えのもとの記録すべて）。
 */
export function recordsOf(p: Panel, rows?: number[]): { answer: sql.Answer; what: string } | null {
  const d = layout.peek().data.find((x) => x.name === p.data);
  if (!d || !store.has(d.name)) return null;
  const r = results.peek()[p.id];
  const a = r?.answer;
  const dims = r?.dims ?? [];
  const sels = selections.peek();
  const own = sels.find((x) => x.panel === p.id);
  const others = p.link === "filter" ? pickedConds(p, p.id, (n) => periodConds(n)) : () => [];
  let extra = "";
  let what = "";
  if (rows?.length && a && dims.length) {
    const tuples = tuplesOf(a.columns, a.rows, rows, dims);
    extra = whereFor(p, dims, tuples);
    what = wordsFor(p, dims, tuples, d.key);
  } else if (own) {
    extra = own.where;
    what = own.label;
  }
  const conds = (n: string) => [...periodConds(n), ...others(n), ...(n === d.name && extra ? [extra] : [])];
  const t = store.run(`SELECT * FROM ${quoteName(d.name)}`, {}, conds);
  return { answer: { ...t, at: Date.now() }, what };
}

/** 元の記録を見る窓を開く。 */
export function showRecords(p: Panel, rows?: number[]): void {
  try {
    const got = recordsOf(p, rows);
    if (!got) {
      status(`データ「${p.data}」の読み込み待ち`, "warn");
      return;
    }
    const n = got.answer.rows.length.toLocaleString("ja-JP");
    const span = period.peek() && period.peek() !== "all" ? `期間 ${periodLabel(period.peek())}・` : "";
    records.value = { title: `${p.title || "パネル"} の元の記録`, note: `データ「${p.data}」の ${n} 件（${span}${got.what || "パネルの現在の条件"}）`, answer: got.answer, data: p.data };
  } catch (e) {
    status(`元の記録の取得に失敗: ${(e as Error).message}`, "bad", true);
  }
}

/** MIKAGE（QGIS）の地図へ送る形の数・文字の上限（MIKAGE の受け取りの上限より小さく）。 */
const SHOW_MAX = 1000;
const SHOW_CHARS = 3_000_000;

/** パネルの記録（rows なしは、選んでいればその記録、なければすべて）を MIKAGE（QGIS）の地図で見る。 */
export async function showOnMap(p: Panel, rows?: number[]): Promise<void> {
  const r = results.peek()[p.id];
  let a: sql.Answer | null | undefined;
  try {
    if (p.data) a = recordsOf(p, rows ?? (r?.marked?.size && MAPS.has(p.kind) ? [...r.marked] : undefined))?.answer;
    else a = r?.answer && rows?.length ? { ...r.answer, rows: rows.map((i) => r.answer!.rows[i]).filter(Boolean) } : r?.answer;
  } catch (e) {
    status(`記録の取得に失敗: ${(e as Error).message}`, "bad", true);
    return;
  }
  const i = a ? a.columns.findIndex((c) => /^SHAPE$/i.test(c)) : -1;
  if (!a || i < 0) {
    status("位置の列（SHAPE）なし。地図に表示できるのは位置のある記録のみ", "warn");
    return;
  }
  const shapes: string[] = [];
  let chars = 0;
  for (const row of a.rows) {
    const v = row[i];
    if (typeof v !== "string" || !v) continue;
    if (shapes.length >= SHOW_MAX || chars + v.length > SHOW_CHARS) {
      status(`記録が多いため先頭の ${shapes.length.toLocaleString("ja-JP")} 件のみ送信`, "warn");
      break;
    }
    shapes.push(v);
    chars += v.length;
  }
  if (!shapes.length) {
    status("位置のある記録なし", "warn");
    return;
  }
  try {
    const got = await api.showOnMap(p.title || item.peek()?.title || "ダッシュボード", shapes);
    status(got.message || "MIKAGE の地図に表示");
  } catch (e) {
    status((e as Error).message, "bad", true);
  }
}
