// 「どう見せたい？」で生成 AI に見せるデータと列（DOM なし。単体テストが読む）: ダッシュボードのデータと、MIKAGE の表のうち
// ダッシュボードで使うもの（まだデータになっていなくても選べる。選んだら足す）。列は画面の言葉（「撮像日時」）で見せ、
// 選ばれたら設定ファイルの属性名に戻す。ID・メモ・ファイルの場所のような、グラフにしない列は見せない。
import SCHEMA from "../schema/mikage-schema.json";
import { quoteName, referenced } from "../sql/text";
import type { DataDef } from "./model";
import { type Resolver, notDeleted } from "./templates";
import { IMG, OBS, has, imageColumns, obsData, plainData } from "./templates-parts";

export type ColumnKind = "date" | "number" | "text" | "other";

/** 生成 AI に見せる列（name は画面の言葉、column はデータの列の名前）。 */
export interface AskColumn {
  name: string;
  column: string;
  kind: ColumnKind;
}

/** 生成 AI に見せるデータ。 */
export interface AskData {
  name: string;
  /** 1 行が何か（短く）。 */
  about: string;
  columns: AskColumn[];
  /** 位置の形（"" は位置の列がないか、分からない）。 */
  shape: "point" | "area" | "";
  /** 位置の列がある（地図にできる）。 */
  placed: boolean;
  /** MIKAGE の表（TBL_…。ダッシュボードのデータは ""）。 */
  table: string;
  /** 足すデータ（選んだ列の名前から。ダッシュボードのデータは null）。 */
  made: ((columns: string[]) => DataDef) | null;
}

/** ダッシュボードのデータ 1 つ（state.ts の置き場から）。 */
export interface OwnData {
  def: DataDef;
  columns: string[];
  kinds: Record<string, "date" | "number" | "text" | undefined>;
}

const q = quoteName;
/** 見せるデータと、1 つのデータの列の上限（多いほど、生成 AI がはじめに読むのが遅い）。 */
export const MAX_ASK_DATA = 30;
export const MAX_ASK_COLUMNS = 24;

interface Field { name: string; alias?: string; type: string; role?: string }
const TABLES = SCHEMA.tables as unknown as Record<string, { title: string; geometry: string | null; fields: Field[] }>;
const kindOf = (type: string): ColumnKind => (type === "DATE" ? "date" : ["DOUBLE", "FLOAT", "LONG", "SHORT", "INTEGER"].includes(type) ? "number" : "text");
const shapeOf = (kind: string): AskData["shape"] => ({ POINT: "point", POLYGON: "area", POLYLINE: "area", MULTIPATCH: "area" } as const)[TABLES[kind]?.geometry ?? ""] ?? "";

/** MIKAGE の表のうち見せるもの: 名前・1 行が何か・期間の列・列の役割（言葉は表の定義の別名。変えるものだけ書く）。 */
interface Standard {
  kind: string;
  name: string;
  about: string;
  time: string;
  cols: (string | [role: string, label: string])[];
}
export const STANDARD: Standard[] = [
  { kind: OBS, name: "観測記録", about: "画像の上の船・航空機・車両など1つが1行", time: "imageTime",
    cols: ["imageTime", "kind", "activity", ["objectName", "個体の名前"], "length", "width", "heading", "quantity", "satellite", "confidence", "recordedBy", ["created", "記録した日時"], "aiSource"] },
  { kind: IMG, name: "画像", about: "撮った衛星画像1枚が1行（撮像の枚数）", time: "acquired", cols: ["acquired", "registered", ["sensor", "衛星（センサー）"], "angle"] },
  { kind: "TBL_IMAGE_REVIEW", name: "画像の評価", about: "画像の見え方（可・一部・不可）の評価1件が1行", time: "imageTime", cols: ["imageTime", "areaName", "satellite", "rating", "visible", ["reasons", "評価の理由"], "reviewedBy", "reviewedAt"] },
  { kind: "TBL_IMAGING_REQUEST", name: "撮像依頼", about: "撮ってほしいという依頼1件が1行", time: "",
    cols: [["name", "依頼の名称"], "group", "category", "status", "priority", ["kind", "種別（光学・SAR）"], "achieve", "requester", ["start", "開始日"], ["end", "終了日"], ["created", "登録日時"], "resolution"] },
  { kind: "TBL_REQUEST_HISTORY", name: "撮像予定", about: "依頼ごと・日ごとの計画の結果（採用・見送り・撮像済み）が1行", time: "targetDate",
    cols: [["targetDate", "対象日"], ["name", "依頼の名称"], "group", "system", "satellite", "result", ["reason", "見送りの理由"], "captured", "adoption", "cloud", "scenes", "requester"] },
  { kind: "TBL_SATELLITE_OUTAGE", name: "障害情報", about: "衛星の障害1回が1行", time: "", cols: ["satellite", "system", "sensor", ["reason", "障害の理由"], "start", "expected", "recovered"] },
  { kind: "TBL_ASSIGNMENT", name: "分担", about: "人に割り当てた画像1枚が1行（担当・作業中・完了）", time: "", cols: ["imageTime", "assignee", "status", "takenAt", "doneAt"] },
  { kind: "TBL_IMAGE_DONE", name: "判読済み", about: "判読を終えた画像1枚が1行（だれがいつ）", time: "at", cols: ["at", "user", "sensor", "imageTime"] },
  { kind: "TBL_ALERT_LOG", name: "通報", about: "通報1件が1行", time: "reportedAt", cols: ["reportedAt", ["report", "通報の種類"], "reportedBy"] },
  { kind: "TBL_AI_RESULT", name: "AIの検出", about: "AIが画像から見つけたもの1つが1行", time: "detectedAt", cols: ["detectedAt", "class", "score", "model", "kind", "activity", "length", "width"] },
  { kind: "TBL_EVENT", name: "イベント", about: "追っている出来事1つが1行", time: "", cols: ["name", ["kind", "イベントの種類"], "status", "start", "end"] },
  { kind: "TBL_REFERENCE_INFO", name: "参考情報", about: "報道などの参考情報1件が1行", time: "", cols: ["title", "time", "published", "source", "reliability", "kind"] },
  { kind: "TBL_BUILDING", name: "建物", about: "建物1棟が1行", time: "", cols: ["name", "category", "state", "stateDate", "height", "levels"] },
  { kind: "TBL_FEATURE_USE", name: "機能の使われ方", about: "MIKAGE の機能を使った回数（日・人・機能ごと）", time: "", cols: ["date", "feature", "dock", "roles", "count", "minutes"] },
];

const AREA = "TBL_NAMED_AREA";
/** 観測記録に付ける列: 地名（記録の地名の名前）と大分類（種別の道のいちばん上）。 */
const PLACE = "地名", ROOT = "大分類";

const aliasOf = (kind: string, role: string) => TABLES[kind]?.fields.find((f) => f.role === role);

function standardColumns(r: Resolver, s: Standard): AskColumn[] {
  const out: AskColumn[] = [];
  for (const c of s.cols) {
    const [role, label] = typeof c === "string" ? [c, ""] : c;
    const f = aliasOf(s.kind, role);
    if (f && has(r, s.kind, role)) out.push({ name: label || f.alias || f.name, column: r.col(s.kind, role), kind: kindOf(f.type) });
  }
  if (s.kind === OBS) {
    const at = 1;
    if (has(r, OBS, "kind")) out.splice(at, 0, { name: ROOT, column: ROOT, kind: "text" });
    if (has(r, OBS, "namedAreaObjectId") && has(r, AREA, "name")) out.splice(at, 0, { name: PLACE, column: PLACE, kind: "text" });
  }
  return out;
}

/** 観測記録のデータ（地名・大分類のどちらかを使うときだけ、その 2 つを付けた問いに。使わなければテンプレートと同じ問い）。 */
function observations(r: Resolver, name: string, columns: string[]): DataDef {
  if (!columns.includes(PLACE) && !columns.includes(ROOT)) return obsData(r, name);
  const place = has(r, OBS, "namedAreaObjectId") && has(r, AREA, "name"), root = has(r, OBS, "kind");
  const kind = `o.${q(r.col(OBS, "kind"))}`;
  const more = [
    ...(root ? [`substr(${kind}, 1, instr(${kind} || ' > ', ' > ') - 1) AS "${ROOT}"`] : []),
    ...(place ? [`a.${q(r.col(AREA, "name"))} AS "${PLACE}"`] : []),
  ];
  const join = place ? `\nLEFT JOIN ${r.table(AREA)} a ON a."OBJECTID" = o.${q(r.col(OBS, "namedAreaObjectId"))}` : "";
  const alive = has(r, OBS, "deleted") ? `\nWHERE o.${q(r.col(OBS, "deleted"))} IS NULL` : "";
  return { ...obsData(r, name), text: `SELECT o.*, ${more.join(", ")}\nFROM ${r.table(OBS)} o${join}${alive}` };
}

function standardData(r: Resolver, s: Standard, name: string): AskData {
  const made = (columns: string[]): DataDef => {
    if (s.kind === OBS) return observations(r, name, columns);
    if (s.kind === IMG) {
      // 画像カタログは要る列だけ（期間は撮像日時）
      const base = imageColumns(r);
      const extra = columns.map(q).filter((c) => !base.includes(c));
      return { name, lang: "sql", text: `SELECT ${[...base, ...extra].join(", ")} FROM ${r.table(IMG)}`, key: r.col(IMG, "id"), time: r.col(IMG, "acquired") };
    }
    return plainData(r, s.kind, name, "id", s.time);
  };
  const shape = shapeOf(s.kind);
  return { name, about: s.about, columns: standardColumns(r, s), shape, placed: Boolean(shape), table: s.kind, made };
}

/** 表をそのまま（消した記録を除くだけで）読む問いか。 */
function plainRead(r: Resolver, kind: string, text: string): boolean {
  const flat = (t: string) => t.trim().replace(/\s+/g, " ").toLowerCase();
  const from = ` from ${r.table(kind)}`;
  const t = flat(text);
  const at = t.indexOf(flat(from));
  if (at < 0 || !/^select\b/.test(t) || /\b(join|group by|distinct|limit|union|case|count)\b/.test(t)) return false;
  const rest = t.slice(at + flat(from).length + 1).trim();
  return rest === "" || rest === flat(notDeleted(r, kind));
}

/** MIKAGE の表と同じもの（そのまま読む問いか、ここで足した地名・大分類つきの観測記録）か。 */
const sameRead = (r: Resolver, kind: string, text: string): boolean => plainRead(r, kind, text) || (kind === OBS && text === observations(r, "", [PLACE]).text);

const HIDDEN = /^(OBJECTID|GLOBALID|FID|ID|SHAPE.*)$|_ID$|_OBJECTID$|_URL$|_PATH$|_FILE$|^(NOTE|PIXEL_[XY])$/i;
const PLACED = /^SHAPE$|^(LON|LNG|LONGITUDE|経度|PLACE_NAME|地名|NAMED_AREA_ID)$/i;

/** ダッシュボードのデータの列（MIKAGE の表の属性なら画面の言葉で。同じ言葉が 2 つになるなら列の名前のまま）。 */
function ownColumns(r: Resolver, own: OwnData, kinds: string[]): AskColumn[] {
  const labels = new Map<string, string>();
  for (const k of kinds) for (const f of TABLES[k]?.fields ?? []) {
    const name = (f.role ? r.col(k, f.role) : f.name).toUpperCase();
    if (f.alias && !labels.has(name)) labels.set(name, f.alias);
  }
  const shown = own.columns.filter((c) => !HIDDEN.test(c)).slice(0, MAX_ASK_COLUMNS);
  const said = shown.map((c) => labels.get(c.toUpperCase()) ?? c);
  return shown.map((column, i) => ({
    name: said.indexOf(said[i]) === said.lastIndexOf(said[i]) ? said[i] : column, column, kind: own.kinds[column] ?? "other",
  }));
}

/**
 * 見せるデータ: ダッシュボードのデータ（読めているもの）と、設定ファイルにある MIKAGE の表。ダッシュボードに同じ表をそのまま読む
 * データがあれば 1 つにまとめ、選んだ列がそのデータにあればそれを使う（dataFor）。
 */
export function askData(r: Resolver, owns: OwnData[], tables: { name: string; kind: string }[]): AskData[] {
  const out: AskData[] = [];
  const plain = new Set<string>();
  const standard = STANDARD.filter((s) => r.has(s.kind));
  for (const own of owns) {
    const names = referenced(own.def.text, tables.map((t) => t.name));
    const kinds = tables.filter((t) => names.includes(t.name)).map((t) => t.kind);
    if (standard.some((s) => sameRead(r, s.kind, own.def.text))) {
      plain.add(own.def.name);
      continue;
    }
    const columns = ownColumns(r, own, kinds);
    if (!columns.length) continue;
    const first = kinds.length === 1 ? kinds[0] : "";
    out.push({
      name: own.def.name, about: kinds.length ? `ダッシュボードのデータ（${[...new Set(kinds.map((k) => TABLES[k]?.title ?? k))].join("・")}から）` : "ダッシュボードのデータ",
      columns, shape: own.columns.includes("SHAPE") ? shapeOf(first) : "", placed: own.columns.some((c) => PLACED.test(c)), table: "", made: null,
    });
  }
  const taken = new Set(owns.filter((o) => !plain.has(o.def.name)).map((o) => o.def.name));
  for (const s of standard) {
    // 画面の人が別の問いに同じ名前を付けていれば、分かる名前に
    let name = s.name;
    for (let n = 2; taken.has(name); n++) name = `${s.name}${n}`;
    const d = standardData(r, s, name);
    if (d.columns.length) out.push(d);
  }
  return out.slice(0, MAX_ASK_DATA);
}

/** 選んだデータと列に使うデータ: ダッシュボードにあればその名前（had）、なければ足すもの（add）。 */
export function dataFor(d: AskData, columns: string[], owns: OwnData[], r: Resolver): { had: string; add: DataDef | null } {
  if (!d.made) return { had: d.name, add: null };
  const add = d.made(columns);
  const has = (o: OwnData) => columns.every((c) => o.columns.some((x) => x.toUpperCase() === c.toUpperCase()));
  const same = owns.find((o) => o.def.text === add.text) ?? owns.find((o) => sameRead(r, d.table, o.def.text) && has(o));
  return same ? { had: same.def.name, add: null } : { had: "", add };
}
