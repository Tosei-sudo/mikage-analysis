// 入力「観測記録の作成」の決まり（src/dash/inputs/obs-new.ts）と、「画像を見る」の「クリック記録」とのあいだ（src/dash/recording.ts・
// views/record-marks.ts）: 分類の段・フォームの値・窓口へ送る形・一覧・画像の印・点の置き方。DOM なし。
import LineString from "ol/geom/LineString";
import Polygon from "ol/geom/Polygon";
import { beforeEach, describe, expect, it } from "vitest";
import {
  type Around, type Carried, type KindInfo, type Measured, type Rec, asSame, blank, boardOf, bodyOf, chipsOf, easy, formMark, formOf, inOrder, isTyped, kindAt,
  levelsOf, markOf, numText, spanOf, whyNot, withMeasured, withWritten, workText,
} from "../../src/dash/inputs/obs-new";
import * as rec from "../../src/dash/recording";
import { boardFeatures, markFeatures, sketchFeatures } from "../../src/dash/views/record-marks";

const KINDS = ["船舶", "船舶 > 貨物船", "船舶 > 貨物船 > コンテナ船", "船舶 > 支援船", "航空機", "その他"];
const record = (more: Partial<Rec> = {}): Rec => ({
  id: "R1", objectId: "O1", name: "船舶-1", kind: "船舶 > 貨物船", activity: "停泊", confidence: "推定", quantity: null, note: "前の備考", present: true, unseen: "",
  imageId: "A", imageTime: 1_000, updatedAt: 5, lon: 139.7, lat: 35.3, length: 120.46, width: 20, heading: 30, file: "a.tif", px: 10, py: 20, building: "", by: "x", mine: true, review: "", ...more,
});
const carried = (more: Partial<Carried> = {}): Carried => ({ ...record(), side: "before", imageName: "A の名前", satellite: "S", area: "", unclassed: false, ...more });
const work = { on: true, shared: true, mine: "", holders: [], open: [], why: "" };
const around = (more: Partial<Around> = {}): Around => ({
  image: { id: "B", name: "B", time: 2_000, satellite: "S", scenes: 1, ids: ["B"], qgis: false }, recordId: "N1", confidence: null, work, kinds: KINDS, records: [], carried: [],
  more: 0, gap: 0, gapWhy: "", areas: [], keeps: { unseen: true, quantity: true, building: true }, ...more,
});
const empty = () => blank({ kind: "", activity: "", confidence: "" });
const measured: Measured = { lon: 139.71, lat: 35.31, length: 99.96, heading: 12.34, width: null, candidates: [], area: "", building: { id: "BLD-1", label: "倉庫" } };

describe("分類の段", () => {
  it("選んだ道の次の段まで。いちばん下では増えない", () => {
    expect(levelsOf(KINDS, "")).toEqual([{ options: ["船舶", "航空機", "その他"], chosen: "" }]);
    expect(levelsOf(KINDS, "船舶 > 貨物船")).toEqual([
      { options: ["船舶", "航空機", "その他"], chosen: "船舶" }, { options: ["貨物船", "支援船"], chosen: "貨物船" }, { options: ["コンテナ船"], chosen: "" },
    ]);
    expect(levelsOf(KINDS, "その他")).toHaveLength(1);
  });
  it("押したら選び、もう一度押すとその段から外す", () => {
    expect(kindAt("", 0, "船舶")).toBe("船舶");
    expect(kindAt("船舶 > 貨物船 > コンテナ船", 1, "支援船")).toBe("船舶 > 支援船");
    expect(kindAt("船舶 > 貨物船 > コンテナ船", 1, "貨物船")).toBe("船舶");
  });
});

describe("フォーム", () => {
  it("測った値: 長さ・向きは小数 1 桁、1 点だけなら場所だけ。建物は、まだなければ中にあるもの", () => {
    const f = withMeasured({ ...empty(), width: "9" }, measured);
    expect([f.at, f.length, f.heading, f.width, f.building?.id, f.move]).toEqual([[139.71, 35.31], "100", "12.3", "9", "BLD-1", false]);
    const point = withMeasured({ ...empty(), length: "50" }, { ...measured, length: null, heading: null });
    expect([point.length, point.heading]).toEqual(["50", ""]);
    expect([numText(null), numText(Number.NaN), numText(0)]).toEqual(["", "", "0"]);
  });
  it("継続: ほかの画像の記録の値で。窓口には source。消失なら活動は送らない", () => {
    const f = formOf(record(), "source");
    expect([f.kind, f.object, f.length, f.seen, isTyped(f)]).toEqual(["船舶 > 貨物船", "船舶-1", "120.5", "present", false]);
    expect(bodyOf(f)).toMatchObject({ source: "R1", seen: "present", lon: 139.7, values: { activity: "停泊", object: "船舶-1" } });
    expect(bodyOf({ ...f, seen: "gone" })).toMatchObject({ seen: "gone", values: { activity: "" } });
    expect(bodyOf({ ...f, seen: "unseen", reason: "雲" })).toMatchObject({ seen: "unseen", reason: "雲" });
    expect(isTyped({ ...f, note: "変えた" })).toBe(true);
  });
  it("直す: 開いた時の更新日時を添える。場所は測り直したときだけ", () => {
    const f = formOf(record({ present: false, unseen: "雲" }), "edit");
    expect([f.seen, f.reason]).toEqual(["unseen", "雲"]);
    expect(bodyOf(f)).toMatchObject({ edit: "R1", updatedAt: 5 });
    expect(bodyOf(f)).not.toHaveProperty("move");
    expect(bodyOf(withMeasured(f, measured))).toMatchObject({ move: true, lon: 139.71 });
  });
  it("同一候補を選ぶ: 測った場所・大きさと書いた備考は残し、ほかはその対象物のもの", () => {
    const f = asSame({ ...withMeasured(empty(), measured), kind: "航空機", activity: "駐機" }, record());
    expect([f.source?.id, f.kind, f.object, f.activity, f.at, f.length, f.width, f.note]).toEqual(["R1", "船舶 > 貨物船", "船舶-1", "停泊", [139.71, 35.31], "100", "20", "前の備考"]);
  });
  it("引き継いだ種別・活動・確度だけなら、入力中ではない", () => {
    expect(isTyped(blank({ kind: "船舶", activity: "停泊", confidence: "推定" }))).toBe(false);
    expect(isTyped({ ...empty(), quantity: "2" })).toBe(true);
  });
  it("保存できないわけ（全角の数字は受ける）", () => {
    const f = { ...withMeasured(empty(), measured) };
    const info: KindInfo = { kind: "船舶", problem: "種別まで選択", activities: [], own: false, members: [], nameLabel: "艦名" };
    expect(whyNot(empty(), null)).toBe("場所なし");
    expect(whyNot(f, null)).toBe("分類を選択");
    expect(whyNot({ ...f, kind: "船舶" }, info)).toBe("種別まで選択");
    expect(whyNot({ ...f, kind: "その他" }, info)).toBe("");
    expect(whyNot({ ...f, kind: "その他", length: "長い" }, null)).toBe("長さは数値で入力");
    expect(whyNot({ ...f, kind: "その他", length: "１２．５", quantity: "３" }, null)).toBe("");
    expect(whyNot({ ...f, kind: "その他", quantity: "0" }, null)).toContain("数量");
  });
});

describe("一覧", () => {
  it("書いた記録はすぐ一覧へ: 同じ記録は置き換え、対象物は前後の画像の対象物から外す", () => {
    const a = around({ records: [record({ id: "R2", objectId: "O2" })], carried: [carried(), carried({ id: "R3", objectId: "O3" })] });
    const b = withWritten(a, [record({ id: "N1", imageId: "B" }), record({ id: "R2", objectId: "O2", note: "直した" })]);
    expect(b.records.map((r) => [r.id, r.note])).toEqual([["N1", "前の備考"], ["R2", "直した"]]);
    expect(b.carried.map((c) => c.objectId)).toEqual(["O3"]);
    expect(a.records).toHaveLength(1);
  });
  it("不可範囲の中は下へ。「すべて選ぶ」は不可範囲の中と分類なしを除く", () => {
    const list = [carried({ id: "1", area: "雲" }), carried({ id: "2", unclassed: true }), carried({ id: "3" })];
    expect(inOrder(list).map((c) => c.id)).toEqual(["2", "3", "1"]);
    expect(easy(list).map((c) => c.id)).toEqual(["3"]);
  });
  it("切り出し: 前後の画像は記録の画素で、この画像は同じ場所・同じ広さ。結合画像はシーンの画像から", () => {
    const { then, now } = chipsOf(carried(), around().image, 88);
    expect(then).toMatchObject({ image: "A", name: "A の名前", file: "a.tif", px: 10, py: 20, span: 301, size: 88 });
    expect(now).toMatchObject({ image: "B", name: null, lon: 139.7, span: 301 });
    expect(now).not.toHaveProperty("px");
    expect(chipsOf(carried({ scene: "B-2" }), around().image, 88).now).toMatchObject({ image: "B-2" });
    expect([spanOf(record({ length: null })), spanOf(record({ length: 5 })), spanOf(record({ length: 9_000 }))]).toEqual([150, 60, 1000]);
  });
  it("担当の言葉", () => {
    const holder = { image: "B", name: "B", time: null, who: "田中", status: "作業中", since: null, mine: false };
    expect([workText({ ...work, on: false }), workText(work), workText({ ...work, mine: "作業中" }), workText({ ...work, mine: "保留" }), workText({ ...work, holders: [holder] })])
      .toEqual(["", "担当者なし（記録すると自分の担当になる）", "自分が担当中", "自分が担当（保留中）", "担当 田中"]);
  });
});

describe("画像の印", () => {
  it("記録・対象物・入力中の形。直している記録の印は出さない", () => {
    expect(markOf(record({ present: false })).state).toBe("消失");
    expect(markOf(record({ present: false, unseen: "雲" })).state).toBe("不可");
    expect(formMark(empty())).toBeNull();
    const f = formOf(record({ id: "R9" }), "edit");
    expect(formMark(f)).toMatchObject({ length: 120.5, state: "在" });
    const b = boardOf(around({ records: [record({ id: "R9" })], carried: [carried({ id: "C1", objectId: "O8" })], areas: [{ id: "a", ring: [[0, 0], [1, 0], [1, 1]], unseen: "雲", note: "" }] }), f, () => "12-19");
    expect(b.carried[0].label).toContain("12-19");
    const ids = (marks: boolean) => new Set(boardFeatures(b, marks).map((x) => (x.get("mark") as { id: string } | undefined)?.id));
    expect(ids(true)).toEqual(new Set([undefined, "C1"]));
    expect(ids(false)).toEqual(new Set([undefined]));
  });
  it("長さと向きがあれば後端 → 前端の線（地図の上の m に直す）、幅があれば外形。なければ点", () => {
    const shape = rec.outlineOf({ length: 100, width: 20, heading: 90 })!;
    expect(shape.front.map(Math.round)).toEqual([50, 0]);
    expect(shape.box!.map((p) => p.map(Math.round).map((v) => v + 0))).toEqual([[-50, -10], [50, -10], [50, 10], [-50, 10]]);
    expect(rec.outlineOf({ length: 100, width: null, heading: null })).toBeNull();
    const m = markOf(record({ length: 100, width: 20, heading: 90 }));
    const line = markFeatures(m, "record").map((f) => f.getGeometry()).find((g) => g instanceof LineString)!;
    expect(line.getLength()).toBeCloseTo(100 / Math.cos((35.3 * Math.PI) / 180), 1);
    expect(markFeatures(m, "record").some((f) => f.getGeometry() instanceof Polygon)).toBe(true);
    expect(markFeatures({ ...m, length: null }, "record").some((f) => f.getGeometry() instanceof LineString)).toBe(false);
  });
});

describe("クリック記録", () => {
  const scene = { id: "B", name: "B", catalog: "", time: null, handle: "h" };
  beforeEach(() => { rec.placed.value = null; rec.setCount(3); });
  it("後端 → 前端 → 側面で済み。次に押すと新しく置き始める", () => {
    expect(rec.hintOf(null, 3)).toBe("1/3 後端をクリック");
    rec.put(scene, [1, 1]);
    expect(rec.hintOf(rec.placed.value, 3)).toContain("2/3 前端をクリック（Enter でここまで");
    rec.put(scene, [2, 2]);
    expect(rec.placed.value!.done).toBe(false);
    expect(sketchFeatures(rec.placed.value!, 3, null).filter((f) => f.getGeometry() instanceof LineString)).toHaveLength(1);
    rec.put(scene, [3, 3]);
    expect([rec.placed.value!.done, rec.placed.value!.points.length]).toEqual([true, 3]);
    expect(rec.hintOf(rec.placed.value, 3)).toBe("1/3 後端をクリック（測り直し）");
    rec.put(scene, [4, 4]);
    expect(rec.placed.value).toMatchObject({ points: [[4, 4]], done: false });
  });
  it("Enter でここまで・Esc で 1 点戻す・別の画像なら初めから", () => {
    expect([rec.settle(), rec.back()]).toEqual([false, false]);
    rec.put(scene, [1, 1]);
    rec.put({ ...scene, id: "C" }, [5, 5]);
    expect(rec.placed.value!.points).toEqual([[5, 5]]);
    rec.put({ ...scene, id: "C" }, [6, 6]);
    expect(rec.back()).toBe(true);
    expect(rec.placed.value!.points).toEqual([[5, 5]]);
    expect(rec.settle()).toBe(true);
    expect(rec.placed.value!.done).toBe(true);
    expect(rec.back()).toBe(false);
  });
  it("点数は 1〜4。置いた点より少なくしたら、そこで済み。1 点なら「場所」", () => {
    expect([rec.readCount("2"), rec.readCount("9"), rec.readCount(null)]).toEqual([2, 3, 3]);
    rec.put(scene, [1, 1]);
    rec.setCount(1);
    expect(rec.placed.value!.done).toBe(true);
    expect(rec.hintOf(null, 1)).toBe("1/1 場所をクリック");
  });
  it("部品が閉じると印と「クリック記録」もなくなる", () => {
    const leave = rec.take("p1");
    rec.clicking.value = true;
    rec.asked.value = scene;
    rec.board.value = boardOf(around(), empty(), String);
    expect([rec.isFor(rec.board.value, scene), rec.isFor(rec.board.value, { ...scene, id: "Z" })]).toEqual([true, false]);
    leave();
    expect([rec.takers.value, rec.clicking.value, rec.asked.value, rec.board.value]).toEqual([[], false, null, null]);
  });
});
