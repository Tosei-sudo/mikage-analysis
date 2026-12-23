// テンプレート「品質と報告」の問い: 画像の評価の理由を 1 つずつに分けて数える・地名の最後の評価、週のまとめの曜日ごと・撮像率・まとめの文の値。
import { beforeAll, describe, expect, it } from "vitest";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import SCHEMA from "../../src/schema/mikage-schema.json";
import { DataStore } from "../../src/dash/data";
import { expandMetrics } from "../../src/dash/metrics";
import { Resolver, type TableInfo } from "../../src/dash/templates";
import { QUALITY_TEMPLATES } from "../../src/dash/templates-quality";
import { setSqlite } from "../../src/sql/engine";

beforeAll(async () => {
  setSqlite(await sqlite3InitModule());
});

const table = (kind: string): TableInfo => ({
  name: kind, kind, roles: {},
  columns: [{ name: "OBJECTID" }, { name: "SHAPE" }, ...(SCHEMA.tables as unknown as Record<string, { fields: { name: string }[] }>)[kind].fields.map((f) => ({ name: f.name }))],
});
const made = (id: string) => QUALITY_TEMPLATES.find((t) => t.id === id)!.make(new Resolver(Object.keys(SCHEMA.tables).map(table)));
const text = (id: string, panel: string) => { const m = made(id); return expandMetrics(m.panels.find((p) => p.id === panel)!.text, m.metrics ?? []); };

describe("画像の評価", () => {
  const store = () => {
    const s = new DataStore();
    s.load("画像の評価", {
      columns: ["REVIEW_ID", "IMAGE_TIME", "SATELLITE", "NAMED_AREA_NAME", "RATING", "REASONS"], cut: false,
      rows: [
        ["1", "2026-12-01 10:00:00", "A", "甲", "不可", "雲,霞"],
        ["2", "2026-12-02 10:00:00", "A", "甲", "可", null],
        ["3", "2026-12-02 11:00:00", "B", "乙", "一部", "雲、 範囲外"],
        ["4", "2026-12-03 10:00:00", "B", "乙", "不可", "その他 \"揺れ\""],
        ["5", "2026-12-03 11:00:00", "B", "丙", "可", ""],
      ],
    });
    return s;
  };
  it("理由は「,」「、」で分けて 1 つずつ数え、空は数えない", () => {
    expect(store().run(text("imageReviews", "t8"), {}).rows.sort()).toEqual([["その他 揺れ", 1], ["範囲外", 1], ["雲", 2], ["霞", 1]].sort());
  });
  it("日・衛星・地名ごとの 可・一部・不可 と、「可」の割合", () => {
    expect(store().run(text("imageReviews", "t5"), {}).rows).toEqual([["2026-12-01", 0, 0, 1], ["2026-12-02", 1, 1, 0], ["2026-12-03", 1, 0, 1]]);
    expect(store().run(text("imageReviews", "t6"), {}).rows).toEqual([["A", 1, 0, 1], ["B", 1, 1, 1]]);
    expect(store().run(text("imageReviews", "t2"), {}).rows).toEqual([[40]]);
  });
  it("地図は地名ごとに最後の評価だけ", () => {
    const t = store().run(text("imageReviews", "t9"), {});
    const at = ["NAMED_AREA_NAME", "RATING"].map((c) => t.columns.indexOf(c));
    expect(t.rows.map((r) => at.map((i) => r[i])).sort()).toEqual([["丙", "可"], ["乙", "不可"], ["甲", "可"]].sort());
  });
});

describe("週のまとめ", () => {
  const store = () => {
    const s = new DataStore();
    // 2026-12-21 は月曜、12-27 は日曜
    s.load("観測記録", { columns: ["OBS_ID", "OBJECT_ID", "KIND", "IMAGE_TIME"], cut: false, rows: [
      ["1", "a", "船舶 > 貨物船", "2026-12-21 10:00:00"], ["2", "a", "船舶 > 支援船", "2026-12-27 10:00:00"], ["3", "b", "航空機", "2026-12-27 11:00:00"],
    ] });
    s.load("画像", { columns: ["IMG_ID"], cut: false, rows: [["x"], ["y"]] });
    s.load("判読済み", { columns: ["IMAGE_ID"], cut: false, rows: [["x"], ["x"]] });
    s.load("通報", { columns: ["OBS_ID"], cut: false, rows: [["1"]] });
    s.load("採用した依頼", { columns: ["CAPTURED"], cut: false, rows: [["撮像済み"], ["撮像済み"], ["未撮像"], [null]] });
    return s;
  };
  it("曜日は 7 つそろって月曜から（記録のない曜日は 0）", () => {
    expect(store().run(text("weekly", "t8"), {}).rows).toEqual([["月", 1], ["火", 0], ["水", 0], ["木", 0], ["金", 0], ["土", 0], ["日", 2]]);
  });
  it("大分類ごと・撮像率（結果がまだの依頼は数えない）", () => {
    expect(store().run(text("weekly", "t9"), {}).rows).toEqual([["船舶", 2], ["航空機", 1]]);
    expect(store().run(text("weekly", "t7"), {}).rows).toEqual([[expect.closeTo(66.67, 1)]]);
  });
  it("まとめの文に入る列が、問いにすべてある", () => {
    const t = store().run(text("weekly", "t1"), {});
    const p = made("weekly").panels.find((x) => x.id === "t1")!;
    const used = [...p.body!.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]);
    expect(used.filter((c) => !t.columns.includes(c))).toEqual([]);
    expect(Object.fromEntries(t.columns.map((c, i) => [c, t.rows[0][i]]))).toEqual({
      画像: 2, 判読: 1, 記録: 3, 対象物: 2, 最多: "船舶（2 件）", 通報: 1, 採用: 4, 始め: "2026-12-21", 終わり: "2026-12-27",
    });
  });
});
