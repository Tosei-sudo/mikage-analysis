// データから提案・SQL・地図の画面と行き来する。
import { batch } from "@preact/signals-react";
import * as sql from "../../ui/sql/state";
import * as ms from "../../ui/map/state";
import { chartToNote } from "../../notes/note";
import { views } from "../../ui/views";
import { quoteName } from "../../sql/text";
import { type Panel, type PanelKind, DEFAULT_SIZE, builtPanel, defaultLink, freeSpot, panelId, selectorSql, titleFor, MAPS } from "../model";
import { expandMetrics, metricsFor } from "../metrics";
import { type Suggestion, suggestPanels } from "../suggest";
import { item, layout, editing, values, adding, sqlEdit } from "./core";
import { together } from "./history";
import { store } from "./answers";
import { create, addSaved } from "./open";
import { putPanel, setLayoutProps } from "./panels";
import { blankPanel } from "./blanks";

// ---- データから提案 ------------------------------------------------------------------------------------

/** データの列の形から、パネルの候補（読み込み前は空）。 */
export function suggestionsFor(name: string): Suggestion[] {
  const d = layout.peek().data.find((x) => x.name === name);
  if (!d || !store.has(name)) return [];
  const t = store.run(`SELECT * FROM ${quoteName(name)} LIMIT 2000`, {});
  return suggestPanels(name, t.columns, t.rows, d.key, d.time === "-" ? "" : d.time || store.timeColumn(name));
}

/** 選んだ候補をパネルにして足す（1 つの変更として）。 */
export function addSuggestions(name: string, list: Suggestion[]): void {
  together(() => {
    for (const s of list) {
      if (s.kind === "period") {
        if (!layout.peek().period) setLayoutProps({ period: "all" });
        continue;
      }
      const blank = blankPanel(s.kind);
      const p: Panel = {
        ...blank, data: name, title: s.title, build: s.build ?? null,
        // 円は凡例なし（切れに名前と割合）
        ...(s.chartKind ? { chart: { kind: s.chartKind, x: "", ys: [], color: "", ...(s.chartKind === "pie" ? { legend: "hide" as const } : {}) } } : {}),
        ...(s.kind === "number" ? { number: { value: "", reference: "", unit: s.build?.measure === "count" ? "件" : "" } } : {}),
        ...(s.selector ? { selector: s.selector, dock: s.dock ?? "", build: null, lang: "sql" as const, text: selectorSql(name, s.selector, store.columns(name)) } : {}),
      };
      putPanel(builtPanel(p));
    }
  });
}

// ---- SQL・地図の画面と行き来する -----------------------------------------------------------------------

/** パネルの問いを SQL・地図の画面で、パネルと同じ見せ方（表・グラフ・地図）で開く（edit: 「パネルに反映」で戻す）。 */
export function openInSql(p: Panel, edit: boolean): void {
  const text = p.data ? sqlWithData(p) : p.text;
  if (text === null) return;
  batch(() => {
    sql.mode.value = p.lang === "sparql" && !p.data ? "sparql" : "sql";
    if (p.lang === "sparql" && !p.data) sql.sparql.value = text;
    else sql.sql.value = text;
    sql.values.value = { ...sql.values.peek(), ...values.peek() };
    sqlEdit.value = edit && !p.data ? { panelId: p.id, title: p.title || "（題なし）" } : null;
    ms.seedFollow(MAPS.has(p.kind) ? p.map : []);
    sql.showResult(MAPS.has(p.kind) ? "map" : p.kind === "chart" ? "chart" : "table");
    // まず問いを読む・直すので、入力欄は開いておく
    sql.folded.value = false;
  });
  views.show("sql");
}

/**
 * データのパネルの SQL を、データの問いを WITH で前に付けて 1 つの SQL に（SQL の画面で開く）。SPARQL のデータと、消した指標を使う問いは不可で null
 * （メニューを描くときにも呼ぶので投げない。投げるとページ全体が白くなる。指標のない理由はパネルに出ている）。
 */
export function sqlWithData(p: Panel): string | null {
  const d = layout.peek().data.find((x) => x.name === p.data);
  if (!d || d.lang !== "sql") return null;
  // パネルの問いが WITH で始まるなら、同じ WITH の並びに足す（WITH は 1 つだけ）。指標は式に
  let text: string;
  try {
    text = expandMetrics(p.text, metricsFor(layout.peek().metrics ?? [], p.data));
  } catch {
    return null;
  }
  const own = /^\s*WITH(\s+RECURSIVE)?\s+/i.exec(text);
  return `WITH${own?.[1] ? " RECURSIVE" : ""} ${quoteName(d.name)} AS (\n${d.text.trim().replace(/;+\s*$/, "")}\n)${own ? `, ${text.slice(own[0].length)}` : `\n${text}`}`;
}

/** 「パネルに反映」: SQL の画面の問い（とグラフ・地図の決め方）をパネルに戻す。 */
export function takeFromSql(): void {
  const e = sqlEdit.peek();
  if (!e) return;
  const p = layout.peek().panels.find((x) => x.id === e.panelId);
  sqlEdit.value = null;
  views.show("dashboard");
  if (!p) return;
  const r = sql.result.peek();
  const text = sql.currentSql();
  const next: Panel = { ...p, lang: sql.lang.peek(), text };
  if (r && r.sql === text) {
    if (p.kind === "chart" && sql.chartSpec.peek()) next.chart = chartToNote(sql.chartSpec.peek()!, r.columns);
    if (MAPS.has(p.kind)) {
      // 描き方を決めていないパネルは、変えたときだけ決まったものに
      const specs = ms.specsOf(r, { title: p.title, chosen: !p.map.length });
      if (specs.length) next.map = specs;
    }
  }
  editing.value = true;
  putPanel(next);
}

export function cancelSqlEdit(): void {
  sqlEdit.value = null;
  ms.seedFollow([]);
  views.show("dashboard");
}

/** SQL の結果から、ダッシュボードに足すパネルを作る。 */
export function panelFromResult(kind: PanelKind): Panel | null {
  const r = sql.result.peek();
  if (!r) return null;
  const [w, h] = DEFAULT_SIZE[kind];
  const chart = sql.chartSpec.peek() ? chartToNote(sql.chartSpec.peek()!, r.columns) : null;
  const title = titleFor(r.columns, r.rows as unknown[][], kind === "chart" ? chart : null);
  const p: Panel = {
    id: panelId(), kind, title, x: 0, y: 0, w, h, lang: r.lang, text: r.sql,
    chart: kind === "chart" ? chart : null,
    map: MAPS.has(kind) ? ms.specsOf(r, { title }) : [],
    number: kind === "number" ? { value: r.columns.find((_c, i) => typeof r.rows[0]?.[i] === "number") ?? "", reference: "", unit: "" } : null,
    body: "", script: "", pick: null, data: "", link: defaultLink(kind), build: null,
  };
  return p;
}

/** 「ダッシュボードに追加」: 開いているもの・自分のもの・新しいものに足す。 */
export async function addTo(target: string, p: Panel): Promise<void> {
  if (target === "") {
    adding.value = null;
    views.show("dashboard");
    create([{ ...p, x: 0, y: 0 }]);
    return;
  }
  const it = item.peek();
  if (it && it.id === target && editing.peek()) {
    adding.value = null;
    views.show("dashboard");
    putPanel(p);
    return;
  }
  await addSaved(target, (l) => {
    const at = freeSpot(l.panels, p.w, p.h);
    l.panels = [...l.panels, { ...p, id: panelId(l.panels.map((x) => x.id)), ...at }];
    return "パネル";
  });
}
