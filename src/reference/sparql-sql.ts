// SPARQL リファレンス: SQL からの読み替え
import type { Item } from "./types";

export const SQLDIFF: Item[] = [
  {
    id: "sql_table", group: "表と結合", name: "FROM 表 → a 種類:…", words: "テーブル 対応表 読み替え 早見表",
    short: "表は 種類:、列は 属性:、結合は 関係: になる",
    args: [
      ["FROM TBL_ORGANIZATION", "?組織 a 種類:組織"],
      ["列 ORG_KIND", "?組織 属性:ORG_KIND ?区分"],
      ["WHERE ACTIVITY = '停泊'", "?記録 属性:ACTIVITY \"停泊\""],
      ["WHERE LENGTH_M >= 200", "属性:LENGTH_M ?長さ と FILTER(?長さ >= 200)"],
      ["JOIN … ON …", "?記録 関係:地域 ?地域"],
      ["LEFT JOIN", "OPTIONAL { … }"],
      ["COUNT(*) AS 件数", "(COUNT(*) AS ?件数)"],
      ["ORDER BY 件数 DESC", "ORDER BY DESC(?件数)"],
      ["IS NULL", "FILTER(!BOUND(?名前)) か FILTER NOT EXISTS"],
      ["CASE WHEN", "IF(条件, 値, 値)"],
      ["NVL・IFNULL", "COALESCE"],
      ["LIKE '%丸%'", "FILTER(CONTAINS(?名前, \"丸\"))"],
      ["-- コメント", "# コメント"],
      ["<>・AND・OR・NOT", "!=・&&・||・!"],
    ],
    see: ["sql_join", "sql_like", "first"],
  },
  {
    id: "sql_join", group: "表と結合", name: "JOIN → 関係:", words: "結合 つなぐ ON 外部キー 内部結合",
    short: "結合の条件は書かず、関係: で相手へ進む",
    body: ["SQL の `JOIN TBL_NAMED_AREA A ON A.OBJECTID = O.NAMED_AREA_OBJECTID` は、`?記録 関係:地域 ?地域` の 1 行になる。", "関係のない列どうしを結合するには、同じ `?名前` を 2 か所に書く。"],
    examples: [
      { title: "観測記録と地域の名前", code: "SELECT ?記録 ?地域名\nWHERE { ?記録 a 種類:観測記録 ; 関係:地域/rdfs:label ?地域名 }\nORDER BY ?記録\nLIMIT 3" },
      { title: "同じ画像の ID を持つ、異なる記録の組", code: "SELECT ?記録1 ?記録2 ?画像ID\nWHERE {\n  ?記録1 a 種類:観測記録 ; 属性:IMAGE_ID ?画像ID .\n  ?記録2 a 種類:観測記録 ; 属性:IMAGE_ID ?画像ID .\n  FILTER(STR(?記録1) < STR(?記録2))\n}\nORDER BY ?記録1 ?記録2" },
    ],
    see: ["relations", "optional", "sql_table"],
  },
  {
    id: "sql_like", group: "条件", name: "LIKE → CONTAINS・REGEX", keys: ["LIKE"], words: "あいまい検索 部分一致 ワイルドカード %",
    short: "% と _ はない。含む・始まる・終わるの関数で書く",
    args: [["LIKE '%丸%'", "CONTAINS(?名前, \"丸\")"], ["LIKE '第%'", "STRSTARTS(?名前, \"第\")"], ["LIKE '%隊'", "STRENDS(?名前, \"隊\")"], ["LIKE '第_船隊'", "REGEX(?名前, \"^第.船隊$\")"]],
    examples: [{ code: "SELECT ?名前\nWHERE {\n  ?組織 a 種類:組織 ; rdfs:label ?名前 .\n  FILTER(REGEX(?名前, \"^第.船隊$\"))\n}\nORDER BY ?名前", part: "FILTER(CONTAINS(?名前, \"丸\"))" }],
    see: ["contains", "regex"],
  },
  {
    id: "sql_words", group: "条件", name: "AND・OR・BETWEEN・CASE・IS NULL", keys: ["AND", "OR", "BETWEEN", "CASE", "IS", "NULL", "JOIN", "ON", "WHEN"], words: "使えない語 演算子 SQL の語",
    short: "SQL の語は使用不可。記号と関数で書く",
    args: [["AND・OR・NOT", "&&・||・!"], ["BETWEEN 100 AND 200", "?長さ >= 100 && ?長さ <= 200"], ["CASE WHEN … THEN … ELSE … END", "IF(条件, 値, 値)"], ["IS NULL・IS NOT NULL", "!BOUND(?名前)・BOUND(?名前)"], ["JOIN … ON", "関係: か、同じ ?名前"]],
    examples: [{ title: "長さ 100〜200 m", code: "SELECT ?記録 ?長さ\nWHERE {\n  ?記録 a 種類:観測記録 ; 属性:LENGTH_M ?長さ .\n  FILTER(?長さ >= 100 && ?長さ <= 200)\n}\nORDER BY ?長さ ?記録", part: "FILTER(?長さ >= 100 && ?長さ <= 200)" }],
    see: ["and_or", "if", "bound"],
  },
  {
    id: "sql_recursive", group: "その他", name: "WITH RECURSIVE → 関係:上位+", keys: ["WITH", "RECURSIVE"], words: "再帰 階層 CONNECT BY START WITH",
    short: "階層をたどる WITH RECURSIVE は、+ か * の 1 文字で記述可能",
    body: ["WITH に相当する書き方はない。途中の結果に名前を付けるときは、副問い合わせを `{ SELECT … }` で書く。"],
    examples: [{ title: "整備班より上のすべての組織", code: "SELECT ?名前\nWHERE { 組織:ORG-4 関係:上位+/rdfs:label ?名前 }\nORDER BY ?名前", part: "関係:上位+" }],
    see: ["path_plus", "subquery"],
  },
  {
    id: "sql_window", group: "その他", name: "OVER（順位・移動平均・累計）", keys: ["OVER", "ROW_NUMBER", "RANK", "LAG", "LEAD"], words: "ウィンドウ関数 前の行 順位 累計",
    short: "相当する書き方なし。SQL で書く",
    body: ["最新の 1 件のみなら SPARQL でも記述可能。順位・前の行との差・累計は、SPARQL の結果をダッシュボードのデータにして、SQL で計算する。"],
    see: ["howto_latest", "board", "which"],
  },
];
