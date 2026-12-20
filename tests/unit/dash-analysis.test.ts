// ダッシュボードの表示の部品「空間・時空間の分析」「ネットワーク図」の中身（DOM なし）。
import { describe, expect, it } from "vitest";
import { Win } from "../../src/stats/geom";
import { kFunction } from "../../src/stats/kfunc";
import { knox, mantel } from "../../src/stats/knox";
import { emerging, hotSpots } from "../../src/stats/hotspot";
import { coLocation, itemSets } from "../../src/stats/colocation";
import type { Job } from "../../src/stats/worker";
import {
  cellLayer, cellRows, cellsOfRows, guessGroup, guessType, knoxRows, patternRows, placeOf, prepare, rowsKey, setRows, spatialOpts, timeColumn,
  type SpatialOpts, type SpatialResult,
} from "../../src/dash/views/spatial-core";
import { buildNet, guessCols, layoutLinks, netCols, netKey, netOpts, touched } from "../../src/dash/views/network-core";
import { VIEW_PARTS } from "../../src/dash/views";

/** ワーカーと同じ計算（テストではその場で）。 */
function runJob(job: Job): unknown {
  const none = () => {};
  switch (job.op) {
    case "k": return kFunction(new Win(job.win), job.input, none);
    case "knox": return knox(job.input, none);
    case "mantel": return mantel(job.input, none);
    case "hotspot": {
      const cube = hotSpots(job.input, none);
      return { cube, emerging: job.emerging ? emerging(cube) : null };
    }
    case "coloc": return coLocation(job.input, none);
    case "items": return itemSets(job.input);
  }
}

/** 船と車が 2 m 離れて組で、機は離れたところ。10 日に分けて、日ごとに画像 1 つ。 */
const COLUMNS = ["ID", "KIND", "LON", "LAT", "AT", "IMAGE_ID"];
const ROWS: unknown[][] = [];
for (let i = 0; i < 60; i++) {
  const day = i % 10;
  const kind = i % 3 === 0 ? "船" : i % 3 === 1 ? "車" : "機";
  const base = Math.floor(i / 3);
  const lon = 139.7 + (kind === "機" ? 0.01 : 0) + base * 0.0004 + (kind === "車" ? 0.00002 : 0);
  ROWS.push([i + 1, kind, lon, 35.6 + (base % 4) * 0.0003, `2026-12-${String(day + 1).padStart(2, "0")}`, `IMG${day}`]);
}

function compute(patch: Partial<SpatialOpts>): SpatialResult {
  const o = { ...spatialOpts({}), ...patch };
  const place = placeOf(COLUMNS, ROWS);
  if (typeof place === "string") throw new Error(place);
  const tcol = timeColumn(COLUMNS, ROWS, o.time, "");
  const prep = prepare(o, COLUMNS, ROWS, place, tcol);
  return { opts: o, value: prep.finish(runJob(prep.job)), plane: prep.plane, note: prep.note, seconds: 0 };
}

describe("空間・時空間の分析の部品", () => {
  it("部品の一覧にある（ページだけの部品。対象なし）", () => {
    for (const id of ["spatial", "network"]) {
      const part = VIEW_PARTS.find((x) => x.id === id);
      expect(part?.mikage).toBe(false);
      expect(part?.target).toBeNull();
    }
  });

  it("列の見当: 位置・時刻・種類・まとまり", () => {
    expect(placeOf(COLUMNS, ROWS)).toEqual({ kind: "lonlat", lon: "LON", lat: "LAT" });
    expect(timeColumn(COLUMNS, ROWS, "", "")).toBe("AT");
    expect(timeColumn(COLUMNS, ROWS, "", "AT")).toBe("AT");
    expect(guessType(COLUMNS, ROWS)).toBe("KIND");
    expect(guessGroup(COLUMNS, "AT")).toBe("IMAGE_ID");
    expect(guessGroup(["KIND", "AT"], "AT")).toBe("day:AT");
    expect(typeof placeOf(["KIND"], [["船"]])).toBe("string");
  });

  it("見え方の読み込み: 型の合わないものは既定", () => {
    const o = spatialOpts({ kind: "knox", nsim: "x", shape: "tri", cellKm: 2 });
    expect(o.kind).toBe("knox");
    expect(o.nsim).toBe(spatialOpts({}).nsim);
    expect(o.shape).toBe("hex");
    expect(o.cellKm).toBe(2);
    expect(spatialOpts({ kind: "nope" }).kind).toBe("hotspot");
  });

  it("時刻が要る分析で時刻の列がなければ理由", () => {
    const place = placeOf(COLUMNS, ROWS);
    if (typeof place === "string") throw new Error(place);
    expect(() => prepare({ ...spatialOpts({}), kind: "knox" }, COLUMNS, ROWS, place, "")).toThrow(/時刻が必要/);
    expect(() => prepare({ ...spatialOpts({}), kind: "hotspot" }, COLUMNS, [], place, "AT")).toThrow(/行なし/);
  });

  it("ホットスポット: 格子を押す → その格子の点の行、行 → 格子", () => {
    const r = compute({ kind: "hotspot", cellKm: 0.05, step: 1, stepUnit: "day" });
    expect(r.value.kind).toBe("hotspot");
    if (r.value.kind !== "hotspot") return;
    const cube = r.value.cube;
    expect(cube.at.length).toBe(60);
    const l = cube.at[0];
    const all = cellRows(r, l, null);
    expect(all).toContain(0);
    // 行の番号は元の答えの行
    for (const row of all) expect(cube.at[r.plane.rows.indexOf(row)]).toBe(l);
    // 時間の区切りで絞ると、その日の行だけ
    const day0 = cellRows(r, l, 0);
    for (const row of day0) expect(ROWS[row][4]).toBe("2026-12-01");
    expect(cellsOfRows(r, new Set(all), null)).toEqual(new Set([l]));
    const layer = cellLayer(r, cube.T - 1);
    expect(layer?.rows.length).toBe(cube.L);
    expect(layer?.columns).toContain("判定");
    expect(String(layer?.rows[0][7])).toMatch(/^POLYGON \(\(/);
  });

  it("エマージング: 格子の層は場所ごとの種類", () => {
    const r = compute({ kind: "emerging", cellKm: 0.05 });
    expect(r.value.kind).toBe("emerging");
    const layer = cellLayer(r, 0);
    expect(layer?.columns.slice(0, 2)).toEqual(["格子", "種類"]);
    expect(layer?.spec.colorMode).toBe("emerging");
  });

  it("ノックス: 近い組の点の行", () => {
    const r = compute({ kind: "knox", dsList: "5", dtList: "1", nsim: 9 });
    expect(r.value.kind).toBe("knox");
    const rows = knoxRows(r, 5, 86400000);
    // 船と車（2 m・同じ日）の組
    expect(rows.length).toBeGreaterThan(0);
    for (const i of rows) expect(ROWS[i][1]).not.toBe("機");
  });

  it("共起（場所）: 組の例の点の行", () => {
    const r = compute({ kind: "coloc", typeCol: "KIND", dist: 5, dtDays: 0, minPI: 0.3, nsim: 0 });
    expect(r.value.kind).toBe("coloc");
    if (r.value.kind !== "coloc") return;
    const k = r.value.co.patterns.findIndex((pt) => pt.types.map((t) => r.value.kind === "coloc" && r.value.names[t]).sort().join() === ["船", "車"].sort().join());
    expect(k).toBeGreaterThanOrEqual(0);
    const rows = patternRows(r, k);
    expect(rows.length).toBeGreaterThan(0);
    expect(new Set(rows.map((i) => ROWS[i][1]))).toEqual(new Set(["船", "車"]));
  });

  it("共起（まとまり）: 組を含むまとまりの、その種類の行", () => {
    const r = compute({ kind: "items", typeCol: "KIND", groupCol: "IMAGE_ID", minSupport: 0.1, minConfidence: 0.1 });
    expect(r.value.kind).toBe("items");
    if (r.value.kind !== "items") return;
    const a = r.value.names.indexOf("船"), b = r.value.names.indexOf("機");
    const rows = setRows(r, [a, b]);
    expect(rows.length).toBeGreaterThan(0);
    expect(new Set(rows.map((i) => ROWS[i][1]))).toEqual(new Set(["船", "機"]));
  });

  it("行の目印: 使う列の中身が同じなら同じ", () => {
    const k1 = rowsKey(COLUMNS, ROWS, ["LON", "LAT", "AT"]);
    expect(rowsKey(COLUMNS, ROWS.map((r) => [...r]), ["LON", "LAT", "AT"])).toBe(k1);
    const changed = ROWS.map((r, i) => (i === 3 ? [...r.slice(0, 4), "2026-12-30", r[5]] : r));
    expect(rowsKey(COLUMNS, changed, ["LON", "LAT", "AT"])).not.toBe(k1);
    // 使わない列が変わっても同じ
    const other = ROWS.map((r) => [r[0], "x", ...r.slice(2)]);
    expect(rowsKey(COLUMNS, other, ["LON", "LAT", "AT"])).toBe(k1);
  });
});

describe("ネットワーク図の部品", () => {
  const cols = ["MEMBER_ID", "IMAGE_ID", "SAT"];
  const rows: unknown[][] = [
    ["しらせ", "I1", "OPTX1"],
    ["しらせ", "I2", "OPTX1"],
    ["そうや", "I1", null],
    [null, null, null],
    ["そうや", "I3", "SARY1"],
  ];

  it("順に: 1 列目–2 列目–3 列目、点と線は元の行を持つ", () => {
    const net = buildNet(cols, rows, cols, { how: "chain", same: false, max: 100, split: "" });
    const name = (i: number) => `${net.nodes[i].col}:${net.nodes[i].value}`;
    expect(net.nodes.map((n) => `${n.col}:${n.value}`).sort()).toEqual(["0:しらせ", "0:そうや", "1:I1", "1:I2", "1:I3", "2:OPTX1", "2:SARY1"].sort());
    expect(net.empty).toBe(1);
    const edges = net.edges.map((e) => [name(e.a), name(e.b)].sort().join("–") + `=${e.rows.join(",")}`).sort();
    expect(edges).toEqual([
      "0:しらせ–1:I1=0", "0:しらせ–1:I2=1", "0:そうや–1:I1=2", "0:そうや–1:I3=4",
      "1:I1–2:OPTX1=0", "1:I2–2:OPTX1=1", "1:I3–2:SARY1=4",
    ].sort());
    const shirase = net.nodes.find((n) => n.value === "しらせ")!;
    expect(shirase.rows).toEqual([0, 1]);
    expect(shirase.degree).toBe(2);
  });

  it("1 列目から: 1 列目とほかの列", () => {
    const net = buildNet(cols, rows, cols, { how: "star", same: false, max: 100, split: "" });
    const has = (a: string, b: string) => net.edges.some((e) => [net.nodes[e.a].value, net.nodes[e.b].value].sort().join() === [a, b].sort().join());
    expect(has("しらせ", "OPTX1")).toBe(true);
    expect(has("I1", "OPTX1")).toBe(false);
  });

  it("同じ値は同じ点・値の区切り", () => {
    const c2 = ["FROM", "TO"];
    const r2 = [["A", "B"], ["B", "C"], ["C", "A,B"]];
    const same = buildNet(c2, r2, c2, { how: "chain", same: true, max: 100, split: "," });
    expect(same.nodes.map((n) => n.value).sort()).toEqual(["A", "B", "C"]);
    // C–A と C–B（区切りで 2 つの値。C–B は B–C と同じ線）
    expect(same.edges.length).toBe(3);
    const bc = same.edges.find((e) => [same.nodes[e.a].value, same.nodes[e.b].value].sort().join() === "B,C")!;
    expect(bc.rows).toEqual([1, 2]);
    const apart = buildNet(c2, r2, c2, { how: "chain", same: false, max: 100, split: "" });
    expect(apart.nodes.length).toBe(6);
  });

  it("点の上限: 行の多い点から、省いた数", () => {
    const many = Array.from({ length: 30 }, (_x, i) => [`m${i % 10}`, `i${i}`, null]);
    const net = buildNet(cols, many, cols, { how: "chain", same: false, max: 12, split: "" });
    expect(net.nodes.length).toBe(12);
    expect(net.cut).toBe(40 - 12);
    // 個体（3 行ずつ）は残る
    expect(net.nodes.filter((n) => n.col === 0).length).toBe(10);
    for (const e of net.edges) expect(e.a < 12 && e.b < 12).toBe(true);
  });

  it("印の付いた行に触れる点・線", () => {
    const net = buildNet(cols, rows, cols, { how: "chain", same: false, max: 100, split: "" });
    expect(touched(net, new Set())).toBeNull();
    const t = touched(net, new Set([4]))!;
    const lit = net.nodes.filter((_n, i) => t.nodes[i]).map((n) => n.value).sort();
    expect(lit).toEqual(["I3", "SARY1", "そうや"].sort());
    expect(t.edges.reduce((s, x) => s + x, 0)).toBe(2);
  });

  it("中身の目印: 同じ中身なら同じ（配置を続ける）", () => {
    const o = netOpts({});
    const k = netKey(cols, rows, cols, o);
    expect(netKey(cols, rows.map((r) => [...r]), cols, o)).toBe(k);
    expect(netKey(cols, rows.slice(1), cols, o)).not.toBe(k);
    expect(netKey(cols, rows, cols, { ...o, how: "star" })).not.toBe(k);
  });

  it("列の見当: 個体と画像、なければほどよく重なる文字の列", () => {
    expect(guessCols(["OBJECTID", "MEMBER_ID", "IMAGE_ID"], [[1, "a", "x"], [2, "b", "x"]])).toEqual(["MEMBER_ID", "IMAGE_ID"]);
    const c = ["OBJECTID", "NAME", "PORT", "NOTE"];
    const r = Array.from({ length: 40 }, (_x, i) => [i, `船${i % 8}`, `港${i % 3}`, `メモ ${i}`]);
    expect(guessCols(c, r).sort()).toEqual(["NAME", "PORT"].sort());
    // 選んだ列が 1 つなら、もう 1 つを見当で
    expect(netCols(netOpts({ cols: ["PORT"] }), c, r)).toEqual(["PORT", "NAME"]);
    expect(netCols(netOpts({ cols: ["NOTE", "PORT"] }), c, r)).toEqual(["NOTE", "PORT"]);
  });

  it("見え方の読み込みと、配置の線の強さ", () => {
    const o = netOpts({ cols: ["A", 3, "B", "C", "D", "E"], how: "x", max: 3, labels: "all" });
    expect(o.cols).toEqual(["A", "B", "C", "D"]);
    expect(o.how).toBe("chain");
    expect(o.max).toBe(1500);
    expect(o.labels).toBe("all");
    const net = buildNet(cols, rows, cols, { how: "chain", same: false, max: 100, split: "" });
    const links = layoutLinks(net);
    expect(links.length).toBe(net.edges.length);
    for (const l of links) {
      expect(l.strength).toBeGreaterThan(0);
      expect(l.strength).toBeLessThanOrEqual(1);
      expect(l.bias).toBeGreaterThan(0);
      expect(l.bias).toBeLessThan(1);
      expect(l.dist).toBeGreaterThan(26);
    }
  });
});
