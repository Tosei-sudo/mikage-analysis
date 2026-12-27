// 入力「観測記録の作成」の AI の結果の決まり（src/dash/inputs/obs-new-ai.ts）: 出どころの言葉・数・要確認の順・継続に添える結果・
// 書いた分を外す・フォームの値・画像の印。DOM なし。
import Polygon from "ol/geom/Polygon";
import { describe, expect, it } from "vitest";
import { type Around, type Carried, type KindInfo, type Rec, blank, boardOf, bodyOf, chipsOf, fitActivity, isTyped } from "../../src/dash/inputs/obs-new";
import {
  type AiRead, type AiResult, aiOf, boardWith, candidatesOf, formOfMatch, formOfNew, foundFor, nameOf, nextOf, originOf, placeOf, queueOf, readScores, scoresText, summaryOf,
  withoutDone,
} from "../../src/dash/inputs/obs-new-ai";
import { boardFeatures } from "../../src/dash/views/record-marks";

const KINDS = ["船舶", "船舶 > 貨物船", "航空機"];
const RING: [number, number][] = [[139.7, 35.3], [139.701, 35.3], [139.701, 35.301], [139.7, 35.3]];
const result = (tag: string, more: Partial<AiResult> = {}): AiResult => ({
  tag, source: "外部AI", cls: "ship", called: "船舶", kind: "船舶", problem: "", name: "", activity: "", confidence: "推定", note: "", score: 0.9, model: "m1", detectedAt: null,
  lon: 139.71, lat: 35.31, length: 90, width: null, heading: 45, ring: null, origin: "外部AI（m1）", state: "new", ...more,
});
const record = (more: Partial<Rec> = {}): Rec => ({
  id: "R1", objectId: "O1", name: "船舶-1", kind: "船舶 > 貨物船", activity: "停泊", confidence: "推定", quantity: null, note: "前の備考", present: true, unseen: "",
  imageId: "A", imageTime: 1_000, updatedAt: 5, lon: 139.7, lat: 35.3, length: 120, width: 20, heading: 30, file: "a.tif", px: 10, py: 20, building: "", by: "x", mine: true, review: "", ...more,
});
const thing = (n: number): Carried => ({ ...record({ id: `R${n}`, objectId: `O${n}`, name: `船舶-${n}` }), side: "before", imageName: "A", satellite: "S", area: "", unclassed: false });
const option = (object: string, distance = 30) => ({ object, name: "", kind: "船舶", distance, text: "", reasons: ["前の位置から 30 m"], rule: "" });
/** O1 に確かな一致（点検で継続）、O2 に低い一致、O3 は候補（t3）、O4 は該当なし。t5 は確信度なし、t6 はこの画像の記録と同じ場所。 */
const read = (more: Partial<AiRead> = {}): AiRead => ({
  on: true, why: "", problems: [], checks: true, total: 6, below: 0, recorded: 0, rejected: 0, unplaced: 0, more: 0, over: 0, maybe: { O3: "t3" }, none: ["O4"],
  results: [
    result("t1", { state: "matched", object: "O1", distance: 22.4, reasons: ["前の位置から 22 m"], sure: true, settled: true, score: 0.92, ring: RING }),
    result("t2", { state: "matched", object: "O2", distance: 1_250, sure: false, score: 0.55, length: null }),
    result("t3", { score: 0.4, options: [option("O3"), option("O9")] }), result("t5", { score: null }), result("t6", { state: "here", record: "N1" }),
  ], ...more,
});
const around: Around = {
  image: { id: "B", name: "B", time: 2_000, satellite: "S", scenes: 1, ids: ["B"], qgis: false }, recordId: "N9", confidence: null,
  work: { on: true, shared: true, mine: "", holders: [], open: [], why: "" }, kinds: KINDS, records: [], carried: [1, 2, 3, 4].map(thing), more: 0, gap: 0, gapWhy: "", areas: [],
  keeps: { unseen: true, quantity: true, building: true },
};

describe("AI の結果の決まり", () => {
  it("確信度の下限・確認不要は、選べる値だけを覚える", () => {
    expect(readScores("0.5,0.9")).toEqual({ least: 0.5, sure: 0.9 });
    expect([readScores(null), readScores("0.55,2"), readScores("x")]).toEqual([0, 1, 2].map(() => ({ least: 0, sure: 0.8 })));
    expect(readScores(scoresText({ least: 0.7, sure: 0.95 }))).toEqual({ least: 0.7, sure: 0.95 });
  });
  it("出どころ: 一致・候補・該当なし。AI の結果のない画像・対象の外の大分類は出さない", () => {
    const ai = aiOf(read());
    expect(["O1", "O2", "O3", "O4"].map((o) => [originOf(ai, o)?.look, originOf(ai, o)?.text])).toEqual([
      ["sure", "AI 一致 0.92・22 m"], ["match", "AI 一致 0.55・1.3 km"], ["maybe", "AI 候補 0.40・30 m"], ["none", "AI 該当なし"],
    ]);
    expect([originOf(ai, "O5"), originOf(null, "O1")]).toEqual([null, null]);
    expect(originOf(ai, "O1")!.tip).toContain("点検して完了");
    expect(originOf(ai, "O2")!.tip).not.toContain("点検して完了");
    expect(originOf(aiOf(read({ why: "列なし" })), "O1")!.tip).not.toContain("継続");
  });
  it("数の言葉", () => {
    expect(summaryOf(aiOf(read()))).toBe("AI 一致 2（点検で継続 1）・新規 2・該当なし 1");
    expect(summaryOf(aiOf(read({ more: 3 })))).toContain("新規 5");
    const none = { results: [], maybe: {}, none: [] };
    expect(summaryOf(aiOf(read({ ...none, total: 0 })))).toBe("AI の結果なし");
    expect(summaryOf(aiOf(read({ ...none, total: 0, problems: ["つながらない"] })))).toBe("AI の結果の取得に失敗");
    expect(summaryOf(aiOf(read({ ...none, total: 4, below: 4 })))).toContain("下限より低い 4 件");
    expect(summaryOf(aiOf(read({ ...none, total: 4 })))).toBe("AI の結果はすべて記録済み");
  });
  it("要確認は確信度の低い順（確信度なしは最後）。次へで回る", () => {
    const queue = queueOf(aiOf(read()), 0.8);
    expect(queue.map((r) => r.tag)).toEqual(["t3", "t2", "t5"]);
    expect(queueOf(aiOf(read()), 0.95).map((r) => r.tag)).toEqual(["t3", "t2", "t1", "t5"]);
    expect(["", "t3", "t5", "t9"].map((t) => nextOf(queue, t)!.tag)).toEqual(["t3", "t2", "t3", "t3"]);
    expect(nextOf([], "t3")).toBeNull();
  });
  it("継続に添えるのは一致した結果だけ。AI を記録できないとき（列がない）はなし", () => {
    expect(foundFor(aiOf(read()), ["O1", "O3", "O4"])).toEqual({ O1: "t1" });
    expect([foundFor(aiOf(read({ why: "列なし" })), ["O1"]), foundFor(null, ["O1"])]).toEqual([{}, {}]);
  });
  it("書いた分は、読み直しを待たずに外れる", () => {
    const left = withoutDone(read(), new Set(["t3"]), [record({ objectId: "O1" }), record({ objectId: "O4" })]);
    expect([left.results.map((r) => r.tag), left.maybe, left.none]).toEqual([["t2", "t5", "t6"], {}, []]);
  });
});

describe("AI の結果のフォーム", () => {
  it("新規: AI の位置・大きさと分類。開いただけなら入力中ではなく、送る形に結果の札", () => {
    const f = formOfNew(result("t1", { width: 12.34 }), KINDS);
    expect([f.kind, f.length, f.width, f.heading, f.at, f.confidence]).toEqual(["船舶", "90", "12.3", "45", [139.71, 35.31], "推定"]);
    expect([isTyped(f), isTyped({ ...f, note: "書いた" })]).toEqual([false, true]);
    expect(bodyOf(f)).toMatchObject({ found: "t1" });
    expect(formOfNew(result("t1", { kind: "潜水艦" }), KINDS).kind).toBe("");
  });
  it("一致の継続: AI の位置・大きさで、AI にない値は前の記録のもの。消失にしたら札は送らない", () => {
    const f = formOfMatch(thing(1), result("t1"), KINDS);
    expect([f.source?.id, f.kind, f.object, f.at, f.length, f.width, f.heading, f.activity, f.note]).toEqual(["R1", "船舶 > 貨物船", "船舶-1", [139.71, 35.31], "90", "20", "45", "停泊", "前の備考"]);
    expect([isTyped(f), bodyOf(f).found]).toEqual([false, "t1"]);
    expect(bodyOf({ ...f, seen: "gone" })).not.toHaveProperty("found");
  });
  it("一致の継続の分類: AI の分類が前の記録より細かいか、前の記録が分類にないときは AI の分類（QGIS と同じ）", () => {
    const kind = (was: string, said: string) => formOfMatch({ ...thing(1), kind: was }, result("t1", { kind: said }), KINDS).kind;
    expect([kind("船舶", "船舶 > 貨物船"), kind("船舶 > 貨物船", "船舶"), kind("船舶", "潜水艦"), kind("", "船舶"), kind("前の版の分類", "船舶")]).toEqual(["船舶 > 貨物船", "船舶 > 貨物船", "船舶", "船舶", "船舶"]);
  });
  it("分類を選び直したら、その分類に決まった活動にないものだけ外す（QGIS と同じ）", () => {
    const f = { ...formOfNew(result("t1", { activity: "停泊" }), KINDS), kind: "船舶 > 貨物船" };
    const info = (more: Partial<KindInfo>): KindInfo => ({ kind: "船舶 > 貨物船", problem: "", activities: ["荷役"], own: true, members: [], nameLabel: "", ...more });
    expect([info({}), info({ activities: ["停泊"] }), info({ own: false }), info({ kind: "航空機" })].map((x) => fitActivity(f, x).activity)).toEqual(["", "停泊", "停泊", "停泊"]);
  });
  it("同一候補は、一覧にある対象物だけ。名前は分類、なければ AI のクラス名", () => {
    expect(candidatesOf(read().results[2], around.carried).map((c) => [c.objectId, c.distance])).toEqual([["O3", 30]]);
    expect([nameOf(result("t")), nameOf(result("t", { kind: "", called: "潜水艦" })), nameOf(result("t", { kind: "", called: "", cls: "" }))]).toEqual(["船舶", "潜水艦", "AI 新規"]);
  });
});

describe("AI の結果の画像の印", () => {
  const board = (more: Partial<AiRead> = {}) => boardWith(boardOf(around, blank({ kind: "", activity: "", confidence: "" }), () => ""), around, aiOf(read(more)));
  it("一致した対象物は AI の位置に（確かなものは緑）、新規は別の色で。記録できないときは前の位置のまま", () => {
    const b = board();
    expect(b.carried.map((m) => [m.ai, m.lon])).toEqual([["sure", 139.71], ["match", 139.71], [undefined, 139.7], [undefined, 139.7]]);
    expect(b.carried[1].label).toContain("AI 0.55");
    expect(b.carried[1].length).toBe(120);
    expect(b.found.map((m) => m.id)).toEqual(["t3", "t5"]);
    expect(board({ why: "列なし" }).carried[0]).toMatchObject({ lon: 139.7, ai: "sure" });
    expect(boardWith(b, around, null)).toBe(b);
  });
  it("AI の外形があればその形。「記録の印」を消すと出ない", () => {
    const shapes = boardFeatures(board(), true).filter((f) => (f.get("mark") as { id: string } | undefined)?.id === "R1").map((f) => f.getGeometry()).filter((g) => g instanceof Polygon);
    expect(shapes).toHaveLength(1);
    expect((shapes[0] as Polygon).getCoordinates()[0]).toHaveLength(RING.length);
    expect(boardFeatures(board(), false).filter((f) => f.get("mark"))).toEqual([]);
  });
  it("この画像の切り出しは、AI の位置のまわり", () => {
    const c = thing(1);
    const { then, now } = chipsOf(c, around.image, 88, placeOf(c, result("t1")));
    expect([then?.px, now?.lon, now?.lat]).toEqual([10, 139.71, 35.31]);
  });
});
