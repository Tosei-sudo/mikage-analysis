// 表示の部品「分担の状況」（A10）の決まり: 分担の行の読み方・人ごと・画像ごと・保留が長いものが先・記録の数の問い。
import { describe, expect, it } from "vitest";
import {
  ageText, countKey, countSql, countsOf, obsCols, workCols, workCounts, workImages, workOpts, workPeople, workRows,
} from "../../src/dash/assignments";
import { offsetMs } from "../../src/core/zone";

const H = 3_600_000;
const NOW = Date.UTC(2026, 11, 20, 0, 0, 0);
/** 時刻の表示の時刻の文字（SQLite に入る形）。 */
const at = (ms: number) => new Date(ms + offsetMs()).toISOString().slice(0, 19).replace("T", " ");
const COLUMNS = ["IMAGE_ID", "IMAGE_NAME", "ASSIGNEE", "STATUS", "TAKEN_AT", "DONE_AT", "UPDATED_DATE"];
const ROWS: unknown[][] = [
  ["I1", "OPTX1_A", "suzuki", "作業中", at(NOW - 5 * H), null, at(NOW - 5 * H)],
  ["I2", "SARY1_B", "suzuki", "保留", at(NOW - 80 * H), null, at(NOW - 60 * H)],
  ["I3", "OPTX2_C", "sato", "保留", at(NOW - 10 * H), null, at(NOW - 3 * H)],
  ["I1", "OPTX1_A", "tanaka", "作業中", at(NOW - 2 * H), null, null],
  ["I4", "OPTX1_D", "sato", "完了", at(NOW - 50 * H), at(NOW - 30 * H), at(NOW - 30 * H)],
  ["I5", "OPTX1_E", "tanaka", "完了", at(NOW - 400 * H), at(NOW - 300 * H), null],
];
const o = workOpts({});
const cols = workCols(COLUMNS, {});
const rows = workRows(COLUMNS, ROWS, cols);

describe("分担の状況", () => {
  it("見え方の既定: 48 時間以上の保留・直近 7 日の完了・人ごと", () => {
    expect(o).toEqual({ hold: 48, doneDays: 7, by: "people" });
    expect(workOpts({ hold: 24, doneDays: 30, by: "images" })).toEqual({ hold: 24, doneDays: 30, by: "images" });
    expect(workOpts({ hold: 5, doneDays: "x" })).toEqual({ hold: 48, doneDays: 7, by: "people" });
  });

  it("列は役割（設定ファイルの fields）を先に、なければ既定の名前", () => {
    expect(cols).toMatchObject({ image: "IMAGE_ID", who: "ASSIGNEE", status: "STATUS", taken: "TAKEN_AT", updated: "UPDATED_DATE" });
    expect(workCols(["IMG", "WHO"], { imageId: "IMG", assignee: "WHO" })).toMatchObject({ image: "IMG", who: "WHO", status: "" });
  });

  it("行: 保留は最後に変えた日時から、作業中は担当にした日時から、完了は完了日時から", () => {
    expect(rows).toHaveLength(6);
    expect(rows[1]).toMatchObject({ image: "I2", label: "SARY1_B", status: "保留", since: NOW - 60 * H });
    expect(rows[0].since).toBe(NOW - 5 * H);
    expect(rows[4].since).toBe(NOW - 30 * H);
    // 状態が空は作業中
    expect(workRows(["IMAGE_ID", "ASSIGNEE"], [["X", "a"]], workCols(["IMAGE_ID", "ASSIGNEE"]))[0].status).toBe("作業中");
  });

  it("上の数: 作業中・保留・長い保留・決めた日数の中の完了・人", () => {
    expect(workCounts(rows, NOW, o)).toEqual({ working: 2, held: 2, longHeld: 1, done: 1, people: 3 });
    expect(workCounts(rows, NOW, { ...o, doneDays: 30 }).done).toBe(2);
  });

  it("人ごと: 長い保留のある人が先。担当の画像は保留が長いものから", () => {
    const people = workPeople(rows, NOW, o, null);
    expect(people.map((x) => x.who)).toEqual(["suzuki", "sato", "tanaka"]);
    expect(people[0]).toMatchObject({ working: 1, held: 1, longHeld: 1, done: 0, records: null });
    expect(people[0].items.map((x) => x.image)).toEqual(["I2", "I1"]);
    expect(people[1]).toMatchObject({ working: 0, held: 1, done: 1 });
    // 決めた日数より前の完了だけの人は出ない（tanaka は作業中があるので出る）
    expect(workPeople(rows.filter((x) => x.who !== "tanaka" || x.status === "完了"), NOW, o, null).map((x) => x.who)).toEqual(["suzuki", "sato"]);
  });

  it("人ごと: 選ぶときの名前は表のとおり（大文字・小文字の違いはすべて。名前のない分担は選べない）", () => {
    const list = workRows(["IMAGE_ID", "ASSIGNEE"], [["X", "sato"], ["Y", "SATO"], ["Z", null]], workCols(["IMAGE_ID", "ASSIGNEE"]));
    expect(workPeople(list, NOW, o, null).map((x) => [x.who, x.names]).sort()).toEqual([["sato", ["sato", "SATO"]], ["（名前なし）", []]]);
  });

  it("画像ごと: 作業中・保留の人がいる画像。保留が長い画像が先", () => {
    const images = workImages(rows, NOW, null);
    expect(images.map((x) => x.image)).toEqual(["I2", "I3", "I1"]);
    expect(images[2].holders.map((x) => x.who)).toEqual(["suzuki", "tanaka"]);
  });

  it("記録の数: 人は本人の記録、画像は一番早く担当にした人から数えた数", () => {
    const counts = countsOf(["image", "who", "n_all", "n_mine"], [["I1", "suzuki", 7, 4], ["I1", "tanaka", 3, 3], ["I2", "SUZUKI", 2, 2], ["I4", "sato", 5, 5]]);
    expect(counts.get(countKey("I2", "suzuki"))).toEqual({ all: 2, mine: 2 });
    const people = workPeople(rows, NOW, o, counts);
    expect(people.find((x) => x.who === "suzuki")?.records).toBe(6);
    expect(people.find((x) => x.who === "sato")?.records).toBe(5);
    expect(workImages(rows, NOW, counts).find((x) => x.image === "I1")?.records).toBe(7);
  });

  it("記録の数の問い: 画像で突き合わせ、担当にした時刻より前・消した記録は数えない", () => {
    const oc = obsCols(["OBS_ID", "IMAGE_ID", "OBSERVER", "CREATED_AT", "DELETED_AT"], { imageId: "IMAGE_ID", recordedBy: "OBSERVER", created: "CREATED_AT", deleted: "DELETED_AT" });
    const text = countSql("分担", cols, "観測記録", oc);
    expect(text).toContain('FROM "分担" a JOIN "観測記録" o ON o."IMAGE_ID" = a."IMAGE_ID"');
    expect(text).toContain('(a."TAKEN_AT" IS NULL OR o."CREATED_AT" >= a."TAKEN_AT")');
    expect(text).toContain('o."DELETED_AT" IS NULL');
    expect(text).toContain('lower(trim(o."OBSERVER")) = lower(trim(a."ASSIGNEE"))');
    expect(countSql("分担", cols, "観測記録", obsCols(["OBS_ID"]))).toBe("");
  });

  it("経った時間の言葉", () => {
    expect(ageText(20 * 60_000)).toBe("20 分");
    expect(ageText(5 * H)).toBe("5 時間");
    expect(ageText(47 * H)).toBe("47 時間");
    expect(ageText(80 * H)).toBe("3 日");
  });
});
