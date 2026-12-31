// 作業データのファイル（SQLite）: 表ごとに 1 つの SQLite の表（列は MIKAGE の属性名のまま、形状は SHAPE の WKT）と、
// 読んだときのこと（_MIKAGE_TABLES）・ファイルのこと（_MIKAGE_ANALYSIS）。ほかの SQLite の道具でもそのまま開ける。
import { Database, sqlite, type Column } from "../sql/engine";
import { LayerInfo } from "../sql/esri-read";
import { quoteName } from "../sql/text";
import type { Work, WorkTable } from "./store";

export const FORMAT = "mikage-analysis-work";
export const VERSION = 1;
/** 開けるファイルの大きさの上限（バイト）。 */
export const MAX_BYTES = 1024 * 1024 * 1024;

export class WorkFileError extends Error {}

const META = "_MIKAGE_ANALYSIS";
const TABLES = "_MIKAGE_TABLES";
const TABLE_COLUMNS: Column[] = [
  { name: "NAME", type: "TEXT" }, { name: "TITLE", type: "TEXT" }, { name: "KIND", type: "TEXT" }, { name: "URL", type: "TEXT" },
  { name: "CONFIG_WHERE", type: "TEXT" }, { name: "ROLES", type: "TEXT" }, { name: "CONDITION", type: "TEXT" },
  { name: "READ_AT", type: "INTEGER" }, { name: "INFO", type: "TEXT" }, { name: "COLUMNS", type: "TEXT" }, { name: "ROW_COUNT", type: "INTEGER" },
];

/** 作業データを SQLite のファイルのバイトに。 */
export function exportWork(w: Work, config: string, now = Date.now()): Uint8Array {
  const db = new Database();
  try {
    const meta: [string, string][] = [
      ["format", FORMAT], ["version", String(VERSION)], ["savedAt", new Date(now).toISOString()], ["config", config],
      ["note", "MIKAGE 統合データ分析の作業データ。表は MIKAGE の属性名のまま、日時はこの PC の時刻の文字、SHAPE は WGS 84 の WKT"],
    ];
    db.add(META, [{ name: "KEY", type: "TEXT" }, { name: "VALUE", type: "TEXT" }], meta);
    const list = [...w.tables.values()];
    for (const t of list) {
      if (t.name.startsWith("_MIKAGE")) throw new WorkFileError(`表の名前 ${t.name} は使用不可`);
      db.add(t.name, t.columns, t.rows);
    }
    db.add(TABLES, TABLE_COLUMNS, list.map((t) => [
      t.name, t.title, t.kind, t.url, t.where, JSON.stringify(t.roles), t.condition, t.readAt, JSON.stringify(t.info.raw), JSON.stringify(t.columns), t.rows.length,
    ]));
    return sqlite().capi.sqlite3_js_db_export(db.db.pointer as never);
  } finally {
    db.close();
  }
}

/** ファイルのバイトから作業データを（name はファイルの名前）。 */
export function importWork(bytes: Uint8Array, name: string): Work {
  if (bytes.length > MAX_BYTES) throw new WorkFileError(`ファイルのサイズが過大（${Math.round(bytes.length / 1048576).toLocaleString("ja-JP")} MB。1 GB まで）`);
  if (bytes.length < 100 || new TextDecoder().decode(bytes.subarray(0, 15)) !== "SQLite format 3") throw new WorkFileError("SQLite 以外のファイル");
  const s = sqlite();
  const capi = s.capi;
  const db = new s.oo1.DB(":memory:", "c");
  try {
    const p = s.wasm.allocFromTypedArray(bytes);
    const rc = capi.sqlite3_deserialize(db.pointer as never, "main", p as never, bytes.length, bytes.length,
      capi.SQLITE_DESERIALIZE_FREEONCLOSE | capi.SQLITE_DESERIALIZE_READONLY);
    // 失敗しても、FREEONCLOSE なので SQLite がバッファを解放する（ここで解放すると二重になる）
    if (rc) {
      throw new WorkFileError(`ファイルの読み込みに失敗（${capi.sqlite3_js_rc_str(rc)}）`);
    }
    const rows = (sql: string): unknown[][] => {
      const out: unknown[][] = [];
      const st = db.prepare(sql);
      try {
        while (st.step()) out.push(st.get([]));
      } finally {
        st.finalize();
      }
      return out;
    };
    let meta: Map<string, string>;
    try {
      meta = new Map(rows(`SELECT KEY, VALUE FROM ${META}`).map(([k, v]) => [String(k), String(v)]));
    } catch {
      throw new WorkFileError("MIKAGE 統合データ分析の作業データ以外のファイル（_MIKAGE_ANALYSIS の表なし）");
    }
    if (meta.get("format") !== FORMAT) throw new WorkFileError("MIKAGE 統合データ分析の作業データ以外のファイル");
    if (Number(meta.get("version")) > VERSION) throw new WorkFileError(`新しい版の作業データ（${meta.get("version")}）。このツールの更新が必要`);
    const tables = new Map<string, WorkTable>();
    for (const r of rows(`SELECT ${TABLE_COLUMNS.map((c) => c.name).join(", ")} FROM ${TABLES} ORDER BY rowid`)) {
      const [tname, title, kind, url, where, roles, condition, readAt, info, columns] = r as [string, string, string, string, string | null, string, string, number, string, string];
      const cols = JSON.parse(columns) as Column[];
      if (!Array.isArray(cols) || !cols.length || cols.some((c) => typeof c?.name !== "string")) throw new WorkFileError(`${tname} の列が読み込み不可`);
      const names = cols.map((c) => quoteName(c.name)).join(", ");
      tables.set(String(tname), {
        name: String(tname), title: String(title ?? tname), kind: String(kind ?? ""), url: String(url ?? ""), where: where ? String(where) : null,
        roles: JSON.parse(roles || "{}"), condition: String(condition ?? ""), readAt: Number(readAt) || 0,
        info: new LayerInfo(JSON.parse(info || "{}")), columns: cols, rows: rows(`SELECT ${names} FROM ${quoteName(String(tname))} ORDER BY rowid`),
      });
    }
    const saved = Date.parse(meta.get("savedAt") ?? "");
    return { name, savedAt: Number.isFinite(saved) ? saved : null, tables };
  } finally {
    db.close();
  }
}
