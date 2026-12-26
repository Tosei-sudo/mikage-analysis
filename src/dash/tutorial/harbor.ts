// コース 1〜4 の練習用のデータ（harbor-sql.ts）で、手順ごとのパネルとダッシュボードを作る。
import { blankPanel, createPractice, putPanel } from "../state";
import { DEFAULT_SIZE, builtPanel, type BuildSpec, type DataDef, type Panel, type PanelKind } from "../model";
import { presetRange } from "../selector";
import { harborSql } from "./harbor-sql";

export const HARBOR = "港の観測記録";

/** 今日（画面の時間帯で）から n 日前の日。 */
export function dayAgo(n: number): string {
  const [today] = presetRange("today")!;
  const [y, m, d] = today.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d - n)).toISOString().slice(0, 10);
}

export const harborData = (): DataDef => ({ name: HARBOR, lang: "sql", text: harborSql(dayAgo(0)), key: "記録番号", time: "撮像日時" });

const EMPTY: BuildSpec = { group: "", time: "", measure: "count", of: "", split: "" };

/** 「パネルを追加」で作ったのと同じパネル（build: 項目と値）。 */
export function panelOf(kind: PanelKind, build: Partial<BuildSpec>, more: Partial<Panel> = {}): Panel {
  return { ...blankPanel(kind), data: HARBOR, build: { ...EMPTY, ...build }, ...more };
}

export const addNumber = (): void => putPanel(panelOf("number", {}));
export const addPorts = (): void => putPanel(panelOf("chart", { group: "港" }));
export const addDays = (): void => putPanel(panelOf("chart", { group: "撮像日時", time: "day" }));
export const addShips = (): void => putPanel(panelOf("chart", { group: "船の種類" }));

/** 並びを決めたパネル（完成見本など。SQL・グラフは putPanel が作る）。 */
function set(id: string, kind: PanelKind, title: string, [x, y, w, h]: number[], build: Partial<BuildSpec>, more: Partial<Panel> = {}): Panel {
  const [dw, dh] = DEFAULT_SIZE[kind];
  return {
    id, kind, title, x, y, w: w || dw, h: h || dh, lang: "sql", text: "", chart: null, map: [], number: kind === "number" ? { value: "", reference: "", unit: "件" } : null,
    body: "", script: "", pick: null, data: HARBOR, link: "filter", build: { ...EMPTY, ...build }, ...more,
  };
}

/** 完成した「港の様子」（コース 1 の見本・コース 2 のはじめ）。 */
export const SAMPLE = (): Panel[] => [
  set("count", "number", "記録の数", [0, 0, 3, 5], {}),
  set("ports", "chart", "港ごとの件数", [3, 0, 9, 5], { group: "港" }),
  set("days", "chart", "日ごとの件数", [0, 5, 6, 5], { group: "撮像日時", time: "day" }),
  set("ships", "chart", "船の種類ごとの件数", [6, 5, 6, 5], { group: "船の種類" }),
];

/** 練習用のダッシュボードを出す（パネルは項目と値から）。 */
export function practice(panels: Panel[], title: string, edit: boolean): void {
  createPractice(panels.map(builtPanel), [harborData()], { title }, edit);
}

/** 記録の一覧だけの画面（もとの記録を見る手順）。 */
export const RECORDS = (): Panel[] => [set("records", "table", "港の観測記録の一覧", [0, 0, 12, 9], {})];
