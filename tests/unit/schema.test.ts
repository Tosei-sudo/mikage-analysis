// 図が読む表と役割が、MIKAGE から取り込んだ表の定義（src/schema/mikage-schema.json）にあるか。
// 取り込みの更新: npm run sync-schema -- <QGIS_SKYWATCH のフォルダ>
import { describe, expect, it } from "vitest";
import SCHEMA from "../../src/schema/mikage-schema.json";
import { ALL_SPECS, GROUPS, KINDS, SC, TABLES, rolesOf, type TableSpec } from "../../src/core/schema";
import { sourcesOf, type Problem } from "../../src/core/sources";
import { sqlTables } from "../../src/sql/tables";

type Spec = Record<string, unknown>;
/** 値が役割の名前になっている項目。 */
const ROLE_KEYS = new Set(["role", "key", "pathRole", "time", "ends", "alive", "labelRole", "hint", "onlyIfEmpty", "type", "item", "order"]);
/** 役割の配列になっている項目（refs の label は線の名前なので文字のときは数えない）。 */
const ROLE_LISTS = new Set(["label", "sub", "search", "show"]);

function walk(v: unknown, roles: Set<string>, kinds: Set<string>) {
  if (Array.isArray(v)) return v.forEach((x) => walk(x, roles, kinds));
  if (!v || typeof v !== "object") return;
  for (const [k, x] of Object.entries(v as Spec)) {
    if (ROLE_KEYS.has(k) && typeof x === "string") roles.add(x);
    else if (ROLE_LISTS.has(k) && Array.isArray(x)) x.forEach((r) => roles.add(r));
    else if ((k === "from" || k === "to") && Array.isArray(x)) { kinds.add(x[0]); roles.add(x[1]); }
    else if (k === "skip" && x && typeof x === "object") Object.keys(x).forEach((r) => roles.add(r));
    else if (k === "types" && x && typeof x === "object") Object.values(x).forEach((t) => kinds.add(t as string));
    else if (k === "kind" && typeof x === "string") kinds.add(x);
    else walk(x, roles, kinds);
  }
}
function used(spec: TableSpec) {
  const roles = new Set<string>();
  const kinds = new Set<string>();
  walk({ ...spec, at: undefined, fieldsAt: undefined }, roles, kinds);
  return { roles, kinds };
}
const tables = SCHEMA.tables as Record<string, { fields: { name: string; role: string }[] }>;

describe("MIKAGE の表の定義", () => {
  it("取り込んだ JSON の形の版が合う", () => {
    expect(SCHEMA.format).toBe(1);
    expect(Object.keys(tables).length).toBeGreaterThan(40);
  });

  it("図が読む表と役割がすべてある", () => {
    for (const spec of TABLES) {
      const t = spec.t;
      expect(tables[t], `${t} が mikage_schema.py にない`).toBeTruthy();
      const roles = rolesOf(tables[t].fields);
      const missing = [...used(spec).roles].filter((r) => !(r in roles)).sort();
      expect(missing, `${t} に役割がない`).toEqual([]);
    }
  });

  it("線と点の種類がすべて決まっている", () => {
    const groups = new Set(GROUPS.map((g) => g.id));
    for (const [k, v] of Object.entries(KINDS)) expect(groups.has(v.group), `${k} のまとまり`).toBe(true);
    const all = new Set<string>();
    for (const spec of TABLES) used(spec).kinds.forEach((k) => all.add(k));
    expect([...all].filter((k) => !(k in KINDS)).sort()).toEqual([]);
  });

  it("紐付けの表の種類の値がプラグインと同じ", () => {
    const types = (t: string) => {
      const spec = TABLES.find((s) => s.t === t)!;
      return Object.keys(spec.edges![0].typed!.types).sort();
    };
    for (const [t, values] of Object.entries(SCHEMA.itemTypes)) expect(types(t), t).toEqual([...values].sort());
  });

  it("チケットの表は SQL で読める（ウォッチと設定は出さない）", () => {
    const S = "https://gis.example/server/rest/services/m/FeatureServer";
    const keys = ["projects", "options", "comments", "changes", "links", "watches", "works", "plans", "settings"];
    const cfg = { tickets: { url: `${S}/70`, ...Object.fromEntries(keys.map((k, i) => [k, `${S}/${80 + i}`])), feedbackProject: "TP-FEEDBACK" } };
    const problems: Problem[] = [];
    const srcs = new Map(ALL_SPECS.map((s) => [s.t, sourcesOf(cfg, s, problems)]));
    expect(problems).toEqual([]);
    const out = sqlTables(srcs);
    expect(out.map((t) => t.name).sort()).toEqual(
      ["TBL_TICKET", "TBL_TICKET_CHANGE", "TBL_TICKET_COMMENT", "TBL_TICKET_LINK", "TBL_TICKET_OPTION", "TBL_TICKET_PLAN", "TBL_TICKET_PROJECT", "TBL_TICKET_WORK"]);
    expect(out.find((t) => t.name === "TBL_TICKET")).toMatchObject({ url: `${S}/70`, roles: { title: "TITLE", stateClass: "STATE_CLASS" } });
  });

  it("ナレッジの記事は SQL で読める（版の表は、人の下書きが入るので出さない）", () => {
    const S = "https://gis.example/server/rest/services/m/FeatureServer";
    const cfg = { knowledge: { url: `${S}/79`, links: `${S}/80`, figures: `${S}/81`, revisions: `${S}/82` } };
    const problems: Problem[] = [];
    const out = sqlTables(new Map(ALL_SPECS.map((s) => [s.t, sourcesOf(cfg, s, problems)])));
    expect(problems).toEqual([]);
    expect(out.map((t) => t.name).sort()).toEqual(["TBL_KNOWLEDGE", "TBL_KNOWLEDGE_FIGURE", "TBL_KNOWLEDGE_LINK"]);
  });

  it("データの変更の記録は SQL で読める（前の値の表は、元に戻すための中身だけなので出さない）", () => {
    const S = "https://gis.example/server/rest/services/m/FeatureServer";
    const problems: Problem[] = [];
    const out = sqlTables(new Map(ALL_SPECS.map((s) => [s.t, sourcesOf({ dataChanges: { url: `${S}/90`, items: `${S}/91` } }, s, problems)])));
    expect(problems).toEqual([]);
    expect(out.map((t) => t.name)).toEqual(["TBL_DATA_CHANGE"]);
  });

  it("役割の既定の属性名は先にある属性", () => {
    const obs = (SC.tables as Record<string, Record<string, string>>).TBL_OBSERVATION;
    expect(obs.updatedBy).toBe("UPDATED_BY");
    expect(obs.objectId).toBe("OBJECT_ID");
    expect(SC.signInMethods.map(([k]: string[]) => k)).toContain("iwa");
  });
});
