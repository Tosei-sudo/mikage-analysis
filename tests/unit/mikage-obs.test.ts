// ダッシュボードの MIKAGE の部品（表示）: 動静表・個体・分類のカード・地図の観測記録の印。在・消失・不在・不可の決め方は
// MIKAGE の core/obs/flows.py away_ids と同じ（docs/features/observations.md「消失と不在」）。
import { beforeAll, describe, expect, it } from "vitest";
import { msAt, setZone } from "../../src/core/zone";
import {
  activityOrder, buckets, cardsOf, endsOf, obsColumns, obsRows, obsSpecOf, outlineOf, presenceOf, presentColor, specsList, specsOf, stateWord, topClass,
} from "../../src/dash/obs";
import { layoutValue, newLayout, parseLayout } from "../../src/dash/model";
import { autoLayer, drawAs } from "../../src/map/spec";
import { build } from "../../src/map/build";
import type { ObsMark } from "../../src/map/obs-marks";

beforeAll(() => setZone("jst"));

const COLS = ["OBS_ID", "MEMBER_ID", "OBJECT_ID", "OBJECT_NAME", "KIND", "IMAGE_TIME", "PRESENT", "UNSEEN_REASON", "ACTIVITY", "DELETED_AT", "SHAPE", "LENGTH_M", "WIDTH_M", "HEADING"];
type Rec = { id: string; member?: string; object: string; name: string; kind?: string; day: string; present?: number | null; unseen?: string; activity?: string; deleted?: string; hour?: string };
const rowOf = (r: Rec): unknown[] => [
  r.id, r.member ?? null, r.object, r.name, r.kind ?? "船舶 > 貨物船", `${r.day} ${r.hour ?? "10:00:00"}`, r.unseen ? null : r.present ?? 1, r.unseen ?? null, r.activity ?? null,
  r.deleted ?? null, "POINT (139.7 35.3)", 100, 20, 90,
];

describe("在・消失・不在・不可（MIKAGE と同じ決め方）", () => {
  it("列の見当（大文字・小文字を区別しない、決めた列が先）", () => {
    const c = obsColumns(["obs_id", "Member_Id", "OBJECT_ID", "モノの名前", "種別", "撮像日時", "在不在", "不可の理由", "活動"]);
    expect(c).toMatchObject({ member: "Member_Id", object: "OBJECT_ID", name: "モノの名前", kind: "種別", time: "撮像日時", present: "在不在", unseen: "不可の理由", activity: "活動", deleted: "" });
    expect(obsColumns(COLS, { name: "OBS_ID", kind: "" })).toMatchObject({ name: "OBS_ID", kind: "", present: "PRESENT" });
    // ない列を決めていたら見当に戻る
    expect(obsColumns(COLS, { name: "なし" }).name).toBe("OBJECT_NAME");
  });

  it("見えたあとの最初の「いない」だけが消失、ほかは不在。不可は飛ばす。削除した記録は数えない", () => {
    const rows = [
      { id: "a0", object: "A", name: "あさひ", day: "2026-12-01", present: 0 }, // まだ来ていない → 不在
      { id: "a1", object: "A", name: "あさひ", day: "2026-12-02", activity: "停泊" },
      { id: "a2", object: "A", name: "あさひ", day: "2026-12-03", unseen: "雲" },
      { id: "a3", object: "A", name: "あさひ", day: "2026-12-04", present: 0 }, // 不可をはさんでも直前は「いる」→ 消失
      { id: "a4", object: "A", name: "あさひ", day: "2026-12-05", present: 0 }, // いないまま → 不在
      { id: "a5", object: "A", name: "あさひ", day: "2026-12-06", activity: "航行" },
      { id: "ax", object: "A", name: "あさひ", day: "2026-12-07", present: 0, deleted: "2026-12-08 00:00:00" },
    ].map(rowOf);
    const list = obsRows(COLS, rows, obsColumns(COLS));
    expect(list.map((o) => `${rows[o.i][0]}:${o.state}`)).toEqual(["a0:不在", "a1:在", "a2:不可", "a3:消失", "a4:不在", "a5:在"]);
    expect(list.map(stateWord)).toEqual(["不在", "停泊", "不可", "消失", "不在", "航行"]);
  });

  it("あとから間の画像を登録すると、消失がそちらに移る（記録はそのまま）", () => {
    const base = [
      { id: "b1", object: "B", name: "しらせ", day: "2026-12-01" },
      { id: "b3", object: "B", name: "しらせ", day: "2026-12-03", present: 0 },
    ];
    const before = obsRows(COLS, base.map(rowOf), obsColumns(COLS));
    expect(before.map((o) => o.state)).toEqual(["在", "消失"]);
    const after = obsRows(COLS, [...base, { id: "b2", object: "B", name: "しらせ", day: "2026-12-02", present: 0 }].map(rowOf), obsColumns(COLS));
    expect(Object.fromEntries(after.map((o) => [o.i, o.state]))).toEqual({ 0: "在", 1: "不在", 2: "消失" });
  });

  it("個体 ID のある記録は個体でまとめ、名前は分類の既知の個体の名前。消失はモノごと", () => {
    const rows = [
      { id: "c1", member: "M-1", object: "T-1", name: "貨物船-1", day: "2026-12-01" },
      { id: "c2", member: "M-1", object: "T-9", name: "貨物船-9", day: "2026-12-02", present: 0 }, // 別のモノの最初の「いない」→ 不在
    ].map(rowOf);
    const list = obsRows(COLS, rows, obsColumns(COLS), new Map([["M-1", "あさひ丸"]]));
    expect(list.map((o) => [o.who, o.thing, o.name, o.state])).toEqual([["M-1", "T-1", "あさひ丸", "在"], ["M-1", "T-9", "あさひ丸", "不在"]]);
  });
});

describe("動静表", () => {
  const rows = [
    { id: "1", object: "A", name: "あさひ", day: "2026-12-01", activity: "停泊" },
    { id: "2", object: "A", name: "あさひ", day: "2026-12-02", unseen: "雲" },
    { id: "3", object: "A", name: "あさひ", day: "2026-12-03", activity: "停泊", hour: "08:00:00" },
    { id: "4", object: "A", name: "あさひ", day: "2026-12-03", present: 0, hour: "15:00:00" },
    { id: "5", object: "B", name: "いぶき", kind: "航空機 > 哨戒機", day: "2026-12-02", activity: "航行" },
    { id: "6", object: "C", name: "うみかぜ", day: "2026-11-20", activity: "停泊" }, // 期間の前だけ
  ].map(rowOf);
  const list = obsRows(COLS, rows, obsColumns(COLS));
  const now = msAt(2026, 12, 3, 12);

  it("行は個体（分類でまとめる）、列は日。ますは最後の記録（不可は不可しかないとき）", () => {
    const order = (k: string) => (k.startsWith("航空機") ? 0 : 1);
    const b = presenceOf(list, { unit: "day", range: ["2026-12-01", "2026-12-03"], now, kindOrder: order });
    expect(b.buckets.map((x) => [x.label, x.head, x.today])).toEqual([["1", "2026-12", false], ["2", "", false], ["3", "", true]]);
    expect(b.groups.map((g) => [g.kind, g.rows.map((r) => r.name)])).toEqual([["航空機 > 哨戒機", ["いぶき"]], ["船舶 > 貨物船", ["あさひ"]]]);
    const a = b.groups[1].rows[0];
    expect(a.cells.map((c) => c && [c.state, c.activity, c.rows.length])).toEqual([["在", "停泊", 1], ["不可", "", 1], ["消失", "", 2]]);
    expect(a.cells[2]!.lines).toEqual(["2026-12-03 08:00  停泊", "2026-12-03 15:00  消失"]);
    expect(b.activities).toEqual(["停泊", "航行"]);
  });

  it("週は月曜から、月は 1 日から。多すぎるますは新しい方から", () => {
    const w = buckets(msAt(2026, 12, 3), msAt(2026, 12, 16), "week").list;
    expect(w.map((x) => [x.label, x.title])).toEqual([["11/30", "2026-11-30 の週"], ["12/7", "2026-12-07 の週"], ["12/14", "2026-12-14 の週"]]);
    const m = buckets(msAt(2026, 11, 15), msAt(2027, 1, 2), "month").list;
    expect(m.map((x) => [x.label, x.head])).toEqual([["11", "2026"], ["12", ""], ["1", "2027"]]);
    const cut = buckets(msAt(2026, 1, 1), msAt(2026, 12, 31), "day", Date.now(), 10);
    expect([cut.list.length, cut.cut, cut.list[0].label, cut.list[0].head]).toEqual([10, 355, "22", "2026-12"]);
  });

  it("期間なしは記録の最初から最後まで。行の上限を超えたら最後の記録が古い個体を省く", () => {
    const b = presenceOf(list, { unit: "day", now, maxRows: 2 });
    expect(b.buckets[0].title).toBe("2026-11-20");
    expect(b.buckets.length).toBe(14);
    expect(b.cutRows).toBe(1);
    expect(b.groups.flatMap((g) => g.rows.map((r) => r.name)).sort()).toEqual(["あさひ", "いぶき"]);
  });
});

describe("活動の色", () => {
  it("並びは活動の名前だけで決まる（出てきた順・件数の順によらず同じ色）", () => {
    const a = activityOrder(["停泊", "航行", "", "荷役", "停泊"]);
    const b = activityOrder(["荷役", "停泊", "航行"]);
    expect(a).toEqual(b);
    expect(a.length).toBe(3);
    expect(new Set(a.map((x) => presentColor(x, a))).size).toBe(3);
  });

  it("まだ並びにない活動は後ろに足す（並びにある活動の色は変わらない）。活動なしは 1 色目", () => {
    const board = activityOrder(["停泊", "航行"]);
    const more = activityOrder(board, ["あ", "停泊", "ん"]);
    expect(more).toEqual([...board, "あ", "ん"]);
    for (const x of board) expect(presentColor(x, more)).toBe(presentColor(x, board));
    expect(presentColor("", board)).toBe(presentColor(board[0], board));
  });
});

describe("個体・分類のカード", () => {
  const rows = [
    { id: "1", member: "M-1", object: "T-1", name: "x", day: "2026-12-01", activity: "停泊" },
    { id: "2", member: "M-1", object: "T-1", name: "x", day: "2026-12-05", activity: "航行" },
    { id: "3", member: "M-1", object: "T-1", name: "x", day: "2026-12-06", present: 0 },
    { id: "4", object: "T-2", name: "貨物船-2", day: "2026-12-04", activity: "停泊" },
    { id: "5", object: "T-3", name: "哨戒機-3", kind: "航空機 > 哨戒機", day: "2026-12-07", unseen: "雲" },
  ].map(rowOf);
  const list = obsRows(COLS, rows, obsColumns(COLS), new Map([["M-1", "あさひ丸"]]));

  it("個体ごと: 最後の確認（在）・最後の記録・活動・推移。最後の確認が新しい順", () => {
    const { cards } = cardsOf(list, "member", { range: ["2026-12-01", "2026-12-07"], now: msAt(2026, 12, 7, 12), members: new Map([["M-1", "あさひ丸"]]) });
    expect(cards.map((c) => [c.title, c.sub, c.member, c.records])).toEqual([
      ["あさひ丸", "船舶 > 貨物船", "M-1", 3], ["貨物船-2", "船舶 > 貨物船", "", 1], ["哨戒機-3", "航空機 > 哨戒機", "", 0],
    ]);
    const a = cards[0];
    expect([a.lastSeen?.row, a.last?.state, a.activities]).toEqual([1, "消失", [["停泊", 1], ["航行", 1]]]);
    expect([a.trend.unit, a.trend.counts]).toEqual(["day", [1, 0, 0, 0, 1, 0, 0]]);
    expect(cards[2].lastSeen).toBeNull();
  });

  it("分類ごと: 個体の数と記録の数、題は分類の名前・上は上の分類", () => {
    const { cards } = cardsOf(list, "kind", { range: ["2026-12-01", "2026-12-07"], now: msAt(2026, 12, 7, 12) });
    expect(cards.map((c) => [c.title, c.sub, c.members, c.records])).toEqual([["貨物船", "船舶", 2, 4], ["哨戒機", "航空機", 1, 0]]);
  });

  it("諸元: 全長が先、個体の値が分類の値より先（深い分類が先）", () => {
    expect(specsList({ specs: { 番号: "184" }, length: null }, [{ specs: { 全長: "約 248 m", 排水量: "19500 t" }, length: 248 }, { specs: { 排水量: "?", 用途: "護衛" }, length: null }]))
      .toEqual([["全長", "248 m"], ["番号", "184"], ["排水量", "19500 t"], ["用途", "護衛"]]);
    expect(specsOf('{"排水量": 19500, "装備": ["A", "B"], "空": ""}')).toEqual({ 排水量: "19500", 装備: "A、B" });
    expect(specsOf("壊れた")).toEqual({});
  });
});

describe("地図の観測記録の印", () => {
  it("前端・後端は記録の位置を中心に長さの半分ずつ、外形は幅も", () => {
    const [front, rear] = endsOf(139.7, 35.3, 200, 0)!;
    expect(front[0]).toBeCloseTo(139.7, 6);
    expect((front[1] - 35.3) * 111195).toBeCloseTo(100, 0);
    expect((35.3 - rear[1]) * 111195).toBeCloseTo(100, 0);
    expect(endsOf(139.7, 35.3, null, 90)).toBeNull();
    const box = outlineOf(139.7, 35.3, 200, 40, 90)!;
    expect(box.length).toBe(4);
    // 東向き: 後端の左は西・北
    expect(box[0][0]).toBeLessThan(139.7);
    expect(box[0][1]).toBeGreaterThan(35.3);
  });

  it("観測記録の列があれば自動で観測記録の印。印は状態・名札・向きを持ち、凡例に消失・不在・不可", () => {
    const rows = [
      { id: "1", object: "A", name: "あさひ", day: "2026-12-01", activity: "停泊" },
      { id: "2", object: "A", name: "あさひ", day: "2026-12-02", present: 0 },
      { id: "3", object: "B", name: "いぶき", kind: "航空機 > 哨戒機", day: "2026-12-02", unseen: "雲" },
    ].map(rowOf);
    const spec = autoLayer("観測", COLS, rows);
    expect(typeof spec !== "string" && spec.draw).toBe("obs");
    if (typeof spec === "string") return;
    const built = build(spec, { columns: COLS, rows, at: 0, text: "" });
    const marks = built.features.map((f) => f.get("obs") as ObsMark);
    expect(marks.map((m) => [m.state, m.label, Boolean(m.ends), Boolean(m.outline)])).toEqual([
      ["在", "貨物船(あさひ)・停泊", true, true], ["消失", "貨物船(あさひ)（消失）", true, false], ["不可", "哨戒機(いぶき)（不可）", false, false],
    ]);
    // 「名前と活動」を選んだ層
    const plain = build({ ...spec, tag: "name" }, { columns: COLS, rows, at: 0, text: "" });
    expect(plain.features.map((f) => (f.get("obs") as ObsMark).label)).toEqual(["あさひ・停泊", "あさひ（消失）", "いぶき（不可）"]);
    expect(built.features.map((f) => f.get("c"))).toEqual(["船舶", "船舶", "航空機"]);
    expect(built.scale.legend.map((x) => x[1])).toEqual(["船舶", "航空機", "◇ 消失・不在", "? 不可"]);
    expect(built.scale.color("航空機")).toBe("#e11d48");
    expect(topClass("船舶 > 貨物船")).toBe("船舶");
    expect(drawAs("obs", undefined, "x", ["SHAPE", "NAME"], [["POINT (1 2)", "a"]])).toContain("観測記録の列なし");
  });
});

describe("残す形", () => {
  it("動静表・カードの列と見せ方、地図の観測記録の印を読み書きする", () => {
    const panel = (kind: "presence" | "card", obs: unknown): Record<string, unknown> => ({ id: kind, kind, title: kind, x: 0, y: 0, w: 6, h: 5, lang: "sql", text: "SELECT * FROM 観測", data: "観測", obs });
    const v = {
      ...layoutValue({ ...newLayout(), data: [{ name: "観測", lang: "sql", text: "SELECT 1", key: "OBS_ID" }] }),
      panels: [
        panel("presence", { unit: "week", member: "", kind: "KIND", bogus: 1 }),
        panel("card", { by: "kind", unit: "year" }),
        { id: "m", kind: "map", title: "地図", x: 0, y: 0, w: 6, h: 5, lang: "sql", text: "SELECT * FROM 観測", data: "観測",
          map: [{ name: "観測", draw: "obs", place: { kind: "wkt", col: "SHAPE" }, obs: { name: "OBS_ID", nope: 1 } }] },
      ],
    };
    const l = parseLayout(JSON.parse(JSON.stringify(v)));
    expect(l.panels[0].obs).toEqual({ unit: "week", member: "", kind: "KIND" });
    expect(l.panels[1].obs).toEqual({ by: "kind" });
    expect(l.panels[2].map[0].draw).toBe("obs");
    expect(l.panels[2].map[0].obs).toEqual({ name: "OBS_ID" });
    expect(obsSpecOf(null)).toEqual({});
  });
});
