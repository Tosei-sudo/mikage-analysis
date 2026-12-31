// SQL リファレンス: やりたいことから引く書き方
import type { Item } from "./types";

const OBS = "FROM TBL_OBSERVATION";

export const HOWTO: Item[] = [
  // ---- 数える ----
  {
    id: "howto_count", group: "数える", name: "種別ごとの件数を数える", words: "集計 グループ 多い順 内訳",
    short: "GROUP BY でまとめて COUNT(*)",
    examples: [{ code: `SELECT KIND AS 種別, COUNT(*) AS 件数\n${OBS}\nGROUP BY KIND\nORDER BY 件数 DESC` }],
    see: ["group_by", "count", "path_head"],
  },
  {
    id: "howto_month", group: "数える", name: "月ごとの件数を数える", words: "月別 毎月 推移 日ごと 週ごと 年ごと 時系列",
    short: "STRFTIME('%Y-%m', 日時) でまとめる",
    body: ["日ごとは `DATE(IMAGE_TIME)`、週ごとは `STRFTIME('%G-W%V', IMAGE_TIME)`、年ごとは `YEAR(IMAGE_TIME)`。"],
    examples: [{ code: `SELECT STRFTIME('%Y-%m', IMAGE_TIME) AS 月, COUNT(*) AS 件数\n${OBS}\nGROUP BY 1\nORDER BY 1`, part: "STRFTIME('%Y-%m', IMAGE_TIME)" }],
    see: ["strftime", "howto_season", "howto_zero_days"],
  },
  {
    id: "howto_season", group: "数える", name: "1〜12 月で比較する（年をまたいで合計）", words: "季節 月別 毎年 同じ月",
    short: "MONTH(日時) でまとめる",
    examples: [{ code: `SELECT MONTH(IMAGE_TIME) AS 月, COUNT(*) AS 件数\n${OBS}\nGROUP BY 1\nORDER BY 1`, part: "MONTH(IMAGE_TIME)" }],
    see: ["year_month", "howto_month"],
  },
  {
    id: "howto_weekday", group: "数える", name: "曜日・時間帯で比較する", words: "何曜日 平日 週末 何時",
    short: "WEEKDAY(日時)・HOUR(日時) でまとめる",
    examples: [{ code: `SELECT WEEKDAY(IMAGE_TIME) AS 番号,\n       SUBSTR('月火水木金土日', WEEKDAY(IMAGE_TIME), 1) AS 曜日,\n       COUNT(*) AS 件数\n${OBS}\nGROUP BY 1, 2\nORDER BY 1`, part: "SUBSTR('月火水木金土日', WEEKDAY(IMAGE_TIME), 1)" }],
    see: ["year_month"],
  },
  {
    id: "howto_bins", group: "数える", name: "幅ごとに数える（分布）", words: "ヒストグラム 度数分布 階級 50 m ごと 刻み",
    short: "FLOOR(値 / 幅) * 幅 でまとめる",
    examples: [{ title: "長さを 50 m ごとに", code: `SELECT FLOOR(LENGTH_M / 50) * 50 AS 以上, COUNT(*) AS 件数\n${OBS}\nWHERE LENGTH_M IS NOT NULL\nGROUP BY 1\nORDER BY 1`, part: "FLOOR(LENGTH_M / 50) * 50" }],
    see: ["floor", "case"],
  },
  {
    id: "howto_pivot", group: "数える", name: "条件ごとの件数を横に並べる（クロス集計）", words: "ピボット 縦横 行と列 PIVOT",
    short: "COUNT(*) FILTER (WHERE …) を列の数だけ並べる",
    examples: [{ code: `SELECT KIND AS 種別,\n       COUNT(*) FILTER (WHERE ACTIVITY = '停泊') AS 停泊,\n       COUNT(*) FILTER (WHERE ACTIVITY = '航行') AS 航行\n${OBS}\nWHERE KIND LIKE '船舶%'\nGROUP BY KIND` }],
    notes: ["ダッシュボードでは、パネルの「クロス集計表」なら SQL を書かずに作成可能。"],
    see: ["filter", "case"],
  },
  {
    id: "howto_zero_days", group: "数える", name: "記録のない日も 0 件として表示する", words: "欠けた日 抜けた日 カレンダー 連続 日付を埋める",
    short: "日付の一覧を作成し、LEFT JOIN で結合する",
    examples: [{ code: `WITH RECURSIVE 暦(日) AS (\n  SELECT '2026-12-07'\n  UNION ALL\n  SELECT DATE(日, '+1 day') FROM 暦 WHERE 日 < '2026-12-10'\n)\nSELECT 暦.日, COUNT(o.OBS_ID) AS 件数\nFROM 暦\nLEFT JOIN TBL_OBSERVATION AS o ON DATE(o.IMAGE_TIME) = 暦.日\nGROUP BY 暦.日\nORDER BY 暦.日` }],
    notes: ["COUNT(*) だと、記録のない日も 1 になる。相手の表の列を数える。", "棒グラフと折れ線は、欠けた日・月を自動で補完する。グラフにするだけなら不要。"],
    see: ["recursive", "left_join", "howto_month"],
  },
  // ---- 割合・増減 ----
  {
    id: "howto_share", group: "割合と増減", name: "全体に占める割合（構成比）を求める", words: "比率 パーセント % 内訳 シェア",
    short: "COUNT(*) * 100.0 / SUM(COUNT(*)) OVER ()",
    examples: [{ code: `SELECT KIND AS 種別, COUNT(*) AS 件数,\n       ROUND(COUNT(*) * 100.0 / SUM(COUNT(*)) OVER (), 1) AS 割合\n${OBS}\nGROUP BY KIND\nORDER BY 件数 DESC`, part: "ROUND(COUNT(*) * 100.0 / SUM(COUNT(*)) OVER (), 1)" }],
    see: ["divide", "over", "howto_rate"],
  },
  {
    id: "howto_rate", group: "割合と増減", name: "条件に合う割合（率）を求める", words: "率 達成率 判読率 比率 パーセント",
    short: "条件に合う件数 * 100.0 / 全体の件数",
    examples: [{ title: "停泊の割合", code: `SELECT KIND,\n       ROUND(COUNT(*) FILTER (WHERE ACTIVITY = '停泊') * 100.0 / COUNT(*), 1) AS 停泊率\n${OBS}\nWHERE KIND LIKE '船舶%'\nGROUP BY KIND`, part: "ROUND(COUNT(*) FILTER (WHERE ACTIVITY = '停泊') * 100.0 / COUNT(*), 1)" }],
    notes: ["`100.0` を `100` と書くと整数の割り算になり、小数点以下が切り捨てられる。"],
    see: ["divide", "filter", "board_metric"],
  },
  {
    id: "howto_previous", group: "割合と増減", name: "前の月との差を求める", words: "前月比 前年比 増減 前回 変化 前日",
    short: "月ごとに数えてから LAG で前の行を引く",
    examples: [{ code: `WITH 月別 AS (\n  SELECT STRFTIME('%Y-%m', IMAGE_TIME) AS 月, COUNT(*) AS 件数\n  ${OBS}\n  GROUP BY 1\n)\nSELECT 月, 件数, 件数 - LAG(件数) OVER (ORDER BY 月) AS 前月との差\nFROM 月別\nORDER BY 月` }],
    see: ["lag", "with", "howto_two_periods"],
  },
  {
    id: "howto_two_periods", group: "割合と増減", name: "2 つの期間を比較する", words: "前期 今期 比較 期間比較 先月と今月",
    short: "期間ごとの条件を付けた集計を並べる",
    examples: [{ code: `SELECT KIND,\n       COUNT(*) FILTER (WHERE IMAGE_TIME >= '2026-11-01' AND IMAGE_TIME < '2026-12-01') AS \"11 月\",\n       COUNT(*) FILTER (WHERE IMAGE_TIME >= '2026-12-01' AND IMAGE_TIME < '2027-01-01') AS \"12 月\"\n${OBS}\nGROUP BY KIND` }],
    see: ["filter", "howto_previous"],
  },
  {
    id: "howto_running", group: "割合と増減", name: "累計を求める", words: "積み上げ 合計 これまで 累積",
    short: "SUM(…) OVER (ORDER BY 日時)",
    examples: [{ code: `WITH 月別 AS (\n  SELECT STRFTIME('%Y-%m', IMAGE_TIME) AS 月, COUNT(*) AS 件数\n  ${OBS}\n  GROUP BY 1\n)\nSELECT 月, 件数, SUM(件数) OVER (ORDER BY 月) AS 累計\nFROM 月別`, part: "SUM(件数) OVER (ORDER BY 月)" }],
    see: ["over", "frame"],
  },
  {
    id: "howto_moving", group: "割合と増減", name: "移動平均を求める", words: "ならす 平滑化 7 日平均 直近",
    short: "AVG(…) OVER (ORDER BY 日 ROWS BETWEEN 6 PRECEDING AND CURRENT ROW)",
    examples: [{ title: "3 行ずつの平均", code: `WITH 日別 AS (\n  SELECT DATE(IMAGE_TIME) AS 日, SUM(QUANTITY) AS 数量\n  ${OBS}\n  GROUP BY 1\n)\nSELECT 日, 数量,\n       ROUND(AVG(数量) OVER (ORDER BY 日 ROWS BETWEEN 2 PRECEDING AND CURRENT ROW), 1) AS 移動平均\nFROM 日別`, part: "AVG(数量) OVER (ORDER BY 日 ROWS BETWEEN 6 PRECEDING AND CURRENT ROW)" }],
    notes: ["行数で数えるため、欠けた日があると日数がずれる。先に日付の一覧で補完する。"],
    see: ["frame", "howto_zero_days"],
  },
  // ---- 期間 ----
  {
    id: "howto_30days", group: "期間で絞り込む", name: "直近 30 日に絞り込む", words: "最近 過去 1 週間 今日から 日前",
    short: "日時 >= DATE(NOW(), '-30 days')",
    examples: [{ code: `SELECT OBS_ID, KIND, IMAGE_TIME\n${OBS}\nWHERE IMAGE_TIME >= DATE(NOW(), '-30 days')`, part: "IMAGE_TIME >= DATE(NOW(), '-30 days')", varies: "実行した日時で変わる" }],
    notes: ["`DAYS_BETWEEN(IMAGE_TIME, NOW()) <= 30` でも絞り込みは可能だが、サーバーへ送信不可のため全件を読み込み、遅くなる。列をそのまま比較する。"],
    see: ["now", "date", "howto_this_month"],
  },
  {
    id: "howto_this_month", group: "期間で絞り込む", name: "今月・先月・今年度に絞り込む", words: "月初 年度 4 月始まり 当月",
    short: "'start of month' で月の初日を求めて比較する",
    examples: [
      { title: "今月", code: `SELECT COUNT(*) AS 件数\n${OBS}\nWHERE IMAGE_TIME >= DATE(NOW(), 'start of month')`, part: "IMAGE_TIME >= DATE(NOW(), 'start of month')", varies: "実行した日時で変わる" },
      { title: "先月", code: `SELECT COUNT(*) AS 件数\n${OBS}\nWHERE IMAGE_TIME >= DATE(NOW(), 'start of month', '-1 month')\n  AND IMAGE_TIME < DATE(NOW(), 'start of month')`, part: "IMAGE_TIME >= DATE(NOW(), 'start of month', '-1 month') AND IMAGE_TIME < DATE(NOW(), 'start of month')", varies: "実行した日時で変わる" },
      { title: "今年度（4 月から）", code: `SELECT COUNT(*) AS 件数\n${OBS}\nWHERE IMAGE_TIME >= DATE(NOW(), '-3 months', 'start of year', '+3 months')`, part: "IMAGE_TIME >= DATE(NOW(), '-3 months', 'start of year', '+3 months')", varies: "実行した日時で変わる" },
    ],
    see: ["date", "howto_30days"],
  },
  {
    id: "howto_between", group: "期間で絞り込む", name: "日付を指定して期間で絞り込む", words: "いつからいつまで 開始日 終了日 範囲",
    short: "日時 >= 開始日 AND 日時 < 終了日の翌日",
    examples: [{ title: "12/1 から 12/9 まで（9 日を含む）", code: `SELECT OBS_ID, IMAGE_TIME\n${OBS}\nWHERE IMAGE_TIME >= '2026-12-01'\n  AND IMAGE_TIME < '2026-12-10'`, part: "IMAGE_TIME >= '2026-12-01' AND IMAGE_TIME < '2026-12-10'" }],
    notes: ["`IMAGE_TIME <= '2026-12-09'` では、12/9 の 0 時より後の記録が含まれない。"],
    see: ["date_text", "between"],
  },
  // ---- 差・間隔 ----
  {
    id: "howto_delay", group: "時間の差", name: "所要時間の平均を求める", words: "所要時間 遅れ リードタイム 撮像から登録まで 日数",
    short: "AVG(HOURS_BETWEEN(開始, 終了))",
    examples: [{ title: "撮像から記録までの時間", code: `SELECT SATELLITE, COUNT(*) AS 件数,\n       ROUND(AVG(HOURS_BETWEEN(IMAGE_TIME, CREATED_AT)), 1) AS 平均時間\n${OBS}\nGROUP BY SATELLITE`, part: "ROUND(AVG(HOURS_BETWEEN(IMAGE_TIME, CREATED_AT)), 1)" }],
    see: ["days_between", "median"],
  },
  {
    id: "howto_interval", group: "時間の差", name: "前の記録からの間隔を求める", words: "何日ぶり 空いた日数 頻度 再訪 周期",
    short: "LAG で前の日時を取得し、DAYS_BETWEEN で差を求める",
    examples: [{ code: `SELECT KIND, IMAGE_TIME,\n       ROUND(DAYS_BETWEEN(LAG(IMAGE_TIME) OVER (PARTITION BY KIND ORDER BY IMAGE_TIME), IMAGE_TIME), 1) AS 間隔\n${OBS}\nWHERE KIND LIKE '車両%' OR KIND = '船舶 > タンカー'\nORDER BY KIND, IMAGE_TIME`, part: "DAYS_BETWEEN(LAG(IMAGE_TIME) OVER (PARTITION BY KIND ORDER BY IMAGE_TIME), IMAGE_TIME)" }],
    see: ["lag", "days_between"],
  },
  // ---- 選び出す ----
  {
    id: "howto_latest", group: "抽出する", name: "種別ごとに最新の 1 件を取り出す", words: "最後の記録 直近 グループごとの最新 1 件ずつ",
    short: "ROW_NUMBER で新しい順に番号を付け、1 番だけ残す",
    examples: [{ code: `WITH 順 AS (\n  SELECT *, ROW_NUMBER() OVER (PARTITION BY KIND ORDER BY IMAGE_TIME DESC, OBS_ID) AS 番号\n  ${OBS}\n)\nSELECT KIND, OBS_ID, IMAGE_TIME, ACTIVITY\nFROM 順\nWHERE 番号 = 1` }],
    see: ["row_number", "min_max", "with"],
  },
  {
    id: "howto_top", group: "抽出する", name: "上位 n 件を取り出す", words: "ランキング トップ 5 多い順 大きい順 ベスト",
    short: "ORDER BY 列 DESC LIMIT n",
    examples: [{ code: `SELECT KIND, LENGTH_M\n${OBS}\nORDER BY LENGTH_M DESC\nLIMIT 3`, part: "ORDER BY LENGTH_M DESC\nLIMIT 3" }],
    see: ["order_by", "limit", "howto_latest"],
  },
  {
    id: "howto_duplicate", group: "抽出する", name: "重複を探す", words: "二重 だぶり 同じ値 ダブリ",
    short: "GROUP BY でまとめ、HAVING COUNT(*) > 1",
    examples: [{ title: "同じ画像に同じ種別が 2 件以上", code: `SELECT IMAGE_ID, KIND, COUNT(*) AS 件数,\n       GROUP_CONCAT(OBS_ID, '、') AS 記録\n${OBS}\nGROUP BY IMAGE_ID, KIND\nHAVING COUNT(*) > 1` }],
    see: ["having", "distinct"],
  },
  {
    id: "howto_missing", group: "抽出する", name: "他方の表にない行を探す", words: "未登録 漏れ 差 存在しない 欠け NOT IN",
    short: "NOT EXISTS で、一致する行がないもののみを残す",
    examples: [{ title: "評価のない画像", code: `SELECT DISTINCT o.IMAGE_ID\nFROM TBL_OBSERVATION AS o\nWHERE NOT EXISTS (SELECT 1 FROM TBL_IMAGE_REVIEW AS r\n                  WHERE r.IMAGE_ID = o.IMAGE_ID)` }],
    see: ["exists", "left_join", "except"],
  },
  {
    id: "howto_contains", group: "抽出する", name: "文字を含む行を探す", words: "検索 キーワード 部分一致 備考",
    short: "列 LIKE '%文字%'",
    examples: [{ code: `SELECT OBS_ID, NOTE\n${OBS}\nWHERE NOTE LIKE '%並ぶ%' OR NOTE LIKE '%岸壁%'`, part: "NOTE LIKE '%岸壁%'" }],
    see: ["like", "instr"],
  },
  // ---- 位置 ----
  {
    id: "howto_area", group: "位置で絞り込む", name: "関心地域の中に絞り込む", words: "港 範囲内 エリア AOI 地域ごと",
    short: "IN_AOI(SHAPE, '地域の名前')",
    examples: [{ code: `SELECT KIND, COUNT(*) AS 件数\n${OBS}\nWHERE IN_AOI(SHAPE, '東京湾')\nGROUP BY KIND`, part: "IN_AOI(SHAPE, '東京湾')" }],
    see: ["in_aoi", "st_intersects"],
  },
  {
    id: "howto_near", group: "位置で絞り込む", name: "ある地点に近い順に並べる", words: "最寄り 近く 距離 以内 周辺",
    short: "ST_NEAR で絞り込み、ST_DISTANCE_KM で並べる",
    examples: [{ code: `SELECT OBS_ID, KIND,\n       ROUND(ST_DISTANCE_KM(SHAPE, 'POINT (139.66 35.29)'), 1) AS 距離\n${OBS}\nWHERE ST_NEAR(SHAPE, 'POINT (139.66 35.29)', 20)\nORDER BY 距離`, part: "ST_NEAR(SHAPE, 'POINT (139.66 35.29)', 20)" }],
    see: ["st_near", "st_distance_km"],
  },
  // ---- 形を変える ----
  {
    id: "howto_join_text", group: "結果の形を変える", name: "複数の行の値を 1 つにまとめて並べる", words: "カンマ区切り 一覧 連結 まとめて表示",
    short: "GROUP_CONCAT(列, '、')",
    examples: [{ code: `SELECT SATELLITE, GROUP_CONCAT(OBS_ID, '、' ORDER BY OBS_ID) AS 記録\n${OBS}\nGROUP BY SATELLITE`, part: "GROUP_CONCAT(OBS_ID, '、' ORDER BY OBS_ID)" }],
    see: ["group_concat"],
  },
  {
    id: "howto_split", group: "結果の形を変える", name: "区切った文字を行に分ける", words: "カンマ区切り 分割 展開 split 並びの列",
    short: "JSON の配列に変換して JSON_EACH で行にする",
    examples: [{ title: "撮像依頼の衛星（「,」区切り）を 1 つずつ", code: "SELECT r.REQ_ID, TRIM(j.value) AS 衛星\nFROM TBL_IMAGING_REQUEST AS r,\n     JSON_EACH('[\"' || REPLACE(r.SATELLITES, ',', '\",\"') || '\"]') AS j", part: "JSON_EACH('[\"' || REPLACE(r.SATELLITES, ',', '\",\"') || '\"]') AS j" }],
    notes: ["値に \" や改行が含まれる列では使用不可。"],
    see: ["json_each", "replace", "trim"],
  },
  {
    id: "howto_children", group: "結果の形を変える", name: "上位から下位まで順にたどる", words: "階層 親子 木 再帰 地域の下 組織 CONNECT BY",
    short: "WITH RECURSIVE で親から子へつなぐ",
    examples: [{ title: "東京湾の下の地域をすべて", code: "WITH RECURSIVE 下(ID, 名前, 段) AS (\n  SELECT NAMED_AREA_ID, NAME, 1 FROM TBL_NAMED_AREA WHERE NAME = '東京湾'\n  UNION ALL\n  SELECT a.NAMED_AREA_ID, a.NAME, 下.段 + 1\n  FROM TBL_NAMED_AREA AS a JOIN 下 ON a.PARENT_ID = 下.ID\n)\nSELECT * FROM 下" }],
    see: ["recursive", "ora_connect"],
  },
];
