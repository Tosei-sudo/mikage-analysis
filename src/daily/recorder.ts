// 日次の計算の材料の「読んだもの」（reads）: このページが ArcGIS から読んだ答えを、MIKAGE の EsriClient の 1 回分（query_all・ask・
// layer）ごとに覚える（QGIS_SKYWATCH の mikage/core/request/day_material.py の Recorder と同じもの）。Web ツールは材料の答えで
// MIKAGE の計算を読み直す（Replay）ので、条件（where・outFields・形・ほかのパラメーター）は MIKAGE とそっくり同じにする。
// 照らし合わせのキーもここで作る（同じ読み込みを 2 度しない）。ArcGIS へは query とレイヤーの情報だけ。
// DOM なし（単体テストが読む）。

/** ArcGIS への 1 回の問い合わせ（URL とフォーム。答えは JSON。断られたら投げる）。 */
export type Ask = (url: string, params: Record<string, string>) => Promise<Record<string, unknown>>;

/** 読めなかったとき（MIKAGE の EsriError とその種類。材料の error にそのまま入る）。 */
export class ReadError extends Error {
  constructor(message: string, readonly kind = "EsriError", readonly code = "", readonly detail = "") {
    super(message);
  }
}

/** 材料に入る読めなかった理由。 */
export interface ErrorSaid {
  kind: string;
  message: string;
  code: string;
  detail: string;
}

/** フィーチャー（属性と形）。 */
export interface Feature {
  attributes?: Record<string, unknown>;
  geometry?: unknown;
}

/** 材料の answers の 1 つ。 */
export type Answer =
  | { op: "query"; url: string; where: string; outFields: string; geometry: boolean; extra: Record<string, string>; limit?: number; cut?: boolean;
    features?: Feature[]; error?: ErrorSaid }
  | { op: "ask"; url: string; params: Record<string, string>; answer?: Record<string, unknown>; error?: ErrorSaid };

/** 材料の reads。 */
export interface Reads {
  layers: { url: string; info: Record<string, unknown> }[];
  answers: Answer[];
}

// ---- 照らし合わせのキー（day_material.py の _url・_canon・_where・_fields・query_key・ask_key） ----

/** URL（後ろの問いと末尾の / なし）。 */
export const cleanUrl = (url: string): string => String(url || "").split("?", 1)[0].replace(/\/+$/, "");

/** キーの順をそろえた JSON（Python の json.dumps(sort_keys=True, separators=(",", ":"), ensure_ascii=False)）。 */
export function sortedJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(sortedJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const keys = Object.keys(value as Record<string, unknown>).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${sortedJson((value as Record<string, unknown>)[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** パラメーターの比べ方: JSON（形・統計）は空白とキーの順を問わない。 */
export function canon(value: unknown): string {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  const s = text.trim();
  if (s.startsWith("{") || s.startsWith("[")) {
    try {
      return sortedJson(JSON.parse(s));
    } catch { /* JSON でない */ }
  }
  return s;
}

/** where の比べ方: 引用符の外の空白を 1 つに。 */
export function canonWhere(where: string | null | undefined): string {
  const text = (where ?? "").trim() || "1=1";
  return text.split("'").map((p, i) => (i % 2 === 0 ? p.split(/\s+/).filter(Boolean).join(" ") : p)).join("'");
}

/** outFields の比べ方: 名前の集まり（順と大小文字を問わない）。 */
export function canonFields(outFields: string | null | undefined): string {
  const names = [...new Set((outFields || "*").split(",").map((f) => f.trim()).filter(Boolean))];
  names.sort((a, b) => (a.toUpperCase() < b.toUpperCase() ? -1 : a.toUpperCase() > b.toUpperCase() ? 1 : 0));
  return names.join(",") || "*";
}

const SKIP = new Set(["f", "token"]);

/** query_all 1 回のキー。 */
export function queryKey(url: string, where: string, outFields: string, geometry: boolean, extra: Record<string, unknown> = {}): string {
  const more: Record<string, string> = {};
  for (const [k, v] of Object.entries(extra)) if (!SKIP.has(k)) more[k] = canon(v);
  return sortedJson(["query", cleanUrl(url), canonWhere(where), canonFields(outFields), Boolean(geometry), more]);
}

/** ask 1 回のキー。 */
export function askKey(url: string, params: Record<string, unknown>): string {
  const p: Record<string, string> = {};
  for (const [k, v] of Object.entries(params)) if (!SKIP.has(k)) p[k] = k === "where" ? canonWhere(String(v)) : canon(v);
  return sortedJson(["ask", cleanUrl(url), p]);
}

// ---- レイヤーの情報 ----

/** レイヤーの情報のうち、計算が見るところ（MIKAGE の LayerInfo）。 */
export class LayerInfo {
  constructor(readonly raw: Record<string, unknown>) {}

  /** 属性名 → 種類。 */
  get fieldTypes(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const f of Array.isArray(this.raw.fields) ? this.raw.fields : []) {
      const x = f as { name?: unknown; type?: unknown };
      if (typeof x.name === "string") out[x.name] = typeof x.type === "string" ? x.type : "";
    }
    return out;
  }

  get objectIdField(): string {
    const given = this.raw.objectIdField;
    if (typeof given === "string" && given) return given;
    const types = this.fieldTypes;
    return Object.keys(types).find((k) => types[k] === "esriFieldTypeOID") ?? "OBJECTID";
  }

  get geometryType(): string {
    return typeof this.raw.geometryType === "string" ? this.raw.geometryType : "";
  }

  get maxRecordCount(): number {
    const n = this.raw.maxRecordCount;
    return typeof n === "number" && n > 0 ? Math.trunc(n) : 0;
  }

  get supportsPagination(): boolean {
    const a = this.raw.advancedQueryCapabilities as { supportsPagination?: unknown } | undefined;
    return Boolean(a && a.supportsPagination);
  }
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** 読むのを止めた（取消）。材料には残さない。 */
export class Stopped extends Error {}

/** 件数の上限を超えた（MIKAGE の TooManyError と同じ文）。 */
export function tooMany(limit: number): ReadError {
  return new ReadError(`件数が上限（${limit.toLocaleString("en-US")} 件）を超過。条件で絞り込んで取得`, "TooManyError");
}

const said = (e: unknown): ErrorSaid => {
  if (e instanceof ReadError) return { kind: e.kind, message: e.message, code: e.code, detail: e.detail };
  const code = (e as { code?: unknown })?.code;
  return { kind: "EsriError", message: (e as Error)?.message || String(e), code: code === undefined || code === null || code === 0 ? "" : String(code), detail: "" };
};

/**
 * 読んだ答えを覚えるクライアント（MIKAGE の Recorder）。ask は ArcGIS への 1 回の要求（ページでは core/esri.ts の esri。
 * MIKAGE から開いていれば直接か MIKAGE 経由）。
 */
export class Recorder {
  private readonly infos = new Map<string, Promise<LayerInfo>>();
  private readonly layers = new Map<string, Record<string, unknown>>();
  private readonly answers = new Map<string, Answer>();
  /** 何回 ArcGIS に聞いたか（進み具合の表示）。 */
  asked = 0;

  constructor(private readonly ask: Ask, private readonly cancelled: () => boolean = () => false) {}

  private check(): void {
    if (this.cancelled()) throw new Stopped("取消");
  }

  private async send(url: string, params: Record<string, string>): Promise<Record<string, unknown>> {
    this.check();
    this.asked++;
    try {
      return await this.ask(url, params);
    } catch (e) {
      if (e instanceof Stopped || e instanceof ReadError) throw e;
      const s = said(e);
      throw new ReadError(s.message, s.kind, s.code, s.detail);
    }
  }

  /** レイヤーの情報（1 度だけ読み、材料に入れる）。 */
  layer(url: string): Promise<LayerInfo> {
    const key = cleanUrl(url);
    let p = this.infos.get(key);
    if (!p) {
      p = this.send(key, {}).then((info) => {
        this.layers.set(key, info);
        return new LayerInfo(info);
      });
      p.catch(() => this.infos.delete(key));
      this.infos.set(key, p);
    }
    return p;
  }

  /**
   * where に合うすべてのフィーチャー（MIKAGE の EsriClient.query_all 1 回分。geometry なら経度・緯度で）。
   * 読んだ答え（読めなかった理由も）を覚える。limit を超えたら TooManyError（cut なら先頭だけ）。
   */
  async queryAll(url: string, where = "1=1", outFields = "*", geometry = true, extra: Record<string, string> = {},
    limit = 1_000_000, cut = false): Promise<Feature[]> {
    const key = queryKey(url, where, outFields, geometry, extra);
    const kept = this.answers.get(key);
    if (kept && kept.op === "query") {
      if (kept.error) throw new ReadError(kept.error.message, kept.error.kind, kept.error.code, kept.error.detail);
      return (kept.features ?? []).slice(0, cut ? limit : undefined);
    }
    const entry: Answer = {
      op: "query", url: cleanUrl(url), where: where || "1=1", outFields: outFields || "*", geometry: Boolean(geometry),
      extra: Object.fromEntries(Object.entries(extra).filter(([k]) => !SKIP.has(k)).map(([k, v]) => [k, canon(v)])),
      ...(cut ? { limit, cut: true } : {}),
    };
    try {
      const features = await this.readAll(cleanUrl(url), where || "1=1", outFields || "*", geometry, extra, limit, cut);
      this.answers.set(key, { ...entry, features });
      return features;
    } catch (e) {
      if (!(e instanceof Stopped)) this.answers.set(key, { ...entry, error: said(e) });
      throw e;
    }
  }

  private async readAll(url: string, where: string, outFields: string, geometry: boolean, extra: Record<string, string>,
    limit: number, cut: boolean): Promise<Feature[]> {
    const info = await this.layer(url);
    const params: Record<string, string> = { where, outFields, returnGeometry: geometry ? "true" : "false", ...extra };
    if (geometry) params.outSR = "4326";
    const size = Math.max(1, Math.min(2000, info.maxRecordCount || 2000));
    const out: Feature[] = [];
    if (info.supportsPagination) {
      if (!("orderByFields" in params)) params.orderByFields = info.objectIdField;
      for (let offset = 0; ;) {
        const count = cut ? Math.max(1, Math.min(size, limit - offset)) : size;
        const a = await this.send(`${url}/query`, { ...params, resultOffset: String(offset), resultRecordCount: String(count) });
        const features = (Array.isArray(a.features) ? a.features : []) as Feature[];
        out.push(...features);
        const more = Boolean(a.exceededTransferLimit) || features.length >= count;
        if (!features.length || !more) break;
        offset += features.length;
        if (offset >= limit) {
          if (cut) break;
          const probe = await this.send(`${url}/query`, { ...params, resultOffset: String(offset), resultRecordCount: "1" });
          if (Array.isArray(probe.features) && probe.features.length) throw tooMany(limit);
          break;
        }
      }
      if (out.length > limit && !cut) throw tooMany(limit);
      return out.slice(0, limit);
    }
    const ids0 = await this.send(`${url}/query`, { where, returnIdsOnly: "true", ...extra });
    let ids = ((Array.isArray(ids0.objectIds) ? ids0.objectIds : []) as unknown[]).filter(isNum).sort((a, b) => a - b);
    if (ids.length > limit) {
      if (!cut) throw tooMany(limit);
      ids = ids.slice(0, limit);
    }
    for (let i = 0; i < ids.length; i += size) {
      const a = await this.send(`${url}/query`, { ...params, objectIds: ids.slice(i, i + size).map((n) => String(Math.trunc(n))).join(",") });
      out.push(...((Array.isArray(a.features) ? a.features : []) as Feature[]));
    }
    return out;
  }

  /** …/query への 1 回の問い合わせ（MIKAGE の EsriClient.ask）。答えを覚える。 */
  async askQuery(url: string, params: Record<string, string>): Promise<Record<string, unknown>> {
    const key = askKey(url, params);
    const kept = this.answers.get(key);
    if (kept && kept.op === "ask") {
      if (kept.error) throw new ReadError(kept.error.message, kept.error.kind, kept.error.code, kept.error.detail);
      return kept.answer ?? {};
    }
    const entry: Answer = {
      op: "ask", url: cleanUrl(url),
      params: Object.fromEntries(Object.entries(params).filter(([k]) => !SKIP.has(k)).map(([k, v]) => [k, k === "where" ? String(v) : canon(v)])),
    };
    try {
      const answer = await this.send(cleanUrl(url), params);
      this.answers.set(key, { ...entry, answer });
      return answer;
    } catch (e) {
      if (!(e instanceof Stopped)) this.answers.set(key, { ...entry, error: said(e) });
      throw e;
    }
  }

  /** 材料の reads。 */
  reads(): Reads {
    return { layers: [...this.layers].map(([url, info]) => ({ url, info })), answers: [...this.answers.values()] };
  }
}
