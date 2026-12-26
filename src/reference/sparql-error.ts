// SPARQL リファレンス: エラーの直し方（エラーの文から引く決まりは errors.ts、書き間違いを見つけるのは src/sparql/trouble.ts）
import type { Item } from "./types";

export const ERROR: Item[] = [
  {
    id: "err_empty", group: "エラーは出ないが結果が違う", name: "結果が 0 件・列が空になる", words: "出ない 何も出ない 空 0 件 なぜ",
    short: "名前の打ち間違い・型の違い・空の列。SPARQL ではエラーにならない",
    body: ["行を 1 つずつ消して実行し、0 件になる行を見つけるのが早い。よくある原因は次のとおり。"],
    args: [
      ["種類:・関係:・属性: の打ち間違い", "`種類:船`・`属性:activity`。候補から選んで入れる"],
      ["変数の打ち間違い", "SELECT と WHERE で `?名前` が違うと、列が空になる"],
      ["日時の型", "\"2026-12-01\" ではなく \"2026-12-01T00:00:00\"^^xsd:dateTime"],
      ["数の型", "`\"100\"` ではなく 100。小数は FILTER で比べる"],
      ["値が空の列", "OPTIONAL の外に書くと、値のない記録ごと消える"],
      ["関係の向き", "左から右へ進む。逆なら `^関係:対象物`"],
      ["FROM・GRAPH", "書くと 0 件になる。消す"],
    ],
    see: ["date_filter", "optional", "kinds", "datatype"],
  },
  {
    id: "err_many", group: "エラーは出ないが結果が違う", name: "件数が多すぎる・同じ行が何度も出る", words: "重複 倍 増える 多い 2 倍",
    short: "道の数だけ行が増えている。DISTINCT か 種類: を足す",
    args: [
      ["2 つの方向へたどっている", "所属 3 × 拠点 2 = 6 行になる。`COUNT(DISTINCT ?対象物)` で数える"],
      ["紐付けの行も数えている", "`?組織 a 種類:組織` を足す"],
      ["撮像依頼も数えている", "`関係:地域` は撮像依頼からも出る。`?記録 a 種類:観測記録` を足す"],
    ],
    examples: [{ title: "種類を付けない場合と付けた場合", code: "SELECT ?書き方 (COUNT(*) AS ?件数)\nWHERE {\n  { ?組織 関係:所属 ?対象物 . BIND(\"種類なし\" AS ?書き方) }\n  UNION\n  { ?組織 a 種類:組織 ; 関係:所属 ?対象物 . BIND(\"種類あり\" AS ?書き方) }\n}\nGROUP BY ?書き方\nORDER BY ?書き方" }],
    see: ["count", "distinct", "org_links"],
  },
  {
    id: "err_syntax", group: "エラーの文から", name: "SPARQL の書き方に誤り", words: "構文エラー syntax 文法 読めない",
    short: "「N 行 M 文字目」のあたりの書き間違い",
    body: ["「 」の中の語と、その理由を見て直す。理由が出ないときは、示された所の**少し前**を確かめる。多いのは次の書き間違い。"],
    args: [
      ["計算に ( ) がない", "SELECT COUNT(*) → SELECT (COUNT(*) AS ?件数)"],
      ["「,」で区切っている", "SELECT ?a, ?b → SELECT ?a ?b"],
      ["FILTER に ( ) がない", "FILTER ?長さ > 100 → FILTER(?長さ > 100)"],
      ["並べる順", "ORDER BY ?件数 DESC → ORDER BY DESC(?件数)"],
      ["行の終わりの「.」", "次の行へ続けるなら「;」、終えるなら「.」"],
      ["囲みや頭の記号がない", "文字は \"停泊\"、変数は ?名前、種類は 種類:組織"],
      ["全角の記号", "全角の空白・（ ）・＝ は半角で書く"],
      ["終わりの「;」", "文の終わりには何も付けない"],
    ],
    see: ["first", "sql_table", "sql_words"],
  },
  {
    id: "err_bracket", group: "エラーの文から", name: "括弧・引用符の閉じ忘れ", words: "{ } ( ) 閉じていない 途中で終わる",
    short: "{ と }、( と )、\" と \" の数をそろえる",
    body: ["示された所は、閉じていない括弧の始まり。OPTIONAL・FILTER NOT EXISTS・副問い合わせの `}` を忘れやすい。"],
    see: ["err_syntax", "subquery"],
  },
  {
    id: "err_prefix", group: "エラーの文から", name: "知らない接頭辞", words: "Prefix not found : コロン 名前空間",
    short: "「:」の前の名前が、使えるものにない",
    body: ["使えるのは `種類:` `関係:` `属性:` `行:`、`地域:` `組織:` など種類の名前と、`rdf:` `rdfs:` `xsd:`。", "種類の名前には空白を入れない（`AI結果:`）。値に「:」が入るときは \" で囲む。"],
    see: ["prefix", "iri", "kinds"],
  },
  {
    id: "err_group", group: "エラーの文から", name: "GROUP BY にない変数", words: "unbound 集計 まとめる variable",
    short: "SELECT の ?名前 を GROUP BY に足すか、集計の関数で囲む",
    body: ["まとめた後は、1 つのまとまりに値がいくつもあるため、そのままでは出せない。GROUP BY に足すか、`(SAMPLE(?名前) AS ?対象物名)` のように書く。", "GROUP BY で計算した値は `GROUP BY (式 AS ?名前)` と名前を付け、SELECT には `?名前` を書く。"],
    see: ["group_by", "sample_fn"],
  },
  {
    id: "err_function", group: "エラーの文から", name: "知らない関数", words: "The custom function is not supported 関数がない 使えない",
    short: "SPARQL にない関数を使っている",
    body: ["接頭辞の付いた関数は `xsd:integer` などの型の変換だけ。MIKAGE の関数（DAYS_BETWEEN・IN_AOI など）は SQL で使う。"],
    see: ["casts", "which"],
  },
  {
    id: "err_readonly", group: "エラーの文から", name: "読み取り以外は実行不可", words: "INSERT DELETE UPDATE LOAD 書き込み 変更",
    short: "記録を変える文は実行しない。SELECT・ASK・CONSTRUCT・DESCRIBE だけ",
    body: ["記録の追加と修正は MIKAGE の画面か、ダッシュボードの入力の部品で行う。"],
    see: ["select", "ask", "construct"],
  },
  {
    id: "err_service", group: "エラーの文から", name: "SERVICE は使用不可", words: "外部 サーバー Wikidata",
    short: "外のサーバーへの問い合わせは断る",
    body: ["業務の問い合わせの中身を外へ送らないため、使えないようにしている。"],
    see: ["graph"],
  },
  {
    id: "err_panel", group: "エラーの文から", name: "CONSTRUCT・DESCRIBE はパネルに表示不可", words: "ダッシュボード パネル 図",
    short: "パネルの問いは SELECT で書く",
    body: ["ダッシュボードにつながりの図を出すときは、パネル「ネットワーク図」を使う。"],
    see: ["board", "howto_graph"],
  },
  {
    id: "err_limit", group: "エラーの文から", name: "件数が上限を超えた", words: "100,000 中止 多すぎる 読み込み",
    short: "1 つの表から読む行が上限を超えた。種類: を絞るか、読み込み条件を付ける",
    body: ["まず、いらない `属性:` や述語の変数（`?関係`）を消し、読む表を減らす。", "期間などで絞るには、「SQL」の表の一覧にある「読み込み条件」を使う。FILTER は読んだ後に効くため、上限の対策にはならない。"],
    see: ["reading"],
  },
];
