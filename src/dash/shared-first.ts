// はじめの共通の指標（撮像率・判読済みの割合・可の割合・平均の可視率・合格の割合）と、その元のデータ。DOM なし（単体テストが読む）。
// 表と列の名前は設定ファイルから。テンプレートも、この定義で作る: 登録してあれば共通の指標の控えとして（adoptShared）、なければ同じ式を
// そのダッシュボードだけの指標として。ID は決めてある（登録したあとで中身を変えても、テンプレートが同じ指標だと分かるように）。
import { quoteName } from "../sql/text";
import type { DataDef } from "./model";
import type { Metric } from "./metrics";
import type { SharedItem } from "./shared";
import type { Resolver } from "./templates";

const q = quoteName;
const HISTORY = "TBL_REQUEST_HISTORY";
const IMG = "TBL_IMAGE_CATALOG";
const DONE = "TBL_IMAGE_DONE";
const REVIEW = "TBL_IMAGE_REVIEW";
const TRAINING = "TBL_TRAINING_RESULT";

export type FirstData = "requests" | "images" | "reviews" | "training";
export type FirstMetric = "captured" | "done" | "good" | "visible" | "passed";

/** 撮像の結果が出た依頼に占める撮像済み（%）。結果がまだなければ空（0% にしない）。MIKAGE の「照合…」の撮像率と同じ数え方。 */
const share = (hit: string, of: string) => `SUM(CASE WHEN ${hit} THEN 1 ELSE 0 END) * 100.0 / NULLIF(${of}, 0)`;

const DATA: Record<FirstData, { id: string; name: string; note: string; needs: string[]; make: (r: Resolver) => Pick<DataDef, "text" | "key" | "time"> }> = {
  requests: {
    id: "DM-000000D1", name: "採用した依頼", note: "撮像依頼の出力履歴のうち、結果が「採用」のもの（1 件 1 行）。期間は対象日", needs: [HISTORY],
    make: (r) => ({ text: `SELECT * FROM ${r.table(HISTORY)} WHERE ${q(r.col(HISTORY, "result"))} = '採用'`, key: "OBJECTID", time: r.col(HISTORY, "targetDate") }),
  },
  images: {
    id: "DM-000000D2", name: "画像と判読済み", note: "画像カタログの画像（1 枚 1 行）に、判読済み（だれかが判読済みにした）なら 1、まだなら 0 の列「判読済み」を付けたもの。期間は撮像日時", needs: [IMG, DONE],
    make: (r) => {
      const id = q(r.col(IMG, "id"));
      const own = ["OBJECTID", ...["id", "acquired", "sensor"].filter((x) => r.hasCol(IMG, x)).map((x) => r.col(IMG, x)), "SHAPE"].map((c) => `i.${q(c)}`);
      return {
        text: `SELECT ${own.join(", ")},\n  CASE WHEN i.${id} IN (SELECT ${q(r.col(DONE, "imageId"))} FROM ${r.table(DONE)}) THEN 1 ELSE 0 END AS "判読済み"\nFROM ${r.table(IMG)} i`,
        key: r.col(IMG, "id"), time: r.col(IMG, "acquired"),
      };
    },
  },
  reviews: {
    id: "DM-000000D3", name: "画像の評価", note: "画像の評価の記録（画像と地名ごとに 1 行）。期間は撮像日時", needs: [REVIEW],
    make: (r) => ({ text: `SELECT * FROM ${r.table(REVIEW)}`, key: r.hasCol(REVIEW, "id") ? r.col(REVIEW, "id") : "OBJECTID", time: r.col(REVIEW, "imageTime") }),
  },
  training: {
    id: "DM-000000D4", name: "練習の結果", note: "判読の練習の結果（1 回 1 行）。期間は終えた日時", needs: [TRAINING],
    make: (r) => ({ text: `SELECT * FROM ${r.table(TRAINING)}`, key: "OBJECTID", time: r.col(TRAINING, "FINISHED") }),
  },
};

const METRICS: Record<FirstMetric, { id: string; name: string; data: FirstData; digits: number; note: string; needs?: [string, string]; expr: (r: Resolver) => string }> = {
  captured: {
    id: "DM-00000001", name: "撮像率", data: "requests", digits: 1,
    note: "採用した依頼のうち、撮像の結果（撮像済み・未撮像）が出たものに占める撮像済み。結果待ちは数えない。結果がまだなければ空",
    expr: (r) => { const c = q(r.col(HISTORY, "captured")); return share(`${c} = '撮像済み'`, `SUM(CASE WHEN ${c} IN ('撮像済み', '未撮像') THEN 1 ELSE 0 END)`); },
  },
  done: {
    id: "DM-00000002", name: "判読済みの割合", data: "images", digits: 0, note: "画像のうち、だれかが判読済みにしたもの", expr: () => share(`"判読済み" = 1`, "COUNT(*)"),
  },
  good: {
    id: "DM-00000003", name: "可の割合", data: "reviews", digits: 0, note: "画像の評価のうち「可」（一部・不可は含めない）", expr: (r) => share(`${q(r.col(REVIEW, "rating"))} = '可'`, "COUNT(*)"),
  },
  visible: {
    id: "DM-00000004", name: "平均の可視率", data: "reviews", digits: 0, note: "画像の評価の可視率の平均（可視率の入力がない評価は除く）", needs: [REVIEW, "visible"], expr: (r) => `AVG(${q(r.col(REVIEW, "visible"))})`,
  },
  passed: {
    id: "DM-00000005", name: "合格の割合", data: "training", digits: 0, note: "判読の練習のうち合格したもの（回数で）", expr: (r) => share(`${q(r.col(TRAINING, "PASSED"))} IN (1, '1', 'はい', '合格')`, "COUNT(*)"),
  },
};

/** テンプレートのデータ（name はそのダッシュボードでの名前）。 */
export const firstData = (r: Resolver, which: FirstData, name = DATA[which].name): DataDef => ({ name, lang: "sql", ...DATA[which].make(r) });

/** テンプレートの指標（data はそのダッシュボードでのデータの名前）。 */
export const firstMetric = (r: Resolver, which: FirstMetric, data: string = DATA[METRICS[which].data].name): Metric => {
  const m = METRICS[which];
  return { name: m.name, data, expr: m.expr(r), unit: "%", digits: m.digits, note: m.note };
};
export const firstName = (which: FirstMetric): string => METRICS[which].name;

/** テンプレートで作ったものの、登録してある指標を共通のものに（データも、その定義に）。ID が同じか、名前が同じもの。 */
export function adoptShared<T extends { data: DataDef[]; metrics?: Metric[] }>(made: T, items: SharedItem[]): T {
  if (!made.metrics?.length) return made;
  let data = made.data;
  const metrics = made.metrics.map((m) => {
    const id = Object.values(METRICS).find((x) => x.name === m.name)?.id;
    const live = items.filter((x) => x.kind === "metric" && !x.retired);
    const x = live.find((y) => y.id === id) ?? live.find((y) => y.name === m.name);
    const s = x && items.find((y) => y.id === x.source && y.kind === "data");
    if (!x || !s || x.name !== m.name) return m;
    data = data.map((d) => (d.name !== m.data ? d : { ...d, text: s.text, key: s.key, time: s.time || undefined, shared: { id: s.id, revision: s.revision } }));
    return { ...m, expr: x.text, unit: x.unit, digits: x.digits, note: x.note, shared: { id: x.id, revision: x.revision } };
  });
  return { ...made, data, metrics };
}

/** まだ登録していない、はじめの指標と元のデータ（設定ファイルにある表の分だけ。データが先）。 */
export function firstItems(r: Resolver, items: SharedItem[]): (Omit<SharedItem, "id" | "revision" | "user" | "at" | "changed"> & { newId: string })[] {
  const had = (kind: SharedItem["kind"], id: string, name: string) => items.find((x) => x.kind === kind && (x.id === id || x.name === name));
  const todo = Object.values(METRICS).filter((m) => DATA[m.data].needs.every((t) => r.has(t)) && (!m.needs || r.hasCol(...m.needs)) && !had("metric", m.id, m.name));
  const base = { digits: null, unit: "", retired: false, reason: "はじめの指標" };
  const data = [...new Set(todo.map((m) => m.data))].map((k) => DATA[k]).filter((d) => !had("data", d.id, d.name)).map((d) => {
    const { text, key, time } = d.make(r);
    return { ...base, newId: d.id, kind: "data" as const, name: d.name, source: "", text, key, time: time ?? "", note: d.note };
  });
  return [...data, ...todo.map((m) => ({
    ...base, newId: m.id, kind: "metric" as const, name: m.name, source: had("data", DATA[m.data].id, DATA[m.data].name)?.id ?? DATA[m.data].id, text: m.expr(r), key: "", time: "", unit: "%", digits: m.digits, note: m.note,
  }))];
}
