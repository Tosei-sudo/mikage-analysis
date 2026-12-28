// 新規チケットの「文章から仮入力」の決まり（src/tickets/from-text/draft.ts）。
import { describe, expect, it } from "vitest";
import { type DraftAnswer, NOTHING, asksOf, better, filled, moved, touched, undone } from "../../src/tickets/from-text/draft";
import { dayValue } from "../../src/tickets/model";

const ANSWER: DraftAnswer = {
  set: { title: "E305 が出て保存できません", body: "E305 が出て保存できません。12/29 までに。", kind: "K1", priority: "HIGH", due: "2026-12-29", errorCode: "E305" },
  read: [{ field: "title", words: "最初の文" }, { field: "body", words: "" }, { field: "kind", words: "エラー" }, { field: "due", words: "12/29 までに" }, { field: "priority", words: "急ぎ" }, { field: "errorCode", words: "E305" }],
  dropped: ["お疲れ様です。"], notes: [],
};
const all = () => true;
const PASTED = { ...NOTHING, text: "文章" };

describe("文章から仮入力", () => {
  it("空の欄に入れ、期限はその日の終わりに。読み取りは欄の順", () => {
    const { set, pasted } = filled({}, PASTED, ANSWER, all);
    expect(set).toEqual({ title: "E305 が出て保存できません", body: "E305 が出て保存できません。12/29 までに。", kind: "K1", priority: "HIGH", due: dayValue("2026-12-29", true), errorCode: "E305" });
    expect(pasted.read.map((r) => r.field)).toEqual(["kind", "title", "body", "priority", "due", "errorCode"]);
    expect(pasted.put).toEqual(pasted.read.map((r) => r.field));
    expect(pasted.dropped).toEqual(["お疲れ様です。"]);
    expect(pasted.text).toBe("文章");
  });

  it("人が入れた欄は変えず、入れられない欄は出さない", () => {
    const { set, pasted } = filled({ title: "自分の題名", body: "自分の内容", labels: ["本番"] }, PASTED, ANSWER, (f) => f !== "priority" && f !== "due");
    expect(set).toEqual({ title: "自分の題名", body: "自分の内容", labels: ["本番"], kind: "K1", errorCode: "E305" });
    expect(pasted.read.filter((r) => r.kept).map((r) => r.field)).toEqual(["title", "body"]);
    expect(pasted.put).toEqual(["kind", "errorCode"]);
    expect(pasted.dropped).toEqual([]);
  });

  it("もう一度: 触っていない欄は入れ替え、触った欄は残す", () => {
    const one = filled({}, PASTED, ANSWER, all);
    const set = { ...one.set, title: "直した題名" };
    const two = filled(set, touched(one.pasted, { title: "直した題名" })!, { set: { title: "別", body: "別の内容", kind: "K2" }, read: [{ field: "title", words: "件名" }, { field: "body", words: "" }, { field: "kind", words: "ほしい" }], dropped: [], notes: [] }, all);
    expect(two.set).toEqual({ title: "直した題名", body: "別の内容", kind: "K2" });
  });

  it("元に戻す: 仮入力のままの欄だけを空に", () => {
    const { set, pasted } = filled({ labels: ["本番"] }, PASTED, ANSWER, all);
    expect(undone({ ...set, priority: "LOW" }, touched(pasted, { priority: "LOW" })!)).toEqual({ labels: ["本番"], priority: "LOW" });
  });

  it("生成 AI の種類と題名に差し替える。待つ間に触った欄は変えない", () => {
    const { set, pasted } = filled({}, PASTED, ANSWER, all);
    expect(asksOf(set, pasted)).toEqual({ kind: true, title: true });
    const ai = better(set, pasted, { kind: "K3", title: "保存で E305" });
    expect([ai.set.kind, ai.set.title]).toEqual(["K3", "保存で E305"]);
    expect(ai.pasted.read.slice(0, 2)).toEqual([{ field: "kind", value: "K3", words: "", ai: true }, { field: "title", value: "保存で E305", words: "", ai: true }]);
    const typed = better({ ...set, title: "直した題名" }, touched(pasted, { title: "直した題名" })!, { kind: "K3", title: "保存で E305" });
    expect([typed.set.kind, typed.set.title]).toEqual(["K3", "直した題名"]);
    expect(better(set, pasted, { title: "" }).set.title).toBe("E305 が出て保存できません"); // 使えない題名なら、はじめの文のまま
  });

  it("件名のある文章は題名を聞かず、人が決めた種類は聞かない", () => {
    const { set, pasted } = filled({ kind: "K2" }, PASTED, { ...ANSWER, read: [{ field: "title", words: "件名" }, { field: "kind", words: "エラー" }] }, all);
    expect(asksOf(set, pasted)).toEqual({ kind: false, title: false });
  });

  it("プロジェクトを替えたら、なくなった欄の読み取りも外す", () => {
    const { set, pasted } = filled({}, PASTED, ANSWER, all);
    const { kind: _k, ...rest } = set;
    expect(moved(pasted, rest)!.read.map((r) => r.field)).not.toContain("kind");
    expect(moved(pasted, rest)!.put).not.toContain("kind");
    expect(moved(undefined, rest)).toBeUndefined();
  });
});
