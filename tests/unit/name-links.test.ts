// 名前の横の ID（src/core/name-links.ts）: 読んだ名前がいまの名前になることと、SQL の読み込みの計画（src/sql/plan.ts）が、サーバーの行の名前が
// 違っても行を落とさないこと。MIKAGE の mikage/tests/test_name_links.py・test_analysis_names.py を移したもの。
import { beforeAll, beforeEach, describe as group, expect, it } from "vitest";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { type Directory, type Link, NameLinks, linksOf } from "../../src/core/name-links";
import * as cache from "../../src/sql/cache";
import { setSqlite } from "../../src/sql/engine";
import { CHUNK, type Client, EsriFailure, type Table, readEsri } from "../../src/sql/esri-read";
import { type Read, prepareReads, readTables, runOn } from "../../src/sql/plan";
import { referenced } from "../../src/sql/text";
import { FakeEsri, FakeLayer } from "./helpers/fake-esri";

const S = "esriFieldTypeString";
const url = (n: number) => `https://example.com/arcgis/rest/services/N/FeatureServer/${n}`;
const [TEAMS, HISTORY, QUOTAS, SHARES, RULES, ALERTS, FENCES] = [0, 1, 2, 3, 4, 5, 6].map(url);
const TEAM: Directory = { url: TEAMS, id: "TEAM_ID", names: ["GROUP_NAME"] };
const LINKS: Link[] = [
  { url: HISTORY, id: "TEAM_ID", names: ["REQUEST_GROUP"], to: TEAM },
  { url: SHARES, id: "TEAM_ID", names: ["REQUEST_GROUP"], to: TEAM },
  { url: SHARES, id: "QUOTA_ID", names: ["SENSOR", "MODE"], to: { url: QUOTAS, id: "QUOTA_ID", names: ["SENSOR", "MODE"] } },
  { url: TEAMS, id: "JOIN_RULE_IDS", names: ["JOIN_RULES"], to: { url: RULES, id: "JOIN_RULE_ID", names: ["NAME"] }, many: true },
  { url: ALERTS, id: "GEOFENCE_ID", names: ["GEOFENCE_NAME"], to: { url: FENCES, id: "GEOFENCE_ID", names: ["NAME"] }, typed: true },
];
const TABLES: Table[] = [["TEAMS", TEAMS], ["HISTORY", HISTORY], ["QUOTAS", QUOTAS], ["SHARES", SHARES]]
  .map(([name, at]) => ({ name, title: name, kind: "", url: at, where: null, roles: {}, spatial: null, columns: [] }));

beforeAll(async () => {
  setSqlite(await sqlite3InitModule());
});
beforeEach(() => {
  cache.clear();
  CHUNK.size = 500;
});

function server(page = 1000): FakeEsri {
  const fake = new FakeEsri(true);
  const layer = (at: string, ...fields: string[]) => fake.addLayer(at, new FakeLayer(Object.fromEntries(fields.map((n) => [n, S])), page));
  const teams = layer(TEAMS, "TEAM_ID", "GROUP_NAME", "JOIN_RULES", "JOIN_RULE_IDS");
  teams.add({ TEAM_ID: "TEAM-000001", GROUP_NAME: "第1班", JOIN_RULES: "昔の規則", JOIN_RULE_IDS: "JR-000001" });
  teams.add({ TEAM_ID: "TEAM-000002", GROUP_NAME: "Alpha", JOIN_RULES: null, JOIN_RULE_IDS: null });
  layer(RULES, "JOIN_RULE_ID", "NAME").add({ JOIN_RULE_ID: "JR-000001", NAME: "規則" });
  const quotas = layer(QUOTAS, "QUOTA_ID", "SENSOR", "MODE");
  quotas.add({ QUOTA_ID: "QUOTA-000001", SENSOR: "光学", MODE: null });
  quotas.add({ QUOTA_ID: "QUOTA-000002", SENSOR: "SAR", MODE: "Spot" });
  layer(HISTORY, "REQ_ID", "REQUEST_GROUP", "TEAM_ID");
  layer(SHARES, "REQUEST_GROUP", "TEAM_ID", "SENSOR", "MODE", "QUOTA_ID");
  layer(ALERTS, "GEOFENCE_NAME", "GEOFENCE_ID");
  layer(FENCES, "GEOFENCE_ID", "NAME").add({ GEOFENCE_ID: "GF-000001", NAME: "港" });
  return fake;
}
const history = (fake: FakeEsri, ...rows: [string | null, string | null][]) =>
  rows.forEach(([team, id], i) => fake.layers.get(HISTORY)!.add({ REQ_ID: `R${i}`, REQUEST_GROUP: team, TEAM_ID: id }));

/** esri() と同じに、答えの名前を直す Client。 */
function through(fake: FakeEsri, now?: () => number): Client & { names: NameLinks } {
  const c = fake.client();
  const ask = async (at: string, params: Record<string, string>) => {
    const [form, named] = await names.asked(at, params);
    const answer = at.endsWith("/query") ? await c.ask(at, form) : (await c.layer(at)).raw;
    names.learn(at, answer);
    await names.put(answer, named);
    return answer;
  };
  const names = new NameLinks(LINKS, ask, now);
  return { ...c, ask, shown: (at, columns) => names.shown(at, columns), names };
}
const asked = (fake: FakeEsri, at: string, what = "where") => fake.asked.filter(([u, form]) => u === `${at}/query` && form.returnCountOnly !== "true").map(([, form]) => form[what] ?? "");
const answered = async (c: Client, at: string, outFields: string, more: Record<string, string> = {}): Promise<Record<string, unknown>[]> =>
  (await c.ask(`${at}/query`, { where: "1=1", outFields, returnGeometry: "false", ...more })).features.map((f: any) => f.attributes);

async function run(fake: FakeEsri, sql: string, values: Record<string, unknown> = {}, plan = true, client = through(fake)): Promise<unknown[][]> {
  const used = referenced(sql, TABLES.map((t) => t.name));
  const tables = TABLES.filter((t) => used.includes(t.name));
  const reads: Read[] = plan ? await readTables(client, await prepareReads(client, tables.map((t) => [t, null]), sql, { values }), { limit: 100_000 })
    : await Promise.all(tables.map(async (table) => ({ table, ...(await readEsri(client, table, "", {})), note: "" })));
  return runOn(reads, sql, values).rows.map((r) => JSON.stringify(r)).sort().map((r) => JSON.parse(r));
}

group("名前の横の ID", () => {
  it("読んだ名前は、ID の行のいまの名前に", async () => {
    const fake = server();
    history(fake, ["昔の名前", "TEAM-000001"], ["Alpha", null], ["昔の名前", null], ["なくなった班", "TEAM-000009"], [null, null], ["昔の名前", " team-000002 "]);
    const c = through(fake);
    const teams = async (fields: string) => (await answered(c, HISTORY, fields)).map((a) => a.REQUEST_GROUP);
    const now = ["第1班", "Alpha", "昔の名前", "なくなった班", null, "Alpha"];
    expect(await teams("*")).toEqual(now);
    expect(await teams("REQ_ID,REQUEST_GROUP")).toEqual(now);
    expect(asked(fake, HISTORY, "outFields")).toEqual(["*", "REQ_ID,REQUEST_GROUP,TEAM_ID"]);
    // チームの表は 1 度だけ、ID と名前だけ
    expect(asked(fake, TEAMS, "outFields")).toEqual(["OBJECTID,TEAM_ID,GROUP_NAME"]);
    // 名前を読まない・行を返さない・サーバーがまとめる問いは、そのまま
    await answered(c, HISTORY, "REQ_ID");
    await c.ask(`${HISTORY}/query`, { where: "1=1", returnCountOnly: "true" });
    await answered(c, HISTORY, "REQUEST_GROUP", { returnDistinctValues: "true" });
    expect(asked(fake, HISTORY, "outFields").slice(2)).toEqual(["REQ_ID", "REQUEST_GROUP"]);
  });

  it("2 つの列の名前・名前の並び・ArcGIS Pro で直す表", async () => {
    const fake = server();
    fake.layers.get(SHARES)!.add({ SENSOR: "旧", MODE: "旧", QUOTA_ID: "QUOTA-000001" });
    expect((await answered(through(fake), SHARES, "SENSOR,MODE")).map((a) => [a.SENSOR, a.MODE])).toEqual([["光学", null]]);
    // 並び: ID のある名前だけ直す。数が合わなければ、書いてある名前のまま
    const rules = fake.layers.get(TEAMS)!;
    rules.add({ JOIN_RULES: "ない規則, 昔の規則", JOIN_RULE_IDS: ", JR-000001" });
    rules.add({ JOIN_RULES: "昔の規則、足した規則", JOIN_RULE_IDS: "JR-000001" });
    expect((await answered(through(fake), TEAMS, "JOIN_RULES")).map((a) => a.JOIN_RULES)).toEqual(["規則", null, "ない規則, 規則", "昔の規則、足した規則"]);
    // 通報の条件: いまある名前・空・* は書いてあるまま、改名の前の名前は ID で
    const alerts = fake.layers.get(ALERTS)!;
    fake.layers.get(FENCES)!.add({ GEOFENCE_ID: "GF-000002", NAME: "空港" });
    for (const name of ["空港", "*", null, "前の港"]) alerts.add({ GEOFENCE_NAME: name, GEOFENCE_ID: "GF-000001" });
    expect((await answered(through(fake), ALERTS, "*")).map((a) => a.GEOFENCE_NAME)).toEqual(["空港", "*", null, "港"]);
  });

  it("1 つの ID が何行かの表では、その中の行の名前はそのまま", async () => {
    const fake = server();
    fake.layers.get(TEAMS)!.add({ TEAM_ID: "TEAM-000001", GROUP_NAME: "第1班 夜" });
    history(fake, ["第1班 夜", "TEAM-000001"], ["昔の名前", "TEAM-000001"], ["ALPHA", "TEAM-000002"]);
    expect((await answered(through(fake), HISTORY, "*")).map((a) => a.REQUEST_GROUP)).toEqual(["第1班 夜", "第1班", "Alpha"]);
    expect(await run(fake, "SELECT REQ_ID FROM HISTORY WHERE REQUEST_GROUP = '第1班 夜'")).toEqual([["R0"]]);
    expect(await run(fake, "SELECT REQ_ID FROM HISTORY WHERE REQUEST_GROUP = '第1班'")).toEqual([["R1"]]);
  });

  it("指される表は 1 分ごとに読み直し、読めない間は名前のまま", async () => {
    const fake = server();
    let now = 0;
    history(fake, ["昔の名前", "TEAM-000001"]);
    const c = through(fake, () => now);
    const team = async () => (await answered(c, HISTORY, "REQUEST_GROUP"))[0].REQUEST_GROUP;
    const answer = fake.answer.bind(fake);
    let down = true;
    fake.answer = (at, form) => {
      if (down && at.startsWith(TEAMS)) throw new EsriFailure("止まっている", 500);
      return answer(at, form);
    };
    expect(await team()).toBe("昔の名前");
    down = false;
    expect(await team()).toBe("昔の名前"); // 30 秒は聞き直さない
    now = 31_000;
    expect(await team()).toBe("第1班");
    fake.layers.get(TEAMS)!.rows[0].attributes.GROUP_NAME = "第一班";
    expect(await team()).toBe("第1班");
    now = 92_000;
    expect(await team()).toBe("第一班");
    // 読み直せなければ、前に読んだ名前で
    [down, now] = [true, 200_000];
    expect(await team()).toBe("第一班");
  });

  it("ID の列がまだない表は、名前だけで", async () => {
    const fake = server();
    history(fake, ["第1班", null]);
    delete fake.layers.get(TEAMS)!.types.TEAM_ID;
    expect(await run(fake, "SELECT REQ_ID FROM HISTORY WHERE REQUEST_GROUP = '第1班'")).toEqual([["R0"]]);
    expect(asked(fake, HISTORY)).toEqual(["(REQUEST_GROUP = '第1班')"]);
    delete fake.layers.get(HISTORY)!.types.TEAM_ID;
    fake.asked.length = 0;
    await answered(through(fake), HISTORY, "REQUEST_GROUP");
    expect(asked(fake, HISTORY, "outFields")).toEqual(["REQUEST_GROUP"]);
  });
});

group("読み込みの計画", () => {
  it("名前の条件は、その名前の ID も聞く", async () => {
    const fake = server();
    history(fake, ["旧第1班", "TEAM-000001"], ["旧第1班", "team-000001"], ["第1班", null], ["第1班", "TEAM-000002"], [null, "TEAM-000001"]);
    expect(await run(fake, "SELECT REQ_ID, REQUEST_GROUP FROM HISTORY WHERE REQUEST_GROUP = '第1班'")).toEqual([["R0", "第1班"], ["R1", "第1班"], ["R2", "第1班"], ["R4", "第1班"]]);
    expect(asked(fake, HISTORY)).toEqual(["((REQUEST_GROUP = '第1班' OR UPPER(TEAM_ID) IN ('TEAM-000001')))"]);
    fake.asked.length = 0;
    expect(await run(fake, "SELECT REQ_ID FROM HISTORY WHERE REQUEST_GROUP IN ('旧第1班')")).toEqual([]);
    expect(asked(fake, HISTORY)).toEqual(["(REQUEST_GROUP IN ('旧第1班'))"]);
  });

  it("結合キーも、その名前の ID を聞く", async () => {
    const fake = server(2);
    for (let i = 0; i < 4; i++) history(fake, ["旧第1班", "TEAM-000001"], ["Alpha", "TEAM-000002"], ["Alpha", null]);
    expect(await run(fake, "SELECT COUNT(*) FROM TEAMS t JOIN HISTORY h ON h.REQUEST_GROUP = t.GROUP_NAME WHERE t.TEAM_ID = 'TEAM-000001'")).toEqual([[4]]);
    expect(asked(fake, HISTORY)[0]).toBe("(REQUEST_GROUP IN ('第1班') OR UPPER(TEAM_ID) IN ('TEAM-000001'))");
  });

  it("前もって分からない名前は送らない", async () => {
    const fake = server();
    expect(await run(fake, "SELECT TEAM_ID FROM TEAMS WHERE JOIN_RULES = '規則'")).toEqual([["TEAM-000001"]]);
    expect(asked(fake, TEAMS)).toContain("1=1");
    history(fake, ["第1班", "TEAM-000001"]);
    const answer = fake.answer.bind(fake);
    fake.answer = (at, form) => {
      if (at.startsWith(TEAMS)) throw new EsriFailure("止まっている", 500);
      return answer(at, form);
    };
    expect(await run(fake, "SELECT REQ_ID FROM HISTORY WHERE REQUEST_GROUP = '第1班'")).toEqual([["R0"]]);
    expect(asked(fake, HISTORY)).toEqual(["1=1"]);
  });

  it("計画しても、全部読んだときと同じ答え（乱数の行・結合・条件）", async () => {
    CHUNK.size = 2;
    let seed = Number(process.env.PLAN_SEED ?? 20261225);
    const random = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)];
    const many = (n: number) => Array.from({ length: Math.floor(random() * (n + 1)) });
    const names = [null, "第1班", "Alpha", "ALPHA", "旧第1班", "第1班 夜"];
    const teams = ["TEAM-000001", "TEAM-000002", "TEAM-000009", null];
    const aliases = { h: "HISTORY", s: "SHARES", t: "TEAMS" };
    const columns = { h: ["REQUEST_GROUP"], s: ["REQUEST_GROUP", "SENSOR", "MODE"], t: ["GROUP_NAME", "JOIN_RULES"] };
    const name = { h: "REQUEST_GROUP", s: "REQUEST_GROUP", t: "GROUP_NAME" };
    type Alias = keyof typeof aliases;
    const condition = (x: Alias) => {
      const c = `${x}.${pick(columns[x])}`;
      const v = pick(["第1班", "Alpha", "旧第1班", "第1班 夜", "光学", "Spot", "SAR", "規則", ""]);
      return pick([
        `${c} = '${v}'`, `'${v}' = ${c}`, `${c} <> '${v}'`, `${c} IN ('${v}', 'Alpha')`, `${c} NOT IN ('${v}')`, `${c} IS NULL`, `${c} IS NOT NULL`, `NOT ${c} IS NULL`,
        `${c} LIKE 'a%'`, `${c} LIKE '%班'`, `${c} LIKE 'S_\\ot' ESCAPE '\\'`, `${c} NOT LIKE 's%'`, `${c} > 'B'`, `(${c} = '${v}' OR ${c} IS NULL)`,
        `NOT (${c} = '${v}' AND ${c} IS NOT NULL)`, `${c} = :name`, `${c} LIKE :like`, `${c} = ${x}.TEAM_ID`, `${x}.TEAM_ID = 'TEAM-000001'`,
        `${c} IN (SELECT GROUP_NAME FROM TEAMS WHERE TEAM_ID LIKE '%1')`, `${c} NOT IN (SELECT REQUEST_GROUP FROM SHARES)`, `${c} = (SELECT MAX(GROUP_NAME) FROM TEAMS)`,
      ]);
    };
    let narrowed = 0;
    for (let n = 0; n < 300; n++) {
      const fake = server(3);
      // 1 つの ID が 2 行の表も
      if (random() < 0.5) fake.layers.get(TEAMS)!.add({ TEAM_ID: "TEAM-000001", GROUP_NAME: "第1班 夜", JOIN_RULES: null, JOIN_RULE_IDS: null });
      history(fake, ...many(14).map((): [string | null, string | null] => [pick(names), pick(teams)]));
      for (const _ of many(14)) fake.layers.get(SHARES)!.add({ REQUEST_GROUP: pick(names), TEAM_ID: pick(teams), SENSOR: pick([null, "光学", "SAR", "旧"]), MODE: pick([null, "Spot", "spot"]), QUOTA_ID: pick(["QUOTA-000001", "QUOTA-000002", null]) });
      const chosen = (Object.keys(aliases) as Alias[]).sort(() => random() - 0.5).slice(0, 1 + Math.floor(random() * 3));
      const [first, ...more] = chosen;
      const from = `${aliases[first]} ${first}` + more.map((x) => ` ${pick(["JOIN", "LEFT JOIN"])} ${aliases[x]} ${x} ON ${x}.${name[x]} = ${first}.${name[first]}`).join("");
      const where = many(3).map(() => condition(pick(chosen)));
      const sql = `SELECT ${pick(["*", "COUNT(*)", `${first}.*`])} FROM ${from}${where.length ? ` WHERE ${where.join(" AND ")}` : ""}`;
      const values = Object.fromEntries(Object.entries({ name: pick(["第1班", "Alpha", ""]), like: pick(["a%", "%1%", "", "_1班"]) }).filter(([k]) => sql.includes(`:${k}`)));
      cache.clear();
      const planned = await run(fake, sql, values);
      narrowed += Number([HISTORY, SHARES].some((at) => asked(fake, at).some((w) => /UPPER\(\w+_ID\) IN/.test(w))));
      expect(planned, `${n} ${sql} ${JSON.stringify(values)}`).toEqual(await run(fake, sql, values, false));
    }
    expect(narrowed).toBeGreaterThan(40);
  }, 60_000);
});

group("設定ファイル", () => {
  it("チームの表のない設定では、チームを指すものなし", () => {
    expect(linksOf({ requestStores: [{ url: url(4) }], users: url(41) }, (_cfg, spec) => (spec.at[0] === "users" ? [{ url: url(41), fields: { team: "T", teamId: "I" } }] : []))).toEqual([]);
  });
});
