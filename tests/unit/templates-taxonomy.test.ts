// テンプレート「分類体系と活動の棚卸し」の問い: 使われ方・下の分類の分・名前の変わった分類・似た名前・手入力の活動。
// 似た名前の決まり（SQL の NAME_SIMILAR）と、使用者の表（TBL_USERS）をページが読むこと。
import { beforeAll, describe, expect, it } from "vitest";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { ALL_SPECS } from "../../src/core/schema";
import { type Made, Resolver, type TableInfo } from "../../src/dash/templates";
import { TAXONOMY_TEMPLATES } from "../../src/dash/templates-taxonomy";
import { Database, col, setSqlite } from "../../src/sql/engine";
import { nameSimilar, quoteName } from "../../src/sql/text";

beforeAll(async () => {
  setSqlite(await sqlite3InitModule());
});

type Rows = Record<string, [string[], unknown[][]]>;
/** 表を足した SQLite と、テンプレートの一式（データの答えは、データの名前の表に）。 */
function world(tables: Rows): { db: Database; m: Made; get: (sql: string) => unknown[][] } {
  const db = new Database();
  const infos: TableInfo[] = [];
  const type = (c: string) => col(c, /^(OBJECTID|件数|人|チーム数|下の分類|似方|似た分類の件数|似た活動の件数)$/.test(c) ? "INTEGER" : "TEXT");
  for (const [name, [cols, rows]] of Object.entries(tables)) {
    db.add(name, cols.map(type), rows as never);
    infos.push({ name, kind: name, roles: {}, columns: cols.map((c) => ({ name: c })) });
  }
  const m = TAXONOMY_TEMPLATES[0].make(new Resolver(infos));
  for (const d of m.data) {
    const a = db.run(d.text);
    db.add(d.name, a.columns.map(type), a.rows as never);
  }
  return { db, m, get: (sql) => db.run(sql).rows };
}
const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 19).replace("T", " ");

const CLASSES: [string, string, string | null, number][] = [
  ["C1", "船舶", "停止: 停泊、錨泊、移動: 航行", 800], ["C2", "船舶 > 貨物船", null, 800], ["C3", "船舶 > コンテナ船", null, 800], ["C4", "船舶 > コンテナー船", null, 10],
  ["C5", "船舶 > 漁船", null, 800], ["C6", "航空機", null, 800], ["C7", "航空機 > 輸送機", null, 800], ["C8", "航空機 > その他", null, 800], ["C9", "船舶 > その他", null, 800],
  ["", "#諸元項目", null, 800],
];
/** 記録: 種別・分類 ID・活動・記録者・何日前・削除。 */
const RECORDS: [string, string | null, string, string, number, boolean?][] = [
  ["船舶 > 貨物船", "C2", "停泊", "佐藤", 3], ["船舶 > 貨物船", "C2", "停泊中", "suzuki", 5], ["船舶 > 旧貨物船", "C2", "航行", "佐藤", 200],
  ["船舶 > コンテナ船", "C3", "停泊", "佐藤", 120], ["航空機 > 輸送機", "C7", "駐機", "tanaka", 500], ["船舶 > 漁船", "C5", "航行", "佐藤", 1, true],
];
const tables = (over: Rows = {}): Rows => ({
  TBL_TAXONOMY: [["OBJECTID", "CLASS_ID", "PATH", "ACTIVITIES", "CREATED_DATE", "CREATED_USER"], CLASSES.map(([id, path, acts, made], i) => [i + 1, id, path, acts, ago(made), "admin"])],
  TBL_OBSERVATION: [["OBJECTID", "OBS_ID", "KIND", "CLASS_ID", "ACTIVITY", "OBSERVER", "IMAGE_TIME", "CREATED_AT", "DELETED_AT", "OBJECT_NAME", "NOTE", "IMAGE_NAME"],
    RECORDS.map(([kind, id, act, who, days, gone], i) => [i + 1, `R${i + 1}`, kind, id, act, who, ago(days + 400), ago(days), gone ? ago(0) : null, "", "", ""])],
  TBL_USERS: [["USER_NAME", "RECORDER_NAME", "PRIMARY_TEAM"], [["sato", "佐藤", "第 1 チーム"], ["suzuki", "鈴木", "第 2 チーム"], ["tanaka", "田中", ""]]],
  ...over,
});

describe("分類体系と活動の棚卸し", () => {
  it("使われ方は記録日時から。件数は下の分類の分も、名前の変わった分類は分類 ID で今の分類に。消した記録と諸元項目の行は数えない", () => {
    const { db, get } = world(tables());
    expect(get(`SELECT "分類", "使用状況", "件数", "人", "使用チーム", "下の分類" FROM "分類" ORDER BY "CLASS_ID"`)).toEqual([
      ["船舶", "使用中", 4, 2, "第 1 チーム、第 2 チーム", 5], ["船舶 > 貨物船", "使用中", 3, 2, "第 1 チーム、第 2 チーム", 0],
      ["船舶 > コンテナ船", "90 日以上なし", 1, 1, "第 1 チーム", 0], ["船舶 > コンテナー船", "追加したばかり", 0, null, null, 0], ["船舶 > 漁船", "未使用", 0, null, null, 0],
      ["航空機", "1 年以上なし", 1, 1, "チームなし", 2], ["航空機 > 輸送機", "1 年以上なし", 1, 1, "チームなし", 0], ["航空機 > その他", "未使用", 0, null, null, 0],
      ["船舶 > その他", "未使用", 0, null, null, 0],
    ]);
    db.close();
  });

  it("似た名前の分類は記録の多い方を左に。「その他」どうしは出さない", () => {
    const { db, get } = world(tables());
    expect(get(`SELECT * FROM "似た分類"`)).toEqual([["船舶", "同じ名前", 100, "船舶 > コンテナ船", 1, "船舶 > コンテナー船", 0]]);
    db.close();
  });

  it("活動は見出しを外して 1 語ずつ。どの分類の「活動」にもない言葉は手入力、活動の欄のない大分類は「一覧なし」", () => {
    const { db, get } = world(tables());
    expect(get(`SELECT "大分類", "活動", "一覧", "使用状況", "件数" FROM "活動一覧" ORDER BY 1, 2`)).toEqual([
      ["航空機", "駐機", "一覧なし", "1 年以上なし", 1], ["船舶", "停泊", "一覧にあり", "使用中", 2], ["船舶", "停泊中", "手入力", "使用中", 1],
      ["船舶", "航行", "一覧にあり", "90 日以上なし", 1], ["船舶", "錨泊", "一覧にあり", "未使用", 0],
    ].sort((a, b) => (String(a[0]) < String(b[0]) ? -1 : String(a[0]) > String(b[0]) ? 1 : String(a[1]) < String(b[1]) ? -1 : 1)));
    expect(get(`SELECT "活動", "件数", "似た活動", "似た活動の件数" FROM "似た活動"`)).toEqual([["停泊", 2, "停泊中", 1]]);
    db.close();
  });

  it("どのパネルの問いも答えが出る。使用者の表・作成日時・活動の欄がなければ、その列とパネルなしで", () => {
    const run = ({ db, m }: { db: Database; m: Made }) => {
      for (const p of m.panels) if (p.text) expect(() => db.run(p.text), p.title).not.toThrow();
      db.close();
      return m.panels.map((p) => p.title);
    };
    const all = run(world(tables()));
    expect(all).toEqual(expect.arrayContaining(["1 チームのみが使用する分類", "月ごとに増えた分類", "活動の使用状況（手入力・件数の少ない順）"]));
    const t = tables();
    delete t.TBL_USERS;
    t.TBL_TAXONOMY = [["OBJECTID", "PATH"], CLASSES.map((c, i) => [i + 1, c[1]])];
    const few = run(world(t));
    expect(few).toEqual(expect.arrayContaining(["1 人のみが使用する分類", "使用状況の割合"]));
    expect(few.some((x) => x.includes("活動"))).toBe(false);
  });

  it("使用者の表を設定ファイルの users から読む（条件「チーム・人」の主たるチームにも使う）", () => {
    expect(ALL_SPECS.find((s) => s?.t === "TBL_USERS")).toMatchObject({ at: ["users"] });
  });
});

describe("NAME_SIMILAR", () => {
  it("書き方の違いは 100。語の並びや足した字の違いは高く、英数字や漢字 1 字の違いは別の言葉", () => {
    for (const [a, b] of [["コンテナ船", "コンテナー船"], ["トラツク", "ﾄﾗｯｸ"], ["くれーん", "クレーン"], ["C-130H", "Ｃ１３０Ｈ"]]) expect(nameSimilar(a, b), `${a}・${b}`).toBe(100);
    for (const [a, b] of [["大型トラック", "トラック（大型）"], ["停泊", "停泊中"], ["貨物船", "一般貨物船"]]) {
      expect(nameSimilar(a, b), `${a}・${b}`).toBeGreaterThanOrEqual(60);
      expect(nameSimilar(b, a)).toBe(nameSimilar(a, b));
    }
    for (const [a, b] of [["C-130H", "C-130J"], ["大型船", "小型船"], ["輸送機", "輸送艦"], ["停泊", "航行"], ["", "停泊"], ["船", "艦"]]) expect(nameSimilar(a, b), `${a}・${b}`).toBeLessThan(60);
  });
  it("SQL で。NULL は NULL", () => {
    const db = new Database();
    expect(db.run(`SELECT NAME_SIMILAR('コンテナ船', 'コンテナー船'), NAME_SIMILAR(NULL, 'a'), ${quoteName("x")} FROM (SELECT 1 AS x)`).rows).toEqual([[100, null, 1]]);
    db.close();
  });
});
