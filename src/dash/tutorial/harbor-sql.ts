// コース 1〜4 の練習用のデータ: 架空の 5 つの港の観測記録。どの表も読まない SQL だけで作るので、サーバーがなくても練習できる。DOM なし。
// 答えの仕込み: 合計が最も多いのは中央港。ただし、この 12 日で増えたのは南港のタンカー（ほかの港は変わらない）。

/** 記録のある日の数（きのうまで）と、南港が増え始めてからの日の数。 */
export const DAYS = 56;
export const RISE_DAYS = 12;

/** 練習用のデータの SQL（today: 今日 YYYY-MM-DD。いつ始めても「最近」の話になるように、きのうまでの 56 日分）。 */
export function harborSql(today: string): string {
  return `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < ${DAYS * 20 - 1}),
s AS (SELECT i, ${DAYS} - i / 20 AS ago, i % 20 AS k, ((i / 20) * (i / 20) * 7 + i / 20 * 13) % 11 % 5 AS w FROM n),
r AS (SELECT *, (i * i * 37 + i * 271) % 1009 * 1000 / 1009 AS a, (i * 618 + i / 20 * 90) % 1000 AS b, (i * i * 53 + i * 419) % 997 AS c, k >= 14 AS x FROM s
  WHERE k < 8 + w OR (k >= 14 AND ago <= ${RISE_DAYS} AND k < 17 + w % 3 + (ago <= 7)))
SELECT ROW_NUMBER() OVER (ORDER BY i) AS "記録番号",
  strftime('%Y-%m-%d %H:%M:%S', '${today}', '-' || ago || ' days', '+' || (i * 37 % 24) || ' hours') AS "撮像日時",
  CASE WHEN x THEN '南港' WHEN b < 360 THEN '中央港' WHEN b < 610 THEN '東港' WHEN b < 790 THEN '北港' WHEN b < 910 THEN '西港' ELSE '南港' END AS "港",
  CASE WHEN x AND a < 800 THEN 'タンカー' WHEN a < 400 THEN '貨物船' WHEN a < 560 THEN '漁船' WHEN a < 740 THEN '客船' WHEN a < 880 THEN 'タンカー' ELSE '作業船' END AS "船の種類",
  CASE WHEN c < 520 THEN '停泊' WHEN c < 800 THEN '航行' ELSE '荷役' END AS "活動",
  20 + (a * 3 + c) % 260 AS "全長"
FROM r`;
}
