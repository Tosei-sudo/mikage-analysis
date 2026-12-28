// SQL リファレンス: ダッシュボードでの書き方
import type { Item } from "./types";

export const BOARD: Item[] = [
  {
    id: "board_data", group: "データとパネル", name: "データの名前を表として使う", words: "データ パネル 表の名前 連動の元",
    short: "「データ…」で付けた名前を、パネルの SQL の FROM に書く",
    form: "SELECT 列, COUNT(*) AS 件数\nFROM データの名前\nGROUP BY 1",
    body: [
      "**データの SQL** は「記録 1 件が 1 行」になるように書く。集計はしない。開いたときと更新のときにサーバーから読む。",
      "**パネルの SQL** は、そのデータの名前を表として集計する。サーバーへは読みに行かないため速い。",
      "同じデータから作ったパネルどうしは、1 つを選ぶとほかも絞り込まれる。",
    ],
    examples: [
      { title: "データ「観測記録」の SQL", code: "SELECT OBS_ID, IMAGE_ID, KIND, ACTIVITY, QUANTITY, IMAGE_TIME, SHAPE\nFROM TBL_OBSERVATION\nWHERE DELETED_AT IS NULL\nLIMIT 2" },
      { title: "パネルの SQL", code: "SELECT KIND AS 種別, COUNT(*) AS 件数\nFROM 観測記録\nGROUP BY 1\nORDER BY 2 DESC" },
    ],
    see: ["board_link", "board_period", "tables"],
  },
  {
    id: "board_link", group: "データとパネル", name: "選択の連動に使う列", words: "絞り込み クリック 押して 連動しない つなぐ列",
    short: "データと同じ名前の列を結果に残すと、選択が連動する",
    body: [
      "SQL で作ったパネルは、結果の列のうちデータと同じ名前の列で連動する。`KIND AS 種別` と名前を変えた列は連動しない。",
      "見出しだけ変えたいときは、データの SQL のほうで `KIND AS 種別` と付け、パネルでは `種別` を使う。",
    ],
    examples: [{ code: "SELECT KIND, COUNT(*) AS 件数\nFROM 観測記録\nGROUP BY KIND" }],
    see: ["board_data", "as"],
  },
  {
    id: "board_shape", group: "データとパネル", name: "地図に出す列（SHAPE）", keys: ["SHAPE"], words: "地図 位置 形状 ポイント 緯度経度 WKT",
    short: "形状の列を SHAPE の名前で結果に残す",
    body: ["`SELECT *` でも形状が入る（ダッシュボードでは、地図のパネルと「データ…」だけ）。", "経度と緯度の列しかない表は、`'POINT (' || 経度 || ' ' || 緯度 || ')' AS SHAPE` と作る。経度が先。"],
    examples: [
      { code: "SELECT KIND, SHAPE\nFROM TBL_OBSERVATION\nLIMIT 2" },
      { title: "経度・緯度から作る", code: "SELECT 'POINT (' || 139.66 || ' ' || 35.29 || ')' AS SHAPE", part: "'POINT (' || 経度 || ' ' || 緯度 || ')' AS SHAPE" },
    ],
    see: ["st_intersects", "sat_point", "in_aoi"],
  },
  {
    id: "board_parameter", group: "条件", name: ":名前（共通の条件）を空なら「すべて」にする", words: "パラメーター 絞り込み 指定なし 全部 条件のパネル",
    short: "(:種別 = '' OR KIND = :種別) と書く",
    form: "WHERE (:名前 = '' OR 列 = :名前)",
    body: ["SQL に `:名前` と書くと、ダッシュボードの上に入力欄が出る。空のときの値は ''（空の文字）になる。", "日付の範囲は `(:始め = '' OR IMAGE_TIME >= :始め)` のように 2 つに分けて書く。"],
    examples: [
      { title: ":種別 が空", code: "SELECT KIND, COUNT(*) AS 件数\nFROM TBL_OBSERVATION\nWHERE (:種別 = '' OR KIND = :種別)\nGROUP BY KIND", part: "(:種別 = '' OR KIND = :種別)", values: { 種別: "" } },
      { title: ":種別 が「船舶 > タンカー」", code: "SELECT KIND, COUNT(*) AS 件数\nFROM TBL_OBSERVATION\nWHERE (:種別 = '' OR KIND = :種別)\nGROUP BY KIND", part: "(:種別 = '' OR KIND = :種別)", values: { 種別: "船舶 > タンカー" } },
    ],
    see: ["parameter", "board_aoi"],
  },
  {
    id: "board_aoi", group: "条件", name: ":AOI で地域を選ばせる", words: "関心地域 選択 地域の条件",
    short: "IN_AOI(SHAPE, :AOI) と書く。空ならすべて",
    examples: [{ title: ":AOI が「横須賀港」", code: "SELECT KIND, COUNT(*) AS 件数\nFROM TBL_OBSERVATION\nWHERE IN_AOI(SHAPE, :AOI)\nGROUP BY KIND", part: "IN_AOI(SHAPE, :AOI)", values: { AOI: "横須賀港" } }],
    see: ["in_aoi", "board_parameter"],
  },
  {
    id: "board_metric", group: "指標", name: "指標(名前)", keys: ["指標"], words: "計算した指標 共通の指標 KPI 定義 率",
    short: "「指標…」で決めた式を、名前で使う",
    form: "指標(名前)\n指標(\"空白のある 名前\")",
    body: ["式を 1 か所で決めておき、どのパネルからも同じ定義で使う。式を直すと、使っているパネルがすべて変わる。", "実行のときに、式を括弧で囲んだものに置き換わる。"],
    examples: [{ title: "指標「停泊率」の式: COUNT(*) FILTER (WHERE ACTIVITY = '停泊') * 100.0 / COUNT(*)", code: "SELECT KIND, ROUND(指標(停泊率), 1) AS 停泊率\nFROM 観測記録\nWHERE KIND LIKE '船舶%'\nGROUP BY KIND", part: "指標(停泊率)", metrics: { 停泊率: "COUNT(*) FILTER (WHERE ACTIVITY = '停泊') * 100.0 / COUNT(*)" } }],
    notes: ["「SQL・地図」の画面では使えない。「SQL で開いて編集」では、式に置き換えたものが開く。"],
    see: ["howto_rate", "divide"],
  },
  {
    id: "board_period", group: "期間と時刻", name: "期間の切り替えと「期間の列」", words: "期間 上の欄 日付で絞る 今月 直近",
    short: "期間はデータの日時の列で自動で絞る。SQL には書かない",
    body: [
      "上の欄の期間は、「データ…」の「期間の列」で決めた日時の列に効く。SQL に期間の条件は要らない。",
      "期間の列を決めたデータは、選んだ期間の行だけをサーバーから読む。「自動」のときは全件を読むため、大きな表では列を決める。",
      "前の期間とも比べる集計を SQL で書くときは、「期間で絞らない」を選び、SQL の中に条件を書く。",
    ],
    see: ["howto_two_periods", "board_data", "err_limit"],
  },
  {
    id: "board_clock", group: "期間と時刻", name: "NOW() と「ページの時刻」", words: "時刻 今 連動 再生 時計",
    short: "時刻に連動するパネルでは、NOW() がページの時刻になる",
    body: ["NOW()、日時を省いた SAT_ の関数、日時を省いた CLOUD_COVER が、上の欄の「ページの時刻」に合わせて変わる。", "`DATE('now')` は連動しない。NOW() を使う。"],
    see: ["now", "sat_point", "cloud_cover"],
  },
];
