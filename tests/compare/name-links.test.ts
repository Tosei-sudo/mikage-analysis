// 名前の横の ID で指す表のつながり（MIKAGE の mikage/core/config_links.py と、その TS への移し src/core/name-links.ts の linksOf）を
// 比べる。乱数で表を抜き、列の名前を変えた設定ファイルを両方に通し、同じ表の同じ列が同じ表を指すかを見る。
import { describe, expect, it } from "vitest";
import { nameLinks } from "../../src/core/sources.js";
import type { Link } from "../../src/core/name-links";
import { mikageDir, runPython } from "./py";
import { rng } from "./request-run";

type Rng = ReturnType<typeof rng>;
const at = (n: number) => `https://example.com/arcgis/rest/services/M/FeatureServer/${n}`;

/** 台帳の中の表と、属性名の項目・役割。 */
const IN_STORE: [string, string, string[]][] = [
  ["history", "historyFields", ["group", "groupId"]], ["groups", "groupFields", ["id", "name", "parent", "parentId", "joinRules", "joinRuleIds"]], ["shots", "shotFields", ["team", "teamId"]],
  ["quotas", "quotaFields", ["id", "sensor", "mode"]], ["quotaShares", "quotaShareFields", ["team", "teamId", "quotaId", "sensor", "mode"]],
  ["quotaShareLog", "quotaShareLogFields", ["fromTeam", "fromTeamId", "toTeamId", "quotaId"]], ["approvals", "approvalFields", ["group", "groupId"]],
];

function configOf(r: Rng): Record<string, unknown> {
  let n = 0;
  const renamed = (roles: string[]) => Object.fromEntries(roles.filter(() => r.chance(0.2)).map((role) => [role, `MY_${role.toUpperCase()}`]));
  const table = (...roles: string[]) => (r.chance(0.5) ? at(n++) : { url: at(n++), fields: renamed(roles) });
  const maybe = <T>(key: string, value: () => T, p = 0.8) => (r.chance(p) ? { [key]: value() } : {});
  const catalog = () => ({ url: at(n++), fields: { tle: "TLE", ...(r.chance(0.8) ? { name: r.pick(["SAT_NAME", "MY_NAME"]) } : {}), ...(r.chance(0.4) ? { satId: r.pick(["SAT_ID", "MY_SAT_ID"]) } : {}) } });
  const aliases = () => ({ url: at(n++), fields: { satellite: r.pick(["SAT_NAME", "MY_SAT"]), alias: "ALIAS", ...(r.chance(0.4) ? { satId: "MY_SAT_ID" } : {}) } });
  const store = (i: number) => Object.assign({ label: `台帳${i}`, url: at(n++), ...maybe("fields", () => renamed(["group", "groupId"]), 0.4) },
    ...IN_STORE.map(([key, fieldsAt, roles]) => (r.chance(0.75) ? { [key]: at(n++), ...maybe(fieldsAt, () => renamed(roles), 0.4) } : {})));
  const areas = () => ({ url: at(n++), fields: renamed(["ownerGroup", "ownerGroupId"]), ...(r.chance(0.6) ? { lists: table("team", "teamId"), listItems: at(n++) } : {}) });
  const alerts = () => ({ table: at(n++), formats: [{ name: "既定", fields: ["kind"] }], ...maybe("rules", () => table("area", "areaId")), ...maybe("geofences", () => table("id", "name")) });
  return {
    ...maybe("requestStores", () => Array.from({ length: r.int(1, 2) }, (_, i) => store(i)), 0.9), ...maybe("namedAreas", areas), ...maybe("users", () => table("team", "teamId")),
    ...maybe("dashboards", () => at(n++)), ...maybe("imageJoinRules", () => table("id", "name")), ...maybe("alertReports", alerts),
    ...maybe("satelliteCatalogs", () => Array.from({ length: r.int(1, 3) }, catalog)), ...maybe("satelliteAliases", () => (r.chance(0.5) ? aliases() : [aliases(), aliases()])),
    ...maybe("satelliteOutages", () => table("satellite", "satId")),
  };
}

const lines = (links: Partial<Link>[]) => links.map((x) => JSON.stringify([x.url, x.id, x.names, x.to?.url, x.to?.id, x.to?.names, !!x.many, !!x.typed])).sort();

describe.skipIf(!mikageDir())("名前の横の ID のつながり（MIKAGE の config_links.py と同じ）", () => {
  it("乱数で作った 300 の設定", () => {
    const cases = Array.from({ length: 300 }, (_, i) => configOf(rng(7100 + i)));
    const py = runPython<Partial<Link>[][]>("name_links_py.py", cases)!;
    cases.forEach((cfg, i) => expect(lines(nameLinks(cfg)), `設定 ${i}: ${JSON.stringify(cfg)}`).toEqual(lines(py[i])));
    expect(py.flat().length).toBeGreaterThan(1000);
  }, 60_000);
});
