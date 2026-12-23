// 増減の要因（src/dash/factors.ts）: 分ける列の選び方・内訳の変わり方・撮像の影響・滝グラフ・文。
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import { setZone } from "../../src/core/zone";
import { setSqlite } from "../../src/sql/engine";
import { DataStore } from "../../src/dash/data";
import {
  type FactorColumn, type FactorInput, type FactorResult, type FactorValue, binHow, binSpan, bridge, dimId, dimOf, explain, factorOpts, factorOptsOut, fixedCond, sentence, shiftOfShares, skipped,
  spansOf, weekdaysOf,
} from "../../src/dash/factors";

beforeAll(async () => { setSqlite(await sqlite3InitModule()); });
beforeEach(() => setZone("jst"));

const NOW = Date.parse("2026-12-21T03:00:00Z");
const PLACES = ["千葉港", "東京港", "羽田", "横須賀", "木更津"];
// 設計の画面と同じ数（地名 × 分類。前 164 件 → 今 221 件）
const AFTER: Record<string, number[]> = { "船舶 > 貨物船": [18, 20, 0, 8, 4], "船舶 > コンテナ船": [34, 24, 0, 0, 0], "船舶 > 支援船": [4, 6, 0, 24, 7], "航空機 > 旅客機": [0, 0, 32, 0, 0], "航空機 > 輸送機": [0, 0, 7, 3, 8], "車両 > トラック": [12, 10, 0, 0, 0] };
const BEFORE: Record<string, number[]> = { "船舶 > 貨物船": [13, 17, 0, 6, 5], "船舶 > コンテナ船": [9, 21, 0, 0, 0], "船舶 > 支援船": [3, 5, 0, 20, 7], "航空機 > 旅客機": [0, 0, 29, 0, 0], "航空機 > 輸送機": [0, 0, 6, 2, 9], "車両 > トラック": [5, 7, 0, 0, 0] };

const COLUMNS = ["OBS_ID", "IMAGE_ID", "IMAGE_NAME", "撮像日時", "地名", "地名ID", "KIND", "記録者", "備考", "長さ", "在不在"];
/** 記録（今: 56 枚・11-22〜12-21、前: 48 枚・10-23〜11-21）。 */
function records(): SqlValue[][] {
  const out: SqlValue[][] = [];
  const put = (table: Record<string, number[]>, images: number, tag: string, first: string) => {
    let n = 0;
    for (const [kind, by] of Object.entries(table)) {
      by.forEach((count, i) => {
        for (let k = 0; k < count; k++, n++) {
          const img = n % images;
          const day = new Date(Date.parse(`${first}T00:00:00Z`) + (img % 30) * 86400000).toISOString().slice(0, 10);
          out.push([`${tag}${n}`, `${tag}-${img}`, `${tag}-${img}.ntf`, `${day} 10:${String(img).padStart(2, "0")}:00`, PLACES[i], `P${i}`, kind, `u${n % 3}`, `メモ ${n}`, 100 + (n % 7) + 0.5, 1]);
        }
      });
    }
  };
  put(AFTER, 56, "N", "2026-11-22");
  put(BEFORE, 48, "B", "2026-10-23");
  return out;
}

function world(rows = records(), columns = COLUMNS) {
  const store = new DataStore();
  store.load("観測記録", { columns, rows, cut: false }, "撮像日時");
  const input = (more: Partial<FactorInput> = {}): FactorInput => ({
    data: "観測記録", raw: store.table("観測記録"), columns: store.columns("観測記録"), kinds: store.kinds("観測記録"), key: "OBS_ID", time: "撮像日時", measure: "count", of: "", fixed: [], column: "", place: "",
    today: "2026-12-21", ...spansOf({ span: "30d", how: "prev" }, "", NOW)!, ...more,
  });
  const go = (more: Partial<FactorInput> = {}, conds: string[] = []) => explain((sql) => store.run(sql, {}, () => conds), input(more));
  return { store, input, go };
}
const words = (label = "地名") => ({ name: "観測記録", fmt: (v: number) => `${v} 件`, value: (v: SqlValue) => (v === null ? "（空）" : String(v)), label });
const say = (r: FactorResult, label?: string) => sentence(r, words(label)).map((x) => (x.bold ? `*${x.text}*` : x.text)).join("");

describe("計算", () => {
  it("件数の差を値ごとに分け、内訳がいちばん変わった列を先に", () => {
    const r = world().go();
    expect([r.before, r.now, r.diff, r.chance]).toEqual([164, 221, 57, false]);
    const by = (id: string) => r.columns.find((c) => c.id === id);
    expect(by("地名")!.values[0]).toEqual({ value: "千葉港", before: 30, now: 68, diff: 38, chance: false });
    // 揺れの範囲は薄い色（10 < 2√110）
    expect(by("地名")!.values.slice(1).map((v) => [v.value, v.diff, v.chance])).toEqual([["東京港", 10, true], ["横須賀", 7, true], ["羽田", 4, true], ["木更津", -2, true]]);
    expect(r.shown!.score).toBeGreaterThan(0.1);
    expect(["KIND", "地名"]).toContain(r.shown!.id);
    // どの列で分けても、値の増減を足すと全体の差
    for (const c of r.columns) expect(c.values.reduce((s, v) => s + v.diff, 0)).toBe(57);
  });
  it("ID・備考・画像名・小数・1 種類だけの列は分けず、ID と名前のように同じ分かれ方の列は 1 つに。曜日と分類の大分類は足す", () => {
    const r = world().go();
    expect(r.columns.map((c) => c.id).sort()).toEqual(["KIND", "KIND@head", "地名", "撮像日時@weekday", "記録者"].sort());
    expect(r.columns.find((c) => c.id === "KIND@head")!.values.map((v) => v.value).sort()).toEqual(["船舶", "航空機", "車両"].sort());
  });
  it("曜日は、撮った画像の枚数の違いだけなら変わっていない（1 枚あたりの記録が同じ）", () => {
    // 前は月曜に 8 枚・火曜に 2 枚、今は月曜に 2 枚・火曜に 8 枚。どの画像も 5 件ずつ
    const rows: SqlValue[][] = [];
    const shoot = (tag: string, day: string, images: number, each: number) => {
      for (let i = 0; i < images; i++) for (let k = 0; k < each; k++) rows.push([`${tag}${day}${i}-${k}`, `${tag}${day}${i}`, "", `${day} 10:0${i}:00`, k % 2 ? "千葉港" : "東京港", "", "船舶", "u", "", 1, 1]);
    };
    shoot("b", "2026-11-02", 8, 5); shoot("b", "2026-11-03", 2, 5); shoot("n", "2026-12-07", 2, 5); shoot("n", "2026-12-08", 8, 5);
    const day = (r: FactorResult) => r.columns.find((c) => c.id === "撮像日時@weekday")!;
    expect(day(world(rows).go()).score).toBe(0);
    // 出す数は日数でそろえず、そのまま
    expect(day(world(rows).go()).values.map((x) => [x.value, x.before, x.now])).toEqual([["火", 10, 40], ["月", 40, 10]]);
    // 火曜の画像だけ記録が増えれば、変わっている
    shoot("m", "2026-12-15", 8, 30);
    expect(day(world(rows).go()).score).toBeCloseTo(280 / 290 - 80 / 90);
  });
  it("値が 1 時点にしか出ない列（画像名・便名）は、選んだときだけ", () => {
    const columns = [...COLUMNS]; columns[2] = "便名";
    const rows = records().filter((_r, i) => i % 2 === 0).map((r) => { const x = [...r]; x[2] = `便${String(r[1]).slice(0, 1)}${Number(String(r[1]).slice(2)) % 12}`; x[3] = `${String(r[1])[0] === "N" ? "2026-12" : "2026-11"}-${10 + (Number(String(r[1]).slice(2)) % 12)} 10:00:00`; return x; });
    const w = world(rows, columns);
    expect(w.go().columns.map((c) => c.id)).not.toContain("便名");
    expect(w.go({ column: "便名" }).shown!.id).toBe("便名");
  });
  it("段をたどると、その中の要因に", () => {
    const r = world().go({ fixed: [{ column: "地名", values: ["千葉港"] }] });
    expect([r.before, r.now]).toEqual([30, 68]);
    expect(r.columns.map((c) => c.id)).not.toContain("地名");
    expect(r.columns.find((c) => c.id === "KIND")!.values[0]).toMatchObject({ value: "船舶 > コンテナ船", diff: 25 });
    const head = world().go({ fixed: [{ column: "KIND", values: ["船舶"], head: true }] });
    expect(head.now).toBe(50 + 58 + 41);
  });
  it("絞り込みの条件（ほかのパネルの選択）は run の側で効く", () => {
    expect(world().go({}, [`"記録者" = 'u0'`]).now).toBe(74);
  });
  it("合計でも分ける（空の値は 0）", () => {
    const r = world().go({ measure: "sum", of: "長さ" });
    expect(r.now).toBeGreaterThan(221 * 100);
    expect(r.columns.map((c) => c.id)).not.toContain("長さ");
    expect(r.columns.find((c) => c.id === "地名")!.values[0]).toMatchObject({ value: "千葉港", chance: false });
  });
  it("全体が同じ割合で増えたときは、どの列の内訳も変わっていない", () => {
    const rows = records().filter((r) => String(r[0]).startsWith("B"));
    const later = rows.flatMap((r) => [0, 1].map((k) => { const x = [...r]; x[0] = `${r[0]}-${k}`; x[3] = `2026-12-${String((Number(String(r[1]).slice(2)) % 20) + 1).padStart(2, "0")} 10:00:00`; return x; }));
    const r = world([...rows, ...later]).go();
    expect(r.diff).toBe(164);
    for (const c of r.columns.filter((x) => !x.id.endsWith("weekday"))) expect(c.score).toBe(0);
  });
  it("前の期間に記録がないとき・どちらもないとき", () => {
    const rows = records().filter((r) => String(r[0]).startsWith("N"));
    const r = world(rows).go();
    expect([r.before, r.now]).toEqual([0, 221]);
    expect(r.shown!.score).toBeNull();
    // 割合は比べられないので、分類から先に。文も割合にしない
    expect(r.shown!.id).toMatch(/^KIND/);
    expect(world(rows).go({ place: "地名" }).shown!.id).toBe("地名");
    expect(say(r, "地名")).toMatch(/0 件から 221 件へ、\*221 件の増加\*。いちばん増えたのは/);
    const none = world(rows).go({ now: ["2025-01-01", "2025-01-30"], before: ["2024-12-02", "2024-12-31"] });
    expect([none.before, none.now, none.shown]).toEqual([0, 0, null]);
    expect(say(none)).toBe("観測記録は、どちらの期間も 0 件。");
  });
  it("空の値と空の文字は 1 つの（空）に、条件も同じに", () => {
    const rows = records().map((r, i) => { const x = [...r]; if (i % 5 === 0) x[7] = i % 2 ? null : ""; return x; });
    const r = world(rows).go();
    const empty = r.columns.find((c) => c.id === "記録者")!.values.find((v) => v.value === null)!;
    expect(world(rows).go({ fixed: [{ column: "記録者", values: [null] }] }).now).toBe(empty.now);
  });
  it("種類の多い列は自動では分けず、選べば分ける。多すぎる列は断る", () => {
    const rows = records().map((r, i) => { const x = [...r]; x[7] = `人${i % 80}`; return x; });
    expect(world(rows).go().columns.map((c) => c.id)).not.toContain("記録者");
    expect(world(rows).go({ column: "記録者" }).shown!.values).toHaveLength(80);
    const many = Array.from({ length: 2100 }, (_x, i): SqlValue[] => [`a${i}`, "", "", "2026-12-01 00:00:00", "千葉港", "P", "船舶", `人${i}`, "", 1, 1]);
    expect(() => world(many).go({ column: "記録者" })).toThrow("2,000 を超える");
  });
});

describe("撮像の影響", () => {
  it("画像が増えた分と 1 枚あたりが増えた分（足すと全体の差）", () => {
    const r = world().go().images!;
    expect([r.before, r.now]).toEqual([48, 56]);
    expect([r.images, r.rate]).toEqual([29, 28]);
  });
  it("画像の中の一部の記録だけを数えているとき・1 枚 1 件のとき・画像のデータでは出さない", () => {
    expect(world().go({ fixed: [{ column: "KIND", values: ["船舶"], head: true }] }).images).toBeNull();
    expect(world().go({}, [`"記録者" = 'u0'`]).images).toBeNull();
    const seen = new Set<SqlValue>();
    const single = records().filter((r) => !seen.has(r[1]) && seen.add(r[1]));
    expect(world(single).go().images).toBeNull();
    expect(world().go({ key: "IMAGE_ID" }).images).toBeNull();
  });
});

describe("内訳の変わり方", () => {
  const g = (before: number, now: number) => ({ before, now, sqBefore: before, sqNow: now });
  it("入れ替わった割合。偶然の揺れは数えない", () => {
    expect(shiftOfShares([g(100, 0), g(0, 100)]).score).toBe(1);
    expect(shiftOfShares([g(500, 700), g(500, 300)]).score).toBeCloseTo(0.2);
    expect(shiftOfShares([g(50, 54), g(50, 46)]).score).toBe(0);
  });
  it("曜日は日数の違いを除く", () => {
    // 月曜が 4 日 → 5 日、火曜が 5 日 → 4 日
    const list = [g(400, 500), g(500, 400)];
    expect(shiftOfShares(list).score).toBeGreaterThan(0.1);
    expect(shiftOfShares(list, [5 / 4, 4 / 5]).score).toBe(0);
    expect(weekdaysOf(["2026-12-21", "2026-12-27"])).toEqual([1, 1, 1, 1, 1, 1, 1]);
    expect(weekdaysOf(["2026-12-23", "2026-12-31"])).toEqual([1, 1, 2, 2, 1, 1, 1]);
  });
});

describe("期間と列", () => {
  it("上の欄の期間（なければ直近 30 日）と、比べる期間", () => {
    expect(spansOf({ span: "", how: "prev" }, "7d", NOW)).toEqual({ now: ["2026-12-15", "2026-12-21"], before: ["2026-12-08", "2026-12-14"] });
    expect(spansOf({ span: "", how: "year" }, "all", NOW)).toEqual({ now: ["2026-11-22", "2026-12-21"], before: ["2025-11-22", "2025-12-21"] });
    expect(spansOf({ span: "2026-11-01~2026-11-30", how: "prev" }, "7d", NOW)!.before).toEqual(["2026-10-01", "2026-10-31"]);
    expect(spansOf({ span: "2026-11-01~", how: "prev" }, "", NOW)).toBeNull();
  });
  it("日時のまとまりの期間と比べ方", () => {
    expect([binSpan("2026-12-01", "day"), binSpan("2026-12-07", "week"), binSpan("2026-02", "month"), binSpan("2026-Q4", "quarter"), binSpan("2026", "year")])
      .toEqual([["2026-12-01", "2026-12-01"], ["2026-12-07", "2026-12-13"], ["2026-02-01", "2026-02-28"], ["2026-10-01", "2026-12-31"], ["2026-01-01", "2026-12-31"]]);
    expect([binSpan("2026-12-01 10:00", "hour"), binSpan("月", "weekday")]).toEqual([null, null]);
    expect([binHow("month", true), binHow("month", false), binHow("week", false), binHow("day", true)]).toEqual(["prev", "month", "week", "prev"]);
  });
  it("自動では分けない列", () => {
    const skip = ["OBJECTID", "IMAGE_ID", "画像ID", "NAMED_AREA_OBJECTID", "NOTE", "備考", "IMAGE_FILE", "SHAPE", "FOLDER_PATH", "管理番号", "IMAGE_NAME", "PIXEL_X"];
    expect(skip.filter((c) => !skipped(c, "text"))).toEqual([]);
    const keep = ["KIND", "地名", "ACTIVITY", "SATELLITE", "OBSERVER", "CLASS_PATH", "GRID", "PRESENT", "確度"];
    expect(keep.filter((c) => skipped(c, "text"))).toEqual([]);
    expect(skipped("NAMED_AREA_OBJECTID", "number", true)).toBe(false);
    expect(skipped("日付", "date")).toBe(true);
  });
  it("列の名前と条件", () => {
    for (const d of [{ column: "A" }, { column: "A", head: true }, { column: "A", bin: "weekday" as const }]) expect(dimOf(dimId(d), ["A"])).toEqual(d);
    expect(dimOf("A@head", ["A@head"])).toEqual({ column: "A@head" });
    expect(dimOf("B", ["A"])).toBeNull();
    expect(fixedCond({ column: "A", values: ["x'y", null] })).toBe(`("A" = 'x''y' OR ("A" IS NULL OR "A" = ''))`);
    expect(fixedCond({ column: "T", values: ["月"], bin: "weekday" })).toBe(`WEEKDAY("T") = 1`);
    expect(fixedCond({ column: "K", values: ["船舶 > 貨物船"], depth: 2 })).toBe(`PATH_HEAD("K", 2) = '船舶 > 貨物船'`);
  });
});

const v = (value: string, before: number, now: number, chance = false): FactorValue => ({ value, before, now, diff: now - before, chance });
const made = (values: FactorValue[]) => {
  const before = values.reduce((s, x) => s + x.before, 0);
  const now = values.reduce((s, x) => s + x.now, 0);
  const shown: FactorColumn = { dim: { column: "地名" }, id: "地名", score: 0.5, values: [...values].sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff)) };
  return { before, now, diff: now - before, chance: false, columns: [shown], shown, images: null } as FactorResult;
};

describe("滝グラフ", () => {
  it("前 → 増えた値 → 減った値 → 今。続きがつながる", () => {
    const r = made([v("羽田", 35, 39), v("千葉港", 30, 68), v("木更津", 21, 19)]);
    const b = bridge(r, r.shown);
    expect(b.rows.map((x) => x.v?.value ?? x.kind)).toEqual(["before", "千葉港", "羽田", "木更津", "now"]);
    for (let i = 1; i < b.rows.length - 1; i++) expect(b.rows[i].from).toBe(b.rows[i - 1].to);
    expect(b.rows.at(-2)!.to).toBe(r.now);
    expect([b.lo, b.ticks]).toEqual([0, [0, 50, 100]]);
  });
  it("減ったときは減った値から。多い値は「ほか」にまとめ、すべて出すこともできる", () => {
    const r = made(Array.from({ length: 20 }, (_x, i) => v(`v${i}`, 20 + i, 10)));
    const b = bridge(r, r.shown);
    expect(b.rows).toHaveLength(11);
    expect(b.rows[1].v!.value).toBe("v19");
    expect(b.rows[9]).toMatchObject({ kind: "rest", count: 12 });
    expect(b.rows[9].to).toBe(r.now);
    expect(bridge(r, r.shown, 0).rows).toHaveLength(22);
  });
  it("変化が小さいときは横軸を途中から", () => {
    const r = made([v("a", 1000, 1010), v("b", 1000, 995)]);
    const b = bridge(r, r.shown);
    expect(b.lo).toBeGreaterThan(1900);
    expect(b.lo).toBeLessThan(2000);
    expect(bridge(made([v("a", 5, 5)]), null).lo).toBe(0);
  });
});

describe("文", () => {
  it("増えた分の多くを占める値", () => {
    expect(say(made([v("千葉港", 30, 68), v("東京港", 50, 60, true), v("横須賀", 28, 35, true), v("羽田", 35, 39, true), v("木更津", 21, 19, true)])))
      .toBe("観測記録は 164 件から 221 件へ、*57 件の増加*。増えた分の *67% は千葉港*（前の期間では全体の 18%）。");
    expect(say(made([v("千葉港", 68, 30), v("東京港", 60, 50, true)]))).toContain("*48 件の減少*。減った分の *79% は千葉港*");
  });
  it("打ち消し合っている・増減なし・揺れだけ", () => {
    expect(say(made([v("千葉港", 20, 100), v("東京港", 90, 30)]))).toBe("観測記録は 110 件から 130 件へ、*20 件の増加*。いちばん増えたのは*千葉港*（+80 件）、いちばん減ったのは*東京港*（−60 件）。");
    expect(say(made([v("千葉港", 20, 80), v("東京港", 90, 30)]))).toBe("観測記録は 110 件で、*増減なし*。いちばん増えたのは*千葉港*（+60 件）、いちばん減ったのは*東京港*（−60 件）。");
    expect(say({ ...made([v("千葉港", 20, 22, true), v("東京港", 30, 31, true)]), chance: true })).toBe("観測記録は 50 件から 53 件へ、*3 件の増加*（偶然の揺れの範囲）。地名ごとの増減は、どれも偶然の揺れの範囲。");
  });
});

describe("残したパネルの見え方", () => {
  it("保存して読み直しても同じ。読めないものは落とす", () => {
    const o = factorOpts({ measure: "sum", of: "長さ", where: [{ column: "KIND", values: ["船舶"], head: true }, { column: "KIND", values: ["船舶 > 貨物船"], depth: 2 }], path: [{ column: "撮像日時", values: ["月"], bin: "weekday" }], how: "year", span: "2026-11-01~2026-11-30", name: "長さの合計", unit: "m", factor: 0.001, column: "地名" });
    expect(factorOpts(JSON.parse(JSON.stringify(factorOptsOut(o))))).toEqual(o);
    expect(factorOptsOut(factorOpts({}))).toEqual({});
    expect(factorOpts({ measure: "avg", how: "x", span: "変", where: [{ column: 1 }, { column: "A", values: [{}] }], factor: 0 })).toEqual(factorOpts({}));
  });
});
