// 作業データ: SQLite のファイルにして開き直す・「最新にする」で変わった行だけ読む。
import { beforeAll, describe, expect, it } from "vitest";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { setSqlite } from "../../src/sql/engine";
import { readEsri, type Table } from "../../src/sql/esri-read";
import { FORMAT, WorkFileError, exportWork, importWork } from "../../src/work/file";
import { MARGIN_MS, refreshTable, refreshWork, utcTimestamp } from "../../src/work/refresh";
import { tablesOfWork, workLabel, type Work, type WorkTable } from "../../src/work/store";
import { FakeEsri, FakeLayer, ms } from "./helpers/fake-esri";

beforeAll(async () => {
  setSqlite(await sqlite3InitModule());
});

const [S, D, T] = ["esriFieldTypeString", "esriFieldTypeDouble", "esriFieldTypeDate"];
const URL = "https://x/arcgis/rest/services/Obs/FeatureServer/0";
const table = (name = "TBL_OBSERVATION"): Table => ({ name, title: "観測記録", kind: "TBL_OBSERVATION", url: URL, where: null, roles: { kind: "KIND" }, spatial: null, columns: [] });

function setup(editTracking = true) {
  const fake = new FakeEsri();
  const layer = fake.addLayer(URL, new FakeLayer({ KIND: S, LEN: D, EDITED: T }, 2));
  if (editTracking) layer.extra = { editFieldsInfo: { editDateField: "EDITED" } };
  const old = ms("2026-11-01 00:00:00");
  for (let i = 0; i < 5; i++) layer.add({ KIND: i % 2 ? "船" : "車", LEN: i * 10, EDITED: old }, { x: 139 + i / 10, y: 35, spatialReference: { wkid: 4326 } });
  return { fake, layer, old };
}

async function workOf(fake: FakeEsri, readAt: number, condition = ""): Promise<WorkTable> {
  const client = { ...fake.client(), ignoreWork: true };
  const t = table();
  const info = await client.layer(URL, true);
  const got = await readEsri(client, t, condition, { shape: true, limit: 1000 });
  return { name: t.name, title: t.title, kind: t.kind, url: t.url, where: null, roles: t.roles, condition, readAt, info, columns: got.columns, rows: got.rows };
}

describe("作業データのファイル", () => {
  it("SQLite にして開き直すと、表・列・行・読んだときのことが同じ", async () => {
    const { fake } = setup();
    const t = await workOf(fake, ms("2026-11-02 00:00:00"), "LEN >= 10");
    expect(t.columns.map((c) => c.name)).toEqual(["OBJECTID", "KIND", "LEN", "EDITED", "SHAPE"]);
    expect(t.rows).toHaveLength(4);
    const w: Work = { name: "", savedAt: null, tables: new Map([[t.name, t]]) };
    const bytes = exportWork(w, "config.json", ms("2026-11-03 00:00:00"));
    expect(new TextDecoder().decode(bytes.subarray(0, 15))).toBe("SQLite format 3");
    const back = importWork(bytes, "作業データ.sqlite");
    expect(back.name).toBe("作業データ.sqlite");
    expect(back.savedAt).toBe(ms("2026-11-03 00:00:00"));
    const u = back.tables.get("TBL_OBSERVATION")!;
    expect(u.rows).toEqual(t.rows);
    expect(u.columns).toEqual(t.columns);
    expect(u.condition).toBe("LEN >= 10");
    expect(u.readAt).toBe(t.readAt);
    expect(u.info.raw).toEqual(t.info.raw);
    expect(u.roles).toEqual({ kind: "KIND" });
    expect(tablesOfWork(back).map((x) => x.name)).toEqual(["TBL_OBSERVATION"]);
    expect(workLabel(back)).toContain("1 表 4 行");
  });

  it("ほかのファイルは開かない", () => {
    expect(() => importWork(new TextEncoder().encode("x".repeat(200)), "a.sqlite")).toThrow(WorkFileError);
    // ただの SQLite（作業データの表がない）
    const w: Work = { name: "", savedAt: null, tables: new Map() };
    const bytes = exportWork(w, "", 0);
    expect(importWork(bytes, "a").tables.size).toBe(0);
    expect(FORMAT).toBe("mikage-analysis-work");
  });
});

describe("最新にする", () => {
  it("編集の日時の列があれば、前に読んだときより後に変わった行だけを読み、消えた行を消す", async () => {
    const { fake, layer } = setup();
    const readAt = ms("2026-11-10 00:00:00");
    const t = await workOf(fake, readAt);
    // サーバーで: 1 行を直し、1 行を消し、1 行を足す
    layer.rows[0].attributes.LEN = 999;
    layer.rows[0].attributes.EDITED = ms("2026-11-12 00:00:00");
    layer.rows.splice(1, 1);
    layer.add({ KIND: "船", LEN: 7, EDITED: ms("2026-11-12 00:00:00") }, { x: 140, y: 36, spatialReference: { wkid: 4326 } });
    fake.asked.length = 0;
    const [next, what] = await refreshTable({ ...fake.client(), ignoreWork: true }, t, { limit: 1000, now: ms("2026-11-12 01:00:00") });
    expect(what).toMatchObject({ how: "changed", read: 2, removed: 1, rows: 5 });
    expect(next.rows.map((r) => r[2])).toEqual([999, 20, 30, 40, 7]);
    expect(next.rows[4][4]).toBe("POINT (140 36)");
    expect(next.readAt).toBe(ms("2026-11-12 01:00:00"));
    const wheres = fake.asked.map(([, f]) => f.where ?? "");
    expect(wheres.some((w) => w.includes(`EDITED >= ${utcTimestamp(readAt - MARGIN_MS)}`))).toBe(true);
    expect(fake.asked.some(([, f]) => f.returnIdsOnly === "true")).toBe(true);
  });

  it("前に読んだ時刻の 2 日前から読む（時刻のずれを含める）", async () => {
    const { fake, layer } = setup();
    const t = await workOf(fake, ms("2026-11-10 00:00:00"));
    layer.rows[2].attributes.LEN = 555;
    layer.rows[2].attributes.EDITED = ms("2026-11-08 12:00:00"); // 読んだときより前だが、ずれの幅の中
    const [next, what] = await refreshTable({ ...fake.client(), ignoreWork: true }, t, { limit: 1000 });
    expect(what.read).toBe(1);
    expect(next.rows[2][2]).toBe(555);
  });

  it("編集の日時の列がなければ、まるごと読み直す", async () => {
    const { fake, layer } = setup(false);
    const t = await workOf(fake, ms("2026-11-10 00:00:00"));
    layer.rows[0].attributes.LEN = 1;
    const w: Work = { name: "a.sqlite", savedAt: 1, tables: new Map([[t.name, t]]) };
    const seen: string[] = [];
    const [next, done] = await refreshWork({ ...fake.client(), ignoreWork: true }, w, { limit: 1000, progress: (n) => seen.push(n) });
    expect(done).toEqual([{ name: "TBL_OBSERVATION", how: "whole", read: 5, removed: 0, rows: 5 }]);
    expect(next.tables.get("TBL_OBSERVATION")!.rows[0][2]).toBe(1);
    expect(seen).toEqual(["TBL_OBSERVATION"]);
  });

  it("読み込み条件はそのまま使い、取消で止まる", async () => {
    const { fake } = setup();
    const t = await workOf(fake, ms("2026-11-10 00:00:00"), "KIND = '船'");
    expect(t.rows).toHaveLength(2);
    const [next] = await refreshTable({ ...fake.client(), ignoreWork: true }, t, { limit: 1000 });
    expect(next.rows).toHaveLength(2);
    const w: Work = { name: "", savedAt: null, tables: new Map([[t.name, t]]) };
    await expect(refreshWork({ ...fake.client(), ignoreWork: true }, w, { limit: 1000, cancelled: () => true })).rejects.toThrow("取消");
  });
});
