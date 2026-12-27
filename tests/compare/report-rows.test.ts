// 「報告書として保存」のページ側の読み方（src/dash/report.ts: 表の行 → 観測記録・不可範囲、確度の段階、機密区分）を、MIKAGE が ArcGIS から
// 読むとき（core/obs/stores.py・model.py・report.py）と比べる。乱数で作った行（空・文字の数・在不在の言葉・位置なし…）を ArcGIS の答えの形で、
// Python はそのまま、TS は表に入れる道（src/sql/esri-read.ts の readEsri）を通して読む。
import { afterAll, describe, expect, it } from "vitest";
import { classificationOf, current, labelOf, levelOf, NONE } from "../../src/core/classification";
import { setZone } from "../../src/core/zone";
import { AREA_TABLE, OBS_TABLE, areasOfRows, levelsOf, obsOfRows, reportUsed } from "../../src/dash/report";
import { type Client, type Feature, type Table, LayerInfo, readEsri } from "../../src/sql/esri-read";
import schema from "../../src/schema/mikage-schema.json";
import { mikageDir, runPython } from "./py";
import { rng } from "./request-run";

setZone("jst");
type Rng = ReturnType<typeof rng>;
const MS = Date.parse("2026-12-01T00:00:00Z");
const rolesOf = (table: "TBL_OBSERVATION" | "TBL_OBSERVATION_AREA"): Record<string, string> => Object.fromEntries(schema.tables[table].fields.map((f) => [f.role, f.name]));
const DATES = ["imageTime", "created", "updated", "deleted"];

const CLASSIFICATION = { levels: [{ name: "公開", mark: "" }, { name: "機密性2", mark: "【機2】" }, { name: "極秘", mark: "【極】" }], categories: [{ name: "営業情報" }, { name: "技術" }],
  default: "公開", tables: { TBL_OBSERVATION: "公開" } };

function layerOf(table: typeof OBS_TABLE | typeof AREA_TABLE, geometryType: string): Record<string, unknown> {
  const fields = Object.entries(rolesOf(table)).map(([role, name]) => ({ name, type: DATES.includes(role) ? "esriFieldTypeDate" : "esriFieldTypeString" }));
  return { objectIdField: "OBJECTID", geometryType, maxRecordCount: 2000, fields: [{ name: "OBJECTID", type: "esriFieldTypeOID" }, ...fields] };
}

/** 役割の名前の値を、属性名の行に。ときどき列ごと抜く（MIKAGE は null と同じに読む）。 */
const attributes = (table: typeof OBS_TABLE | typeof AREA_TABLE, n: number, values: Record<string, unknown>) =>
  ({ OBJECTID: n, ...Object.fromEntries(Object.entries(values).map(([role, v]) => [rolesOf(table)[role], v])) });
const when = (r: Rng) => MS + r.int(-40, 40) * 86_400_000 + r.int(0, 86_399) * 1000;
const word = (r: Rng) => r.pick([null, "", " ", "船1", " 船 2 ", "0", "メモ\n2 行目", "a > b"]);

function recordOf(r: Rng, n: number): Feature {
  const unseen = r.pick([null, null, null, "", " ", "雲", " 霞 "]);
  return {
    attributes: attributes(OBS_TABLE, n, {
      id: r.chance(0.05) ? r.pick([null, ""]) : `R${n}`, imageId: r.pick([null, "IMG1", "IMG2"]), imageName: word(r), imageTime: r.chance(0.2) ? null : when(r),
      objectId: r.chance(0.05) ? r.pick([null, ""]) : `T${r.int(1, 9)}`, objectName: word(r), kind: r.pick([null, "船舶", "船舶 > 貨物船", " 航空機"]), activity: word(r),
      present: r.pick([1, 1, 0, null, "1", "0", " 0 ", "false", "False", "no", "NO", "なし", "いない", "不在", "消失", "在", "", 2]), note: word(r),
      created: r.chance(0.1) ? null : when(r), updated: null, deleted: r.chance(0.1) ? when(r) : null, confidence: r.pick([null, "確定", "推定", "ほか"]),
      recordedBy: word(r), unseen, quantity: r.pick([null, 0, 1, 1.5, 2, 2.5, 3.5, 30, -3, "4", " 5 ", "2.5", "多数", "", "1e1"]),
      securityLevel: r.pick([null, "", "公開", "機密性2", "極秘", "ない区分"]), securityCategory: r.pick([null, null, "営業情報", "技術,営業情報"]),
    }),
    geometry: r.chance(0.06) ? r.pick([null, { x: null, y: null }, { x: "NaN", y: "NaN" }]) : { x: r.pick([139.7 + r.next(), -70 + r.next() * 1e-7, 0]), y: r.pick([35.3 + r.next(), 0, -12.5]) },
  };
}

function areaOf(r: Rng, n: number): Feature {
  return {
    attributes: attributes(AREA_TABLE, n, {
      id: r.chance(0.05) ? r.pick([null, ""]) : `A${n}`, imageId: r.pick([null, "IMG1"]), imageName: word(r), imageTime: r.chance(0.2) ? null : when(r), note: word(r),
      recordedBy: word(r), created: r.chance(0.1) ? null : when(r), updated: null, deleted: r.chance(0.1) ? when(r) : null, unseen: r.pick(["雲", " 霞 ", "不可"]),
      securityLevel: r.pick([null, "公開", "機密性2"]), securityCategory: r.pick([null, "技術"]),
    }),
    geometry: { rings: [[[139, 35], [139, 36], [140, 36], [139, 35]]] },
  };
}

/** 表に入れて、報告書の問い（reportSql）と同じく役割の名前の列にした行。 */
async function rowsOf(kind: typeof OBS_TABLE | typeof AREA_TABLE, info: Record<string, unknown>, features: Feature[], n: number): Promise<[string[], unknown[][]]> {
  const client: Client = {
    layer: async () => new LayerInfo(info),
    ask: async (_url, p) => (p.returnCountOnly ? { count: features.length } : p.returnIdsOnly ? { objectIds: features.map((f) => f.attributes!.OBJECTID) } : { features }),
    tokenOf: () => "",
  };
  const table: Table = { name: kind, title: kind, kind, url: `https://x/${n}/FeatureServer/0`, where: null, roles: rolesOf(kind), spatial: null, columns: [] };
  const { columns, rows } = await readEsri(client, table, "", { shape: true });
  return [columns.map((c) => c.role || (c.name === "SHAPE" ? "shape" : c.name)), rows];
}

/** 機密区分は言い方で比べる（TS の表の列は、符号や並びを設定ファイルの名前にそろえてある）。 */
const said = <T extends { level?: string }>(rows: T[]) => rows.map((x) => ({ ...x, level: labelOf(current.value, x.level) }));

interface Py { records: { level: string }[]; areas: { level: string }[]; level: (string | null)[] }

describe.skipIf(!mikageDir())("報告書の行の読み方（MIKAGE と同じ答え）", () => {
  afterAll(() => { current.value = NONE; });

  it("観測記録・不可範囲と、報告書の機密区分", async () => {
    const info = layerOf(OBS_TABLE, "esriGeometryPoint"), areaInfo = layerOf(AREA_TABLE, "esriGeometryPolygon");
    const cases = Array.from({ length: 60 }, (_, i) => {
      const r = rng(300 + i);
      return { info, areaInfo, classification: r.chance(0.8) ? CLASSIFICATION : null,
        records: Array.from({ length: r.int(0, 40) }, (_, n) => recordOf(r, n + 1)), areas: Array.from({ length: r.int(0, 6) }, (_, n) => areaOf(r, n + 1)) };
    });
    const got = runPython<Py[]>("report_rows_py.py", cases)!;
    let read = 0;
    for (const [i, c] of cases.entries()) {
      current.value = c.classification ? classificationOf(c.classification, []) : NONE;
      const records = obsOfRows(...await rowsOf(OBS_TABLE, info, c.records, i));
      const areas = areasOfRows(...await rowsOf(AREA_TABLE, areaInfo, c.areas, 1000 + i));
      expect(said(records), `場面 ${i}`).toEqual(said(got[i].records));
      expect(said(areas), `場面 ${i}`).toEqual(said(got[i].areas));
      expect([true, false].map((with_) => levelOf(reportUsed({ records, areas }, { areas: with_ }))?.name ?? null), `場面 ${i}`).toEqual(got[i].level);
      read += records.length;
    }
    expect(read).toBeGreaterThan(800);
  });

  it("確度の段階（observationVocabulary.confidences）", () => {
    const given = [undefined, null, [], "確定", {}, ["A", "B"], ["A", " A ", "", "B"], [{ label: " 高 " }, "低", { label: "高" }], [{ color: "#fff" }, { label: 3 }, 4, null], [{ label: "" }], [["A"]],
      [{ label: "A", color: "red", note: "確か" }, { label: "B", en: "b" }]];
    const got = runPython<string[][]>("report_rows_py.py", given.map((v) => ({ given: v !== undefined, vocabulary: v === undefined ? null : { confidences: v } })))!;
    given.forEach((v, i) => expect(levelsOf(v === undefined ? {} : { observationVocabulary: { confidences: v } }), JSON.stringify(v)).toEqual(got[i]));
  });
});
