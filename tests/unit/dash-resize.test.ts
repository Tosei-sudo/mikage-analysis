// パネルの大きさを変える（境目を動かす）: 接しているパネルの辺だけがいっしょに動き、ほかの段は動かない。
import { describe, expect, it } from "vitest";
import {
  COLS, GIVE_MIN, MAX_H, MIN_H, MIN_W, boardSizeOf, compact, freeSpot, layoutValue, moveTo, newLayout, overlaps, panelOf, parseLayout, resizeBy, resizeEdges, resizeTo, rowPx, spanPx, type Panel,
} from "../../src/dash/model";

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

describe("4 倍細かい刻み（1/4 列・1/4 段）", () => {
  it("刻みに合わせて譲る・縮めると空いた分だけ広がる", () => {
    const out = resizeTo(board(), "t1", { w: 6.3, h: 6 });
    expect(at(out)).toMatchObject({ t1: [0, 0, 6.25, 6], c1: [6.25, 0, 5.75, 3], t2: [6.25, 3, 5.75, 3] });
    noOverlap(out);
    expect(at(resizeTo(out, "t1", { w: 5.5, h: 6 }))).toMatchObject({ t1: [0, 0, 5.5, 6], c1: [5.5, 0, 6.5, 3] });
  });

  it("運んだパネルも刻みに。上に詰めるのも 1/4 段ずつ", () => {
    const out = moveTo([panel("a", 0, 0, 6, 2.25), panel("b", 0, 2.25, 6, 2)], "b", { x: 3.1, y: 5, w: 6, h: 2 });
    expect(at(out).b).toEqual([3, 5, 6, 2]);
    expect(at(compact(out)).b).toEqual([3, 2.25, 6, 2]);
  });

  it("空いている所は刻みの途中からでも", () => {
    expect(freeSpot([panel("a", 0, 0, 3.25, 2.5)], 8.75, 2)).toEqual({ x: 3.25, y: 0 });
    expect(freeSpot([panel("a", 0, 0, 3.25, 2.5)], 9, 2)).toEqual({ x: 0, y: 2.5 });
  });

  it("読み込み: 刻みに丸め、整数の配置はそのまま", () => {
    const read = (x: number, y: number, w: number, h: number) => {
      const p = panelOf({ ...panel("a", x, y, w, h) }, 0)!;
      return [p.x, p.y, p.w, p.h];
    };
    expect(read(3, 2, 6, 4)).toEqual([3, 2, 6, 4]);
    expect(read(3.25, 2.5, 6.75, 4.25)).toEqual([3.25, 2.5, 6.75, 4.25]);
    expect(read(3.3, 0.1, 0.2, 0.1)).toEqual([3.25, 0, MIN_W, MIN_H]);
    expect(read(9, 0, 6, 999)).toEqual([6, 0, 6, MAX_H]);
  });
});

describe("どの辺・角からでも", () => {
  it("左の辺: 左隣が譲り、縮めると左隣が広がる。右の辺は動かない", () => {
    const out = resizeEdges(board(), "c1", { left: 5 });
    expect(at(out)).toEqual({ t1: [0, 0, 5, 6], c1: [5, 0, 7, 3], t2: [6, 3, 6, 3], n1: [0, 6, 4, 2], c2: [4, 6, 8, 2] });
    noOverlap(out);
    // t1 の右には t2 も接しているので、c1 だけ縮めても t1 は広がれない
    expect(at(resizeEdges(board(), "c1", { left: 7 }))).toMatchObject({ t1: [0, 0, 6, 6], c1: [7, 0, 5, 3] });
    expect(at(resizeEdges(board(), "c2", { left: 5 }))).toMatchObject({ n1: [0, 6, 5, 2], c2: [5, 6, 7, 2] });
  });

  it("左の辺: 左隣は GIVE_MIN 列まで、画面の端で止まる", () => {
    expect(at(resizeEdges(board(), "c2", { left: -3 }))).toMatchObject({ n1: [0, 6, GIVE_MIN, 2], c2: [GIVE_MIN, 6, COLS - GIVE_MIN, 2] });
    expect(at(resizeEdges(board(), "t1", { left: -3 })).t1).toEqual([0, 0, 6, 6]);
  });

  it("上の辺: 上のパネルが GIVE_MIN 段まで譲る。その先へは広がらない", () => {
    expect(at(resizeEdges(board(), "t2", { top: 2.5 }))).toMatchObject({ c1: [6, 0, 6, 2.5], t2: [6, 2.5, 6, 3.5] });
    const out = resizeEdges(board(), "t2", { top: 0 });
    expect(at(out)).toMatchObject({ c1: [6, 0, 6, GIVE_MIN], t2: [6, GIVE_MIN, 6, 6 - GIVE_MIN] });
    noOverlap(out);
  });

  it("上の辺を下げると、接していた上のパネルが伸びる", () => {
    expect(at(resizeEdges(board(), "t2", { top: 4 }))).toMatchObject({ c1: [6, 0, 6, 4], t2: [6, 4, 6, 2] });
    // t1 は c2 の上にもかかるが、n1 の上なので伸びない
    expect(at(resizeEdges(board(), "c2", { top: 7 }))).toMatchObject({ t1: [0, 0, 6, 6], c2: [4, 7, 8, 1] });
  });

  it("左上の角: 左と上をいっしょに。重ならない", () => {
    const out = resizeEdges(board(), "t2", { left: 5.5, top: 2.5 });
    expect(at(out)).toMatchObject({ t1: [0, 0, 5.5, 6], t2: [5.5, 2.5, 6.5, 3.5], c1: [6, 0, 6, 2.5] });
    noOverlap(out);
  });

  it("高さは MAX_H 段まで（保存で切られる高さにしない）: 上の辺を上げても、隣が空いた段へ伸びても", () => {
    const tall = [panel("a", 0, 0, 12, 60), panel("b", 0, 60, 12, 90), panel("c", 0, 150, 12, 90)];
    expect(at(resizeEdges(tall, "b", { top: 20 }))).toMatchObject({ a: [0, 0, 12, 50], b: [0, 50, 12, MAX_H] });
    expect(at(resizeEdges(tall, "b", { top: 145 })).a).toEqual([0, 0, 12, MAX_H]);
    expect(at(resizeEdges(tall, "b", { bottom: 65 })).c).toEqual([0, 140, 12, MAX_H]);
    // どの並びも、保存して読み直して同じ高さ
    for (const e of [{ top: 20 }, { top: 145 }, { bottom: 65 }]) {
      const out = compact(resizeEdges(tall, "b", e));
      expect(at(parseLayout(JSON.parse(JSON.stringify(layoutValue({ ...newLayout(), panels: out })))).panels)).toEqual(at(out));
    }
  });

  it("数で決める: 右の端にあるパネルは左へ広がる", () => {
    expect(at(resizeBy(board(), "t1", { w: 6.5 }))).toMatchObject({ t1: [0, 0, 6.5, 6], c1: [6.5, 0, 5.5, 3] });
    expect(at(resizeBy(board(), "c1", { w: 7 }))).toMatchObject({ t1: [0, 0, 5, 6], c1: [5, 0, 7, 3] });
    expect(at(resizeBy(board(), "t1", { h: 5.5 })).t1).toEqual([0, 0, 6, 5.5]);
  });
});

describe("画面全体の大きさ", () => {
  it("標準と同じものは残さない・範囲に収める・読めないものは落とす", () => {
    expect(boardSizeOf({ width: 1600, row: 56, gap: 8 })).toEqual({ width: 1600 });
    expect(boardSizeOf({ width: 10, row: 500, gap: -1 })).toEqual({ width: 640, row: 200, gap: 0 });
    expect(boardSizeOf({ width: "1600", row: null })).toBeUndefined();
    expect(boardSizeOf(3)).toBeUndefined();
  });

  it("保存して読み直しても同じ", () => {
    const l = { ...newLayout(), size: { width: 1920, gap: 12 }, panels: [panel("a", 0.25, 0, 6.75, 3.5)] };
    const back = parseLayout(JSON.parse(JSON.stringify(layoutValue(l))));
    expect(back.size).toEqual({ width: 1920, gap: 12 });
    expect(at(back.panels).a).toEqual([0.25, 0, 6.75, 3.5]);
    expect("size" in layoutValue(newLayout())).toBe(false);
  });

  it("段の高さと間・縦の px", () => {
    expect(rowPx("scroll", 900, 10, { row: 80 })).toBe(80);
    // 10 段と 9 つの間（16 px）で 800 px に収まる
    const px = rowPx("fit", 800, 10, { gap: 16 });
    expect(px * 10 + 16 * 9).toBeLessThanOrEqual(800);
    expect((px + 1) * 10 + 16 * 9).toBeGreaterThan(800);
    // 整数の段は今までどおり、刻みの途中でも上下の間は同じ
    expect(spanPx(2, 3, 56, 8)).toEqual({ top: 128, height: 184 });
    const a = spanPx(0, 2.25, 61, 8), b = spanPx(2.25, 1, 61, 8);
    expect(b.top - (a.top + a.height)).toBe(8);
  });
});
