// ダッシュボードの入力の部品の 3 段目（観測記録の直し・通報・撮像依頼（簡易）・衛星の障害情報）: 部品の一覧と、送る値の作り方。
import { describe, expect, it } from "vitest";
import { inputPart } from "../../src/dash/inputs";
import { LIMITS, addDays, blankOutage, changeOf, keepLines, keepTyped, leavesOf, limitOf, outputsOf, periodOf, quantityOk, sameTarget, satText, timeOf, unlessTyped, type SatNode } from "../../src/dash/inputs/forms";

describe("3 段目の部品", () => {
  it("観測記録を対象にする部品と、自分で一覧・フォームを出す部品", () => {
    expect(inputPart("obs_edit")?.target).toMatchObject({ word: "観測記録", kind: "TBL_OBSERVATION", guesses: ["OBS_ID", "RECORD_ID", "OBSERVATION_ID"] });
    expect(inputPart("alert")?.target?.most).toBe(500);
    expect(inputPart("request")?.target).toBeNull();
    expect(inputPart("outage")?.target).toBeNull();
    expect(["obs_edit", "alert", "request", "outage"].map((x) => inputPart(x)?.label)).toEqual(["観測記録の編集", "通報", "撮像依頼（簡易）", "衛星の障害情報"]);
  });
});

describe("観測記録の直し", () => {
  it("変えるものだけ送る（備考は書き換えるときだけ。空は消す）", () => {
    const none = { kind: "", activity: "", confidence: "", quantity: "", name: "", note: null };
    expect(changeOf(none)).toEqual({});
    expect(changeOf({ ...none, kind: "船舶 > 護衛艦", quantity: "3", name: " いずも ", note: "" })).toEqual({ kind: "船舶 > 護衛艦", quantity: 3, name: "いずも", note: "" });
    expect([quantityOk(""), quantityOk("2"), quantityOk("0"), quantityOk("1.5"), quantityOk("x")]).toEqual([true, true, false, false, false]);
  });
  it("選択を広げた・狭めたときは同じ対象、含まなければ別の記録", () => {
    expect([sameTarget(["a"], ["a", "b"]), sameTarget(["a", "b"], ["b"]), sameTarget(["a"], ["b"]), sameTarget(["a"], [])]).toEqual([true, true, false, false]);
  });
});

describe("通報", () => {
  it("記録してコピーの出し先は書式のとおり", () => {
    expect(outputsOf({ name: "速報", clipboard: true, file: false }, true)).toBe("通報の表・クリップボード");
    expect(outputsOf({ name: "ファイル", clipboard: false, file: true }, false)).toBe("ファイル");
    expect(outputsOf(undefined, false)).toBe("出力先なし");
  });
  it("読み直しても直した行を残す（元の行が変わった記録・新しい記録は新しい行）", () => {
    const before = [{ id: "a", line: "A" }, { id: "b", line: "B" }];
    expect(keepLines(before, ["A 直し", "B 直し"], [{ id: "b", line: "B2" }, { id: "a", line: "A" }, { id: "c", line: "C" }])).toEqual(["B2", "A 直し", "C"]);
  });
});

describe("撮像依頼（簡易）", () => {
  const tree: SatNode[] = [{ key: "optical", name: "光学", children: [
    { key: "optical/OPT", name: "OPT", children: [{ key: "a", name: "OPT-1" }, { key: "b", name: "OPT-2" }] },
    { key: "w", name: "WV-3" },
  ] }];
  it("木の葉・選んだ衛星の言葉（まとまりごと選べばその名前）", () => {
    expect(leavesOf(tree[0])).toEqual(["a", "b", "w"]);
    expect(satText(tree, new Set())).toBe("指定なし（どの衛星でも）");
    expect(satText(tree, new Set(["a", "b"]))).toBe("OPT");
    expect(satText(tree, new Set(["a", "w"]))).toBe("OPT-1・WV-3");
    expect(satText(tree, new Set(["a", "b", "w"]))).toBe("光学");
  });
  it("期間の終わりの既定（日を足す。月をまたぐ）", () => {
    expect(addDays("2026-12-28", 7)).toBe("2027-01-04");
    expect(addDays("x", 1)).toBe("x");
  });
});

describe("衛星の障害情報", () => {
  it("新しい障害は今の分から、上限はシステムだけのものを先に", () => {
    const o = blankOutage(1_797_000_012_345);
    expect(o.start).toBe(1_797_000_000_000);
    expect(o.closed).toEqual([]);
    expect(LIMITS.filter((x) => x[4]).map((x) => x[0])).toEqual(["ordersPerDay", "scenesPerDay"]);
  });
  it("上限の欄: 空はなし、小数・全角も読み、読めなければわけ", () => {
    expect(limitOf(" ", "上限", false)).toEqual({ value: null, bad: "" });
    expect([limitOf("22.5", "上限", false).value, limitOf("２２．５", "上限", false).value, limitOf("3", "上限", true).value]).toEqual([22.5, 22.5, 3]);
    expect([limitOf("22.", "上限", false).bad, limitOf("-5", "上限", false).bad, limitOf("abc", "上限", true).bad]).toEqual(Array(3).fill("上限は 0 以上の数で入力"));
    expect(limitOf("1.5", "上限", true).bad).toBe("上限は整数で入力");
  });
  it("日時の欄: 空はなし、読めなければ undefined", () => {
    expect(timeOf("")).toBeNull();
    expect(timeOf("あした")).toBeUndefined();
    expect(typeof timeOf("2026-12-19 10:00")).toBe("number");
  });
});

describe("保存の答えを待つ間に打ったもの", () => {
  it("送ったときのままの欄は保存した値に、直した欄は残す", () => {
    const sent = { id: "", name: "岸壁 ", note: "", ring: [[1, 2]] };
    const saved = { id: "I-1", name: "岸壁", note: "", ring: [[1, 2]] };
    expect(keepTyped(sent, sent, saved)).toEqual(saved);
    expect(keepTyped({ ...sent, note: "あとから", ring: [[3, 4]] }, sent, saved)).toEqual({ ...saved, note: "あとから", ring: [[3, 4]] });
  });
  it("保存のあとに空にする欄も、打ち直していれば残す", () => {
    expect(unlessTyped("送った", "")("送った")).toBe("");
    expect(unlessTyped("送った", "")("次の依頼")).toBe("次の依頼");
  });
});

describe("引き継ぎメモの期間", () => {
  const given = { start: "2026-12-25 08:00", end: "2026-12-25 09:00" };
  const last = Date.parse("2026-12-25T12:30:15+09:00"); // ほかの人が保存したメモの終わり
  const now = Date.parse("2026-12-25T17:45:20+09:00");
  it("直していない欄は、作成のときの「前回のメモの終わりから今まで」", () => {
    expect(periodOf(given, given, last, now)).toEqual({ start: last, end: now });
    expect(periodOf({ start: "", end: "" }, { start: "", end: "" }, last, now)).toEqual({ start: last, end: now });
  });
  it("直した欄はその日時、読めなければなし", () => {
    expect(periodOf({ ...given, start: "2026-12-25 07:00" }, given, last, now)).toEqual({ start: Date.parse("2026-12-25T07:00:00+09:00"), end: now });
    expect(periodOf({ ...given, end: "2026-12-25 16:00" }, given, last, now)).toEqual({ start: last, end: Date.parse("2026-12-25T16:00:00+09:00") });
    expect(periodOf({ ...given, end: "夕方" }, given, last, now)).toBeUndefined();
    expect(periodOf({ ...given, start: "" }, given, last, now)).toBeUndefined();
  });
});
