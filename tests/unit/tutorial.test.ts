// チュートリアル: 練習用のデータの答え（手順の文に書いた数と同じか）、進み具合の読み方。手順の形は e2e/tutorial.test.ts。
import { beforeAll, describe, expect, it } from "vitest";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { Database, setSqlite } from "../../src/sql/engine";
import { DAYS, RISE_DAYS, harborSql } from "../../src/dash/tutorial/harbor-sql";
import { readBook } from "../../src/dash/tutorial/progress";

let db: Database;
/** 練習用のデータ（today を今日として）への問い。 */
const ask = (sql: string, today = "2026-12-26") => db.run(`WITH 記録 AS (${harborSql(today)}) ${sql}`, {}).rows;

beforeAll(async () => {
  setSqlite(await sqlite3InitModule());
  db = new Database();
});

describe("練習用のデータ", () => {
  it("合計が最も多いのは中央港（手順の文の数と同じ）", async () => {
    expect(ask(`SELECT "港", COUNT(*) FROM 記録 GROUP BY 1 ORDER BY 2 DESC`)).toEqual([["中央港", 194], ["東港", 132], ["南港", 95], ["北港", 86], ["西港", 65]]);
    expect(ask(`SELECT "船の種類" FROM 記録 GROUP BY 1 ORDER BY COUNT(*) DESC LIMIT 1`)).toEqual([["貨物船"]]);
  });

  it("きのうまでの毎日にあり、12 日前から 1 日の数が増える。増えたのは南港だけで、多くはタンカー", async () => {
    // 年・うるう日をまたいでも同じ
    for (const today of ["2026-12-26", "2027-01-10", "2028-03-05"]) {
      const days = ask(`SELECT date("撮像日時"), COUNT(*), date('${today}', '-1 day') FROM 記録 GROUP BY 1 ORDER BY 1`, today);
      expect(days.length).toBe(DAYS);
      expect(days[DAYS - 1][0]).toBe(days[0][2]);
      const n = days.map((r) => Number(r[1]));
      const range = (a: number[]) => [Math.min(...a), Math.max(...a)];
      expect(range(n.slice(0, -RISE_DAYS))).toEqual([8, 12]);
      expect(range(n.slice(-RISE_DAYS))).toEqual([11, 17]);
      const ports = ask(`SELECT "港", SUM("撮像日時" >= date('${today}', '-12 days')), SUM("撮像日時" < date('${today}', '-12 days') AND "撮像日時" >= date('${today}', '-24 days')) FROM 記録 GROUP BY 1`, today);
      for (const [port, now, before] of ports) {
        if (port === "南港") expect([now, before]).toEqual([59, 8]);
        else expect(Math.abs(Number(now) - Number(before)), `${today} ${port}`).toBeLessThanOrEqual(10);
      }
      expect(ask(`SELECT "船の種類", COUNT(*) FROM 記録 WHERE "港" = '南港' AND "撮像日時" >= date('${today}', '-12 days') GROUP BY 1 ORDER BY 2 DESC LIMIT 1`, today)).toEqual([["タンカー", 42]]);
    }
  });

  it("位置の列（コース 3）: 南港のタンカーは 46 件。増えた分のほとんどは、港から離れた沖の 1 か所に停泊している", () => {
    const place = (sql: string) => db.run(`WITH 記録 AS (${harborSql("2026-12-26", true)}) ${sql}`, {}).rows;
    // 位置の列を足しても、ほかの列は同じ
    expect(place(`SELECT "記録番号", "撮像日時", "港", "船の種類", "活動", "全長" FROM 記録`)).toEqual(ask("SELECT * FROM 記録"));
    const off = `"緯度" < 35.345`;
    expect(place(`SELECT COUNT(*), SUM(${off}), SUM("活動" = '停泊') FROM 記録 WHERE "港" = '南港' AND "船の種類" = 'タンカー'`)).toEqual([[46, 40, 39]]);
    // 沖にいるのは、増えた分のタンカーだけ
    expect(place(`SELECT DISTINCT "港", "船の種類", date("撮像日時") >= '2026-12-14' FROM 記録 WHERE ${off}`)).toEqual([["南港", "タンカー", 1]]);
    expect(place(`SELECT "活動" FROM 記録 WHERE "港" = '南港' AND "船の種類" = 'タンカー' GROUP BY 1 ORDER BY COUNT(*) DESC LIMIT 1`)).toEqual([["停泊"]]);
  });
});

describe("進み具合", () => {
  it("手順の番号と「済み」だけを読む。壊れた値は、はじめから", () => {
    expect(readBook(null)).toEqual({});
    expect(readBook("{")).toEqual({});
    expect(readBook("[1]")).toEqual({});
    expect(readBook('{"first":{"at":3,"done":false},"narrow":{"at":0,"done":true,"x":1}}')).toEqual({ first: { at: 3, done: false }, narrow: { at: 0, done: true } });
    expect(readBook('{"first":{"at":-1},"narrow":{"at":1.5},"a b":{"at":2},"c":null,"d":{"at":1000,"done":"yes"}}')).toEqual({});
  });
});
