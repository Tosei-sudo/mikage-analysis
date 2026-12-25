// 分類名(名前): MIKAGE の mikage/tests/test_obs_thing_title.py と同じ表（決まりを変えるときは両方）。
import { describe, expect, it } from "vitest";
import { obsColumns, obsRows } from "../../src/dash/obs";
import { titleOf } from "../../src/obs/title";

describe("対象物の言い方（分類名(名前)）", () => {
  it.each([
    ["船舶 > 護衛艦 > いずも型", "かが", "いずも型(かが)"],
    ["船舶>護衛艦", " かが ", "護衛艦(かが)"],
    ["船舶", "かが", "船舶(かが)"],
    // 自分の名前がない: 空・分類の名前のまま・上の分類の名前（あとで分類を細かくした）・「対象物」
    ["船舶 > 支援船", "", "支援船"],
    ["船舶 > 支援船", "支援船", "支援船"],
    ["船舶 > 護衛艦 > いずも型", "護衛艦", "いずも型"],
    ["船舶 > 支援船", "対象物", "支援船"],
    // 名前に分類名が入っている
    ["車両 > 乗用車", "乗用車-12", "乗用車-12"],
    ["建物 > 格納庫", "第3格納庫", "第3格納庫"],
    ["船舶 > 護衛艦 > いずも型", "いずも", "いずも型(いずも)"],
    // 種別がない
    ["", "かが", "かが"],
    ["", "", ""],
  ])("%s・%s → %s", (kind, name, said) => {
    expect(titleOf(kind, name)).toBe(said);
  });

  it("名前の列がなければ分類名だけ（ID は出さない）。分類もなければ ID", () => {
    const columns = ["OBJECT_ID", "KIND", "PRESENT"];
    const list = obsRows(columns, [["T1", "船舶 > 支援船", 1], ["T2", "", 1]], obsColumns(columns));
    expect(list.map((o) => [o.name, o.title])).toEqual([["T1", "支援船"], ["T2", "T2"]]);
  });

  it("分類の既知の個体は、個体の名前で", () => {
    const columns = ["MEMBER_ID", "OBJECT_NAME", "KIND", "PRESENT"];
    const list = obsRows(columns, [["m1", "かが?", "船舶 > 護衛艦 > いずも型", 1]], obsColumns(columns), new Map([["m1", "かが"]]));
    expect(list.map((o) => o.title)).toEqual(["いずも型(かが)"]);
  });
});
