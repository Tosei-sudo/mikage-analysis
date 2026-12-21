// 表示の部品「時計」: 見え方の読み書き、時間帯の時刻（夏時間・日付のずれ・30 分の時差）、時差の言葉、都市の検索、
// パネルの大きさに合わせた並び（はみ出さない）。
import { describe, expect, it } from "vitest";
import {
  LINE, MAX_CLOCKS, MIN_FACE, WORLD_CLOCKS, allZones, chosen, clockName, clockOpts, dateText, diffText, fitDigits, fitFaces, halfText, handAngles, isNight,
  minuteText, offsetText, savedClockOpts, searchZones, type Widths, typedOffset, wallOf,
} from "../../src/dash/clock";
import { viewPart } from "../../src/dash/views";

/** 2026-12-22 10:08:36（日本時間）。 */
const NOW = Date.UTC(2026, 11, 22, 1, 8, 36);
/** 2026-07-01 09:00（日本時間）。 */
const SUMMER = Date.UTC(2026, 6, 1, 0, 0, 0);
const at = (zone: string, ms = NOW) => wallOf(zone, ms)!;

describe("時計: 見え方", () => {
  it("部品: 見せ方の見出し、ページだけで出せる、対象なし", () => {
    const p = viewPart("clock")!;
    expect([p.group, p.mikage, p.target]).toEqual(["general", false, null]);
  });
  it("なしは東京のアナログ 1 つ。残すのは既定と違うものだけ", () => {
    const o = clockOpts(undefined);
    expect(o).toEqual({ face: "analog", clocks: [{ zone: "Asia/Tokyo", name: "" }], sec: true, date: true, diff: true, night: true, h12: false, arrange: "" });
    expect(savedClockOpts(o)).toEqual({});
    const v = { face: "digital", clocks: [{ zone: "UTC" }, { zone: "+05:30", name: "現地" }], sec: false, h12: true, arrange: "list" };
    expect(savedClockOpts(clockOpts(v))).toEqual(v);
  });
  it("読めない時間帯の形は落とし、12 個まで。ブラウザが知らない名前は残す（時刻は出せない）", () => {
    expect(clockOpts({ clocks: [{ zone: "東京" }, { zone: 9 }, null, { zone: "UTC", name: " 世界 " }] }).clocks).toEqual([{ zone: "UTC", name: "世界" }]);
    expect(clockOpts({ clocks: Array.from({ length: 20 }, () => ({ zone: "UTC" })) }).clocks).toHaveLength(MAX_CLOCKS);
    expect(clockOpts({ face: "x", arrange: 3, clocks: "UTC" })).toEqual(clockOpts({}));
    expect(clockOpts({ clocks: [{ zone: "Mars/Olympus" }] }).clocks).toEqual([{ zone: "Mars/Olympus", name: "" }]);
    expect(wallOf("Mars/Olympus", NOW)).toBeNull();
  });
});

describe("時計: 時間帯の時刻", () => {
  it("同じ時点を、それぞれの時間帯で（PC の時刻設定によらない）", () => {
    expect(at("Asia/Tokyo")).toEqual({ year: 2026, month: 12, day: 22, hour: 10, minute: 8, second: 36, week: 2, offset: 540 });
    expect([at("UTC").hour, at("Asia/Shanghai").hour, at("Europe/Moscow").hour, at("Europe/London").hour]).toEqual([1, 9, 4, 1]);
    const w = at("America/New_York");
    expect([dateText(w), minuteText(w, false), w.offset]).toEqual(["12/21（月）", "20:08", -300]);
    // 時差が 30 分・45 分の場所と、決まった時差
    expect([at("Asia/Kolkata").offset, at("Asia/Kathmandu").offset, at("+05:30").offset, at("-03:30").offset]).toEqual([330, 345, 330, -210]);
    // 0 時ちょうど（24 時にならない）
    expect(minuteText(at("UTC", Date.UTC(2026, 0, 1)), false)).toBe("00:00");
  });
  it("夏時間は自動（冬は −14 時間、夏は −13 時間）", () => {
    expect(diffText(at("America/New_York"), at("Asia/Tokyo"))).toBe("−14 時間・前日");
    expect(diffText(at("America/New_York", SUMMER), at("Asia/Tokyo", SUMMER))).toBe("−13 時間・前日");
    // 切り替わる瞬間: 2026-03-08 02:00 EST → 03:00 EDT
    const turn = Date.UTC(2026, 2, 8, 7);
    expect([minuteText(at("America/New_York", turn - 1000), false), minuteText(at("America/New_York", turn), false)]).toEqual(["01:59", "03:00"]);
  });
  it("時差の言葉: 同じ日は日のずれなし、翌日、分つき、同じ時差", () => {
    expect(diffText(at("Asia/Shanghai"), at("Asia/Tokyo"))).toBe("−1 時間");
    expect(diffText(at("Asia/Kolkata"), at("Asia/Tokyo"))).toBe("−3 時間 30 分");
    expect(diffText(at("Asia/Tokyo"), at("America/New_York"))).toBe("+14 時間・翌日");
    expect(diffText(at("Asia/Seoul"), at("Asia/Tokyo"))).toBe("時差なし");
    expect([540, 330, -300, 0].map(offsetText)).toEqual(["UTC+9", "UTC+5:30", "UTC−5", "UTC±0"]);
  });
  it("昼夜は 6 時と 18 時で。12 時間表示は 0:00〜11:59", () => {
    const h = (hour: number) => at("UTC", Date.UTC(2026, 0, 1, hour, 5));
    expect([0, 5, 6, 17, 18, 23].map((x) => isNight(h(x)))).toEqual([true, true, false, false, true, true]);
    expect([0, 9, 12, 23].map((x) => `${halfText(h(x), true)}${minuteText(h(x), true)}`)).toEqual(["午前0:05", "午前9:05", "午後0:05", "午後11:05"]);
    expect(halfText(h(9), false)).toBe("");
  });
  it("針: 時針は分で、分針は秒で少しずつ進む", () => {
    expect(handAngles(at("UTC", Date.UTC(2026, 0, 1, 15, 30, 30)))).toEqual({ hour: 105, minute: 183, second: 180 });
  });
});

describe("時計: 都市と時間帯の選び", () => {
  it("一覧の都市はすべてこのブラウザの時間帯で、同じ時間帯に同じ名前はない。一覧にない時間帯も選べる", () => {
    const all = allZones();
    const cities = all.filter((z) => z.group !== "ほかの時間帯");
    expect(cities.length).toBeGreaterThan(130);
    for (const z of cities) expect(wallOf(z.zone, NOW), z.zone).not.toBeNull();
    expect(new Set(all.map((z) => `${z.zone} ${z.name}`)).size).toBe(all.length);
    expect(all.length).toBeGreaterThan(300);
    // 見出しはまとまって並ぶ
    const heads = all.map((z) => z.group).filter((g, i, l) => g !== l[i - 1]);
    expect(new Set(heads).size).toBe(heads.length);
  });
  const names = (typed: string) => searchZones(typed, NOW).map((z) => z.name);
  it("都市・国・別名・英語・略称で（ひらがな・全角でも）", () => {
    expect(names("わしんとん")[0]).toBe("ワシントン");
    expect(names("ＪＳＴ")[0]).toBe("東京");
    expect(names("kiev")).toContain("キーウ");
    expect(names("ウクライナ")).toEqual(["キーウ"]);
    expect(names("米国 ハワイ")).toEqual(["ホノルル"]);
    expect(names("どこにもない")).toEqual([]);
  });
  it("時差で: 決まった時差と、今その時差の都市（UTC+1 に UTC+10 は入らない）", () => {
    const plus9 = searchZones("UTC+9", NOW);
    expect([plus9[0].zone, plus9[0].name]).toEqual(["+09:00", "UTC+9"]);
    expect(plus9.map((z) => z.name)).toEqual(expect.arrayContaining(["東京", "ソウル"]));
    expect(names("+1")).toContain("パリ");
    expect(names("+1")).not.toContain("シドニー");
    expect(searchZones("UTC+0", NOW)[0].zone).toBe("UTC");
    expect(["utc+5:30", "gmt-0330", "＋９", "−3", "+15", "9", "utc", "+3:75"].map(typedOffset)).toEqual([330, -210, 540, -180, null, null, null, null]);
  });
  it("名前: 空なら都市の名前。選び直すと都市の名前は入れ替わり、自分で付けた名前は残る", () => {
    expect([{ zone: "America/New_York", name: "" }, { zone: "America/New_York", name: "ワシントン" }, { zone: "Asia/Calcutta", name: "" }, { zone: "-03:30", name: "" }].map(clockName))
      .toEqual(["ニューヨーク", "ワシントン", "ニューデリー", "UTC−3:30"]);
    const pick = (n: string) => allZones().find((z) => z.name === n)!;
    expect(chosen({ zone: "Asia/Tokyo", name: "" }, pick("ワシントン"))).toEqual({ zone: "America/New_York", name: "ワシントン" });
    expect(chosen({ zone: "America/New_York", name: "ワシントン" }, pick("ロンドン"))).toEqual({ zone: "Europe/London", name: "" });
    expect(chosen({ zone: "Asia/Tokyo", name: "本部" }, pick("ロンドン"))).toEqual({ zone: "Europe/London", name: "本部" });
    expect(WORLD_CLOCKS.map(clockName)).toEqual(["東京", "UTC", "北京", "モスクワ", "ロンドン", "ワシントン"]);
  });
});

describe("時計: パネルの大きさに合わせた並び", () => {
  /** 名前は 5 文字、時差は「−14 時間・前日」のとき（文字の大きさを 1 として）。 */
  const text: Widths = { name: 5, time: 2.9, date: 5.6, diff: 7.2 };
  const digital: Widths = { ...text, time: 3.7 };
  it("アナログ: 横長は 1 段、縦長は 1 列、四角はその間", () => {
    expect(fitFaces(6, 1200, 230, text).cols).toBe(6);
    expect(fitFaces(3, 200, 700, text).cols).toBe(1);
    expect(fitFaces(6, 700, 520, text).cols).toBe(3);
    expect(fitFaces(1, 300, 260, text)).toMatchObject({ cols: 1, stack: false, subs: true });
  });
  it("アナログ: 入る大きさなら、文字盤と文字の高さがパネルに収まる", () => {
    for (let n = 1; n <= MAX_CLOCKS; n++) {
      for (const [w, h] of [[300, 260], [420, 300], [1200, 230], [700, 520], [1800, 900]]) {
        const f = fitFaces(n, w, h, text);
        if (f.face <= MIN_FACE) continue;
        const rows = Math.ceil(n / f.cols);
        const wide = (w - 12 * (f.cols - 1)) / f.cols;
        const lines = !f.subs ? 0 : (text.date + text.diff + 1) * f.sub <= wide ? 1 : 2;
        expect(f.face, `${n} ${w}×${h}`).toBeLessThanOrEqual(wide);
        expect(rows * (f.face + 6 + LINE * (f.font * (f.stack ? 2 : 1) + lines * f.sub)) + 12 * (rows - 1), `${n} ${w}×${h}`).toBeLessThanOrEqual(h);
      }
    }
  });
  it("アナログ: 小さなパネルでは名前と時刻を 2 行に、入らなければ日付と時差を省く", () => {
    expect(fitFaces(3, 180, 130, { ...text, name: 3 })).toMatchObject({ cols: 3, stack: true, subs: false });
    expect(fitFaces(1, 90, 200, text)).toMatchObject({ stack: true, subs: true });
  });
  it("デジタル: 広くない縦長に 3 つ以上なら一覧、横長・大きな画面なら並べる。決めればそのとおり", () => {
    expect(fitDigits(6, 390, 320, digital, "").list).toBe(true);
    expect(fitDigits(2, 390, 320, digital, "").list).toBe(false);
    expect(fitDigits(3, 1200, 160, digital, "")).toMatchObject({ list: false, cols: 3 });
    expect(fitDigits(6, 1800, 900, digital, "").list).toBe(false);
    expect(fitDigits(6, 390, 320, digital, "tile").list).toBe(false);
    expect(fitDigits(2, 1800, 900, digital, "list").list).toBe(true);
  });
  it("デジタル: 時刻が幅に収まる（数字の広いフォントでは文字が小さくなる）", () => {
    for (const n of [1, 3, 6, 12]) {
      for (const time of [3.2, 3.7, 4.6]) {
        const f = fitDigits(n, 1200, 200, { ...digital, time }, "");
        expect(f.time * time, `${n} ${time}`).toBeLessThanOrEqual((1200 - 12 * (f.cols - 1)) / f.cols);
      }
    }
    expect(fitDigits(1, 300, 400, { ...digital, time: 4.6 }, "").time).toBeLessThan(fitDigits(1, 300, 400, digital, "").time);
  });
});
