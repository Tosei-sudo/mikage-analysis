// SPARQL: 名前の書き方、問いの読み方（形・読む表と列・述語が変数か）、表から RDF、Oxigraph で問う。
import { Store } from "oxigraph";
import { describe, expect, it } from "vitest";
import { SC } from "../../src/core/schema.js";
import type { Column } from "../../src/sql/engine";
import type { Table } from "../../src/sql/esri-read";
import { compact, localName, prologue, recordIri, recordOf } from "../../src/sparql/names";
import { analyze, formOf, picks, tokens, variablePredicate } from "../../src/sparql/query";
import { fingerprint, toRdf, type RdfTable } from "../../src/sparql/rdf";

function table(base: string, name = base): Table {
  return { name, title: base, kind: base, url: `https://gis.example/${name}/FeatureServer/0`, where: null, roles: { ...(SC.tables as Record<string, Record<string, string>>)[base] }, spatial: false, columns: [] };
}
function rdfTable(base: string, rows: Record<string, unknown>[], dates: string[] = [], name = base): RdfTable {
  const names = ["OBJECTID", ...new Set(rows.flatMap((r) => Object.keys(r)))];
  const columns: Column[] = names.map((n) => ({ name: n, type: "TEXT", oid: n === "OBJECTID" }));
  return { table: table(base, name), columns, rows: rows.map((r, i) => names.map((n) => (n === "OBJECTID" ? i + 1 : r[n] ?? null))), dates: new Set(dates) };
}

const DATA: RdfTable[] = [
  rdfTable("TBL_NAMED_AREA", [
    { NAMED_AREA_ID: "NA-000001", NAME: "東京湾" },
    { NAMED_AREA_ID: "NA-000101", NAME: "横須賀港", PARENT_ID: "NA-000001" },
    { NAMED_AREA_ID: "NA-000102", NAME: "横須賀本港", PARENT_ID: "NA-000101" },
  ]),
  rdfTable("TBL_ORGANIZATION", [{ ORG_ID: "ORG-1", ORG_NAME: "第一部隊" }, { ORG_ID: "ORG-2", ORG_NAME: "第二部隊", PARENT_ID: "ORG-1" }]),
  rdfTable("TBL_ORG_LINK", [
    { ORG_ID: "ORG-1", ITEM_TYPE: "thing", ITEM_ID: "T-1", ITEM_LABEL: "あさひ丸", LINK_KIND: "所属", START_AT: "2026-01-01 00:00:00" },
    { ORG_ID: "ORG-1", ITEM_TYPE: "thing", ITEM_ID: "T-2", ITEM_LABEL: "はやて丸", LINK_KIND: "所属" },
    { ORG_ID: "ORG-2", ITEM_TYPE: "namedArea", ITEM_ID: "NA-000102", LINK_KIND: "拠点" },
  ], ["START_AT"]),
  rdfTable("TBL_TAXONOMY", [{ CLASS_ID: "C-1", PATH: "船舶" }, { CLASS_ID: "C-2", PATH: "船舶 > 貨物船" }]),
  rdfTable("TBL_OBSERVATION", [
    { OBS_ID: "O-1", OBJECT_ID: "T-1", OBJECT_NAME: "あさひ丸", KIND: "船舶 > 貨物船", IMAGE_ID: "IMG-1", IMAGE_TIME: "2026-12-01 09:30:00", LENGTH_M: 180, NAMED_AREA_OBJECTID: 3 },
    { OBS_ID: "O-2", OBJECT_ID: "T-1", OBJECT_NAME: "あさひ丸", KIND: "船舶 > 貨物船", IMAGE_ID: "IMG-2", IMAGE_TIME: "2026-12-03 10:00:00", LENGTH_M: 181.5 },
    { OBS_ID: "O-3", OBJECT_ID: "T-3", OBJECT_NAME: "名無し \"引用\"", KIND: "車両", IMAGE_ID: "IMG-2", IMAGE_TIME: "2026-12-03 10:00:00" },
  ], ["IMAGE_TIME"]),
  rdfTable("TBL_OBS_PART", [{ OBS_ID: "O-1", PART_NAME: "クレーン", PART_STATE: "上げ" }]),
];

function store(tables = DATA): Store {
  const s = new Store();
  for (const c of toRdf(tables).chunks) s.load(c, { format: "application/n-triples" });
  return s;
}
function select(s: Store, q: string): Record<string, string>[] {
  const out = s.query(`${prologue()}\n${q}`) as Map<string, { value: string; termType: string }>[];
  return out.map((m) => Object.fromEntries([...m].map(([k, v]) => [k, v.termType === "NamedNode" ? compact(v.value) : v.value])));
}

describe("名前", () => {
  it("そのまま書けない文字は %XX にし、表示した名前を問いに書ける", () => {
    expect(localName("NA-000102")).toBe("NA-000102");
    expect(localName("第1グループ")).toBe("第1グループ");
    expect(localName("path:船舶 > 貨物船")).toBe("path:船舶%20%3E%20貨物船");
    expect(localName("a.")).toBe("a%2E");
    expect(localName("-x")).toBe("%2Dx");
    expect(compact(recordIri("area", "NA-000102"))).toBe("地域:NA-000102");
    expect(recordOf(recordIri("class", "path:船舶 > 貨物船"))).toEqual({ kind: "class", key: "path:船舶 > 貨物船" });
    expect(recordOf("urn:mikage:種類:地域")).toBeNull();
  });
});

describe("問いを読む", () => {
  it("字句: 日本語の変数・接頭辞つきの名前・文の終わりの .", () => {
    const t = tokens("SELECT ?組織 WHERE { ?組織 関係:所属 地域:NA-000102. } # コメント");
    expect(t.map((x) => `${x.k}:${x.v}`)).toEqual(["word:SELECT", "var:組織", "word:WHERE", "punct:{", "var:組織", "pname:関係:所属", "pname:地域:NA-000102", "punct:.", "punct:}"]);
  });

  it("読み取り以外と SERVICE は断る", () => {
    expect(formOf(tokens("PREFIX x: <urn:x:> ASK { ?a ?b ?c }"))).toBe("ask");
    expect(() => formOf(tokens("INSERT DATA { <urn:a> <urn:b> <urn:c> }"))).toThrow("読み取り");
    expect(() => formOf(tokens("DELETE WHERE { ?a ?b ?c }"))).toThrow("読み取り");
    expect(() => formOf(tokens("SELECT * WHERE { SERVICE <http://x/sparql> { ?a ?b ?c } }"))).toThrow("SERVICE");
  });

  it("述語の位置の変数を見つける（道・空白ノード・FILTER・副問い合わせ・GROUP BY は違う）", () => {
    const v = (q: string) => variablePredicate(tokens(q));
    expect(v("SELECT * WHERE { ?s ?p ?o }")).toBe(true);
    expect(v("SELECT * WHERE { ?s 関係:上位 ?o ; ?p ?x }")).toBe(true);
    expect(v("SELECT * WHERE { ?s 関係:上位 [ ?p ?x ] }")).toBe(true);
    expect(v("SELECT ?a ?b WHERE { ?a 関係:上位+ ?b . ?b a ?種類 } GROUP BY ?a ?b ORDER BY ?a ?b")).toBe(false);
    expect(v("SELECT * WHERE { ?a ^関係:画像/関係:対象物 ?b , ?c ; rdfs:label ?n FILTER(?n != ?b) }")).toBe(false);
    expect(v("SELECT * WHERE { ?a (関係:上位|関係:カテゴリー)* ?b . [] 関係:対象物 ?a }")).toBe(false);
    expect(v("SELECT * WHERE { { SELECT ?a (COUNT(?b) AS ?n) WHERE { ?a 関係:対象物 ?b } GROUP BY ?a } ?a rdfs:label ?l }")).toBe(false);
    expect(v('SELECT * WHERE { ?a rdfs:label "x"@ja ; 属性:N "1"^^xsd:integer . VALUES (?a ?b) { (1 2) } }')).toBe(false);
    expect(v("SELECT * WHERE { ?a 関係:x ?b FILTER NOT EXISTS { ?b ?q ?c } }")).toBe(true);
  });

  it("出てくる名前から読む表と列を決める", () => {
    const tables = DATA.map((d) => d.table).concat([table("TBL_IMAGING_REQUEST"), table("TBL_EVENT")]);
    const cols = (t: Table) => Object.values(t.roles);
    const a = analyze("SELECT ?組織 (COUNT(DISTINCT ?対象物) AS ?数) WHERE { ?組織 a 種類:組織 ; 関係:所属 ?対象物 . ?対象物 a 種類:対象物 } GROUP BY ?組織");
    expect(a.form).toBe("select");
    expect(a.everything).toBe(false);
    expect([...a.names.kinds].sort()).toEqual(["org", "thing"]);
    const p = picks(a, tables, cols);
    // 組織・対象物（観測記録と紐付けから）、関係:所属 は値が名前になる表（組織の紐付け）、観測記録の地域・分類を引く表
    expect(p.map((x) => x.table.name).sort()).toEqual(["TBL_NAMED_AREA", "TBL_OBSERVATION", "TBL_ORGANIZATION", "TBL_ORG_LINK", "TBL_TAXONOMY"]);
    const obs = p.find((x) => x.table.name === "TBL_OBSERVATION")!;
    expect(obs.fields!.has("OBJECT_NAME")).toBe(true);
    expect(obs.fields!.has("LENGTH_M")).toBe(false);
    const b = analyze("SELECT ?r ?l WHERE { ?r 属性:LENGTH_M ?l }");
    expect(picks(b, tables, cols).find((x) => x.table.name === "TBL_OBSERVATION")!.fields!.has("LENGTH_M")).toBe(true);
    expect(analyze("SELECT * WHERE { ?s ?p ?o }").everything).toBe(true);
    expect(analyze("DESCRIBE 地域:NA-000001").everything).toBe(true);
    expect(picks(analyze("SELECT * WHERE { ?s ?p ?o }"), tables, cols).every((x) => x.fields === null)).toBe(true);
  });
});

describe("表から RDF", () => {
  it("種類・名前・属性（型つき）・関係・行", () => {
    const s = store();
    expect(select(s, "SELECT ?n WHERE { 地域:NA-000102 rdfs:label ?n }")).toEqual([{ n: "横須賀本港" }]);
    expect(select(s, "SELECT ?下 WHERE { ?下 関係:上位+ 地域:NA-000001 } ORDER BY ?下")).toEqual([{ 下: "地域:NA-000101" }, { 下: "地域:NA-000102" }]);
    // 組織ごとの所属する対象物の数（設計書の例）
    expect(select(s, "SELECT ?組織 (COUNT(DISTINCT ?対象物) AS ?数) WHERE { ?組織 a 種類:組織 ; 関係:所属 ?対象物 . ?対象物 a 種類:対象物 } GROUP BY ?組織"))
      .toEqual([{ 組織: "組織:ORG-1", 数: "2" }]);
    // 対象物の名前は指す側（観測記録・紐付け）の名前
    expect(select(s, "SELECT ?n WHERE { 対象物:T-1 rdfs:label ?n }")).toEqual([{ n: "あさひ丸" }]);
    // 数と日時は型つき
    expect(select(s, "SELECT ?r WHERE { ?r 属性:LENGTH_M ?l FILTER(?l > 180) }")).toEqual([{ r: "観測記録:O-2" }]);
    expect(select(s, 'SELECT ?r WHERE { ?r 属性:IMAGE_TIME ?t FILTER(?t >= "2026-12-02T00:00:00"^^xsd:dateTime) } ORDER BY ?r')).toEqual([{ r: "観測記録:O-2" }, { r: "観測記録:O-3" }]);
    // 分類はパスから ID に、地域は OBJECTID から ID に
    expect(select(s, "SELECT ?c WHERE { 観測記録:O-1 関係:分類 ?c }")).toEqual([{ c: "分類:C-2" }]);
    expect(select(s, "SELECT ?p WHERE { 分類:C-2 関係:上位 ?p }")).toEqual([{ p: "分類:C-1" }]);
    expect(select(s, "SELECT ?a WHERE { 観測記録:O-1 関係:地域 ?a }")).toEqual([{ a: "地域:NA-000102" }]);
    // 紐付けの行: 元・先・いつから
    expect(select(s, 'SELECT ?元 ?先 WHERE { ?行 a 種類:組織の紐付け ; 関係:元 ?元 ; 関係:先 ?先 ; 属性:START_AT ?t }'))
      .toEqual([{ 元: "組織:ORG-1", 先: "対象物:T-1" }]);
    // 詳細の表の行は、元の記録へ
    expect(select(s, "SELECT ?n WHERE { ?行 関係:元 観測記録:O-1 ; 属性:PART_NAME ?n }")).toEqual([{ n: "クレーン" }]);
    // 引用符を含む文字
    expect(select(s, "SELECT ?n WHERE { 対象物:T-3 rdfs:label ?n }")).toEqual([{ n: '名無し "引用"' }]);
  });

  it("同じデータは同じ印", () => {
    expect(fingerprint(toRdf(DATA).chunks)).toBe(fingerprint(toRdf(DATA).chunks));
    expect(fingerprint(toRdf(DATA.slice(1)).chunks)).not.toBe(fingerprint(toRdf(DATA).chunks));
  });
});

describe("SPARQL の結果のグラフ", () => {
  it("項目は IRI の列より名前の列を使う", async () => {
    const { autoSpec } = await import("../../src/ui/sql/chart-model");
    const spec = autoSpec(["地域", "名前", "数"], [["地域:NA-000001", "東京湾", 7], ["地域:NA-000101", "横須賀港", 2]]);
    expect(spec).toMatchObject({ kind: "bar", x: 1, ys: [2] });
    // 名前の列がなければ IRI の列
    expect(autoSpec(["地域", "数"], [["地域:NA-000001", 7]])).toMatchObject({ kind: "bar", x: 0 });
  });
});
