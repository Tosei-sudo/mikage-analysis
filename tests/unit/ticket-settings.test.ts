import { dayValue } from "../../src/tickets/model";
import { describe, expect, it } from "vitest";
import { timeText } from "../../src/core/zone";
import {
  EVENTS, type Repeat, type Rule, approvalProblem, byClock, canMove, deadEnds, eventOf, fieldsFor, fieldsProblem, minutesOf, newSla, nextFieldId, nextRuns, onOf, readApproval, readFields, readFlow, readRepeat, readRule, readSla, repeatProblem, repeatWords,
  ruleProblem, ruleWords, setMove, slaProblem, valueWord, workDays,
} from "../../src/tickets/settings/model";

const day = (t: string) => dayValue(t, false)!;

describe("目標の時間", () => {
  it("読み取り・分と時間・営業日", () => {
    const s = readSla({ hours: { from: "08:30", to: "17:30", days: [1, 2, 9], holidays: ["2027-01-01", "x"] }, targets: { URGENT: { response: 60, resolve: 480 }, LOW: {} } });
    expect(s).toEqual({ hours: { from: "08:30", to: "17:30", days: [1, 2], holidays: ["2027-01-01"] }, targets: { URGENT: { response: 60, resolve: 480 } } });
    expect(readSla(null)).toEqual(newSla());
    expect([minutesOf("1.5"), minutesOf("２"), minutesOf(""), minutesOf("a"), minutesOf("-1")]).toEqual([90, 120, null, undefined, undefined]);
    expect([workDays(480, s.hours), workDays(1350, s.hours)]).toEqual(["", "2.5 営業日"]);
  });
  it("直すところ", () => {
    const s = newSla();
    expect(slaProblem(s)).toBe("");
    expect(slaProblem({ ...s, hours: { ...s.hours, to: "08:00" } })).toContain("営業時間");
    expect(slaProblem({ ...s, targets: { LOW: { response: 120, resolve: 60 } } })).toContain("解決の目標");
  });
});

describe("進める順番", () => {
  const states = ["a", "b", "c"];
  it("行がなければどこへでも。全部へ進めるようになったら行を消す", () => {
    let f = readFlow({});
    expect(canMove(f, "a", "c")).toBe(true);
    f = setMove(f, "a", "c", false, states);
    expect(f).toEqual({ moves: { a: ["b"] } });
    expect([canMove(f, "a", "b"), canMove(f, "a", "c"), canMove(f, "b", "c")]).toEqual([true, false, true]);
    expect(setMove(f, "a", "c", true, states)).toEqual({ moves: {} });
    const stuck = setMove(f, "a", "b", false, states);
    expect(deadEnds(stuck, [{ id: "a", stateClass: "TODO" }, { id: "b", stateClass: "DOING" }])).toEqual(["a"]);
  });
});

describe("項目", () => {
  it("読み取り・番号・種類ごと・値の文", () => {
    const f = readFields({ fields: [{ id: "F1", name: "再現手順", type: "long", kinds: ["K1"] }, { id: "F3", name: "判定", type: "choice", choices: ["合", "否"] }, { id: "F4", type: "謎" }], required: { "*": ["assignee"], S: [] }, hidden: ["impact"] });
    expect(f.fields.map((x) => x.id)).toEqual(["F1", "F3"]);
    expect(f.required).toEqual({ "*": ["assignee"] });
    expect(nextFieldId(["F1", "F3"])).toBe("F4");
    expect(fieldsFor(f, "K2").map((x) => x.id)).toEqual(["F3"]);
    const w = (type: never, v: unknown) => valueWord({ id: "F", name: "", type }, v, (u) => `${u}さん`, () => "1/6");
    expect([w("check" as never, true), w("multi" as never, ["a", "b"]), w("person" as never, "sato"), w("date" as never, 1), w("number" as never, 1200), w("text" as never, null)]).toEqual(["はい", "a・b", "satoさん", "1/6", "1,200", ""]);
  });
  it("直すところ", () => {
    expect(fieldsProblem({ fields: [{ id: "F1", name: "判定", type: "choice" }], required: {}, hidden: [] })).toBe("「判定」の選択肢なし");
    expect(fieldsProblem({ fields: [{ id: "F1", name: "a", type: "text" }, { id: "F2", name: "a ", type: "text" }], required: {}, hidden: [] })).toBe("同じ名前の項目: a");
  });
});

describe("承認", () => {
  it("人数は 1 から。人が足りなければ知らせる", () => {
    const a = readApproval({ states: ["s"], users: ["sato"], count: 0 });
    expect(a.count).toBe(1);
    expect(approvalProblem(a)).toBe("");
    expect(approvalProblem({ ...a, count: 2 })).toContain("2 人の承認は不可");
    expect(approvalProblem({ ...a, count: 2, teams: ["t"] })).toBe("");
    expect(approvalProblem({ ...a, users: [], count: 2 })).toBe("");
  });
});

describe("自動化", () => {
  const name = (_f: string, v: unknown) => ({ s1: "確認待ち", URGENT: "緊急", HIGH: "高", sato: "佐藤" })[String(v)] ?? String(v);
  it("文にする", () => {
    const r: Rule = { on: "STATE", state: "s1", if: [{ field: "priority", op: "in", value: ["URGENT", "HIGH"] }, { field: "assignee", op: "empty" }], then: [{ do: "set", field: "assignee", value: "sato" }, { do: "label", value: "至急" }] };
    expect(ruleWords(r, name)).toBe("状態が「確認待ち」になったとき、優先度が緊急・高のいずれか、かつ担当が空なら: 担当を佐藤に、ラベル「至急」を追加");
    expect(readRule(JSON.parse(JSON.stringify(r)))).toEqual(r);
    expect(ruleWords({ on: "STALE", days: 14, if: [], then: [{ do: "comment", text: "x" }] }, name)).toBe("14 日間動きがないとき: コメントを追加");
    const told: Rule = { on: "CREATE", if: [], then: [{ do: "notify", users: ["sato"], teams: ["第1班"], developers: true }] };
    expect(ruleWords(told, name)).toBe("作成されたとき: 佐藤・第1班・開発者グループに通知");
    expect(readRule(JSON.parse(JSON.stringify(told)))).toEqual(told);
  });
  it("きっかけは 1 つの欄で選ぶ（データの動きは DATA:SHOT の形）。文と保存する形", () => {
    const keys = EVENTS.flatMap((g) => g.list.map(([k]) => k));
    expect(new Set(keys).size).toBe(keys.length);
    for (const k of keys) {
      const r = readRule({ ...onOf(k), then: [{ do: "set", field: "state", value: "s1" }] });
      expect(eventOf(r)).toBe(k);
      expect(ruleWords(r, name)).toMatch(/とき: 状態を確認待ちに$/);
    }
    expect(onOf("DATA:READ")).toEqual({ on: "DATA", data: "READ" });
    expect(ruleWords({ on: "DATA", data: "READ", if: [], then: [{ do: "comment", text: "x" }] }, name)).toBe("つながりの画像が判読済みになったとき: コメントを追加");
    expect(readRule({ on: "DATA", data: "謎" }).on).toBe("CREATE");
    // 保存のその場で動かず、定期処理が見つけるもの
    expect(keys.filter((k) => byClock(onOf(k)))).toEqual(["DATA:SHOT", "DATA:MISSED", "DATA:READ", "DATA:OBSERVED", "DATA:DETECTED", "DATA:EDITED", "DATA:REPORTED", "OVERDUE", "STALE"]);
  });
  it("直すところ", () => {
    expect(ruleProblem({ on: "CREATE", if: [], then: [] })).toBe("動作を 1 つ以上追加");
    expect(ruleProblem({ on: "CREATE", if: [{ field: "kind", op: "is" }], then: [{ do: "label", value: "a" }] })).toBe("値のない条件あり");
    expect(ruleProblem({ on: "STALE", if: [], then: [{ do: "label", value: "a" }] })).toContain("日数");
    expect(ruleProblem({ on: "CREATE", if: [], then: [{ do: "notify", users: [], teams: [], developers: false }] })).toBe("内容のない動作あり");
    expect(ruleProblem({ on: "CREATE", if: [], then: [{ do: "notify", users: [], teams: [], developers: true }] })).toBe("");
  });
});

describe("繰り返し", () => {
  const NOW = day("2026-12-28") + 10 * 3_600_000;
  const at = (r: Repeat, after = NOW) => nextRuns(r, after).map((x) => timeText(x));
  const base = readRepeat({ set: { title: "棚卸し" } }, NOW);
  it("次の回: 日・週・月（末日・ない日）", () => {
    expect(at({ ...base, every: "DAY", n: 2 })).toEqual(["2026-12-30 09:00", "2027-01-01 09:00", "2027-01-03 09:00"]);
    expect(at({ ...base, every: "WEEK", n: 2, days: [1, 3], at: "17:30" })).toEqual(["2026-12-28 17:30", "2026-12-30 17:30", "2027-01-11 17:30"]);
    expect(at({ ...base, every: "MONTH", day: -1 })).toEqual(["2026-12-31 09:00", "2027-01-31 09:00", "2027-02-28 09:00"]);
    expect(at({ ...base, every: "MONTH", day: 30, from: day("2027-01-01") })).toEqual(["2027-01-30 09:00", "2027-02-28 09:00", "2027-03-30 09:00"]);
    expect(at({ ...base, every: "DAY", n: 1, until: day("2026-12-29") + 20 * 3_600_000 })).toEqual(["2026-12-29 09:00"]);
  });
  it("言葉と直すところ", () => {
    expect(repeatWords({ ...base, n: 2, days: [3, 1] })).toBe("2 週ごとの 月・水 9:00");
    expect(repeatWords({ ...base, every: "MONTH", day: -1, at: "10:30" })).toBe("毎月 末日 10:30");
    expect(repeatProblem(base)).toBe("");
    expect(repeatProblem({ ...base, set: {} })).toBe("題名を入力");
    expect(repeatProblem({ ...base, days: [] })).toContain("曜日");
  });
});
