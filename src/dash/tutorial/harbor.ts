// コース 1〜4 の練習用のデータ（harbor-sql.ts）で、手順ごとのパネルとダッシュボードを作る。
import { blankPanel, createPractice, putPanel } from "../state";
import { DEFAULT_SIZE, builtPanel, type BuildSpec, type DataDef, type Panel, type PanelKind } from "../model";
import type { NoteChart } from "../../notes/note";
import { presetRange } from "../selector";
import type { ChartKind } from "../../ui/sql/chart-model";
import { harborSql } from "./harbor-sql";

export const HARBOR = "港の観測記録";

/** 今日（画面の時間帯で）から n 日前の日。 */
export function dayAgo(n: number): string {
  const [today] = presetRange("today")!;
  const [y, m, d] = today.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d - n)).toISOString().slice(0, 10);
}

/** place: 位置の列（経度・緯度）も。 */
export const harborData = (place = false): DataDef => ({ name: HARBOR, lang: "sql", text: harborSql(dayAgo(0), place), key: "記録番号", time: "撮像日時" });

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

const shape = (x: string, kind: ChartKind): NoteChart => ({ kind, x, ys: ["件数"], color: "" });

/** 完成した「港の様子」（コース 1 の見本・コース 2 のはじめ）。 */
export const SAMPLE = (): Panel[] => [
  set("count", "number", "記録の数", [0, 0, 3, 5], {}),
  set("ports", "chart", "港ごとの件数", [3, 0, 9, 5], { group: "港" }),
  set("days", "chart", "日ごとの件数", [0, 5, 6, 5], { group: "撮像日時", time: "day" }),
  set("ships", "chart", "船の種類ごとの件数", [6, 5, 6, 5], { group: "船の種類" }),
];

/** 練習用のダッシュボードを出す（パネルは項目と値から）。 */
export function practice(panels: Panel[], title: string, edit: boolean, place = false): void {
  createPractice(panels.map(builtPanel), [harborData(place)], { title }, edit);
}

/** 記録の一覧だけの画面（もとの記録を見る手順）。 */
export const RECORDS = (): Panel[] => [set("records", "table", "港の観測記録の一覧", [0, 0, 12, 9], {})];

/** コース 3 のはじめ: 港と船の種類の棒グラフだけ（この下に、地図と一覧を足していく）。 */
export const SHIPS = (): Panel[] => [
  set("ports", "chart", "港ごとの件数", [0, 0, 6, 4], { group: "港" }),
  set("ships", "chart", "船の種類ごとの件数", [6, 0, 6, 4], { group: "船の種類" }),
];

/** コース 4 のはじめ: 中身は正しいのに、読みにくい画面（円・いらない色・題なし・大事な数が下）。 */
export const POOR = (): Panel[] => [
  set("ports", "chart", "グラフ 1", [0, 0, 6, 5], { group: "港" }, { chart: shape("港", "pie") }),
  set("days", "chart", "グラフ 2", [6, 0, 6, 5], { group: "撮像日時", time: "day", split: "船の種類" }, { chart: shape("撮像日時", "bar") }),
  set("ships", "chart", "グラフ 3", [0, 5, 8, 5], { group: "船の種類" }, { chart: shape("船の種類", "pie") }),
  set("count", "number", "記録の数", [8, 5, 4, 5], {}),
];
