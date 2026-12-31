// 設定ファイルの analysisTables: MIKAGE の表のほかに読む表（データベースのビューを公開したサービスなど。読むだけ）。
// サービスの URL（…/FeatureServer・…/MapServer）は中のレイヤーと表をすべて、レイヤーの URL（…/FeatureServer/3）はそれだけ。
// SQL での名前はサービスでのレイヤーの名前（所有者の「MIKAGE.」は外す）。

/** 設定ファイルの analysisTables の 1 つ。 */
export interface ExtraEntry {
  /** サービスかレイヤーの URL（クエリ・末尾の / なし）。 */
  url: string;
  /** サービスの URL（中のレイヤーと表をすべて）か。 */
  service: boolean;
  /** SQL での名前（レイヤーの URL だけ。"" はレイヤーの名前）。 */
  name: string;
  /** 題名（"" はサービスの名前）。 */
  label: string;
  /** 分析の条件にいつも足す where。 */
  where: string | null;
  /** 設定ファイルのどこか（例 analysisTables[0]）。 */
  at: string;
}

/** 読む表（サービスを開いたあと）。 */
export interface ExtraSource {
  url: string;
  /** SQL での名前の元（ほかと重なれば _2 …）。 */
  name: string;
  title: string;
  where: string | null;
  at: string;
}

const SERVICE_URL = /^https?:\/\/[^\s?#]+\/(?:FeatureServer|MapServer)$/i;
const LAYER_URL = /^https?:\/\/[^\s?#]+\/(?:FeatureServer|MapServer)\/\d+$/i;
/** SQL の名前に使える文字（SQLite が引用符なしで読める: 文字・数字・_）。 */
const NOT_NAME = /[^\p{L}\p{M}\p{N}_]+/gu;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const clean = (url: string) => url.trim().split(/[?#]/)[0].replace(/\/+$/, "");

/** 設定ファイルの analysisTables（読めないものは problems に理由を足して飛ばす）。 */
export function extraEntries(value: unknown, problems: string[]): ExtraEntry[] {
  if (value === undefined || value === null) return [];
  const list = Array.isArray(value) ? value : [value];
  const out: ExtraEntry[] = [];
  const seen = new Set<string>();
  list.forEach((v, i) => {
    const at = Array.isArray(value) ? `analysisTables[${i}]` : "analysisTables";
    const raw = typeof v === "string" ? v : isObj(v) && typeof v.url === "string" ? v.url : null;
    if (raw === null) return problems.push(`${at} は URL か { "url", "name", "label", "where" } で指定（無視）`);
    const url = clean(raw);
    const service = SERVICE_URL.test(url);
    if (!service && !LAYER_URL.test(url)) return problems.push(`${at} は …/FeatureServer（サービス内のすべて）か …/FeatureServer/3（そのレイヤーのみ）の URL で指定（無視）`);
    if (seen.has(url.toLowerCase())) return;
    seen.add(url.toLowerCase());
    const o = isObj(v) ? v : {};
    let name = typeof o.name === "string" ? o.name.trim() : "";
    if (name && service) {
      problems.push(`${at}.name はレイヤーの URL のときのみ使用可能（サービスの中の表はレイヤーの名前。無視）`);
      name = "";
    } else if (name && sqlName(name) !== name) {
      problems.push(`${at}.name「${name}」は文字・数字・_ のみで、先頭は数字以外（${sqlName(name)} として読み込み）`);
      name = sqlName(name);
    }
    const label = typeof o.label === "string" ? o.label.trim() : "";
    const where = typeof o.where === "string" && o.where.trim() ? o.where.trim() : null;
    out.push({ url, service, name, label, where, at });
  });
  return out;
}

/** レイヤーの名前から SQL での名前（所有者「MIKAGE.」を外し、文字・数字・_ 以外は _）。 */
export function sqlName(layerName: string): string {
  const last = layerName.trim().split(".").filter(Boolean).pop() ?? "";
  let name = last.replace(NOT_NAME, "_").replace(/^_+|_+$/g, "");
  if (!name) return "TABLE";
  if (!/^[\p{L}_]/u.test(name)) name = `T_${name}`;
  return name;
}

/** サービスの名前（…/services/フォルダ/名前/FeatureServer の「名前」）。 */
export function serviceName(url: string): string {
  const parts = url.split("/");
  const i = parts.findIndex((p) => /^(FeatureServer|MapServer)$/i.test(p));
  return i > 0 ? decodeURIComponent(parts[i - 1]) : url;
}

/** サービスの情報の中で、表として読むもの（グループ・ラスター・注記のレイヤーは除く）。並びはレイヤーの番号の順。 */
function readable(item: unknown): item is { id: number; name: string } {
  if (!isObj(item) || typeof item.id !== "number" || typeof item.name !== "string") return false;
  if (Array.isArray(item.subLayerIds) && item.subLayerIds.length) return false;
  const type = typeof item.type === "string" ? item.type.toLowerCase() : "";
  return !/group|raster|annotation|dimension/.test(type);
}

/**
 * analysisTables を表にする: サービスはその情報（layers・tables）を聞いて中をすべて、名前のないレイヤーはその情報を聞いて名前を。
 * MIKAGE の表と同じ URL は飛ばす（設定ファイルの表の名前 TBL_… で読む）。聞けなかったものは problems に。
 */
export async function expandExtra(entries: ExtraEntry[], ask: (url: string) => Promise<Record<string, any>>, known: Set<string>,
  problems: string[]): Promise<ExtraSource[]> {
  const out: ExtraSource[] = [];
  const seen = new Set(known);
  const add = (s: ExtraSource) => {
    if (seen.has(s.url.toLowerCase())) return;
    seen.add(s.url.toLowerCase());
    out.push(s);
  };
  const answers = await Promise.all(entries.map(async (e) => {
    if (!e.service && e.name && e.label) return null;
    try { return await ask(e.url); } catch (err) {
      problems.push(`${e.at}（${e.url}）の${e.service ? "サービス" : "レイヤー"}の情報の取得に失敗: ${(err as Error).message}`);
      return undefined;
    }
  }));
  entries.forEach((e, i) => {
    const info = answers[i];
    if (info === undefined) return;
    const service = serviceName(e.url);
    if (!e.service) {
      const layer = typeof info?.name === "string" ? info.name : "";
      add({ url: e.url, name: e.name || sqlName(layer || `${service}_${e.url.split("/").pop()}`), title: `${e.label || layer || e.url.split("/").pop()}（${service}）`, where: e.where, at: e.at });
      return;
    }
    const items = [...(Array.isArray(info?.layers) ? info.layers : []), ...(Array.isArray(info?.tables) ? info.tables : [])].filter(readable)
      .sort((a, b) => a.id - b.id);
    if (!items.length) problems.push(`${e.at}（${e.url}）に読み込み可能なレイヤー・表なし`);
    for (const it of items) add({ url: `${e.url}/${it.id}`, name: sqlName(it.name), title: `${it.name}（${e.label || service}）`, where: e.where, at: `${e.at}/${it.id}` });
  });
  return out;
}
