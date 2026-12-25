// 観測記録の分析のパネル: 活動の推移（平常との差）・可動部・いつもと違う動き・2 時期の変化。
// 活動の推移と可動部は MIKAGE（core/dashboard.py の trends・grid_*、core/obs/part_stats.py）と同じ計算: MIKAGE があれば
// （MIKAGE_DIR、なければ隣の ../QGIS_SKYWATCH）同じ入力を MIKAGE の Python に通して比べる（helpers/mikage_port.py）。
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { msAt, setZone } from "../../src/core/zone";
import type { ObsRow } from "../../src/dash/obs";
import { obsSpecOf } from "../../src/dash/obs";
import { panelOf } from "../../src/dash/model";
import { type TrendItem, gridKey, gridLabel, gridSize, pointOf, toneOf, trendItems, trendStep, trendsOf } from "../../src/dash/obs-trend";
import { distanceKm, quantile, unusualCount, unusualOf } from "../../src/dash/obs-unusual";
import { changesOf, periodsOf } from "../../src/dash/obs-change";
import {
  type PartRec, type PartValue, type PlanBook, along, angleText, changeText, changed, classParts, classesWithParts, endNames, having, match, nowTable, partBoard, partChanges,
  partRowOf, partsOf, placeAt, places, planAt, planFor, planOf, posText, records, under, valueText,
} from "../../src/dash/obs-parts";
import { newUnusual } from "../../src/dash/obs-more";
import { type PlanRec, armLabelBox, around, boundsOf, fitLabel, fitTo, followed, isLight, labelOf, laidOut, moverOf, posLabel, sameKeys, shownOf, stepsByThing, thingsIn, tipOf, turns } from "../../src/dash/parts-plan";

beforeAll(() => setZone("jst"));

const MIKAGE = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const HAS_MIKAGE = existsSync(join(MIKAGE, "mikage", "core", "obs", "part_stats.py"));
/** 同じ入力を MIKAGE の Python に通す。 */
function mikage(ask: unknown): any {
  const r = spawnSync(process.env.PYTHON || "python3", [join(__dirname, "helpers", "mikage_port.py")], {
    cwd: MIKAGE, input: JSON.stringify(ask), encoding: "utf8", env: { ...process.env, PYTHONPATH: MIKAGE },
  });
  if (r.status !== 0) throw new Error(`MIKAGE の計算が失敗: ${r.stderr || r.error}`);
  return JSON.parse(r.stdout);
}

const H = 3_600_000;
const D = 24 * H;
/** 決まった乱数（毎回同じ）。 */
function rand(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

describe("活動の推移（平常との差）", () => {
  it("直近のますと前の 8 こま: 平常・ばらつき・急増", () => {
    const end = msAt(2026, 12, 18, 12);
    const items: TrendItem[] = [];
    let i = 0;
    // 停泊: 毎日 1 件、直近の日に 6 件 → 急増。航行: 毎日 2 件 → 平常
    for (let k = 8; k >= 1; k--) {
      items.push({ key: "停泊", label: "停泊", t: end - k * D, i: i++ });
      items.push({ key: "航行", label: "航行", t: end - k * D, i: i++ }, { key: "航行", label: "航行", t: end - k * D + H, i: i++ });
    }
    for (let k = 0; k < 6; k++) items.push({ key: "停泊", label: "停泊", t: end - k * H, i: i++ });
    items.push({ key: "航行", label: "航行", t: end, i: i++ }, { key: "航行", label: "航行", t: end - H, i: i++ });
    const b = trendsOf(items, "day", end);
    expect(b.starts).toHaveLength(9);
    expect(b.starts[8]).toBe(msAt(2026, 12, 18));
    expect(b.list.map((t) => [t.key, t.latest, t.normal, t.surge])).toEqual([["停泊", 6, 1, true], ["航行", 2, 2, false]]);
    expect(b.list[0].spread).toBe(1);
    expect(b.list[0].score).toBe(5);
    expect(b.list[0].rows[8]).toHaveLength(6);
    expect(toneOf(b.list[0])).toBe("急増");
    expect(toneOf(b.list[1])).toBe("平常");
    expect(toneOf({ surge: false, latest: 0, normal: 3, spread: 1.5 })).toBe("少ない");
    // 窓の外の記録だけの鍵は出さない
    expect(trendsOf([{ key: "古い", label: "古い", t: end - 30 * D, i: 0 }], "day", end).list).toEqual([]);
  });

  it("自動のますの幅（9 日まで日・9 週まで週・ほかは月）", () => {
    const t0 = msAt(2026, 1, 1);
    expect(trendStep([t0, t0 + 9 * D])).toBe("day");
    expect(trendStep([t0, t0 + 10 * D])).toBe("week");
    expect(trendStep([t0, t0 + 63 * D])).toBe("week");
    expect(trendStep([t0, t0 + 64 * D])).toBe("month");
    expect(trendStep([])).toBe("day");
  });

  it("格子: きりのよい大きさ・ます・ますの中心の言葉", () => {
    expect(gridSize(1.6, 0.4)).toBe(0.2);
    expect(gridSize(0.3, 0.1)).toBe(0.05);
    expect(gridKey(139.95, 35.65, 0.05)).toBe("2799,713");
    expect(gridLabel("2799,713", 0.05)).toBe("35.67N 139.98E");
    expect(pointOf("POINT (139.7 35.3)")).toEqual([139.7, 35.3]);
    expect(pointOf("POINT Z (139.7 35.3 4)")).toEqual([139.7, 35.3]);
    expect(pointOf("POLYGON ((0 0, 1 0, 1 1, 0 0))")).toBeNull();
  });

  it("数える件: 分け方ごとの鍵（在だけ、すべてなら在以外も）", () => {
    const rows: ObsRow[] = [
      { i: 0, who: "M1", thing: "T1", name: "あさひ", title: "貨物船(あさひ)", kind: "船舶 > 貨物船", t: 1, state: "在", activity: "停泊" },
      { i: 1, who: "M1", thing: "T1", name: "あさひ", title: "貨物船(あさひ)", kind: "船舶 > 貨物船", t: 2, state: "消失", activity: "" },
      { i: 2, who: "M2", thing: "T2", name: "しらせ", title: "砕氷艦(しらせ)", kind: "艦船 > 砕氷艦", t: 3, state: "在", activity: "" },
    ];
    const input = { placeOf: (i: number) => (i === 0 ? "横須賀" : ""), where: (i: number): [number, number] => [139.6 + i * 0.1, 35.3] };
    expect(trendItems(rows, "activity", false, input).items.map((x) => x.key)).toEqual(["停泊", "（活動なし）"]);
    expect(trendItems(rows, "activity", true, input).items.map((x) => x.key)).toEqual(["停泊", "消失", "在"]);
    expect(trendItems(rows, "top", false, input).items.map((x) => x.key)).toEqual(["船舶", "艦船"]);
    expect(trendItems(rows, "member", false, input).items.map((x) => x.label)).toEqual(["あさひ", "しらせ"]);
    expect(trendItems(rows, "place", false, input).items.map((x) => x.key)).toEqual(["横須賀", "（地名なし）"]);
    const g = trendItems(rows, "grid", false, input);
    expect(g.size).toBe(0.05);
    expect(new Set(g.items.map((x) => x.key)).size).toBe(2);
  });

  it.skipIf(!HAS_MIKAGE)("MIKAGE の trends・trend_step・grid と同じ答え", () => {
    const next = rand(7);
    const end = msAt(2026, 12, 18, 15);
    const cases: { rows: [string, number][]; unit: "day" | "week" | "month"; end?: number }[] = [];
    for (const [unit, span] of [["day", 12], ["week", 80], ["month", 400]] as const) {
      const rows: [string, number][] = [];
      for (let k = 0; k < 400; k++) {
        const key = ["停泊", "航行", "整備", "訓練"][Math.floor(next() * 4)];
        // 直近に寄せて急増を作る
        const back = key === "訓練" && next() < 0.5 ? next() * (unit === "day" ? 1 : unit === "week" ? 7 : 30) : next() * span;
        rows.push([key, Math.round(end - back * D)]);
      }
      cases.push({ rows, unit }, { rows, unit, end: end - 2 * D });
    }
    const want = mikage({
      trends: cases,
      steps: cases.map((c) => c.rows.map((r) => r[1])),
      grids: [{ w: 1.6, h: 0.4 }, { w: 0.03, h: 0.07 }, { w: 120, h: 3 }, { x: 139.95, y: 35.65, size: 0.05 }, { x: -0.3, y: -12.1, size: 0.2 },
        { key: "2799,713", size: 0.05 }, { key: "-2,-61", size: 0.2 }, { key: "13,3", size: 10 }],
    });
    cases.forEach((c, n) => {
      const got = trendsOf(c.rows.map(([key, t], i) => ({ key, label: key, t, i })), c.unit, c.end);
      expect(got.starts).toEqual(want.trends[n].starts);
      expect(got.list.map((t) => t.key)).toEqual(want.trends[n].list.map((t: any) => t.key));
      got.list.forEach((t, k) => {
        const w = want.trends[n].list[k];
        expect(t.counts).toEqual(w.counts);
        expect(t.normal).toBeCloseTo(w.normal, 9);
        expect(t.spread).toBeCloseTo(w.spread, 9);
        expect(t.score).toBeCloseTo(w.score, 9);
        expect(t.surge).toBe(w.surge);
      });
      expect(trendStep(c.rows.map((r) => r[1]))).toBe(want.steps[n]);
    });
    expect(want.trends.some((b: any) => b.list.some((t: any) => t.surge))).toBe(true);
    expect([gridSize(1.6, 0.4), gridSize(0.03, 0.07), gridSize(120, 3), gridKey(139.95, 35.65, 0.05), gridKey(-0.3, -12.1, 0.2),
      gridLabel("2799,713", 0.05), gridLabel("-2,-61", 0.2), gridLabel("13,3", 10)]).toEqual(want.grids);
  });
});

// ---- 可動部 ----------------------------------------------------------------------------------------------

const PLAN = {
  outline: [[0, 0], [300, 0], [300, 100], [0, 100]],
  parts: [
    { id: "hatch", name: "ハッチ", states: ["開", "閉"], colors: ["#ff0000"] },
    { id: "crane", name: "クレーン", shape: "turn", states: ["起立", "伏せ"] },
    { id: "gun", name: "砲", value: { name: "仰角", unit: "°" } },
    { id: "mark", name: "目印" },
  ],
};
/** 移動部品（レールの上を動く）: 曲がったレールのクレーン（全長・定位置・腕）と、端が 閉・開 の屋根、縦の逆向きのレール。 */
const YARD = {
  parts: [
    { id: "crane", name: "クレーン", shape: "rail", states: ["稼働", "停止"], at: [0, 0, 100, 0, 100, 100], arm: 40, stand: 25, ends: ["陸側", ""], length: 400, stops: [["格納位置", 50], ["", 3], ["外", 120]] },
    { id: "roof", name: "屋根", shape: "rail", at: [[0, 80], [100, 80]], ends: ["閉", "開"] },
    { id: "door", name: "扉", shape: "rail", at: [10, 90, 10, 20] },
  ],
};
type R = { id: string; object_id?: string; object_name?: string; kind?: string; t: number; parts?: { id?: string; name: string; state?: string; angle?: number; value?: number; pos?: number }[] };
const recOf = (r: R, i: number): PartRec => ({
  i, object: r.object_id ?? "", thing: r.object_id || `#${r.id}`, name: r.object_name ?? "", kind: r.kind ?? "船舶 > 貨物船", t: r.t,
  values: (r.parts ?? []).map((p): PartValue => ({ id: p.id ?? "", name: p.name, state: p.state ?? "", angle: p.angle ?? null, value: p.value ?? null, pos: p.pos ?? null })),
});

describe("可動部", () => {
  it("平面図を読む（記録する可動部・目印・名前でも結ぶ）", () => {
    const { defs, outline } = planOf(JSON.stringify(PLAN))!;
    expect(defs.map((d) => [d.id, d.name, records(d)])).toEqual([["hatch", "ハッチ", true], ["crane", "クレーン", true], ["gun", "砲", true], ["mark", "目印", false]]);
    expect(outline).toEqual(PLAN.outline);
    expect(defs[0].colors).toEqual(["#ff0000"]);
    expect(defs[2]).toMatchObject({ valueName: "仰角", valueUnit: "°" });
    expect(planOf("")).toBeNull();
    expect(planOf("{")).toBeNull();
    expect(planOf([{ name: "扉", states: "開、閉" }])!.defs[0]).toMatchObject({ id: "扉", states: ["開", "閉"] });
    const m = match([{ id: "x", name: "ハッチ", state: "開", angle: null, value: null, pos: null }, { id: "crane", name: "古い名前", state: "", angle: 30, value: null, pos: null }], defs);
    expect([...m.keys()]).toEqual(["hatch", "crane"]);
  });

  it("変わったか・言葉（角度は 30° から）", () => {
    const v = (state: string, angle: number | null = null, value: number | null = null): PartValue => ({ id: "", name: "", state, angle, value, pos: null });
    expect(changed(v("開"), v("閉"))).toBe(true);
    expect(changed(v("開"), v(""))).toBe(false);
    expect(changed(v("", 20), v("", 0))).toBe(false);
    expect(changed(v("", 350), v("", 20))).toBe(true);
    expect(changeText(v("伏せ", 0), v("起立", 90))).toBe("伏せ→起立・角度 前→右 90°");
    expect(angleText(270, "船首")).toBe("船首から左 90°");
    expect(angleText(180, "船首")).toBe("船尾方向");
  });

  it("移動部品: レール上の位置の言葉・定位置・10% 以上動いたら変わった", () => {
    const [crane, roof, door] = planOf(YARD)!.defs;
    expect([crane, roof, door].map(records)).toEqual([true, true, true]);
    expect(crane).toMatchObject({ arm: 40, stand: 25, lengthM: 400, ends: ["陸側", ""], stops: [["格納位置", 50]], body: [26, 18] });
    expect(roof.at).toEqual([0, 80, 100, 80]);
    expect(along(crane, 75)).toEqual([100, 50, 90]);
    expect(along(crane)).toEqual([50, 0, 0]);
    expect(places(crane)).toEqual([["陸側の端", 0], ["格納位置", 50]]);
    expect([0.4, 50.5, 51].map((p) => placeAt(crane, p))).toEqual(["陸側の端", "格納位置", ""]);
    expect([posText(65, crane), posText(50, crane), posText(100, roof), posText(65), posText(null, crane)]).toEqual(["65%（260 m）", "格納位置（50%）", "開（100%）", "65%", ""]);
    expect(endNames(crane, "船首")).toEqual(["陸側", "船首側"]);
    expect(endNames(door)).toEqual(["右側", "左側"]);
    const v = (pos: number | null, state = ""): PartValue => ({ id: "crane", name: "クレーン", state, angle: null, value: null, pos });
    expect([changed(v(39), v(30)), changed(v(40), v(30)), changed(v(40), v(null))]).toEqual([false, true, false]);
    expect(changeText(v(30, "停止"), v(65, "稼働"), 30, crane)).toBe("停止→稼働・位置 30%（120 m）→65%（260 m）");
    expect(valueText(v(65, "稼働"), crane)).toBe("稼働・65%（260 m）");
    // 位置だけの行も読む（範囲の外は端まで）
    expect(partRowOf("r1", "roof", "屋根", null, null, null, "130")).toMatchObject({ pos: 100, state: "" });
    expect(partRowOf("r1", "roof", "屋根", null, null, null, null)).toBeNull();
  });

  it.skipIf(!HAS_MIKAGE)("移動部品: MIKAGE の along・places・place_at・pos_text・end_names と同じ答え", () => {
    const at = [0, 0.3, 12.34, 25, 49.6, 50, 66.7, 99.5, 100];
    for (const front of ["前", "船首"]) {
      const want = mikage({ rails: [{ plan: YARD, front, at }] }).rails[0];
      planOf(YARD)!.defs.forEach((d, n) => {
        at.forEach((p, k) => along(d, p).forEach((x, j) => expect(x).toBeCloseTo(want[n].along[k][j], 9)));
        expect({ name: d.name, places: places(d), at: at.map((p) => placeAt(d, p)), text: at.map((p) => posText(p, d)), ends: endNames(d, front) })
          .toEqual({ name: want[n].name, places: want[n].places, at: want[n].at, text: want[n].text, ends: want[n].ends });
      });
    }
  });

  it("分類の平面図（上の分類のもの）と記録のある分類", () => {
    const book = { plans: new Map([["船舶 > 貨物船", planOf(PLAN)!]]) };
    expect(planAt(book, "船舶 > 貨物船 > 〇〇型")?.at).toBe("船舶 > 貨物船");
    expect(planAt(book, "船舶")).toBeNull();
    expect(under("船舶 > 貨物船 > 〇〇型", "船舶 > 貨物船")).toBe(true);
    expect(under("船舶", "船舶 > 貨物船")).toBe(false);
    expect(classesWithParts(book, [{ kind: "船舶 > 貨物船 > 〇〇型" }, { kind: "船舶 > 貨物船" }, { kind: "航空機" }])).toEqual([["船舶 > 貨物船", 2]]);
  });

  const day = (d: number, h = 10) => msAt(2026, 12, d, h);
  const RECORDS: R[] = [
    { id: "r1", object_id: "A", object_name: "あさひ", t: day(1), parts: [{ id: "hatch", name: "ハッチ", state: "閉" }, { id: "crane", name: "クレーン", state: "伏せ", angle: 0 }] },
    { id: "r2", object_id: "A", object_name: "あさひ", t: day(3), parts: [{ id: "hatch", name: "ハッチ", state: "開" }, { name: "クレーン", angle: 90 }] },
    { id: "r3", object_id: "A", object_name: "あさひ", t: day(3, 15), parts: [{ id: "hatch", name: "ハッチ", state: "開" }, { id: "gun", name: "砲", value: 10 }] },
    { id: "r4", object_id: "B", object_name: "しらせ", t: day(2), parts: [{ id: "hatch", name: "ハッチ", state: "半開" }] },
    { id: "r5", object_id: "B", object_name: "しらせ", t: day(5), parts: [{ id: "hatch", name: "ハッチ", state: "閉" }, { id: "gun", name: "砲", value: 25 }] },
    { id: "r6", object_id: "B", object_name: "しらせ", t: day(9), parts: [{ id: "gun", name: "砲", value: 5 }] },
    { id: "r7", object_name: "名前だけ", t: day(4), parts: [{ id: "hatch", name: "ハッチ", state: "開" }] },
    { id: "r8", object_id: "C", object_name: "かいおう", t: day(6) },
    { id: "r9", object_id: "A", object_name: "あさひ", t: day(10), parts: [{ id: "hatch", name: "ハッチ", state: "閉" }, { id: "crane", name: "クレーン", state: "起立", angle: 100 }] },
  ];

  it("変わった記録・いまの一覧・状態の推移", () => {
    const defs = planOf(PLAN)!.defs.filter(records);
    const recs = RECORDS.map(recOf);
    expect(partChanges(recs, defs).map((c) => [RECORDS[c.rec.i].id, c.part, c.what])).toEqual([
      // 新しい順（同じ記録の中は平面図の逆の順: MIKAGE と同じ）
      ["r9", "クレーン", "伏せ→起立"], ["r9", "ハッチ", "開→閉"], ["r6", "砲", "数値 25→5"], ["r5", "ハッチ", "半開→閉"], ["r2", "クレーン", "角度 前→右 90°"], ["r2", "ハッチ", "閉→開"],
    ]);
    const now = nowTable(recs, defs, day(4, 0), null);
    expect(now.map((r) => [r.name, RECORDS[r.rec.i].id, [...r.changes.values()].join("／")])).toEqual([
      ["あさひ", "r9", "開→閉／伏せ→起立"], ["かいおう", "r8", ""], ["しらせ", "r6", "数値 25→5"], ["名前だけ", "r7", ""],
    ]);
    const hatch = defs[0];
    const b = partBoard(recs, hatch, "day", null, null);
    expect(b.states).toEqual(["開", "閉", "半開", "記録なし"]);
    expect(b.starts).toHaveLength(10);
    // 3 日のあさひは最後の記録（r3: 開）で 1 回
    expect(b.counts.get("開")).toEqual([0, 0, 1, 1, 0, 0, 0, 0, 0, 0]);
    expect(b.counts.get("記録なし")).toEqual([0, 0, 0, 0, 0, 1, 0, 0, 1, 0]);
    expect(b.things).toBe(4);
    expect(b.records).toBe(9);
    expect(b.trends.map((t) => t.key)).toEqual(["開", "閉", "半開"]);
  });

  it.skipIf(!HAS_MIKAGE)("MIKAGE の part_board・part_changes・now_table と同じ答え", () => {
    const next = rand(11);
    const many: R[] = [];
    for (let k = 0; k < 300; k++) {
      const obj = `S${Math.floor(next() * 12)}`;
      const parts: NonNullable<R["parts"]> = [];
      if (next() < 0.8) parts.push({ id: "hatch", name: "ハッチ", state: ["開", "閉", "半開", ""][Math.floor(next() * 4)] });
      if (next() < 0.5) parts.push({ name: "クレーン", angle: Math.round(next() * 360), ...(next() < 0.5 ? { state: "起立" } : {}) });
      if (next() < 0.3) parts.push({ id: "gun", name: "砲", value: Math.round(next() * 4) * 10 });
      many.push({ id: `m${k}`, object_id: next() < 0.9 ? obj : "", object_name: obj, t: Math.round(msAt(2026, 10, 1) + next() * 70 * D), parts: parts.filter((p) => p.state !== "") });
    }
    const cases = [
      { records: RECORDS, part: "ハッチ", unit: "day", start: null, end: null },
      { records: RECORDS, part: "クレーン", unit: "day", start: day(3, 0), end: day(9, 0) },
      { records: many, part: "ハッチ", unit: "week", start: null, end: null },
      { records: many, part: "ハッチ", unit: "day", start: msAt(2026, 11, 1), end: msAt(2026, 11, 20) },
      { records: many, part: "クレーン", unit: "week", start: msAt(2026, 10, 15), end: null },
    ];
    // 移動部品（位置と状態）も同じ計算
    const plan = { ...PLAN, parts: [...PLAN.parts, { ...YARD.parts[0], id: "rail", name: "門型クレーン" }] };
    const rails: R[] = many.map((r) => ({ ...r, parts: next() < 0.7 ? [{ id: "rail", name: "門型クレーン", pos: Math.round(next() * 20) * 5, ...(next() < 0.6 ? { state: "稼働" } : {}) }] : r.parts }));
    cases.push({ records: rails, part: "門型クレーン", unit: "day", start: msAt(2026, 11, 1), end: null });
    const want = mikage({ parts: cases.map((c) => ({ ...c, plan })) });
    const defs = planOf(plan)!.defs.filter(records);
    cases.forEach((c, n) => {
      const recs = c.records.map(recOf);
      const id = (r: PartRec) => c.records[r.i].id;
      const part = defs.find((d) => d.name === c.part)!;
      const b = partBoard(recs, part, c.unit as "day" | "week", c.start, c.end);
      const w = want.parts[n];
      expect(b.starts).toEqual(w.board.starts);
      expect(b.states).toEqual(w.board.states);
      expect(Object.fromEntries(b.counts)).toEqual(w.board.counts);
      expect([b.things, b.records]).toEqual([w.board.things, w.board.records]);
      expect(b.trends.map((t) => [t.key, t.counts, t.surge])).toEqual(w.board.trends.map((t: any) => [t.key, t.counts, t.surge]));
      b.trends.forEach((t, k) => expect(t.score).toBeCloseTo(w.board.trends[k].score, 9));
      expect(b.changes.map((x) => [id(x.rec), x.part, x.what])).toEqual(w.board.changes);
      expect(partChanges(recs, defs, c.start).map((x) => [id(x.rec), x.part, x.what])).toEqual(w.changes);
      const now = nowTable(recs, defs, c.start, c.end);
      const byThing = <T extends { thing: string }>(rows: T[]) => [...rows].sort((a, b) => (a.thing < b.thing ? -1 : 1));
      expect(byThing(now).map((r) => ({
        thing: r.thing, name: r.name, record: id(r.rec),
        values: Object.fromEntries([...r.values].map(([k, v]) => [k, { state: v.state, angle: v.angle, value: v.value, pos: v.pos }])),
        changes: Object.fromEntries(r.changes),
      }))).toEqual(byThing(w.now));
    });
  });
});

describe("可動部: 個体ごとの平面図", () => {
  const D0 = msAt(2026, 12, 1, 10);
  const CLS = "船舶 > 貨物船";
  // うみかぜは自分の平面図（砲なし、クレーンに状態が 1 つ多い、サイドランプあり）
  const OWN = { outline: PLAN.outline, parts: [PLAN.parts[0], { ...PLAN.parts[1], states: ["起立", "伏せ", "点検中"] }, { id: "side", name: "サイドランプ", states: ["開", "閉"], shape: "rect", at: [0, 0, 5, 5] }] };
  const TREE = [{ name: "船舶", children: [
    { name: "貨物船", plan: PLAN, members: [{ id: "m1", name: "うみかぜ", specs: { 別名: "UK-1" }, plan: OWN }, { id: "m2", name: "しらなみ" }], children: [{ name: "〇〇型" }] },
    { name: "支援船", members: [{ id: "m3", name: "おおとり", plan: OWN }, { id: "m4", name: "しらなみ", plan: OWN }] },
  ] }];
  const bookOf = (): PlanBook => ({
    plans: new Map([[CLS, planOf(PLAN)!]]),
    members: [
      { id: "m1", path: ["船舶", "貨物船"], name: "うみかぜ", aliases: ["UK-1"], plan: planOf(OWN) }, { id: "m2", path: ["船舶", "貨物船"], name: "しらなみ", aliases: [], plan: null },
      { id: "m3", path: ["船舶", "支援船"], name: "おおとり", aliases: [], plan: planOf(OWN) }, { id: "m4", path: ["船舶", "支援船"], name: "しらなみ", aliases: [], plan: planOf(OWN) },
    ],
  });
  const RECS: (R & { member?: string })[] = [
    { id: "a", object_id: "A", object_name: "うみかぜ", kind: CLS, t: D0, parts: [{ id: "side", name: "サイドランプ", state: "開" }] },
    { id: "b", object_id: "B", object_name: "ｕｋ－１", kind: CLS, t: D0 + 1 },
    { id: "c", object_id: "C", object_name: "しらなみ", kind: CLS, t: D0 + 2, parts: [{ id: "hatch", name: "ハッチ", state: "閉" }] },
    { id: "d", object_id: "D", object_name: "前の名前", member: "m1", kind: CLS, t: D0 + 3 },
    { id: "e", object_id: "E", object_name: "", kind: `${CLS} > 〇〇型`, t: D0 + 4 },
    { id: "f", object_id: "F", object_name: "うみかぜ", kind: "航空機", t: D0 + 5 },
    { id: "g", object_id: "G", object_name: "おおとり", kind: "船舶 > 支援船", t: D0 + 6 },
    { id: "h", object_id: "H", object_name: "しらなみ", kind: "船舶", t: D0 + 7 }, // 1 つに決まらない
    { id: "i", object_id: "I", object_name: "UK-1", kind: `${CLS} > 〇〇型`, t: D0 + 8, parts: [{ id: "gun", name: "砲", value: 5 }] },
  ];
  const recs = RECS.map((r, i): PartRec => ({ ...recOf(r, i), member: r.member }));

  it("対象物の名前（別名・個体 ID も）が個体に当たれば個体の平面図、なければ分類の平面図", () => {
    const book = bookOf();
    expect(recs.map((o) => planFor(book, o.kind, o.name, o.member)?.member ?? null)).toEqual(["うみかぜ", "うみかぜ", "", "うみかぜ", "", null, "おおとり", null, "うみかぜ"]);
    expect(planFor(book, CLS, "うみかぜ")!.defs.map((d) => d.name)).toEqual(["ハッチ", "クレーン", "サイドランプ"]);
    expect(planFor(book, CLS, "しらなみ")).toEqual({ ...planAt(book, CLS)!, member: "" });
    // 個体の表を読んでいなければ分類の平面図だけ
    expect(planFor({ plans: book.plans }, CLS, "うみかぜ")!.member).toBe("");
  });

  it("分類の部品に個体だけの部品を足し、ない部品は記録なしに数えない", () => {
    const book = bookOf();
    const defs = classParts(book, CLS);
    expect(defs.map((d) => d.name)).toEqual([...planOf(PLAN)!.defs.filter(records).map((d) => d.name), "サイドランプ"]);
    expect(defs.find((d) => d.name === "クレーン")!.states).toContain("点検中");
    // 平面図のない分類も、個体が持てば出す
    expect(classesWithParts(book, recs)).toEqual([[CLS, 6], ["船舶 > 支援船", 1]]);
    const own = (o: PartRec) => partsOf(book, o);
    const gun = defs.find((d) => d.name === "砲")!;
    const side = defs.find((d) => d.name === "サイドランプ")!;
    const mine = recs.filter((o) => under(o.kind, CLS));
    expect(having(mine, gun, own).map((o) => RECS[o.i].id)).toEqual(["c", "e", "i"]);
    expect(having(mine, side, own).map((o) => RECS[o.i].id)).toEqual(["a", "b", "d", "i"]);
    expect(having(mine, side)).toHaveLength(6);
    const now = nowTable(mine, defs, null, null, undefined, own);
    expect(Object.fromEntries(now.map((r) => [RECS[r.rec.i].id, [...r.lacks]]))).toEqual({ a: ["gun"], b: ["gun"], c: ["side"], d: ["gun"], e: ["side"], i: [] });
  });

  // うみかぜのレールは分類のものより長く、定位置がある
  const RAIL = { id: "gantry", name: "門型クレーン", shape: "rail", at: [10, 20, 90, 20], length: 200 };
  const RAILS = [{ name: "岸壁", plan: { parts: [RAIL] }, members: [{ id: "q1", name: "第一", plan: { parts: [{ ...RAIL, length: 300, stops: [["格納位置", 10]] }] } }] }];
  const MOVES: R[] = ["第一", "第二"].flatMap((name, k) => [50, 10].map((pos, i) => (
    { id: `${k}${i}`, object_id: name, object_name: name, kind: "岸壁", t: D0 + i, parts: [{ id: "gantry", name: "門型クレーン", pos }] })));
  const SAID = { "01": ["位置 50%（150 m）→格納位置（10%）"], 11: ["位置 50%（100 m）→10%（20 m）"] };

  it("記録の時点の平面図も、個体が自分のものを持てばそれで描く", () => {
    const own = { parts: [...OWN.parts, { id: "deck", name: "甲板室" }] };
    const book = bookOf();
    book.members![0].plan = planOf(own);
    const all = stepsByThing(book, recs.map((o): PlanRec => ({ ...o, id: RECS[o.i].id, key: RECS[o.i].id })));
    const [a, b, c] = ["A", "B", "C"].map((k) => all.get(k)![0]);
    expect([a, b, c].map((s) => [s.plan.member, s.plan.defs.map((d) => d.id)])).toEqual([
      ["うみかぜ", ["hatch", "crane", "side", "deck"]], ["うみかぜ", ["hatch", "crane", "side", "deck"]], ["", planOf(PLAN)!.defs.map((d) => d.id)]]);
    // 同じ平面図は 1 回だけ並べ、置いていない部品も置く
    expect(a.plan).toBe(b.plan);
    expect(a.plan.defs.at(-1)!.at).toHaveLength(4);
    expect([a.values.get("side")!.state, a.gone]).toEqual(["開", []]);
  });

  it("位置はその対象物の平面図のレール（全長・定位置）で言う", () => {
    const own = planOf(RAILS[0].members[0].plan)!.defs;
    const defs = planOf(RAILS[0].plan)!.defs;
    const now = nowTable(MOVES.map(recOf), defs, null, null, undefined, (o) => (o.name === "第一" ? own : defs));
    expect(Object.fromEntries(now.map((r) => [MOVES[r.rec.i].id, [...r.changes.values()]]))).toEqual(SAID);
    expect(now.map((r) => r.parts.get("gantry")!.lengthM)).toEqual([300, 200]);
  });

  it.skipIf(!HAS_MIKAGE)("MIKAGE と同じ平面図・同じ数え方", () => {
    expect(mikage({ members: [{ tree: RAILS, class: "岸壁", part: "門型クレーン", records: MOVES }] }).members[0].changes).toEqual(SAID);
    const book = bookOf();
    const own = (o: PartRec) => partsOf(book, o).filter(records);
    const mine = RECS.filter((r) => under(r.kind!, CLS));
    const mineRecs = mine.map((r, i): PartRec => ({ ...recOf(r, i), member: r.member }));
    const [w] = mikage({ members: [{ tree: TREE, class: CLS, part: "砲", records: RECS }] }).members;
    expect(recs.map((o) => [planFor(book, o.kind, o.name, o.member)?.member ?? "", own(o).map((d) => d.name)])).toEqual(w.plans);
    const [m] = mikage({ members: [{ tree: TREE, class: CLS, part: "砲", records: mine }] }).members;
    const defs = planOf(PLAN)!.defs.filter(records);
    const gun = defs.find((d) => d.name === "砲")!;
    const b = partBoard(having(mineRecs, gun, own), gun, "day", null, null);
    expect([Object.fromEntries(b.counts), b.things]).toEqual([m.counts, m.things]);
    expect(Object.fromEntries(nowTable(mineRecs, defs, null, null, undefined, own).map((r) => [mine[r.rec.i].id, [...r.lacks].sort()]))).toEqual(m.lacks);
  });
});

describe("記録の時点の平面図", () => {
  const FIG = {
    outline: [[0, 0], [300, 0], [300, 100], [0, 100]],
    parts: [
      { id: "h1", name: "ハッチ 1", states: ["開", "閉"], at: [20, 20, 40, 60] },
      { id: "tank", name: "タンク", shape: "circle", states: ["あり", "なし"], at: [120, 50, 20] },
      { id: "crane", name: "クレーン", shape: "turn", states: ["起立", "伏せ"], at: [200, 50, 60], rest: 180 },
      { id: "mark", name: "居住区" },
      { id: "rail", name: "台車", shape: "rail", at: [20, 90, 280, 90], states: ["稼働"], stops: [["格納位置", 0]] },
    ],
  };
  const plan = laidOut(planOf(FIG)!);
  const of = (id: string) => plan.defs.find((d) => d.id === id)!;

  it("形: 場所・回る部品の先・置いていない部品は輪郭の下に", () => {
    expect(planOf(FIG)!.defs.map((d) => d.at)).toEqual([[20, 20, 40, 60], [120, 50, 20], [200, 50, 60], [], [20, 90, 280, 90]]);
    expect(planOf({ parts: [{ name: "a", at: [0, 0, 0, 5] }, { name: "b", shape: "circle", at: [1, 2] }, { name: "c", at: [0, "1", 2, 3] }, { name: "d", shape: "rail", at: [5, 5, 5, 5] }, { name: "e", shape: "rail", at: [5, 5, 9] }] })!.defs.map((d) => d.at)).toEqual([[], [], [], [], []]);
    // 幅 64・高さ 36・間 12（回る部品の届く所 110 の 20 下から）
    expect(of("mark").at).toEqual([0, 130, 64, 36]);
    expect(laidOut(planOf({ parts: [{ name: "台車", shape: "rail" }] })!).defs[0].at).toEqual([0, 138, 64, 138]);
    expect(boundsOf(plan).map(Math.round)).toEqual([0, -10, 300, 166]);
    expect(boundsOf(planOf({ outline: FIG.outline, parts: [FIG.parts[2]] })!)).toEqual([0, -10, 300, 110]);
    const near = ([x, y]: [number, number]) => [Math.round(x), Math.round(y)];
    // 前が右、角度は時計回り（右 90° は下）。記録なしは置いたときの向き
    expect([near(tipOf(of("crane"), 0)), near(tipOf(of("crane"), 90)), near(tipOf(of("crane"), null))]).toEqual([[260, 50], [200, 110], [140, 50]]);
    const { k, ox, oy } = fitTo([0, 0, 300, 100], 330, 200, 15, 20);
    expect([k, ox, oy]).toEqual([1, 15, 60]);
  });

  it("移動部品: レールの向きに回した枠・腕の先・位置の札", () => {
    const [crane, roof, door] = planOf(YARD)!.defs;
    expect([crane, roof, of("crane"), of("h1")].map(turns)).toEqual([true, false, true, false]);
    const to = { k: 2, ox: 10, oy: 20 };
    const near = (c: [number, number][]) => around(c).map(Math.round);
    // 横のレールの 25%（長さ 26・幅 18 の 2 倍）、縦のレールの 75% では向きが変わる
    expect(near(moverOf(crane, 25, to, 11))).toEqual([84, 2, 136, 38]);
    expect(near(moverOf(crane, 75, to, 11))).toEqual([192, 94, 228, 146]);
    // 記録なしは描く位置（既定は真ん中）、小さすぎる図では最小の辺
    expect(near(moverOf(door, null, { k: 0.1, ox: 0, oy: 0.2 }, 10))).toEqual([-4, 1, 6, 11]);
    expect(tipOf(crane, 90, 25).map(Math.round)).toEqual([50, 40]);
    expect([posLabel(crane, 50), posLabel(crane, 65)]).toEqual(["格納位置", "65%"]);
  });

  it.skipIf(!HAS_MIKAGE)("形は MIKAGE（Plan.laid_out・bounds、PartDef.tip）と同じ", () => {
    const loose = [...Array(7).keys()].map((k) => ({ id: `x${k}`, name: `部品 ${k}`, shape: ["rect", "circle", "turn", "rail"][k % 4], states: ["開"] }));
    const plans = [FIG, YARD, { ...YARD, parts: [...YARD.parts, ...loose] }, { outline: FIG.outline, parts: [...FIG.parts.slice(0, 3), ...loose] }, { parts: loose }, { outline: [[-20, 5], [90, 0], [60, 70]], parts: loose.slice(0, 2) }];
    const angles = [0, 30, 200, null];
    const at = [0, 33, 80, null];
    const want = mikage({ plans: plans.map((p) => ({ plan: p, angles, at })) }).plans;
    plans.forEach((p, n) => {
      const mine = laidOut(planOf(p)!);
      expect(mine.defs.map((d) => d.at)).toEqual(want[n].at);
      boundsOf(mine).forEach((v, i) => expect(v).toBeCloseTo(want[n].bounds[i], 9));
      const tips = mine.defs.filter(turns).map((d) => angles.map((a, i) => tipOf(d, a, at[i])));
      tips.flat().forEach((t, k) => t.forEach((v, i) => expect(v).toBeCloseTo(want[n].tips.flat()[k][i], 9)));
    });
  });

  it("文字: 入るだけ（名前と状態 → 名前 → 番号 → なし）、明るい色の上は濃く、回る部品の名前は空いている所に", () => {
    const v: PartValue = { id: "h1", name: "ハッチ 1", state: "開", angle: null, value: null, pos: null };
    expect(labelOf(of("h1"), undefined)).toEqual(["ハッチ 1", "記録なし"]);
    expect(labelOf(of("mark"), undefined)).toEqual(["居住区"]);
    expect(fitLabel(of("h1"), v, 80, 40, 11)).toEqual(["ハッチ 1", "開"]);
    expect(fitLabel(of("h1"), v, 80, 16, 11)).toEqual(["ハッチ 1"]);
    expect(fitLabel(of("h1"), v, 20, 40, 11)).toEqual(["1"]);
    expect(fitLabel(of("h1"), v, 6, 40, 11)).toEqual([]);
    expect([isLight("#ffe066"), isLight("#2f9e44")]).toEqual([true, false]);
    const size = { w: 400, h: 200 };
    const free = armLabelBox([200, 50], [150, 150], 80, 14, size, 16, []);
    expect(free).toEqual([62, 154, 142, 168]);
    // 左下に部品があれば、右下へ
    expect(armLabelBox([200, 50], [150, 150], 80, 14, size, 16, [[40, 140, 140, 180]])[0]).toBeGreaterThan(150);
  });

  const day = (d: number, h = 10) => msAt(2026, 12, d, h);
  const book = { plans: new Map([["船舶 > 貨物船", planOf(FIG)!]]) };
  const rec = (id: string, thing: string, t: number, parts: R["parts"], kind = "船舶 > 貨物船"): R => ({ id, object_id: thing, object_name: thing, kind, t, parts });
  const LIST: R[] = [
    rec("r1", "A", day(1), [{ id: "h1", name: "ハッチ 1", state: "閉" }, { id: "crane", name: "クレーン", state: "伏せ", angle: 0 }, { id: "rail", name: "台車", pos: 0 }]),
    rec("r2", "A", day(3), [{ id: "h1", name: "ハッチ 1", state: "開" }, { id: "rail", name: "台車", pos: 60 }]),
    rec("r3", "A", day(5), [{ id: "h1", name: "ハッチ 1", state: "開" }, { id: "crane", name: "クレーン", state: "伏せ", angle: 90 }, { id: "old", name: "旧ブーム", state: "起立" }]),
    rec("r4", "B", day(4), []),
    rec("r5", "B", day(2), [{ name: "タンク", state: "あり" }], "船舶 > 貨物船 > 〇〇型"),
    rec("r6", "C", day(4), [], "航空機"),
    { id: "r7", object_name: "名前だけ", t: day(6), parts: [] },
  ];
  const recs = LIST.map((r, i): PlanRec => ({ ...recOf(r, i), id: r.id, key: r.id }));
  const all = stepsByThing(book, recs);

  it("記録ごとの時点: 前に言った値・変わった所・今の平面図にない可動部", () => {
    expect([...all].map(([k, s]) => [k, s.map((x) => x.rec.id)])).toEqual([["A", ["r1", "r2", "r3"]], ["B", ["r5", "r4"]], ["#r7", ["r7"]]]);
    const [r1, r2, r3] = all.get("A")!;
    expect([r1.prev, r1.before.size, r1.changes.size]).toEqual([null, 0, 0]);
    expect([r2.prev, [...r2.changes]]).toEqual([day(1), [["h1", "閉→開"], ["rail", "位置 格納位置（0%）→60%"]]]);
    // r2 はクレーンを言っていない → r3 は r1 の値と比べる
    expect(r3.before.get("crane")).toMatchObject({ value: { angle: 0 }, t: day(1) });
    expect([...r3.changes]).toEqual([["crane", "角度 前→右 90°"]]);
    expect(r3.gone.map((v) => v.name)).toEqual(["旧ブーム"]);
    expect([...stepsByThing(book, recs, day(3, 12)).keys()]).toEqual(["A", "B"]);
    // 変わった所は「変わった記録」と同じ
    const same = [...all.values()].flat().flatMap((s) => [...s.changes].map(([part, what]) => [s.rec.id, part, what])).sort();
    expect(same).toEqual(partChanges(recs.filter((r) => r.kind !== "航空機"), plan.defs.filter(records)).map((c) => [(c.rec as PlanRec).id, c.partId, c.what]).sort());
  });

  it("見せるもの: 期間・ほかのパネルの絞り込み・選んだ記録", () => {
    const things = (start: number | null, focus: string[] | null) => thingsIn(all, start, focus && new Set(focus));
    expect(things(null, null).map((x) => [x.name, x.last.rec.id])).toEqual([["名前だけ", "r7"], ["A", "r3"], ["B", "r4"]].sort((a, b) => a[0].localeCompare(b[0], "ja")));
    expect(things(day(5, 0), null).map((x) => x.last.rec.id).sort()).toEqual(["r3", "r7"]);
    expect(things(null, ["r1", "r2"]).map((x) => x.last.rec.id)).toEqual(["r2"]);
    // 絞った記録が期間の外だけ → それでも見せる
    expect(things(day(5, 0), ["r1"]).map((x) => x.last.rec.id)).toEqual(["r1"]);
    const shown = (start: number | null, focus: string[] | null, pick: { thing: string; key: string } | null) => {
      const s = shownOf(all, things(start, focus), start, pick);
      return s && [s.steps.map((x) => x.rec.id), s.steps[s.at].rec.id];
    };
    expect(shown(null, null, null)).toBeNull();
    expect(shown(null, ["r2"], null)).toEqual([["r1", "r2", "r3"], "r2"]);
    expect(shown(null, ["r2"], { thing: "", key: "" })).toBeNull();
    expect(shown(null, null, { thing: "A", key: "" })).toEqual([["r1", "r2", "r3"], "r3"]);
    expect(shown(day(3, 0), null, { thing: "A", key: "r2" })).toEqual([["r2", "r3"], "r2"]);
    expect(shown(day(5, 0), ["r1"], null)).toEqual([["r1", "r3"], "r1"]);
  });

  it("ほかのパネルの絞り込みに付いていく", () => {
    const a = { thing: "A", key: "r3" };
    expect(followed(a, all, null)).toBe(a);
    expect(followed(a, all, new Set(["r3", "r4"]))).toBe(a);
    expect(followed(a, all, new Set(["r1"]))).toEqual({ thing: "A", key: "" });
    expect(followed(a, all, new Set(["r4"]))).toBeNull();
    expect(followed({ thing: "", key: "" }, all, new Set(["r4"]))).toBeNull();
    expect([sameKeys(null, null), sameKeys(new Set(["a"]), new Set(["a"])), sameKeys(new Set(["a"]), null), sameKeys(new Set(["a"]), new Set(["b"]))]).toEqual([true, true, false, false]);
  });
});

// ---- いつもと違う動き・2 時期の変化 ----------------------------------------------------------------------

const row = (i: number, who: string, t: number, state: ObsRow["state"] = "在"): ObsRow => ({ i, who, thing: who, name: who, title: `船舶(${who})`, kind: "船舶", t, state, activity: "" });

describe("いつもと違う動き", () => {
  const end = msAt(2026, 12, 20, 12);
  it("いつもの場所から外れた最後の確認・いつもより長い確認なし", () => {
    const list: ObsRow[] = [];
    const at = new Map<number, [number, number]>();
    let i = 0;
    // あさひ: 2 日ごとに同じ港（少しずつずれる）、最後だけ 30 km 先
    for (let k = 10; k >= 1; k--) {
      at.set(i, [139.65 + (k % 3) * 0.002, 35.28]);
      list.push(row(i++, "あさひ", end - k * 2 * D));
    }
    at.set(i, [139.98, 35.28]);
    list.push(row(i++, "あさひ", end - H));
    // しらせ: 毎日いたのに、12 日前から確認なし（あとに不在の記録）
    for (let k = 20; k >= 12; k--) {
      at.set(i, [139.7, 35.3]);
      list.push(row(i++, "しらせ", end - k * D));
    }
    list.push(row(i++, "しらせ", end - 3 * D, "不在"));
    // かいおう: 記録が少ない → 見ない
    list.push(row(i++, "かいおう", end - D));
    const r = unusualOf(list, (n) => at.get(n) ?? null, newUnusual(), end);
    expect(r.checked).toBe(2);
    expect(r.few).toBe(1);
    // しきい値の何倍かの大きい順
    expect(r.list.map((u) => [u.name, u.hits.map((h) => h.kind)])).toEqual([["あさひ", ["場所"]], ["しらせ", ["確認なし"]]]);
    expect(r.list[0].hits[0].text).toMatch(/^いつもの場所から 30 km（いつもは \d+ m 以内）$/);
    expect(r.list[1].hits[0].text).toBe("不在が続く 12 日（いつもは 1 日ごと）");
    // 決めた距離より近ければ違わない
    expect(unusualOf(list, (n) => at.get(n) ?? null, { ...newUnusual(), km: 50, gap: 14 }, end).list).toEqual([]);
    // 見る日数の外の記録は使わない
    expect(unusualOf(list, (n) => at.get(n) ?? null, { ...newUnusual(), days: 5 }, end).checked).toBe(0);
  });

  it("距離・分位", () => {
    expect(distanceKm([139.7, 35.3], [139.7, 36.3])).toBeCloseTo(111.2, 0);
    expect(quantile([4, 1, 3, 2], 0.5)).toBe(2.5);
    expect(quantile([1, 2, 3, 4, 5], 0.8)).toBeCloseTo(4.2, 9);
  });

  it("しきい値で知らせ: パネルの答えから数える", () => {
    const columns = ["OBS_ID", "OBJECT_ID", "OBJECT_NAME", "KIND", "IMAGE_TIME", "PRESENT", "SHAPE"];
    const rows: unknown[][] = [];
    for (let k = 9; k >= 1; k--) rows.push([`a${k}`, "A", "あさひ", "船舶", end - k * D, 1, "POINT (139.7 35.3)"]);
    rows.push(["a0", "A", "あさひ", "船舶", end - H, 1, "POINT (140.7 35.3)"]);
    expect(unusualCount(null, { columns, rows }, end)).toBe(1);
    expect(unusualCount({ unusual: { ...newUnusual(), km: 200 } }, { columns, rows }, end)).toBe(0);
  });
});

describe("2 時期の変化", () => {
  it("期間: 今日までの N 日と、直前・4 週前・1 年前の同じ長さ", () => {
    const now = msAt(2026, 12, 20, 12);
    const p = periodsOf(7, "prev", undefined, now);
    expect(p.b).toEqual([msAt(2026, 12, 14), msAt(2026, 12, 21) - 1]);
    expect(p.a).toEqual([msAt(2026, 12, 7), msAt(2026, 12, 14) - 1]);
    expect(periodsOf(7, "4w", undefined, now).a).toEqual([msAt(2026, 11, 16), msAt(2026, 11, 23) - 1]);
    expect(periodsOf(7, "year", undefined, now).a).toEqual([msAt(2025, 12, 14), msAt(2025, 12, 21) - 1]);
    // 上の欄の期間
    const q = periodsOf(0, "prev", ["2026-12-01", "2026-12-10"], now);
    expect(q.b).toEqual([msAt(2026, 12, 1), msAt(2026, 12, 11) - 1]);
    expect(q.a).toEqual([msAt(2026, 11, 21), msAt(2026, 12, 1) - 1]);
  });

  it("増えた・消えた・動いた・確認なし・変わらない", () => {
    const spans = { a: [msAt(2026, 12, 1), msAt(2026, 12, 8) - 1] as [number, number], b: [msAt(2026, 12, 8), msAt(2026, 12, 15) - 1] as [number, number] };
    const t1 = msAt(2026, 12, 3);
    const t2 = msAt(2026, 12, 10);
    const list = [
      row(0, "あさひ", t1), row(1, "あさひ", t2), // 2 km 動いた
      row(2, "しらせ", t1), row(3, "しらせ", t2), // 同じ場所
      row(4, "かいおう", t2), // 増えた
      row(5, "やまと", t1), row(6, "やまと", t2, "消失"), // 消えた
      row(7, "むさし", t1), row(8, "むさし", t2, "不可"), // 確認なし
      row(9, "ふるい", msAt(2026, 11, 1)), // 期間の外
    ];
    const at: Record<number, [number, number]> = { 0: [139.7, 35.3], 1: [139.72, 35.3], 2: [139.7, 35.3], 3: [139.7, 35.3], 4: [139.7, 35.3], 5: [139.7, 35.3], 7: [139.7, 35.3] };
    const c = changesOf(list, (i) => at[i] ?? null, spans, 0.5);
    expect(c.items.map((x) => [x.name, x.what])).toEqual([["かいおう", "増えた"], ["やまと", "消えた"], ["あさひ", "動いた"], ["むさし", "確認なし"], ["しらせ", "変わらない"]]);
    expect(c.items[2].km).toBeCloseTo(1.8, 1);
    expect(c.counts).toEqual({ 増えた: 1, 消えた: 1, 動いた: 1, 確認なし: 1, 変わらない: 1 });
    expect(changesOf(list, (i) => at[i] ?? null, spans, 5).counts.動いた).toBe(0);
  });
});

describe("パネルの設定（保存して読み直す）", () => {
  it("分析の設定を読み直す（おかしな値は既定に）", () => {
    const o = obsSpecOf({
      trend: { by: "grid", unit: "week", all: true }, unusual: { days: 30, factor: 5, km: 2, gap: 7 }, change: { span: 14, back: "year", km: 1 },
      parts: { kind: "船舶 > 貨物船", part: "hatch", unit: "week", view: "trend" },
    });
    expect(o).toMatchObject({
      trend: { by: "grid", unit: "week", all: true }, unusual: { days: 30, factor: 5, km: 2, gap: 7 }, change: { span: 14, back: "year", km: 1 },
      parts: { kind: "船舶 > 貨物船", part: "hatch", unit: "week", view: "trend" },
    });
    const bad = obsSpecOf({ trend: { by: "x", unit: "year" }, unusual: { days: -1, factor: "a" }, change: { back: "?" }, parts: { view: "?" } });
    expect(bad).toMatchObject({ trend: { by: "activity", unit: "" }, unusual: { days: 90, factor: 3 }, change: { back: "prev" }, parts: { view: "now" } });
    const p = panelOf({ id: "p1", kind: "obsTrend", title: "活動の推移", data: "d", obs: { trend: { by: "place" } } }, 0);
    expect(p?.obs?.trend?.by).toBe("place");
  });
});
