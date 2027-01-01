// 入力の部品「撮像計画ファイル出力」: 部品の一覧、枠、ドロップで MIKAGE に頼むこと（take・hold・move）、カードの言葉。
import { describe, expect, it } from "vitest";
import { inputPart } from "../../src/dash/inputs";
import { type PlanCard, cardLine, clockText, dayAfter, dayChoices, dropOf, lanes, movable, reasonTag, teamsOf } from "../../src/dash/plan-files";

const card = (key: string, result: string, more: Partial<PlanCard> = {}): PlanCard => ({
  key, id: key.split("#")[0], name: `依頼 ${key}`, times: "", group: "第2班", category: "", priority: "中（500）", out: 500, outText: "",
  result, reason: "", merged: "", notes: [], warnings: [], system: "A システム", systemId: "SYS-A", satellite: "", time: null,
  scenes: null, member: false, together: 0, cloud: null, weather: false, boost: null, manual: "", pinned: "", part: 0, parts: 0,
  sub: false, carried: false, ...more,
});

const taken = [card("R-1", "採用"), card("R-2", "採用"), card("R-3", "採用")];

describe("部品の一覧", () => {
  it("撮像依頼の表を読み、ほかのパネルの選択はカードを絞る（対象選びの欄なし）", () => {
    expect(inputPart("plan_files")).toMatchObject({ label: "撮像計画ファイル出力", target: { kind: "TBL_IMAGING_REQUEST", guesses: ["REQ_ID"], scope: true } });
  });
});

describe("枠", () => {
  it("採用・見送りに分け、詰めた順のまま。チームで絞る", () => {
    const cards = [card("A", "採用"), card("B", "見送り", { group: "第3班" }), card("C", "採用", { group: "第3班" }), card("D", "見送り")];
    expect(lanes(cards).taken.map((c) => c.key)).toEqual(["A", "C"]);
    expect(lanes(cards).held.map((c) => c.key)).toEqual(["B", "D"]);
    expect(lanes(cards, "第3班")).toEqual({ taken: [cards[2]], held: [cards[1]] });
    expect(teamsOf([...cards, card("E", "採用", { group: "" })])).toEqual(["第2班", "第3班"]);
  });
  it("ほかのシステムで書き出し済みは動かせない", () => {
    expect(movable(card("A", "採用", { pinned: "SYS-B" }))).toBe(false);
    expect(dropOf(card("A", "採用", { pinned: "SYS-B" }), "held", null, taken)).toBeNull();
  });
});

describe("ドロップ", () => {
  it("採用の中で動かす → move（前に入れるカード。最後は before なし）。同じ場所は何もしない", () => {
    expect(dropOf(taken[2], "taken", "R-1", taken)).toEqual({ op: "move", keys: ["R-3"], before: "R-1", word: "ここに配置（1 番目）" });
    expect(dropOf(taken[0], "taken", null, taken)).toEqual({ op: "move", keys: ["R-1"], word: "ここに配置（3 番目）" });
    expect(dropOf(taken[0], "taken", "R-2", taken)).toBeNull();
    expect(dropOf(taken[0], "taken", "R-1", taken)).toBeNull();
    expect(dropOf(taken[2], "taken", null, taken)).toBeNull();
  });
  it("見送り → 採用 → take（その場所へ。最後なら last）。枠を超えても採用", () => {
    const held = card("H", "見送り", { reason: "枠超過" });
    expect(dropOf(held, "taken", "R-2", taken)).toEqual({ op: "take", keys: ["H"], before: "R-2", word: "採用（2 番目。枠を超えても採用）" });
    expect(dropOf(held, "taken", null, taken)).toEqual({ op: "take", keys: ["H"], last: true, word: "採用（4 番目。枠を超えても採用）" });
  });
  it("最適化した案: 採用の中では動かせず、採用へは場所なし（並び順を使わない）。見送りへは同じ", () => {
    const held = card("H", "見送り", { reason: "枠超過" });
    expect(dropOf(taken[2], "taken", "R-1", taken, true)).toBeNull();
    expect(dropOf(held, "taken", "R-2", taken, true)).toEqual({ op: "take", keys: ["H"], word: "採用（枠を超えても採用）" });
    expect(dropOf(taken[1], "held", null, taken, true)).toEqual(dropOf(taken[1], "held", null, taken));
  });
  it("→ 見送り → hold。見送りの中では何もしない", () => {
    expect(dropOf(taken[1], "held", null, taken)).toEqual({ op: "hold", keys: ["R-2"], word: "見送りへ（手動で見送り）" });
    expect(dropOf(card("H", "見送り"), "held", null, taken)).toBeNull();
  });
});

describe("カードの言葉", () => {
  it("見送りの札は理由の頭（手動で見送りはそのまま）", () => {
    expect(reasonTag(card("A", "見送り", { reason: "枠超過" }))).toBe("枠超過");
    expect(reasonTag(card("A", "見送り", { reason: "雲量（空いている撮像機会は撮像時刻の予報で実施しない雲量以上）" }))).toBe("雲量");
    expect(reasonTag(card("A", "見送り", { reason: "手動で見送り", manual: "見送り" }))).toBe("手動で見送り");
    expect(reasonTag(card("A", "見送り", { reason: "枠超過・重なる依頼: 呉 ほか 1 件" }))).toBe("枠超過");
    expect(reasonTag(card("A", "見送り", { reason: "衛星の空きなし（撮像間隔・1 日の回数）・重なる依頼: 呉" }))).toBe("衛星の空きなし");
    expect(reasonTag(card("A", "採用"))).toBe("");
  });
  it("採用: 衛星 時刻・優先度・枚数・雲量。見送り: 理由・優先度", () => {
    const t = Date.UTC(2026, 11, 20, 1, 42); // 10:42 JST
    expect(clockText(t)).toBe("10:42");
    expect(cardLine(card("A", "採用", { satellite: "ASNARO-2", time: t, outText: "最優先（100）", scenes: 2, weather: true, cloud: 20 }))).toBe("ASNARO-2 10:42・最優先（100）・2 枚・雲量 20%");
    expect(cardLine(card("A", "採用", { satellite: "StriX-α", outText: "高（300）", scenes: 1, boost: { offer: 200, reason: "未撮像 2 回", taken: true } }))).toBe("StriX-α・高（300）← 未撮像 2 回・1 枚");
    expect(cardLine(card("A", "見送り", { reason: "枠超過", priority: "低（800）" }))).toBe("枠超過・低（800）");
  });
  it("対象日は今日から 7 日（明日の印）", () => {
    const days = dayChoices("2026-12-19", "2026-12-20");
    expect(days.length).toBe(7);
    expect(days[0]).toEqual(["2026-12-19", "2026-12-19（今日）"]);
    expect(days[1]).toEqual(["2026-12-20", "2026-12-20（明日）"]);
    expect(days[6][0]).toBe("2026-12-25");
    // 開いたままで過ぎた日の計画が出ている間は、その日も選択肢に（なければ欄は「今日」に見え、計算は過ぎた日になる）
    expect(dayChoices("2026-12-21", "2026-12-22", 7, "2026-12-20")[0]).toEqual(["2026-12-20", "2026-12-20"]);
    expect(dayChoices("2026-12-21", "2026-12-22", 7, "2026-12-23").length).toBe(7);
  });
  it("開いたままで日付が変わったら、対象日も新しい明日に（計算した計画が出ている間・手で選んだ先の日はそのまま）", () => {
    const at = (day: string, planned = false) => dayAfter(day, "2026-12-20", "2026-12-20", "2026-12-21", planned);
    expect(at("2026-12-20")).toBe("2026-12-21");
    expect(at("2026-12-19")).toBe("2026-12-21");
    expect(at("2026-12-24")).toBe("2026-12-24");
    expect(at("2026-12-20", true)).toBe("2026-12-20");
    expect(dayAfter("2026-12-20", "2026-12-20", "2026-12-19", "2026-12-20", false)).toBe("2026-12-20");
  });
});
