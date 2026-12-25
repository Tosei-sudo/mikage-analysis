// 光学と IR の両方を積む衛星（衛星名の対応表の別名の種別。MIKAGE の docs/features/plan.md「光学と IR の両方を積む衛星」）:
// 衛星の木は両方の種別の下に出し、画像は別名の種別、撮像依頼は依頼の種別で分ける。木の件数と絞った件数は同じ。
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { Database, setSqlite } from "../../src/sql/engine";
import { satelliteCountSql } from "../../src/sql/keys";
import { selectorLabel } from "../../src/dash/selector";
import { EMPTY_KEY, type SatelliteMaster, type TreeNode, otherKinds, satKindsOf, satelliteText, satelliteTree, satelliteWhere, treeSelector } from "../../src/dash/trees";
import { SatelliteNames } from "../../src/orbit/names";
import { type HistoryRow, fittingImages } from "../../src/daily/reads";
import type { ImagingRequest } from "../../src/request/model";
import { DEFAULT_KINDS, satelliteKindsOf, setKinds } from "../../src/orbit/kinds";

beforeAll(async () => {
  setSqlite(await sqlite3InitModule());
});
afterEach(() => setKinds(DEFAULT_KINDS));

const MASTER: SatelliteMaster = {
  sats: [
    { name: "KOMPSAT-3", series: "KOMPSAT", kind: "光学", system: "A" },
    { name: "KOMPSAT-3A", series: "KOMPSAT", kind: "光学", system: "A" },
    { name: "WorldView-3", series: "WorldView", kind: "光学", system: "B" },
    { name: "TIR-1", series: "", kind: "熱赤外", system: "C" },
    // シリーズに IR だけの衛星もある
    { name: "MIX-1", series: "MIX", kind: "光学", system: "C" },
    { name: "MIX-2", series: "MIX", kind: "IR", system: "C" },
  ],
  aliases: [
    { name: "KOMPSAT-3A", alias: "K3A", kind: "光学" }, { name: "KOMPSAT-3A", alias: "K3A-IR, K3AMWIR", kind: "中間赤外" },
    { name: "WorldView-3", alias: "WV03" }, { name: "MIX-1", alias: "M1IR", kind: "IR" },
  ],
  outages: [],
  kinds: satKindsOf(undefined),
};

const db = (columns: string[], rows: (string | null)[][]) => {
  const d = new Database();
  d.add("D", columns.map((name) => ({ name, type: "TEXT" as const })), rows);
  return d;
};
const countsOf = (d: Database, column: string, columns: string[]) =>
  d.run(satelliteCountSql("D", column, columns)).rows.map(([value, n]) => ({ value: value as string | null, count: n as number, all: n as number }));
const flat = (nodes: TreeNode[], depth = 0): string[] => nodes.flatMap((n) => [`${"  ".repeat(depth)}${n.label} ${n.all}`, ...flat(n.children, depth + 1)]);
const every = (nodes: TreeNode[]): TreeNode[] => nodes.flatMap((n) => [n, ...every(n.children)]);

describe("画像・観測記録（衛星名の列）", () => {
  const rows = ["KOMPSAT-3A", "K3A", "k3a ir", "K3A-IR", "K3AMWIR", "KOMPSAT-3", "WV03", "TIR-1", "MIX-1", "M1IR", "MIX-2", null];
  const d = () => db(["ID", "SATELLITE"], rows.map((x, i) => [`I${10 + i}`, x]));
  const pick = (keys: string[]) => d().run(`SELECT SATELLITE FROM D WHERE ${satelliteWhere("SATELLITE", keys, MASTER)} ORDER BY ID`).rows.map((r) => r[0]);

  it("衛星を両方の種別の下に出し、値は別名の種別で分ける", () => {
    const tree = satelliteTree(MASTER, countsOf(d(), "SATELLITE", ["ID", "SATELLITE"]));
    expect(flat(tree)).toEqual([
      "光学 5",
      "  KOMPSAT 3",
      "    KOMPSAT-3 1",
      "    KOMPSAT-3A 2",
      "  MIX 1",
      "    MIX-1 1",
      "  WorldView 1",
      "    WorldView-3 1",
      "IR 6",
      "  KOMPSAT 3",
      "    KOMPSAT-3A 3",
      "  MIX 2",
      "    MIX-1 1",
      "    MIX-2 1",
      "  TIR-1 1",
      "（衛星名なし） 1",
    ]);
    const [optical, ir] = tree;
    expect(optical.children[0].children[1]).toMatchObject({ key: "衛星:KOMPSAT-3A", hint: "別名: K3A" });
    expect(ir.children[0]).toMatchObject({ key: "シリーズ@IR:KOMPSAT" });
    expect(ir.children[0].children[0]).toMatchObject({ key: "衛星@IR:KOMPSAT-3A", hint: "別名: K3A-IR、K3AMWIR" });
  });

  it("絞る条件も同じ分け方", () => {
    expect(pick(["衛星:KOMPSAT-3A"])).toEqual(["KOMPSAT-3A", "K3A"]);
    expect(pick(["衛星@IR:KOMPSAT-3A"])).toEqual(["k3a ir", "K3A-IR", "K3AMWIR"]);
    expect(pick(["シリーズ@IR:KOMPSAT"])).toEqual(["k3a ir", "K3A-IR", "K3AMWIR"]);
    expect(pick(["種別:IR"])).toEqual(["k3a ir", "K3A-IR", "K3AMWIR", "TIR-1", "M1IR", "MIX-2"]);
    expect(pick(["種別:光学"])).toEqual(["KOMPSAT-3A", "K3A", "KOMPSAT-3", "WV03", "MIX-1"]);
    // 両方の種別を選べば衛星のすべて（前と同じ条件の形）
    expect(satelliteWhere("SATELLITE", ["衛星:KOMPSAT-3A", "衛星@IR:KOMPSAT-3A"], MASTER)).toBe(`NAME_KEY("SATELLITE") IN ('k3a', 'k3air', 'k3amwir', 'kompsat3a')`);
    // 対応表から種別が消えた: 何も当たらない
    expect(satelliteWhere("SATELLITE", ["衛星@IR:WorldView-3"], MASTER)).toBe("0");
  });

  it("データにない衛星も出すときは、画像がなくても両方の種別の下に", () => {
    const all = every(satelliteTree(MASTER, [], { all: true })).map((n) => n.key);
    expect(all).toEqual(expect.arrayContaining(["衛星:KOMPSAT-3A", "衛星@IR:KOMPSAT-3A", "衛星:MIX-1", "衛星@IR:MIX-1"]));
    expect(all).not.toContain("衛星@IR:WorldView-3");
  });

  it("対応表に種別がなければ前と同じ（衛星カタログの種別の下だけ）", () => {
    const before = { ...MASTER, aliases: MASTER.aliases.map(({ name, alias }) => ({ name, alias })) };
    expect(otherKinds(before).size).toBe(0);
    const tree = satelliteTree(before, [{ value: "K3A", count: 1, all: 1 }, { value: "K3A-IR", count: 1, all: 1 }]);
    expect(flat(tree)).toEqual(["光学 2", "  KOMPSAT 2", "    KOMPSAT-3A 2"]);
    // 同じ別名に違う種別: 分けない
    const odd = { ...MASTER, aliases: [...MASTER.aliases, { name: "KOMPSAT-3A", alias: "K3A-IR", kind: "SAR" }] };
    expect([...otherKinds(odd).get("KOMPSAT-3A")!.get("IR")!]).toEqual(["k3amwir"]);
  });

  it("上の欄の言葉", () => {
    expect(satelliteText("衛星@IR:KOMPSAT-3A", MASTER)).toBe("KOMPSAT-3A（IR）");
    expect(satelliteText("衛星:KOMPSAT-3A", MASTER)).toBe("KOMPSAT-3A（光学）");
    expect(satelliteText("衛星:WorldView-3", MASTER)).toBe("WorldView-3");
    expect(satelliteText("シリーズ@IR:KOMPSAT", MASTER)).toBe("KOMPSAT（IR）");
    const label = selectorLabel(treeSelector("satellite", ["SATELLITE"]), { list: ["衛星@IR:KOMPSAT-3A"] }, { taxonomy: null, satellites: MASTER });
    expect(label).toBe("衛星 = KOMPSAT-3A（IR）");
  });
});

describe("撮像依頼（衛星・シリーズ・種別の列）", () => {
  const cols = ["REQ_ID", "KIND", "SERIES", "SATELLITES"];
  const REQS: (string | null)[][] = [
    ["R1", "光学", "", "KOMPSAT-3A"], ["R2", "IR", "", "KOMPSAT-3A"], ["R3", "任意", "", "KOMPSAT-3A"], ["R4", null, "", "KOMPSAT-3A"],
    ["R5", "IR", "KOMPSAT", ""], ["R6", "光学", "KOMPSAT", null], ["R7", "IR", "", ""], ["R8", "任意", "", ""], ["R9", "IR", "MIX", ""],
    ["RA", "IR", "", "WorldView-3"], ["RB", "光学", "MIX", ""],
  ];
  const pick = (keys: string[], columns = cols) =>
    db(cols, REQS).run(`SELECT REQ_ID FROM D WHERE ${satelliteWhere("SATELLITES", keys, MASTER, columns)} ORDER BY 1`).rows.map((r) => r[0]);

  it("衛星・シリーズを指定した依頼を、依頼の種別の下に数える", () => {
    expect(flat(satelliteTree(MASTER, countsOf(db(cols, REQS), "SATELLITES", cols)))).toEqual([
      "光学 6",
      "  KOMPSAT 4",
      "    KOMPSAT-3A 3",
      "  MIX 1",
      "  WorldView 1",
      "    WorldView-3 1",
      "IR 4",
      "  KOMPSAT 2",
      "    KOMPSAT-3A 1",
      "  MIX 1",
      "（衛星名なし） 1",
    ]);
  });

  it("絞る条件: 依頼の種別で分ける（任意・種別なしは主な種別）", () => {
    expect(pick(["衛星:KOMPSAT-3A"])).toEqual(["R1", "R3", "R4", "R6"]);
    expect(pick(["衛星@IR:KOMPSAT-3A"])).toEqual(["R2", "R5"]);
    expect(pick(["シリーズ:KOMPSAT"])).toEqual(["R1", "R3", "R4", "R6"]);
    expect(pick(["シリーズ@IR:KOMPSAT"])).toEqual(["R2", "R5"]);
    expect(pick(["シリーズ:KOMPSAT", "シリーズ@IR:KOMPSAT"])).toEqual(["R1", "R2", "R3", "R4", "R5", "R6"]);
    // 光学の衛星と IR の衛星のあるシリーズ（MIX）だけの依頼は、前と同じくどちらの種別を選んでも
    expect(pick(["種別:IR"])).toEqual(["R2", "R5", "R7", "R9", "RB"]);
    // 種別の列がなければ、衛星・シリーズの名前だけで（主な種別）
    expect(pick(["衛星:KOMPSAT-3A"], ["REQ_ID", "SERIES", "SATELLITES"])).toEqual(["R1", "R2", "R3", "R4", "R5", "R6"]);
    expect(pick([EMPTY_KEY])).toEqual(["R8"]);
  });
});

describe("名前の種別（MIKAGE の SatelliteNames.kind_of と同じ）", () => {
  const names = SatelliteNames.of([["KOMPSAT-3A", "K3A", "K3A-IR"], ["WorldView-3", "WV03"]], [["K3A", "光学"], ["K3A-IR", "中間赤外"], ["K3A", "光学"]]);

  it("同じ名前、なければそれで始まるいちばん長い別名。種別なし・いくつもは null", () => {
    expect(names.kinds).toEqual([["K3A", "光学"], ["K3A-IR", "中間赤外"]]);
    expect(["K3A", "k3a-ir", "K3A-IR 2", "K3A PAN"].map((x) => names.kindOf(x))).toEqual(["光学", "IR", "IR", "光学"]);
    expect(["WV03", "KOMPSAT-3A", "K3B", "", null].map((x) => names.kindOf(x))).toEqual([null, null, null, null, null]);
    const some = SatelliteNames.of([["KOMPSAT-3A", "K3A", "K3A-IR"]], [["K3A", "光学"]]);
    expect(some.kindOf("K3A-IR")).toBeNull();
    expect(SatelliteNames.of([["A", "B"]], [["B", "光学"], ["B", "IR"]]).kindOf("B")).toBeNull();
    setKinds(satelliteKindsOf([{ name: "可視" }, { name: "中間赤外" }]));
    expect(["K3A", "K3A-IR"].map((x) => names.kindOf(x))).toEqual(["可視", "中間赤外"]);
  });

  it("日次の計算の材料: 依頼と違う種別の画像は、その依頼の画像に数えない（MIKAGE の fitting_images と同じ）", () => {
    const found = ["K3A", "K3A-IR", "WV03"].map((x) => ({ attributes: { SENSOR: x } }));
    const row = { satellite: "KOMPSAT-3A" } as unknown as HistoryRow;
    const ids = (kind: string, satellites: string[], by = names) =>
      fittingImages(found, "SENSOR", row, { kind, satellites, series: [] as string[] } as ImagingRequest, by).map((f) => f.attributes!.SENSOR);
    expect(ids("IR", ["KOMPSAT-3A"])).toEqual(["K3A-IR"]);
    expect(ids("光学", ["KOMPSAT-3A"])).toEqual(["K3A"]);
    expect(ids("IR", [])).toEqual(["K3A-IR", "WV03"]);
    expect(ids("任意", ["KOMPSAT-3A"])).toEqual(["K3A", "K3A-IR"]);
    expect(ids("光学", ["KOMPSAT-3A"], SatelliteNames.of([["KOMPSAT-3A", "K3A", "K3A-IR"]]))).toEqual(["K3A", "K3A-IR"]);
  });
});
