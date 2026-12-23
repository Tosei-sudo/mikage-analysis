// 書き出し: PowerPoint（グラフ・図形・表・画像）とアイコンのファイル。
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import type { Model } from "../../src/ui/sql/chart-model";
import { SHAPE_LIMIT, chartDeck, excelDate, hex, pptxBytes, sceneDeck, shapeFrame, tableDeck, type Scene } from "../../src/export/pptx";
import { cleanIcon, shapePoints } from "../../src/icons/icons";
import { GLYPHS } from "../../src/icons/glyphs";
import { ICON_FILE, iconFileText, readIconFile } from "../../src/icons/prefs";

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

async function open(bytes: Uint8Array) {
  const zip = await JSZip.loadAsync(bytes);
  const names = Object.keys(zip.files);
  const text = (n: string) => zip.file(n)!.async("string");
  // グラフの番号はページの中で続く（2 つ目の書き出しは chart2.xml）
  const chart = () => text(names.find((x) => /^ppt\/charts\/chart\d+\.xml$/.test(x))!);
  return { zip, text, chart, names };
}

describe("PowerPoint", () => {
  it("棒のグラフ: PowerPoint のグラフで、項目と値・色・題が入る", async () => {
    const p = chartDeck({ kind: "bar", horizontal: true, categories: ["船", "車", "飛行機"], series: [{ name: "件数", values: [12, 5, 3], color: "#257de0" }], xTitle: "種類", yTitle: "件数" }, { title: "種類ごとの件数", note: "出どころ", level: null });
    const f = await open(await pptxBytes(p));
    const xml = await f.chart();
    expect(xml).toContain("<c:barDir val=\"bar\"/>");
    for (const v of ["船", "車", "飛行機", ">12<", ">5<", ">3<", "257DE0"]) expect(xml).toContain(v);
    const slide = await f.text("ppt/slides/slide1.xml");
    expect(slide).toContain("種類ごとの件数");
    expect(slide).toContain("出どころ");
    // グラフのデータ（PowerPoint の「データの編集」で開く）
    expect(f.names.some((n) => /^ppt\/embeddings\/.+\.xlsx$/.test(n))).toBe(true);
  });

  it("散布図の色分け: 組にない値の点は入れない（空の値を残さない）", async () => {
    const p = chartDeck({ kind: "xy", xs: [1, 2, 3, 4], lines: false, xTitle: "x", yTitle: "y", series: [
      { name: "A", values: [1, null, 3, null], color: "#257de0" }, { name: "B", values: [null, 2, null, 4], color: "#f47230" },
    ] }, { title: "散布図", level: null });
    const xml = await (await open(await pptxBytes(p))).chart();
    expect(xml).toContain("<c:scatterChart>");
    expect(xml).not.toMatch(/<c:v><\/c:v>/);
    expect((xml.match(/<c:ser>/g) ?? []).length).toBe(2);
    // 軸の数字は下と左（値が負でも 0 の線に重ならない）。値の軸に項目の軸の要素を入れない
    expect((xml.match(/<c:tickLblPos val="low"\/>/g) ?? []).length).toBe(2);
    expect(xml).not.toMatch(/<c:valAx>[\s\S]*?(<c:auto |lblAlgn|noMultiLvlLbl)[\s\S]*?<\/c:valAx>/);
  });

  it("時刻の折れ線: 日付の軸（Excel の日付の数）", async () => {
    // 2026-12-01 0 時（時刻の表示の時刻: 既定は日本時間）
    const t0 = Date.UTC(2026, 10, 30, 15);
    expect(excelDate(t0)).toBe(46357);
    const p = chartDeck({ kind: "time", times: [t0, t0 + 86400000], withTime: false, markers: true, xTitle: "日", yTitle: "件数", series: [{ name: "件数", values: [3, 4], color: "#257de0" }] }, { title: "日ごと", level: null });
    const xml = await (await open(await pptxBytes(p))).chart();
    expect(xml).toContain("<c:dateAx>");
    expect(xml).toContain("yyyy/m/d");
    expect(xml).toContain(">46357<");
    // 項目の軸だけの要素は入れない。2 日なら目盛りは PowerPoint に任せる
    expect(xml).not.toMatch(/lblAlgn|noMultiLvlLbl/);
    expect(xml).not.toContain("<c:majorTimeUnit");
  });

  it("時刻の折れ線: 期間が長いと目盛りを週・月ごとに（順は baseTimeUnit・majorUnit・majorTimeUnit）", async () => {
    const t0 = new Date(2026, 8, 28).getTime();
    const week = (n: number) => chartDeck({ kind: "time", times: Array.from({ length: n }, (_x, i) => t0 + i * 7 * 86400000), withTime: false, markers: true, xTitle: "週", yTitle: "件数", series: [{ name: "件数", values: Array.from({ length: n }, (_x, i) => i), color: "#257de0" }] }, { title: "週ごと", level: null });
    const nine = await (await open(await pptxBytes(week(9)))).chart();
    expect(nine).toContain('<c:baseTimeUnit val="days"/><c:majorUnit val="7"/><c:majorTimeUnit val="days"/>');
    const year = await (await open(await pptxBytes(week(52)))).chart();
    expect(year).toContain('<c:majorUnit val="2"/><c:majorTimeUnit val="months"/>');
  });

  const scene = (n: number): Scene => ({
    w: 800, h: 500, background: "#ffffff",
    nodes: Array.from({ length: n }, (_x, i) => ({ x: 20 + (i % 40) * 18, y: 20 + Math.floor(i / 40) * 18, r: 6, icon: { shape: i % 2 ? "square" : "star" }, color: "#257de0", glyphPng: i === 0 ? PNG : undefined })),
    edges: [{ x1: 20, y1: 20, x2: 38, y2: 20, width: 1, color: "#c8ccd4" }, { x1: 38, y1: 38, x2: 20, y2: 20, width: 2, color: "#c8ccd4" }],
    texts: [{ text: "東京湾", x: 30, y: 10, w: 40, size: 12, color: "#1d2433" }],
    legend: [{ label: "対象物", icon: { shape: "circle", glyph: "ship" }, color: "#00b894", glyphPng: PNG }],
  });

  it("ネットワーク図: 点・線・名前・凡例を図形で（PowerPoint で動かせる）", async () => {
    const { pptx, shapes } = sceneDeck(scene(3), { title: "データのつながり", level: null }, { png: PNG, w: 800, h: 500 });
    expect(shapes).toBe(true);
    const f = await open(await pptxBytes(pptx));
    const slide = await f.text("ppt/slides/slide1.xml");
    expect((slide.match(/prst="star5"/g) ?? []).length).toBe(2);
    // 点 3 つ（星 2・四角 1）と凡例の 1 つが塗りの色
    expect((slide.match(/<a:srgbClr val="257DE0"\/>/g) ?? []).length).toBeGreaterThanOrEqual(3);
    expect((slide.match(/prst="line"/g) ?? []).length).toBe(2);
    expect(slide).toContain("東京湾");
    expect(slide).toContain("対象物");
    expect(f.names.filter((n) => n.startsWith("ppt/media/")).length).toBeGreaterThanOrEqual(1);
  });

  it(`ネットワーク図: 点が ${SHAPE_LIMIT.nodes} を超えたら画像を貼る`, async () => {
    const { pptx, shapes } = sceneDeck(scene(SHAPE_LIMIT.nodes + 1), { title: "多い", level: null }, { png: PNG, w: 800, h: 500 });
    expect(shapes).toBe(false);
    const slide = await (await open(await pptxBytes(pptx))).text("ppt/slides/slide1.xml");
    expect(slide).not.toContain('prst="star5"');
    expect(slide).toContain("画像で保存");
  });

  it("表: 見出しと塗ったます", async () => {
    const p = tableDeck(["場所 ＼ 時間", "1 日以内"], [["100 m 以内", "2.5 倍"]], { title: "ノックス検定", level: null }, (r, c) => (c === 1 ? "#f4a59e" : null));
    const slide = await (await open(await pptxBytes(p))).text("ppt/slides/slide1.xml");
    expect(slide).toContain("<a:tbl>");
    expect(slide).toContain("2.5 倍");
    expect(slide).toContain("F4A59E");
  });

  it("色と形の大きさ", () => {
    expect(hex("#257de0")).toBe("257DE0");
    expect(hex("rgb(244, 114, 48)")).toBe("F47230");
    // 形の外枠は Canvas の頂点と同じ大きさ
    for (const shape of ["diamond", "triangle", "hexagon", "star"] as const) {
      const pts = shapePoints(shape, 10);
      const f = shapeFrame(shape, 10);
      const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
      expect(Math.min(...xs)).toBeCloseTo(f.dx, 1);
      expect(Math.min(...ys)).toBeCloseTo(f.dy, 1);
      expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(f.w, 1);
      expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(f.h, 1);
    }
  });
});

describe("アイコン", () => {
  it("同梱の絵は線の絵（path だけ）で、名前が重ならない", () => {
    expect(GLYPHS.length).toBeGreaterThanOrEqual(40);
    expect(new Set(GLYPHS.map((g) => g.id)).size).toBe(GLYPHS.length);
    for (const g of GLYPHS) {
      expect(g.d.length, g.id).toBeGreaterThan(0);
      for (const d of g.d) expect(d, g.id).toMatch(/^[MmLlHhVvCcSsQqTtAaZz0-9 .,-]+$/);
    }
  });

  it("指定を確かめる: 知らない値・大きすぎる画像・PNG でない画像は捨てる", () => {
    expect(cleanIcon({ shape: "star", color: "#AA3300", glyph: "ship", image: PNG })).toEqual({ shape: "star", color: "#aa3300", glyph: "ship", image: PNG });
    expect(cleanIcon({ shape: "blob", color: "red; background:url(x)", glyph: "nope" })).toBeUndefined();
    expect(cleanIcon({ image: "data:image/svg+xml;base64,PHN2Zz4=" })).toBeUndefined();
    expect(cleanIcon({ image: "javascript:alert(1)" })).toBeUndefined();
    expect(cleanIcon({ image: `data:image/png;base64,${"A".repeat(300_000)}` })).toBeUndefined();
    expect(cleanIcon(null)).toBeUndefined();
  });

  it("ファイル: 書き出したものを読み戻せる。違うファイルは日本語の理由で断る", () => {
    const text = iconFileText({ kinds: { thing: { glyph: "ship", color: "#123456" }, bad: { shape: "nope" } as never }, values: { 貨物船: { glyph: "ship" } } });
    expect(JSON.parse(text).format).toBe(ICON_FILE);
    const back = readIconFile("﻿" + text);
    expect(back.kinds).toEqual({ thing: { glyph: "ship", color: "#123456" } });
    expect(back.values).toEqual({ 貨物船: { glyph: "ship" } });
    expect(() => readIconFile("{}")).toThrow("アイコン以外のファイル");
    expect(() => readIconFile("not json")).toThrow("JSON として読み込み不可");
  });
});

describe("結果のグラフ → PowerPoint", async () => {
  const { build, markKeys } = await import("../../src/ui/sql/chart-model");
  const { chartDeckOf, chartLegend, chartPoints, chartTitle } = await import("../../src/ui/sql/chart-deck");
  const columns = ["種類", "日", "数", "重さ"];
  const rows = [["船", "2026-12-01", 3, 10], ["車", "2026-12-01", 2, 4], ["船", "2026-12-02", 5, 12], ["機", "2026-12-03", 1, 30]];
  const view = rows.map((_r, i) => i);
  const id = (c: string) => c;

  it("棒: 項目ごとの合計で、横向き。題は「値（項目ごと）」", () => {
    const spec = { kind: "bar" as const, x: 0, ys: [2], color: -1 };
    const m = build(columns, rows, view, spec)!;
    const d = chartDeckOf(m, columns, spec, id);
    expect(d).toMatchObject({ kind: "bar", horizontal: true, categories: ["船", "車", "機"] });
    expect(d.series[0].values).toEqual([8, 2, 1]);
    expect(chartTitle(m, columns, spec)).toBe("数（種類ごと）");
    expect(chartLegend(m)).toEqual([]);
  });

  it("項目が横軸の折れ線（年月・曜日・種別）: 棒と同じ並びで、並びのあるものは抜けも。PowerPoint には画像で", () => {
    const of = (kind: "line" | "area", rows: SqlValue[][], color = -1, frame: Model | null = null) => build(["月", "種類", "件数"], rows, rows.map((_r, i) => i), { kind, x: 0, ys: [2], color }, frame) as Model & { kind: "line" };
    const m = of("line", [["2026-10", "船", 3], ["2026-12", "船", 5], ["2026-12", "車", 1]], 1);
    expect([m.names, m.time, m.xlo, m.xhi]).toEqual([["2026-10", "2026-11", "2026-12"], false, 0, 2]);
    expect(m.groups.map((g) => [g.name, g.points.map((p) => [p.x, p.y])])).toEqual([["船", [[0, 3], [2, 5]]], ["車", [[2, 1]]]]);
    expect(of("area", [["火", "", 1], ["月", "", 2]]).names).toEqual(["月", "火", "水", "木", "金", "土", "日"]);
    // 並びのない項目は問いの並び。日付・数の横軸はこれまでどおり
    expect(of("line", [["貨物船", "", 9], ["漁船", "", 4], [null, "", 1]]).names).toEqual(["貨物船", "漁船", "（空）"]);
    expect(of("line", [["2026-12-01", "", 1], ["2026-12-02", "", 2]]).names).toBeUndefined();
    expect(of("line", [[1, "", 1], [2, "", 2]]).names).toBeUndefined();
    // 絞ったものは全体の並びに合わせる
    expect(of("line", [["2026-12", "船", 1]], 1, m).groups[0].points[0].x).toBe(2);
    expect(markKeys(m, ["月", "種類", "件数"], [["2026-10", "船", 3], ["2026-12", "船", 5], ["2026-12", "車", 1]], { kind: "line", x: 0, ys: [2], color: 1 })[1][1]).toMatchObject({ x: "2026-12", y: 5, series: "船" });
    expect(chartPoints(m)).toBe(Infinity);
    expect(() => chartDeckOf(m, ["月", "種類", "件数"], { kind: "line", x: 0, ys: [2], color: 1 }, (c) => c)).toThrow("画像で保存");
  });
  it("時刻の折れ線の色分け: 時刻をそろえ、ない所は空。0 時ちょうどだけなら日付の軸", () => {
    const spec = { kind: "line" as const, x: 1, ys: [2], color: 0 };
    const m = build(columns, rows, view, spec)!;
    const d = chartDeckOf(m, columns, spec, id);
    if (d.kind !== "time") throw new Error(d.kind);
    expect(d.times.length).toBe(3);
    expect(d.withTime).toBe(false);
    const ship = d.series.find((s) => s.name === "船")!;
    expect(ship.values).toEqual([3, 5, null]);
    expect(chartLegend(m).map((l) => l.label)).toEqual(["船", "車", "機"]);
    expect(chartTitle(m, columns, spec)).toBe("日 ごとの数");
  });

  it("散布図: 点ごとに自分の組だけ値を入れる。ヒストグラムは縦の棒", () => {
    const spec = { kind: "scatter" as const, x: 2, ys: [3], color: 0 };
    const d = chartDeckOf(build(columns, rows, view, spec)!, columns, spec, id);
    if (d.kind !== "xy") throw new Error(d.kind);
    expect(d.lines).toBe(false);
    expect(d.xs.length).toBe(4);
    for (const s of d.series) expect(s.values.filter((v) => v !== null).length).toBe(s.name === "船" ? 2 : 1);
    const h = { kind: "hist" as const, x: 3, ys: [], color: -1 };
    const hd = chartDeckOf(build(columns, rows, view, h)!, columns, h, id);
    expect(hd).toMatchObject({ kind: "bar", horizontal: false, hist: true });
    if (hd.kind === "bar") expect(hd.series[0].values.reduce((a, b) => a! + b!, 0)).toBe(4);
  });
});

describe("分析の図 → PowerPoint", async () => {
  const f = await import("../../src/ui/map/analysis-figures");
  it("ノックス検定の表: 場所 × 時間のますに比・観測 / 期待・p、有意なますだけ塗る", async () => {
    const cells = [
      { ds: 100, dt: 86400000, observed: 9, expected: 2, ratio: 4.5, p: 0.004 },
      { ds: 100, dt: 2 * 86400000, observed: 3, expected: 2.5, ratio: 1.2, p: 0.3 },
      { ds: 1500, dt: 86400000, observed: 5, expected: 4, ratio: 1.25, p: 0.08 },
      { ds: 1500, dt: 2 * 86400000, observed: 6, expected: 6, ratio: 1, p: 0.5 },
    ];
    const tb = f.knoxTable({ n: 20, pairs: 190, cells, nsim: 99 });
    expect(tb.head).toEqual(["場所 ＼ 時間", "1 日以内", "2 日以内"]);
    expect(tb.rows[0][0]).toBe("100 m 以内");
    expect(tb.rows[1][0]).toBe("1.5 km 以内");
    expect(tb.rows[0][1]).toContain("4.5 倍");
    expect([tb.fill(0, 0), tb.fill(0, 1), tb.fill(0, 2), tb.fill(1, 1)]).toEqual([null, f.KNOX_FILL[3], null, f.KNOX_FILL[1]]);
    const xml = await (await open(await pptxBytes(tableDeck(tb.head, tb.rows, { title: "ノックス検定", level: null }, tb.fill)))).text("ppt/slides/slide1.xml");
    expect(xml).toContain("4.5 倍");
    expect(xml).toContain("EE968D");
  });

  it("リフトの図: 使う種類だけ円に並べ、線の太さはリフトの大きさの順", async () => {
    const lay = f.liftLayout([10, 5, 8, 1], [[0, 1, 1.5], [0, 2, 3]]);
    expect(lay.nodes.map((n) => n.n).sort()).toEqual([0, 1, 2]);
    expect(lay.edges[1].width).toBeGreaterThan(lay.edges[0].width);
    const s = f.liftScene(lay, ["船", "車", "機", "人"], { background: "#ffffff", node: "#257de0", edge: "#99c0ee", ink: "#1d2433", muted: "#5b6478" });
    const { shapes, pptx } = sceneDeck(s, { title: "リフト", level: null });
    expect(shapes).toBe(true);
    const xml = await (await open(await pptxBytes(pptx))).text("ppt/slides/slide1.xml");
    for (const v of ["船", "車", "機", "3", "algn=\"ctr\""]) expect(xml).toContain(v);
    expect(xml).not.toContain("人");
  });

  it("K 関数: 観測と包絡線の 3 本、km の図は横軸も km", () => {
    const k = { r: [0, 5000, 10000], k: [0, 1, 2], l: [0, 120, Number.NaN], lo: [-1, -2, -3], hi: [1, 2, 3], nsim: 99, above: [], below: [] };
    const d = f.kDeck(k as never, { line: "#257de0", band: "#5b6478" });
    if (d.kind !== "xy") throw new Error(d.kind);
    expect(d.xs).toEqual([0, 5, 10]);
    expect(d.series.map((x) => x.name)).toEqual(["L(r) − r（観測）", "包絡線の下", "包絡線の上"]);
    expect(d.series[0].values[2]).toBeNull();
  });
});

describe("色", () => {
  it("半透明の色（rgba・#rrggbbaa）を背景に重ねた不透明な色", async () => {
    const { opaque } = await import("../../src/export/pptx");
    expect(opaque("rgba(60, 66, 80, .28)", "#ffffff")).toBe("#c8cace");
    expect(opaque("#3c425047", "#ffffff")).toMatch(/^#c[89]cace$/);
    expect(hex("#257de0cc")).toBe("257DE0");
  });
});
