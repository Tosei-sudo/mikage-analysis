// ダッシュボードの入力の部品（手元用）: パネルの読み書き・使い方（手元／大画面）・対象の列と行・画像の渡し方・書いたあとに読み直すもの。
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { layoutValue, parseLayout, DASH_FORMAT, DASH_VERSION, MIKAGE_VIEWS, type Panel } from "../../src/dash/model";
import { INPUT_PARTS, imageItem, inputPart, tablesWritten, targetColumn, targetRows, toReload, valueOf } from "../../src/dash/inputs";

const panel = (p: Partial<Panel>): Partial<Panel> => ({ id: "p1", kind: "input", title: "", x: 0, y: 0, w: 5, h: 7, lang: "sql", text: "", ...p });

describe("入力のパネル", () => {
  it("部品・対象の列を読み、残す（部品の名前は英小文字・数字・_）", () => {
    const l = parseLayout({ format: DASH_FORMAT, version: DASH_VERSION, panels: [
      panel({ id: "a", input: { part: "review", column: "IMG_ID" } }),
      panel({ id: "b", input: { part: "Bad Name" } as never }),
      panel({ id: "c" }),
    ] });
    expect(l.panels.map((p) => p.input)).toEqual([{ part: "review", column: "IMG_ID" }, { part: "" }, { part: "" }]);
    expect(layoutValue(l).panels[0].input).toEqual({ part: "review", column: "IMG_ID" });
  });
  it("汎用の「パネルを追加」には出さない（MIKAGE の部品）", () => {
    expect(MIKAGE_VIEWS.has("input")).toBe(true);
  });
  it("使い方: 大画面だけ残す（なしは手元）", () => {
    const base = { format: DASH_FORMAT, version: DASH_VERSION, panels: [] };
    expect(parseLayout({ ...base, use: "wall" }).use).toBe("wall");
    expect(parseLayout({ ...base, use: "desk" }).use).toBeUndefined();
    expect(layoutValue(parseLayout({ ...base, use: "wall" })).use).toBe("wall");
    expect("use" in layoutValue(parseLayout(base))).toBe(false);
  });
  it("部品は 1 行 1 つ（名前が重ならない・MIKAGE の名前の決まり）", () => {
    const ids = INPUT_PARTS.map((x) => x.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[a-z][a-z0-9_]*$/);
    expect(inputPart("review")?.target?.most).toBe(1);
    expect(inputPart("work")?.target?.most).toBeGreaterThan(1);
    expect(inputPart("check")?.target).toBeNull();
    expect(inputPart("nothing")).toBeNull();
  });
});

describe("対象", () => {
  const cols = ["OBJECTID", "img_id", "ACQ", "SENSOR", "カタログ"];
  it("列: 決めた列・役割の列・候補・データの ID の列の順（大文字・小文字は問わない）", () => {
    expect(targetColumn(cols, "", "OBJECTID", "IMG_ID", ["IMAGE_ID"])).toBe("img_id");
    expect(targetColumn(cols, "SENSOR", "OBJECTID", "IMG_ID", [])).toBe("SENSOR");
    expect(targetColumn(["OBJECTID", "IMAGE_ID"], "", "OBJECTID", "IMG_ID", ["IMAGE_ID"])).toBe("IMAGE_ID");
    expect(targetColumn(["OBJECTID"], "", "OBJECTID", "IMG_ID", ["IMAGE_ID"])).toBe("OBJECTID");
    expect(targetColumn(["A"], "", "", "IMG_ID", ["IMAGE_ID"])).toBe("");
  });
  it("行: 空の ID は除き、同じ ID は 1 つ、上限まで", () => {
    const rows = [[1, "A", null, "S1", ""], [2, "", null, "", ""], [3, "A", null, "S1", ""], [4, "B", null, "S2", ""], [5, "C", null, "", ""]];
    const all = targetRows(cols, rows, "img_id");
    expect(all.list.map((x) => x.id)).toEqual(["A", "B", "C"]);
    expect(all.more).toBe(false);
    const two = targetRows(cols, rows, "img_id", 2);
    expect(two.list.map((x) => x.id)).toEqual(["A", "B"]);
    expect(two.more).toBe(true);
    expect(valueOf(all.list[1].row, "sensor")).toBe("S2");
  });
  it("画像: カタログは「カタログ」の列か、データの表の名前。日時は数か文字", () => {
    const [t] = targetRows(["IMG_ID", "ACQ", "SENSOR", "カタログ"], [["X1", "2026-12-13 01:30:00", "OPT", "衛星画像2"]], "IMG_ID").list;
    const i = imageItem(t, { acquired: "ACQ", sensor: "SENSOR" }, "衛星画像");
    expect(i).toMatchObject({ id: "X1", catalog: "衛星画像2", sensor: "OPT" });
    expect(i.time).toBe(Date.UTC(2026, 11, 12, 16, 30));
    const [u] = targetRows(["IMG_ID", "ACQ"], [["X2", 1700000000000]], "IMG_ID").list;
    expect(imageItem(u, { acquired: "ACQ", sensor: "" }, "衛星画像")).toEqual({ id: "X2", catalog: "衛星画像", time: 1700000000000, sensor: "" });
  });
});

describe("書いたあと", () => {
  const tables = [
    { name: "TBL_IMAGE_REVIEW", url: "http://x/arcgis/rest/services/Work/FeatureServer/2" },
    { name: "TBL_IMAGE_DONE", url: "http://x/arcgis/rest/services/Work/FeatureServer/3/" },
    { name: "TBL_IMAGE_CATALOG", url: "http://x/arcgis/rest/services/Catalog/FeatureServer/0" },
  ];
  it("書いた表の URL → 表の名前（末尾の / と大文字・小文字は問わない）", () => {
    expect(tablesWritten(["http://X/arcgis/rest/services/Work/FeatureServer/3", "http://x/arcgis/rest/services/Work/FeatureServer/2/"], tables))
      .toEqual(["TBL_IMAGE_REVIEW", "TBL_IMAGE_DONE"]);
    expect(tablesWritten([], tables)).toEqual([]);
  });
  it("その表を読むデータと、自分の問いのパネル（入力のパネルとデータのパネルは除く）", () => {
    const data = [
      { name: "評価", lang: "sql" as const, text: "SELECT * FROM TBL_IMAGE_REVIEW", key: "" },
      { name: "画像", lang: "sql" as const, text: "SELECT * FROM TBL_IMAGE_CATALOG", key: "" },
    ];
    const ps = [
      panel({ id: "n", kind: "number", text: "SELECT COUNT(*) FROM tbl_image_done" }),
      panel({ id: "t", kind: "table", text: "SELECT * FROM \"評価\"", data: "評価" }),
      panel({ id: "i", kind: "input", text: "SELECT * FROM TBL_IMAGE_DONE", input: { part: "work" } }),
    ] as Panel[];
    expect(toReload(["TBL_IMAGE_REVIEW", "TBL_IMAGE_DONE"], data, ps)).toEqual({ data: ["評価"], panels: ["n"] });
    expect(toReload([], data, ps)).toEqual({ data: [], panels: [] });
  });
});

describe("書き込みは MIKAGE の入力の窓口だけ", () => {
  const root = join(__dirname, "..", "..", "src");
  const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx|js)$/.test(n) ? [p] : [];
  });
  it("mikage/input へ送るのは input-api.ts だけ（部品は inputCall で）", () => {
    for (const f of files(root)) {
      if (f.endsWith("input-api.ts")) continue;
      expect(readFileSync(f, "utf-8"), f).not.toMatch(/["'`]mikage\/input/);
    }
  });
});
