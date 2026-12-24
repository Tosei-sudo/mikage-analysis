// 入力の部品（2 段目）: 選んだ行が何の項目か（表の種類と対象の列から）と、MIKAGE に渡す形。
import { describe, expect, it } from "vitest";
import { INPUT_PARTS, inputPart } from "../../src/dash/inputs";
import { hasThing, linkItems, tableOfData, typeOfColumn, type TableInfo } from "../../src/dash/inputs/items";

const OBS: TableInfo = { name: "OBS", kind: "TBL_OBSERVATION", url: "https://x/FeatureServer/30", roles: { id: "OBS_ID", objectId: "OBJECT_ID", objectName: "OBJECT_NAME", imageId: "IMAGE_ID", imageTime: "IMAGE_TIME", kind: "KIND" } };
const CAT: TableInfo = { name: "CAT", kind: "TBL_IMAGE_CATALOG", url: "https://x/Cat/FeatureServer/0", roles: { id: "IMAGE_ID", acquired: "ACQUIRED_AT" } };
const REQ: TableInfo = { name: "REQ", kind: "TBL_IMAGING_REQUEST", url: "https://x/FeatureServer/40", roles: { id: "REQ_ID", name: "REQ_NAME", start: "START_AT" } };
const rows = [
  { id: "O-1", row: { OBS_ID: "O-1", OBJECT_ID: "T-1", OBJECT_NAME: "あおば", IMAGE_ID: "I-1", IMAGE_TIME: 1_700_000_000_000 } },
  { id: "O-2", row: { OBS_ID: "O-2", OBJECT_ID: "T-1", OBJECT_NAME: "あおば", IMAGE_ID: "I-1", IMAGE_TIME: 1_700_000_000_000 } },
  { id: "O-3", row: { OBS_ID: "O-3", OBJECT_ID: "", OBJECT_NAME: "", IMAGE_ID: "I-2", IMAGE_TIME: null } },
];

describe("入力の部品（2 段目）", () => {
  it("一覧に 4 つ（対象は選ばなくても出す。関心地域は対象なし）", () => {
    expect(INPUT_PARTS.map((x) => x.id)).toEqual(expect.arrayContaining(["reference", "events", "approval", "interests"]));
    expect(inputPart("reference")?.target).toMatchObject({ kind: "TBL_OBSERVATION", optional: true });
    expect(inputPart("events")?.target).toMatchObject({ kind: "TBL_IMAGE_CATALOG", optional: true });
    expect(inputPart("approval")?.target).toMatchObject({ kind: "TBL_IMAGING_REQUEST", guesses: ["REQ_ID"] });
    expect(inputPart("interests")?.target).toBeNull();
  });

  it("データが読む表と、対象の列が何の ID か", () => {
    expect(tableOfData("SELECT * FROM obs o JOIN CAT c ON o.IMAGE_ID = c.IMAGE_ID", [CAT, OBS])?.name).toBe("OBS");
    expect(tableOfData("SELECT 1", [CAT])).toBeNull();
    expect(typeOfColumn(OBS, "obs_id", null)).toBe("observation");
    expect(typeOfColumn(OBS, "IMAGE_ID", null)).toBe("image");
    expect(typeOfColumn(OBS, "OBJECT_ID", "observation")).toBe("thing");
    expect(typeOfColumn(REQ, "REQ_ID", null)).toBe("request");
    expect(typeOfColumn(null, "X", "image")).toBe("image");
  });

  it("選んだ行 → MIKAGE の項目（名前・日時・表の URL。対象物は対象物 ID の列、空と同じものは 1 つ）", () => {
    expect(linkItems(rows, OBS, "observation")).toEqual([
      { type: "observation", id: "O-1", label: "あおば", time: 1_700_000_000_000, layer: OBS.url },
      { type: "observation", id: "O-2", label: "あおば", time: 1_700_000_000_000, layer: OBS.url },
      { type: "observation", id: "O-3", label: "O-3", time: null, layer: OBS.url },
    ]);
    expect(linkItems(rows, OBS, "observation", "thing")).toEqual([{ type: "thing", id: "T-1", label: "あおば", time: 1_700_000_000_000, layer: "" }]);
    expect(hasThing(rows, OBS)).toBe(true);
    expect(hasThing(rows.slice(2), OBS)).toBe(false);
    // 観測記録の画像 ID の列で画像を選んだ: 画像の項目（表は MIKAGE の既定のカタログ）
    const images = [{ id: "I-1", row: rows[0].row }, { id: "I-2", row: rows[2].row }];
    expect(linkItems(images, OBS, "image").map((x) => [x.type, x.id, x.layer])).toEqual([["image", "I-1", ""], ["image", "I-2", ""]]);
    expect(linkItems([{ id: "R-1", row: { REQ_ID: "R-1", REQ_NAME: "東京湾", START_AT: "2026-12-19 09:00" } }], REQ, "request")[0])
      .toMatchObject({ label: "東京湾", layer: REQ.url, time: expect.any(Number) });
    expect(linkItems([{ id: "I-9", row: { IMAGE_ID: "I-9", ACQUIRED_AT: 5 } }], CAT, "image")[0]).toEqual({ type: "image", id: "I-9", label: "I-9", time: 5, layer: CAT.url });
    // 1 件ごとの機密区分のある行は、その区分も（その表の行のときだけ。空なら送らない）
    const marked = { ...OBS, roles: { ...OBS.roles, securityLevel: "SECURITY_LEVEL", securityCategory: "SECURITY_CATEGORY" } };
    const levels = [{ id: "O-1", row: { ...rows[0].row, SECURITY_LEVEL: "機密性3", SECURITY_CATEGORY: "営業情報・技術情報" } }, { id: "O-2", row: { ...rows[1].row, SECURITY_LEVEL: null } }];
    expect(linkItems(levels, marked, "observation").map((x) => x.level)).toEqual(["機密性3//営業情報・技術情報", undefined]);
    expect(linkItems(levels, marked, "image").map((x) => x.level)).toEqual([undefined, undefined]);
  });
});
