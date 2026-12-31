// 新着画像の検索をこのページで（src/feed/search.ts）: MIKAGE の画像カタログと同じ読み方（役割・カードの鍵・グループの版の
// まとめ方・新しい順・表の行）、ページを分けて読む・並べ替えを断るサービス、MIKAGE の検索の作りと見つけた画像の受け渡し。
import { afterEach, describe, expect, it } from "vitest";
import { setZone } from "../../src/core/zone";
import { MIKAGE_GONE } from "../../src/core/mikage";
import type { Conditions } from "../../src/feed/model";
import {
  SearchError, footprintOf, imageKey, mergeRecords, newestFirst, readCatalog, recordOf, rowsOf, searchFeed, stampOf, timeOf,
  type CatalogPlan, type Found, type Marks, type Plan,
} from "../../src/feed/search";

const URL_A = "https://gis.example/arcgis/rest/services/Catalog/FeatureServer/0";
const URL_B = "https://gis.example/arcgis/rest/services/Archive/FeatureServer/0/";

function catalog(extra: Partial<CatalogPlan> = {}): CatalogPlan {
  return {
    label: "衛星画像", url: URL_A, group: "", params: { where: "1=1", outFields: "*", returnGeometry: "true", outSR: "4326" },
    order: "ACQ", objectIdField: "OBJECTID", paging: true, pageSize: 2,
    fields: { id: "IMG_ID", acquired: "ACQ", registered: "", systemRegistered: "", sensor: "SENSOR", angle: "ANGLE", azimuth: "" },
    source: ["PATH"], labels: { id: "画像ID", acquired: "撮像日時", sensor: "センサー", angle: "角度" },
    columns: [{ field: "MEMO", label: "メモ" }], files: true, thumb: true, sections: false, ...extra,
  };
}

const feature = (attributes: Record<string, unknown>, geometry: unknown = null) => ({ attributes, geometry: geometry as null });
const conditions = { catalog: "", area: { kind: "none" }, acquired: { kind: "days", days: 7 }, registered: { kind: "none" }, sensors: [], keyword: "" } as Conditions;

afterEach(() => setZone("jst"));

describe("カタログの 1 件", () => {
  it("役割を読む（画像 ID がなければオブジェクト ID、角度は数の文字も）", () => {
    const r = recordOf(feature({ OBJECTID: 7, IMG_ID: null, ACQ: 1000, SENSOR: 3, ANGLE: " 12.5 ", PATH: " " }), catalog(), "OBJECTID");
    expect([r.id, r.sensor, r.angle, r.objectId, r.source]).toEqual(["7", "3", 12.5, 7, false]);
    expect(recordOf(feature({ FID: 2, IMG_ID: "A", ANGLE: "x", PATH: "\\\\nas\\a.tif" }), catalog(), "").objectId).toBe(2);
    expect(recordOf(feature({ OBJECTID: 1, ANGLE: "x", PATH: "\\\\nas\\a.tif" }), catalog(), "OBJECTID")).toMatchObject({ angle: null, source: true });
  });
  it("方位角は設定ファイルの azimuthRules で直す（最初に当たった行。MIKAGE の test_catalog_azimuth.py と同じ決まり）", () => {
    const rules = [
      { field: "SENSOR", match: "SAT-A*", use: false, add: 0 }, { field: "SENSOR", match: "SAT-B", use: true, add: 180 },
      { field: "MODE", match: "spot", use: true, add: -90 }, { field: "LOOK", match: "3", use: true, add: 12.25 }, { field: "LOOK", match: "4*", use: false, add: 0 },
    ];
    const fields = { ...catalog().fields, azimuth: "AZ" }, labels = { ...catalog().labels, azimuth: "方位角" };
    const of = (a: Record<string, unknown>, azimuthRules: typeof rules | undefined = rules) =>
      recordOf(feature({ OBJECTID: 1, ...a }), catalog({ fields, labels, azimuthRules }), "OBJECTID");
    const az = (a: Record<string, unknown>) => of(a).azimuth;
    expect([az({ SENSOR: "SAT-C", AZ: 30 }), az({ AZ: 30 }), az({ SENSOR: "SAT-B2", AZ: 30 })]).toEqual([30, 30, 30]);
    expect([az({ SENSOR: "SAT-A2", AZ: 30 }), az({ SENSOR: " ｓａｔ-a ", AZ: 30 }), az({ SENSOR: "SAT-B", AZ: null })]).toEqual([null, null, null]);
    expect([az({ SENSOR: "SAT-B", AZ: 30.5, MODE: "SPOT" }), az({ SENSOR: "SAT-C", AZ: "30", MODE: "Spot" }), az({ SENSOR: "SAT-B", AZ: 180 }), az({ SENSOR: "SAT-B", AZ: -10 })])
      .toEqual([210.5, 300, 0, 170]);
    // 数の列は丸ごと同じ数だけ
    expect([az({ LOOK: 3, AZ: 30 }), az({ LOOK: 40, AZ: 30 }), az({ LOOK: "40", AZ: 30 })]).toEqual([42.25, 30, null]);
    const all = [{ field: "SENSOR", match: "SAT-B", use: true, add: 0 }, { field: "", match: "*", use: false, add: 0 }];
    expect([of({ SENSOR: "SAT-B", AZ: 5 }, all).azimuth, of({ AZ: 5 }, all).azimuth]).toEqual([5, null]);
    // 前の MIKAGE（azimuthRules なし）はそのまま。カードの表には直した値、使わない画像は行なし
    expect(recordOf(feature({ OBJECTID: 1, SENSOR: "SAT-A", AZ: 30 }), catalog({ fields, labels }), "OBJECTID").azimuth).toBe(30);
    expect(rowsOf(of({ SENSOR: "SAT-B", AZ: 30 }))).toContainEqual(["方位角", "210°"]);
    expect(rowsOf(of({ SENSOR: "SAT-A", AZ: 30 })).some(([k]) => k === "方位角")).toBe(false);
  });
  it("カードの鍵は画像 ID（全角・大文字・前後の空白を除く）、画像 ID の列がなければカタログとオブジェクト ID", () => {
    expect(imageKey(recordOf(feature({ OBJECTID: 3, IMG_ID: " Ａbc " }), catalog(), "OBJECTID"))).toBe("id:abc");
    const noId = catalog({ url: URL_B, fields: { ...catalog().fields, id: "" } });
    expect(imageKey(recordOf(feature({ OBJECTID: 3 }), noId, "OBJECTID"))).toBe(`oid:${URL_B.replace(/\/$/, "").toLowerCase()}#3`);
  });
  it("日時: 数はミリ秒、ゾーンのない文字は UTC、日付だけも UTC、読めない文字は null", () => {
    expect(timeOf(5)).toBe(5);
    expect(timeOf("2026-12-01 01:02:03")).toBe(Date.UTC(2026, 11, 1, 1, 2, 3));
    expect(timeOf("2026-12-01T01:02:03+09:00")).toBe(Date.UTC(2026, 10, 30, 16, 2, 3));
    expect(timeOf("2026-12-01")).toBe(Date.UTC(2026, 11, 1));
    expect([timeOf("Dec 1 2026"), timeOf(""), timeOf(null), timeOf(Number.NaN)]).toEqual([null, null, null, null]);
  });
  it("外形は多角形、四隅だけなら四角", () => {
    expect(footprintOf({ rings: [[[0, 0], [1, 0], [0, 1], [0, 0]]] })).toEqual([[[0, 0], [1, 0], [0, 1], [0, 0]]]);
    expect(footprintOf({ xmin: 0, ymin: 1, xmax: 2, ymax: 3 })).toEqual([[[0, 1], [2, 1], [2, 3], [0, 3], [0, 1]]]);
    expect(footprintOf(null)).toBeNull();
  });
});

describe("1 枚ずつにまとめて新しい順", () => {
  const work = catalog({ label: "作業", group: "g", files: false, source: [] });
  const archive = catalog({ label: "保管", url: URL_B, group: "g" });
  it("グループの版の同じ画像は 1 枚（ファイルのある版が表、空の役割は他の版から）", () => {
    const a = recordOf(feature({ OBJECTID: 1, IMG_ID: "X", ACQ: 10, SENSOR: "", MEMO: "作業" }), work, "OBJECTID");
    const b = recordOf(feature({ OBJECTID: 9, IMG_ID: " x", ACQ: null, SENSOR: "S2", PATH: "\\\\nas\\x.tif" }), archive, "OBJECTID");
    const c = recordOf(feature({ OBJECTID: 2, IMG_ID: "Y", ACQ: 20 }), work, "OBJECTID");
    const merged = mergeRecords([a, c, b, b], [work, archive]);
    expect(merged.map((r) => [r.id, r.catalog.label, r.acquired, r.sensor, r.others.map((o) => o.catalog.label)]))
      .toEqual([[" x", "保管", 10, "S2", ["作業"]], ["Y", "作業", 20, "", []]]);
    expect(rowsOf(merged[0])[0]).toEqual(["カタログ", "保管・作業"]);
    expect(newestFirst(merged).map((r) => r.id)).toEqual(["Y", " x"]);
  });
  it("日時のないものは後ろ、同じ日時は読んだ順", () => {
    const rs = [{ ACQ: null }, { ACQ: 5 }, { ACQ: "1970-01-01 00:00:00.010" }, { ACQ: 5, IMG_ID: "b" }]
      .map((a, i) => recordOf(feature({ OBJECTID: i, IMG_ID: String(i), ...a }), catalog(), "OBJECTID"));
    expect(newestFirst(rs).map((r) => r.objectId)).toEqual([2, 1, 3, 0]);
  });
  it("指紋は属性が変われば変わる", () => {
    const r = (memo: string) => recordOf(feature({ OBJECTID: 1, IMG_ID: "A", MEMO: memo }), catalog(), "OBJECTID");
    expect(stampOf(r("a"))).toBe(stampOf(r("a")));
    expect(stampOf(r("a"))).not.toBe(stampOf(r("b")));
  });
});

describe("カードの行", () => {
  it("カタログ・役割（画像 ID を除く）・列。日時は時刻の表示で秒まで、角度は 0.1° に丸める。値のない行は出さない", () => {
    const r = recordOf(feature({ OBJECTID: 1, IMG_ID: "A", ACQ: Date.UTC(2026, 11, 1, 1, 2, 3), SENSOR: "S1", ANGLE: 12.345, MEMO: 0 }), catalog(), "OBJECTID");
    expect(rowsOf(r)).toEqual([["カタログ", "衛星画像"], ["撮像日時", "2026-12-01 10:02:03"], ["センサー", "S1"], ["角度", "12.3°"], ["メモ", "0"]]);
    setZone("utc");
    expect(rowsOf(r)[1]).toEqual(["撮像日時", "2026-12-01 01:02:03 UTC"]);
    const text = recordOf(feature({ OBJECTID: 1, IMG_ID: "A", ACQ: "12月1日" }), catalog(), "OBJECTID");
    expect(rowsOf(text)).toEqual([["カタログ", "衛星画像"], ["撮像日時", "12月1日"]]);
  });
});

/** 模擬のカタログ: 撮像日時の新しい順・オブジェクト ID の順に、resultOffset から resultRecordCount 件。 */
function server(rows: Record<string, unknown>[], opt: { refuse?: boolean; limit?: number } = {}) {
  const asked: Record<string, string>[] = [];
  const ask = async (_url: string, p: Record<string, string>) => {
    asked.push(p);
    if (p.returnCountOnly) return { count: rows.length };
    if (p.orderByFields && opt.refuse) throw new SearchError("'Invalid query' parameters", 400);
    const sorted = [...rows].sort((a, b) => (b.ACQ as number) - (a.ACQ as number) || (b.OBJECTID as number) - (a.OBJECTID as number));
    if (!p.orderByFields) {
      const some = rows.slice(0, opt.limit ?? rows.length);
      return { objectIdFieldName: "OBJECTID", features: some.map((a) => ({ attributes: a })), exceededTransferLimit: some.length < rows.length };
    }
    const from = Number(p.resultOffset), n = Number(p.resultRecordCount);
    const page = sorted.slice(from, from + n);
    return { objectIdFieldName: "OBJECTID", features: page.map((a) => ({ attributes: a })), exceededTransferLimit: from + n < rows.length };
  };
  return { ask, asked };
}
const rows = (n: number, start = 0) => Array.from({ length: n }, (_, i) => ({ OBJECTID: start + i + 1, IMG_ID: `I${start + i + 1}`, ACQ: (start + i + 1) * 1000 }));

describe("カタログを読む", () => {
  it("新しい順に pageSize 件ずつ max 件まで（日時が同じならオブジェクト ID の順）", async () => {
    const s = server(rows(5));
    const { records, note } = await readCatalog(catalog({ url: URL_A + "/" }), 4, s.ask);
    expect(records.map((r) => r.id)).toEqual(["I5", "I4", "I3", "I2"]);
    expect(note).toBe("");
    expect(s.asked.map((p) => [p.orderByFields, p.resultOffset, p.resultRecordCount])).toEqual([["ACQ DESC, OBJECTID DESC", "0", "2"], ["ACQ DESC, OBJECTID DESC", "2", "2"]]);
    expect(s.asked[0].where).toBe("1=1");
  });
  it("頼んだより少なく返り、続きがなければ止める", async () => {
    const s = server(rows(3));
    expect((await readCatalog(catalog(), 10, s.ask)).records).toHaveLength(3);
    expect(s.asked).toHaveLength(2);
  });
  it("並べ替えを断るサービスはふつうに聞いてここで並べ、続きがあれば数えて言う。その後はふつうに聞く", async () => {
    const plan = catalog({ url: "https://old.example/arcgis/rest/services/C/MapServer/0" });
    const s = server(rows(5), { refuse: true, limit: 3 });
    const { records, note } = await readCatalog(plan, 10, s.ask);
    expect(records.map((r) => r.id)).toEqual(["I3", "I2", "I1"]);
    expect(note).toBe("衛星画像: 5 件中 3 件のみ（サービスから続きの応答なし）");
    s.asked.length = 0;
    await readCatalog(plan, 10, s.ask);
    expect(s.asked.some((p) => p.orderByFields)).toBe(false);
  });
});

describe("検索", () => {
  function mikage(plan: Partial<Plan>, marks: Partial<Marks> = {}) {
    const sent: Found[][] = [];
    return {
      sent,
      mk: {
        plan: async () => ({ catalog: "すべてのカタログ", catalogs: [catalog()], notes: ["範囲の注意"], area: null, conditions, max: 1000, personal: false, ...plan }),
        marks: async (images: Found[]) => {
          sent.push(images);
          return { records: { I2: 3 }, done: { I1: null, I2: 1234 }, reviews: { I2: { text: "可", rating: "可", lines: [], whole: "", areas: {} } }, notes: [], ...marks };
        },
      },
    };
  }
  it("MIKAGE の作りで読み、新しい max 件を古い順のカードに。見つけた画像を渡し、判読済み・評価・観測記録の数を付ける", async () => {
    const s = server(rows(3));
    const m = mikage({ max: 2 });
    const r = await searchFeed(conditions, m.mk, s.ask, () => 99);
    expect(r.images.map((h) => [h.key, h.done, h.review?.text ?? null, h.records, h.markable])).toEqual([["id:i2", 1234, "可", 3, true], ["id:i3", null, null, 0, true]]);
    expect(r.notes).toEqual(["範囲の注意", "新しい 2 件のみ（条件で絞り込むと古い画像も表示可能）"]);
    expect([r.at, r.catalog]).toEqual([99, "すべてのカタログ"]);
    expect(m.sent[0]).toEqual([
      { key: "id:i3", id: "I3", catalogs: "衛星画像", sensor: "", acquired: 3000, versions: [{ catalog: "衛星画像", oid: 3 }], stamp: expect.any(String) },
      { key: "id:i2", id: "I2", catalogs: "衛星画像", sensor: "", acquired: 2000, versions: [{ catalog: "衛星画像", oid: 2 }], stamp: expect.any(String) },
    ]);
    expect(r.images[0]).toMatchObject({ files: true, thumb: true, details: true, acquired: 2000, footprint: null });
  });
  it("max を超えたら言う。表がなければ判読済み・評価・数なし", async () => {
    const r = await searchFeed(conditions, mikage({ max: 1 }, { records: null, done: null, reviews: null, notes: ["判読済みの取得に失敗"] }).mk, server(rows(3)).ask);
    expect(r.notes).toEqual(["範囲の注意", "新しい 1 件のみ（条件で絞り込むと古い画像も表示可能）", "判読済みの取得に失敗"]);
    expect(r.images.map((h) => [h.done, h.review, h.records, h.markable])).toEqual([[null, null, null, false]]);
  });
  it("いくつかのカタログの 1 つが失敗したら言って続ける。1 つだけなら失敗", async () => {
    const bad = catalog({ label: "古い", url: URL_B });
    const ask = async (url: string, p: Record<string, string>) => {
      if (url.startsWith(URL_B.replace(/\/$/, ""))) throw new SearchError("Token Required", 499);
      return server(rows(1)).ask(url, p);
    };
    const r = await searchFeed(conditions, mikage({ catalogs: [catalog(), bad] }).mk, ask);
    expect(r.images.map((h) => h.id)).toEqual(["I1"]);
    expect(r.notes).toContain("古い: 検索に失敗（Token Required）");
    await expect(searchFeed(conditions, mikage({ catalogs: [bad] }).mk, ask)).rejects.toThrow("古い の検索に失敗: Token Required");
  });
  it("MIKAGE に届かなければそのまま", async () => {
    const ask = async () => { throw new SearchError(MIKAGE_GONE); };
    await expect(searchFeed(conditions, mikage({ catalogs: [catalog(), catalog({ label: "b", url: URL_B })] }).mk, ask)).rejects.toThrow(MIKAGE_GONE);
  });
});
