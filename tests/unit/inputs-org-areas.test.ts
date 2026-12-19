// 入力「共有の関心地域」の決まり（src/dash/org-areas.ts）: 絞り込み・並び・目印・送る項目。
import { describe, expect, it } from "vitest";
import { inputPart } from "../../src/dash/inputs";
import {
  type OrgArea, STOPPED, areaShown, areasShown, blankForm, formChanges, formEdited, formOf, formProblem, markCounts, marksOf, requestsText, sortAreas,
} from "../../src/dash/org-areas";

const area = (over: Partial<OrgArea>): OrgArea => ({
  key: over.id || "oid:1", oid: 1, id: "", name: "", kana: "", aliases: "", use: "関心地域", kind: "", kindEn: "", country: "", category: "", parent: "",
  ownerGroup: "", priority: null, color: "", note: "", nameEn: "", active: true, updatedAt: null, updatedBy: "", interest: true, shape: "頂点 4",
  colorShown: "", ...over,
});

const yokosuka = area({ oid: 1, id: "NA-000101", name: "横須賀港", kana: "よこすかこう", aliases: "横須賀, Yokosuka", priority: 100, updatedAt: 1000,
  requests: { total: 2, active: 1, following: 1 } });
const nagaura = area({ oid: 2, id: "NA-000102", name: "長浦港", kana: "ながうらこう", updatedAt: 10, marks: ["1 年以上更新なし", "国なし"] });
const old = area({ oid: 3, id: "na-000103", name: "旧施設", kana: "きゅうしせつ", active: false, marks: ["国なし"] });
const noId = area({ oid: 4, id: "", name: "名なし", kana: "", marks: ["管理番号なし", "形なし"] });
const all = [yokosuka, nagaura, old, noId];
const none = { scope: null, find: "", mark: "", stopped: false };

describe("部品", () => {
  it("一覧を自分で出す（ほかのパネルの選択で絞る・表がなくても出す）", () => {
    expect(inputPart("org_areas")).toMatchObject({ label: "共有の関心地域", target: { kind: "TBL_NAMED_AREA", role: "id", guesses: ["NAMED_AREA_ID"], scope: true, optional: true } });
  });
});

describe("一覧", () => {
  it("停止中は「停止中も」のときだけ・目印に停止中", () => {
    expect(areasShown(all, none, "name").map((a) => a.oid)).not.toContain(3);
    expect(areasShown(all, { ...none, stopped: true }, "name").map((a) => a.oid)).toContain(3);
    expect(marksOf(old)).toEqual(["国なし", STOPPED]);
    expect(areasShown(all, { ...none, mark: STOPPED }, "name").map((a) => a.oid)).toEqual([3]);
  });

  it("目印で絞る（どれかがある・その目印）", () => {
    expect(areasShown(all, { ...none, mark: "any" }, "name").map((a) => a.oid).sort()).toEqual([2, 4]);
    expect(areasShown(all, { ...none, mark: "国なし", stopped: true }, "name").map((a) => a.oid).sort()).toEqual([2, 3]);
    expect(markCounts(all)[0]).toEqual(["国なし", 2]);
  });

  it("ほかのパネルの選択（管理番号。大文字・小文字は見ない）で絞る", () => {
    expect(areasShown(all, { ...none, scope: new Set(["NA-000103", "na-000101"]), stopped: true }, "name").map((a) => a.oid).sort()).toEqual([1, 3]);
    expect(areasShown(all, { ...none, scope: new Set() }, "name")).toEqual([]);
  });

  it("言葉で絞る（名前・よみがな・別名・管理番号。幅・かなを見ない）", () => {
    const hit = (find: string) => all.filter((a) => areaShown(a, { ...none, find, stopped: true })).map((a) => a.oid);
    expect(hit("ヨコスカ")).toEqual([1]);
    expect(hit("ｙｏｋｏｓｕｋａ")).toEqual([1]);
    expect(hit("na-000102")).toEqual([2]);
    expect(hit("港 なが")).toEqual([2]);
    expect(hit("ない")).toEqual([]);
  });

  it("並び: 名前順（よみがな）・更新の古い順（なしが先）・重要度順（1 が先、空は 500）", () => {
    expect(sortAreas(all, "name").map((a) => a.oid)).toEqual([3, 2, 1, 4]);
    expect(sortAreas(all, "stale").map((a) => a.oid)).toEqual([3, 4, 2, 1]);
    expect(sortAreas([nagaura, yokosuka, area({ oid: 9, name: "低", priority: 900 })], "priority").map((a) => a.oid)).toEqual([1, 2, 9]);
  });

  it("依頼の数の言葉", () => {
    expect(requestsText(yokosuka.requests)).toBe("依頼 2（有効 1）");
    expect(requestsText({ total: 0, active: 0, following: 0 })).toBe("");
    expect(requestsText(undefined)).toBe("");
  });
});

describe("入力欄・送る項目", () => {
  const has = new Set(["id", "kana", "alias", "use", "kind", "country", "category", "priority", "color", "note", "active"]);

  it("直すときは変えたものだけ（名前はいつも・レイヤーにない項目は送らない）", () => {
    const f = { ...formOf(yokosuka), kana: "よこすかこう ", priority: "", note: "主要", parent: "NA-1" };
    expect(formChanges(f, yokosuka, has)).toEqual({ oid: 1, name: "横須賀港", priority: null, note: "主要" });
    expect(formEdited(formOf(yokosuka), yokosuka, has)).toBe(false);
    expect(formEdited(f, yokosuka, has)).toBe(true);
    // 上位の地域はこのレイヤーにない: 変えても直したことにならない
    expect(formEdited({ ...formOf(yokosuka), parent: "NA-1" }, yokosuka, has)).toBe(false);
  });

  it("新しいときは書いたもの（用途・有効はいつも）", () => {
    const f = { ...blankForm(), name: " 新港 ", priority: "20", category: "port" };
    expect(formChanges(f, null, has)).toEqual({ name: "新港", use: "関心地域", category: "port", priority: 20, active: true });
    expect(formEdited(blankForm(), null, has)).toBe(false);
    expect(formEdited(f, null, has)).toBe(true);
  });

  it("保存の前の確かめ", () => {
    expect(formProblem(blankForm(), true)).toBe("名前を入力");
    expect(formProblem({ ...blankForm(), name: "a" }, false)).toBe("形が必要（地図のパネルで描く）");
    expect(formProblem({ ...blankForm(), name: "a", priority: "0" }, true)).toContain("重要度");
    expect(formProblem({ ...blankForm(), name: "a", color: "red" }, true)).toContain("色は #rrggbb");
    expect(formProblem({ ...blankForm(), name: "a", priority: "1000", color: "#12abef" }, true)).toBe("");
  });
});
