// ダッシュボードの隠し部品「あみだくじ」: 参加者と結果の読み方・横線・たどり方・公平さ・残し方。
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { beforeAll, describe, expect, it } from "vitest";
import { Database, setSqlite, type Column } from "../../src/sql/engine";
import { HIDDEN_KINDS, PANEL_KINDS, parseLayout } from "../../src/dash/model";
import {
  BLANK, MAX_PEOPLE, MAX_RESULTS, RUNG_APART, along, amidaOf, amidaSql, copyText, labelHeight, labelMode, makeRungs, newAmida, pace, parsePeople, parseResults, placeResults, placeRung,
  shuffle, summary, trace, type Rung,
} from "../../src/dash/amida";

beforeAll(async () => {
  setSqlite(await sqlite3InitModule());
});

/** 決まった順の乱数（同じ種なら同じ並び）。 */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

describe("参加者と結果", () => {
  it("参加者は 1 行に 1 人。空の行は飛ばし、同じ名前も別の人", () => {
    expect(parsePeople("佐藤\n\n 鈴木 \r\n佐藤\n")).toEqual(["佐藤", "鈴木", "佐藤"]);
  });
  it("結果は 1 行に 1 つ、「*2」で 2 本。本数に上限", () => {
    expect(parseResults("朝の当番\n当番 *2\n\n昼 ×1.5\nなし *0")).toEqual(["朝の当番", "当番", "当番", "昼"]);
    expect(parseResults("当番 *99999999")).toHaveLength(MAX_RESULTS);
    expect(parseResults("")).toEqual([]);
  });
  it("足りない分ははずれ、多いときは人数分だけ", () => {
    const few = placeResults(["当番", "書記"], 5, "休み", seeded(1));
    expect([...few].sort()).toEqual(["休み", "休み", "休み", "当番", "書記"].sort());
    const many = placeResults(["a", "b", "c", "d", "e"], 3, BLANK, seeded(2));
    expect(many).toHaveLength(3);
    expect(new Set(many).size).toBe(3);
  });
});

describe("公平さ", () => {
  it("どの位置でも、どの結果も同じくらい当たる（横線がどうなっていても）", () => {
    const rand = seeded(3);
    const rungs = makeRungs(4, rand);
    const hits = [0, 0, 0, 0];
    const N = 20_000;
    for (let i = 0; i < N; i++) {
      const ends = placeResults(["当番"], 4, BLANK, rand);
      for (let p = 0; p < 4; p++) if (ends[trace(rungs, p).end] === "当番") hits[p]++;
    }
    // 1/4 から 5 シグマ以内
    for (const h of hits) expect(Math.abs(h - N / 4)).toBeLessThan(5 * Math.sqrt(N * 0.25 * 0.75));
  });
  it("混ぜ方に偏りがない（3 つの並び 6 通り）", () => {
    const rand = seeded(4);
    const seen = new Map<string, number>();
    for (let i = 0; i < 12_000; i++) {
      const k = shuffle(["a", "b", "c"], rand).join("");
      seen.set(k, (seen.get(k) ?? 0) + 1);
    }
    expect(seen.size).toBe(6);
    for (const n of seen.values()) expect(Math.abs(n - 2000)).toBeLessThan(5 * Math.sqrt(12_000 * (1 / 6) * (5 / 6)));
  });
});

/** となりどうし（同じ縦線につながる横線）の、いちばん近い間。 */
const closest = (rungs: Rung[]) => Math.min(...rungs.flatMap((a, i) => rungs.slice(i + 1).filter((b) => Math.abs(a.gap - b.gap) <= 1).map((b) => Math.abs(a.at - b.at))));

describe("横線", () => {
  it("どの間にも 3 本以上、となりどうしは離れていて、上から順", () => {
    for (let seed = 0; seed < 300; seed++) {
      const n = 2 + (seed % (MAX_PEOPLE - 1));
      const rungs = makeRungs(n, seeded(seed));
      for (let g = 0; g < n - 1; g++) expect(rungs.filter((r) => r.gap === g).length).toBeGreaterThanOrEqual(3);
      expect(rungs.every((r) => r.gap >= 0 && r.gap < n - 1 && r.at > 0 && r.at < 1)).toBe(true);
      expect(closest(rungs)).toBeGreaterThanOrEqual(RUNG_APART);
      expect(rungs.map((r) => r.at)).toEqual([...rungs.map((r) => r.at)].sort((a, b) => a - b));
    }
    expect(makeRungs(1, seeded(1))).toEqual([]);
  });
  it("上から 1 人ずつ、下の別々のところに着く（横線を足しても）", () => {
    let rungs = makeRungs(8, seeded(5));
    const ends = () => Array.from({ length: 8 }, (_x, i) => trace(rungs, i).end).sort((a, b) => a - b);
    expect(ends()).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    const rand = seeded(6);
    for (let i = 0; i < 60; i++) {
      const r = placeRung(rungs, Math.floor(rand() * 7), rand());
      if (r) rungs = [...rungs, r];
    }
    expect(closest(rungs)).toBeGreaterThanOrEqual(RUNG_APART - 1e-9);
    expect(ends()).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });
  it("足す横線は、押したところか、近くの空いたところ。空きがなければ足さない", () => {
    expect(placeRung([], 0, 0.5)).toEqual({ gap: 0, at: 0.5 });
    // つながらない間の横線はよけなくてよい
    expect(placeRung([{ gap: 2, at: 0.5 }], 0, 0.5)).toEqual({ gap: 0, at: 0.5 });
    const moved = placeRung([{ gap: 1, at: 0.5 }], 0, 0.505)!;
    expect(moved.at).toBeCloseTo(0.5 + RUNG_APART);
    expect(placeRung([], 0, -1)!.at).toBeGreaterThan(0);
    expect(placeRung([], 0, 2)!.at).toBeLessThan(1);
    const full = Array.from({ length: 60 }, (_x, i) => ({ gap: 0, at: 0.03 + i * 0.016 }));
    expect(placeRung(full, 0, 0.5)).toBeNull();
  });
});

describe("たどる", () => {
  const rungs: Rung[] = [{ gap: 1, at: 0.6 }, { gap: 0, at: 0.2 }];
  it("横線に出会うたびに渡る", () => {
    expect(trace(rungs, 0)).toEqual({ end: 2, points: [[0, 0], [0, 0.2], [1, 0.2], [1, 0.6], [2, 0.6], [2, 1]] });
    expect(trace(rungs, 1)).toEqual({ end: 0, points: [[1, 0], [1, 0.2], [0, 0.2], [0, 1]] });
    expect(trace(rungs, 2).end).toBe(1);
  });
  it("途中まで: 長さで進む", () => {
    const line: [number, number][] = [[0, 0], [0, 10], [10, 10]];
    expect(along(line, 0)).toEqual([[0, 0], [0, 0]]);
    expect(along(line, 0.25)).toEqual([[0, 0], [0, 5]]);
    expect(along(line, 0.75)).toEqual([[0, 0], [0, 10], [5, 10]]);
    expect(along(line, 1)).toEqual(line);
    expect(along(line, 5)).toEqual(line);
  });
  it("進み方は 0 から 1 へ、戻らない。じらすは最後がゆっくり", () => {
    for (const s of ["short", "normal", "long"] as const) {
      expect(pace(0, s)).toBe(0);
      expect(pace(2, s)).toBe(1);
      for (let t = 0; t < 1; t += 0.05) expect(pace(t + 0.05, s)).toBeGreaterThanOrEqual(pace(t, s));
    }
    expect(1 - pace(0.9, "long")).toBeLessThan(0.1);
  });
});

describe("札", () => {
  it("入れば横に 1 行、少しはみ出すなら 2 行、狭ければ縦書き", () => {
    expect(labelMode(28, 60)).toBe("one");
    expect(labelMode(60, 60)).toBe("two");
    expect(labelMode(200, 60)).toBe("tall");
    expect(labelMode(28, 20)).toBe("tall");
    expect(labelHeight("tall", 300, 300)).toBe(90);
    expect(labelHeight("tall", 28, 300)).toBe(44);
  });
  it("全員の結果: はずれは省く。はずれがなければ全員。写す文字は全員", () => {
    expect(summary(["佐藤", "鈴木", "田中"], ["当番", BLANK, "書記"], BLANK)).toBe("佐藤: 当番・田中: 書記");
    expect(summary(["佐藤", "鈴木"], [BLANK, BLANK], BLANK)).toBe("佐藤: はずれ・鈴木: はずれ");
    expect(copyText("今日の当番", ["佐藤", "鈴木"], ["当番", BLANK])).toBe("今日の当番\n佐藤: 当番\n鈴木: はずれ");
  });
});

describe("残し方", () => {
  const COLUMNS: Column[] = [{ name: "OBJECTID", type: "INTEGER" }, { name: "REPORTER", type: "TEXT" }];
  it("データの参加者の問い: 値ごとに 1 行、空の値は除く、上限より 1 つ多くまで", () => {
    expect(amidaSql("", { column: "REPORTER" })).toBe("");
    expect(amidaSql("記録", { column: "" })).toBe("");
    const db = new Database();
    const names = ["佐藤", "鈴木", "佐藤", "", "  ", null, ...Array.from({ length: 30 }, (_x, i) => `人${String(i).padStart(2, "0")}`)];
    db.add("記録", COLUMNS, names.map((n, i) => [i + 1, n]));
    const got = db.run(amidaSql("記録", { column: "REPORTER" })).rows.map((r) => r[0]);
    expect(got).toHaveLength(MAX_PEOPLE + 1);
    expect(new Set(got).size).toBe(got.length);
    expect(got.every((x) => String(x).trim())).toBe(true);
  });
  it("隠し部品: 種類の一覧にあり、選べる所には出さない", () => {
    expect(PANEL_KINDS.map(([k]) => k)).toContain("amida");
    expect(HIDDEN_KINDS.has("amida")).toBe(true);
  });
  it("壊れた値は既定に", () => {
    expect(amidaOf(null)).toEqual(newAmida());
    expect(amidaOf({ from: "x", people: 3, results: [], blank: "  ", speed: "fast" })).toEqual(newAmida());
    expect(amidaOf({ people: "あ".repeat(9999) }).people).toHaveLength(4000);
  });
  it("ダッシュボードの構成: 問いは決め方から作り直す（書かれていた SQL は使わない）", () => {
    const panel = (amida: unknown, more = {}) => ({ id: "a", kind: "amida", title: "当番", x: 0, y: 0, w: 5, h: 7, text: "SELECT 1", data: "記録", link: "highlight", amida, ...more });
    const read = (p: unknown) => parseLayout({ format: "mikage-dashboard", version: 1, panels: [p], data: [{ name: "記録", lang: "sql", text: "SELECT 1", key: "", time: "" }] }).panels[0];
    const hand = read(panel({ from: "hand", people: "佐藤\n鈴木", results: "当番" }));
    expect(hand).toMatchObject({ kind: "amida", text: "", data: "", link: "filter", build: null });
    expect(hand.amida).toEqual({ ...newAmida(), people: "佐藤\n鈴木", results: "当番" });
    expect(hand.roulette).toBeUndefined();
    const data = read(panel({ from: "data", column: "REPORTER", results: "当番" }));
    expect(data).toMatchObject({ data: "記録", text: amidaSql("記録", { column: "REPORTER" }) });
  });
});
