// 表示の部品「対象物の流れ」（A8）: 観測記録のデータから個体・対象物の記録を撮像日時の順に（在・消失・不在・不可は
// MIKAGE の core/obs/flows.py と同じ決め方）、MIKAGE に頼む切り出しの問い（画像 ID・位置・記録の画素）、絵の広さ・印の位置。
import { beforeAll, describe, expect, it } from "vitest";
import { setZone } from "../../src/core/zone";
import {
  AUTO_SPAN, MOST_RECORDS, chipKey, chipQuery, flowColumns, flowOpts, flowOptsToSave, flowRecords, flowsOf, markOf, metres, spanOf, thingsOf,
  turnOf, whosOf, type FlowRecord,
} from "../../src/dash/views/obs-flow";
import { kmText } from "../../src/obs/distance";
import { VIEW_PARTS } from "../../src/dash/views";

beforeAll(() => setZone("jst"));

const COLS = ["OBS_ID", "MEMBER_ID", "OBJECT_ID", "OBJECT_NAME", "KIND", "IMAGE_TIME", "PRESENT", "UNSEEN_REASON", "ACTIVITY", "IMAGE_ID", "IMAGE_NAME",
  "SATELLITE", "SHAPE", "LENGTH_M", "WIDTH_M", "HEADING", "IMAGE_FILE", "PIXEL_X", "PIXEL_Y"];
type Rec = { id: string; object: string; name: string; day: string; present?: number; unseen?: string; activity?: string; lon?: number; lat?: number; member?: string;
  length?: number | null; file?: string; px?: number; py?: number };
const rowOf = (r: Rec): unknown[] => [
  r.id, r.member ?? null, r.object, r.name, "船舶 > 貨物船", `${r.day} 10:00:00`, r.unseen ? null : r.present ?? 1, r.unseen ?? null, r.activity ?? null,
  `IMG-${r.day}`, `IMG-${r.day}.tif`, "OPT-X1", `POINT (${r.lon ?? 139.7} ${r.lat ?? 35.3})`, r.length === undefined ? 120 : r.length, 20, 30,
  r.file ?? null, r.px ?? null, r.py ?? null,
];

const ROWS = [
  { id: "a0", object: "A", name: "あさひ", day: "2026-12-01", present: 0 },
  { id: "a1", object: "A", name: "あさひ", day: "2026-12-02", activity: "停泊" },
  { id: "a2", object: "A", name: "あさひ", day: "2026-12-03", unseen: "雲" },
  { id: "a3", object: "A", name: "あさひ", day: "2026-12-04", activity: "停泊", lon: 139.71 },
  { id: "a4", object: "A", name: "あさひ", day: "2026-12-05", present: 0 },
  { id: "a5", object: "A", name: "あさひ", day: "2026-12-06", present: 0 },
  { id: "b1", object: "B", name: "しらせ", day: "2026-12-07", activity: "航行", file: "scene/b.tif", px: 10.5, py: 20.5 },
].map(rowOf);

describe("流れ（個体・対象物ごとに撮像日時の順）", () => {
  const cols = flowColumns(COLS);
  const { list, records } = flowRecords(COLS, ROWS, cols);

  it("列の見当: 観測記録の列と、画像 ID・画像名・記録の画素", () => {
    expect(cols).toMatchObject({ record: "OBS_ID", imageId: "IMAGE_ID", imageName: "IMAGE_NAME", file: "IMAGE_FILE", px: "PIXEL_X", py: "PIXEL_Y", shape: "SHAPE", present: "PRESENT" });
    expect(flowColumns(["OBS_ID", "OBJECT_ID", "PRESENT", "経度", "緯度"])).toMatchObject({ lon: "経度", lat: "緯度", imageId: "", file: "" });
  });

  it("状態は MIKAGE と同じ（来る前の不在・消失・消失のあとの不在・不可）、動いた距離は在の記録どうし", () => {
    const [a] = flowsOf(list, records, ["A"]);
    expect(a.records.map((x) => `${x.id}:${x.state}`)).toEqual(["a0:不在", "a1:在", "a2:不可", "a3:在", "a4:消失", "a5:不在"]);
    expect(a.name).toBe("あさひ");
    expect(a.kind).toBe("船舶 > 貨物船");
    expect(a.cut).toBe(0);
    const moved = a.records.find((x) => x.id === "a3")!.moved!;
    expect(moved).toBeCloseTo(metres([139.7, 35.3], [139.71, 35.3]), 6);
    expect(moved).toBeGreaterThan(900);
    expect(a.records.find((x) => x.id === "a1")!.moved).toBeNull();
    expect(a.records[1]).toMatchObject({ image: "IMG-2026-12-02", imageName: "IMG-2026-12-02.tif", satellite: "OPT-X1", lon: 139.7, lat: 35.3, length: 120, width: 20, heading: 30 });
  });

  it("個体の一覧は最後の記録が新しい順、選んだ行の個体は新しい記録の個体から", () => {
    expect(thingsOf(list).map((t) => [t.who, t.count])).toEqual([["B", 1], ["A", 6]]);
    const a1 = list.find((x) => x.i === 1)!.i;
    const b1 = list.find((x) => x.i === 6)!.i;
    expect(whosOf(list, new Set([a1, b1]))).toEqual({ whos: ["B", "A"], more: 0 });
    expect(whosOf(list, new Set([a1, b1]), 1)).toEqual({ whos: ["B"], more: 1 });
  });

  it("多い流れは新しい方から MOST_RECORDS 件（省いた数も）", () => {
    const many = Array.from({ length: MOST_RECORDS + 5 }, (_, k) => rowOf({ id: `m${k}`, object: "M", name: "多い", day: `2026-${String(1 + Math.floor(k / 28)).padStart(2, "0")}-${String(1 + (k % 28)).padStart(2, "0")}` }));
    const f = flowRecords(COLS, many, cols);
    const [m] = flowsOf(f.list, f.records, ["M"]);
    expect(m.records.length).toBe(MOST_RECORDS);
    expect(m.cut).toBe(5);
    expect(m.records[0].id).toBe("m5");
  });
});

describe("切り出しの問いと見え方", () => {
  const cols = flowColumns(COLS);
  const { list, records } = flowRecords(COLS, ROWS, cols);
  const [a, b] = flowsOf(list, records, ["A", "B"]);

  it("見え方の既定と、書くのは既定と違うものだけ", () => {
    expect(flowOpts({})).toEqual({ span: "auto", size: 112, turn: false, marks: true, stretch: "image" });
    expect(flowOpts({ span: 500, size: 160, turn: true, marks: false, stretch: "chip" })).toEqual({ span: 500, size: 160, turn: true, marks: false, stretch: "chip" });
    expect(flowOpts({ span: 7, size: 3, stretch: "view" })).toEqual({ span: "auto", size: 112, turn: false, marks: true, stretch: "image" });
    expect(flowOptsToSave(flowOpts({}))).toEqual({});
    expect(flowOptsToSave({ span: 1000, size: 80, turn: true, marks: false, stretch: "chip" })).toEqual({ span: 1000, size: 80, turn: true, marks: false, stretch: "chip" });
  });

  it("広さ: 自動は流れのいちばん長い記録の 2.5 倍（60 m〜5 km）、長さがなければ 200 m", () => {
    expect(spanOf(a, flowOpts({}))).toBe(300);
    expect(spanOf(a, flowOpts({ span: 1000 }))).toBe(1000);
    const short = flowRecords(COLS, [rowOf({ id: "s", object: "S", name: "小", day: "2026-12-01", length: 5 })], cols);
    expect(spanOf(flowsOf(short.list, short.records, ["S"])[0], flowOpts({}))).toBe(AUTO_SPAN.least);
    const point = rowOf({ id: "n", object: "N", name: "点", day: "2026-12-01", length: null });
    point[COLS.indexOf("WIDTH_M")] = null;
    const none = flowRecords(COLS, [point], cols);
    expect(spanOf(flowsOf(none.list, none.records, ["N"])[0], flowOpts({}))).toBe(AUTO_SPAN.none);
  });

  it("問い: 画像 ID・位置・広さ・大きさ。記録のファイルと画素があれば添える。回すときは √2 倍を読む", () => {
    const q = chipQuery(a.records[1], 300, 224, false)!;
    expect(q).toEqual({ image: "IMG-2026-12-02", name: "IMG-2026-12-02.tif", lon: 139.7, lat: 35.3, span: 300, size: 224 });
    expect(chipQuery(b.records[0], 300, 112, false)).toMatchObject({ file: "scene/b.tif", px: 10.5, py: 20.5 });
    expect(chipQuery(a.records[1], 300, 112, true)).toMatchObject({ span: 424.3, size: 158 });
    // 明るさ: 画像全体（既定）は送らない、絵ごとは stretch=chip（絵の鍵も変わる）
    expect(chipQuery(a.records[1], 300, 112, false)!.stretch).toBeUndefined();
    const own = chipQuery(a.records[1], 300, 112, false, "chip")!;
    expect(own.stretch).toBe("chip");
    expect(chipKey(own)).not.toBe(chipKey(chipQuery(a.records[1], 300, 112, false)!));
    expect(chipQuery(a.records[1], 300, 1000, false)!.size).toBe(512);
    expect(chipKey(q)).toBe("image=IMG-2026-12-02&name=IMG-2026-12-02.tif&lon=139.7&lat=35.3&span=300&size=224");
    const nowhere: FlowRecord = { ...a.records[1], lon: null, lat: null };
    expect(chipQuery(nowhere, 300, 112, false)).toBeNull();
    expect(chipQuery({ ...a.records[1], image: "", imageName: "" }, 300, 112, false)).toBeNull();
  });

  it("印: 中心が記録、後端 → 前端（上が北、回すときは前端が上）。回す角度は向きの逆", () => {
    const x = { ...a.records[1], length: 100, heading: 90 };
    const m = markOf(x, 200, 100, false);
    expect(m).toEqual({ cx: 50, cy: 50, front: [75, 50], rear: [25, 50], width: 10 });
    expect(markOf(x, 200, 100, true)).toMatchObject({ front: [50, 25], rear: [50, 75] });
    expect(markOf({ ...x, heading: null }, 200, 100, false)).toMatchObject({ front: null, rear: null });
    expect(turnOf(x, flowOpts({ turn: true }))).toBe(-90);
    expect(turnOf(x, flowOpts({}))).toBe(0);
    expect(turnOf({ ...x, heading: null }, flowOpts({ turn: true }))).toBe(0);
  });

  it("距離の言葉（MIKAGE の流れの移動と同じ: 1 km からは km）", () => {
    expect(kmText(45.4)).toBe("45 m");
    expect(kmText(1234)).toBe("1.2 km");
    expect(kmText(12_345)).toBe("12 km");
  });
});

describe("部品の一覧", () => {
  it("観測記録と基礎情報の見出しに「対象物の流れ」（MIKAGE に聞く、対象は観測記録で一覧は自分で出す）", () => {
    const x = VIEW_PARTS.find((v) => v.id === "obs_flow")!;
    expect(x).toMatchObject({ label: "対象物の流れ", group: "obs", mikage: true });
    expect(x.target).toMatchObject({ kind: "TBL_OBSERVATION", scope: true, optional: true });
  });
});
