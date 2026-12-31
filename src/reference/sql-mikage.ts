// SQL リファレンス: MIKAGE の関数（src/sql/engine.ts・src/sql/aoi.ts の createFunction で足したもの）
import type { Item } from "./types";

const OBS = "FROM TBL_OBSERVATION";
const SPAN: [string, string][] = [
  ["省略", "現在"], ["日時", "その時点"], ["分", "現在の前後その分"], ["分, 日時", "その日時の前後"],
  ["前の分, 後の分", "現在の前・後の分数"], ["開始, 終了", "その間（終了が日付のみならその日の終わりまで）"],
];

export const MIKAGE: Item[] = [
  // ---- 日付と時刻 ----
  {
    id: "days_between", group: "日付と時刻", name: "DAYS_BETWEEN・HOURS_BETWEEN・MINUTES_BETWEEN", keys: ["DAYS_BETWEEN", "HOURS_BETWEEN", "MINUTES_BETWEEN"], words: "差 経過 日数 時間 分 何日 何時間 所要時間 引き算 DATEDIFF",
    short: "2 つの日時の差を日・時間・分で返す（終了 − 開始）",
    form: "DAYS_BETWEEN(開始, 終了)\nHOURS_BETWEEN(開始, 終了)\nMINUTES_BETWEEN(開始, 終了)",
    args: [["開始・終了", "日時の列か、'2026-12-26 09:00:00' の形の文字"], ["返す値", "小数。どちらかが日時でなければ NULL"]],
    examples: [
      { code: "SELECT HOURS_BETWEEN('2026-12-25 21:00:00',\n                     '2026-12-26 09:30:00') AS 時間" },
      { title: "撮像から記録までの時間", code: `SELECT OBS_ID,\n       ROUND(HOURS_BETWEEN(IMAGE_TIME, CREATED_AT), 1) AS 時間\n${OBS}\nORDER BY 時間 DESC\nLIMIT 3`, part: "HOURS_BETWEEN(IMAGE_TIME, CREATED_AT)" },
    ],
    notes: ["列どうしの引き算（`CREATED_AT - IMAGE_TIME`）は時間の差にならない。日時は文字のため、年の差（多くは 0）になる。"],
    oracle: "終了 - 開始（日数）。時間は * 24",
    see: ["now", "howto_interval", "howto_delay", "err_minus"],
  },
  {
    id: "now", group: "日付と時刻", name: "NOW", keys: ["NOW", "CURRENT_DATE", "CURRENT_TIMESTAMP"], words: "今 現在 今日 日時",
    short: "現在の日時",
    form: "NOW()",
    args: [["返す値", "'2026-12-26 09:30:00' の形の文字。時刻の表示（日本時間か UTC）の時刻"]],
    examples: [{ title: "直近 30 日", code: `SELECT OBS_ID, KIND, IMAGE_TIME\n${OBS}\nWHERE IMAGE_TIME >= DATE(NOW(), '-30 days')`, part: "IMAGE_TIME >= DATE(NOW(), '-30 days')", varies: "実行した日時で変わる" }],
    notes: ["ダッシュボードでは、時刻に連動するパネルの NOW() は「ページの時刻」になる。", "CURRENT_DATE・CURRENT_TIMESTAMP・DATE('now') は世界時（UTC）になる。NOW() を使う。"],
    see: ["date", "days_between", "howto_30days", "board_clock"],
  },
  {
    id: "year_month", group: "日付と時刻", name: "YEAR・QUARTER・MONTH・DAY・HOUR・WEEKDAY", keys: ["YEAR", "QUARTER", "MONTH", "DAY", "HOUR", "WEEKDAY", "EXTRACT"], words: "年 四半期 月 日 時 曜日 取り出す",
    short: "日時から年・四半期・月・日・時・曜日を数で取り出す",
    form: "YEAR(日時)\nMONTH(日時)\nWEEKDAY(日時)",
    args: [["QUARTER", "1〜4（1〜3 月が 1）"], ["HOUR", "0〜23"], ["WEEKDAY", "月曜 1〜日曜 7"]],
    examples: [{ code: "SELECT YEAR('2026-12-26 09:30:00') AS 年,\n       QUARTER('2026-12-26 09:30:00') AS 四半期,\n       MONTH('2026-12-26 09:30:00') AS 月,\n       HOUR('2026-12-26 09:30:00') AS 時,\n       WEEKDAY('2026-12-26 09:30:00') AS 曜日", part: "MONTH(IMAGE_TIME)" }],
    notes: ["「2026-12」のように年と月を合わせて使うなら STRFTIME。"],
    oracle: "EXTRACT(MONTH FROM 日時)",
    see: ["strftime", "howto_season", "howto_weekday"],
  },
  // ---- 集計 ----
  {
    id: "median", group: "集計", name: "MEDIAN", keys: ["MEDIAN"], words: "中央値 真ん中",
    short: "中央値を求める（極端な値の影響を受けにくい。平均の代わりに使用可能）",
    form: "MEDIAN(列)",
    examples: [{ code: `SELECT MEDIAN(LENGTH_M) AS 中央値, ROUND(AVG(LENGTH_M), 1) AS 平均\n${OBS}`, part: "MEDIAN(LENGTH_M)" }],
    see: ["avg", "percentile"],
  },
  {
    id: "stddev", group: "集計", name: "STDDEV", keys: ["STDDEV"], words: "標準偏差 ばらつき 分散",
    short: "標準偏差（標本）。2 件以上の値が必要",
    form: "STDDEV(列)",
    examples: [{ code: `SELECT KIND, ROUND(STDDEV(LENGTH_M), 1) AS ばらつき\n${OBS}\nWHERE KIND LIKE '船舶%'\nGROUP BY KIND`, part: "STDDEV(LENGTH_M)" }],
    see: ["avg", "median"],
  },
  // ---- 位置 ----
  {
    id: "in_aoi", group: "位置と地域", name: "IN_AOI", keys: ["IN_AOI"], words: "関心地域 地域の中 範囲内 港 ポリゴン 地図で描いた形 エリア",
    short: "位置が関心地域（AOI）に重なれば 1、重ならなければ 0",
    form: "IN_AOI(SHAPE, 'AOI の並び')\nIN_AOI(SHAPE, 'AOI の並び', km)\nIN_AOI(経度, 緯度, 'AOI の並び')",
    args: [
      ["AOI の並び", "地域の名前・別名・管理番号を「、」か「,」で並べる。どれかに重なれば 1"],
      ["リスト:名前", "管理番号リスト"], ["国:名前", "その国の地域"], ["カテゴリー:名前", "そのカテゴリーの地域"], ["個人:名前", "自分の関心地域・地点"],
      ["POLYGON ((…))", "地図で描いた形"], ["km", "AOI の外側も、この距離まで対象にする"],
    ],
    body: ["上位の地域を書くと、下の地域も含む。並びが空なら、すべて 1（絞り込まない）。", "「AOI を選択」ボタンで、名前を選択するか地図で描いて入力するのが確実。"],
    examples: [
      { code: `SELECT OBS_ID, KIND\n${OBS}\nWHERE IN_AOI(SHAPE, '横須賀港')`, part: "IN_AOI(SHAPE, '横須賀港')" },
      { title: "周り 10 km まで", code: `SELECT OBS_ID, KIND\n${OBS}\nWHERE IN_AOI(SHAPE, '横須賀港、木更津港', 10)`, part: "IN_AOI(SHAPE, '横須賀港、木更津港', 10)" },
    ],
    notes: ["見つからない名前は、0 件にせずエラーとして表示する。", "ArcGIS からは AOI の周りだけを読み込むため、行数の多い表でも速い。"],
    see: ["st_near", "st_intersects", "howto_area"],
  },
  {
    id: "st_intersects", group: "位置と地域", name: "ST_INTERSECTS", keys: ["ST_INTERSECTS"], words: "重なる 交わる 空間結合 含まれる",
    short: "2 つの形が重なれば 1、重ならなければ 0",
    form: "ST_INTERSECTS(形, 形)",
    args: [["形", "SHAPE の列か、'POINT (139.7 35.3)' の形の文字"], ["返す値", "接するだけでも 1。形でなければ NULL"]],
    examples: [{ title: "観測記録に地名を付ける", code: `SELECT o.OBS_ID, a.NAME\nFROM TBL_OBSERVATION AS o\nJOIN TBL_NAMED_AREA AS a ON ST_INTERSECTS(a.SHAPE, o.SHAPE)\nWHERE a.KIND = '港'\nORDER BY o.OBS_ID, a.NAME`, part: "ST_INTERSECTS(a.SHAPE, o.SHAPE)" }],
    notes: ["結合では、行の少ない側を先に読み込み、その形の周りだけを他方の表から読み込む。片方を期間・種類・名前で絞り込むほど速い。", "LEFT JOIN の左の表と、NOT・OR の中の条件は、位置では絞り込まずに読み込む。"],
    oracle: "SDE.ST_INTERSECTS(形, 形) = 1",
    see: ["in_aoi", "st_near"],
  },
  {
    id: "st_near", group: "位置と地域", name: "ST_NEAR", keys: ["ST_NEAR"], words: "近く 以内 周辺 半径 距離",
    short: "2 つの形が n km 以内なら 1",
    form: "ST_NEAR(形, 形, km)",
    examples: [{ title: "ある地点から 10 km 以内", code: `SELECT OBS_ID, KIND\n${OBS}\nWHERE ST_NEAR(SHAPE, 'POINT (139.66 35.29)', 10)`, part: "ST_NEAR(SHAPE, 'POINT (139.66 35.29)', 10)" }],
    notes: ["km を数か :値 で指定すると、その範囲だけをサーバーから読み込む。km に列を指定すると、範囲が定まらないため、すべての行を読み込む。"],
    see: ["st_distance_km", "in_aoi", "howto_near"],
  },
  {
    id: "st_distance_km", group: "位置と地域", name: "ST_DISTANCE_KM", keys: ["ST_DISTANCE_KM"], words: "距離 何キロ 離れ",
    short: "2 つの形の最も近い地点どうしの距離（km。重なれば 0）",
    form: "ST_DISTANCE_KM(形, 形)",
    examples: [{ code: `SELECT OBS_ID, ROUND(ST_DISTANCE_KM(SHAPE, 'POINT (139.66 35.29)'), 1) AS 距離\n${OBS}\nORDER BY 距離\nLIMIT 4`, part: "ST_DISTANCE_KM(SHAPE, 'POINT (139.66 35.29)')" }],
    notes: ["経度と緯度を平面に変換して測る。数百 km を超える距離は誤差が大きくなる。"],
    see: ["st_near", "howto_near"],
  },
  // ---- 衛星 ----
  {
    id: "sat_point", group: "衛星", name: "SAT_POINT・SAT_LAT・SAT_LON・SAT_ALT_KM", keys: ["SAT_POINT", "SAT_LAT", "SAT_LON", "SAT_ALT_KM"], words: "衛星の位置 直下点 緯度 経度 高度 TLE 軌道",
    short: "TLE から、衛星の真下の点・緯度・経度・高度を求める",
    form: "SAT_POINT(TLE1, TLE2, 日時)\nSAT_LAT(TLE1, TLE2, 日時)\nSAT_LON(TLE1, TLE2, 日時)\nSAT_ALT_KM(TLE1, TLE2, 日時)",
    args: [["TLE1・TLE2", "衛星カタログの TLE_LINE1・TLE_LINE2"], ["日時", "省略すると現在の日時"], ["返す値", "SAT_POINT は形（地図に表示可能）。TLE の読み込みに失敗すると NULL"]],
    examples: [
      { code: "SELECT SAT_NAME,\n       ROUND(SAT_LAT(TLE_LINE1, TLE_LINE2, '2026-10-08 09:00:00'), 1) AS 緯度,\n       ROUND(SAT_LON(TLE_LINE1, TLE_LINE2, '2026-10-08 09:00:00'), 1) AS 経度,\n       ROUND(SAT_ALT_KM(TLE_LINE1, TLE_LINE2, '2026-10-08 09:00:00')) AS 高度\nFROM TBL_SATELLITE", part: "SAT_POINT(TLE_LINE1, TLE_LINE2)" },
      { title: "地図に現在の位置を表示する", code: "SELECT SAT_NAME, SAT_POINT(TLE_LINE1, TLE_LINE2) AS SHAPE\nFROM TBL_SATELLITE", varies: "実行した日時で変わる" },
    ],
    see: ["sat_track", "sat_reach", "sat_epoch"],
  },
  {
    id: "sat_track", group: "衛星", name: "SAT_TRACK", keys: ["SAT_TRACK"], words: "地上軌跡 軌道 通り道 線",
    short: "衛星が通過する地上の線（省略すると現在の前後 15 分）",
    form: "SAT_TRACK(TLE1, TLE2)\nSAT_TRACK(TLE1, TLE2, 時間の指定…)",
    args: SPAN,
    examples: [{ title: "これから 60 分の軌道", code: "SELECT SAT_NAME, SAT_TRACK(TLE_LINE1, TLE_LINE2, 0, 60) AS SHAPE\nFROM TBL_SATELLITE", part: "SAT_TRACK(TLE_LINE1, TLE_LINE2, 0, 60)", varies: "実行した日時で変わる" }],
    see: ["sat_point", "sat_reach"],
  },
  {
    id: "sat_reach", group: "衛星", name: "SAT_REACH", keys: ["SAT_REACH"], words: "撮像可能な範囲 見える範囲 衛星パス カバー",
    short: "衛星が撮像可能な範囲（衛星パスと同じ計算）",
    form: "SAT_REACH(衛星名)\nSAT_REACH(衛星名, 時間の指定…)",
    args: SPAN,
    body: ["時点を指定するとその瞬間の範囲、期間を指定するとその間の範囲の合計になる。衛星の諸元は衛星カタログから取得する。"],
    examples: [{ title: "今日 1 日の範囲", code: "SELECT SAT_NAME, SAT_REACH(SAT_NAME, DATE(NOW()), DATE(NOW())) AS SHAPE\nFROM TBL_SATELLITE\nWHERE SAT_NAME = 'OPT-X1'", part: "SAT_REACH(SAT_NAME, DATE(NOW()), DATE(NOW()))", varies: "実行した日時で変わる" }],
    notes: ["期間は 7 日まで。"],
    see: ["sat_track", "sat_point"],
  },
  {
    id: "sat_epoch", group: "衛星", name: "SAT_EPOCH", keys: ["SAT_EPOCH"], words: "TLE の日時 元期 古い TLE 更新",
    short: "TLE の基準の日時（元期）。TLE の古さを調べる",
    form: "SAT_EPOCH(TLE1)",
    examples: [{ code: "SELECT SAT_NAME, SAT_EPOCH(TLE_LINE1) AS 元期,\n       ROUND(DAYS_BETWEEN(SAT_EPOCH(TLE_LINE1), '2026-10-10')) AS 経過日数\nFROM TBL_SATELLITE", part: "SAT_EPOCH(TLE_LINE1)" }],
    see: ["sat_point"],
  },
  {
    id: "sat_series", group: "衛星", name: "SAT_SERIES", keys: ["SAT_SERIES"], words: "衛星シリーズ 別名",
    short: "衛星名から、衛星カタログのシリーズ名を取得する",
    form: "SAT_SERIES(衛星名)",
    examples: [{ code: `SELECT SAT_SERIES(SATELLITE) AS シリーズ, COUNT(*) AS 件数\n${OBS}\nGROUP BY 1`, part: "SAT_SERIES(SATELLITE)" }],
    notes: ["ダッシュボードが衛星カタログを読み込んだ後に使用可能。カタログにない名前は NULL。"],
    see: ["name_key"],
  },
  // ---- 雲量 ----
  {
    id: "cloud_cover", group: "雲量", name: "CLOUD_COVER", keys: ["CLOUD_COVER"], words: "雲 天気 予報 晴れ 曇り",
    short: "地点の雲量の予報（0〜100 %）",
    form: "CLOUD_COVER(SHAPE)\nCLOUD_COVER(SHAPE, 日時)\nCLOUD_COVER(経度, 緯度, 日時)",
    args: [["日時", "省略すると現在の日時。日付のみなら 9・12・15 時の平均"], ["返す値", "0〜100 の数。予報のない日時は NULL"]],
    examples: [{ title: "地名ごとの明日の雲量", code: "SELECT NAME, CLOUD_COVER(SHAPE, DATE(NOW(), '+1 day')) AS 雲量\nFROM TBL_NAMED_AREA\nWHERE KIND = '港'", part: "CLOUD_COVER(SHAPE)", varies: "予報で変わる" }],
    notes: ["初めて使う地点と日時は、予報を読み込んだ後に再計算する。読み込みが終わるまで空になる。"],
    see: ["cloud_icon", "sun_elevation"],
  },
  {
    id: "cloud_icon", group: "雲量", name: "CLOUD_ICON", keys: ["CLOUD_ICON"], words: "天気の絵 マーク 絵文字 晴れ",
    short: "雲量を天気のアイコンにする",
    form: "CLOUD_ICON(雲量)",
    examples: [{ code: "SELECT CLOUD_ICON(10) AS \"10 %\", CLOUD_ICON(40) AS \"40 %\",\n       CLOUD_ICON(70) AS \"70 %\", CLOUD_ICON(95) AS \"95 %\"", part: "CLOUD_ICON(CLOUD_COVER(SHAPE))" }],
    notes: ["ダッシュボードでは「設定…」の「天気アイコン」で、段階の区切りとアイコンを変更可能。"],
    see: ["cloud_cover"],
  },
  // ---- 太陽 ----
  {
    id: "sun_elevation", group: "太陽", name: "SUN_ELEVATION", keys: ["SUN_ELEVATION"], words: "太陽高度 日照 昼 夜 日の出 日の入り 南中 明るさ 影",
    short: "地点の太陽高度（度。夜は負の数）",
    form: "SUN_ELEVATION(SHAPE)\nSUN_ELEVATION(SHAPE, 日時)\nSUN_ELEVATION(経度, 緯度, 日時)",
    args: [["日時", "省略すると現在の日時。日付のみなら、その日に太陽が最も高くなるとき（南中）の値"], ["返す値", "度の数。場所や日時が空なら NULL"]],
    examples: [
      { title: "撮像したときの太陽高度", code: `SELECT DISTINCT IMAGE_ID, SATELLITE, IMAGE_TIME,\n       ROUND(SUN_ELEVATION(SHAPE, IMAGE_TIME)) AS 太陽高度\n${OBS}\nORDER BY 太陽高度 DESC`, part: "SUN_ELEVATION(SHAPE, IMAGE_TIME)" },
      { title: "冬至と夏至の南中", code: "SELECT SUN_ELEVATION(139.8, 35.7, '2026-12-22') AS 冬至,\n       SUN_ELEVATION(139.8, 35.7, '2026-06-21') AS 夏至", part: "SUN_ELEVATION(SHAPE)" },
    ],
    notes: ["地球の丸みだけで計算する。山や建物の影と、大気の屈折は考慮しない。", "面や線は、範囲の中心の値。", "ダッシュボードの地図では、編集の「日照域を重ねる」で昼と夜を塗り分け可能。"],
    see: ["cloud_cover", "sat_reach"],
  },
  // ---- 名前と分類 ----
  {
    id: "path_head", group: "名前と分類", name: "PATH_HEAD", keys: ["PATH_HEAD"], words: "大分類 分類の道筋 階層 上の段 種別",
    short: "分類の階層（船舶 > 貨物船 > …）の、上から n 段を取り出す",
    form: "PATH_HEAD(分類の階層, 段数)",
    examples: [{ title: "大分類ごとの件数", code: `SELECT PATH_HEAD(KIND, 1) AS 大分類, COUNT(*) AS 件数\n${OBS}\nGROUP BY 1\nORDER BY 2 DESC`, part: "PATH_HEAD(KIND, 1)" }],
    see: ["substr", "group_by"],
  },
  {
    id: "name_key", group: "名前と分類", name: "NAME_KEY・NAME_IN_LIST", keys: ["NAME_KEY", "NAME_IN_LIST"], words: "表記ゆれ 衛星名 全角 半角 別名 名寄せ",
    short: "名前の表記の違い（記号・全角・大文字）をそろえて比較する",
    form: "NAME_KEY(名前)\nNAME_IN_LIST(名前, '名前の並び')",
    args: [["NAME_KEY", "比較用の形に変換する"], ["NAME_IN_LIST", "「,」区切りの並びのどれかと同じなら 1"]],
    examples: [{ code: "SELECT NAME_KEY('WorldView-3') = NAME_KEY('ＷＯＲＬＤＶＩＥＷ 3') AS 同じ,\n       NAME_IN_LIST('OPT X1', 'OPT-X1, SAR-Y1') AS 並びにある", part: "NAME_KEY(SATELLITE)" }],
    see: ["sat_series", "upper_lower", "name_similar"],
  },
  {
    id: "name_similar", group: "名前と分類", name: "NAME_SIMILAR", keys: ["NAME_SIMILAR"], words: "似た名前 類似 重複 表記ゆれ あいまい 棚卸し 近い",
    short: "2 つの名前がどれだけ似ているか（0〜100）",
    form: "NAME_SIMILAR(名前, 名前)",
    args: [["返す値", "100 は表記の違いのみ（かなの種類・長音・全角半角）。60 以上が「似た名前」の目安"]],
    body: ["並んだ 2 文字の組の重なりで比較する。英数字の違う名前（C-130H と C-130J）と、かな以外の 1 字だけの違い（大型船 と 小型船）は、別の言葉として 0。"],
    examples: [
      { code: "SELECT NAME_SIMILAR('コンテナ船', 'コンテナー船') AS 長音だけ,\n       NAME_SIMILAR('大型トラック', 'トラック（大型）') AS 並びの違い,\n       NAME_SIMILAR('大型船', '小型船') AS 別の言葉", part: "NAME_SIMILAR(OBJECT_NAME, '名前')" },
    ],
    notes: ["意味が同じでも文字の異なる名前（給油 と 燃料補給）は検出の対象外。"],
    see: ["name_key"],
  },
  // ---- 機密区分 ----
  {
    id: "level_name", group: "機密区分", name: "LEVEL_NAME・CATEGORY_NAME・HAS_CATEGORY", keys: ["LEVEL_NAME", "CATEGORY_NAME", "HAS_CATEGORY"], words: "機密 区分 秘密 レベル 情報の種類 英語 符号",
    short: "機密区分・情報の種類の名前、その種類が付いているか",
    form: "LEVEL_NAME(SECURITY_LEVEL)\nLEVEL_NAME(SECURITY_LEVEL, 'en')\nCATEGORY_NAME(SECURITY_CATEGORY)\nHAS_CATEGORY(SECURITY_CATEGORY, '種類')",
    args: [["省略", "日本語の名前"], ["'en'", "英語の名前"], ["'code'", "符号"], ["HAS_CATEGORY", "付いていれば 1、なければ 0"]],
    body: ["区分の一覧は設定ファイルの `classification` から取得する。一覧にない値はそのまま返す。"],
    examples: [{ code: `SELECT LEVEL_NAME(SECURITY_LEVEL) AS 区分, COUNT(*) AS 件数\n${OBS}\nGROUP BY 1`, part: "LEVEL_NAME(SECURITY_LEVEL)", varies: "設定ファイルの区分で変わる" }],
  },
];
