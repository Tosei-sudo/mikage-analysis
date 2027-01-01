// 入力の候補の元: SPARQL の ?変数と書く所ごとの候補（sparql.ts）、読み込み済みの値（cache の valuesIn・データの置き場の values）、
// ダッシュボードのデータの列と値・表示の上限（dash/hints.ts）
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({ loaded: [] as string[], values: [] as string[], limit: null as { all: boolean } | null }));
vi.mock("../../src/dash/state", () => {
  const signalOf = <T>(value: T) => ({ value, peek: () => value });
  return {
    layout: signalOf({
      data: [{ name: "記録", lang: "sql", text: "SELECT OBS_ID, KIND AS 種類, COUNT(*) AS 件数 FROM TBL_OBSERVATION" }, { name: "地域", lang: "sparql", text: "SELECT ?x WHERE {}" }],
      metrics: [{ name: "合計", data: "記録", expr: "SUM(件数)", note: "" }, { name: "枚数", data: "", expr: "(SELECT 1)", note: "" }],
    }),
    params: signalOf([{ name: "種別" }]), values: signalOf({ 種別: "船舶" }),
    dataColumns: () => fake.loaded, dataKinds: () => ({}), dataValues: () => fake.values,
  };
});
vi.mock("../../src/core/limit", () => ({ limit: { peek: () => fake.limit } }));
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { boardPlace, dataPlace, metricPlace, sharedMetricPlace } from "../../src/dash/hints";
import { DataStore } from "../../src/dash/data";
import { newMetric } from "../../src/dash/metrics";
import * as cache from "../../src/sql/cache";
import { setSqlite } from "../../src/sql/engine";
import { type Book, complete } from "../../src/ui/sql/hints/complete";
import { sparqlComplete } from "../../src/ui/sql/hints/sparql";

/** | の所の候補。 */
const cut = (marked: string): [string, number] => [marked.replace("|", ""), marked.indexOf("|")];

describe("SPARQL", () => {
  const at = (marked: string) => sparqlComplete(...cut(marked), [{ name: "KIND", type: "TEXT", alias: "種別" }]).items;
  const texts = (marked: string) => at(marked).map((x) => x.text);

  it("この問いの ?変数。何の値かも", () => {
    expect(at("SELECT ?| WHERE { ?記録 a 種類:観測記録 ; 属性:KIND ?種別 . ?記録 関係:地域+ ?先 }").map((x) => [x.text, x.note])).toEqual([["?記録", "種類:観測記録"], ["?種別", "属性:KIND"], ["?先", "関係:地域"]]);
    expect(at("SELECT (COUNT(*) AS ?件数) WHERE { ?s ?p ?o } ORDER BY DESC(?件|").map((x) => [x.text, x.note])).toEqual([["?件数", "= COUNT(*)"]]);
    expect(texts("SELECT * WHERE { ?a ?b ?c . ?新|しい }")).toEqual([]); // いま書いている名前そのものは出さない
  });

  it("書く所ごと: a のあとは種類、述語には 属性:・関係:", () => {
    expect(texts("SELECT * WHERE { ?x a |").every((x) => x.startsWith("種類:"))).toBe(true);
    expect(texts("SELECT * WHERE { ?x |").slice(0, 4)).toEqual(["a", "rdfs:label", "属性:", "関係:"]);
    expect(texts("SELECT * WHERE { ?x 属性:|")).toEqual(["属性:KIND"]);
    expect(texts("SELECT * WHERE { ?x 属性:種別|")).toEqual(["属性:KIND"]);
    expect(sparqlComplete(...cut("SELECT * WHERE { ?x a 種類:地域|"), [])).toMatchObject({ whole: true }); // Enter は改行のまま
    expect(texts("SELECT * WHERE { ?x rdfs:label \"?|")).toEqual([]);
    expect(texts("# ?|")).toEqual([]);
  });
});

describe("読み込み済みの値", () => {
  beforeAll(async () => { setSqlite(await sqlite3InitModule()); });

  it("覚えている答えから、多い順。その行の機密区分の文も。数・長い文は除く", () => {
    const url = "http://x/0";
    const row = (KIND: unknown, LEVEL = "") => ({ attributes: { KIND, LEVEL } });
    cache.keepFeatures(`${url}/`, "1=1", "", null, false, 1, [row("船"), row("機", "秘"), row("機", "秘"), row(3), row(""), row(null), row("長".repeat(61))], 60);
    expect(cache.valuesIn(url, "KIND", (get) => String(get("LEVEL")))).toEqual({ values: ["機", "船"], said: new Set(["", "秘"]) });
    expect(cache.valuesIn(url, "KIND", () => "", 1).values).toEqual(["機"]);
    expect(cache.valuesIn("http://x/1", "KIND", () => "").values).toEqual([]);
    cache.forget(url);
  });

  it("ダッシュボードのデータの置き場から", () => {
    const store = new DataStore();
    store.load("記録", { columns: ["ID", "種 類"], rows: [[1, "船"], [2, "機"], [3, "機"], [4, null]], cut: false });
    expect(store.values("記録", "種 類")).toEqual(["機", "船"]);
    expect(store.values("記録", "ない列")).toEqual([]);
    expect(store.values("ない", "ID")).toEqual([]);
  });
});

describe("ダッシュボードの欄", () => {
  const book: Book = {
    tables: [{ name: "TBL_OBSERVATION", title: "観測記録", columns: [{ name: "OBS_ID", type: "TEXT", alias: "識別符号" }, { name: "KIND", type: "TEXT", alias: "種別" }] }],
    values: (t, c) => (t === "TBL_OBSERVATION" && c === "KIND" ? ["船", "機"] : []),
  };
  const at = (marked: string, place: (b: Book) => Book) => complete(...cut(marked), place(book)).items;
  const texts = (marked: string, place: (b: Book) => Book) => at(marked, place).map((x) => x.text);
  afterEach(() => Object.assign(fake, { loaded: [], values: [], limit: null }));

  it("データの名前が表に。列は、読み込む前は SQL から（日本語名つき）、読み込んだあとは実際の列", () => {
    expect(texts("SELECT * FROM |", boardPlace("地域"))).toEqual(["地域", "記録"]);
    expect(at("SELECT | FROM 記録", boardPlace("記録")).slice(0, 3).map((x) => [x.text, x.note])).toEqual([["OBS_ID", "識別符号"], ["種類", "種別"], ["件数", "= COUNT(*)"]]);
    fake.loaded = ["種類", "計算した列"];
    expect(texts("SELECT 計| FROM 記録", boardPlace("記録"))).toEqual(["計算した列", "指標(合計)"]);
    expect(texts("SELECT * FROM |", boardPlace(""))).toEqual(["TBL_OBSERVATION"]);
  });

  it("値は、読み込んだデータから。なければ、もとの表の列の値", () => {
    expect(texts("SELECT * FROM 記録 WHERE 種類 = '|", boardPlace("記録"))).toEqual(["'船'", "'機'"]);
    fake.values = ["車"];
    expect(texts("SELECT * FROM 記録 WHERE 種類 = '|", boardPlace("記録"))).toEqual(["'車'"]);
  });

  it("表示の上限のあるダッシュボードでは、もとの表の値を出さない", () => {
    fake.limit = { all: false };
    for (const [text, place] of [["SELECT * FROM 記録 WHERE 種類 = '|", boardPlace("記録")], ["SELECT * FROM TBL_OBSERVATION WHERE KIND = '|", boardPlace("")], ["SELECT * FROM TBL_OBSERVATION WHERE KIND = '|", dataPlace]] as const) expect(texts(text, place), text).toEqual([]);
    fake.values = ["車"]; // 上限で除いたあとの行
    expect(texts("SELECT * FROM 記録 WHERE 種類 = '|", boardPlace("記録"))).toEqual(["'車'"]);
    fake.limit = { all: true };
    expect(texts("SELECT * FROM TBL_OBSERVATION WHERE KIND = '|", dataPlace)).toEqual(["'船'", "'機'"]);
  });

  it(":名前 と今の値・指標(名前)・指標の式", () => {
    expect(at("SELECT * FROM 記録 WHERE 種類 = :|", boardPlace("記録")).map((x) => [x.text, x.note])).toEqual([[":種別", "船舶"]]);
    expect(texts("SELECT 指標| FROM 記録", boardPlace("記録"))).toContain("指標(合計)");
    const m = { ...newMetric(), name: "率", data: "記録" };
    expect(texts("SUM(件|", metricPlace(m, [m]))).toEqual(["件数"]);
    expect(texts("AVG(種|", sharedMetricPlace({ name: "依頼", text: "SELECT KIND AS 種別 FROM TBL_OBSERVATION" }))).toEqual(["種別"]);
  });
});
