// 表示の部品「MIKAGE と連動」（B1）: 合わせるもの（見え方）、データごとの列（表の種類・役割・候補）、QGIS の今 → 選択
// （選んだ記録が先、なければ開いた画像。合わせるものがなければ外す）、同じ選択か。
import { describe, expect, it } from "vitest";
import { type FollowNow, followDatas, followOpts, followPick, samePick } from "../../src/dash/follow";
import { viewPart } from "../../src/dash/views";

const TABLES: { name: string; kind: string; roles: Record<string, string> }[] = [
  { name: "TBL_IMAGE_CATALOG", kind: "TBL_IMAGE_CATALOG", roles: { id: "IMG_ID" } },
  { name: "TBL_OBSERVATION", kind: "TBL_OBSERVATION", roles: { id: "OBS_ID", imageId: "IMAGE_ID" } },
  { name: "TBL_EVENT", kind: "TBL_EVENT", roles: { id: "EVENT_ID" } },
];
const COLS: Record<string, string[]> = {
  画像: ["IMG_ID", "ACQ_TIME"], 観測記録: ["OBS_ID", "image_id", "KIND"], 集計: ["IMAGE_ID", "N"], イベント: ["EVENT_ID"], 読む前: [],
};
const DEFS = [
  { name: "観測記録", text: "SELECT * FROM TBL_OBSERVATION" }, { name: "画像", text: "SELECT * FROM TBL_IMAGE_CATALOG", key: "IMG_ID" },
  { name: "集計", text: "SELECT IMAGE_ID, COUNT(*) N FROM 観測記録 GROUP BY 1" }, { name: "イベント", text: "SELECT * FROM TBL_EVENT" },
  { name: "読む前", text: "SELECT * FROM TBL_OBSERVATION WHERE 1=0" },
];
const NOW: FollowNow = {
  key: "k1", image: { id: "IMG-1", name: "画像 1", time: null, satellite: "OPT-1" },
  records: [{ id: "R1", image: "IMG-1" }, { id: "R2", image: "IMG-1" }], extent: [139.7, 35.6, 139.8, 35.7],
};

describe("MIKAGE と連動", () => {
  it("部品: 連動の見出し、MIKAGE に聞く、表を選ばずに出す", () => {
    const p = viewPart("follow")!;
    expect([p.group, p.mikage, p.target?.scope, p.target?.optional]).toEqual(["link", true, true, true]);
  });
  it("見え方: なしはすべて合わせ、外したものだけ", () => {
    expect(followOpts(undefined)).toEqual({ records: true, image: true, map: true });
    expect(followOpts({ map: false })).toEqual({ records: true, image: true, map: false });
  });
  it("データごとの列: 表の種類と役割の列（大文字・小文字は問わない）、パネルのデータが先", () => {
    const ds = followDatas(DEFS, TABLES, (n) => COLS[n] ?? [], "画像");
    expect(ds.map((d) => [d.name, d.kind, d.idColumn, d.imageColumn])).toEqual([
      ["画像", "TBL_IMAGE_CATALOG", "IMG_ID", "IMG_ID"],
      ["観測記録", "TBL_OBSERVATION", "OBS_ID", "image_id"],
      ["集計", "", "", "IMAGE_ID"],
      ["イベント", "TBL_EVENT", "", ""],
      ["読む前", "TBL_OBSERVATION", "", ""],
    ]);
  });
  it("選んだ記録があれば観測記録で、なければ開いた画像を画像カタログで（なければ画像 ID の列のデータで）", () => {
    const ds = followDatas(DEFS, TABLES, (n) => COLS[n] ?? []);
    const all = followOpts(undefined);
    expect(followPick(NOW, ds, all)).toEqual({ data: "観測記録", column: "OBS_ID", keys: ["R1", "R2"], label: "MIKAGE で選択した記録（2 件）" });
    expect(followPick({ ...NOW, records: [NOW.records[0]] }, ds, all)?.label).toBe("MIKAGE で選択した記録（1 件）");
    expect(followPick({ ...NOW, records: [] }, ds, all)).toEqual({ data: "画像", column: "IMG_ID", keys: ["IMG-1"], label: "MIKAGE の画像 画像 1" });
    expect(followPick(NOW, ds, { ...all, records: false })?.data).toBe("画像");
    // 画像カタログのデータがない: 観測記録の画像 ID の列で（その画像の記録）
    const noCatalog = ds.filter((d) => d.name !== "画像");
    expect(followPick({ ...NOW, records: [] }, noCatalog, all)).toEqual({ data: "観測記録", column: "image_id", keys: ["IMG-1"], label: "MIKAGE の画像 画像 1" });
    // 観測記録のデータがない: 記録は合わせず、画像
    expect(followPick(NOW, ds.filter((d) => d.kind !== "TBL_OBSERVATION"), all)?.keys).toEqual(["IMG-1"]);
    // 何も開いていない・合わせない: 外す
    expect(followPick({ ...NOW, image: null, records: [] }, ds, all)).toBeNull();
    expect(followPick(NOW, ds, { ...all, records: false, image: false })).toBeNull();
  });
  it("同じ選択か（同じなら選び直さない）", () => {
    const a = { data: "画像", column: "IMG_ID", keys: ["A"], label: "x" };
    expect(samePick(a, { ...a, label: "y" })).toBe(true);
    expect(samePick(a, { ...a, keys: ["B"] })).toBe(false);
    expect(samePick(null, null)).toBe(true);
    expect(samePick(a, null)).toBe(false);
  });
});
