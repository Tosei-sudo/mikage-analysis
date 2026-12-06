// 分析ノート（.json）: 書いて読み直す・読めないところを落とす・グラフの列を名前で持つ。
import { describe, expect, it } from "vitest";
import { NOTE_FORMAT, NoteError, chartFromNote, chartToNote, noteJson, parseNote, type Note } from "../../src/notes/note";
import type { LayerSpec } from "../../src/map/spec";
import { DEFAULT_PARAMS, fromNote } from "../../src/stats/params";

const layer: LayerSpec = {
  name: "動き", draw: "track", place: { kind: "lonlat", lon: "LON", lat: "LAT" }, place2: null, time: "AT", group: "ID", color: "KIND", colorMode: "category",
  size: "", weight: "", radius: 16, cell: 1, cellShape: "hex", agg: "count", cluster: false, opacity: 0.7, visible: true,
};

describe("分析ノート", () => {
  it("書いて読み直すと同じ（行は入れない）", () => {
    const note: Note = {
      title: "週の点検", savedAt: "2026-12-06T00:00:00.000Z",
      entries: [
        { title: "種類ごと", lang: "sql", text: "SELECT KIND, COUNT(*) N FROM TBL_OBSERVATION WHERE AT >= :from GROUP BY KIND", values: { from: "2026-11-01" }, view: "chart", chart: { kind: "bar", x: "KIND", ys: ["N"], color: "" }, map: [] },
        { title: "動き", lang: "sparql", text: "SELECT ?x WHERE { ?x a 種類:観測記録 }", values: {}, view: "map", chart: null, map: [layer] },
      ],
    };
    const text = noteJson(note);
    expect(JSON.parse(text).format).toBe(NOTE_FORMAT);
    expect(parseNote(text)).toEqual(note);
    expect(parseNote("﻿" + text)).toEqual(note);
  });

  it("空間・時空間の分析の条件も残し、開くときは型の合うところだけ使う", () => {
    const note: Note = {
      title: "分析", savedAt: "",
      entries: [{ title: "近さ", lang: "sql", text: "SELECT 1", values: {}, view: "map", chart: null, map: [layer], analysis: { kind: "knox", layer: "動き", dsList: "500", nsim: 99 } }],
    };
    const back = parseNote(noteJson(note));
    expect(back.entries[0].analysis).toEqual({ kind: "knox", layer: "動き", dsList: "500", nsim: 99 });
    const p = fromNote({ kind: "knox", layer: "動き", dsList: "500", nsim: "たくさん", shape: "円" })!;
    expect(p).toMatchObject({ kind: "knox", layer: "動き", dsList: "500", nsim: DEFAULT_PARAMS.nsim, shape: "hex" });
    expect(fromNote({ kind: "ない分析", layer: "動き" })).toBe(null);
    // 分析の条件がなければ項目にも入れない
    expect("analysis" in parseNote(noteJson({ ...note, entries: [{ ...note.entries[0], analysis: undefined }] })).entries[0]).toBe(false);
  });

  it("ほかのファイル・新しい版は開かない", () => {
    expect(() => parseNote("{")).toThrow(NoteError);
    expect(() => parseNote(JSON.stringify({ format: "x" }))).toThrow("分析ノートのファイルではない");
    expect(() => parseNote(JSON.stringify({ format: NOTE_FORMAT, version: 99, entries: [] }))).toThrow("新しい版");
  });

  it("読めない項目・層は落として言う。値は範囲に収める", () => {
    const problems: string[] = [];
    const n = parseNote(JSON.stringify({
      format: NOTE_FORMAT, version: 1, entries: [
        { title: "空", text: "  " },
        { text: "SELECT 1", lang: "xx", view: "??", map: [{ ...layer, opacity: 9, radius: -1 }, { draw: "nope" }], values: { a: "1", b: 2 } },
      ],
    }), problems);
    expect(n.entries).toHaveLength(1);
    const e = n.entries[0];
    expect(e).toMatchObject({ title: "問い 2", lang: "sql", view: "table", values: { a: "1" } });
    expect(e.map).toHaveLength(1);
    expect(e.map[0].opacity).toBe(1);
    expect(e.map[0].radius).toBe(4);
    expect(problems).toHaveLength(2);
  });

  it("グラフは列の名前で残し、列の順が変わっても戻せる", () => {
    const c = chartToNote({ kind: "line", x: 0, ys: [2], color: 1 }, ["AT", "KIND", "N"]);
    expect(c).toEqual({ kind: "line", x: "AT", ys: ["N"], color: "KIND" });
    expect(chartFromNote(c, ["N", "AT", "KIND"])).toEqual({ kind: "line", x: 1, ys: [0], color: 2 });
    expect(chartFromNote(chartToNote({ kind: "bar", x: 0, ys: [-1], color: -1 }, ["KIND"]), ["KIND"])).toEqual({ kind: "bar", x: 0, ys: [-1], color: -1 });
    expect(chartFromNote(c, ["AT", "KIND"])).toBeNull();
  });
});
