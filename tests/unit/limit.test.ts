// ダッシュボードの「表示の上限」（src/core/limit.ts。tsudo 2026-12-25「設定しだいでは、機密区分を設定しておいて、それを超えるデータは出さない」→
// 「1 件ごとに除く」）: 出してよい区分の決め方・読む所で除くこと（どの形の問いでも、除いた表だけがあるときと同じ答え）・部品ごと出さないとき・
// 構成の保存。MIKAGE の側との一致は tests/compare/classification.test.ts、画面は tests/e2e/dash-limit.test.ts。
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { NONE, classificationOf, current, levelNamed, levelOf, usedOf, usedTables, wordsOf } from "../../src/core/classification";
import {
  type Cap, boardCap, capOf, clipped, hiddenBy, limit, limitOf, nameOver, noteTallies, overText, seen, sentCap, sift, tableOver, tallyOf,
} from "../../src/core/limit";
import { CAPPED_FORMAT, DASH_FORMAT, DASH_VERSION, type Layout, type Panel, layoutValue, parseLayout } from "../../src/dash/model";
import { NOT_CAPPED, kindsOver, overReason } from "../../src/dash/over";
import { describeChanges } from "../../src/dash/revisions";
import * as cache from "../../src/sql/cache";
import { setSqlite } from "../../src/sql/engine";
import { type Table, readEsri } from "../../src/sql/esri-read";
import { prepareReads, readTables, runOn } from "../../src/sql/plan";
import { referenced } from "../../src/sql/text";
import { FakeEsri, FakeLayer } from "./helpers/fake-esri";

const SETTINGS = { levels: [{ name: "公開", code: "1" }, { name: "秘密", code: "2" }, { name: "極秘", code: "3" }], categories: [{ name: "営業情報", code: "B" }, { name: "技術情報", code: "T" }], default: "公開", tables: { TBL_BUILDING: "極秘" } };
const use = (value: unknown = SETTINGS) => {
  const problems: string[] = [];
  current.value = classificationOf(value, problems);
  expect(problems).toEqual([]);
};
const upTo = (level: string, categories?: string[]) => limitOf(current.value, { level, ...(categories ? { categories } : {}) });
beforeEach(() => use());
afterEach(() => { current.value = NONE; boardCap.value = null; seen.value = new Map(); });

describe("出してよい区分", () => {
  const passes = (cap: Cap) => ["公開", "2", "秘密//営業情報", "秘密//T", "秘密//営業情報,T", "極秘", "謎"].filter((x) => limitOf(current.value, cap).allows(levelNamed(current.value, x)));

  it("レベルまで。情報の種類は、書いたものだけが付いた行（種類のない行も）", () => {
    expect(passes({ level: "秘密" })).toEqual(["公開", "2", "秘密//営業情報", "秘密//T", "秘密//営業情報,T"]);
    expect(passes({ level: "2", categories: ["営業情報"] })).toEqual(["公開", "2", "秘密//営業情報"]);
    expect(passes({ level: "2", categories: [] })).toEqual(["公開", "2"]);
    expect(passes({ level: "極秘" })).toHaveLength(7);
  });

  it("判定できない上限（一覧にない区分・壊れた値・設定ファイルに区分がない）は、何も出さない", () => {
    for (const cap of [{ level: "最高" }, capOf("秘密")!, capOf({})!, capOf([1])!]) {
      expect(passes(cap)).toEqual([]);
      expect(limitOf(current.value, cap).problem).not.toBe("");
      expect(sentCap(limitOf(current.value, cap))).not.toBe("");
    }
    current.value = NONE;
    expect(upTo("秘密").allows(null)).toBe(false);
    expect(tableOver(upTo("秘密"), { name: "TBL_EVENT", kind: "TBL_EVENT", roles: {} })).toBe(true);
    expect([capOf(undefined), capOf(null)]).toEqual([null, null]);
  });

  it("名前と、MIKAGE に渡す鍵。何も除かない上限は渡さない", () => {
    expect([upTo("2"), upTo("2", ["営業情報"]), upTo("2", [])].map((x) => [x.level, x.name, sentCap(x)])).toEqual([
      ["秘密", "秘密まで", "2"], ["秘密", "秘密まで（情報の種類は営業情報のみ）", "2//営業情報"], ["秘密", "秘密まで（情報の種類の付いたものは除く）", "2//"]]);
    expect([sentCap(upTo("3")), sentCap(upTo("3", ["T"])), sentCap(null)]).toEqual(["", "3//T", ""]);
    expect(overText(upTo("2"))).toBe("表示の上限（秘密まで）を超えるため表示なし");
  });

  it("行ごとの区分のない表は、表の区分で。画像カタログは、行の値のままなので読むまで分からない", () => {
    const t = (kind: string, more: object = {}) => ({ name: kind, kind, roles: {}, ...more });
    const row = { roles: { securityLevel: "SECURITY_LEVEL" } };
    expect([t("TBL_BUILDING"), t("TBL_BUILDING", row), t("TBL_EVENT"), t("TBL_IMAGE_CATALOG"), t("TBL_IMAGE_CATALOG", row)].map((x) => tableOver(upTo("秘密"), x))).toEqual([true, true, false, false, false]);
    use({ ...SETTINGS, tables: { TBL_IMAGE_CATALOG: "極秘" } });
    expect([t("TBL_IMAGE_CATALOG"), t("TBL_IMAGE_CATALOG", row), t("TBL_IMAGE_CATALOG", { words: wordsOf({ default: "公開" }, [], "x") })].map((x) => tableOver(upTo("秘密"), x))).toEqual([true, false, false]);
    expect([nameOver(upTo("秘密"), "TBL_IMAGE_CATALOG"), nameOver(upTo("秘密"), "TBL_EVENT")]).toEqual([true, false]);
  });

  it("画面の区分は、残ったものから（超える表は、名前だけで区分なし）", () => {
    const x = upTo("秘密");
    expect(levelOf(clipped(usedTables(["TBL_BUILDING", "TBL_EVENT"]), x))?.name).toBe("公開");
    const table = { name: "TBL_OBSERVATION", kind: "TBL_OBSERVATION", roles: { securityLevel: "SECURITY_LEVEL" } };
    const columns = [{ name: "ID" }, { name: "SECURITY_LEVEL" }];
    const { rows, dropped } = sift(x, table, columns, [[1, "極秘"], [2, "秘密"], [3, null], [4, "謎"]]);
    expect([rows.map((r) => r[0]), dropped]).toEqual([[2, 3], ["極秘", "謎"]]);
    expect(levelOf(usedOf([{ table, columns, rows }]))?.name).toBe("秘密");
  });

  it("編集する人に見せる「この上限で出なくなるもの」: 表ごとか、読んだ行のうちの数。高い区分から", () => {
    const obs = { name: "TBL_OBSERVATION", kind: "TBL_OBSERVATION", title: "観測記録", roles: { securityLevel: "SECURITY_LEVEL" } };
    const building = { name: "TBL_BUILDING", kind: "TBL_BUILDING", title: "建物", roles: {} };
    const event = { name: "TBL_EVENT", kind: "TBL_EVENT", title: "イベント", roles: {} };
    const columns = [{ name: "SECURITY_LEVEL" }];
    noteTallies([tallyOf(obs, columns, [["秘密"], [""], [""]], ["極秘"]), tallyOf(event, [{ name: "ID" }], [[1], [2]])]);
    // 絞って読み直した（少ない）ものでは減らさない
    noteTallies([tallyOf(obs, columns, [[""]])]);
    const said = (level: string) => hiddenBy(upTo(level), [event, obs, building]).map((h) => [h.title, h.level?.name, h.whole, h.over, h.total]);
    expect(said("極秘")).toEqual([]);
    expect(said("秘密")).toEqual([["観測記録", "極秘", false, 1, 4], ["建物", "極秘", true, 0, 0]]);
    expect(said("公開")).toEqual([["観測記録", "極秘", false, 2, 4], ["建物", "極秘", true, 0, 0]]);
  });
});

describe("読む所で除く", () => {
  const [S, T] = ["esriFieldTypeString", "esriFieldTypeDate"];
  const URL = "https://example.com/arcgis/rest/services/Limit/FeatureServer/";
  const LEVELS = [null, "2", "公開", "3", "秘密", "極秘", "", "謎"];
  let fake: FakeEsri;
  let tables: Table[];

  beforeAll(async () => {
    setSqlite(await sqlite3InitModule());
    fake = new FakeEsri(true);
    const day = (n: number) => Date.UTC(2026, 0, 1, 3) + n * 86_400_000;
    const add = (i: number, fields: Record<string, string>, rows: number, row: (n: number) => Record<string, unknown>) => {
      const layer = fake.addLayer(URL + i, new FakeLayer(fields, 60));
      for (let n = 0; n < rows; n++) layer.add(row(n));
    };
    add(0, { OBS_ID: S, KIND: S, IMAGE_ID: S, AT: T, SECURITY_LEVEL: S }, 240, (n) => ({ OBS_ID: `O${n}`, KIND: ["船舶", "航空機", "車両"][n % 3], IMAGE_ID: n % 50 === 49 ? null : `I${Math.floor(n / 3)}`, AT: day(n / 2), SECURITY_LEVEL: LEVELS[(n * 7) % 8] }));
    add(1, { IMG_ID: S, SAT: S, ACQ: T, SECURITY_LEVEL: S }, 80, (n) => ({ IMG_ID: `I${n}`, SAT: `S${n % 4}`, ACQ: day(n * 1.5), SECURITY_LEVEL: LEVELS[(n * 3) % 8] }));
    add(2, { BUILDING_ID: S, IMAGE_ID: S }, 30, (n) => ({ BUILDING_ID: `B${n}`, IMAGE_ID: `I${n * 2}` }));
    tables = [["OBS", "TBL_OBSERVATION"], ["IMG", "TBL_IMAGE_CATALOG"], ["BLD", "TBL_BUILDING"]].map(([name, kind], i): Table => ({
      name, title: name, kind, url: URL + i, where: null, roles: (i < 2 ? { securityLevel: "SECURITY_LEVEL" } : {}) as Record<string, string>, spatial: null, columns: [],
    }));
  });
  beforeEach(() => cache.clear());

  const QUERIES = [
    "SELECT COUNT(*) FROM OBS",
    "SELECT KIND, COUNT(*) FROM OBS GROUP BY KIND",
    "SELECT * FROM OBS WHERE KIND = '船舶' AND AT >= '2026-03-01'",
    "SELECT SECURITY_LEVEL, COUNT(*) FROM OBS GROUP BY 1",
    "SELECT OBS_ID FROM OBS WHERE SECURITY_LEVEL = '極秘' OR SECURITY_LEVEL IS NULL",
    "SELECT o.OBS_ID, i.SAT FROM OBS o JOIN IMG i ON i.IMG_ID = o.IMAGE_ID WHERE i.SAT = 'S1'",
    "SELECT i.IMG_ID, COUNT(o.OBS_ID) FROM IMG i LEFT JOIN OBS o ON o.IMAGE_ID = i.IMG_ID AND o.KIND = '船舶' GROUP BY 1",
    "SELECT IMG_ID FROM IMG WHERE IMG_ID IN (SELECT IMAGE_ID FROM OBS WHERE KIND = '車両')",
    "SELECT IMG_ID FROM IMG WHERE IMG_ID NOT IN (SELECT IMAGE_ID FROM OBS WHERE IMAGE_ID IS NOT NULL AND KIND = '車両')",
    "SELECT IMG_ID FROM IMG i WHERE EXISTS (SELECT 1 FROM OBS o WHERE o.IMAGE_ID = i.IMG_ID AND o.AT >= '2026-02-01')",
    "SELECT OBS_ID FROM OBS WHERE AT = (SELECT MAX(AT) FROM OBS)",
    "SELECT OBS_ID FROM OBS WHERE AT >= (SELECT MIN(ACQ) FROM IMG WHERE SAT = 'S2') AND KIND = '航空機'",
    "WITH a AS (SELECT * FROM OBS WHERE KIND = '船舶') SELECT a.OBS_ID, b.OBS_ID FROM a JOIN a b ON a.IMAGE_ID = b.IMAGE_ID",
    "SELECT a.OBS_ID, b.OBS_ID FROM OBS a JOIN OBS b ON a.IMAGE_ID = b.IMAGE_ID WHERE a.KIND = '船舶' AND b.KIND = '車両'",
    "SELECT OBS_ID AS ID FROM OBS WHERE KIND = '船舶' UNION ALL SELECT IMG_ID FROM IMG WHERE SAT = 'S3'",
    "SELECT * FROM (SELECT IMAGE_ID, COUNT(*) AS N FROM OBS GROUP BY IMAGE_ID) x JOIN IMG ON IMG_ID = x.IMAGE_ID WHERE N > 1",
    "SELECT OBS_ID, AT FROM OBS ORDER BY AT DESC, OBS_ID LIMIT 5",
    "SELECT COUNT(*) FROM BLD",
    "SELECT i.IMG_ID, b.BUILDING_ID FROM IMG i LEFT JOIN BLD b ON b.IMAGE_ID = i.IMG_ID",
    "SELECT o.OBS_ID FROM OBS o JOIN BLD b ON b.IMAGE_ID = o.IMAGE_ID",
  ];
  const sorted = (rows: unknown[][]) => rows.map((r) => JSON.stringify(r)).sort();

  it("どの形の問いでも、答えは、上限を超える行が初めからないときと同じ", async () => {
    let fewer = 0;
    for (const [level, categories] of [["秘密"], ["公開"], ["極秘"], ["秘密", []], ["最高"]] as [string, string[]?][]) {
      const over = upTo(level, categories);
      for (const sql of QUERIES) {
        const used = tables.filter((t) => referenced(sql, [t.name]).length);
        const client = fake.client();
        const reads = await readTables(client, await prepareReads(client, used.map((t) => [t, null]), sql, { over }), { limit: 100_000, over });
        const all = await Promise.all(used.map(async (table) => ({ table, note: "", ...(await readEsri(fake.client(), table, "", {})) })));
        const left = all.map((r) => ({ ...r, rows: tableOver(over, r.table) ? [] : sift(over, r.table, r.columns, r.rows).rows }));
        const answer = sorted(runOn(reads, sql, {}).rows);
        expect(answer, `${level}: ${sql}`).toEqual(sorted(runOn(left, sql, {}).rows));
        if (JSON.stringify(answer) !== JSON.stringify(sorted(runOn(all, sql, {}).rows))) fewer++;
        // 出てきた行の区分も、上限まで
        expect([...clipped(usedOf(reads), over).values()].every((m) => m === null || over.allows(m)), sql).toBe(true);
      }
    }
    expect(fewer).toBeGreaterThan(QUERIES.length * 2); // （除くものがある問いで比べている）
  }, 60_000);

  it("表ごと上限を超える表は、行を読まない。1 件ごとの区分の列は、問いに書かなくても読む", async () => {
    const over = upTo("秘密");
    const client = fake.client();
    const ask = async (sql: string) => {
      const reading = await prepareReads(client, tables.filter((t) => referenced(sql, [t.name]).length).map((t) => [t, null]), sql, { over });
      fake.asked.length = 0;
      const reads = await readTables(client, reading, { limit: 100_000, over });
      return { reads, asked: fake.asked.filter(([u, f]) => u.endsWith("/query") && f.returnCountOnly !== "true").map(([u, f]) => [u.slice(-7, -6), f.outFields]) };
    };
    expect((await ask("SELECT COUNT(*) FROM BLD")).asked).toEqual([]);
    const { reads, asked } = await ask("SELECT COUNT(*) FROM OBS");
    expect(asked[0][1]).toContain("SECURITY_LEVEL");
    // 除いた行の区分は、編集する人に見せる件数のため（画面には件数だけ）
    expect(reads[0].rows.length + (reads[0].dropped?.length ?? 0)).toBe(240);
    expect(new Set(reads[0].dropped)).toEqual(new Set(["極秘", "謎"]));
  });
});

describe("部品ごと出さないとき", () => {
  const panel = (kind: Panel["kind"], more: Partial<Panel> = {}) => ({ id: "p", kind, title: "", ...more }) as Panel;
  const input = (part: string) => panel("input", { input: { part } });
  const view = (part: string) => panel("view", { view: { part } });
  const table = (kind: string, roles: Record<string, string> = {}) => ({ name: kind, kind, roles });
  const list = [table("TBL_BUILDING"), table("TBL_OBSERVATION", { securityLevel: "SECURITY_LEVEL" }), table("TBL_IMAGE_CATALOG"), table("TBL_NAMED_AREA"), table("TBL_IMAGING_REQUEST"), table("TBL_SATELLITE")];
  const why = (p: Panel, level = "秘密", state?: object, naming = false) => overReason(p, upTo(level), list, state, naming);

  it("上限がない・何も除かない上限なら、どの部品もそのまま", () => {
    expect(overReason(input("check"), null, list, { capped: false })).toBe("");
    expect(why(view("sky"), "極秘")).toBe("");
    expect(why(input("handover"), "極秘", { capped: false })).toBe("");
  });

  it("MIKAGE に聞く部品・台帳をまとめて計算する部品は、使う表のどれかが表ごと超えたら出さない", () => {
    expect(why(view("sky"))).toBe("表示の上限（秘密まで）を超えるため表示なし");
    expect(why(view("sky"), "秘密", undefined, true)).toBe("表示の上限（秘密まで）を超えるため表示なし（建物台帳）");
    // 紐付ける相手の表は、行をほかのパネルから受け取るだけ
    expect(why(input("reference"), "秘密", { capped: true })).toBe("");
    use({ ...SETTINGS, tables: { TBL_REQUEST_HISTORY: "極秘" } });
    expect(["limit_sim", "hard_requests"].map((x) => why(view(x)) !== "")).toEqual([true, true]);
    expect(why(input("request_board"), "秘密", { capped: true })).toBe("");
    // 観測記録の作成: AI の結果の表だけが超えるなら、部品は出す（AI の結果を出さないのは MIKAGE）
    const ai = ["TBL_AI_RESULT", "TBL_DETECTION", "TBL_OBSERVATION"].map((kind) => table(kind));
    const obsNew = () => overReason(input("obs_new"), upTo("秘密"), ai, { capped: true });
    use({ ...SETTINGS, tables: { TBL_AI_RESULT: "極秘", TBL_DETECTION: "極秘" } });
    expect(obsNew()).toBe("");
    use({ ...SETTINGS, tables: { TBL_OBSERVATION: "極秘" } });
    expect(obsNew()).not.toBe("");
  });

  it("このページが読む部品は、使う表がどれも超えるときだけ（ほかは読む所で除いてある）", () => {
    expect(why(view("building_3d"))).toBe("");
    use({ ...SETTINGS, tables: { TBL_BUILDING: "極秘", TBL_BUILDING_3D: "極秘", TBL_BUILDING_CHANGE: "極秘" } });
    expect(why(view("building_3d"))).not.toBe("");
    expect([why(view("clock")), why(view("connections")), why(panel("chart"))]).toEqual(["", "", ""]);
  });

  it("1 件ごとに除けない部品（古い MIKAGE も）は、使う表に 1 件ごとの区分があれば出さない", () => {
    expect(why(input("handover"), "秘密", { capped: false })).toBe(NOT_CAPPED);
    expect(why(view("follow"), "秘密", {})).toBe(NOT_CAPPED);
    expect(why(input("handover"), "秘密", { capped: true })).toBe("");
    // 台帳だけの部品は、1 件ごとの区分がないので、除けなくても出せる
    expect(why(input("request_board"), "秘密", { capped: false })).toBe("");
  });

  it("判定できない上限では、表を使う部品はすべて", () => {
    expect([input("review"), view("follow"), view("building_3d")].map((p) => why(p, "最高", { capped: true }))).toEqual(Array(3).fill("表示なし: 上限の区分「最高」が設定ファイルの一覧になし"));
  });

  it("同じ種類の表がいくつもあれば、すべてが超えるときだけ表ごと", () => {
    use({ ...SETTINGS, tables: { TBL_IMAGE_CATALOG: "極秘" } });
    const [plain, open] = [table("TBL_IMAGE_CATALOG"), { ...table("TBL_IMAGE_CATALOG"), name: "TBL_IMAGE_CATALOG_2", words: wordsOf({ default: "公開" }, [], "x") }];
    expect([[plain], [plain, open], []].map((tables) => kindsOver(upTo("秘密"), ["TBL_IMAGE_CATALOG"], tables))).toEqual([["TBL_IMAGE_CATALOG"], [], ["TBL_IMAGE_CATALOG"]]);
  });
});

describe("構成", () => {
  const layout = (more: Partial<Layout> = {}): Layout => ({ ...parseLayout({ format: DASH_FORMAT, version: DASH_VERSION, panels: [], data: [] }), ...more });
  const stored = (l: Layout) => JSON.parse(JSON.stringify(layoutValue(l))) as Record<string, unknown>;

  it("上限のある構成は、別の format で保存する（上限を知らない前の版は開けない）。なければ今までどおり", () => {
    expect([stored(layout()).format, "cap" in stored(layout())]).toEqual([DASH_FORMAT, false]);
    const v = stored(layout({ cap: { level: "2", categories: ["T"] } }));
    expect([v.format, v.cap]).toEqual([CAPPED_FORMAT, { level: "2", categories: ["T"] }]);
    expect(parseLayout(v).cap).toEqual({ level: "2", categories: ["T"] });
    expect(parseLayout(stored(layout({ cap: { level: "2" } }))).cap).toEqual({ level: "2" });
  });

  it("上限のある format なのに上限が読めなければ、何も出さない上限に（なしにはしない）", () => {
    for (const cap of [undefined, "秘密", 3, []]) {
      const got = parseLayout({ ...stored(layout({ cap: { level: "2" } })), cap }).cap;
      expect(got && limitOf(current.value, got).problem).toBeTruthy();
    }
  });

  it("変更履歴に出る", () => {
    const v = (l: Layout) => ({ title: "題", description: "", shared: false, layout: l }) as Parameters<typeof describeChanges>[1];
    const say = (a: Partial<Layout>, b: Partial<Layout>) => describeChanges(v(layout(a)), v(layout(b)));
    expect(say({}, { cap: { level: "2" } })).toEqual(["表示の上限を「秘密まで」に変更"]);
    expect(say({ cap: { level: "2" } }, {})).toEqual(["表示の上限を解除"]);
  });

  it("開いているダッシュボードの上限", () => {
    expect(limit.value).toBeNull();
    boardCap.value = { level: "2" };
    expect(limit.value?.name).toBe("秘密まで");
  });
});
