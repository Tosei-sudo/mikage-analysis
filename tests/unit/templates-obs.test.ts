// テンプレート「観測と分析」の問い: 組織と記録の組は、条件「組織」（組織の持つもの）と同じ記録。設定ファイルで属性名を変えていても、
// その名前で問う。最後の画像・変更記録の表の中身。
import { beforeAll, describe, expect, it } from "vitest";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import SCHEMA from "../../src/schema/mikage-schema.json";
import { Database, col, setSqlite } from "../../src/sql/engine";
import { quoteName } from "../../src/sql/text";
import { orgSelectWhere } from "../../src/dash/org-select";
import type { OrgBook, TaxonomyMaster } from "../../src/dash/trees";
import { type Made, Resolver, type TableInfo } from "../../src/dash/templates";
import { OBS_TEMPLATES, orgPairsSql } from "../../src/dash/templates-obs";

beforeAll(async () => {
  setSqlite(await sqlite3InitModule());
});

/** 表を足した SQLite と、その表の Resolver。 */
function world(tables: Record<string, [string[], unknown[][]]>): { db: Database; r: Resolver } {
  const db = new Database();
  const infos: TableInfo[] = [];
  for (const [name, [cols, rows]] of Object.entries(tables)) {
    db.add(name, cols.map((c) => col(c, /^(OBJECTID|PRESENT|NAMED_AREA_OBJECTID|ACTIVE)$/.test(c) ? "INTEGER" : "TEXT")), rows as never);
    infos.push({ name, kind: name, roles: {}, columns: cols.map((c) => ({ name: c })) });
  }
  return { db, r: new Resolver(infos) };
}
const made = (id: string, r: Resolver): Made => OBS_TEMPLATES.find((t) => t.id === id)!.make(r);
const panelOf = (m: Made, title: string) => m.panels.find((p) => p.title === title)!;
/** データの答えを、データの名前の表にする（パネルの問いはデータだけを読む）。 */
function load(db: Database, m: Made, names: string[]): void {
  for (const n of names) {
    const a = db.run(m.data.find((d) => d.name === n)!.text);
    db.add(n, a.columns.map((c) => col(c, /^(OBJECTID|PRESENT)$/.test(c) ? "INTEGER" : "TEXT")), a.rows as never);
  }
}
const box = (x: number, y: number, d: number) => `POLYGON ((${x} ${y}, ${x + d} ${y}, ${x + d} ${y + d}, ${x} ${y + d}, ${x} ${y}))`;

describe("組織ごとの動き", () => {
  it("組織と記録の組は、条件「組織」の「組織の持つもの」と同じ（下の組織・紐付けの期間・ほかの組織の個体も）", () => {
    let seed = 7;
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor(seed / 65536) % n;
    };
    const classes = ["船舶", "船舶 > 艦艇", "船舶 > 艦艇 > 護衛艦", "船舶 > 貨物船", "航空機", "航空機 > 戦闘機"];
    const days = ["2026-12-05", "2026-12-10", "2026-12-15"];
    let hits = 0;
    for (let round = 0; round < 40; round++) {
      const path = Array.from({ length: 6 }, () => classes[rnd(6)]);
      const orgs = Array.from({ length: 6 }, (_x, i) => ({ id: `O${i}`, parent: i && rnd(3) ? `O${rnd(i)}` : "" }));
      const links = Array.from({ length: 8 }, () => {
        const type = ["member", "thing", "class", "observation"][rnd(4)];
        const item = { member: `M${rnd(6)}`, thing: `T${rnd(5)}`, class: `C${rnd(6)}`, observation: `R${rnd(40)}` }[type]!;
        return { org: `O${rnd(6)}`, type, item, start: rnd(3) ? "" : days[rnd(2)], end: rnd(3) ? "" : days[1 + rnd(2)] };
      });
      const { db, r } = world({
        TBL_TAXONOMY: [["CLASS_ID", "PATH"], classes.map((c, i) => [`C${i}`, c])],
        TBL_ORGANIZATION: [["ORG_ID", "ORG_NAME", "PARENT_ID"], orgs.map((o) => [o.id, `組織 ${o.id}`, o.parent || null])],
        TBL_ORG_LINK: [["ORG_ID", "ITEM_TYPE", "ITEM_ID", "START_AT", "END_AT"], links.map((x) => [x.org, x.type, x.item, x.start ? `${x.start} 00:00:00` : null, x.end ? `${x.end} 00:00:00` : null])],
        TBL_OBSERVATION: [["OBS_ID", "IMAGE_TIME", "KIND", "OBJECT_ID", "MEMBER_ID"], Array.from({ length: 40 }, (_x, i) => {
          const m = rnd(2) ? rnd(6) : -1;
          return [`R${i}`, `2026-12-${String(1 + rnd(20)).padStart(2, "0")} 03:00:00`, m < 0 ? classes[rnd(6)] : path[m], `T${rnd(5)}`, m < 0 ? null : `M${m}`];
        })],
      });
      const at = (d: string) => (d ? Date.parse(`${d}T00:00:00+09:00`) : null);
      const book = {
        orgs: orgs.map((o) => ({ id: o.id, name: o.id, kana: "", aliases: [], parent: o.parent, active: true, order: 1 })),
        links: links.map((x) => ({ org: x.org, type: x.type, item: x.item, start: at(x.start), end: at(x.end) })),
      } as OrgBook;
      const tax = {
        classes: classes.map((c, i) => ({ id: `C${i}`, path: c.split(" > ") })), members: path.map((p, i) => ({ id: `M${i}`, name: `m${i}`, path: p.split(" > ") })),
      } as unknown as TaxonomyMaster;
      const pairs = db.run(orgPairsSql(r)).rows;
      for (const o of orgs) {
        const where = orgSelectWhere("KIND", "holding", [`組織:${o.id}`], book, tax, { member: "MEMBER_ID", thing: "OBJECT_ID", record: "OBS_ID", time: "IMAGE_TIME" });
        const want = db.run(`SELECT "OBS_ID" FROM TBL_OBSERVATION WHERE ${where}`).rows.map((x) => String(x[0])).sort();
        expect(pairs.filter((x) => x[0] === o.id).map((x) => String(x[1])).sort(), `${round} 回目 ${o.id}`).toEqual(want);
        hits += want.length;
      }
      db.close();
    }
    expect(hits).toBeGreaterThan(500);
  });
});

describe("地名カルテ", () => {
  it("最後の画像: 地名と重なるいちばん新しい 1 枚と枚数。期間の中になければその旨", () => {
    const { db, r } = world({
      TBL_OBSERVATION: [["OBJECTID", "OBS_ID", "KIND", "OBJECT_NAME", "IMAGE_TIME", "NAMED_AREA_OBJECTID", "SHAPE"], []],
      TBL_NAMED_AREA: [["OBJECTID", "NAMED_AREA_ID", "NAME", "KIND", "ACTIVE", "SHAPE"], [
        [1, "NA-1", "横須賀港", "港", 1, box(139.7, 35.3, 0.01)], [2, "NA-2", "館山湾", "海域", 1, box(139.8, 35, 0.01)], [3, "NA-3", "使わない", "港", 0, box(139.7, 35.3, 0.01)],
      ]],
      TBL_IMAGE_CATALOG: [["OBJECTID", "IMAGE_ID", "ACQUIRED_AT", "SENSOR", "OFF_NADIR", "SHAPE"], [
        [1, "I-1", "2026-12-01 01:00:00", "OX1", 10, box(139.69, 35.29, 0.05)], [2, "I-2", "2026-12-03 02:30:00", "SY1", 20, box(139.69, 35.29, 0.05)],
        [3, "I-3", "2026-12-09 02:30:00", "OX1", 20, box(141, 36, 0.05)],
      ]],
    });
    const m = made("areaSheet", r);
    load(db, m, ["地名", "画像"]);
    const a = db.run(panelOf(m, "最後の画像").text);
    expect(a.columns).toEqual(["地名", "最後の画像", "経過日数", "センサー", "枚数", "OBJECTID"]);
    expect(a.rows.map((x) => [x[0], x[1], x[3], x[4]])).toEqual([["横須賀港", "2026-12-03 02:30", "SY1", 2], ["館山湾", "期間の中になし", null, 0]]);
    db.close();
  });
});

describe("建物の状態", () => {
  const building: [string[], unknown[][]] = [["OBJECTID", "BUILDING_ID", "BUILDING_NAME", "CATEGORY_ID", "BUILDING_STATE", "HEIGHT_M", "SHAPE"], [
    [1, "B-1", "倉庫", "WAREHOUSE", "使用中", "12", box(139.7, 35.3, 0.001)], [2, "B-2", "格納庫", null, null, "15", box(139.71, 35.3, 0.001)],
  ]];
  const log = (more: string[] = [], at: unknown[] = []): [string[], unknown[][]] => [["CHANGE_ID", "BUILDING_ID", "FIELD_NAME", "OLD_VALUE", "NEW_VALUE", "CHANGE_SOURCE", ...more], [
    ["C-1", "B-1", "HEIGHT_M", "9", "12", "画像の影から", ...at], ["C-2", "B-2", "SHAPE", box(1, 1, 1), box(2, 2, 1), "", ...at], ["C-3", "B-9", "MEMO", "", "あ", "", ...at],
  ]];
  it("状態のない建物は「不明」、変更記録は項目を言葉で（外形は変わったことだけ）", () => {
    const { db, r } = world({ TBL_BUILDING: building, TBL_BUILDING_CHANGE: log(["CREATED_DATE"], ["2026-12-10 01:02:03"]), TBL_AREA_CATEGORY: [["CATEGORY_ID", "CATEGORY_NAME"], [["WAREHOUSE", "倉庫"]]] });
    const m = made("buildingState", r);
    expect(m.period).toBe("all");
    expect(m.data.map((d) => [d.name, d.time])).toEqual([["建物", "-"], ["変更記録", "CREATED_DATE"]]);
    load(db, m, ["建物", "変更記録"]);
    expect(db.run(`SELECT "BUILDING_ID", "状態", "用途" FROM "建物"`).rows).toEqual([["B-1", "使用中", "倉庫"], ["B-2", "不明", "（なし）"]]);
    expect(db.run(panelOf(m, "状態ごとの棟数").text).rows.map((x) => x.slice(0, 2)).sort()).toEqual([["不明", 1], ["使用中", 1]]);
    expect(db.run(panelOf(m, "変更記録").text).rows.map((x) => x.slice(0, 5))).toEqual([
      ["2026-12-10 01:02", "倉庫", "高さ（m）", "9", "12"], ["2026-12-10 01:02", "格納庫", "外形", "（形）", "（形）"], ["2026-12-10 01:02", null, "MEMO", "（空）", "あ"],
    ]);
    db.close();
  });
  it("変更記録に作成日時の列がなければ、期間で絞らず日時の欄も出さない", () => {
    const { db, r } = world({ TBL_BUILDING: building, TBL_BUILDING_CHANGE: log() });
    const m = made("buildingState", r);
    expect([m.period, m.data[1].time]).toEqual(["", "-"]);
    load(db, m, ["建物", "変更記録"]);
    expect(db.run(panelOf(m, "変更記録").text).columns[0]).toBe("建物");
    db.close();
  });
});

describe("属性名を変えた設定ファイル", () => {
  it("どのテンプレートの問いも変えた名前で。MIKAGE の部品には、見当の付かない列の名前を渡す", () => {
    const tables = Object.entries(SCHEMA.tables as Record<string, { fields: { name: string; role?: string | null }[] }>).map(([kind, t]): TableInfo => {
      const obs = kind === "TBL_OBSERVATION";
      const name = (n: string) => (obs ? `MY_${n}` : n);
      return {
        name: kind, kind, roles: obs ? Object.fromEntries(t.fields.filter((f) => f.role).map((f) => [f.role!, name(f.name)])) : {},
        columns: [{ name: "OBJECTID" }, { name: "SHAPE" }, ...t.fields.map((f) => ({ name: name(f.name) }))],
      };
    });
    const r = new Resolver(tables);
    const old = (SCHEMA.tables as Record<string, { fields: { name: string }[] }>).TBL_OBSERVATION.fields.map((f) => quoteName(f.name));
    for (const t of OBS_TEMPLATES) {
      const m = t.make(r);
      // 観測記録だけを読む問いに、元の名前は出ない
      for (const x of [...m.data, ...m.panels].filter((y) => /観測記録|在の記録|TBL_OBSERVATION/.test(y.text) && !/TBL_(NAMED|ORG|ALERT|TAX)/.test(y.text))) {
        for (const o of old) expect(x.text, `${t.id} ${o}`).not.toContain(o);
      }
      for (const p of m.panels.filter((y) => ["card", "presence", "obsTrend", "obsUnusual", "obsChange", "obsParts"].includes(y.kind))) {
        expect(p.obs, `${t.id} ${p.id}`).toMatchObject({ member: "MY_MEMBER_ID", object: "MY_OBJECT_ID", time: "MY_IMAGE_TIME", present: "MY_PRESENT" });
      }
      for (const p of m.panels.filter((y) => y.selector?.mode === "taxonomy")) expect(p.selector).toMatchObject({ column: "MY_KIND", member: "MY_MEMBER_ID", memberName: "MY_OBJECT_NAME" });
    }
    // ふつうの名前なら書かない（部品が列の名前で見当を付ける）
    const plain = new Resolver(tables.map((t) => ({ ...t, roles: {}, columns: [] })));
    expect(made("memberSheet", plain).panels.find((p) => p.kind === "presence")!.obs).toEqual({});
  });
});
