// 「データから提案」: データの列の形（日時・少ない種類の文字・数・位置）から、作れるパネルの候補を出す（SQL なしで作る）。
// DOM なし（単体テストが読む）。
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import type { BuildSpec, Dock, PanelKind, SelectorSpec, TimeBin } from "./model";
import { newSelector } from "./model";

export interface Suggestion {
  key: string;
  title: string;
  /** 何を見せるか（候補の下の小さな文字）。 */
  why: string;
  kind: PanelKind | "period";
  build?: BuildSpec;
  chartKind?: "bar" | "line" | "pie";
  selector?: SelectorSpec;
  dock?: Dock;
  /** はじめから選んでおく。 */
  on: boolean;
}

/** 文字の種類がこの数までの列を「種類」として集計する。 */
const MAX_KINDS = 30;
const TIME_TEXT = /^\d{4}-\d{2}-\d{2}([ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?)?$/;
const ID_LIKE = /^(OBJECTID|GLOBALID|FID|ID)$|_ID$|ID$/i;
const DAY_MS = 86_400_000;

interface Stat {
  name: string;
  values: number;
  kinds: number;
  numeric: boolean;
  time: boolean;
  /** 文字の長さの平均。 */
  length: number;
  min: string;
  max: string;
}

function statsOf(columns: string[], rows: SqlValue[][]): Stat[] {
  return columns.map((name, i) => {
    const seen = new Set<string>();
    let values = 0, numeric = true, time = true, length = 0, min = "", max = "";
    for (const r of rows) {
      const v = r[i];
      if (v === null || v === undefined || v === "") continue;
      values++;
      const t = String(v);
      if (seen.size <= MAX_KINDS) seen.add(t);
      if (typeof v !== "number" && typeof v !== "bigint") numeric = false;
      if (typeof v !== "string" || !TIME_TEXT.test(v)) time = false;
      else {
        if (!min || v < min) min = v;
        if (!max || v > max) max = v;
      }
      length += t.length;
    }
    return { name, values, kinds: seen.size, numeric: numeric && values > 0, time: time && values > 0, length: values ? length / values : 0, min, max };
  });
}

const build = (patch: Partial<BuildSpec>): BuildSpec => ({ group: "", time: "", measure: "count", of: "", split: "", ...patch });

/** データ data（列・行の見本・ID の列・期間の列）から、パネルの候補。 */
export function suggestPanels(data: string, columns: string[], rows: SqlValue[][], key = "", timeColumn = ""): Suggestion[] {
  const stats = statsOf(columns, rows);
  const out: Suggestion[] = [{ key: "count", title: "件数", why: "記録の数（他のパネルの選択に連動）", kind: "number", build: build({}), on: true }];
  const time = stats.find((s) => s.name === timeColumn && s.time) ?? stats.find((s) => s.time);
  if (time) {
    const span = Date.parse(time.max.slice(0, 10)) - Date.parse(time.min.slice(0, 10));
    const bin: TimeBin = Number.isFinite(span) && span > 120 * DAY_MS ? "month" : "day";
    out.push({
      key: `time:${time.name}`, title: `${bin === "day" ? "日" : "月"}ごとの件数`, why: `${time.name} の${bin === "day" ? "日" : "月"}ごとの数の移り変わり`,
      kind: "chart", build: build({ group: time.name, time: bin }), chartKind: bin === "day" ? "line" : "bar", on: true,
    });
  }
  // 種類: 2〜30 種類で、1 つの値に平均 2 件以上（すべて違う値の列はメモなど）
  const kinds = stats.filter((s) => !s.numeric && !s.time && s.kinds >= 2 && s.kinds <= MAX_KINDS && s.kinds * 2 <= s.values && s.length <= 40 && s.name !== key && !ID_LIKE.test(s.name) && !/^SHAPE$/i.test(s.name));
  kinds.slice(0, 4).forEach((s, i) => {
    out.push({ key: `kind:${s.name}`, title: `${s.name}ごとの件数`, why: `${s.name} の値（${s.kinds} 種類）ごとの数。押すと、他のパネルをその値に絞り込み`, kind: "chart", build: build({ group: s.name }), chartKind: s.kinds <= 6 && i > 0 ? "pie" : "bar", on: i < 2 });
  });
  const nums = stats.filter((s) => s.numeric && s.kinds > 1 && s.name !== key && !ID_LIKE.test(s.name) && !/^(PIXEL_[XY]|HEADING)$/i.test(s.name));
  for (const s of nums.slice(0, 2)) {
    out.push({ key: `avg:${s.name}`, title: `${s.name}の平均`, why: `${s.name} の平均（他のパネルの選択に連動）`, kind: "number", build: build({ measure: "avg", of: s.name }), on: false });
  }
  if (columns.some((c) => /^SHAPE$/i.test(c))) out.push({ key: "map", title: data, why: "記録の位置を地図に表示（押す・囲むと、他のパネルを絞り込み）", kind: "map", build: build({}), on: true });
  out.push({ key: "table", title: `${data}の一覧`, why: "記録を 1 件 1 行の表で表示（押すと、他のパネルを絞り込み）", kind: "table", build: build({}), on: true });
  if (kinds[0]) {
    out.push({ key: `sel:${kinds[0].name}`, title: kinds[0].name, why: `上の欄に ${kinds[0].name} の選択欄（選択すると、すべてのパネルを絞り込み）`, kind: "selector", selector: { ...newSelector(), column: kinds[0].name }, dock: "top", on: false });
  }
  if (time) out.push({ key: "period", title: "期間の切り替え", why: `上の欄に「すべて・今日・7 日・30 日…」（${time.name} で絞り込み）`, kind: "period", on: true });
  return out;
}
