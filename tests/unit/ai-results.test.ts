// 表示の部品「AI 結果」（A16）: 照合の決め方は MIKAGE の AI 検出の精度評価（core/ai/accuracy.py・tests/test_accuracy.py）と同じ。
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setZone } from "../../src/core/zone";
import {
  type Item, type Overlap, aiColumns, kindOfClass, aiOptsOf, averagePrecision, bestStep, binStart, byImage, classesAgree, detectionsOf, DUPLICATE, earlierRuns, f1Of, FN, FP,
  iouOf, isAiData, labelOf, match, NO_CLASS, OTHER_CLASS, pairsOf, prCurve, prPrecision, prRecall, precisionOf, recallOf, summary, TP, trends,
  judgeable, truthColumns, truthsOf,
} from "../../src/dash/ai-results";

beforeAll(() => setZone("jst"));
afterAll(() => setZone("jst"));

const item = (cls: string, score: number | null = null, image = "IMG1"): Item => ({ row: 0, image, cls, score, model: "", t: null, poly: null, point: null });
const ov = (det: number, truth: number, iou: number | null, distance = 0): Overlap => ({ det, truth, iou, distance });

describe("照合（MIKAGE の accuracy.py と同じ）", () => {
  it("クラスは分類の段で合う（上の段・大文字小文字・区切りの違い）", () => {
    expect(classesAgree("船舶", "船舶")).toBe(true);
    expect(classesAgree("船舶", "船舶 > 貨物船") && classesAgree("船舶 > 貨物船", "船舶")).toBe(true);
    expect(classesAgree("Ship", "ship") && classesAgree("船舶 › 貨物船", "船舶 > 貨物船")).toBe(true);
    expect(classesAgree("船舶 > タンカー", "船舶 > 貨物船")).toBe(false);
    expect(classesAgree("船舶", "航空機")).toBe(false);
    expect(classesAgree("", "船舶") || classesAgree("", "")).toBe(false);
    expect(labelOf("")).toBe(NO_CLASS);
    expect(labelOf("船舶 ›貨物船")).toBe("船舶 > 貨物船");
  });

  it("確信度の高い検出が正解を取り、ほかは重複", () => {
    const e = match([item("船舶", 0.6), item("船舶", 0.9)], [item("船舶")], [ov(0, 0, 0.9), ov(1, 0, 0.6)]);
    expect(e.detections.map((d) => d.judgement)).toEqual([FP, TP]);
    expect(e.detections[0].why).toBe(DUPLICATE);
    expect(e.truths[0]).toMatchObject({ judgement: TP, other: 1, iou: 0.6 });
    const t = e.total;
    expect([t.truths, t.detections, t.tp, t.detections - t.tp, t.truths - t.found]).toEqual([1, 2, 1, 1, 0]);
    expect(precisionOf(t)).toBe(0.5);
    expect(recallOf(t)).toBe(1);
    expect(f1Of(precisionOf(t), recallOf(t))).toBeCloseTo(2 / 3);
  });

  it("まだ取られていない正解のうち重なりのいちばんよいもの", () => {
    const e = match([item("a", 0.9), item("a", 0.8)], [item("a"), item("a")], [ov(0, 0, 0.6), ov(0, 1, 0.8), ov(1, 1, 0.7)]);
    expect(e.detections.map((d) => [d.judgement, d.other])).toEqual([[TP, 1], [FP, 1]]);
    expect(e.truths.map((t) => t.judgement)).toEqual([FN, TP]);
  });

  it("クラス整合のあり・なし", () => {
    const on = match([item("航空機", 0.9)], [item("船舶")], [ov(0, 0, 0.8)], true);
    expect([on.detections[0].judgement, on.detections[0].why]).toEqual([FP, OTHER_CLASS]);
    expect([on.truths[0].judgement, on.truths[0].why]).toEqual([FN, OTHER_CLASS]);
    const off = match([item("航空機", 0.9)], [item("船舶")], [ov(0, 0, 0.8)], false);
    expect(off.total.tp).toBe(1);
    expect(match([item("船舶", 0.9)], [item("船舶 > 貨物船")], [ov(0, 0, 0.8)]).total.tp).toBe(1);
  });

  it("点の組は IoU の組の後で、近い順", () => {
    const truths = [item("a"), item("a"), item("a")];
    expect(match([item("a", 0.9)], truths, [ov(0, 0, null, 5), ov(0, 1, null, 1), ov(0, 2, 0.55, 9)]).detections[0].other).toBe(2);
    const e = match([item("a", 0.9)], truths.slice(0, 2), [ov(0, 0, null, 5), ov(0, 1, null, 1)]);
    expect([e.detections[0].other, e.detections[0].iou]).toEqual([1, null]);
  });

  it("確信度のない検出は後で、カーブに入れない", () => {
    const e = match([item("a"), item("a", 0.1)], [item("a")], [ov(0, 0, 0.9), ov(1, 0, 0.5)]);
    expect(e.detections.map((d) => d.judgement)).toEqual([FP, TP]);
    expect(e.unscored).toBe(1);
    expect(e.curve.map((p) => [p.score, p.detections])).toEqual([[0.1, 1]]);
  });

  it("クラスごと: 組んだ検出は正解のクラスで数える", () => {
    const e = match([item("船舶", 0.9), item("船舶", 0.5), item("航空機", 0.7)], [item("船舶 > 貨物船"), item("航空機"), item("車両")], [ov(0, 0, 0.7), ov(2, 1, 0.6)]);
    const rows = Object.fromEntries(e.byClass.map(([k, c]) => [k, [c.truths, c.detections, c.tp, c.detections - c.tp, c.truths - c.found]]));
    expect(rows).toEqual({ "船舶 > 貨物船": [1, 1, 1, 0, 0], 航空機: [1, 1, 1, 0, 0], 車両: [1, 0, 0, 0, 1], 船舶: [0, 1, 0, 1, 0] });
    const car = e.byClass.find(([k]) => k === "車両")![1];
    expect([precisionOf(car), recallOf(car), car.ap]).toEqual([null, 0, 0]);
    expect(e.byClass.find(([k]) => k === "船舶")![1].ap).toBeNull();
  });

  it("PR カーブの段と AP（すべての点）", () => {
    const curve = prCurve([[0.9, true], [0.8, false], [0.7, true], [0.6, true]], [0.9, 0.7, 0.6], 4);
    expect(curve.map((p) => [p.score, p.detections, p.tp, p.found])).toEqual([[0.9, 1, 1, 1], [0.8, 2, 1, 1], [0.7, 3, 2, 2], [0.6, 4, 3, 3]]);
    expect(curve.map(prPrecision)).toEqual([1, 0.5, 2 / 3, 0.75]);
    expect(curve.map(prRecall)).toEqual([0.25, 0.25, 0.5, 0.75]);
    expect(averagePrecision(curve)).toBeCloseTo(0.25 + 0.25 * 0.75 + 0.25 * 0.75);
    expect(prCurve([[0.5, true], [0.5, false]], [0.5], 1).map((p) => [p.detections, p.tp])).toEqual([[2, 1]]);
    expect(averagePrecision([])).toBeNull();
  });

  it("F1 のいちばん高い段・まとめの文", () => {
    const e = match([item("a", 0.9), item("a", 0.8), item("b", 0.7), item("a", 0.2)], [item("a"), item("b"), item("a")], [ov(0, 0, 0.8), ov(2, 1, 0.7), ov(3, 2, 0.6)]);
    const best = bestStep(e.curve)!;
    const f = (p: typeof best) => f1Of(prPrecision(p), prRecall(p)) ?? -1;
    expect(f(best)).toBe(Math.max(...e.curve.map(f)));
    expect(summary(e)).toMatch(/^正解 3・検出 4 → 正検出 3・誤検出 1・見落とし 0 \/ 適合率 0\.750・再現率 1\.000/);
    expect(summary(e)).toContain("AP");
    const none = match([], [item("a")], []);
    expect([precisionOf(none.total), recallOf(none.total)]).toEqual([null, 0]);
    expect(bestStep(none.curve)).toBeNull();
    expect(f1Of(0, 0)).toBe(0);
  });
});

describe("データの行から", () => {
  const box = (x: number, y: number, d = 0.0001) => `POLYGON ((${x} ${y}, ${x + d} ${y}, ${x + d} ${y + d}, ${x} ${y + d}, ${x} ${y}))`;

  it("列の見当（MIKAGE の TBL_AI_RESULT・観測記録の名前）", () => {
    const c = aiColumns(["OBJECTID", "RESULT_ID", "IMAGE_ID", "CLASS", "SCORE", "MODEL", "DETECTED_AT", "SHAPE"]);
    expect(c).toEqual({ id: "RESULT_ID", image: "IMAGE_ID", cls: "CLASS", kind: "", score: "SCORE", model: "MODEL", job: "", time: "DETECTED_AT", shape: "SHAPE" });
    expect(isAiData(["IMAGE_ID", "SCORE"])).toBe(true);
    expect(isAiData(["OBS_ID", "KIND"])).toBe(false);
    expect(truthColumns(["IMAGE_ID", "IMAGE_NAME", "KIND", "PRESENT", "QUANTITY", "SHAPE"]).image).toBe("IMAGE_ID");
  });

  it("AI のクラスを種別に（行の種別・設定ファイルの kinds・大文字小文字を問わない）", () => {
    const dc = ["IMAGE_ID", "CLASS", "KIND"];
    const kinds = { ship: "船舶", Plane: "航空機" };
    const dets = detectionsOf(dc, [["I", "ship", null], ["I", "PLANE", ""], ["I", "car", ""], ["I", "ship", "船舶 > 支援船"]], aiColumns(dc), 0, kinds);
    expect(dets.map((d) => d.cls)).toEqual(["船舶", "航空機", "car", "船舶 > 支援船"]);
    expect(kindOfClass(" ", kinds)).toBe("");
  });

  it("同じ画像・同じモデルは最新の実行だけ（MIKAGE の latest_where と同じ）", () => {
    const columns = ["IMAGE_ID", "MODEL", "JOB_ID", "DETECTED_AT", "SCORE"];
    const cols = aiColumns(columns, { job: "JOB_ID" });
    const rows = [
      ["I", "m1", "j1", "2026-12-02 00:00", 0.1], ["I", "m1", "j2", "2026-12-01 00:00", 0.9], ["I", "m1", "j1", "2026-12-02 00:00", 0.8],
      ["I", "m2", "j0", "2026-11-01 00:00", 0.9], ["I", "m1", null, "2026-11-01 00:00", 0.9], ["J", "m1", "j2", "2026-12-01 00:00", 0.9],
    ];
    expect([...earlierRuns(columns, rows, cols)]).toEqual([1]);
    expect(detectionsOf(columns, rows, cols, 0.5, {}, earlierRuns(columns, rows, cols)).map((d) => d.row)).toEqual([2, 3, 4, 5]);
    // 検出日時がないか同じなら後の行の実行
    const same = [["I", "m1", "j2", null, 1], ["I", "m1", "j1", null, 1]];
    expect([...earlierRuns(columns, same, cols)]).toEqual([0]);
    expect([...earlierRuns(columns, same, { ...cols, time: "" })]).toEqual([0]);
    // ジョブ ID の列は、決めたときだけ
    expect(aiColumns(columns).job).toBe("");
    expect(earlierRuns(columns, rows, aiColumns(columns)).size).toBe(0);
    expect(earlierRuns(columns, rows, { ...cols, model: "" }).size).toBe(0);
  });

  it("IoU（重なり・離れ）", () => {
    const sq = (x: number, y: number, s: number) => [[[x, y], [x + s, y], [x + s, y + s], [x, y + s]] as [number, number][]];
    expect(iouOf(sq(0, 0, 2), sq(0, 0, 2))).toBeCloseTo(1);
    expect(iouOf(sq(0, 0, 2), sq(1, 0, 2))).toBeCloseTo(2 / 6);
    expect(iouOf(sq(0, 0, 1), sq(5, 5, 1))).toBe(0);
  });

  it("正解は生きている・在・不可でない・数量 1 の記録（外形があれば面）", () => {
    const columns = ["IMAGE_ID", "KIND", "PRESENT", "UNSEEN_REASON", "DELETED_AT", "QUANTITY", "LENGTH_M", "WIDTH_M", "HEADING", "SHAPE"];
    const rows = [
      ["IMG1", "船舶", 1, null, null, 1, 100, 20, 90, "POINT (135 35)"],
      ["IMG1", "船舶", 1, null, null, null, null, null, null, "POINT (135.001 35)"],
      ["IMG1", "船舶", 0, null, null, 1, null, null, null, "POINT (135 35)"],
      ["IMG1", "船舶", 1, "雲", null, 1, null, null, null, "POINT (135 35)"],
      ["IMG1", "船舶", 1, null, "2026-12-01", 1, null, null, null, "POINT (135 35)"],
      ["IMG1", "船舶", 1, null, null, 3, null, null, null, "POINT (135 35)"],
      ["IMG2", "船舶", 1, null, null, 1, null, null, null, "POINT (135 35)"],
      ["IMG1", "船舶", 1, null, null, 1, null, null, null, null],
    ];
    const { items, skipped } = truthsOf(columns, rows, truthColumns(columns), new Set(["IMG1"]));
    expect(items.map((t) => [t.row, Boolean(t.poly), Boolean(t.point)])).toEqual([[0, true, false], [1, false, true]]);
    expect(skipped).toEqual({ 削除: 1, 不可: 1, 消失・不在: 1, 複数: 1, 位置なし: 1, 点検で自動継続: 0 });
  });

  it("点検で自動継続の記録は正解にせず、その場所の検出は正誤に数えない（ほかの正解と重なる検出は残す）", () => {
    const dc = ["IMAGE_ID", "CLASS", "SCORE", "SHAPE"];
    const dets = detectionsOf(dc, [
      ["IMG1", "船舶", 0.9, box(135, 35)],
      ["IMG1", "船舶", 0.95, box(135.01, 35)],
      ["IMG1", "船舶", 0.6, box(135.02, 35)],
    ], aiColumns(dc));
    const tc = ["IMAGE_ID", "KIND", "PRESENT", "SHAPE", "AI_CONTINUATION"];
    const { items, unlooked, skipped } = truthsOf(tc, [
      ["IMG1", "船舶", 1, "POINT (135.00005 35.00005)", "自動継続"],
      ["IMG1", "船舶", 1, "POINT (135.00006 35.00005)", "点検で自動継続"],
      ["IMG1", "船舶", 1, "POINT (135.01005 35.00005)", "点検で自動継続"],
    ], truthColumns(tc), new Set(["IMG1"]));
    expect([items.map((t) => t.row), unlooked.map((t) => t.row), skipped.点検で自動継続]).toEqual([[0], [1, 2], 2]);
    const { kept, left } = judgeable(dets, items, unlooked);
    expect([kept.map((d) => d.row), left.map((d) => d.row)]).toEqual([[0, 2], [1]]);
    const ev = match(kept, items, pairsOf(kept, items));
    expect([ev.total.detections, ev.total.tp, ev.total.truths, ev.total.found]).toEqual([2, 1, 1, 1]);
    // 検出の数と確信度の分布にはある
    const [row] = byImage(kept, items, ev, left);
    expect([row.detections, row.tp, row.fp, row.fn, row.bins[9], row.rows]).toEqual([3, 1, 1, 0, 2, [0, 2, 1]]);
    expect(judgeable(dets, items, [])).toEqual({ kept: dets, left: [] });
  });

  it("同じ画像の組だけ: 面は IoU、点は面の中、点どうしは近いもの", () => {
    const dc = ["IMAGE_ID", "CLASS", "SCORE", "SHAPE"];
    const dets = detectionsOf(dc, [
      ["IMG1", "船舶", 0.9, box(135, 35)],
      ["IMG1", "船舶", 0.8, box(135.01, 35)],
      ["IMG2", "船舶", 0.7, box(135, 35)],
      ["IMG1", "船舶", 0.2, box(135.02, 35)],
    ], aiColumns(dc), 0.3);
    expect(dets.map((d) => d.row)).toEqual([0, 1, 2]);
    const tc = ["IMAGE_ID", "KIND", "PRESENT", "SHAPE"];
    const truths = truthsOf(tc, [
      ["IMG1", "船舶 > 貨物船", 1, "POINT (135.00005 35.00005)"],
      ["IMG3", "船舶", 1, "POINT (135.00005 35.00005)"],
    ], truthColumns(tc), new Set(["IMG1", "IMG2"])).items;
    const pairs = pairsOf(dets, truths, 0.5, 10);
    expect(pairs.map((p) => [p.det, p.truth, p.iou])).toEqual([[0, 0, null]]);
    const ev = match(dets, truths, pairs);
    const rows = byImage(dets, truths, ev);
    expect(rows.map((r) => [r.image, r.detections, r.tp, r.fp, r.fn, r.truths])).toEqual([["IMG1", 2, 1, 1, 0, 1], ["IMG2", 1, 0, 1, 0, 0]]);
    expect(rows[0].bins[9] + rows[0].bins[8]).toBe(2);
    expect(rows[0].meanScore).toBeCloseTo(0.85);
  });

  it("モデルごとの推移（画像の最初の検出日時の週）", () => {
    const dc = ["IMAGE_ID", "CLASS", "SCORE", "MODEL", "DETECTED_AT", "SHAPE"];
    const dets = detectionsOf(dc, [
      ["IMG1", "船舶", 0.9, "v1", "2026-12-14 10:00:00", box(135, 35)],
      ["IMG2", "船舶", 0.9, "v1", "2026-12-21 10:00:00", box(136, 35)],
      ["IMG2", "船舶", 0.6, "v2", "2026-12-22 10:00:00", box(136, 35)],
    ], aiColumns(dc));
    const tc = ["IMAGE_ID", "KIND", "PRESENT", "SHAPE"];
    const truths = truthsOf(tc, [
      ["IMG1", "船舶", 1, "POINT (135.00005 35.00005)"],
      ["IMG2", "船舶", 1, "POINT (137 35)"],
    ], truthColumns(tc), new Set(["IMG1", "IMG2"])).items;
    const t = trends(dets, truths, (d, tr) => pairsOf(d, tr, 0.5, 10), true, "week");
    expect(t.map((m) => m.model)).toEqual(["v1", "v2"]);
    expect(t[0].points).toEqual([
      { at: "2026-12-14", detections: 1, tp: 1, truths: 1, found: 1 },
      { at: "2026-12-21", detections: 1, tp: 0, truths: 1, found: 0 },
    ]);
    expect(binStart(Date.parse("2026-12-20T00:00:00Z"), "week")).toBe("2026-12-14");
    expect(binStart(Date.parse("2026-12-20T00:00:00Z"), "month")).toBe("2026-12-01");
  });

  it("見え方は読めないところを既定に", () => {
    expect(aiOptsOf({ iou: 2, near: -1, sameClass: false, bin: "x", tab: "trend", truth: "観測記録" })).toMatchObject({ iou: 0.95, near: 0, sameClass: false, bin: "week", tab: "trend", truth: "観測記録" });
    expect(aiOptsOf(null)).toMatchObject({ iou: 0.5, sameClass: true, tab: "images" });
  });
});
