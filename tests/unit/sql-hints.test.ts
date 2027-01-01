// SQL の入力の候補: 句ごとに出るもの・この SQL の中で作った名前（WITH・別名・AS の列・:名前）・つなぐ列・値（src/ui/sql/hints/complete.ts・outline.ts）
import { describe, expect, it } from "vitest";
import type { Column } from "../../src/sql/engine";
import { type Book, complete } from "../../src/ui/sql/hints/complete";
import { columnsOfSql } from "../../src/ui/sql/hints/outline";

const col = (name: string, alias = "", more: Partial<Column> = {}): Column => ({ name, type: "TEXT", alias, ...more });
const tables = [
  { name: "TBL_OBSERVATION", title: "観測記録", columns: [col("OBS_ID", "識別符号"), col("KIND", "種別"), col("QUANTITY", "数量", { type: "INTEGER" }), col("IMAGE_TIME", "撮像日時", { date: true }), col("AREA_ID", "地域"), col("SHAPE")] },
  { name: "TBL_OBSERVATION_AREA", title: "不可範囲", columns: [col("AREA_ID", "地域"), col("REASON", "理由")] },
  { name: "TBL_NAMED_AREA", title: "地名", columns: [col("NAMED_AREA_ID", "識別符号"), col("NAME", "地名")] },
];
const book: Book = {
  tables,
  join: (a, b) => (a === "TBL_OBSERVATION" && b === "TBL_NAMED_AREA" ? ["AREA_ID", "NAMED_AREA_ID"] : a === "TBL_NAMED_AREA" && b === "TBL_OBSERVATION" ? ["NAMED_AREA_ID", "AREA_ID"] : null),
  values: (t, c) => (t === "TBL_OBSERVATION" && c === "KIND" ? ["船舶 > タンカー", "船舶 > 貨物船", "航空機"] : []),
};
/** | の所の候補。 */
const at = (marked: string, more: Partial<Book> = {}) => {
  const caret = marked.indexOf("|");
  return complete(marked.replace("|", ""), caret, { ...book, ...more });
};
const texts = (marked: string, more?: Partial<Book>) => at(marked, more).items.map((x) => x.text);
const item = (marked: string, text: string, more?: Partial<Book>) => at(marked, more).items.find((x) => x.text === text);

describe("句ごとの候補", () => {
  it("文のはじめ・FROM のあと・表のあと・条件のあと", () => {
    expect(texts("|")).toEqual(["SELECT", "WITH"]);
    expect(texts("SELECT * FROM |")).toEqual(tables.map((t) => t.name));
    expect(texts("SELECT * FROM TBL_OBSERVATION |").slice(0, 3)).toEqual(["WHERE", "GROUP BY", "ORDER BY"]);
    expect(texts("SELECT * FROM TBL_OBSERVATION WHERE KIND |").slice(0, 3)).toEqual(["IS NULL", "IS NOT NULL", "LIKE"]);
    expect(texts("SELECT * FROM TBL_OBSERVATION WHERE KIND = 'a' |").slice(0, 2)).toEqual(["AND", "GROUP BY"]);
    expect(texts("SELECT CASE WHEN KIND = 'a' | FROM TBL_OBSERVATION")[0]).toBe("THEN");
    expect(texts("SELECT CASE WHEN KIND = 'a' THEN 1 | FROM TBL_OBSERVATION").slice(0, 3)).toEqual(["WHEN", "ELSE", "END"]);
    expect(texts("SELECT COUNT(*) | FROM TBL_OBSERVATION")[0]).toBe("AS");
    expect(texts("SELECT * FROM TBL_OBSERVATION GROUP |")).toEqual(["BY"]);
  });

  it("あとの行の FROM の表から、列を日本語名つきで。日本語名でも探せる", () => {
    expect(item("SELECT | FROM TBL_OBSERVATION", "KIND")).toMatchObject({ kind: "column", note: "種別" });
    expect(texts("SELECT 撮像| FROM TBL_OBSERVATION")).toEqual(["IMAGE_TIME"]);
    expect(texts("SELECT * FROM 地名|")).toEqual(["TBL_NAMED_AREA"]);
    expect(texts("SELECT COUNT(| FROM TBL_OBSERVATION").slice(0, 3)).toEqual(["*", "DISTINCT", "OBS_ID"]); // 閉じていない括弧
  });

  it("コメント・名前を付ける所・数のあとには出さない", () => {
    for (const x of ["SELECT KIND -- FR|", "/* FR|", "SELECT COUNT(*) AS |", "SELECT 1|", "SELECT \"KI|", "SELECT KIND FROM TBL_OBSERVATION LIMIT 10|"]) expect(texts(x), x).toEqual([]);
  });

  it("打ち終えた名前は、Enter で改行のまま（似た名前の表に替えない）", () => {
    expect(at("SELECT * FROM TBL_OBSERVATION|")).toMatchObject({ whole: true, items: [{ text: "TBL_OBSERVATION_AREA" }] });
    expect(at("SELECT * FROM TBL_OBS|").whole).toBe(false);
    expect(at("SELECT * FROM TBL_OBSERVATION o|").whole).toBe(true); // 別名を付けている
    expect(at("SELECT COUNT(*) AS 件数, 1 AS 件数の割合 FROM TBL_OBSERVATION ORDER BY 件数|").whole).toBe(true);
  });

  it("GROUP BY は、集計していない列をまとめて", () => {
    expect(texts("SELECT KIND, AREA_ID AS 地域, COUNT(*) AS 件数 FROM TBL_OBSERVATION GROUP BY |").slice(0, 3)).toEqual(["KIND, 地域", "1, 2", "地域"]);
  });
});

describe("この SQL の中で作った名前", () => {
  const WITH = "WITH 月別 AS (\n  SELECT STRFTIME('%Y-%m', IMAGE_TIME) AS 月, KIND, COUNT(*) AS 件数\n  FROM TBL_OBSERVATION GROUP BY 1, 2\n)\n";

  it("WITH の名前を表として、その列（計算した列は式）を候補に", () => {
    expect(at(`${WITH}SELECT * FROM |`).items[0]).toMatchObject({ text: "月別", kind: "local", about: "WITH 月別（月、KIND、件数）" });
    expect(texts(`${WITH}SELECT | FROM 月別`).slice(0, 3)).toEqual(["月", "KIND", "件数"]);
    expect(item(`${WITH}SELECT | FROM 月別`, "件数")).toMatchObject({ kind: "local", note: "= COUNT(*)", about: "件数 = COUNT(*)（月別）" });
    expect(item(`${WITH}SELECT | FROM 月別`, "KIND")).toMatchObject({ kind: "column", note: "種別", about: "種別・TBL_OBSERVATION の KIND" });
    expect(texts(`${WITH}SELECT |`).slice(0, 3)).toEqual(["月", "KIND", "件数"]); // FROM をまだ書いていない
  });

  it("WITH の中で変えた名前から、もとの表の列の値まで", () => {
    const sql = "WITH r AS (SELECT o.KIND AS 種類, o.* FROM TBL_OBSERVATION o) SELECT * FROM (SELECT 種類 AS x FROM r) AS q WHERE q.x = ";
    expect(texts(`${sql}'船|`)).toEqual(["'船舶 > タンカー'", "'船舶 > 貨物船'"]);
    expect(texts(`${sql}|`).slice(0, 3)).toEqual(["'船舶 > タンカー'", "'船舶 > 貨物船'", "'航空機'"]);
  });

  it("* と 別名.*・WITH 名前(列, …)・UNION・再帰", () => {
    expect(texts("WITH a AS (SELECT * FROM TBL_NAMED_AREA) SELECT | FROM a").slice(0, 2)).toEqual(["NAMED_AREA_ID", "NAME"]);
    expect(texts("WITH a(番号, 名) AS (SELECT * FROM TBL_NAMED_AREA) SELECT | FROM a").slice(0, 2)).toEqual(["番号", "名"]);
    expect(texts("WITH RECURSIVE 日(d) AS (SELECT DATE(NOW()) UNION ALL SELECT | FROM 日)")[0]).toBe("d");
    expect(texts("WITH RECURSIVE 日(d) AS (SELECT DATE(NOW()) UNION ALL SELECT d FROM |)")[0]).toBe("日");
    expect(texts("WITH 日 AS (SELECT KIND FROM |)")).not.toContain("日"); // 1 つ目の SELECT では、自分を使えない
    expect(texts("SELECT KIND AS 種類 FROM TBL_OBSERVATION UNION ALL SELECT NAME FROM TBL_NAMED_AREA ORDER BY |")[0]).toBe("種類");
  });

  it("表の別名（2 つ以上のとき）と、別名. のあとの列", () => {
    const two = "FROM TBL_OBSERVATION o JOIN TBL_NAMED_AREA AS n ON n.NAMED_AREA_ID = o.AREA_ID";
    expect(item(`SELECT | ${two}`, "n.")).toMatchObject({ kind: "local", note: "TBL_NAMED_AREA 地名" });
    expect(texts(`SELECT | ${two}`)).toContain("o.KIND");
    expect(texts(`SELECT n| ${two}`)[0]).toBe("n.");
    expect(texts(`SELECT n.| ${two}`)).toEqual(["NAMED_AREA_ID", "NAME"]);
    expect(texts("SELECT t.| FROM (SELECT KIND, MAX(IMAGE_TIME) AS 最新 FROM TBL_OBSERVATION) AS t")).toEqual(["KIND", "最新"]);
    expect(texts("SELECT j.| FROM TBL_OBSERVATION, JSON_EACH(KIND) AS j").slice(0, 2)).toEqual(["key", "value"]);
    // 内側の SELECT から、外側の表の列も
    expect(texts("SELECT * FROM TBL_NAMED_AREA n WHERE EXISTS (SELECT 1 FROM TBL_OBSERVATION WHERE AREA_ID = n.|)")).toEqual(["NAMED_AREA_ID", "NAME"]);
  });

  it("AS の列は ORDER BY・GROUP BY・HAVING・WHERE で（集計した値は ORDER BY・HAVING だけ）", () => {
    const head = "SELECT UPPER(KIND) AS 大, COUNT(*) 件数 FROM TBL_OBSERVATION";
    expect(texts(`${head} ORDER BY |`).slice(0, 2)).toEqual(["大", "件数"]);
    expect(texts(`${head} GROUP BY 1 HAVING 件|`)).toEqual(["件数"]);
    expect(texts(`${head} WHERE |`)).toContain("大");
    expect(texts(`${head} WHERE |`)).not.toContain("件数");
    expect(texts("SELECT COUNT(*) AS 件数, | FROM TBL_OBSERVATION")).not.toContain("件数"); // 同じ並びの中では使えない
    expect(texts("SELECT COUNT(*) AS \"件数 (隻)\" FROM TBL_OBSERVATION ORDER BY |")[0]).toBe("\"件数 (隻)\"");
  });

  it(":名前 は、ほかの所に書いたものと決まっているもの", () => {
    const sql = "SELECT * FROM TBL_OBSERVATION WHERE (:種別 = '' OR KIND = :|) AND QUANTITY > :数";
    expect(texts(sql)).toEqual([":種別", ":数"]);
    expect(at(sql, { params: [{ name: "種別", note: "船舶" }, { name: "地域", note: "" }] }).items.map((x) => [x.text, x.note])).toEqual([[":種別", "船舶"], [":地域", "変数"], [":数", "変数"]]);
    expect(at("SELECT :種| FROM TBL_OBSERVATION WHERE KIND = :種別")).toMatchObject({ start: 7, end: 9, items: [{ text: ":種別" }] });
    expect(texts("SELECT * FROM TBL_OBSERVATION WHERE QUANTITY > |", { params: [{ name: "数", note: "3" }] })).toContain(":数");
  });

  it("集計の関数は、WHERE・GROUP BY には出さない", () => {
    expect(texts("SELECT COU| FROM TBL_OBSERVATION")[0]).toBe("COUNT(");
    expect(texts("SELECT KIND FROM TBL_OBSERVATION GROUP BY 1 HAVING COU|")[0]).toBe("COUNT(");
    for (const x of ["WHERE COU|", "GROUP BY COU|", "WHERE KIND = 'a' AND SUM|"]) expect(texts(`SELECT KIND FROM TBL_OBSERVATION ${x}`).filter((t) => /^(COUNT|SUM)\(/.test(t)), x).toEqual([]);
    expect(texts("SELECT KIND FROM TBL_OBSERVATION WHERE QUANTITY > MA|")).toContain("MAX("); // MAX(a, b)
    expect(texts("SELECT KIND FROM TBL_OBSERVATION WHERE QUANTITY > (SELECT AV| FROM TBL_OBSERVATION)")).toContain("AVG(");
  });

  it("WINDOW の名前・指標(名前)", () => {
    expect(texts("SELECT RANK() OVER | FROM TBL_OBSERVATION WINDOW w AS (ORDER BY QUANTITY)")).toEqual(["w", "("]);
    expect(texts("SELECT 指| FROM TBL_OBSERVATION", { metrics: [{ name: "停泊率", note: "%" }] })).toEqual(["指標(停泊率)"]);
  });
});

describe("表をつなぐ・値", () => {
  it("JOIN のあとは ON まで、ON のあとは条件（WITH の表とも）", () => {
    expect(at("SELECT * FROM TBL_OBSERVATION o JOIN |").items[0]).toMatchObject({ kind: "join", text: "TBL_NAMED_AREA AS n ON n.NAMED_AREA_ID = o.AREA_ID" });
    expect(texts("SELECT * FROM TBL_OBSERVATION n JOIN 地|")[0]).toBe("TBL_NAMED_AREA AS n2 ON n2.NAMED_AREA_ID = n.AREA_ID");
    expect(texts("SELECT * FROM TBL_OBSERVATION o JOIN TBL_NAMED_AREA n ON |")[0]).toBe("n.NAMED_AREA_ID = o.AREA_ID");
    expect(texts("WITH 数 AS (SELECT AREA_ID AS 地域, COUNT(*) AS n FROM TBL_OBSERVATION GROUP BY 1) SELECT * FROM 数 JOIN |")).toContain("TBL_NAMED_AREA AS n ON n.NAMED_AREA_ID = 数.地域");
    expect(texts("WITH a AS (SELECT AREA_ID, COUNT(*) AS n FROM TBL_OBSERVATION GROUP BY 1) SELECT * FROM TBL_OBSERVATION_AREA x JOIN |")[0]).toBe("a ON a.AREA_ID = x.AREA_ID");
  });

  it("値は ' の中と、その前から。' の閉じまで入れ替える", () => {
    expect(at("SELECT * FROM TBL_OBSERVATION WHERE KIND = '航|'")).toMatchObject({ start: 43, end: 46, items: [{ text: "'航空機'", kind: "value" }] });
    expect(texts("SELECT * FROM TBL_OBSERVATION WHERE KIND NOT IN ('航空機', '貨|")).toEqual(["'船舶 > 貨物船'"]);
    expect(texts("SELECT * FROM TBL_OBSERVATION WHERE KIND LIKE 'タンカ|")).toEqual(["'船舶 > タンカー'"]);
    expect(texts("SELECT CASE WHEN o.KIND = '航| FROM TBL_OBSERVATION o")).toEqual(["'航空機'"]);
    expect(texts("SELECT * FROM TBL_OBSERVATION WHERE OBS_ID = '|")).toEqual([]);
  });

  it("日時の列には、よく使う期間", () => {
    expect(at("SELECT * FROM TBL_OBSERVATION WHERE IMAGE_TIME >= |").items[0]).toMatchObject({ text: "DATE(NOW(), '-7 days')", note: "直近 7 日" });
    expect(texts("SELECT * FROM TBL_OBSERVATION WHERE IMAGE_TIME >= 今|")).toEqual(["DATE(NOW(), 'start of month')", "DATE(NOW())", "DATE(NOW(), 'start of year')"]);
    expect(texts("SELECT * FROM TBL_OBSERVATION WHERE IMAGE_TIME >= QU|")).toContain("QUANTITY");
  });
});

describe("式だけの欄・データの列", () => {
  it("前後に足した文で読み、句は出さない", () => {
    const around = ["SELECT ", " FROM TBL_OBSERVATION"] as const;
    expect(at("SUM(QUAN|", { around })).toMatchObject({ start: 4, end: 8, items: [{ text: "QUANTITY" }] });
    expect(texts("SUM(QUANTITY) |", { around })).toEqual(["FILTER (WHERE", "OVER ("]);
    expect(texts("KIND = 'a' |", { around: ["SELECT * FROM TBL_OBSERVATION WHERE ", ""] })).toEqual(["AND", "OR"]);
    expect(texts("(SELECT COUNT(*) |", { around })).toContain("FROM"); // 副問い合わせの中は、いつもどおり
  });

  it("実行しないで、SQL の結果の列", () => {
    expect(columnsOfSql("SELECT o.*, n.NAME AS 地名, COUNT(*) AS 件数 FROM TBL_OBSERVATION o JOIN TBL_NAMED_AREA n USING (AREA_ID)", tables).map((c) => c.name)).toEqual(["OBS_ID", "KIND", "QUANTITY", "IMAGE_TIME", "AREA_ID", "SHAPE", "地名", "件数"]);
  });
});

it("どんな書きかけでも止まらない（途中のどこでも）", () => {
  const sql = "WITH a(x) AS (SELECT KIND FROM (TBL_OBSERVATION o JOIN TBL_NAMED_AREA n ON o.AREA_ID = n.NAMED_AREA_ID)) SELECT \"x\", CASE WHEN x = 'a''b' THEN 1 END, SUM(1) OVER (PARTITION BY x ORDER BY 1 ROWS BETWEEN 1 PRECEDING AND CURRENT ROW) FROM a WHERE x IN (SELECT KIND FROM a) /* c */ UNION SELECT 1, 2, 3 -- d\n";
  for (let i = 0; i <= sql.length; i++) {
    complete(sql.slice(0, i), i, book);
    complete(sql, i, book);
    complete(sql.slice(i), 0, book);
    complete(sql.slice(i), 1, book);
  }
});
