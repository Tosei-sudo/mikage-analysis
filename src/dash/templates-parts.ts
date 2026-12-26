// テンプレートを組む小さな部品（templates-*.ts が使う）: MIKAGE の表のデータ、入力・表示の部品のパネル、一覧の問い、パネルの並べ方。
// どれも今ある表と部品の組み合わせ（表は足さない）。DOM なし（単体テストが読む）。
import { quoteName } from "../sql/text";
import { CAL_PRESETS, newCalendar, presetOf, presetText } from "./calendar";
import { inputPart } from "./inputs";
import type { DataLink } from "./link";
import { type DataDef, type MapLayer, type Panel, type SelectorSpec, newSelector, selectorSql } from "./model";
import { type Resolver, count, notDeleted, panel } from "./templates";
import { treeSelector } from "./trees";
import { viewPart } from "./views";

const q = quoteName;
export type At = [number, number, number, number];

// テンプレートで使う表
export const OBS = "TBL_OBSERVATION";
export const IMG = "TBL_IMAGE_CATALOG";
export const REQ = "TBL_IMAGING_REQUEST";
export const EVENT = "TBL_EVENT";
export const EVENT_LINK = "TBL_EVENT_LINK";
export const REF = "TBL_REFERENCE_INFO";
export const BUILDING = "TBL_BUILDING";

/** 役割の属性があるか（既定の表にも設定ファイルにもない役割は、ない）。 */
export const has = (r: Resolver, kind: string, role: string): boolean => r.has(kind) && r.col(kind, role) !== role && r.hasCol(kind, role);

// ---- データ -------------------------------------------------------------------------------------------

/** データ「観測記録」（消していないもの。期間は撮像日時）。 */
export const obsData = (r: Resolver, name = "観測記録"): DataDef => ({
  name, lang: "sql", text: `SELECT * FROM ${r.table(OBS)}${notDeleted(r, OBS)}`, key: "OBJECTID", time: r.col(OBS, "imageTime"),
});

/** 画像カタログのうちダッシュボードで使う列（カード・地図・入力の部品に要るもの。a は表の別名）。 */
export function imageColumns(r: Resolver, a = ""): string[] {
  const c = (name: string) => `${a ? `${a}.` : ""}${q(name)}`;
  return [c("OBJECTID"), ...["id", "acquired", "sensor", "angle"].filter((x) => has(r, IMG, x)).map((x) => c(r.col(IMG, x))), c("SHAPE")];
}

/** データ「画像」（要る列だけ。期間は撮像日時: 上の欄の期間の分だけを読む）。 */
export const imagesData = (r: Resolver, name = "画像"): DataDef => ({
  name, lang: "sql", text: `SELECT ${imageColumns(r).join(", ")} FROM ${r.table(IMG)}`, key: r.col(IMG, "id"), time: r.col(IMG, "acquired"),
});

/** 表の記録をそのまま 1 件 1 行で（time は期間で絞る日時の役割。"" は絞らない）。 */
export const plainData = (r: Resolver, kind: string, name: string, key = "id", time = ""): DataDef => ({
  name, lang: "sql", text: `SELECT * FROM ${r.table(kind)}${has(r, kind, "deleted") ? notDeleted(r, kind) : ""}`,
  key: has(r, kind, key) ? r.col(kind, key) : "OBJECTID", time: time && has(r, kind, time) ? r.col(kind, time) : "-",
});

/** データどうしをつなぐ列。 */
export const link = (from: string, fromColumn: string, to: string, toColumn: string): DataLink => ({ from, fromColumn, to, toColumn });

// ---- パネル -------------------------------------------------------------------------------------------

/** 一覧の列: 役割・見出し（日時は分まで）。 */
export type Col = [role: string, label: string, how?: "time"];

/**
 * 一覧の問い: 役割の列に画面の言葉の見出しを付ける（ない列は出さない）。keys は見出しを付けずに最後に出す列
 * （押した行をほかのパネルに伝える列。名前はデータの列のまま）。
 */
export function listSql(r: Resolver, kind: string, data: string, cols: Col[], keys: string[], order = ""): string {
  const shown = cols.filter(([role]) => has(r, kind, role)).map(([role, label, how]) => `${how === "time" ? `substr(${q(r.col(kind, role))}, 1, 16)` : q(r.col(kind, role))} AS ${q(label)}`);
  return `SELECT ${[...shown, ...keys.map(q)].join(", ")} FROM ${q(data)}${order ? ` ORDER BY ${order}` : ""}`;
}

/** 観測記録の一覧（新しい順）。 */
export const obsList = (r: Resolver, data: string, more: Col[] = []): string => listSql(r, OBS, data, [
  ["imageTime", "撮像日時", "time"], ["objectName", "名前"], ["kind", "種別"], ["activity", "活動"], ["confidence", "確度"], ...more, ["satellite", "衛星"], ["recordedBy", "記録者"],
], [r.col(OBS, "id")], `${q(r.col(OBS, "imageTime"))} DESC`);

const partText = (data: string, time: string) => (data ? `SELECT * FROM ${q(data)}${time ? ` ORDER BY ${q(time)} DESC` : ""}` : "");

/** 入力の部品（MIKAGE から開いたときに書き込み。data は対象のデータ、time は並べる日時の列）。 */
export function inputAt(id: string, part: string, at: At, data = "", time = "", patch: Partial<Panel> = {}): Panel {
  const x = inputPart(part)!;
  return panel(id, "input", x.label, at, { data, text: partText(data, time), link: "filter", input: { part }, note: x.hint, ...patch });
}

/** 表示の部品（opts は部品の見え方）。 */
export function viewAt(id: string, part: string, at: At, data = "", time = "", opts?: Record<string, unknown>, patch: Partial<Panel> = {}): Panel {
  const x = viewPart(part)!;
  return panel(id, "view", x.label, at, { data, text: partText(data, time), link: "filter", view: { part, ...(opts ? { opts } : {}) }, note: x.hint, ...patch });
}

/** 上の欄の条件（値の一覧から選ぶ）。 */
export function topList(id: string, title: string, data: string, column: string): Panel {
  const s = { ...newSelector(), column, style: "dropdown" as const };
  return panel(id, "selector", title, [0, 0, 3, 2], { data, dock: "top", selector: s, text: selectorSql(data, s) });
}

/** 木の条件（選び方は決めたもの）。at がなければ上の欄に。 */
export const tree = (id: string, title: string, data: string, s: SelectorSpec, at?: At): Panel =>
  panel(id, "selector", title, at ?? [0, 0, 3, 2], { data, ...(at ? {} : { dock: "top" as const }), selector: s, text: selectorSql(data, s) });

/** MIKAGE の木の条件（分類・衛星・地域・チーム・人・イベント・組織）。at がなければ上の欄に。 */
export function treeAt(id: string, title: string, mode: "taxonomy" | "satellite" | "area" | "team" | "event" | "org", data: string, columns: string[], at?: At): Panel {
  const s = treeSelector(mode, columns);
  return panel(id, "selector", title, at ?? [0, 0, 3, 2], { data, ...(at ? {} : { dock: "top" as const }), selector: s, text: selectorSql(data, s, columns) });
}

/**
 * 予定のカレンダー（「パネルを追加 ▸ MIKAGE ▸ 予定のカレンダー」と同じもの）: ids の順の、表のあるものだけ。1 つ目がパネルの問い、
 * ほかは重ねるレイヤー。表が 1 つもなければ null。
 */
export function calendarAt(id: string, ids: string[], r: Resolver, at: At): { panel: Panel; data: DataDef[] } | null {
  const found = ids.flatMap((x) => { const m = CAL_PRESETS.some((p) => p.id === x) ? presetOf(x, r) : null; return m ? [{ id: x, m }] : []; });
  if (!found.length) return null;
  const [first, ...rest] = found;
  const layers: MapLayer[] = rest.map(({ id: lid, m }) => ({
    id: lid, title: m.title, data: m.data.name, lang: "sql", text: m.text ? presetText(m, m.data.name) : "", map: [], link: "highlight", cal: m.cols,
  }));
  return {
    data: found.map((x) => x.m.data),
    panel: panel(id, "calendar", "予定のカレンダー", at, {
      data: first.m.data.name, link: "highlight", ...(first.m.text ? { text: presetText(first.m, first.m.data.name) } : { build: count() }),
      calendar: { ...newCalendar(), ...first.m.cols, name: first.m.title }, ...(layers.length ? { layers } : {}),
      note: `MIKAGE の表の予定（${found.map((x) => x.m.title).join("・")}）。予定を押すとその記録を選ぶ`,
    }),
  };
}

/**
 * 平面の地図のパネルと同じ記録を立体で（標高の地面・建物台帳の建物）。問い・色・ラベル・重ねるレイヤー・選択の連動は平面の地図のまま。
 * 平面の地図とタブで重ねて使う（開くまで標高や建物を読まない）。
 */
export const in3d = (r: Resolver, map: Panel, id: string): Panel => ({ ...map, id, kind: "map3d", title: "3D マップ", map3d: r.has(BUILDING) ? { buildings: true } : {} });

// ---- 並べ方 -------------------------------------------------------------------------------------------

/** 横に並べる: 決めた割合で幅を分ける。表がなくて作らないもの（null）は抜いて、残りで幅を埋める。 */
export function across([x, y, w, h]: At, blocks: ([number, (at: At) => Panel] | null)[]): Panel[] {
  const use = blocks.filter((b): b is [number, (at: At) => Panel] => b !== null);
  const total = use.reduce((n, [k]) => n + k, 0);
  let sum = 0;
  return use.map(([k, make]) => {
    const from = Math.round((sum / total) * w);
    sum += k;
    return make([x + from, y, Math.round((sum / total) * w) - from, h]);
  });
}

/** 1 つの場所にタブで重ねる（1 つ目が表。null は抜く）。 */
export function tabs(panels: (Panel | null)[]): Panel[] {
  const [host, ...rest] = panels.filter((p): p is Panel => p !== null);
  return host ? [host, ...rest.map((p) => ({ ...p, x: host.x, y: host.y, w: host.w, h: host.h, stack: host.id }))] : [];
}
