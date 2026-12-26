// SQL リファレンス: エラーの直し方（エラーの文から引く決まりは errors.ts）
import type { Item } from "./types";

const OBS = "FROM TBL_OBSERVATION";

export const ERROR: Item[] = [
  // ---- エラーの文 ----
  {
    id: "err_syntax", group: "エラーの文から", name: "near \"…\": syntax error", words: "構文エラー 書き方の間違い 文法",
    short: "\" \" の中の語か、その直前の書き間違い",
    body: [
      "出ている語そのものより、**1 つ前**を先に見る。多いのは次の 5 つ。",
    ],
    args: [
      ["余分な「,」", "SELECT の最後の列のあとに「,」が残っている"],
      ["足りない「,」", "列と列の間、関数の値の間"],
      ["句の順", "WHERE → GROUP BY → HAVING → ORDER BY → LIMIT"],
      ["予約語の列名", "ORDER・GROUP などを列の名前に使うときは \" で囲む"],
      ["ほかの製品の書き方", "DATE '2026-12-26'・FETCH FIRST・TOP・(+)"],
    ],
    see: ["first", "values_text", "ora_date", "ora_rownum"],
  },
  {
    id: "err_incomplete", group: "エラーの文から", name: "incomplete input", words: "途中で終わる 括弧 閉じていない",
    short: "文が途中で終わっている。多くは「)」の閉じ忘れ",
    body: ["「(」と「)」の数、CASE に対する END があるかを確かめる。"],
    see: ["case", "err_syntax"],
  },
  {
    id: "err_token", group: "エラーの文から", name: "unrecognized token", words: "全角 引用符 閉じ忘れ 記号",
    short: "全角の空白・記号か、' の閉じ忘れ",
    body: ["全角の空白、全角の引用符（’ ”）、全角の「，」「（」は使えない。半角に直す。", "文字の中に ' を入れるときは '' と 2 つ書く。"],
    see: ["values_text"],
  },
  {
    id: "err_table", group: "エラーの文から", name: "該当する表なし", words: "no such table 表がない 名前",
    short: "表の名前の間違いか、読み込んでいない表",
    body: [
      "左の表の一覧から名前を押して入れると確か。",
      "ダッシュボードのデータの名前は、そのダッシュボードのパネルの中だけで使える。「SQL・地図」の画面では使えない。",
      "DUAL は要らない。連番を作る GENERATE_SERIES はなく、WITH RECURSIVE で作る。",
    ],
    see: ["tables", "board_data", "ora_dual", "recursive"],
  },
  {
    id: "err_column", group: "エラーの文から", name: "該当する列なし", words: "no such column 列がない 名前",
    short: "列の名前の間違いか、文字を ' で囲んでいない",
    body: [
      "文字は ' で囲む。`WHERE ACTIVITY = 停泊` や `= \"停泊\"` は、停泊という列を探してしまう。",
      "WITH や FROM の括弧の中で選んでいない列は、外では使えない。中の SELECT に足す。",
      "SYSDATE・ROWNUM は Oracle の書き方。NOW()・LIMIT に読み替える。",
    ],
    examples: [{ title: "正しい書き方", code: `SELECT COUNT(*) AS 件数\n${OBS}\nWHERE ACTIVITY = '停泊'`, part: "ACTIVITY = '停泊'" }],
    see: ["values_text", "tables", "ora_sysdate"],
  },
  {
    id: "err_function", group: "エラーの文から", name: "no such function", words: "関数がない 使えない関数",
    short: "このページにない関数。多くは Oracle の関数",
    body: ["名前の打ち間違いがなければ、「Oracle からの読み替え」に代わりの書き方がある。"],
    see: ["ora_nvl", "ora_to_char_date", "ora_regexp", "ora_sde"],
  },
  {
    id: "err_args", group: "エラーの文から", name: "wrong number of arguments to function", words: "引数の数 値の数",
    short: "関数に渡す値の数が合わない",
    body: ["関数の項目の「書き方」と比べる。Oracle にはある 3 つ目・4 つ目の値が使えない関数もある（INSTR など）。", "`COUNT(DISTINCT 列, 列)` は書けない。`COUNT(DISTINCT 列 || '/' || 列)` とつなぐ。"],
    see: ["instr", "count"],
  },
  {
    id: "err_ambiguous", group: "エラーの文から", name: "ambiguous column name", words: "あいまい 同じ列名 どちらの表",
    short: "同じ名前の列が 2 つの表にある",
    body: ["結合したときは、`o.IMAGE_ID` のように表の別名を付けて書く。"],
    examples: [{ code: "SELECT o.IMAGE_ID, r.RATING\nFROM TBL_OBSERVATION AS o\nJOIN TBL_IMAGE_REVIEW AS r ON r.IMAGE_ID = o.IMAGE_ID\nLIMIT 2" }],
    see: ["join", "as"],
  },
  {
    id: "err_aggregate", group: "エラーの文から", name: "misuse of aggregate・misuse of window function", words: "集計 WHERE の中 COUNT",
    short: "WHERE の中に集計や窓関数を書いている",
    body: ["集計した値で絞るときは HAVING。窓関数の値で絞るときは、WITH で一度まとめてから外の WHERE で絞る。", "集計の中に集計は書けない（`SUM(COUNT(*))`）。WITH で段に分ける。"],
    examples: [{ code: `SELECT KIND, COUNT(*) AS 件数\n${OBS}\nGROUP BY KIND\nHAVING COUNT(*) >= 2` }],
    see: ["having", "with", "howto_latest"],
  },
  {
    id: "err_having", group: "エラーの文から", name: "HAVING clause on a non-aggregate query", words: "GROUP BY がない",
    short: "GROUP BY なしで HAVING を使っている",
    body: ["まとめない行を絞るなら WHERE、まとめた後を絞るなら GROUP BY を足す。"],
    see: ["having", "where", "group_by"],
  },
  {
    id: "err_union", group: "エラーの文から", name: "UNION の列の数が合わない", words: "do not have the same number of result columns",
    short: "上と下の SELECT の列の数をそろえる",
    body: ["足りない列は NULL か '' で埋める。`SELECT KIND, NULL FROM …`"],
    see: ["union"],
  },
  {
    id: "err_order", group: "エラーの文から", name: "ORDER BY term out of range", words: "番号 列の数",
    short: "ORDER BY・GROUP BY の番号が、SELECT の列の数を超えている",
    see: ["order_by", "group_by"],
  },
  {
    id: "err_subselect", group: "エラーの文から", name: "row value misused・sub-select returns … columns", words: "副問い合わせ 列の数",
    short: "= や IN の中の SELECT に、列を 2 つ以上書いている",
    body: ["中の SELECT は 1 列にする。"],
    see: ["subquery", "in"],
  },
  {
    id: "err_value", group: "エラーの文から", name: "値が未入力: :名前", words: "パラメーター バインド",
    short: ":名前 の値の欄が空",
    body: ["入力欄の下の欄に値を入れる。空のときに「すべて」にするなら、ダッシュボードでの書き方 `(:名前 = '' OR 列 = :名前)` を使う。"],
    see: ["parameter", "board_parameter"],
  },
  {
    id: "err_one", group: "エラーの文から", name: "一度に実行可能な文は 1 つ", words: "セミコロン 複数の文 ;",
    short: "「;」のあとに次の文がある",
    body: ["使わないほうの文を -- で無効にするか消す。段に分けたいだけなら WITH にまとめる。"],
    see: ["with", "comment"],
  },
  {
    id: "err_readonly", group: "エラーの文から", name: "読み取り（SELECT）以外の文は実行不可", words: "UPDATE INSERT 書き込み",
    short: "このページは読み取り専用",
    see: ["ora_write"],
  },
  {
    id: "err_limit", group: "エラーの文から", name: "件数が上限を超えたため取得を中止", words: "100,000 行 多すぎる 重い 遅い",
    short: "1 つの表から読む行が多すぎる。WHERE で絞る",
    body: [
      "期間を絞るのが最も効く。列をそのまま比べる条件（`IMAGE_TIME >= '2026-12-01'`）はサーバーへ送られ、読む行が減る。",
      "`YEAR(IMAGE_TIME) = 2026` のように列を関数で包んだ条件は、サーバーへ送れないことがある。「読み込み計画」で、すべての行を読む表とその理由を確かめる。",
      "どうしても要るときは、画面の右上の「表ごとの上限」を上げる。",
    ],
    see: ["where", "howto_30days", "board_period", "read_condition"],
  },
  {
    id: "err_json", group: "エラーの文から", name: "malformed JSON", words: "JSON の形",
    short: "JSON でない文字を JSON の関数に渡している",
    see: ["json_extract", "howto_split"],
  },
  // ---- 結果がおかしい ----
  {
    id: "err_minus", group: "結果が思ったとおりにならない", name: "日時の差が 0 になる", words: "引き算 日数 年の差",
    short: "日時は文字のため、引き算は年どうしの差になる",
    body: ["DAYS_BETWEEN・HOURS_BETWEEN を使う。引き算を見つけると、結果の上に「日数の差に直して実行」が出る。"],
    examples: [{ code: "SELECT '2026-12-26' - '2026-12-01' AS 引き算,\n       DAYS_BETWEEN('2026-12-01', '2026-12-26') AS 日数", part: "DAYS_BETWEEN(IMAGE_TIME, CREATED_AT)" }],
    see: ["days_between", "date_text"],
  },
  {
    id: "err_zero_rate", group: "結果が思ったとおりにならない", name: "割合が 0 や 100 になる", words: "割り算 整数 小数が出ない",
    short: "整数どうしの割り算で、小数点より下が消えている",
    body: ["先に `100.0` を掛ける。"],
    examples: [{ code: "SELECT 3 / 10 * 100 AS 間違い, 3 * 100.0 / 10 AS 正しい" }],
    see: ["divide", "howto_rate"],
  },
  {
    id: "err_double", group: "結果が思ったとおりにならない", name: "結合で件数・合計が増える", words: "倍になる 重複 JOIN 多い",
    short: "相手の表に、同じ値の行が 2 つ以上ある",
    body: ["数えるなら `COUNT(DISTINCT o.OBS_ID)`。合計するなら、相手を先に GROUP BY で 1 行にまとめてから結合する。あるかないかだけなら EXISTS を使う。"],
    see: ["join", "exists", "with"],
  },
  {
    id: "err_empty", group: "結果が思ったとおりにならない", name: "0 件になる", words: "出てこない 何も出ない 空 該当なし",
    short: "条件が厳しすぎるか、値の書き方が違う",
    args: [
      ["= NULL", "いつも合わない。IS NULL と書く"],
      ["NOT IN (SELECT …)", "中に NULL があると 0 件。NOT EXISTS に直す"],
      ["値の違い", "SELECT DISTINCT 列 で、実際に入っている値を見る。前後の空白・全角にも注意"],
      ["日付", "'2026/12/26' や '2026-1-5' では比べられない。'2026-01-05' と書く"],
      ["読み込み条件", "左の表の一覧に「条件」の印があれば、先に絞られている"],
    ],
    see: ["is_null", "howto_missing", "distinct", "date_text"],
  },
  {
    id: "err_sort", group: "結果が思ったとおりにならない", name: "10 が 9 より前に並ぶ", words: "並び順 文字の順 数の順",
    short: "数が文字として入っている。CAST で数に直して並べる",
    examples: [{ code: "WITH 表(値) AS (VALUES ('9'), ('10'), ('100'))\nSELECT 値\nFROM 表\nORDER BY CAST(値 AS REAL)", part: "ORDER BY CAST(値 AS REAL)" }],
    see: ["cast", "typeof", "order_by"],
  },
];
