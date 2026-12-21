// パネルの大きさを変える（境目を動かす）: 接しているパネルの辺だけがいっしょに動き、ほかの段は動かない。
import { describe, expect, it } from "vitest";
import { COLS, GIVE_MIN, overlaps, resizeTo, type Panel } from "../../src/dash/model";

const panel = (id: string, x: number, y: number, w: number, h: number, extra: Partial<Panel> = {}): Panel => ({
  id, kind: "table", title: id, x, y, w, h, lang: "sql", text: "SELECT 1", chart: null, map: [], number: null, body: "", script: "", pick: null, data: "", link: "filter", build: null, ...extra,
});
const at = (ps: Panel[]) => Object.fromEntries(ps.map((p) => [p.id, [p.x, p.y, p.w, p.h]]));
const noOverlap = (ps: Panel[]) => {
  for (const p of ps) for (const q of ps) if (p !== q) expect(overlaps(p, q), `${p.id} と ${q.id}`).toBe(false);
};

// 左に大きな表、右に 2 段、下に 2 つ（再現に使った並び）
const board = () => [panel("t1", 0, 0, 6, 6), panel("c1", 6, 0, 6, 3), panel("t2", 6, 3, 6, 3), panel("n1", 0, 6, 4, 2), panel("c2", 4, 6, 8, 2)];

describe("大きさを変える（境目を動かす）", () => {
  it("右へ広げると右隣が細くなる（下の段へ飛ばない）", () => {
    const out = resizeTo(board(), "t1", { w: 7, h: 6 });
    expect(at(out)).toEqual({ t1: [0, 0, 7, 6], c1: [7, 0, 5, 3], t2: [7, 3, 5, 3], n1: [0, 6, 4, 2], c2: [4, 6, 8, 2] });
    noOverlap(out);
  });

  it("右隣は GIVE_MIN 列まで譲り、その先へは広がらない", () => {
    const out = resizeTo(board(), "t1", { w: 12, h: 6 });
    expect(at(out).t1).toEqual([0, 0, COLS - GIVE_MIN, 6]);
    expect(at(out).c1).toEqual([COLS - GIVE_MIN, 0, GIVE_MIN, 3]);
    noOverlap(out);
  });

  it("縮めると、接していた右隣が空いた分だけ広がる", () => {
    const out = resizeTo(board(), "t1", { w: 5, h: 6 });
    expect(at(out)).toMatchObject({ t1: [0, 0, 5, 6], c1: [5, 0, 7, 3], t2: [5, 3, 7, 3] });
  });

  it("右の端では左へずれない（12 列で止まる）", () => {
    const out = resizeTo([panel("a", 6, 0, 6, 2)], "a", { w: 9, h: 3 });
    expect(at(out).a).toEqual([6, 0, 6, 3]);
  });

  it("下へ伸ばすと下のパネルが低くなる。譲りきったパネルは下へずれる", () => {
    const tall = [panel("a", 0, 0, 6, 3), panel("b", 6, 0, 6, 3), panel("d", 0, 3, 12, 4)];
    expect(at(resizeTo(tall, "a", { w: 6, h: 4 }))).toEqual({ a: [0, 0, 6, 4], b: [6, 0, 6, 3], d: [0, 4, 12, 3] });
    // 2 段のパネルはもう譲れない → 下へずれる（横のパネルは動かない）
    const out = resizeTo(board(), "t1", { w: 6, h: 7 });
    expect(at(out)).toEqual({ t1: [0, 0, 6, 7], c1: [6, 0, 6, 3], t2: [6, 3, 6, 3], n1: [0, 7, 4, 2], c2: [4, 7, 8, 2] });
    noOverlap(out);
  });

  it("下へずらしたパネルに重なるものは、さらに下へ（順番は変えない）", () => {
    const out = resizeTo([panel("a", 0, 0, 6, 2), panel("b", 0, 2, 6, 2), panel("c", 0, 4, 6, 3), panel("e", 6, 0, 6, 9)], "a", { w: 6, h: 4 });
    expect(at(out)).toEqual({ a: [0, 0, 6, 4], b: [0, 4, 6, 2], c: [0, 6, 6, 3], e: [6, 0, 6, 9] });
    noOverlap(out);
  });

  it("上へ縮めると、接していた下のパネルが空いた段へ伸びる（ほかと重なるところへは伸びない）", () => {
    const out = resizeTo(board(), "t1", { w: 6, h: 5 });
    // n1 は t1 の下だけ → 伸びる。c2 は t2 の下にもかかる → t2 のところは空かないので、そのまま
    expect(at(out)).toEqual({ t1: [0, 0, 6, 5], c1: [6, 0, 6, 3], t2: [6, 3, 6, 3], n1: [0, 5, 4, 3], c2: [4, 6, 8, 2] });
    noOverlap(out);
  });

  it("斜めに広げる: 右隣は細く、下は低く。重ならない", () => {
    const ps = [panel("a", 0, 0, 6, 3), panel("b", 6, 0, 6, 3), panel("d", 0, 3, 12, 3)];
    const out = resizeTo(ps, "a", { w: 7, h: 4 });
    expect(at(out)).toEqual({ a: [0, 0, 7, 4], b: [7, 0, 5, 3], d: [0, 4, 12, 2] });
    noOverlap(out);
  });

  it("押したときの並びから毎回求める（行き過ぎて戻すと元どおり）", () => {
    const from = board();
    resizeTo(from, "t1", { w: 11, h: 9 });
    expect(at(resizeTo(from, "t1", { w: 6, h: 6 }))).toEqual(at(from));
  });

  it("上の欄・タブに重ねたパネルは格子の外（そのまま残す）", () => {
    const out = resizeTo([...board(), panel("s", 0, 0, 3, 2, { kind: "selector", dock: "top" })], "t1", { w: 7, h: 6 });
    expect(out.find((p) => p.id === "s")).toMatchObject({ x: 0, y: 0, dock: "top" });
  });
});
