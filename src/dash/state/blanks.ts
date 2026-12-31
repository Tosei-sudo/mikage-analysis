// 新しいパネルの元（条件・分類・観測記録・衛星の位置・カレンダー）。
import { status } from "../../core/esri";
import * as sql from "../../ui/sql/state";
import { quoteName } from "../../sql/text";
import {
  type DataDef, type MapLayer, type ObsKind, type Panel, type PanelKind, type TreeMode, DEFAULT_SIZE, defaultLink, freeSpot, newGauge, newList,
  newSelector, panelId, MAX_DATA,
} from "../model";
import { newCross } from "../cross";
import { isObsData } from "../obs";
import { CAL_PRESETS, type PresetMade, newCalendar, presetOf, presetText } from "../calendar";
import { newGoal } from "../forecast";
import { SATELLITE_TABLES, satelliteData, satelliteMap } from "../templates";
import { browserClient } from "../../sql/client";
import { esriColumns } from "../../sql/esri-read";
import { COLUMN_NAMES, guessColumn, treeSelector } from "../trees";
import { layout } from "./core";
import { store, timeColumnOf } from "./answers";
import { setDataDefs, resolver } from "./load";
import { putPanel } from "./panels";

// ---- 条件・観測記録・衛星の位置 ------------------------------------------------------------------------

/** 新しいパネル（種類ごとのはじめの中身）。 */
export function blankPanel(kind: PanelKind): Panel {
  const [w, h] = DEFAULT_SIZE[kind];
  const at = freeSpot(layout.peek().panels, w, h);
  return {
    id: panelId(layout.peek().panels.map((p) => p.id)), kind, title: "", ...at, w, h, lang: "sql", text: "",
    chart: null, map: [], number: kind === "number" ? { value: "", reference: "", unit: "" } : null,
    body: "", script: "", pick: null, data: kind === "text" ? "" : layout.peek().data[0]?.name ?? "", link: defaultLink(kind),
    build: kind === "text" || kind === "selector" || kind === "cross" || !layout.peek().data.length ? null : { group: "", time: "", measure: "count", of: "", split: "" },
    ...(kind === "gauge" ? { gauge: newGauge() } : {}),
    ...(kind === "list" ? { list: newList() } : {}),
    ...(kind === "selector" ? { selector: newSelector(), dock: "" as const } : {}),
    ...(kind === "goal" ? { goal: newGoal() } : {}),
    ...(kind === "calendar" ? { calendar: newCalendar() } : {}),
    ...(kind === "cross" ? { cross: newCross() } : {}),
    // 建物台帳があれば、はじめから建物を立てる
    ...(kind === "map3d" ? { map3d: sql.tables.peek().some((t) => t.kind === "TBL_BUILDING") ? { buildings: true } : {} } : {}),
  };
}

/** MIKAGE の条件のパネル（分類のツリー・衛星）。元は列の見当が付くデータ（なければ 1 つ目）、木なので縦長に。 */
export function blankTree(mode: TreeMode): Panel {
  const names: readonly string[] = {
    taxonomy: COLUMN_NAMES.taxonomy, satellite: COLUMN_NAMES.satellite, area: [...COLUMN_NAMES.areaId, ...COLUMN_NAMES.areaOid, ...COLUMN_NAMES.areaName, ...COLUMN_NAMES.shape],
    team: [...COLUMN_NAMES.team, ...COLUMN_NAMES.person], event: [...COLUMN_NAMES.record, ...COLUMN_NAMES.image, ...COLUMN_NAMES.request, ...COLUMN_NAMES.building],
    org: [...COLUMN_NAMES.org, ...COLUMN_NAMES.taxonomy],
  }[mode];
  // 組織は組織の列のあるデータを先に（なければ分類の列のあるデータ）
  const tiers = mode === "org" ? [COLUMN_NAMES.org, names] : [names];
  const data = tiers.map((n) => layout.peek().data.find((d) => guessColumn(store.columns(d.name), n))?.name).find(Boolean) ?? layout.peek().data[0]?.name ?? "";
  const p = blankPanel("selector");
  const [w, h] = [3, 6];
  const title = { taxonomy: "分類", satellite: "衛星", area: "地域", team: "チーム・人", event: "イベント", org: "組織" }[mode];
  return { ...p, ...freeSpot(layout.peek().panels, w, h), w, h, data, title, selector: treeSelector(mode, store.columns(data), {}, data ? timeColumnOf(data) : "") };
}

/** MIKAGE の観測記録の見方のパネル（動静表・個体・分類のカード）。元は観測記録らしいデータ（在不在の列があるもの。なければ 1 つ目）。 */
export function blankObs(kind: ObsKind): Panel {
  const data = obsData();
  const p = blankPanel(kind);
  const [w, h] = DEFAULT_SIZE[kind];
  const title = { presence: "動静表", card: "個体のカード", obsTrend: "活動の推移", obsUnusual: "いつもと違う動き", obsChange: "2 時期の変化", obsParts: "可動部" }[kind];
  return { ...p, ...freeSpot(layout.peek().panels, w, h), w, h, data, title, obs: {} };
}

/** 観測記録らしいデータ（在不在の列があるもの。なければ 1 つ目）。 */
const obsData = () => layout.peek().data.find((d) => isObsData(store.columns(d.name)))?.name ?? layout.peek().data[0]?.name ?? "";

/** MIKAGE の部品「観測記録の地図」: 観測記録のデータを地図に、MIKAGE と同じ印（向きと長さ・消失の白抜き）で。 */
export function blankObsMap(): Panel {
  const data = obsData();
  const p = blankPanel("map");
  return { ...p, data, title: "観測記録の地図", mapOpts: { ...(p.mapOpts ?? {}), popup: true, legend: true } };
}

/**
 * 表の列を確かめる（まだ読んでいない表は、レイヤーの情報だけ聞く）。テンプレート・MIKAGE の部品が、ない列（設定ファイルで役割を決めて
 * いない任意の列: 衛星のシステム名など）を問いに入れないよう、作る前に。聞けない表はそのまま（読むときに理由が出る）。
 */
export async function learnColumns(kinds: string[]): Promise<void> {
  const todo = sql.tables.peek().filter((t) => kinds.includes(t.kind) && !t.columns.length && t.url);
  if (!todo.length) return;
  status("表の列を確認中…");
  const client = browserClient();
  await Promise.all(todo.map(async (t) => {
    try {
      const info = await client.layer(t.url);
      if (!t.columns.length) t.columns = esriColumns(t, info.fields ?? []);
    } catch { /* 聞けない表 */ }
  }));
}

/**
 * MIKAGE の部品「衛星の位置」: 地図（今の位置・前後 15 分の軌跡）を足す。データ「衛星」（衛星カタログの TLE）がなければ足し、
 * 衛星の条件（ほかのデータの衛星の列）があれば、その列と衛星の名前をつなぐ（条件で地図も絞る）。
 */
export async function addSatellitePositions(): Promise<void> {
  await learnColumns(SATELLITE_TABLES);
  const r = resolver();
  if (!r.has("TBL_SATELLITE")) {
    status("設定ファイルに衛星カタログ（satelliteCatalogs）なし", "bad");
    return;
  }
  const l = layout.peek();
  const made = satelliteData(r);
  let name = l.data.find((d) => d.text === made.text)?.name;
  const data = [...l.data];
  if (!name) {
    name = made.name;
    for (let n = 2; data.some((d) => d.name === name); n++) name = `${made.name}${n}`;
    data.push({ ...made, name });
  }
  const links = [...l.links];
  for (const p of l.panels) {
    const s = p.kind === "selector" ? p.selector : undefined;
    if (!s || s.mode !== "satellite" || !p.data || p.data === name || !s.column) continue;
    if (links.some((x) => (x.from === p.data && x.to === name) || (x.from === name && x.to === p.data))) continue;
    links.push({ from: p.data, fromColumn: s.column, to: name, toColumn: "衛星" });
  }
  if (data.length !== l.data.length || links.length !== l.links.length) setDataDefs(data, links);
  const [w, h] = [8, 8];
  putPanel(satelliteMap(panelId(layout.peek().panels.map((p) => p.id)), name, [0, 0, w, h]));
  status("「衛星の位置」を追加（パネルの編集で変更）");
}

// ---- カレンダー（MIKAGE の表の予定） -------------------------------------------------------------------

/** MIKAGE の表の予定をレイヤーにするとき、足したデータ（同じ問いのデータがあればそれを使う。MAX_DATA を超えるものは足さない）。 */
function presetData(made: PresetMade[], data: DataDef[]): (string | null)[] {
  return made.map((m) => {
    const had = data.find((d) => d.text === m.data.text);
    if (had) return had.name;
    if (data.length >= MAX_DATA) return null;
    let name = m.data.name;
    for (let n = 2; data.some((d) => d.name === name); n++) name = `${m.data.name}${n}`;
    data.push({ ...m.data, name });
    return name;
  });
}

/** MIKAGE の表の予定のレイヤー（データ name の記録。問いがデータの記録そのままなら text は ""）。 */
const presetLayer = (id: string, m: PresetMade, name: string, hidden = false): MapLayer => ({
  id, title: m.title, data: name, lang: "sql", text: m.text ? presetText(m, name) : "", map: [], link: "highlight", cal: m.cols, ...(hidden ? { hidden: true } : {}),
});

/**
 * 「パネルを追加 ▸ MIKAGE ▸ 予定のカレンダー」: 選んだ MIKAGE の表の予定を重ねたカレンダーを足す（1 つ目がパネルの問い、ほかは重ねるレイヤー）。
 * 表ごとのデータ（記録 1 件が 1 行）がなければ足す（予定を押すとその記録を選び、ほかのパネルを絞る・強調する）。
 */
export async function addCalendar(ids: string[]): Promise<void> {
  const want = CAL_PRESETS.filter((x) => ids.includes(x.id));
  await learnColumns(want.map((x) => x.table));
  const r = resolver();
  const found = want.flatMap((x) => { const m = presetOf(x.id, r); return m ? [[x.id, m] as const] : []; });
  if (!found.length) {
    status("設定ファイルに予定の表（イベント・撮像依頼・撮像予定・衛星の障害…）なし", "bad");
    return;
  }
  const l = layout.peek();
  const data = [...l.data];
  const names = presetData(found.map(([, m]) => m), data);
  const used = found.map(([id, m], i) => ({ id, m, name: names[i] })).filter((x): x is { id: string; m: PresetMade; name: string } => Boolean(x.name));
  const left = found.length - used.length;
  if (!used.length) {
    status(`データは ${MAX_DATA} 個まで（「データ…」での削除が必要）`, "bad");
    return;
  }
  if (data.length !== l.data.length) setDataDefs(data, l.links);
  const [first, ...rest] = used;
  const p = blankPanel("calendar");
  putPanel({
    ...p, title: "予定のカレンダー", data: first.name, lang: "sql", text: first.m.text ? presetText(first.m, first.name) : `SELECT * FROM ${quoteName(first.name)}`,
    build: first.m.text ? null : { group: "", time: "", measure: "count", of: "", split: "" }, link: "highlight",
    calendar: { ...newCalendar(), ...first.m.cols, name: first.m.title }, ...(rest.length ? { layers: rest.map((x) => presetLayer(x.id, x.m, x.name)) } : {}),
    note: `MIKAGE の表の予定（${used.map((x) => x.m.title).join("・")}）。予定を押すとその記録を選択`,
  });
  status(`「予定のカレンダー」を追加${left ? `（データは ${MAX_DATA} 個までのため、${left} 個は追加不可）` : ""}（パネルの編集で変更）`, left ? "bad" : undefined);
}

/** パネルの編集の「MIKAGE の表から足す」: レイヤーを 1 つ（データがなければ足す）。足せなければ理由の文字。 */
export async function calendarPresetLayer(id: string, taken: string[]): Promise<MapLayer | string> {
  const x = CAL_PRESETS.find((c) => c.id === id);
  if (!x) return "不明な予定";
  await learnColumns([x.table]);
  const m = presetOf(id, resolver());
  if (!m) return `設定ファイルに「${x.label}」の表なし`;
  const l = layout.peek();
  const data = [...l.data];
  const [name] = presetData([m], data);
  if (!name) return `データは ${MAX_DATA} 個まで（「データ…」での削除が必要）`;
  if (data.length !== l.data.length) setDataDefs(data, l.links);
  let lid = id;
  for (let n = 2; taken.includes(lid); n++) lid = `${id}${n}`;
  return presetLayer(lid, m, name);
}
