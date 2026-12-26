// SPARQL リファレンス: 載せた例がこのページの Oxigraph でそのまま動き、載せた結果と同じになるか。名前・関数に説明の書き忘れがないか。
// 例を足した・直したときは UPDATE_REFERENCE=1 npx vitest run tests/unit/reference-sparql.test.ts で結果を書き直し、差分を目で確かめる。
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Store } from "oxigraph";
import { beforeAll, describe, expect, it } from "vitest";
import { TABLES } from "../../src/core/schema.js";
import { bookOf, entryAt, entryOfError, search } from "../../src/reference/find";
import { SPARQL } from "../../src/reference/sparql";
import { type Results, resultKey } from "../../src/reference/types";
import { KIND_NAME, ROW_KIND_NAME, prologue, relationName } from "../../src/sparql/names";
import { analyze, tokens } from "../../src/sparql/query";
import { projection, tableOf } from "../../src/sparql/results";
import { plainAnswer } from "../../src/sparql/terms";
import { sparqlMessage } from "../../src/sparql/trouble";
import { SPARQL_FUNCTIONS, SPARQL_KEYWORDS } from "../../src/sparql/words";
import { relationNames } from "../../src/ui/sql/sparql-words";
import { checkBook } from "./reference-rules";
import { NTRIPLES } from "./reference-sparql-sample";

const FILE = join(__dirname, "..", "..", "src", "reference", "sparql-results.json");
const book = bookOf("sparql", SPARQL);
const store = new Store();
beforeAll(() => { for (const c of NTRIPLES) store.load(c, { format: "application/n-triples" }); });

/** 画面と同じ道（形を見る → 接頭辞を足して問う → 表にする）。 */
function run(code: string) {
  const a = analyze(code);
  try {
    return tableOf(a.form, plainAnswer(store.query(`${prologue()}\n${code}`) as never, a.form, 1000), a.form === "select" ? projection(tokens(code)) : null);
  } catch (e) {
    throw new Error(sparqlMessage((e as Error).message, code));
  }
}
const all = SPARQL.flatMap((x) => (x.examples ?? []).map((e, i) => [resultKey(x.id, i), e] as const));

describe("例", () => {
  it("すべて動き、載せた結果と同じ", () => {
    const now: Results = {};
    for (const [key, e] of all) {
      let r;
      try { r = run(e.code); } catch (err) { throw new Error(`${key}: ${(err as Error).message}\n${e.code}`); }
      if (e.varies) continue;
      expect(r.rows.length, `${key} の行数（欄に収まる数で、空でない）`).toBeGreaterThan(0);
      expect(r.rows.length, key).toBeLessThanOrEqual(12);
      const rows = r.rows as Results[string]["rows"];
      const form = analyze(e.code).form;
      if (rows.length > 1 && form === "select") expect(e.code, `${key} の並べ替え`).toMatch(/\nORDER BY /);
      // 図の形の結果には並べる順がない
      now[key] = { columns: r.columns, rows: form === "construct" || form === "describe" ? [...rows].sort((a, b) => (a.join() < b.join() ? -1 : 1)) : rows };
      expect(now[key].rows.some((row) => row.some((v) => v !== null)), `${key} に値`).toBe(true);
    }
    if (process.env.UPDATE_REFERENCE || !existsSync(FILE)) writeFileSync(FILE, `{\n${Object.entries(now).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(",\n")}\n}\n`);
    expect(now).toEqual(JSON.parse(readFileSync(FILE, "utf-8")));
  });
});

describe("書き忘れ・つながり", () => {
  it("id と語に重なりがなく、関連と章が正しい。文末・用語の決まり", () => checkBook(book));

  it("入力の候補の関数・キーワードに説明がある", () => {
    const words = [...book.byKey.keys()].flatMap((k) => k.split(" "));
    expect([...SPARQL_FUNCTIONS, ...SPARQL_KEYWORDS].filter((k) => !words.includes(k.toUpperCase()))).toEqual([]);
  });

  it("種類・関係の名前がすべて載っている。載せた名前はどれも使える", () => {
    const text = (id: string) => (book.byId.get(id)!.args ?? []).flat().join("・");
    const named = (id: string, prefix: string) => [...text(id).matchAll(new RegExp(`${prefix}:([^・、（）()\\s…]+)`, "g"))].map((m) => m[1]);
    const kinds = [...named("kinds", "種類"), ...named("rows", "種類")];
    expect([...Object.values(KIND_NAME), ...Object.values(ROW_KIND_NAME)].filter((n) => !kinds.includes(n))).toEqual([]);
    expect(kinds.filter((n) => ![...Object.values(KIND_NAME), ...Object.values(ROW_KIND_NAME)].includes(n))).toEqual([]);
    // 種類ごとに、出ていく関係がその行にある
    const rows = book.byId.get("relations")!.args!;
    const from = (kind: string, label: string) => {
      const row = rows.find(([k]) => k.replace(/から$/, "").split("・").includes(KIND_NAME[kind]));
      expect(row?.[1].split(/[・（）、。 ]/) ?? [], `${KIND_NAME[kind]} から`).toContain(relationName(label));
    };
    for (const s of TABLES as { kind?: string; refs?: { label: string }[]; edges?: { from: [string, string]; label: string }[] }[]) {
      for (const r of s.refs ?? []) from(s.kind!, r.label);
      for (const e of s.edges ?? []) from(e.from[0], e.label);
    }
  });

  it("例の中の種類・関係・属性の打ち間違いがない（エラーにならず 0 件になるため）", () => {
    const known = new Set([...Object.values(KIND_NAME), ...Object.values(ROW_KIND_NAME)].map((n) => `種類:${n}`));
    for (const n of [...relationNames(), "所属", "拠点"]) known.add(`関係:${n}`);
    for (const [key, e] of all) for (const t of tokens(`${e.code}\n${e.part ?? ""}`)) {
      if (t.k !== "pname" || !/^(?:種類|関係):./.test(t.v)) continue;
      expect(known.has(t.v), `${key} の ${t.v}`).toBe(true);
    }
  });
});

describe("引く", () => {
  const ids = (w: string) => search(book, w).slice(0, 6).map((x) => x.id);
  it("検索: 関数の名前・やりたいこと・SQL の言い方", () => {
    expect(ids("count")[0]).toBe("count");
    expect(ids("下のすべて")).toContain("howto_below");
    expect(ids("JOIN")[0]).toBe("sql_words");
    expect(ids("LEFT JOIN")).toContain("optional");
    expect(ids("connect by")).toContain("path_plus");
    expect(ids("最新")[0]).toBe("howto_latest");
    expect(ids("0 件")).toContain("err_empty");
  });

  it("カーソルの所の語（| の所）", () => {
    const at = (s: string) => entryAt(book, s.replace("|", ""), s.indexOf("|"))?.id ?? null;
    expect(at("SELECT (CO|UNT(*) AS ?n) WHERE { }")).toBe("count");
    expect(at("SELECT (COUNT(*|) AS ?n) WHERE { }")).toBe("count");
    expect(at("SELECT * WH|ERE { }")).toBe("first");
    expect(at("SELECT *| WHERE { }")).toBe("select");
    expect(at("… } GR|OUP BY ?a")).toBe("group_by");
    expect(at("… } ORDER B|Y ?a")).toBe("order_by");
    expect(at("FILTER NOT EX|ISTS { }")).toBe("exists");
    expect(at("FILTER N|OT EXISTS { }")).toBe("exists");
    expect(at("FILTER(?a NOT I|N (1))")).toBe("in");
    expect(at("?x |a 種類:組織")).toBe("kinds");
    expect(at("?x a 種類:組|織")).toBe("kinds");
    expect(at("?x 関係:所|属 ?y")).toBe("org_links");
    expect(at("?x 関係:対|象物 ?y")).toBe("relations");
    expect(at("?x 関係:上位|+ ?y")).toBe("path_plus");
    expect(at("?x 関係:上|位+ ?y")).toBe("parent");
    expect(at("?x 関係:対象物|/rdfs:label ?y")).toBe("path_seq");
    expect(at("?x rdfs:la|bel ?y")).toBe("label");
    expect(at("?x 属性:KI|ND ?y")).toBe("attributes");
    expect(at("?行 関係:|元 ?y")).toBe("rows");
    expect(at("?x 関係:所属 対象物:T|-1")).toBe("iri");
    expect(at("\"2026-12-01T00:00:00\"^^xsd:date|Time")).toBe("date_filter");
    expect(at("xsd:inte|ger(?a)")).toBe("casts");
    expect(at("FILTER(CONTAINS(?名前, \"丸|\"))")).toBe("contains");
    expect(at("ROUND(?長|さ * 10)")).toBe("round");
    expect(at("(?長さ *| 10 AS ?a)")).toBe("arith");
    expect(at("SELECT ?組|織")).toBe("variable");
    expect(at("FILTER(?a &|& ?b)")).toBe("and_or");
    expect(at("?a rdfs:label ?b |; a 種類:組織")).toBe("semicolon");
    expect(at("# メ|モ")).toBe("comment");
    expect(at("WHERE A = :名|前")).toBe("parameter");
    expect(at("|")).toBe(null);
  });

  it("エラーの文: 実際に出る文から、書き間違いの場所と、直し方の項目へ", () => {
    const of = (code: string): [string, string | null] => {
      try { run(code); } catch (e) {
        const m = (e as Error).message;
        return [/「(.+?)」）/.exec(m)?.[1] ?? "", entryOfError(book, m)?.id ?? null];
      }
      throw new Error(`エラーにならない: ${code}`);
    };
    const T = "WHERE { ?a a ?b ; 属性:LENGTH_M ?l }";
    expect(of(`SELECT ?a, ?b ${T}`)).toEqual([",", "select"]);
    expect(of(`SELECT COUNT(*) ${T}`)).toEqual(["COUNT", "select"]);
    expect(of(`SELECT (COUNT(*) AS 件数) ${T}`)).toEqual(["件数", "variable"]);
    expect(of("SELECT ?a WHERE { ?a 属性:LENGTH_M ?l FILTER ?l > 3 }")).toEqual(["FILTER", "filter"]);
    expect(of("SELECT ?a WHERE { ?a 属性:LENGTH_M ?l . ?l > 3 }")).toEqual([">", "filter"]);
    expect(of(`SELECT ?a ${T} ORDER BY ?l DESC`)).toEqual(["DESC", "order_by"]);
    expect(of("SELECT ?a WHERE { ?a 属性:LENGTH_M ?l FILTER(?l > 3 AND ?l < 9) }")).toEqual(["AND", "sql_words"]);
    expect(of("SELECT ?a WHERE { ?a 属性:LENGTH_M ?l FILTER(?l <> 3) }")).toEqual(["<>", "and_or"]);
    expect(of("SELECT ?a WHERE { ?a rdfs:label ?l FILTER(?l LIKE '%丸') }")).toEqual(["LIKE", "sql_like"]);
    expect(of("SELECT ?a WHERE { ?a a 種類:組織\n ?a rdfs:label ?b }")).toEqual(["?a", "semicolon"]);
    expect(of("SELECT ?a WHERE { ?a a 種類:組織 ;\n ?a rdfs:label ?b }")).toEqual(["?a", "semicolon"]);
    expect(of("SELECT ?a WHERE { ?a a 種類:組織")).toEqual(["{", "err_bracket"]);
    expect(of("SELECT ?a WHERE { ?a a ?l FILTER(?l > 3 }")).toEqual(["(", "err_bracket"]);
    expect(of(`SELECT ?a ${T} }`)).toEqual(["}", "err_bracket"]);
    expect(of("SELECT ?a WHERE { ?a rdfs:label \"丸 }")).toEqual(["\"", "err_bracket"]);
    expect(of(`SELECT ?a ${T};`)).toEqual([";", "err_syntax"]);
    expect(of("SELECT ?a WHERE { ?a a 船:X }")).toEqual(["船:X", "err_prefix"]);
    expect(of("SELECT ?a WHERE { ?a 属性:ACTIVITY 停泊 }")).toEqual(["停泊", "err_syntax"]);
    expect(of("SELECT ?a WHERE { ?a 属性:ACTIVITY :活動 }")).toEqual([":活動", "parameter"]);
    expect(of("SELECT ?a　WHERE { ?a a ?b }")).toEqual(["全角の空白", "err_syntax"]);
    expect(of("SELECT ?a WHERE { ?a a ?b BIND(1 AS ?b) }")).toEqual(["?b", "bind"]);
    expect(of(`SELECT TOP 5 ?a ${T}`)).toEqual(["TOP", "limit"]);
    expect(of("SELECT ?a WHERE { ?a a ?b FILTER(IN_AOI(?b, 1)) }")).toEqual(["IN_AOI", "err_function"]);
    expect(of("SELECT ?a WHERE { ?a a ?b FILTER(xsd:nai(?b)) }")[1]).toBe("err_function");
    expect(of("SELECT ?b (COUNT(*) AS ?n) ?l WHERE { ?a a ?b ; 属性:LENGTH_M ?l } GROUP BY ?b")[1]).toBe("err_group");
    expect(of(`-- メモ\nSELECT ?a ${T}`)[1]).toBe("comment");
    expect(of("INSERT DATA { }")[1]).toBe("err_readonly");
    expect(of(`SELECT ?a WHERE { SERVICE <http://example.com/> { ?a a ?b } }`)[1]).toBe("err_service");
    expect(of("FROM TBL_X")[1]).toBe("first");
    expect(of("")[1]).toBe("first");
    expect(entryOfError(book, "CONSTRUCT・DESCRIBE はパネルに表示不可（SELECT で問う）")?.id).toBe("err_panel");
    expect(entryOfError(book, "TBL_X: 件数が上限（100,000 件）を超えたため取得を中止。条件で絞るか、古い行を整理")?.id).toBe("err_limit");
    expect(entryOfError(book, "通信に失敗")).toBe(null);
  });
});

describe("書き間違いの見分け", () => {
  it("正しい例の文を、終わりだけ壊しても、途中の正しい書き方を誤りと言わない", async () => {
    const { troubleOf } = await import("../../src/sparql/trouble");
    for (const [key, e] of all) {
      const t = troubleOf(`${e.code}\nLIMIT x`);
      expect(t && [t.word, t.at], key).toEqual(["LIMIT", e.code.length + 1]);
    }
  });
});
