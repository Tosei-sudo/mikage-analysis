// 「データ管理」の「記録の付け直し」の計算（src/manage/relabel-model.ts）: 条件、札の言葉、並べ替え、選び方、絵、付け直す先、欄の言い方。
import { describe, expect, it } from "vitest";
import type { ClassRow, Detail } from "../../src/manage/api";
import * as m from "../../src/manage/model";
import type { ClassPreview, Item, Where, WordPreview } from "../../src/manage/relabel-api";
import * as rm from "../../src/manage/relabel-model";
import { dayValue } from "../../src/tickets/model";

const row = (name: string): ClassRow => ({ id: `id:${name}`, path: name.split(" > "), aliases: [], members: 0, rows: 0, below: 0, last: null });
const tree = m.treeOf(["船舶", "船舶 > 貨物船", "船舶 > 貨物船 > コンテナ船", "船舶 > 漁船", "航空機"].map(row));
const areas = rm.areaKeys([{ id: "0", name: "東京湾", kind: "海域" }, { id: "1", name: "本港", kind: "港" }, { id: "2", name: "本港", kind: "港" }]);
const conds = (more: Partial<rm.Conds>): rm.Conds => ({ ...rm.NONE, ...more });
const day = (text: string, end = false) => dayValue(text, end)!;

describe("条件", () => {
  it("使わないものは省く。終わりの日は、その日の終わりまで（翌日の 0 時の前）", () => {
    expect(rm.whereOf(rm.NONE, areas)).toBeNull();
    expect(rm.whereOf(conds({ text: "  " }), areas)).toBeNull();
    // 「下の分類も」だけでは条件にならない
    expect(rm.whereOf(conds({ below: true }), areas)).toBeNull();
    expect(rm.whereOf(conds({ classes: ["a"], below: true, activities: [""], from: day("2026-01-01"), to: day("2026-01-31", true), max: 230, text: " 丸 青 " }), areas))
      .toEqual({ classes: ["a"], below: true, activities: [""], from: day("2026-01-01"), to: day("2026-02-01"), length: { max: 230 }, text: "丸 青" });
  });
  it("地域は種類と名前で覚える。番号が変わっても同じ地域、なくなったら知らせる", () => {
    const c = conds({ areas: [...areas.keys()].slice(1) });
    expect(rm.whereOf(c, areas)!.areas).toEqual(["1", "2"]);
    const next = rm.areaKeys([{ id: "0", name: "本港", kind: "港" }, { id: "1", name: "東京湾", kind: "海域" }]);
    expect(rm.whereOf(conds({ areas: [[...areas.keys()][0]] }), next)!.areas).toEqual(["1"]);
    expect([rm.wrongOf(c, areas), rm.wrongOf(c, next)]).toEqual(["", "今の登録にない地域: 本港"]);
  });
  it("始まりと終わり・下限と上限が逆なら知らせる。札を外すと、その種類だけが消える", () => {
    expect(rm.wrongOf(conds({ from: 2, to: 1 }), areas)).toBe("撮像日時の始まりが終わりより後");
    expect(rm.wrongOf(conds({ min: 5, max: 3 }), areas)).toBe("長さの下限が上限より大");
    expect(rm.without(conds({ classes: ["a"], below: true, min: 5, max: 9, text: "x" }), "classes")).toEqual(conds({ min: 5, max: 9, text: "x" }));
    expect(rm.without(conds({ min: 5, max: 9 }), "length")).toEqual(rm.NONE);
  });
  it("SQL の結果から渡した記録は、ほかの条件と一緒に渡す。一覧に入らなかった数を言うのは、それだけで絞ったとき", () => {
    expect(rm.whereOf(conds({ records: ["a", "b"], max: 9 }), areas)).toEqual({ records: ["a", "b"], length: { max: 9 } });
    const where: Where = { records: ["a", "b", "c"] };
    expect(rm.outOf(where, 1, "word")).toBe("渡した 3 件のうち 2 件は対象外（削除済み・消失・不可）");
    expect(rm.outOf(where, 0, "class")).toBe("渡した 3 件のうち 3 件は対象外（削除済み）");
    expect([rm.outOf(where, 3, "word"), rm.outOf({ ...where, text: "丸" }, 1, "word"), rm.outOf({ text: "丸" }, 1, "word")]).toEqual(["", "", ""]);
  });
  it("札の言葉", () => {
    const said = (key: rm.Key, more: Partial<rm.Conds>) => rm.wordsOfCond(conds(more), key, tree);
    expect(said("classes", { classes: ["id:船舶 > 貨物船"] })).toBe("船舶 › 貨物船 だけ");
    expect(said("classes", { classes: ["id:船舶 > 貨物船"], below: true })).toBe("船舶 › 貨物船 と下の分類");
    expect(said("classes", { classes: ["id:船舶 > 漁船"] })).toBe("船舶 › 漁船");
    expect(said("classes", { classes: ["id:船舶 > 漁船", "id:船舶 > 貨物船 > コンテナ船"], below: true })).toBe("漁船・コンテナ船");
    expect(said("time", { from: day("2026-01-01") })).toBe("2026/1/1 から");
    expect(said("time", { from: day("2026-01-01"), to: day("2026-03-31", true) })).toBe("2026/1/1 〜 3/31");
    expect(said("time", { from: day("2025-12-01"), to: day("2026-03-31", true) })).toBe("2025/12/1 〜 2026/3/31");
    expect(said("time", { from: day("2026-01-01"), to: day("2026-01-01", true) })).toBe("2026/1/1");
    expect([said("length", { min: 190 }), said("length", { min: 0, max: 230 })]).toEqual(["190 m 以上", "0 〜 230 m"]);
    expect(said("areas", { areas: [...areas.keys()] })).toBe("東京湾・本港・本港");
    expect(said("activities", { activities: ["", "停泊"] })).toBe("記入なし・停泊");
    expect(said("records", { records: Array.from({ length: 1200 }, (_, i) => `R-${i}`) })).toBe("1,200 件");
    expect(said("observers", { observers: ["あ", "い", "う", "え", "お"] })).toBe("あ・い・う ほか 2");
  });
});

const item = (id: string, more: Partial<Item> = {}): Item => ({ id, name: id, kind: "船舶 > 貨物船", classId: "c", member: false, length: 100, rows: 1, last: 1, record: null, ...more });

describe("対象物の一覧", () => {
  it("数は大きい順、名前はあいうえお順。長さのないものは、逆にしても後ろ", () => {
    const list = [item("b10", { length: null }), item("b2", { length: 50 }), item("a", { length: 200 })];
    const ids = (key: rm.SortKey, back = false) => rm.sorted(list, key, back).map((t) => t.id).join(" ");
    expect([ids("length"), ids("length", true), ids("name"), ids("name", true)]).toEqual(["a b2 b10", "b2 a b10", "a b2 b10", "b10 b2 a"]);
  });
  it("Shift で、前に押した所から続けて。外すときも同じ", () => {
    const order = ["a", "b", "c", "d"];
    expect([...rm.flipped(new Set(), order, "b", "")]).toEqual(["b"]);
    expect([...rm.flipped(new Set(["d"]), order, "b", "d")].sort()).toEqual(["b", "c", "d"]);
    expect([...rm.flipped(new Set(order), order, "b", "d")]).toEqual(["a"]);
    // 前に押したものが一覧から消えていたら、1 つだけ
    expect([...rm.flipped(new Set(), order, "c", "z")]).toEqual(["c"]);
  });
  it("絵の問い: 広さは長さに合わせる。切り出せなければ理由", () => {
    const record = { id: "r", imageId: "IMG", imageName: "IMG.tif", imageFile: "a.tif", pixelX: 10, pixelY: 20, lon: 139.7, lat: 35.4, time: 1 };
    expect(rm.shotOf(item("a", { length: 200, record }), 400)).toEqual({ image: "IMG", name: "IMG.tif", lon: 139.7, lat: 35.4, span: 340, size: 400, file: "a.tif", px: 10, py: 20 });
    expect([rm.spanFor(null), rm.spanFor(5), rm.spanFor(99_999)]).toEqual([200, 60, 5000]);
    expect([rm.shotOf(item("a"), 400), rm.shotOf(item("a", { record: { ...record, lon: null } }), 400), rm.shotOf(item("a", { record: { ...record, imageId: "", imageName: "" } }), 400)]).toEqual(["在の記録なし", "位置なし", "画像なし"]);
  });
});

describe("付け直す先と件数", () => {
  it("新しい分類の上の分類: 選んだ対象物の分類の上。大分類なら、その中。いくつもあれば共通の上", () => {
    expect([["船舶 > 貨物船", "船舶 > 貨物船"], ["船舶"], ["船舶 > 貨物船 > コンテナ船", "船舶 > 漁船"], ["船舶 > 貨物船", "船舶 > 貨物船 > コンテナ船"], ["船舶", "航空機"], []].map(rm.parentFor))
      .toEqual(["船舶", "船舶", "船舶", "船舶 > 貨物船", "", ""]);
  });
  const preview = (more: Partial<ClassPreview>): ClassPreview => ({
    kind: "CLASS_RELABEL", before: ["船舶 > 貨物船"], after: "船舶 > コンテナ船", things: 8, same: 0, gone: 0, counts: [], total: 74, deleted: 0, rest: { rows: 0, from: null, to: null, forced: 0, left: 0 },
    individuals: { moved: 0, names: [], things: 0 }, mixed: [], made: null, rules: { count: 0, list: [], why: "" }, expect: "", ...more,
  });
  it("条件の外の記録: なければ出さない。外しても付け直すものがあれば言う。すべてそうなら選べない", () => {
    const rest = { rows: 21, from: day("2025-03-01"), to: day("2025-12-30"), forced: 2, left: 0 };
    expect(rm.restOf(preview({}), true)).toBeNull();
    expect(rm.restOf(preview({ rest }), true)).toEqual({ locked: false, text: "74 件のうち 21 件（2025/3/1 〜 12/30）" });
    expect(rm.restOf(preview({ rest: { ...rest, rows: 0, forced: 0 } }), false)).toBeNull();
    // 外したとき: 変えないで残す数と、それでも付け直す数
    expect(rm.restOf(preview({ rest: { ...rest, rows: 0, forced: 0, left: 17 } }), false)).toEqual({ locked: false, text: "条件の外の 17 件は変えない" });
    expect(rm.restOf(preview({ rest: { ...rest, rows: 4, left: 17 } }), false)!.text).toBe("条件の外の 17 件は変えない。登録のある個体と、大分類が変わる対象物（2 個）の 4 件は付け直す");
    // 外しても何も残らなければ、選べない
    const all = { locked: true, text: "74 件のうち 21 件（2025/3/1 〜 12/30）。登録のある個体と、大分類が変わる対象物は、すべて付け直す" };
    expect([rm.restOf(preview({ rest: { ...rest, forced: 8 } }), true), rm.restOf(preview({ rest }), false)]).toEqual([all, all]);
  });
  it("書き換えるものの下に書くこと", () => {
    expect(rm.notesOf(preview({}))).toEqual([]);
    expect(rm.notesOf(preview({ gone: 1, same: 3, deleted: 2, mixed: ["甲"], individuals: { moved: 1, names: ["乙"], things: 2 }, made: { name: "コンテナ船", from: "船舶 > 貨物船", activities: [], plan: true } }))).toEqual([
      "新しい分類「コンテナ船」に、「貨物船」の平面図を写す", "選んでいない対象物 2 個も、同じ個体なので一緒に付け直す", "条件に合わなくなった対象物 1 個は変えない（ほかの人が先に変更）", "すでに「コンテナ船」の対象物 3 個は、そのまま",
      "変えない対象物（別の個体の記録がまざる）: 甲", "観測記録のうち 2 件は削除済み（復元したときのために書き換え）",
    ]);
    expect([rm.ruleWords("船舶 > 貨物船", "*"), rm.ruleWords("船舶", "停泊")]).toEqual(["船舶 › 貨物船", "船舶・停泊"]);
  });
  it("活動の付け直し: 変えない数と、活動の一覧にない分類", () => {
    const word: WordPreview = { kind: "ACTIVITY_RELABEL", before: ["停泊", "記入なし"], after: "荷役", things: 3, same: 4, gone: 2, counts: [], total: 5, unlisted: [], rules: { count: 0, list: [], why: "" }, expect: "" };
    expect(rm.notesOf(word)).toEqual(["条件に合わなくなった記録 2 件は変えない（ほかの人が先に変更）", "すでに「荷役」の記録 4 件は、そのまま"]);
    expect(rm.unlistedOf(word)).toBe("");
    expect(rm.unlistedOf({ ...word, unlisted: [{ kind: "船舶 > 漁船", rows: 3 }] })).toBe("「荷役」が活動の一覧にない分類: 船舶 › 漁船（3 件）。付け直しても、一覧には足さない");
    expect([m.kindWord(word), m.wordsOfChange(word), m.namesBefore(word.before, word.after)]).toEqual(["活動の付け直し", { before: "停泊・記入なし", after: "荷役" }, ["停泊"]]);
    expect(m.wordsOfChange({ ...word, before: ["甲", "乙", "ほか 3 個の活動"] }).before).toBe("甲・乙 ほか 3");
  });
  it("変更の記録では「分類の付け直し」。前の分類が多ければ、残りの数", () => {
    const c: Pick<Detail, "kind" | "before" | "after"> = { kind: "CLASS_RELABEL", before: ["甲", "乙", "丙", "丁", "戊"].map((x) => `船舶 > ${x}`), after: "船舶 > コンテナ船" };
    expect([m.kindWord(c), m.wordsOfChange(c)]).toEqual(["分類の付け直し", { before: "甲・乙・丙 ほか 2", after: "コンテナ船" }]);
    // 種別のない記録と、変更の記録に並べきれなかった分（MIKAGE が書く「ほか 5 個の分類」）
    const more = [...c.before, "分類なし", "ほか 5 個の分類"];
    expect(m.wordsOfChange({ ...c, before: more }).before).toBe("甲・乙・丙 ほか 8");
    expect(m.wordsOfChange({ ...c, before: ["船舶 > 甲", "分類なし"] }).before).toBe("甲・分類なし");
    expect(m.namesBefore([c.after, ...more], c.after)).toEqual(c.before);
  });
});
