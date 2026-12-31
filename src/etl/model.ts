// 空間 ETL の組み立て（JSON の版 1）。決まりは QGIS_SKYWATCH の docs/spatial-etl.md と mikage/core/spatial_etl.py（実行部）。
// ここは画面が使う形と言葉だけ（DOM なし。単体のテストが読む）。組み立ての問題を決めるのは MIKAGE（窓口 check）で、
// ここの checkLocal は MIKAGE なしでも出せる、線のつながりだけの目安。

export const FORMAT = "mikage-spatial-etl";
export const VERSION = 1;

export type Kind =
  | "read" | "filter" | "fields" | "calc" | "xy" | "project" | "buffer" | "centroid" | "dissolve" | "clip" | "dedupe" | "stats"
  | "merge" | "join" | "spatialjoin" | "write";
export type ParamType = "date" | "number" | "text" | "choice";

export interface Param {
  name: string;
  type: ParamType;
  default?: string | number;
  label?: string;
  key?: string;
  choices?: string[];
}

export interface Pos {
  x: number;
  y: number;
}

/** 部品（種類ごとの設定はそのまま持つ）。 */
export interface EtlNode {
  id: string;
  kind: Kind;
  label?: string;
  pos?: Pos;
  inputs?: Record<string, string | string[]>;
  [key: string]: unknown;
}

export interface Pipeline {
  format: string;
  version: number;
  name: string;
  description?: string;
  params: Param[];
  nodes: EtlNode[];
}

/** 部品の群（左の棚の見出しと色）。 */
export type Group = "read" | "change" | "unite" | "spatial" | "write";
export const GROUPS: { id: Group; label: string; color: string }[] = [
  { id: "read", label: "読み込み", color: "#2563eb" },
  { id: "change", label: "変換", color: "#16a34a" },
  { id: "unite", label: "統合", color: "#d97706" },
  { id: "spatial", label: "空間結合", color: "#7c3aed" },
  { id: "write", label: "書き出し", color: "#dc2626" },
];
export const GROUP_COLOR = Object.fromEntries(GROUPS.map((g) => [g.id, g.color])) as Record<Group, string>;

/** 種類 → 口（one: 1 つ、many: 2 つ以上）・名前・群・動かす ArcGIS の道具（右の欄の下に出す）。実行部の KINDS と同じ口と名前。 */
export const KINDS: Record<Kind, { ports: Record<string, "one" | "many">; label: string; group: Group; tool: string }> = {
  read: { ports: {}, label: "読み込み", group: "read", tool: "Export Features・Export Table（試し実行は先頭から指定の行数まで）" },
  filter: { ports: { in: "one" }, label: "絞り込み", group: "change", tool: "Export Features（where）" },
  fields: { ports: { in: "one" }, label: "列", group: "change", tool: "列の対応（Field Mappings）" },
  calc: { ports: { in: "one" }, label: "計算列", group: "change", tool: "Calculate Field（Arcade）" },
  xy: { ports: { in: "one" }, label: "緯度経度の列から点", group: "change", tool: "XY Table To Point" },
  project: { ports: { in: "one" }, label: "座標系", group: "change", tool: "Export Features（出力の座標系）" },
  buffer: { ports: { in: "one" }, label: "バッファ", group: "change", tool: "Pairwise Buffer" },
  centroid: { ports: { in: "one" }, label: "重心", group: "change", tool: "カーソル（Feature To Point は Advanced のため）" },
  dissolve: { ports: { in: "one" }, label: "ディゾルブ", group: "change", tool: "Pairwise Dissolve" },
  clip: { ports: { in: "one", clip: "one" }, label: "クリップ", group: "change", tool: "Pairwise Clip" },
  dedupe: { ports: { in: "one" }, label: "重複を除外", group: "change", tool: "カーソル（Delete Identical は Advanced のため）" },
  stats: { ports: { in: "one" }, label: "集計", group: "change", tool: "Statistics（列は SUM_列・FREQUENCY）" },
  merge: { ports: { in: "many" }, label: "縦に結合", group: "unite", tool: "Merge" },
  join: { ports: { target: "one", join: "one" }, label: "属性で結合", group: "unite", tool: "カーソル（キーで結合）" },
  spatialjoin: { ports: { target: "one", join: "one" }, label: "空間結合", group: "spatial", tool: "Spatial Join" },
  write: { ports: { in: "one" }, label: "書き出し", group: "write", tool: "編集のセッション 1 つで削除・追加・更新（存在しない表は作成）" },
};

export const PORT_WORD: Record<string, string> = { in: "入力", clip: "切り抜く形", target: "対象（行が残る側）", join: "結合するもの" };

export const PARAM_TYPES: [ParamType, string][] = [["date", "日時"], ["number", "数"], ["text", "文字"], ["choice", "選択肢"]];
export const FIELD_TYPES = ["TEXT", "LONG", "SHORT", "DOUBLE", "FLOAT", "DATE", "BIGINTEGER"] as const;
export const STATS: [string, string][] = [
  ["COUNT", "数"], ["SUM", "合計"], ["MEAN", "平均"], ["MIN", "最小"], ["MAX", "最大"], ["FIRST", "最初"], ["LAST", "最後"],
  ["RANGE", "範囲"], ["STD", "標準偏差"], ["MEDIAN", "中央値"], ["UNIQUE", "種類の数"],
];
/** 空間結合の 1 対 1 のまとめ方。 */
export const MERGE_RULES: [string, string][] = [
  ["FIRST", "最初の値"], ["LAST", "最後の値"], ["SUM", "合計"], ["MEAN", "平均"], ["MIN", "最小"], ["MAX", "最大"], ["COUNT", "数"],
  ["JOIN", "連結した文字"], ["MEDIAN", "中央値"], ["STD", "標準偏差"], ["RANGE", "範囲"],
];
export const RELATIONS: [string, string][] = [
  ["intersects", "交差"], ["within", "内側にある"], ["contains", "含む"], ["near", "距離内"], ["closest", "最寄り"],
];
export const UNITS: [string, string][] = [["Meters", "m"], ["Kilometers", "km"], ["NauticalMiles", "海里"], ["Feet", "フィート"], ["Miles", "マイル"]];
export const WRITE_MODES: [string, string][] = [["replace", "入れ替え（内容を削除して追加）"], ["append", "追加"], ["upsert", "キーで更新（なければ追加）"]];
export const FILE_FORMATS: [string, string][] = [["gdb", "ファイル ジオデータベース"], ["shp", "シェープファイル"], ["csv", "CSV"], ["xlsx", "Excel"], ["geojson", "GeoJSON"]];
export const RESULT_FORMATS: [string, string][] = [["csv", "CSV"], ["xlsx", "Excel"], ["geojson", "GeoJSON"]];
export const GEOMETRIES: [string, string][] = [["POINT", "点"], ["MULTIPOINT", "マルチポイント"], ["POLYLINE", "線"], ["POLYGON", "面"]];

/** 左の棚の 1 つ（同じ種類でも初めの設定が違うものがある: 読む 4 つ・空間結合 2 つ・書く 3 つ）。 */
export interface Shelf {
  id: string;
  label: string;
  group: Group;
  kind: Kind;
  title?: string;
  make: (ctx: { sde: string; folder: string }) => Partial<EtlNode>;
}

export const SHELF: Shelf[] = [
  { id: "read-mikage", label: "MIKAGE の表", group: "read", kind: "read", title: "MIKAGE の表を SDE から直接読み込み（Web ツールは呼び出した人のトークンを保持しないため）",
    make: ({ sde }) => ({ source: { type: "sde", connection: sde, name: "" }, mikage: undefined }) },
  { id: "read-sde", label: "SDE（フィーチャクラス・表）", group: "read", kind: "read", make: ({ sde }) => ({ source: { type: "sde", connection: sde, name: "" } }) },
  { id: "read-file", label: "ファイル（gdb・shp・csv・xlsx・GeoJSON）", group: "read", kind: "read", make: ({ folder }) => ({ source: { type: "file", folder, path: "" } }) },
  { id: "read-service", label: "フィーチャサービス", group: "read", kind: "read", title: "ArcGIS Pro のサインインで読み込み。アクセス制限のあるサービスを Web ツールで読み込むには、実行時の値にトークンが必要",
    make: () => ({ source: { type: "service", url: "" } }) },
  { id: "filter", label: "絞り込み", group: "change", kind: "filter", make: () => ({ where: "" }) },
  { id: "fields", label: "列（選択・名前・型）", group: "change", kind: "fields", make: () => ({ fields: [] }) },
  { id: "calc", label: "計算列", group: "change", kind: "calc", make: () => ({ field: "", type: "TEXT", expression: "" }) },
  { id: "xy", label: "緯度経度の列から点", group: "change", kind: "xy", make: () => ({ x: "", y: "", wkid: 4326 }) },
  { id: "project", label: "座標系", group: "change", kind: "project", make: () => ({ wkid: 6668 }) },
  { id: "buffer", label: "バッファ", group: "change", kind: "buffer", make: () => ({ distance: 100, unit: "Meters", dissolve: false }) },
  { id: "centroid", label: "重心", group: "change", kind: "centroid", make: () => ({ inside: true }) },
  { id: "dissolve", label: "ディゾルブ", group: "change", kind: "dissolve", make: () => ({ fields: [], stats: [] }) },
  { id: "clip", label: "クリップ", group: "change", kind: "clip", make: () => ({}) },
  { id: "dedupe", label: "重複を除外", group: "change", kind: "dedupe", make: () => ({ fields: [] }) },
  { id: "stats", label: "集計", group: "change", kind: "stats", make: () => ({ groupBy: [], stats: [{ field: "OBJECTID", stat: "COUNT" }] }) },
  { id: "merge", label: "縦に結合（列の対応）", group: "unite", kind: "merge", make: () => ({}) },
  { id: "join", label: "属性で結合（キー）", group: "unite", kind: "join", make: () => ({ targetKey: "", joinKey: "", fields: [], mode: "one", keepAll: true }) },
  { id: "spatialjoin", label: "空間結合（交差・内側・距離内）", group: "spatial", kind: "spatialjoin",
    make: () => ({ relation: "intersects", mode: "one", keepAll: true, fields: [], count: true }) },
  { id: "closest", label: "最寄り", group: "spatial", kind: "spatialjoin",
    make: () => ({ label: "最寄り", relation: "closest", distance: 50, unit: "Kilometers", mode: "one", keepAll: true, fields: [], count: false, distanceField: "NEAR_DIST" }) },
  { id: "write-sde", label: "SDE に書き出し", group: "write", kind: "write", make: ({ sde }) => ({ target: { type: "sde", connection: sde, name: "" }, mode: "replace" }) },
  { id: "write-file", label: "ファイルに書き出し", group: "write", kind: "write", make: ({ folder }) => ({ target: { type: "file", folder, format: "csv", name: "" }, mode: "replace" }) },
  { id: "write-result", label: "結果として出力", group: "write", kind: "write", title: "Web ツールの出力ファイル（呼び出し元が受け取り）", make: () => ({ target: { type: "result", format: "csv" } }) },
];

// ---- 組み立ての基本 ---------------------------------------------------------------------------------------

export function emptyPipeline(name = "新しい組み立て"): Pipeline {
  return { format: FORMAT, version: VERSION, name, description: "", params: [], nodes: [] };
}

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);

/** 部品の名前（label がなければ種類の名前）。 */
export function nodeLabel(n: EtlNode): string {
  return text(n.label) || KINDS[n.kind]?.label || n.id;
}

/** 部品の入力（口・部品の id）を口の順に。 */
export function inputsOf(n: EtlNode): [string, string][] {
  const out: [string, string][] = [];
  const ports = KINDS[n.kind]?.ports ?? {};
  for (const port of Object.keys(ports)) {
    const v = n.inputs?.[port];
    for (const one of Array.isArray(v) ? v : [v]) if (typeof one === "string" && one) out.push([port, one]);
  }
  return out;
}

/** 新しい部品の id（種類の頭文字と番号。組み立ての中で重ならない）。 */
export function newId(p: Pipeline, kind: Kind): string {
  const used = new Set(p.nodes.map((n) => n.id));
  for (let i = 1; ; i++) {
    const id = `${kind}${i}`;
    if (!used.has(id)) return id;
  }
}

/** 部品を足した組み立て。 */
export function addNode(p: Pipeline, shelf: Shelf, pos: Pos, ctx: { sde: string; folder: string }): { pipeline: Pipeline; id: string } {
  const id = newId(p, shelf.kind);
  const made = shelf.make(ctx);
  const node: EtlNode = { id, kind: shelf.kind, ...clean(made), pos: { x: Math.round(pos.x), y: Math.round(pos.y) } };
  return { pipeline: { ...p, nodes: [...p.nodes, node] }, id };
}

/** undefined の鍵を除く（JSON に出さない）。 */
function clean<T extends Record<string, unknown>>(v: T): T {
  return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined)) as T;
}

/** 部品を消した組み立て（その部品への線も外す）。 */
export function removeNodes(p: Pipeline, ids: Set<string>): Pipeline {
  const nodes = p.nodes.filter((n) => !ids.has(n.id)).map((n) => {
    if (!n.inputs) return n;
    const inputs: Record<string, string | string[]> = {};
    for (const [port, v] of Object.entries(n.inputs)) {
      if (Array.isArray(v)) {
        const kept = v.filter((x) => !ids.has(x));
        if (kept.length) inputs[port] = kept;
      } else if (typeof v === "string" && v && !ids.has(v)) inputs[port] = v;
    }
    return { ...n, inputs };
  });
  return { ...p, nodes };
}

/** 部品の設定を変えた組み立て。 */
export function patchNode(p: Pipeline, id: string, patch: Partial<EtlNode>): Pipeline {
  return { ...p, nodes: p.nodes.map((n) => (n.id === id ? clean({ ...n, ...patch } as EtlNode) : n)) };
}

/** source から target の口 port へ線を引けるか（理由。引けるなら ""）。 */
export function connectProblem(p: Pipeline, source: string, target: string, port: string): string {
  if (source === target) return "同じ部品への接続は不可";
  const s = p.nodes.find((n) => n.id === source);
  const t = p.nodes.find((n) => n.id === target);
  if (!s || !t) return "部品なし";
  if (s.kind === "write") return "書き出しの部品の先への接続は不可";
  if (!(port in (KINDS[t.kind]?.ports ?? {}))) return "該当する入力なし";
  // 輪にならないか: target から下流をたどって source に着くなら輪
  const down = new Map<string, string[]>();
  for (const n of p.nodes) for (const [, src] of inputsOf(n)) down.set(src, [...(down.get(src) ?? []), n.id]);
  const seen = new Set<string>();
  const stack = [target];
  while (stack.length) {
    const i = stack.pop()!;
    if (i === source) return "線が循環";
    if (seen.has(i)) continue;
    seen.add(i);
    stack.push(...(down.get(i) ?? []));
  }
  return "";
}

/** 線を引いた組み立て（1 つの口は付け替え、many の口は足す）。 */
export function connect(p: Pipeline, source: string, target: string, port: string): Pipeline {
  return {
    ...p,
    nodes: p.nodes.map((n) => {
      if (n.id !== target) return n;
      const how = KINDS[n.kind].ports[port];
      const inputs = { ...(n.inputs ?? {}) };
      if (how === "many") {
        const now = Array.isArray(inputs[port]) ? (inputs[port] as string[]) : typeof inputs[port] === "string" && inputs[port] ? [inputs[port] as string] : [];
        if (!now.includes(source)) inputs[port] = [...now, source];
      } else inputs[port] = source;
      return { ...n, inputs };
    }),
  };
}

/** 線を外した組み立て。 */
export function disconnect(p: Pipeline, source: string, target: string, port: string): Pipeline {
  return {
    ...p,
    nodes: p.nodes.map((n) => {
      if (n.id !== target || !n.inputs) return n;
      const inputs = { ...n.inputs };
      const v = inputs[port];
      if (Array.isArray(v)) {
        const kept = v.filter((x) => x !== source);
        if (kept.length) inputs[port] = kept;
        else delete inputs[port];
      } else if (v === source) delete inputs[port];
      return { ...n, inputs };
    }),
  };
}

/** 鍵を並べ替えた JSON（同じ中身なら同じ文字）。 */
function stable(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stable);
  if (isObj(v)) return Object.fromEntries(Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => [k, stable(v[k])]));
  return v;
}

/** 同じ組み立てかの目印（部品の位置 pos を除いた JSON。試し実行が今の組み立てのものかを比べる）。 */
export function pipelineKey(p: Pipeline): string {
  return JSON.stringify(stable({ ...p, nodes: p.nodes.map(({ pos: _pos, ...rest }) => rest) }));
}

/** ファイルに保存する JSON（位置つき。読みやすく字下げ）。 */
export function pipelineText(p: Pipeline): string {
  const { format: _format, version: _version, ...rest } = p;
  return JSON.stringify({ format: FORMAT, version: VERSION, ...rest }, null, 2) + "\n";
}

/** 開いたファイルの組み立て（形が違えば理由を投げる）。位置のない部品は並べる。 */
export function parsePipeline(textValue: string): Pipeline {
  let v: unknown;
  try {
    v = JSON.parse(textValue.replace(/^\uFEFF/, ""));
  } catch (e) {
    throw new Error(`JSON として読み込み不可（${(e as Error).message}）`);
  }
  if (!isObj(v)) throw new Error("組み立ての JSON（オブジェクト）以外の形式");
  if (v.format !== undefined && v.format !== FORMAT) throw new Error(`空間 ETL の組み立て以外のファイル（format: ${String(v.format)}）`);
  if (typeof v.version === "number" && v.version > VERSION) throw new Error(`組み立ての版 ${v.version} はこの画面（版 ${VERSION}）より新しい`);
  if (!Array.isArray(v.nodes)) throw new Error("部品（nodes）なし");
  const nodes: EtlNode[] = [];
  for (const [i, n] of v.nodes.entries()) {
    if (!isObj(n) || typeof n.id !== "string" || !n.id) throw new Error(`${i + 1} 番目の部品に id なし`);
    if (!(String(n.kind) in KINDS)) throw new Error(`部品 ${n.id} の種類「${String(n.kind)}」は未対応`);
    nodes.push(n as unknown as EtlNode);
  }
  const p: Pipeline = {
    ...(v as unknown as Pipeline),
    format: FORMAT,
    version: VERSION,
    name: text(v.name) || "無題の組み立て",
    params: Array.isArray(v.params) ? (v.params.filter(isObj) as unknown as Param[]) : [],
    nodes,
  };
  return layoutMissing(p);
}

/** 位置のない部品を、つながりの深さで左から右へ並べる。 */
export function layoutMissing(p: Pipeline): Pipeline {
  if (p.nodes.every((n) => n.pos && Number.isFinite(n.pos.x) && Number.isFinite(n.pos.y))) return p;
  const byId = new Map(p.nodes.map((n) => [n.id, n]));
  const depth = new Map<string, number>();
  const depthOf = (id: string, seen: Set<string>): number => {
    if (depth.has(id)) return depth.get(id)!;
    if (seen.has(id)) return 0;
    seen.add(id);
    const n = byId.get(id);
    const d = n ? Math.max(-1, ...inputsOf(n).map(([, s]) => depthOf(s, seen))) + 1 : 0;
    depth.set(id, d);
    return d;
  };
  const rows = new Map<number, number>();
  return {
    ...p,
    nodes: p.nodes.map((n) => {
      if (n.pos && Number.isFinite(n.pos.x) && Number.isFinite(n.pos.y)) return n;
      const d = depthOf(n.id, new Set());
      const r = rows.get(d) ?? 0;
      rows.set(d, r + 1);
      return { ...n, pos: { x: 40 + d * 340, y: 40 + r * 140 } };
    }),
  };
}

// ---- 実行時の値・Web ツールの名前（実行部の param_key・tool_name と同じ決め方） ----------------------------

const FIELD_NAME = /^[A-Za-z][A-Za-z0-9_]{0,29}$/;
export const fieldNameOk = (v: unknown): boolean => typeof v === "string" && FIELD_NAME.test(v);

/** Web ツールの k 番めの入力の名前（submitJob に渡す名前）: key、なければ英数字の name、なければ param<k+1>。 */
export function paramKey(p: Pipeline, k: number): string {
  const taken = new Set<string>();
  let out = "";
  for (const [j, x] of p.params.slice(0, k + 1).entries()) {
    let key = fieldNameOk(x.key) ? x.key! : fieldNameOk(x.name) ? x.name : "";
    key = key || `param${j + 1}`;
    if (taken.has(key.toLowerCase()) || key.toLowerCase() === "report" || /^r\d+$/.test(key.toLowerCase())) key = `param${j + 1}`;
    taken.add(key.toLowerCase());
    out = key;
  }
  return out;
}

/** 組み立ての名前から Web ツール（サービス）の名前（英数字と _。空なら MikageEtl）。 */
export function toolName(name: string): string {
  let s = (name || "").replace(/[^A-Za-z0-9_]/g, "_").replace(/^_+|_+$/g, "");
  s = s.replace(/_+/g, "_");
  if (!s) return "MikageEtl";
  if (!/^[A-Za-z]/.test(s)) s = "MikageEtl_" + s;
  return s.slice(0, 120);
}

/** Web ツールの出力ファイル（「結果として返す」部品ごとに r1・r2…）。 */
export function resultOutputs(p: Pipeline): { node: string; key: string; label: string }[] {
  return p.nodes
    .filter((n) => n.kind === "write" && isObj(n.target) && (n.target as Record<string, unknown>).type === "result")
    .map((n, k) => ({ node: n.id, key: `r${k + 1}`, label: nodeLabel(n) }));
}

/** 実行時の値の既定の表示（日時の空は「実行した時刻」）。 */
export function defaultText(x: Param): string {
  if (x.default === undefined || x.default === null || x.default === "") return x.type === "date" ? "空 = 実行した時刻" : "（なし）";
  return String(x.default);
}

// ---- 部品の見出し（図の中の 2 行め） ------------------------------------------------------------------

const word = (list: [string, string][], v: unknown): string => list.find(([k]) => k === v)?.[1] ?? String(v ?? "");
const names = (v: unknown): string[] =>
  Array.isArray(v) ? v.map((x) => (isObj(x) ? text(x.as) || text(x.name) || text(x.field) : text(x))).filter(Boolean) : [];

type Settings = Record<string, unknown>;
const columnsText = (v: unknown, none: string) => names(v).join(", ") || none;
const unitText = (s: Settings) => word(UNITS, s.unit ?? "Meters");
/** 結合の「1 対多 + 足す列」。 */
const joinedText = (s: Settings) => `${s.mode === "many" ? "1 対多" : "1 対 1"}${names(s.fields).length ? ` + ${names(s.fields).join(", ")}` : ""}`;

function sourceText(src: Settings): string {
  if (src.type === "sde") return text(src.name) || "（表を選択）";
  if (src.type === "file") return [text(src.path), text(src.layer)].filter(Boolean).join(" ▸ ") || "（ファイルを選択）";
  if (src.type === "service") return text(src.url).replace(/^https?:\/\/[^/]+/, "") || "（URL を入力）";
  return "";
}

function targetText(t: Settings, mode: unknown): string {
  if (t.type === "sde") return `${text(t.name) || "（表の名前）"}・${word(WRITE_MODES, mode).replace(/（.*$/, "")}`;
  if (t.type === "file") return `${text(t.name) || "（名前）"}.${t.format === "gdb" ? `gdb ▸ ${text(t.layer)}` : String(t.format ?? "")}`;
  if (t.type === "result") return `Web ツールの出力（${String(t.format ?? "")}）`;
  return "";
}

function statsText(s: Settings): string {
  const list = (Array.isArray(s.stats) ? s.stats : []).map((x) => (isObj(x) ? `${word(STATS, x.stat)}(${text(x.field)})` : ""));
  return [names(s.groupBy).join(", "), list.join(", ")].filter(Boolean).join(" ごと ") || "（集計を選択）";
}

function spatialText(s: Settings): string {
  const far = (s.relation === "near" || s.relation === "closest") && s.distance !== undefined && s.distance !== "";
  return `${word(RELATIONS, s.relation)}${far ? `・${s.distance} ${unitText(s)}まで` : ""}・${joinedText(s)}`;
}

const SUMMARY: { [K in EtlNode["kind"]]: (s: Settings, n: EtlNode) => string } = {
  read: (s) => sourceText(isObj(s.source) ? s.source : {}),
  filter: (s) => text(s.where) || "（条件を入力）",
  fields: (s) => columnsText(s.fields, "（列を選択）"),
  calc: (s) => `${text(s.field) || "？"} = ${text(s.expression) || "…"}`,
  xy: (s) => `${text(s.x) || "X"} / ${text(s.y) || "Y"}（${s.wkid ?? 4326}）`,
  project: (s) => `WKID ${s.wkid ?? ""}`,
  buffer: (s) => `${s.distance ?? ""} ${unitText(s)}${s.dissolve ? "・統合" : ""}`,
  centroid: (s) => (s.inside === false ? "形の重心" : "形の内側の点"),
  dissolve: (s) => columnsText(s.fields, "すべてを 1 つに統合"),
  clip: () => "切り抜く形で切り抜き",
  dedupe: (s) => columnsText(s.fields, "（列を選択）"),
  stats: statsText,
  merge: (_s, n) => `${inputsOf(n).length} つを縦に結合`,
  join: (s) => `${text(s.targetKey) || "？"} = ${text(s.joinKey) || "？"}・${joinedText(s)}`,
  spatialjoin: spatialText,
  write: (s) => targetText(isObj(s.target) ? s.target : {}, s.mode),
};

/** 部品の中身の短い説明（図の部品の下の行）。 */
export const nodeSummary = (n: EtlNode): string => SUMMARY[n.kind]?.(n as Settings, n) ?? "";

/** 部品の種類の見出し（図の部品の上の小さな文字）。 */
export function nodeKindText(n: EtlNode): string {
  const s = n as Record<string, unknown>;
  if (n.kind === "read") {
    const t = isObj(s.source) ? s.source.type : "";
    return t === "sde" ? "SDE" : t === "file" ? "ファイル" : t === "service" ? "フィーチャサービス" : "読み込み";
  }
  if (n.kind === "write") {
    const t = isObj(s.target) ? s.target.type : "";
    return t === "sde" ? "SDE に書き出し" : t === "file" ? "ファイルに書き出し" : t === "result" ? "結果として出力" : "書き出し";
  }
  if (n.kind === "spatialjoin" && s.relation === "closest") return "最寄り";
  return KINDS[n.kind].label;
}

/** 部品の群。 */
export const groupOf = (n: EtlNode): Group => KINDS[n.kind]?.group ?? "change";

// ---- 問題（MIKAGE の check の答えと、MIKAGE なしの目安） ---------------------------------------------------

export interface Problem {
  node: string | null;
  message: string;
  level?: "error" | "warn";
}

/** 線のつながりだけの目安（MIKAGE に聞けないとき）。 */
export function checkLocal(p: Pipeline): Problem[] {
  const out: Problem[] = [];
  if (!p.nodes.length) return [{ node: null, message: "部品なし", level: "error" }];
  const used = new Set<string>();
  for (const n of p.nodes) {
    for (const [port, how] of Object.entries(KINDS[n.kind].ports)) {
      const v = n.inputs?.[port];
      const srcs = (Array.isArray(v) ? v : [v]).filter((x): x is string => typeof x === "string" && Boolean(x));
      if (!srcs.length) out.push({ node: n.id, message: `${nodeLabel(n)}: 入力（${PORT_WORD[port] ?? port}）が未接続`, level: "error" });
      else if (how === "many" && srcs.length < 2) out.push({ node: n.id, message: `${nodeLabel(n)}: 縦に結合するには 2 つ以上の接続が必要`, level: "error" });
      for (const x of srcs) used.add(x);
    }
  }
  for (const n of p.nodes) if (n.kind !== "write" && !used.has(n.id)) out.push({ node: n.id, message: `${nodeLabel(n)}: 出力が未接続（書き出しの部品まで線を引く）`, level: "warn" });
  if (!p.nodes.some((n) => n.kind === "write")) out.push({ node: null, message: "書き出しの部品なし", level: "warn" });
  return out;
}

// ---- 試し実行の答え -----------------------------------------------------------------------------------

export interface FieldInfo {
  name: string;
  type?: string;
  alias?: string;
  length?: number;
}

export interface NodeAnswer {
  label?: string;
  kind?: string;
  count?: number;
  limited?: number;
  seconds?: number;
  fields?: FieldInfo[];
  geometry?: string;
  wkid?: number;
  rows?: Record<string, unknown>[];
  features?: { type: string; features: { type: string; properties: Record<string, unknown>; geometry: unknown }[] };
  where?: string;
  dropped?: number | string[];
  matched?: number | string[];
  missing?: string[];
  written?: boolean;
  plan?: string;
  target?: string;
  error?: string;
}

export interface TryAnswer {
  ok: boolean;
  mode?: string;
  seconds?: number;
  values?: Record<string, unknown>;
  messages?: string[];
  results?: unknown[];
  nodes?: Record<string, NodeAnswer>;
  failed?: string;
  error?: string;
  problems?: Problem[];
}
