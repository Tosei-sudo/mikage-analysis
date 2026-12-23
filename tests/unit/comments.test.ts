// ダッシュボードのコメント（2026-12-23 tsudo「4つとも作る」）の決まり: 話に分ける・未対応の数・付いたところ・書いたときの表示。
import { describe, expect, it } from "vitest";
import { type Comment, initialOf, markOf, openCounts, placeOf, shownThreads, stateWords, threadsOf, viewStateFrom, viewStateOf } from "../../src/dash/comments";
import type { Panel } from "../../src/dash/model";

const c = (id: string, at: number, x: Partial<Comment> = {}): Comment =>
  ({ id, panel: "", panelTitle: "", parent: "", body: id, state: null, author: "suzuki", mine: false, at, doneBy: "", doneAt: null, canDelete: false, ...x });
const NOW = Date.UTC(2026, 11, 23, 3, 0, 0);
const DAY = 86_400_000;

describe("コメント", () => {
  const list = [c("a", 1, { panel: "p1" }), c("b", 2), c("a1", 3, { panel: "p1", parent: "a" }), c("d", 4, { panel: "p1", doneAt: 5, doneBy: "tanaka" }), c("x1", 6, { panel: "p2", parent: "消えた" })];

  it("話に分ける: 返信は最初のコメントの下に。動きの新しい話が先", () => {
    const t = threadsOf(list);
    expect(t.map((x) => [x.first.id, x.replies.map((r) => r.id)])).toEqual([["x1", []], ["d", []], ["a", ["a1"]], ["b", []]]);
    // 1 つの話に 1 件（返信・対応済みは数えない）
    expect([...openCounts(t)]).toEqual([["p2", 1], ["p1", 1], ["", 1]]);
    expect(shownThreads(t, null, false).map((x) => x.first.id)).toEqual(["x1", "a", "b"]);
    expect(shownThreads(t, "p1", true).map((x) => x.first.id)).toEqual(["d", "a"]);
    expect(shownThreads(t, "", true).map((x) => x.first.id)).toEqual(["b"]);
  });

  it("付いたところ: 今の題。なくなったパネルは書いたときの題", () => {
    const panels = [{ id: "p1", title: "件数" }] as Panel[];
    const at = (panel: string, panelTitle = "") => placeOf({ panel, panelTitle }, panels, (p) => p.title);
    expect(at("")).toEqual({ title: "画面全体", gone: false });
    expect(at("p1", "前の題")).toEqual({ title: "件数", gone: false });
    expect(at("p9", "前の題")).toEqual({ title: "前の題", gone: true });
  });

  it("書いたときの表示: 期間・条件・選択の言葉", () => {
    const s = viewStateOf({ period: "30d", values: { 港: "千葉港" }, sels: [] }, ["種類 = 貨物船"], NOW)!;
    expect(s).toMatchObject({ period: "30d", range: ["2026-11-24", "2026-12-23"], words: ["千葉港", "種類 = 貨物船"] });
    expect(stateWords(s, NOW)).toBe("直近 30 日・千葉港・種類 = 貨物船");
    expect(markOf(s, NOW)).toMatchObject({ period: "30d", values: { 港: "千葉港" } });
    // 何も絞っていなければ残さない。「すべて」だけは戻せるように残すが、札は出さない
    expect(viewStateOf({ values: {}, sels: [] }, [], NOW)).toBeUndefined();
    expect(stateWords(viewStateOf({ period: "all", values: {}, sels: [] }, [], NOW) ?? null, NOW)).toBe("");
  });

  it("動く期間は、あとの日に見ると書いたときの日付で戻す", () => {
    const s = viewStateOf({ period: "30d", values: {}, sels: [] }, [], NOW)!;
    expect(stateWords(s, NOW + 5 * DAY)).toBe("直近 30 日（11/24〜12/23）");
    expect(markOf(s, NOW + 5 * DAY).period).toBe("2026-11-24~2026-12-23");
    const fixed = viewStateOf({ period: "2026-12-01~2026-12-10", values: {}, sels: [] }, [], NOW)!;
    expect(stateWords(fixed, NOW + 5 * DAY)).toBe("2026-12-01〜2026-12-10");
    expect(markOf(fixed, NOW + 5 * DAY).period).toBe("2026-12-01~2026-12-10");
  });

  it("表から読んだもの: 読めないところは落とす", () => {
    const s = viewStateOf({ period: "7d", values: { 港: "千葉港" }, sels: [{ panel: "p1", dims: ["種類"], tuples: [["貨物船"]], label: "貨物船" }] }, ["貨物船"], NOW)!;
    expect(viewStateFrom(JSON.parse(JSON.stringify(s)))).toEqual(s);
    expect(viewStateFrom(null)).toBeNull();
    expect(viewStateFrom({ values: 5, sels: "x", words: [1, "a"], range: ["x"] })).toEqual({ values: {}, sels: [], words: ["a"] });
  });

  it("頭文字の丸", () => {
    expect([initialOf("suzuki"), initialOf(" 鈴木"), initialOf("")]).toEqual(["S", "鈴", "?"]);
  });
});
