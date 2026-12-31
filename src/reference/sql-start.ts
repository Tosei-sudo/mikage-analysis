// SQL リファレンス: はじめに
import type { Item } from "./types";

export const START: Item[] = [
  {
    id: "first", group: "基本", name: "SQL の基本の形", keys: ["SQL"], words: "入門 初めて 書き始め",
    short: "SELECT 列 FROM 表 WHERE 条件 の順に書く",
    form: "SELECT 列, …\nFROM 表\nWHERE 条件\nGROUP BY まとめる列\nHAVING まとめた後の条件\nORDER BY 並べる列\nLIMIT 行数",
    body: [
      "SELECT と FROM 以外は省略可。書く順は上のとおり。",
      "SELECT・select のような大文字と小文字は区別しない。改行と空白は、語の間ならどこに入れても可。",
      "実行は Ctrl+Enter。読み取り専用のため、どんな文を試しても表は変わらない。",
    ],
    examples: [{ code: "SELECT KIND, IMAGE_TIME\nFROM TBL_OBSERVATION\nWHERE ACTIVITY = '停泊'\nORDER BY IMAGE_TIME DESC\nLIMIT 3" }],
    see: ["select", "where", "group_by", "order_by", "values_text"],
  },
  {
    id: "values_text", group: "基本", name: "値と名前の書き方", words: "引用符 シングルクォート ダブルクォート 文字列 リテラル 日本語の列名",
    short: "文字は ' で囲み、数はそのまま、列の名前は囲まないか \" で囲む",
    args: [
      ["文字", "'停泊' のように ' で囲む。中の ' は '' と 2 つ書く"],
      ["数", "180、0.5、-3"],
      ["日時", "'2026-12-26 09:30:00' の形の文字。日付だけなら '2026-12-26'"],
      ["空の値", "NULL（囲まない）"],
      ["列・表の名前", "IMAGE_TIME、件数。空白や記号を含む名前は \"登録までの時間（h）\" のように \" で囲む"],
    ],
    examples: [{ code: "SELECT '停泊' AS 文字, 180 AS 数, '2026-12-26' AS 日付,\n       'It''s' AS 引用符, NULL AS \"空の値\"" }],
    notes: ["全角の ’ ” と全角の空白は使用不可。半角で書く。"],
    see: ["date_text", "is_null", "err_token"],
  },
  {
    id: "date_text", group: "基本", name: "日時の持ち方", words: "日付 時刻 日本時間 UTC タイムゾーン 時差 型",
    short: "日時は「2026-12-26 09:30:00」の形の文字",
    body: [
      "ページの中の日時は、すべて `YYYY-MM-DD HH:MM:SS` の文字。文字の順と時の順が同じため、`>=` や `ORDER BY` はそのまま使用可能。",
      "時刻は、MIKAGE の個人設定「時刻の表示」（日本時間か UTC）に合わせた値になる。",
      "差は引き算ではなく DAYS_BETWEEN・HOURS_BETWEEN・MINUTES_BETWEEN で求める。年・月・日だけ取り出すときは YEAR・MONTH・DAY か STRFTIME。",
    ],
    examples: [{ code: "SELECT KIND, IMAGE_TIME\nFROM TBL_OBSERVATION\nWHERE IMAGE_TIME >= '2026-12-01'\nORDER BY IMAGE_TIME", part: "IMAGE_TIME >= '2026-12-01'" }],
    notes: ["`IMAGE_TIME <= '2026-12-26'` は 12/26 の 0 時までになる。その日を含めるなら `IMAGE_TIME < '2026-12-27'` と書く。"],
    oracle: "DATE・TIMESTAMP 型。DATE '2026-12-26' と書く",
    see: ["days_between", "strftime", "now", "howto_between", "ora_date"],
  },
  {
    id: "parameter", group: "基本", name: ":名前（実行時に入力する値）", keys: [":"], words: "パラメーター バインド変数 変数 共通の条件 コロン",
    short: ":名前 と書いた箇所に、実行時の値を入れる",
    form: "WHERE 列 = :名前",
    body: ["「SQL・地図」の画面では、入力欄の下に値の欄が表示される。ダッシュボードでは、上の欄の「共通の条件」になる。", "値は文字として扱う。' で囲まない。"],
    examples: [{ code: "SELECT OBS_ID, KIND\nFROM TBL_OBSERVATION\nWHERE ACTIVITY = :活動", part: "ACTIVITY = :活動", values: { 活動: "航行" } }],
    see: ["board_parameter", "err_value"],
  },
  {
    id: "tables", group: "基本", name: "使用可能な表", words: "テーブル 一覧 列の名前 TBL VW ビュー RECORDS LINKS 作業データ",
    short: "画面の左の一覧にある表と、WITH で作る表",
    args: [
      ["設定ファイルの表", "TBL_ で始まる MIKAGE の表。▸ で列の一覧"],
      ["その他の表", "設定ファイルの analysisTables に書いた表とビュー"],
      ["このページの表", "RECORDS（ネットワーク図の点）、LINKS（線）、開いた作業データの表"],
      ["ダッシュボードのデータ", "ダッシュボードの中のみ。「データ…」で付けた名前"],
    ],
    body: ["表は、実行のときに必要な列と行だけを ArcGIS から読み込む。どの表を何行読み込むかは「読み込み計画」で確認する。"],
    notes: ["1 つの表から読み込む行数には上限がある（標準は 100,000 行）。超えると中止するため、WHERE で期間などを絞り込む。"],
    see: ["board_data", "err_table", "err_limit", "read_condition"],
  },
  {
    id: "read_condition", group: "基本", name: "読み込み条件と WHERE の違い", words: "サーバー側 絞り込み where句 ArcGIS",
    short: "読み込み条件は ArcGIS（Oracle）の書き方、WHERE はこのリファレンスの書き方",
    body: [
      "左の表の一覧の「読み込み条件」は、ArcGIS へそのまま送る条件。`CREATED_DATE >= DATE '2026-11-01'` のように Oracle の書き方で書く。",
      "SQL の WHERE は、送信可能な条件を自動でサーバーの書き方に変換して送る。通常は WHERE だけで十分。",
    ],
    see: ["where", "tables", "ora_date"],
  },
  {
    id: "sample", group: "見本のデータ", name: "例で使う見本の表", words: "サンプル 見本",
    short: "このリファレンスの例の結果は、小さな見本の表で計算したもの",
    body: ["例の文は実際の表でもそのまま実行可能。結果は実際のデータに応じて変わる。見本の表の内容は次のとおり。"],
    examples: [
      { title: "TBL_OBSERVATION（観測記録）", code: "SELECT OBS_ID, IMAGE_ID, KIND, ACTIVITY, QUANTITY, LENGTH_M\nFROM TBL_OBSERVATION" },
      { title: "日時・記録者・備考", code: "SELECT OBS_ID, IMAGE_TIME, CREATED_AT, OBSERVER, NOTE\nFROM TBL_OBSERVATION" },
      { title: "TBL_IMAGE_REVIEW（画像の評価）", code: "SELECT IMAGE_ID, SATELLITE, RATING, VISIBLE_PCT\nFROM TBL_IMAGE_REVIEW" },
      { title: "TBL_NAMED_AREA（地名）", code: "SELECT NAMED_AREA_ID, NAME, KIND, PARENT_ID, PRIORITY\nFROM TBL_NAMED_AREA" },
      { title: "TBL_IMAGING_REQUEST（撮像依頼）", code: "SELECT REQ_ID, REQ_NAME, STATUS, SATELLITES, START_AT\nFROM TBL_IMAGING_REQUEST" },
    ],
  },
];
