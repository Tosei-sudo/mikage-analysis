// 分類名(名前): MIKAGE の mikage/tests/test_obs_thing_title.py と同じ表（決まりを変えるときは両方）。
import { afterEach, describe, expect, it } from "vitest";
import { obsColumns, obsRows } from "../../src/dash/obs";
import { taxClassOf } from "../../src/dash/trees";
import { ClassNames, setClassNames, titleOf } from "../../src/obs/title";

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

  // 船舶は派生型を、航空機は型式と改修を、上の分類の名前を付けて呼ぶ（上の分類名も表示。2026-12-26）。無人機の枝は階層の名前が別、車両は印なし
  const taxonomy = [
    ["船舶", "大分類,級,派生型", "派生型"], ["船舶 > あさひ級 > 改良型", "", ""],
    ["航空機", "大分類,機種,型式,改修", "型式,改修"], ["航空機 > 無人機", "大分類,種別,型式", ""], ["車両", "大分類、車種、型式", null],
  ].map(([path, levels, parentNameLevels], i) => taxClassOf({ path, levels, parentNameLevels }, i)!);
  afterEach(() => setClassNames(new ClassNames()));

  it.each([
    ["船舶 > あさひ級 > 改良型", "しらぬい", "あさひ級 改良型(しらぬい)"],
    ["船舶 > あさひ級 > 改良型", "", "あさひ級 改良型"],
    ["船舶 > あさひ級 > 改良型", "改良型", "あさひ級 改良型"],
    // 連続記録の 1 つ: 分類名の入った名前の前に、上の分類名
    ["船舶 > あさひ級 > 改良型", "改良型-1", "あさひ級 改良型-1"],
    ["船舶 > あさひ級 > 改良型", "あさひ級 改良型-1", "あさひ級 改良型-1"],
    // 印のない階層。分類体系に（まだ）ない分類は、その階層として
    ["船舶 > あさひ級", "あさひ", "あさひ級(あさひ)"],
    ["船舶 > もがみ級 > 後期型", "ゆうべつ", "もがみ級 後期型(ゆうべつ)"],
    // 分類名に上の分類名が入っている。上の分類の階層もそうなら、さらに上も
    ["航空機 > F-15 > F-15J", "", "F-15J"],
    ["航空機 > F-15 > F-15J > 近代化", "801", "F-15J 近代化(801)"],
    // 階層の名前は、いちばん近い上の分類のもの
    ["航空機 > 無人機 > 改良型", "", "改良型"],
    ["車両 > トラック > 改良型", "", "改良型"],
    ["", "かが", "かが"],
  ])("上の分類名も表示する階層: %s・%s → %s", (kind, name, said) => {
    setClassNames(new ClassNames(taxonomy));
    expect(titleOf(kind, name)).toBe(said);
  });

  it("地図の名札も、読んだ分類体系の呼び方で（読む前は分類名だけ）", () => {
    const columns = ["OBJECT_NAME", "KIND", "PRESENT"];
    const titles = () => obsRows(columns, [["しらぬい", "船舶 > あさひ級 > 改良型", 1]], obsColumns(columns)).map((o) => o.title);
    expect(titles()).toEqual(["改良型(しらぬい)"]);
    setClassNames(new ClassNames(taxonomy));
    expect(titles()).toEqual(["あさひ級 改良型(しらぬい)"]);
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
