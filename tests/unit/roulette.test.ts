// ダッシュボードの隠し部品「ルーレット」: 隠しコマンド・候補の読み方・重み・止まる位置・色・残し方。
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { beforeAll, describe, expect, it } from "vitest";
import { Database, setSqlite, type Column } from "../../src/sql/engine";
import { HIDDEN_KINDS, PANEL_KINDS, parseLayout } from "../../src/dash/model";
import {
  MAX_SLICES, SECRET, WEIGHT_COLUMN, ease, fairRandom, fitLabel, parseItems, pickIndex, rouletteOf, rouletteSql, secretStep, sliceAngles, sliceAt, sliceColors, slicesOfAnswer, stopAt,
} from "../../src/dash/roulette";

beforeAll(async () => {
  setSqlite(await sqlite3InitModule());
});

describe("隠しコマンド", () => {
  const type = (codes: readonly string[], from: string[] = []) => {
    let typed = from;
    let open = false;
    for (const c of codes) ({ typed, open } = secretStep(typed, c));
    return open;
  };
  it("↑↑↓↓←→←→BA でそろう（前に余計なキーがあっても）", () => {
    expect(type(SECRET)).toBe(true);
    expect(type(["KeyX", "ArrowUp", ...SECRET])).toBe(true);
    expect(type(["ArrowUp", "ArrowUp", "ArrowUp", ...SECRET.slice(2)])).toBe(true);
  });
  it("順番が違う・途中で止めたものはそろわない", () => {
    expect(type(SECRET.slice(0, 9))).toBe(false);
    expect(type([...SECRET.slice(0, 8), "KeyA", "KeyB"])).toBe(false);
    expect(type([...SECRET.slice(0, 5), "KeyX", ...SECRET.slice(5)])).toBe(false);
  });
  it("覚えるのは最後の 10 キーだけ", () => {
    expect(secretStep(Array(30).fill("KeyX"), "KeyY").typed).toHaveLength(SECRET.length);
  });
});

describe("候補", () => {
  it("手で書いた候補: 空の行は飛ばし、*2・×2・全角 ＊２ で重み、同じ名前は足す", () => {
    expect(parseItems("佐藤\n\n 鈴木 \n田中 *2\n高橋×1.5\n伊藤 ＊２\n佐藤 * 3\nゼロ *0")).toEqual([
      { label: "佐藤", weight: 4 }, { label: "鈴木", weight: 1 }, { label: "田中", weight: 2 }, { label: "高橋", weight: 1.5 }, { label: "伊藤", weight: 2 },
    ]);
  });
  it("名前の中の * はそのまま（数で終わるときだけ重み）", () => {
    expect(parseItems("A*B\n2*3*4")).toEqual([{ label: "A*B", weight: 1 }, { label: "2*3", weight: 4 }]);
  });
  it(`扇は ${MAX_SLICES} まで`, () => {
    expect(parseItems(Array.from({ length: MAX_SLICES + 20 }, (_x, i) => `候補${i}`).join("\n"))).toHaveLength(MAX_SLICES);
  });
  it("データの列から: 値ごとの件数・列の合計。空の値と 0 以下は外す", () => {
    const d = new Database();
    const cols: Column[] = [{ name: "記録者", type: "TEXT" }, { name: "件", type: "INTEGER" }];
    d.add("記録", cols, [["佐藤", 2], ["佐藤", 3], ["鈴木", 1], [null, 9], ["  ", 4], ["田中", 0]]);
    const count = d.run(rouletteSql("記録", { column: "記録者", weigh: "count", of: "" }));
    expect(count.columns).toEqual(["記録者", WEIGHT_COLUMN]);
    expect(slicesOfAnswer(count.columns, count.rows, "count")).toEqual([{ label: "佐藤", weight: 2, row: 0 }, { label: "田中", weight: 1, row: 1 }, { label: "鈴木", weight: 1, row: 2 }]);
    const sum = d.run(rouletteSql("記録", { column: "記録者", weigh: "sum", of: "件" }));
    expect(slicesOfAnswer(sum.columns, sum.rows, "sum").map((x) => [x.label, x.weight])).toEqual([["佐藤", 5], ["鈴木", 1]]);
    expect(slicesOfAnswer(sum.columns, sum.rows, "").map((x) => x.weight)).toEqual([1, 1, 1]);
  });
  it("列なし・データなしは問いなし", () => {
    expect(rouletteSql("", { column: "A", weigh: "", of: "" })).toBe("");
    expect(rouletteSql("記録", { column: "", weigh: "", of: "" })).toBe("");
  });
});

describe("当たりと止まる位置", () => {
  it("重みに比例して選ぶ", () => {
    expect(pickIndex([1, 1, 2], 0)).toBe(0);
    expect(pickIndex([1, 1, 2], 0.49)).toBe(1);
    expect(pickIndex([1, 1, 2], 0.5)).toBe(2);
    expect(pickIndex([1, 1, 2], 0.999999)).toBe(2);
    expect(pickIndex([0, 3, 0], 0.7)).toBe(1);
    expect(pickIndex([], 0.3)).toBe(-1);
    expect(pickIndex([0, 0], 0.3)).toBe(-1);
  });
  it("乱数は 0 以上 1 未満で偏らない（10 万回で 4 つの候補がおよそ等しく）", () => {
    const n = [0, 0, 0, 0];
    for (let i = 0; i < 100_000; i++) {
      const r = fairRandom();
      expect(r >= 0 && r < 1).toBe(true);
      n[pickIndex([1, 1, 1, 1], r)]++;
    }
    for (const x of n) expect(Math.abs(x - 25_000)).toBeLessThan(1_000);
  });
  it("扇の角度は重みに比例し、最後は 360 で閉じる", () => {
    expect(sliceAngles([{ label: "a", weight: 1 }, { label: "b", weight: 3 }])).toEqual([[0, 90], [90, 360]]);
  });
  it("止める回転: 当たりの扇が上の矢印に来て、今より回る数以上先", () => {
    const slices = parseItems("a\nb *2\nc\nd *0.5\ne");
    const angles = sliceAngles(slices);
    for (let k = 0; k < 200; k++) {
      const current = (k * 137.3) % 2000;
      const i = pickIndex(slices.map((x) => x.weight), fairRandom());
      const to = stopAt(current, angles[i], 6, fairRandom());
      expect(sliceAt(to, angles)).toBe(i);
      expect(to - current).toBeGreaterThanOrEqual(6 * 360);
      expect(to - current).toBeLessThan(7 * 360);
      // 扇の端には止めない（15% より内側）
      const [s, e] = angles[i];
      const a = (((-to) % 360) + 360) % 360;
      expect(a - s).toBeGreaterThanOrEqual((e - s) * 0.15 - 1e-9);
      expect(e - a).toBeGreaterThanOrEqual((e - s) * 0.15 - 1e-9);
    }
  });
  it("回り方は 0 から 1 へ増えるだけ", () => {
    for (const speed of ["short", "normal", "long"] as const) {
      let was = -1;
      for (let t = 0; t <= 1.0001; t += 0.05) {
        const v = ease(t, speed);
        expect(v).toBeGreaterThanOrEqual(was);
        was = v;
      }
      expect(ease(0, speed)).toBe(0);
      expect(ease(1, speed)).toBe(1);
    }
  });
});

describe("見た目", () => {
  it("となりの扇（最後と最初も）は同じ色にしない", () => {
    for (let n = 2; n <= 40; n++) {
      const c = sliceColors(n);
      for (let i = 0; i < n; i++) expect(c[i], `${n} 枚の ${i}`).not.toBe(c[(i + 1) % n]);
    }
  });
  it("長い名前は … で切る", () => {
    expect(fitLabel("OPTX1_20261218_0130", 8)).toBe("OPTX1_2…");
    expect(fitLabel("佐藤", 8)).toBe("佐藤");
  });
});

describe("ダッシュボードに残す形", () => {
  const read = (panel: Record<string, unknown>) => parseLayout({ format: "mikage-dashboard", version: 1, data: [{ name: "記録", lang: "sql", text: "SELECT 1", key: "" }], panels: [panel] }).panels[0];
  it("隠し部品で、種類の一覧には名前だけある", () => {
    expect(HIDDEN_KINDS.has("roulette")).toBe(true);
    expect(PANEL_KINDS.find(([k]) => k === "roulette")?.[1]).toBe("ルーレット");
  });
  it("手で書く: 問い・データなし。読めない値は既定", () => {
    const p = read({ kind: "roulette", id: "r1", title: "今日の当番", data: "記録", text: "DROP TABLE x", lang: "sparql", roulette: { from: "hand", items: "佐藤\n鈴木", speed: "fast", weigh: "x" } });
    expect(p.kind).toBe("roulette");
    expect(p.text).toBe("");
    expect(p.data).toBe("");
    expect(p.lang).toBe("sql");
    expect(p.build).toBeNull();
    expect(p.roulette).toEqual({ from: "hand", items: "佐藤\n鈴木", column: "", weigh: "", of: "", link: true, drop: false, speed: "normal" });
  });
  it("データの列から: 問いは決め方から作り直す（保存した問いは使わない）。地図の「強調」は絞り込みに", () => {
    const p = read({ kind: "roulette", id: "r2", data: "記録", text: "SELECT 'x'", link: "highlight", roulette: { from: "data", column: "記録者", weigh: "count", link: false, drop: true, speed: "long" } });
    expect(p.text).toBe(rouletteSql("記録", { column: "記録者", weigh: "count", of: "" }));
    expect(p.data).toBe("記録");
    expect(p.link).toBe("filter");
    expect(p.roulette).toMatchObject({ from: "data", column: "記録者", weigh: "count", link: false, drop: true, speed: "long" });
  });
  it("決め方がなければ既定（手で書く・候補なし）", () => {
    expect(rouletteOf(null)).toEqual({ from: "hand", items: "", column: "", weigh: "", of: "", link: true, drop: false, speed: "normal" });
  });
});
