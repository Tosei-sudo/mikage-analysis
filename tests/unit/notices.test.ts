// 表示の部品「通知の流れ」（A15）の決まり: 見え方・時刻の列・読む条件・行の言葉・1 本にまとめる・新しい印。
import { describe, expect, it } from "vitest";
import {
  NOTICE_SOURCES, dayLabel, inListed, isNew, mergeNotices, noticeKindOf, noticeOf, noticeOpts, noticeWhere, seenKey, timeColumn,
} from "../../src/dash/notices";

const T = Date.UTC(2026, 11, 20, 0, 30, 0);

describe("通知の流れ", () => {
  it("見え方の既定: すべての種類・直近 3 日・1 分ごと", () => {
    expect(noticeOpts({})).toEqual({ kinds: NOTICE_SOURCES.map(([k]) => k), days: 3, every: 60 });
    expect(noticeOpts({ kinds: ["image", "alert", "x"], days: 7, every: 30 })).toEqual({ kinds: ["alert", "image"], days: 7, every: 30 });
    expect(noticeOpts({ days: 2, every: 5 })).toMatchObject({ days: 3, every: 60 });
  });

  it("表の種類 → 流れの種類", () => {
    expect(noticeKindOf("TBL_ALERT_LOG")).toBe("alert");
    expect(noticeKindOf("TBL_IMAGE_CATALOG")).toBe("image");
    expect(noticeKindOf("TBL_OBSERVATION")).toBeNull();
  });

  it("時刻の列: 役割が先。列を知っていれば、ある列から", () => {
    expect(timeColumn("alert", {})).toBe("REPORTED_AT");
    expect(timeColumn("image", { registered: "REG_TIME", acquired: "ACQ_TIME" })).toBe("REG_TIME");
    expect(timeColumn("image", { registered: "REG_TIME", acquired: "ACQ_TIME" }, ["IMG_ID", "ACQ_TIME"])).toBe("ACQ_TIME");
    expect(timeColumn("building", {}, ["CHANGE_ID", "CREATED_DATE"])).toBe("CREATED_DATE");
    expect(timeColumn("approval", {}, ["REQ_ID"])).toBe("");
  });

  it("読む条件: 決めた時刻から（UTC の TIMESTAMP）と設定ファイルの where", () => {
    expect(noticeWhere("REPORTED_AT", T)).toBe("REPORTED_AT >= TIMESTAMP '2026-12-20 00:30:00'");
    expect(noticeWhere("REG_TIME", T, "STATUS = 'PUBLISHED'")).toBe("(REG_TIME >= TIMESTAMP '2026-12-20 00:30:00') AND (STATUS = 'PUBLISHED')");
  });

  it("行の言葉: 通報・建物・承認・撮像予定・新着画像", () => {
    expect(noticeOf("alert", { OBJECTID: 3, REPORT_NAME: "定時報", TEXT: "\n横須賀港 船舶 3 隻\n2 行目", REPORTED_AT: T, REPORTED_BY: "sato", MANUAL: 1 }, {}, "REPORTED_AT", "通報記録"))
      .toMatchObject({ kind: "alert", at: T, title: "定時報・横須賀港 船舶 3 隻", sub: "通報者 sato・手動", key: "通報記録\n3" });
    expect(noticeOf("building", { OBJECTID: 1, BUILDING_ID: "B12", FIELD_NAME: "状態", OLD_VALUE: "建設中", NEW_VALUE: "完成", CHANGE_SOURCE: "画像", IMAGE_ID: "I1", CREATED_DATE: T, CREATED_USER: "suzuki" }, {}, "CREATED_DATE", "建物の変更記録"))
      .toMatchObject({ title: "建物 B12 の状態: 建設中 → 完成", sub: "画像・画像 I1・suzuki" });
    expect(noticeOf("approval", { OBJECTID: 9, REQ_NAME: "浦賀水道 夜間", ACTION: "承認", ACTOR: "tanaka", REQUEST_GROUP: "第1班", NOTE: "", ACTED_AT: T }, {}, "ACTED_AT", "承認"))
      .toMatchObject({ title: "浦賀水道 夜間: 承認", sub: "tanaka（第1班）" });
    expect(noticeOf("shot", { OBJECTID: 2, SATELLITE: "SAR-Y2", PASS_TIME: Date.UTC(2026, 11, 20, 12, 5), REQ_NAMES: "横須賀 定点", RUN_DATE: T }, {}, "RUN_DATE", "撮像の範囲")?.title)
      .toMatch(/^撮像予定 SAR-Y2 2026-12-20 21:05/);
    // 役割の名前（模擬サーバーの画像カタログ）
    expect(noticeOf("image", { OBJECTID: 5, IMG_ID: "OPTX1_A", REG_TIME: T, ACQ_TIME: Date.UTC(2026, 11, 19, 16, 30), SENSOR_NAME: "OPT-X1" },
      { id: "IMG_ID", registered: "REG_TIME", acquired: "ACQ_TIME", sensor: "SENSOR_NAME" }, "REG_TIME", "画像"))
      .toMatchObject({ title: "新着画像 OPTX1_A", sub: "OPT-X1・撮像 2026-12-20 01:30" });
    // 時刻がなければ入れない
    expect(noticeOf("alert", { OBJECTID: 4, REPORTED_AT: null }, {}, "REPORTED_AT", "通報記録")).toBeNull();
  });

  it("ダッシュボードのコメント: 一覧にあるダッシュボードのものだけ。どのダッシュボードかを添える", () => {
    const row = { OBJECTID: 7, COMMENT_ID: "DC-1", DASHBOARD_ID: "DB-A", PANEL_TITLE: "件数", PARENT_ID: "DC-0", BODY: "急増。確認\n2 行目", VIEW_STATE: "{}", AUTHOR_USER: "suzuki", COMMENTED_AT: T, RESOLVED_AT: null };
    expect(timeColumn("comment", {})).toBe("COMMENTED_AT");
    const n = noticeOf("comment", row, {}, "COMMENTED_AT", "コメント")!;
    expect(n).toMatchObject({ title: "suzuki: 急増。確認", sub: "件数・返信", dash: "DB-A", detail: row.BODY });
    expect(inListed([n], [{ id: "DB-A", title: "港の週のまとめ" }])[0].sub).toBe("「港の週のまとめ」・件数・返信");
    expect(inListed([n], [])).toEqual([]);
    const other = noticeOf("alert", { OBJECTID: 3, REPORTED_AT: T }, {}, "REPORTED_AT", "通報記録")!;
    expect(inListed([other], [])).toEqual([other]);
  });

  it("1 本にまとめる: 新しい順・同じものは 1 つ・上限まで。新しい印は見た時刻より後", () => {
    const n = (key: string, at: number) => ({ kind: "alert" as const, source: "s", at, title: key, sub: "", key, detail: "" });
    const all = mergeNotices([[n("a", 1), n("b", 5)], [n("c", 3), n("b", 5)]]);
    expect(all.map((x) => x.key)).toEqual(["b", "c", "a"]);
    expect(mergeNotices([[n("a", 1), n("b", 2), n("c", 3)]], 2).map((x) => x.key)).toEqual(["c", "b"]);
    expect(isNew(n("a", 10), 5)).toBe(true);
    expect(isNew(n("a", 5), 5)).toBe(false);
    expect(isNew(n("a", 10), null)).toBe(false);
  });

  it("見た時刻の名前（ダッシュボードとパネルごと）と日の見出し", () => {
    expect(seenKey("D1", "p3")).toBe("mikage-analysis:notices-seen:D1:p3");
    expect(seenKey("", "p3")).toBe("mikage-analysis:notices-seen:new:p3");
    expect(dayLabel("2026-12-20", "2026-12-20", "2026-12-19")).toBe("今日");
    expect(dayLabel("2026-12-19", "2026-12-20", "2026-12-19")).toBe("昨日");
    expect(dayLabel("2026-12-17", "2026-12-20", "2026-12-19")).toBe("2026-12-17");
  });
});
