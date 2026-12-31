// 「データ管理」の「削除データの復元」の言い方と絞り込み（src/manage/deleted-model.ts）。
import { describe, expect, it } from "vitest";
import type { Line, Row } from "../../src/manage/deleted-api";
import * as dm from "../../src/manage/deleted-model";

const line = (more: Partial<Line> = {}): Line => ({
  id: "r1", type: "record", at: 100, by: "佐藤", team: "第1班", names: ["第八丸"], things: 1, kinds: ["船舶 > 貨物船"], images: ["S1.tif"], records: ["r1"], areas: [], ...more,
});
const row = (id: string, more: Partial<Row> = {}): Row => ({ id, type: "record", name: id, kind: "", activity: "", unseen: "", note: "", imageId: "", imageName: "", time: null, recorder: "", created: null, why: "", ...more });

describe("削除の行の言い方", () => {
  it("記録は対象物の名前、不可範囲は理由、誤検出は画像。3 つより多ければ「ほか」", () => {
    expect(dm.titleOf(line({ names: ["あ", "い", "う", "え", "お"] }))).toBe("あ・い・う ほか 2");
    expect(dm.titleOf(line({ names: [] }))).toBe("（名前なし）");
    expect(dm.titleOf(line({ type: "unseen", kinds: ["雲"], names: [] }))).toBe("雲");
    expect(dm.titleOf(line({ type: "wrong", kinds: [], names: [] }))).toBe("S1.tif");
  });
  it("名前の下に分類と画像。名前と同じ分類・見出しに出した画像は省く", () => {
    expect(dm.aboutOf(line())).toBe("船舶 › 貨物船　S1.tif");
    expect(dm.aboutOf(line({ names: ["船舶"], kinds: ["船舶"], images: ["a", "b"] }))).toBe("画像 2 枚");
    // 分類がいくつもあれば、名前だけ。見出しに出ているものは省く
    expect(dm.aboutOf(line({ names: ["第八丸", "漁船"], kinds: ["船舶 > 貨物船", "船舶 > 漁船", "船舶 > タンカー"] }))).toBe("貨物船・タンカー　S1.tif");
    expect(dm.aboutOf(line({ type: "unseen", kinds: ["雲"] }))).toBe("S1.tif");
    expect(dm.aboutOf(line({ type: "wrong", kinds: [] }))).toBe("");
  });
  it("件数。不可範囲は、一緒に消えた記録も", () => {
    const area = line({ type: "unseen", areas: ["a"], records: ["r1", "r2"] });
    expect([dm.countWord(line()), dm.countWord(area), dm.sizeOf(area)]).toEqual(["1 件", "1 件と記録 2 件", 3]);
  });
});

describe("絞り込み", () => {
  const lines = [line(), line({ at: 90, by: "", team: "", names: ["青葉"], images: ["PNEO-7"] }), line({ at: 80, type: "unseen", names: [], kinds: ["雲"], areas: ["a"], records: [] })];
  const at = (more: Partial<dm.Narrow>) => dm.narrowed(lines, { type: "", who: null, text: "", ...more }).map((x) => x.at);
  it("種類・削除した人（不明も）・文字。文字は出ていない 4 つ目の名前にも当たる", () => {
    expect([at({}), at({ type: "unseen" }), at({ who: "佐藤（第1班）" }), at({ who: "" })]).toEqual([[100, 90, 80], [80], [100, 80], [90]]);
    expect([at({ text: "pneo" }), at({ text: "貨物 八丸" }), at({ text: "不可範囲" }), at({ text: "なし" })]).toEqual([[90], [100], [80], []]);
    expect(dm.narrowed([line({ names: ["あ", "い", "う", "ゑびす"] })], { type: "", who: null, text: "ゑびす" }).length).toBe(1);
  });
  it("削除した人は多い順で、不明は最後。選んでいる人は 0 件でも残す", () => {
    expect(dm.peopleIn(lines, null)).toEqual([{ who: "佐藤（第1班）", count: 2 }, { who: "", count: 1 }]);
    expect(dm.peopleIn([], "鈴木")).toEqual([{ who: "鈴木", count: 0 }]);
  });
});

describe("復元するもの", () => {
  it("選んだもののうち、復元できるものだけを、記録と範囲に分ける", () => {
    const rows = [row("a", { type: "unseen" }), row("r1"), row("r2", { why: "記録し直してある" }), row("r3")];
    expect(dm.idsOf(rows, new Set(["a", "r1", "r2"]))).toEqual({ records: ["r1"], areas: ["a"] });
  });
  it("一度に聞く数まで。範囲が先", () => {
    expect(dm.firstOf({ records: ["1", "2", "3"], areas: ["a"] }, 3)).toEqual({ areas: ["a"], records: ["1", "2"] });
  });
  it("内容は活動・不可の理由・メモ", () => {
    expect(dm.saidIn(row("r", { activity: "停泊", note: "要確認" }))).toBe("停泊　要確認");
    expect([dm.saidIn(row("r", { unseen: "雲" })), dm.saidIn(row("a", { type: "unseen", unseen: "雲" }))]).toEqual(["不可（雲）", "雲"]);
  });
});
