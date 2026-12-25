// 地図のラベル: 書式の差し込み・置く場所・縮尺と間引き・選んだ記録・保存した決め方の読み直し。
import type Feature from "ol/Feature";
import type Point from "ol/geom/Point";
import type { Style } from "ol/style";
import { describe, expect, it } from "vitest";
import { build } from "../../src/map/build";
import { columnOfLabel, haloOf, labelLayer, labelOfColumn, labelText, type LabelLook } from "../../src/map/labels";
import { obsMarkStyles } from "../../src/map/obs-marks";
import { drawAs, type LabelSpec, type LayerSpec } from "../../src/map/spec";
import { NOTE_FORMAT, NOTE_VERSION, parseNote } from "../../src/notes/note";

const spec = (patch: Partial<LayerSpec>): LayerSpec => ({
  name: "層", draw: "point", place: { kind: "wkt", col: "SHAPE" }, place2: null, time: "", group: "", color: "", colorMode: "category",
  size: "", weight: "", radius: 16, cell: 1, cellShape: "hex", agg: "count", cluster: false, opacity: 0.85, visible: true, ...patch,
});
const COLS = ["地名", "件数", "NORAD_ID", "備考", "SHAPE"];
const ROW = ["東京港", 1200, 25544, null, "POINT (139.8 35.6)"];

/** 層の形ごとの見た目（ラベルを出さない形は undefined）。 */
function drawn(s: LayerSpec, rows: unknown[][], columns: string[], resolution = 10, look: (row: number) => LabelLook = () => ({ sel: false, dim: false })) {
  const built = build(s, { columns, rows, at: 1, text: "" });
  const layer = labelLayer({
    spec: s.label!, draw: s.draw, features: built.features, text: (f) => labelText(s.label!.text, columns, rows[f.get("row") as number]),
    look: (f) => look(f.get("row") as number), radius: () => 5, scale: () => 1,
  });
  if (!layer) return [];
  const fn = layer.getStyleFunction()!;
  return layer.getSource()!.getFeatures().map((f: Feature) => ({ f, style: fn(f, resolution) as Style | undefined }));
}
const texts = (d: ReturnType<typeof drawn>) => d.flatMap((x) => (x.style ? [x.style.getText()!.getText()] : []));

describe("ラベルの文字", () => {
  it("列 1 つ・書式・改行。数は桁区切り、ID は数のまま", () => {
    expect(labelText(labelOfColumn("地名"), COLS, ROW)).toBe("東京港");
    expect(labelText("{地名}（{件数} 件）", COLS, ROW)).toBe("東京港（1,200 件）");
    expect(labelText("{地名}\\n{件数}", COLS, ROW)).toBe("東京港\n1,200");
    expect(labelText("{NORAD_ID}", COLS, ROW)).toBe("25544");
  });

  it("空の値・結果にない列は空。行ごと空なら行を詰め、すべて空なら出さない", () => {
    expect(labelText("{地名}\\n{備考}", COLS, ROW)).toBe("東京港");
    expect(labelText("{ない列}", COLS, ROW)).toBe("");
    expect(drawn(spec({ label: { text: "{備考}" } }), [ROW], COLS)).toEqual([]);
  });

  it("長い行は切る", () => {
    expect(labelText("{地名}", ["地名"], ["あ".repeat(100)])).toBe(`${"あ".repeat(40)}…`);
  });

  it("書式が列 1 つだけなら、その列を選んでいる", () => {
    expect(columnOfLabel(" { 地名 } ")).toBe("地名");
    expect(columnOfLabel("{地名}{件数}")).toBeNull();
    expect(columnOfLabel("")).toBeNull();
  });

  it("縁は文字と反対の明るさ", () => {
    expect(haloOf("#ffff00")).toBe("#1d2433");
    expect(haloOf("#8f1a1a")).toBe("#ffffff");
  });
});

describe("ラベルを置く場所", () => {
  const one = (s: Partial<LayerSpec>, shape: string) => drawn(spec({ label: { text: "{N}" }, ...s }), [["名前", shape]], ["N", "SHAPE"])[0].style!;

  it("点は上、面は中、線は線に沿う", () => {
    expect(one({}, "POINT (139.8 35.6)").getText()!.getOffsetY()).toBe(-8);
    const area = one({ draw: "area" }, "POLYGON ((139 35, 140 35, 140 36, 139 36, 139 35))");
    expect(area.getText()!.getOffsetY()).toBe(0);
    expect((area.getGeometry() as Point).getType()).toBe("Point");
    expect(one({ draw: "area" }, "LINESTRING (139 35, 140 36)").getText()!.getPlacement()).toBe("line");
  });

  it("いくつかに分かれた面は、いちばん大きい部分に 1 つだけ", () => {
    const s = one({ draw: "area" }, "MULTIPOLYGON (((0 0, 1 0, 1 1, 0 1, 0 0)), ((10 0, 20 0, 20 10, 10 10, 10 0)))");
    const [x] = (s.getGeometry() as Point).getCoordinates();
    expect(x).toBeGreaterThan(1_100_000);
  });

  it("線（動き）は、個体ごとにいちばん新しい位置だけ（時刻のない行は新しいとしない）", () => {
    const rows = [
      ["A", "2026-12-01 00:00:00", "POINT (139 35)"], ["A", "2026-12-03 00:00:00", "POINT (141 35)"], ["A", "2026-12-02 00:00:00", "POINT (140 35)"],
      ["A", null, "POINT (150 35)"], ["B", "2026-12-01 00:00:00", "POINT (130 35)"],
    ];
    const d = drawn(spec({ draw: "track", time: "T", group: "N", label: { text: "{N} {T}" } }), rows, ["N", "T", "SHAPE"]);
    expect(d.map((x) => x.f.get("row"))).toEqual([1, 4]);
  });
});

describe("ラベルを出す記録", () => {
  const rows = [["甲", "POINT (139 35)"], ["乙", "POINT (140 35)"]];
  const label = (patch: Partial<LabelSpec>) => spec({ label: { text: "{N}", ...patch } });

  it("決めた縮尺より寄ったときだけ。選んだ記録は離れていても", () => {
    expect(texts(drawn(label({ from: 40 }), rows, ["N", "SHAPE"], 40))).toEqual(["甲", "乙"]);
    expect(texts(drawn(label({ from: 40 }), rows, ["N", "SHAPE"], 41))).toEqual([]);
    expect(texts(drawn(label({ from: 40 }), rows, ["N", "SHAPE"], 41, (r) => ({ sel: r === 1, dim: r !== 1 })))).toEqual(["乙"]);
  });

  it("同じ所に重なる多くの記録は 1 つだけ測る。「重なっても出す」はすべて", () => {
    const many = Array.from({ length: 600 }, (_, i) => [`船${i}`, "POINT (139 35)"]);
    expect(texts(drawn(label({}), many, ["N", "SHAPE"]))).toEqual(["船599"]);
    expect(texts(drawn(label({ all: true }), many, ["N", "SHAPE"]))).toHaveLength(600);
    expect(texts(drawn(label({}), many, ["N", "SHAPE"], 10, (r) => ({ sel: r === 3, dim: r !== 3 }))).sort()).toEqual(["船3", "船599"]);
  });

  it("観測記録の印: ラベルを決めた層では、名札を出さない", () => {
    const s = spec({ draw: "obs" });
    const cols = ["OBJECTID", "OBJECT_ID", "OBJECT_NAME", "KIND", "PRESENT", "SHAPE"];
    const f = build(s, { columns: cols, rows: [[1, "T1", "船 1", "船舶", 1, "POINT (139 35)"]], at: 1, text: "" }).features[0];
    const count = (names?: boolean) => obsMarkStyles(f, "#257de0", false, 1, "#000000", 10, names).filter((x) => x.getText()).length;
    expect(count()).toBe(1);
    expect(count(false)).toBe(0);
  });
});

describe("ラベルの決め方を残す", () => {
  const back = (label: unknown, draw = "point") => parseNote(JSON.stringify({ format: NOTE_FORMAT, version: NOTE_VERSION, entries: [{ text: "x", map: [{ ...spec({ draw: draw as LayerSpec["draw"] }), label }] }] })).entries[0].map[0].label;

  it("保存して開き直しても同じ。範囲の外・読めないものは捨てる", () => {
    const l: LabelSpec = { text: "{地名}\\n{件数} 件", size: 15, color: "#c22b2b", from: 40, all: true };
    expect(back(l)).toEqual(l);
    expect(back({ text: "" })).toEqual({ text: "" });
    expect(back({ text: "{N}", size: 900, color: "red", from: -1, all: "yes" })).toEqual({ text: "{N}" });
    expect(back(undefined)).toBeUndefined();
    expect(back({ size: 15 })).toBeUndefined();
    expect(back(l, "heat")).toBeUndefined();
  });

  it("観測記録の印の「名前と活動」を残す（ほかの描き方・読めない値は捨てる）", () => {
    const tag = (v: unknown, draw = "obs") => parseNote(JSON.stringify({ format: NOTE_FORMAT, version: NOTE_VERSION, entries: [{ text: "x", map: [{ ...spec({ draw: draw as LayerSpec["draw"] }), tag: v }] }] })).entries[0].map[0].tag;
    expect([tag("name"), tag("title"), tag(undefined), tag("name", "point")]).toEqual(["name", undefined, undefined, undefined]);
  });

  it("描き方を変えても残す。格子（マスの値）と行き来したら外す", () => {
    const s = spec({ label: { text: "{N}" } });
    const to = (draw: LayerSpec["draw"], from = s) => (drawAs(draw, from, "層", ["N", "SHAPE"], [["甲", "POINT (139 35)"]]) as LayerSpec).label;
    expect(to("area")).toEqual({ text: "{N}" });
    expect(to("grid")).toBeUndefined();
    expect(to("point", spec({ draw: "grid", label: { text: "{値}" } }))).toBeUndefined();
  });
});
