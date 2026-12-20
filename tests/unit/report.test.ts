// 「報告書として保存」のページの側（src/dash/report.ts）: MIKAGE の表の行 → 観測記録・不可範囲（MIKAGE の stores.py と同じ決まり）、
// 問い（ない列は NULL・消した行は読まない）、確度の段階、分類の候補。報告書そのものは tests/compare/report.test.ts が MIKAGE と比べる。
import { describe, expect, it } from "vitest";
import { Resolver } from "../../src/dash/templates";
import { DEFAULT_LEVELS, areasOfRows, kindChoices, levelsOf, obsOfRows, presentOf, reportSql } from "../../src/dash/report";
import { reportHtml, reportOptions, selectForReport } from "../../src/obs/report";
import { setZone } from "../../src/core/zone";

setZone("jst");

describe("報告書として保存（ページの側）", () => {
  it("問い: 役割の名前で選び、ない列は NULL、消した行は読まない。不可範囲の表がなければ読まない", () => {
    const r = new Resolver([{ kind: "TBL_OBSERVATION", name: "TBL_OBSERVATION", roles: {}, columns: [] }] as never);
    const q = reportSql(r);
    expect(q.records).toContain('"OBS_ID" AS "id"');
    expect(q.records).toContain('SHAPE AS "shape"');
    expect(q.records).toMatch(/WHERE "DELETED_AT" IS NULL$/);
    expect(q.areas).toBeNull();
    const known = new Resolver([
      { kind: "TBL_OBSERVATION", name: "TBL_OBSERVATION", roles: {}, columns: [{ name: "OBS_ID" }, { name: "OBJECT_ID" }] },
      { kind: "TBL_OBSERVATION_AREA", name: "TBL_OBSERVATION_AREA", roles: {}, columns: [{ name: "AREA_ID" }, { name: "UNSEEN_REASON" }] },
    ] as never);
    const k = reportSql(known);
    expect(k.records).toContain('NULL AS "kind"');
    expect(k.records).not.toContain("WHERE");
    expect(k.areas).toContain('"UNSEEN_REASON" AS "unseen"');
  });

  it("行 → 記録: 在不在の言葉・不可・数量（2 以上、偶数への丸め）・日時の文字・位置のない行は読まない", () => {
    const columns = ["id", "objectId", "objectName", "kind", "activity", "present", "unseen", "quantity", "imageTime", "created", "deleted", "confidence", "shape"];
    const rows = [
      ["R1", "T1", "船1", "船舶 > 貨物船", "停泊", 1, null, 2.5, "2026-12-01 09:00:00", "2026-12-01 10:00:00", null, "確定", "POINT (139.7 35.6)"],
      ["R2", "T1", "", "", "", "消失", "", 30, "2026-12-02 09:00:00", 1764637200000, null, "", "POINT (139.7 35.6)"],
      ["R3", "T2", "", "", "", 1, "雲", 5, null, "2026-12-03 09:00:00", null, "", "POINT (139.8 35.7)"],
      ["R4", "T3", "", "", "", null, "", 3.5, null, null, null, "", "POINT (139.8 35.7)"],
      ["R5", "T4", "", "", "", 1, "", null, null, null, null, "", ""],
      ["", "T5", "", "", "", 1, "", null, null, null, null, "", "POINT (1 2)"],
    ];
    const got = obsOfRows(columns, rows);
    expect(got.map((o) => o.id)).toEqual(["R1", "R2", "R3", "R4"]);
    expect(got[0]).toMatchObject({ present: true, quantity: 2, imageTime: Date.parse("2026-12-01T00:00:00Z"), lon: 139.7, lat: 35.6, kind: "船舶 > 貨物船" });
    expect(got[1]).toMatchObject({ present: false, quantity: 30, createdAt: 1764637200000 });
    expect(got[2]).toMatchObject({ present: false, unseen: "雲", quantity: null });
    expect(got[3]).toMatchObject({ present: true, quantity: 4, createdAt: 0 });
    expect([0, "0", "false", "なし", " 不在 ", "消失", false].map(presentOf)).toEqual([false, false, false, false, false, false, false]);
    expect([1, "1", "在", null, "", "はい"].map(presentOf)).toEqual([true, true, true, true, true, true]);
    const areas = areasOfRows(["id", "imageId", "unseen", "created"], [["A1", "I1", " 雲 ", "2026-12-01 00:00:00"], ["", "I2", "雲", null]]);
    expect(areas).toEqual([expect.objectContaining({ id: "A1", unseen: "雲", imageTime: null })]);
    // 読んだ記録から報告書まで
    const s = selectForReport(got, areas, reportOptions(), DEFAULT_LEVELS);
    const html = reportHtml(s, reportOptions({ records: true }), { store: "共有", author: "佐藤", made: Date.parse("2026-12-20T00:00:00Z"), map: null });
    expect(html).toContain("<h1>観測報告</h1>");
    expect(html).toContain("対象物 3 件（最新で所在 2・消失 1）");
    expect(html).toContain("<td>不可（雲）</td>");
  });

  it("確度の段階は設定ファイルから（文字か {label}、重複・空は除く）、なければ MIKAGE の既定", () => {
    expect(levelsOf({ observationVocabulary: { confidences: ["A", { label: " B " }, "A", "", { color: "#fff" }] } })).toEqual(["A", "B"]);
    expect(levelsOf({})).toEqual(DEFAULT_LEVELS);
    expect(levelsOf({ observationVocabulary: { confidences: [] } })).toEqual(DEFAULT_LEVELS);
  });

  it("分類の候補は記録の種別と、その上の段すべて", () => {
    const o = (kind: string) => ({ kind }) as never;
    expect(kindChoices([o("船舶 > 貨物船 > 〇〇級"), o("航空機"), o(""), o("船舶›支援船")])).toEqual(["航空機", "船舶", "船舶 > 貨物船", "船舶 > 貨物船 > 〇〇級", "船舶 > 支援船"]);
  });
});
