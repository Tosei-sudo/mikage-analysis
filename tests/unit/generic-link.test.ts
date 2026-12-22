// ダッシュボードの汎用の絞り込み: 並びの列（撮像依頼の SATELLITES など）はどれか 1 つ、衛星名は別名も同じ衛星、
// MIKAGE の表どうしを決まった組で自動でつなぐ（輪にしない・画像 → 撮像依頼は依頼の履歴で）。
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { Database, setSqlite } from "../../src/sql/engine";
import { linkKey, listKeys, satKey, satSeries, satelliteCountSql, setSatNames, splitItems } from "../../src/sql/keys";
import { type DataLink, type Selection, autoLinks, autoPair, condsFor, pathTree, whereOf } from "../../src/dash/link";
import { DataStore } from "../../src/dash/data";
import { EMPTY_KEY, OTHER_SATS, type SatelliteMaster, type TreeNode, satIndex, satKindsOf, satelliteTree, satelliteWhere, treeSelector } from "../../src/dash/trees";
import { selectorSql } from "../../src/dash/model";

beforeAll(async () => {
  setSqlite(await sqlite3InitModule());
});

const MASTER: SatelliteMaster = {
  sats: [
    { name: "ASNARO-2", series: "ASNARO", kind: "SAR", system: "A" },
    { name: "StriX-α", series: "StriX", kind: "SAR", system: "B" },
    { name: "StriX-β", series: "StriX", kind: "SAR", system: "B" },
    { name: "WorldView-3", series: "WorldView", kind: "光学", system: "C" },
  ],
  aliases: [{ name: "WorldView-3", alias: "WV3, WV-03" }],
  outages: [],
  kinds: satKindsOf(undefined),
};
const useMaster = () => setSatNames(satIndex(MASTER), new Map(MASTER.sats.map((s) => [s.name, s.series])));
afterEach(() => setSatNames(new Map(), new Map()));

const sel = (panel: string, data: string, dims: string[], tuples: unknown[][]): Selection =>
  ({ panel, data, dims, tuples: tuples as Selection["tuples"], where: whereOf(dims, tuples as Selection["tuples"]), label: "" });

/** 撮像依頼（衛星の並び・シリーズ・種別）。R3 はシリーズだけ、R4 は種別だけ、R5 は別名、R6 は「、」区切り。 */
const REQUESTS = {
  columns: ["REQ_ID", "KIND", "SERIES", "SATELLITES", "STATUS"],
  cut: false,
  rows: [
    ["R1", "SAR", "", "ASNARO-2,StriX-α", "有効"],
    ["R2", "SAR", "", "StriX-β", "有効"],
    ["R3", "SAR", "StriX", "", "申請中"],
    ["R4", "SAR", "", "", "有効"],
    ["R5", "光学", "", "WV3", "停止"],
    ["R6", "任意", "", "StriX-β、WorldView-3", "有効"],
    ["R7", "任意", "", null, "有効"],
  ],
};

describe("比べる形（SQL の LINK_KEY・LIST_KEYS・SAT_SERIES）", () => {
  it("並びは , 、 ， ; で区切り、空は落とす", () => {
    expect(splitItems("ASNARO-2, StriX-α、 ,WV3")).toEqual(["ASNARO-2", "StriX-α", "WV3"]);
    expect(splitItems(null)).toEqual([]);
    expect(listKeys("A, B、A", "")).toBe(`["A","B"]`);
    expect(listKeys(null, "")).toBe("[]");
    expect(linkKey(12, "")).toBe("12");
    expect(linkKey("  ", "")).toBeNull();
    expect(linkKey("WorldView-3", "name")).toBe("worldview3");
  });

  it("衛星名は別名も同じ衛星（衛星カタログを読んだあと）。シリーズも別名から", () => {
    expect(satKey("WV3")).toBe("wv3");
    useMaster();
    expect(satKey("WV3")).toBe("worldview3");
    expect(satKey("wv-03")).toBe("worldview3");
    expect(satKey("知らない衛星")).toBe("知らない衛星");
    expect(satSeries("WV3")).toBe("WorldView");
    expect(satSeries("StriX-α")).toBe("StriX");
    expect(satSeries("知らない衛星")).toBeNull();
    const db = new Database();
    expect(db.run(`SELECT LINK_KEY('WV-03', 'sat'), LIST_KEYS('WV3,ASNARO-2', 'sat'), SAT_SERIES('ASNARO-2')`).rows[0]).toEqual(["worldview3", `["worldview3","asnaro2"]`, "ASNARO"]);
  });
});

describe("並びの列・衛星名でつなぐ", () => {
  const store = () => {
    const s = new DataStore();
    s.load("衛星", { columns: ["SAT_NAME", "SERIES"], cut: false, rows: MASTER.sats.map((x) => [x.name, x.series]) });
    s.load("依頼", REQUESTS);
    s.load("画像", { columns: ["IMAGE_ID", "SENSOR"], cut: false, rows: [["I1", "WV3"], ["I2", "StriX-α"], ["I3", "ASNARO-2"]] });
    s.load("履歴", { columns: ["REQ_ID", "IMAGE_ID"], cut: false, rows: [["R1", "I3"], ["R5", "I1"], ["R6", "I1"], ["R3", "I2"]] });
    s.load("観測記録", { columns: ["OBS_ID", "IMAGE_ID", "SATELLITE"], cut: false, rows: [["O1", "I1", "WorldView-3"], ["O2", "I2", "StriX-α"], ["O3", "I2", "StriX-α"]] });
    return s;
  };
  const ids = (s: DataStore, data: string, col: string, sels: Selection[], links: DataLink[]) =>
    s.run(`SELECT ${col} FROM "${data}" ORDER BY 1`, {}, (n) => condsFor(n, sels, links, null, (x) => s.table(x), new Set([n]), () => [], (x) => s.columns(x))).rows.map((r) => r[0]);
  const satReq: DataLink[] = [{ from: "衛星", fromColumn: "SAT_NAME", to: "依頼", toColumn: "SATELLITES" }];

  it("衛星を選ぶ → その衛星を指定した依頼と、衛星を指定せずそのシリーズを指定した依頼（種別だけの依頼は出さない）", () => {
    useMaster();
    const s = store();
    expect(ids(s, "依頼", "REQ_ID", [sel("p", "衛星", ["SAT_NAME"], [["StriX-α"]])], satReq)).toEqual(["R1", "R3"]);
    expect(ids(s, "依頼", "REQ_ID", [sel("p", "衛星", ["SAT_NAME"], [["ASNARO-2"]])], satReq)).toEqual(["R1"]);
    expect(ids(s, "依頼", "REQ_ID", [sel("p", "衛星", ["SAT_NAME"], [["StriX-β"]])], satReq)).toEqual(["R2", "R3", "R6"]);
    // 別名（WV3）も同じ衛星。「、」区切りも
    expect(ids(s, "依頼", "REQ_ID", [sel("p", "衛星", ["SAT_NAME"], [["WorldView-3"]])], satReq)).toEqual(["R5", "R6"]);
    // シリーズで選ぶ（衛星のデータのシリーズの列）: そのシリーズの衛星
    expect(ids(s, "依頼", "REQ_ID", [sel("p", "衛星", ["SERIES"], [["StriX"]])], satReq)).toEqual(["R1", "R2", "R3", "R6"]);
  });

  it("依頼を選ぶ → 指定した衛星、シリーズだけの依頼はそのシリーズの衛星、種別だけの依頼は衛星なし", () => {
    useMaster();
    const s = store();
    expect(ids(s, "衛星", "SAT_NAME", [sel("p", "依頼", ["REQ_ID"], [["R1"]])], satReq)).toEqual(["ASNARO-2", "StriX-α"]);
    expect(ids(s, "衛星", "SAT_NAME", [sel("p", "依頼", ["REQ_ID"], [["R3"]])], satReq)).toEqual(["StriX-α", "StriX-β"]);
    expect(ids(s, "衛星", "SAT_NAME", [sel("p", "依頼", ["REQ_ID"], [["R5"]])], satReq)).toEqual(["WorldView-3"]);
    expect(ids(s, "衛星", "SAT_NAME", [sel("p", "依頼", ["REQ_ID"], [["R4"]])], satReq)).toEqual([]);
  });

  it("衛星名どうし（観測記録の SATELLITE と画像の SENSOR）は別名も同じ衛星", () => {
    useMaster();
    const s = store();
    const link: DataLink[] = [{ from: "観測記録", fromColumn: "SATELLITE", to: "画像", toColumn: "SENSOR" }];
    expect(ids(s, "画像", "IMAGE_ID", [sel("p", "観測記録", ["OBS_ID"], [["O1"]])], link)).toEqual(["I1"]);
    expect(ids(s, "観測記録", "OBS_ID", [sel("p", "画像", ["IMAGE_ID"], [["I1"], ["I2"]])], link)).toEqual(["O1", "O2", "O3"]);
  });

  it("画像 → 撮像依頼は依頼の履歴の画像 ID でたどる。衛星と画像を組み合わせても", () => {
    useMaster();
    const s = store();
    const links: DataLink[] = [
      { from: "画像", fromColumn: "IMAGE_ID", to: "履歴", toColumn: "IMAGE_ID" },
      { from: "履歴", fromColumn: "REQ_ID", to: "依頼", toColumn: "REQ_ID" },
      { from: "衛星", fromColumn: "SAT_NAME", to: "画像", toColumn: "SENSOR" },
    ];
    expect(ids(s, "依頼", "REQ_ID", [sel("p", "画像", ["IMAGE_ID"], [["I1"]])], links)).toEqual(["R5", "R6"]);
    // 衛星で画像を絞り、その画像の依頼
    expect(ids(s, "依頼", "REQ_ID", [sel("p", "衛星", ["SAT_NAME"], [["StriX-α"]])], links)).toEqual(["R3"]);
    expect(ids(s, "画像", "IMAGE_ID", [sel("p", "依頼", ["REQ_ID"], [["R1"]])], links)).toEqual(["I3"]);
    // 衛星を依頼とも直接つなぐ（輪）: 衛星で選べば衛星の依頼、画像で選べば履歴の依頼。両方選べば両方に合う依頼
    const ring = [...links, ...satReq];
    expect(ids(s, "依頼", "REQ_ID", [sel("p", "衛星", ["SAT_NAME"], [["StriX-α"]])], ring)).toEqual(["R1", "R3"]);
    expect(ids(s, "依頼", "REQ_ID", [sel("q", "画像", ["IMAGE_ID"], [["I2"]])], ring)).toEqual(["R3"]);
    expect(ids(s, "依頼", "REQ_ID", [sel("p", "衛星", ["SAT_NAME"], [["ASNARO-2"]]), sel("q", "画像", ["IMAGE_ID"], [["I3"]])], ring)).toEqual(["R1"]);
    expect(ids(s, "依頼", "REQ_ID", [sel("p", "衛星", ["SAT_NAME"], [["StriX-β"]]), sel("q", "画像", ["IMAGE_ID"], [["I3"]])], ring)).toEqual([]);
    // 衛星で選べば、その衛星の画像（依頼を通らない）
    expect(ids(s, "画像", "IMAGE_ID", [sel("p", "衛星", ["SAT_NAME"], [["WorldView-3"]])], ring)).toEqual(["I1"]);
  });

  it("並びの列どうしでなければ、前と同じ IN（速さも変えない）", () => {
    const t = (n: string) => `"__${n}"`;
    expect(condsFor("A", [sel("p", "B", ["X"], [["1"]])], [{ from: "A", fromColumn: "ID", to: "B", toColumn: "ID" }], null, t))
      .toEqual([`"ID" IN (SELECT "ID" FROM "__B" WHERE ("X" = '1'))`]);
  });

  it("撮像の範囲の依頼 ID の並び（REQ_IDS）は、どれか 1 つの依頼", () => {
    const s = store();
    s.load("範囲", { columns: ["SHOT_ID", "REQ_IDS"], cut: false, rows: [["S1", "R1,R2"], ["S2", "R5"]] });
    const link: DataLink[] = [{ from: "範囲", fromColumn: "REQ_IDS", to: "依頼", toColumn: "REQ_ID" }];
    expect(ids(s, "範囲", "SHOT_ID", [sel("p", "依頼", ["REQ_ID"], [["R2"]])], link)).toEqual(["S1"]);
    expect(ids(s, "依頼", "REQ_ID", [sel("p", "範囲", ["SHOT_ID"], [["S1"]])], link)).toEqual(["R1", "R2"]);
  });
});

describe("衛星の条件（撮像依頼の衛星の並び）", () => {
  const db = () => {
    const d = new Database();
    d.add("D", REQUESTS.columns.map((name) => ({ name, type: "TEXT" as const })), REQUESTS.rows);
    return d;
  };
  const cols = REQUESTS.columns;
  const pick = (d: Database, keys: string[]) => d.run(`SELECT REQ_ID FROM D WHERE ${satelliteWhere("SATELLITES", keys, MASTER, cols)} ORDER BY 1`).rows.map((r) => r[0]);

  it("衛星の列の見当に SATELLITES（衛星カタログは SAT_NAME が先）", () => {
    expect(treeSelector("satellite", cols).column).toBe("SATELLITES");
    expect(treeSelector("satellite", ["SAT_NAME", "SENSOR", "SERIES"]).column).toBe("SAT_NAME");
    expect(treeSelector("satellite", ["IMAGE_ID", "SENSOR"]).column).toBe("SENSOR");
  });

  it("どれか 1 つが合えば。シリーズだけの依頼はその衛星・シリーズ、種別だけの依頼は種別を選んだときだけ", () => {
    const d = db();
    expect(pick(d, ["衛星:StriX-α"])).toEqual(["R1", "R3"]);
    expect(pick(d, ["衛星:WorldView-3"])).toEqual(["R5", "R6"]);
    expect(pick(d, ["シリーズ:StriX"])).toEqual(["R1", "R2", "R3", "R6"]);
    expect(pick(d, ["種別:SAR"])).toEqual(["R1", "R2", "R3", "R4", "R6"]);
    expect(pick(d, ["種別:光学"])).toEqual(["R5", "R6"]);
    // 衛星名なし = 衛星もシリーズも指定せず、種別が任意
    expect(pick(d, [EMPTY_KEY])).toEqual(["R7"]);
    expect(pick(d, [OTHER_SATS])).toEqual([]);
    expect(satelliteWhere("SATELLITES", [], MASTER, cols)).toBe("");
  });

  it("件数: 衛星ごと（並びは 1 つずつ）、シリーズだけの依頼はシリーズの枝、種別だけの依頼は種別の枝", () => {
    const d = db();
    const sql = satelliteCountSql("D", "SATELLITES", cols);
    expect(selectorSql("D", treeSelector("satellite", cols), cols)).toBe(satelliteCountSql(`"D"`, "SATELLITES", cols));
    const counts = d.run(sql).rows.map(([value, n]) => ({ value: value as string | null, count: n as number, all: n as number }));
    const flat = (nodes: TreeNode[], depth = 0): string[] => nodes.flatMap((n) => [`${"  ".repeat(depth)}${n.label} ${n.all}`, ...flat(n.children, depth + 1)]);
    expect(flat(satelliteTree(MASTER, counts))).toEqual([
      "光学 2",
      "  WorldView 2",
      "    WorldView-3 2",
      "SAR 6",
      "  ASNARO 1",
      "    ASNARO-2 1",
      "  StriX 4",
      "    StriX-α 1",
      "    StriX-β 2",
      "（衛星名なし） 1",
    ]);
  });

  it("並びでない列は前と同じ", () => {
    expect(satelliteWhere("SATELLITE", ["衛星:WorldView-3"], MASTER)).toBe(`NAME_KEY("SATELLITE") IN ('worldview3', 'wv03', 'wv3')`);
    expect(satelliteCountSql(`"D"`, "SENSOR")).toBe(`SELECT "SENSOR" AS "値", COUNT(*) AS "件数" FROM "D" GROUP BY 1`);
  });
});

describe("MIKAGE の表を決まった組で自動でつなぐ", () => {
  const OBS = ["OBS_ID", "IMAGE_ID", "SATELLITE", "KIND", "CLASS_ID", "MEMBER_ID", "NAMED_AREA_OBJECTID"];
  const IMAGES = ["IMAGE_ID", "ACQUIRED_AT", "SENSOR"];
  const SATS = ["SAT_NAME", "SERIES", "SENSOR"];
  const REQS = ["REQ_ID", "KIND", "SERIES", "SATELLITES", "NAMED_AREA_ID"];
  const HIST = ["REQ_ID", "IMAGE_ID"];
  const TAX = ["PATH", "CLASS_ID"];
  const AREAS = ["OBJECTID", "NAMED_AREA_ID", "NAME"];
  const DETECT = ["IMAGE_ID", "CLASS_ID", "SCORE"];

  it("組の見当: ID の列の順、分類 ID は分類体系とだけ、衛星は衛星カタログと", () => {
    expect(autoPair(OBS, IMAGES)).toEqual(["IMAGE_ID", "IMAGE_ID", 3]);
    expect(autoPair(REQS, HIST)?.slice(0, 2)).toEqual(["REQ_ID", "REQ_ID"]);
    expect(autoPair(OBS, TAX)?.slice(0, 2)).toEqual(["CLASS_ID", "CLASS_ID"]);
    // 検出結果の CLASS_ID は AI の番号: 観測記録とは画像 ID で
    expect(autoPair(OBS, DETECT)?.slice(0, 2)).toEqual(["IMAGE_ID", "IMAGE_ID"]);
    expect(autoPair(["CLASS_ID", "SCORE"], ["CLASS_ID", "KIND"])).toBeNull();
    expect(autoPair(SATS, REQS)?.slice(0, 2)).toEqual(["SAT_NAME", "SATELLITES"]);
    expect(autoPair(IMAGES, SATS)?.slice(0, 2)).toEqual(["SENSOR", "SAT_NAME"]);
    expect(autoPair(OBS, SATS)?.slice(0, 2)).toEqual(["SATELLITE", "SAT_NAME"]);
    // 衛星の位置（テンプレートの「衛星」の列）とも
    expect(autoPair(["衛星", "シリーズ", "TLE1"], OBS)?.slice(0, 2)).toEqual(["衛星", "SATELLITE"]);
    // 観測記録の地名の OBJECTID と地名のポリゴン
    expect(autoPair(OBS, AREAS)?.slice(0, 2)).toEqual(["NAMED_AREA_OBJECTID", "OBJECTID"]);
    expect(autoPair(REQS, AREAS)?.slice(0, 2)).toEqual(["NAMED_AREA_ID", "NAMED_AREA_ID"]);
    // 撮像依頼と観測記録は直接はつながない。同じ表を 2 つ（期間違い）もつながない
    expect(autoPair(REQS, OBS)).toBeNull();
    expect(autoPair(OBS, [...OBS])).toBeNull();
    // システムの列ではつながない
    expect(autoPair(["OBJECTID", "A"], ["OBJECTID", "B"])).toBeNull();
  });

  it("ID の列はまとまりごとに 1 本、衛星カタログは衛星名の列のあるデータと直接", () => {
    const data = [
      { name: "衛星", columns: SATS },
      { name: "画像", columns: IMAGES },
      { name: "観測記録", columns: OBS },
    ];
    const all = autoLinks(data, []);
    expect(all.links).toEqual([
      { from: "衛星", fromColumn: "SAT_NAME", to: "画像", toColumn: "SENSOR" },
      { from: "衛星", fromColumn: "SAT_NAME", to: "観測記録", toColumn: "SATELLITE" },
      { from: "画像", fromColumn: "IMAGE_ID", to: "観測記録", toColumn: "IMAGE_ID" },
    ]);
    // 観測記録を足したとき: 画像と画像 ID で、衛星と衛星名で
    const one = autoLinks(data, [{ from: "衛星", fromColumn: "SAT_NAME", to: "画像", toColumn: "SENSOR" }], ["観測記録"]);
    expect(one.links).toEqual([
      { from: "観測記録", fromColumn: "IMAGE_ID", to: "画像", toColumn: "IMAGE_ID" },
      { from: "観測記録", fromColumn: "SATELLITE", to: "衛星", toColumn: "SAT_NAME" },
    ]);
    // すでにつながっていれば何もしない
    expect(autoLinks(data, [...all.links]).links).toEqual([]);
    expect(all.bridge).toBe(false);
    // 分類体系・地域も ID で（観測記録 → 分類 ID、地名の OBJECTID）
    const more = autoLinks([...data, { name: "分類", columns: TAX }, { name: "地域", columns: AREAS }], all.links, ["分類", "地域"]);
    expect(more.links).toEqual([
      { from: "分類", fromColumn: "CLASS_ID", to: "観測記録", toColumn: "CLASS_ID" },
      { from: "地域", fromColumn: "OBJECTID", to: "観測記録", toColumn: "NAMED_AREA_OBJECTID" },
    ]);
  });

  it("輪になっても、選択は一番近い道だけ（ID の道を衛星名の道より先に）", () => {
    const links: DataLink[] = [
      { from: "衛星", fromColumn: "SAT_NAME", to: "依頼", toColumn: "SATELLITES" },
      { from: "衛星", fromColumn: "SAT_NAME", to: "画像", toColumn: "SENSOR" },
      { from: "履歴", fromColumn: "IMAGE_ID", to: "画像", toColumn: "IMAGE_ID" },
      { from: "履歴", fromColumn: "REQ_ID", to: "依頼", toColumn: "REQ_ID" },
    ];
    // 依頼から: 衛星は直接、画像は履歴を通って（衛星を通る道より近い）
    expect(Object.fromEntries(pathTree("依頼", links))).toEqual({ 衛星: "依頼", 履歴: "依頼", 画像: "履歴" });
    // 画像から: 衛星は直接、依頼は履歴を通って
    expect(Object.fromEntries(pathTree("画像", links))).toEqual({ 衛星: "画像", 履歴: "画像", 依頼: "履歴" });
  });

  it("画像の記録と撮像依頼がつながらなければ、依頼の履歴を足す知らせ。履歴があればそれでつなぐ", () => {
    const two = [{ name: "画像", columns: IMAGES }, { name: "依頼", columns: REQS }];
    expect(autoLinks(two, [], ["依頼"])).toEqual({ links: [], bridge: true });
    const three = [...two, { name: "依頼の履歴", columns: HIST }];
    const r = autoLinks(three, [], ["依頼の履歴"]);
    expect(r.bridge).toBe(false);
    expect(r.links).toEqual([
      { from: "依頼の履歴", fromColumn: "IMAGE_ID", to: "画像", toColumn: "IMAGE_ID" },
      { from: "依頼の履歴", fromColumn: "REQ_ID", to: "依頼", toColumn: "REQ_ID" },
    ]);
    // 足したデータが画像・依頼でなければ知らせない
    expect(autoLinks([...two, { name: "衛星", columns: SATS }], [], ["衛星"]).bridge).toBe(false);
  });
});
