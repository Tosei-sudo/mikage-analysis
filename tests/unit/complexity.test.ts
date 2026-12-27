// 分岐の数の台帳（scripts/complexity.mjs）の決まり: 増えたら失敗、減った・移った・なくなったは知らせるだけ。
import { describe, expect, it } from "vitest";
import { compare, nameBefore, tableOf } from "../../scripts/complexity.mjs";

const LEDGER = { "src/a.ts#build": 80, "src/a.ts#draw": 40, "src/b.ts#forEach(…)": 41 };

describe("分岐の数の台帳", () => {
  it("今と同じなら何もない", () => {
    expect(compare(LEDGER, { ...LEDGER })).toEqual({ raised: [], lowered: [], moved: [], gone: [] });
  });
  it("台帳にない関数・台帳より増えた関数は失敗", () => {
    expect(compare(LEDGER, { ...LEDGER, "src/a.ts#draw": 41, "src/c.ts#fresh": 31 }).raised).toEqual([
      { key: "src/a.ts#draw", value: 41, was: 40 }, { key: "src/c.ts#fresh", value: 31, was: null },
    ]);
  });
  it("減った・なくなったは知らせるだけ", () => {
    expect(compare(LEDGER, { "src/a.ts#build": 60, "src/b.ts#forEach(…)": 41 })).toEqual({
      raised: [], lowered: [{ key: "src/a.ts#build", value: 60, was: 80 }], moved: [], gone: [{ key: "src/a.ts#draw", was: 40 }],
    });
  });
  it("別のファイルに移った同じ名前の関数は、増えていなければ失敗にしない", () => {
    const { "src/a.ts#build": was, ...rest } = LEDGER;
    expect(compare(LEDGER, { ...rest, "src/a/build.ts#build": 70 })).toMatchObject({ raised: [], moved: [{ from: "src/a.ts#build", was, value: 70 }], gone: [] });
    expect(compare(LEDGER, { ...rest, "src/a/build.ts#build": 81 }).raised).toHaveLength(1);
    // 元が残っていれば、移ったのではなく増えた
    expect(compare(LEDGER, { ...LEDGER, "src/a/build.ts#build": 70 }).raised).toHaveLength(1);
  });
  it("同じファイルの同じ名前は、大きい順に番号を付ける", () => {
    const f = (name: string, value: number) => ({ file: "src/a.ts", name, value, line: 1 });
    expect(tableOf([f("map(…)", 31), f("draw", 40), f("map(…)", 35)])).toEqual({ "src/a.ts#draw": 40, "src/a.ts#map(…)": 35, "src/a.ts#map(…) (2)": 31 });
  });
  it("名前のない関数は、手前の文から呼び名を決める", () => {
    expect(["  const fitOne = ", "  const cells: (l: Line) => ReactNode = ", "rows.forEach(", "onChange={", "  load: async ", "return "].map(nameBefore))
      .toEqual(["fitOne", "cells", "forEach(…)", "onChange", "load", "（名前なし）"]);
  });
});
