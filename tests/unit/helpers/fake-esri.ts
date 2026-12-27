// 偽の Esri のレイヤー（MIKAGE の mikage/tests/fake_esri.py の、データ分析のテストが使う部分）。
// WHERE は SQLite で読む。oracle: Oracle のように読む（'' は NULL、LIKE は大文字・小文字を区別、UPPER はどの文字も、TIMESTAMP '…' は UTC）。
import { Client, EsriFailure, LayerInfo, esriWkt } from "../../../src/sql/esri-read";
import { sqlite } from "../../../src/sql/engine";
import { type Shape, parseShape, shapesIntersect } from "../../../src/sql/geo";
import { tokens } from "../../../src/sql/text";

export const ms = (text: string) => Date.parse(text.replace(" ", "T") + "Z");

type Row = { attributes: Record<string, any>; geometry: any };

export class FakeLayer {
  types: Record<string, string>;
  rows: Row[] = [];
  next = 1;
  extra: Record<string, any> = {};
  constructor(fields: Record<string, string>, public maxRecordCount = 1000, public pagination = true, public oid = "OBJECTID",
    public geometry = "esriGeometryPoint") {
    this.types = { [oid]: "esriFieldTypeOID", ...fields };
  }
  info() {
    return {
      currentVersion: 11.1, objectIdField: this.oid, geometryType: this.geometry, maxRecordCount: this.maxRecordCount,
      advancedQueryCapabilities: { supportsPagination: this.pagination },
      fields: Object.entries(this.types).map(([name, type]) => ({ name, type })), ...this.extra,
    };
  }
  add(attributes: Record<string, any>, geometry: any = null): number {
    const oid = this.next++;
    this.rows.push({ attributes: { ...attributes, [this.oid]: oid }, geometry });
    return oid;
  }
}

function likeRegex(pattern: string, escape: string | null): RegExp {
  let out = "";
  const chars = [...pattern];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (escape && ch === escape && i + 1 < chars.length) {
      out += chars[++i].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      continue;
    }
    out += ch === "%" ? "[\\s\\S]*" : ch === "_" ? "[\\s\\S]" : ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${out}$`, "u");
}

/** 点が輪の集まり（穴も）の中か（どの輪も 1 回ずつ数えて、奇数なら中）。 */
export function within([x, y]: number[], rings: number[][][]): boolean {
  let hit = false;
  for (const ring of rings) {
    for (let i = 1; i < ring.length; i++) {
      const [[ax, ay], [bx, by]] = [ring[i - 1], ring[i]];
      if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) hit = !hit;
    }
  }
  return hit;
}
/** 形が、輪の集まりの面に触れるか（サーバーの esriSpatialRelIntersects）。 */
function touches(s: Shape, rings: number[][][]): boolean {
  const edge: Shape = parseShape(`MULTILINESTRING (${rings.map((r) => `(${r.map((p) => p.join(" ")).join(", ")})`).join(", ")})`)!;
  return [...s.points, ...s.lines.flat(), ...s.polys.flat(2)].some((p) => within(p, rings)) || shapesIntersect(s, edge);
}

export class FakeEsri {
  layers = new Map<string, FakeLayer>();
  asked: [string, Record<string, string>][] = [];
  /** geometry の問いを断る（形で絞れないサーバー）。 */
  noGeometry = false;
  constructor(public oracle = false) {}

  addLayer(url: string, layer: FakeLayer): FakeLayer {
    this.layers.set(url, layer);
    return layer;
  }

  call(url: string, form: Record<string, string>): any {
    this.asked.push([url, { ...form }]);
    return this.answer(url, form);
  }

  answer(url: string, form: Record<string, string>): any {
    const layer = this.layers.get(url);
    if (layer) return layer.info();
    const at = url.lastIndexOf("/");
    const base = this.layers.get(url.slice(0, at));
    if (!base || url.slice(at + 1) !== "query") throw new EsriFailure(`接続不可（${url}）`, 0, true);
    return this.query(base, form);
  }

  found(layer: FakeLayer, form: Record<string, string>): Row[] {
    const toks = tokens(form.where || "1=1");
    if (!toks) throw new Error("bad where");
    const out: string[] = [];
    for (let i = 0; i < toks.length; i++) {
      const [k, v] = toks[i];
      if (k === "word" && v.toUpperCase() === "TIMESTAMP" && toks[i + 1]?.[0] === "str") {
        out.push(String(ms(toks[i + 1][1].slice(1, -1))));
        i++;
        continue;
      }
      out.push(this.oracle && k === "str" && v === "''" ? "NULL" : v);
    }
    const s = sqlite();
    const db = new s.oo1.DB(":memory:", "c");
    try {
      if (this.oracle) {
        const like = (_ctx: unknown, p: any, v: any, e?: any) => (p === null || v === null ? null : likeRegex(String(p), e ?? null).test(String(v)) ? 1 : 0);
        db.createFunction("like", (ctx: unknown, p: any, v: any) => like(ctx, p, v), { arity: 2, deterministic: true });
        db.createFunction("like", (ctx: unknown, p: any, v: any, e: any) => like(ctx, p, v, e), { arity: 3, deterministic: true });
        db.createFunction("upper", (_ctx: unknown, x: any) => (typeof x === "string" ? x.toUpperCase() : x), { arity: 1, deterministic: true });
      }
      const names = Object.keys(layer.types);
      const kinds: Record<string, string> = { esriFieldTypeString: "TEXT", esriFieldTypeDouble: "REAL" };
      db.exec(`CREATE TABLE t (${names.map((n) => `"${n}" ${kinds[layer.types[n]] ?? "INTEGER"}`).join(", ")}, _i INTEGER)`);
      const st = db.prepare(`INSERT INTO t VALUES (${names.map(() => "?").join(", ")}, ?)`);
      layer.rows.forEach((r, j) => {
        st.bind([...names.map((n) => (this.oracle && r.attributes[n] === "" ? null : r.attributes[n] ?? null)), j]);
        st.stepReset();
      });
      st.finalize();
      const keep = new Set<number>();
      db.exec({ sql: `SELECT _i FROM t WHERE ${out.join(" ")}`, rowMode: "array", callback: (row: any) => void keep.add(row[0]) });
      return layer.rows.filter((_r, j) => keep.has(j));
    } catch (e) {
      throw new EsriFailure(`ORA: ${(e as Error).message}`, 400);
    } finally {
      db.close();
    }
  }

  query(layer: FakeLayer, form: Record<string, string>): any {
    let found: Row[];
    try {
      found = this.found(layer, form);
    } catch (e) {
      return { error: { code: 400, message: (e as Error).message } };
    }
    if (form.geometry) {
      if (this.noGeometry) return { error: { code: 400, message: "Invalid geometry" } };
      if (form.geometryType !== "esriGeometryPolygon" || form.spatialRel !== "esriSpatialRelIntersects" || form.inSR !== "4326") return { error: { code: 400, message: "geometry" } };
      const rings = JSON.parse(form.geometry).rings as number[][][];
      found = found.filter((r) => {
        const s = parseShape(esriWkt(r.geometry) ?? "");
        return s !== null && touches(s, rings);
      });
    }
    if (form.objectIds) {
      const ids = new Set(form.objectIds.split(",").map(Number));
      if (ids.size > layer.maxRecordCount) return { error: { code: 400, message: "Too many ids" } };
      found = found.filter((r) => ids.has(r.attributes[layer.oid]));
    }
    if (form.returnCountOnly === "true") return { count: found.length };
    if (form.returnIdsOnly === "true") return { objectIdFieldName: layer.oid, objectIds: found.map((r) => r.attributes[layer.oid]) };
    const offset = Number(form.resultOffset ?? 0);
    if ("resultOffset" in form && !layer.pagination) return { error: { code: 400, message: "Pagination is not supported." } };
    const count = Math.min(Number(form.resultRecordCount ?? layer.maxRecordCount), layer.maxRecordCount);
    const page = found.slice(offset, offset + count);
    const wanted = new Set((form.outFields || "*").split(",").map((n) => n.trim().toLowerCase()));
    return {
      features: page.map((r) => ({
        attributes: Object.fromEntries(Object.entries(r.attributes).filter(([k]) => wanted.has("*") || wanted.has(k.toLowerCase()))),
        ...(form.returnGeometry !== "false" ? { geometry: r.geometry } : {}),
      })),
      exceededTransferLimit: offset + count < found.length,
    };
  }

  client(): Client {
    return {
      layer: async (url: string) => new LayerInfo(this.call(url, {})),
      ask: async (url: string, params: Record<string, string>) => {
        const r = this.call(url, params);
        if (r && r.error) throw new EsriFailure(r.error.message, r.error.code);
        return r;
      },
      tokenOf: () => "",
    };
  }
}
