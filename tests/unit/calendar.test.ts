// ダッシュボードのパネル「カレンダー」（2026-12-19）: 予定の作り方・列の見当・期間・MIKAGE の表から足すレイヤー・保存の形。
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setZone } from "../../src/core/zone";
import {
  type CalCols, CAL_PRESETS, calendarOf, calItems, colsFor, dateColumns, fillTitle, guessCols, inRange, newCalCols, newCalendar,
  periodOfView, presetOf, presetText, rowLines, viewName, viewOf, wallNow, wallOf, weekTitle,
} from "../../src/dash/calendar";
import { layoutValue, newLayout, parseLayout, withLayers, type Panel } from "../../src/dash/model";
import { Resolver } from "../../src/dash/templates";
import { pickShown } from "../../src/dash/words";

beforeAll(() => setZone("jst"));
afterAll(() => setZone("jst"));

const cols = (patch: Partial<CalCols> = {}): CalCols => ({ ...newCalCols(), ...patch });
const utc = (t: string) => Date.parse(`${t}Z`);

describe("日時（壁の時刻）", () => {
  it("表の文字はそのままの年月日・時刻（表示が日本時間でも UTC でも）", () => {
    for (const z of ["jst", "utc"] as const) {
      setZone(z);
      expect(wallOf("2026-12-20 09:30:00")).toEqual({ at: utc("2026-12-20T09:30:00"), dateOnly: false });
      expect(wallOf("2026-12-20")).toEqual({ at: utc("2026-12-20T00:00:00"), dateOnly: true });
    }
    setZone("jst");
    // Esri の日時（ミリ秒）は表示の時刻へ
    expect(wallOf(utc("2026-12-20T00:00:00"))?.at).toBe(utc("2026-12-20T09:00:00"));
    expect(wallOf("あした")).toBeNull();
    expect(wallOf(42)).toBeNull();
    expect(wallNow(utc("2026-12-20T00:00:00")).toISOString()).toBe("2026-12-20T09:00:00.000Z");
  });

  it("見ている期間 → 上の欄の期間（終わりの日を含む）・週の見出し", () => {
    expect(periodOfView(new Date("2026-12-01T00:00:00Z"), new Date("2027-01-01T00:00:00Z"))).toBe("2026-12-01~2026-12-31");
    expect(periodOfView(new Date("2026-12-20T00:00:00Z"), new Date("2026-12-21T00:00:00Z"))).toBe("2026-12-20~2026-12-20");
    expect(weekTitle(new Date("2026-12-20T00:00:00Z"), new Date("2026-12-27T00:00:00Z"))).toBe("2026年12月20日〜26日");
    expect(weekTitle(new Date("2026-11-29T00:00:00Z"), new Date("2026-12-06T00:00:00Z"))).toBe("2026年11月29日〜12月5日");
    expect(weekTitle(new Date("2026-12-27T00:00:00Z"), new Date("2027-01-03T00:00:00Z"))).toBe("2026年12月27日〜2027年1月2日");
  });

  it("見え方の名前", () => {
    expect(["month", "week", "day"].map((v) => viewName(v as "month"))).toEqual(["dayGridMonth", "timeGridWeek", "timeGridDay"]);
    expect(viewOf("timeGridWeek")).toBe("week");
    expect(viewOf(undefined)).toBe("month");
  });
});

describe("列の見当", () => {
  const columns = ["OBJECTID", "EVENT_ID", "EVENT_NAME", "EVENT_KIND", "START_AT", "END_AT", "CREATED_DATE"];
  const rows = [[1, "E-1", "台風", "気象", "2026-12-20 06:00:00", "2026-12-22 18:00:00", "2026-12-01 10:00:00"]];
  it("日時の列・始まり・終わり・題（記録を作った日時は使わない、ID は題にしない）", () => {
    expect(dateColumns(columns, rows)).toEqual(["START_AT", "END_AT", "CREATED_DATE"]);
    expect(guessCols(columns, rows)).toEqual({ start: "START_AT", end: "END_AT", title: "EVENT_NAME" });
    expect(guessCols(["SAT_NAME", "PASS_TIME"], [["OPT-X1", "2026-12-21 10:25:00"]])).toEqual({ start: "PASS_TIME", end: "", title: "SAT_NAME" });
    expect(guessCols(["N"], [[3]]).start).toBe("");
  });
  it("決めた列が結果にないときは見当、終わり「なし」・決めた題の書き方", () => {
    expect(colsFor(cols(), columns, rows)).toEqual({ start: "START_AT", end: "END_AT", title: "{EVENT_NAME}" });
    expect(colsFor(cols({ start: "NOPE", end: "-", title: "EVENT_KIND" }), columns, rows)).toEqual({ start: "START_AT", end: "", title: "{EVENT_KIND}" });
    // 終わりに決めた列が結果になければ、見当の列も使わない（時点の予定）
    expect(colsFor(cols({ end: "GONE" }), columns, rows).end).toBe("");
    expect(colsFor(cols({ title: "{EVENT_KIND}: {EVENT_NAME}" }), columns, rows).title).toBe("{EVENT_KIND}: {EVENT_NAME}");
    expect(colsFor(cols({ title: "当番" }), columns, rows).title).toBe("当番");
  });
  it("題の差し込み・記録の中身", () => {
    expect(fillTitle("{EVENT_KIND}: {EVENT_NAME} {NOPE}", columns, rows[0])).toBe("気象: 台風 {NOPE}");
    expect(rowLines(["A", "SHAPE", "B", "C"], ["x", "{}", "", 3])).toEqual(["A: x", "C: 3"]);
    expect(rowLines(["A", "B", "C"], [1, 2, 3], 2)).toEqual(["A: 1", "B: 2", "ほか 1 列"]);
  });
});

describe("予定", () => {
  const columns = ["NAME", "S", "E", "KIND"];
  const make = (rows: unknown[][], c: Partial<CalCols> = {}) => calItems(columns, rows, cols({ start: "S", end: "E", title: "{NAME}", ...c }), "#123456");
  it("時点・時刻つき・終日の帯（1 日以上は帯、0 時の終わりはその日を含めない）", () => {
    const { items, skipped } = make([
      ["点", "2026-12-21 10:25:00", null, "a"],
      ["短い", "2026-12-21 10:00:00", "2026-12-21 13:00:00", "a"],
      ["長い", "2026-12-22 06:00:00", "2026-12-24 18:00:00", "b"],
      ["0 時まで", "2026-12-20 12:00:00", "2026-12-23 00:00:00", "b"],
      ["日付どうし", "2026-12-14 00:00:00", "2026-12-18 00:00:00", "b"],
      ["日付だけ", "2026-12-25", null, "b"],
      ["逆さま", "2026-12-21 10:00:00", "2026-12-20 10:00:00", "b"],
      ["読めない", "いつか", null, "b"],
    ]);
    expect(skipped).toBe(1);
    expect(items.map((x) => [x.title, x.start, x.end ?? "", x.allDay])).toEqual([
      ["点", "2026-12-21T10:25:00", "", false],
      ["短い", "2026-12-21T10:00:00", "2026-12-21T13:00:00", false],
      ["長い", "2026-12-22", "2026-12-25", true],
      ["0 時まで", "2026-12-20", "2026-12-23", true],
      ["日付どうし", "2026-12-14", "2026-12-19", true],
      ["日付だけ", "2026-12-25", "2026-12-26", true],
      ["逆さま", "2026-12-21T10:00:00", "", false],
    ]);
    expect(items.every((x) => x.color === "#123456")).toBe(true);
  });
  it("色分け（値の出た順の色と凡例）・題がなければレイヤーの名前", () => {
    const { items, legend } = calItems(columns, [["", "2026-12-21 10:00:00", null, "a"], ["x", "2026-12-21 11:00:00", null, null]], cols({ start: "S", title: "{NAME}", by: "KIND" }), "#000", "撮像予定");
    expect(items.map((x) => [x.title, x.group])).toEqual([["撮像予定", "a"], ["x", "（なし）"]]);
    expect(legend.map(([v]) => v)).toEqual(["a", "（なし）"]);
    expect(new Set(items.map((x) => x.color)).size).toBe(2);
  });
  it("始まりの列がなければ全部飛ばす・見ている範囲にかかる予定", () => {
    expect(calItems(["N"], [[1], [2]], cols(), "#000")).toMatchObject({ items: [], skipped: 2, start: "" });
    const { items } = make([["a", "2026-12-01 10:00:00", "2026-12-31 10:00:00"], ["b", "2026-11-01 10:00:00", null], ["c", "2026-12-20 10:00:00", null]]);
    expect(inRange(items, utc("2026-12-20T00:00:00"), utc("2026-12-27T00:00:00")).map((x) => x.title)).toEqual(["a", "c"]);
  });
});

describe("MIKAGE の表から足すレイヤー", () => {
  const all = new Resolver(CAL_PRESETS.map((p) => ({ name: p.table, kind: p.table, roles: {}, columns: [] })));
  it("列の名前は設定ファイルの名前（なければ既定）", () => {
    const ev = presetOf("event", new Resolver([{ name: "TBL_EVENT", kind: "TBL_EVENT", roles: { start: "BEGIN_AT" }, columns: [] }]))!;
    expect(ev.data).toMatchObject({ name: "イベント", text: "SELECT * FROM TBL_EVENT", key: "EVENT_ID", time: "BEGIN_AT" });
    expect(ev.cols).toMatchObject({ start: "BEGIN_AT", end: "END_AT", title: "{EVENT_NAME}", by: "EVENT_KIND" });
    expect(presetOf("event", new Resolver([]))).toBeNull();
    // 消した日時の役割がない表は絞らない（列を聞く前でも）
    expect(presetOf("request", all)!.data.text).toBe("SELECT * FROM TBL_IMAGING_REQUEST");
    expect(presetOf("nope", all)).toBeNull();
  });
  it("撮像予定は時点・衛星で色分け、衛星の障害は復旧・見込み・今まで", () => {
    const shot = presetOf("shot", all)!;
    expect(shot.cols).toMatchObject({ start: "PASS_TIME", end: "-", by: "SATELLITE" });
    expect(shot.cols.title).toContain("{SATELLITE}");
    const out = presetOf("outage", all)!;
    expect(out.cols.end).toBe("障害の終わり");
    expect(presetText(out, "衛星の障害")).toBe(`SELECT *, COALESCE("RECOVERED_AT", "EXPECTED_END", NOW()) AS "障害の終わり" FROM "衛星の障害"`);
  });
  it("画像・観測記録は日ごとの数（消した記録は数えない）", () => {
    const img = presetOf("images", all)!;
    expect(img.data.name).toBe("画像");
    expect(presetText(img, "画像")).toBe(`SELECT substr("ACQUIRED_AT", 1, 10) AS "ACQUIRED_AT", COUNT(*) AS "枚数" FROM "画像" WHERE "ACQUIRED_AT" IS NOT NULL GROUP BY 1`);
    const obs = presetOf("obs", all)!;
    expect(obs.data.text).toMatch(/WHERE "DELETED_AT" IS NULL$/);
    expect(obs.cols.title).toBe("観測記録 {件数} 件");
  });
  it("どの表もレイヤーにできる（始まりの列あり）", () => {
    for (const p of CAL_PRESETS) {
      const m = presetOf(p.id, all);
      expect(m, p.id).not.toBeNull();
      expect(m!.cols.start, p.id).not.toBe("");
      expect(m!.data.name, p.id).not.toMatch(/（/);
    }
  });
});

describe("保存の形", () => {
  const panel = {
    id: "c", kind: "calendar", title: "予定", x: 0, y: 0, w: 8, h: 8, lang: "sql", text: "", data: "イベント", link: "highlight",
    calendar: { start: "START_AT", end: "-", title: "{EVENT_NAME}", color: "#e11d48", by: "EVENT_KIND", name: "イベント", view: "week", weekStart: 1, drive: true, hidden: false },
    layers: [
      { id: "l1", title: "撮像予定", data: "撮像予定", text: "", link: "highlight", map: [], cal: { start: "PASS_TIME", end: "-", title: "{SATELLITE}", color: "not a color", by: "" } },
      { id: "l2", title: "衛星の障害", data: "衛星の障害", text: "SELECT 1", hidden: true, map: [], cal: {} },
    ],
  };
  const data = [{ name: "イベント", text: "SELECT 1" }, { name: "撮像予定", text: "SELECT 1" }, { name: "衛星の障害", text: "SELECT 1" }];
  it("カレンダーとレイヤーの列を読み書きできる（変な値は既定に）", () => {
    const problems: string[] = [];
    const l = parseLayout({ format: "mikage-dashboard", version: 1, panels: [panel], data }, problems);
    expect(problems).toEqual([]);
    const p = l.panels[0];
    expect(p.calendar).toEqual({ start: "START_AT", end: "-", title: "{EVENT_NAME}", color: "#e11d48", by: "EVENT_KIND", name: "イベント", view: "week", weekStart: 1, drive: true });
    expect(p.layers?.map((x) => x.cal)).toEqual([
      { start: "PASS_TIME", end: "-", title: "{SATELLITE}", color: "", by: "" },
      newCalCols(),
    ]);
    expect(p.layers?.[1].hidden).toBe(true);
    const again = parseLayout(JSON.parse(JSON.stringify(layoutValue({ ...newLayout(), panels: l.panels, data: l.data }))), []);
    expect(again.panels[0]).toEqual(p);
    expect(calendarOf({ view: "year", weekStart: 3 })).toEqual(newCalendar());
  });
  it("重ねるレイヤーはカレンダーの仮のパネルに（連動・期間の外）", () => {
    const l = parseLayout({ format: "mikage-dashboard", version: 1, panels: [panel], data }, []);
    const ps: Panel[] = withLayers(l.panels);
    expect(ps.map((x) => [x.id, x.kind])).toEqual([["c", "calendar"], ["c~l1", "calendar"], ["c~l2", "calendar"]]);
  });
});

describe("言葉から", () => {
  it("「カレンダー」「予定表」は日時の列があればカレンダー", () => {
    expect(pickShown("今月の予定をカレンダーで", ["NAME", "START_AT"], [["台風", "2026-12-20 06:00:00"]]).kind).toBe("calendar");
    const none = pickShown("予定表", ["NAME", "N"], [["a", 1]]);
    expect(none.kind).not.toBe("calendar");
    expect(none.problem).not.toBe("");
    // 「カレンダーヒート」は今までどおりヒートマップ
    expect(pickShown("曜日と時間のカレンダーヒート", ["d", "h", "n"], [["月", 1, 3]]).kind).not.toBe("calendar");
  });
});
