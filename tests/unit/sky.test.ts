// 天気アイコンの段（CLOUD_ICON）: 段の分け方、保存した段の読み方、文字の中の段の文字を絵に分けること、地図の記号・凡例。
import { afterEach, describe, expect, it } from "vitest";
import { layoutValue, newLayout, parseLayout } from "../../src/dash/model";
import { DEFAULT_SKY, SKY_SETS, artUrl, cloudIcon, setSkySteps, skyKey, skyMarks, skyProblem, skySplitter, skyStepsOf, usesSky } from "../../src/icons/sky";

const PNG = "data:image/png;base64,iVBORw0KGgo=";
afterEach(() => setSkySteps(DEFAULT_SKY));

describe("天気アイコン", () => {
  it("雲量を段の文字に（段は上限まで。数でないものは NULL）", () => {
    expect([0, 20, 21, 50, 80, 81, 100].map(cloudIcon)).toEqual(["☀️", "☀️", "🌤️", "🌤️", "⛅", "☁️", "☁️"]);
    expect([null, undefined, "30", Number.NaN].map(cloudIcon)).toEqual([null, null, null, null]);
    expect(cloudIcon(5n)).toBe("☀️");
    setSkySteps([{ to: 30, text: "撮れる" }, { to: 100, text: "撮れない" }]);
    expect([30, 30.5].map(cloudIcon)).toEqual(["撮れる", "撮れない"]);
    expect([usesSky("select cloud_icon (x)"), usesSky("CLOUD_ICONS(x)")]).toEqual([true, false]);
  });

  it("保存した段: 形の違うもの・順の違うもの・同じ文字は落とし、最後は 100。はじめの段と同じなら保存しない", () => {
    expect(skyStepsOf([{ to: 20, text: " 晴 ", art: "sun", extra: 1 }, { to: 10, text: "×" }, { to: 40, text: "晴" }, { to: 60, text: "曇", art: "nothing", image: PNG }, { to: "x", text: "a" }]))
      .toEqual([{ to: 20, text: "晴", art: "sun" }, { to: 100, text: "曇", image: PNG }]);
    expect(skyStepsOf([{ to: 50, text: "a", image: "https://example.com/a.png" }])).toEqual([{ to: 100, text: "a" }]);
    for (const v of [undefined, null, [], "x", DEFAULT_SKY]) expect(skyStepsOf(v)).toBeUndefined();
    const sky = SKY_SETS[1][1].map((s) => ({ ...s }));
    expect(parseLayout(JSON.parse(JSON.stringify(layoutValue({ ...newLayout(), sky })))).sky).toEqual(sky);
    expect("sky" in layoutValue({ ...newLayout(), sky: [...DEFAULT_SKY] })).toBe(false);
  });

  it("段の誤り", () => {
    const steps = [{ to: 50, text: "a" }, { to: 40, text: "" }, { to: 60, text: "a" }, { to: 100, text: "b" }];
    expect(steps.map((_s, i) => skyProblem(steps, i))).toEqual(["", "文字が空", "同じ文字の段あり", ""]);
    expect(skyProblem([{ to: 50, text: "a" }, { to: 50, text: "c" }, { to: 100, text: "b" }], 1)).toBe("前の段より大きい値で指定");
  });

  it("文字の中の段の文字を絵に: 絵のある段だけ。字の段は前後が字でない所だけ", () => {
    expect(skySplitter(DEFAULT_SKY)).toBeNull();
    const [sun, fair, cloudy] = [{ to: 20, text: "☀️", art: "sun" as const }, { to: 60, text: "晴", image: PNG }, { to: 100, text: "☁️" }];
    const split = skySplitter([sun, fair, cloudy])!;
    expect(split("☀️12 %・晴（晴海）")).toEqual([sun, "12 %・", fair, "（晴海）"]);
    expect(split("☁️ 晴海")).toBeNull();
    expect(split("晴")).toEqual([fair]);
  });

  it("地図の記号と凡例: 絵か、文字の絵", () => {
    const steps = [{ to: 20, text: "◎" }, { to: 100, text: "☁️", art: "cloud" as const }];
    const marks = skyMarks(["☁️", "◎", null, "ほか", 3], steps)!;
    expect(Object.keys(marks).sort()).toEqual(["◎", "☁️"].sort());
    expect(marks["☁️"].image).toBe(artUrl("cloud"));
    expect(decodeURIComponent(marks["◎"].image!)).toContain(">◎</text>");
    expect(skyMarks(["ほか"], steps)).toBeNull();
    expect([skyKey("◎", steps)?.label, skyKey("☁️", steps)?.label, skyKey("ほか", steps)]).toEqual(["雲量 0〜20 %", "雲量 20〜100 %", null]);
  });
});
