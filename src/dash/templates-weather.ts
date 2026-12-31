// テンプレート「天気ボード」（2026-12-23）: 共有の関心地域の天気を 1 画面で。地図のアイコンと雲の動き・週間と 3 時間ごとの天気・雲量の移り変わり・次に晴れる日。
// 値はどれも地点の雲量の予報（SQL の CLOUD_COVER・CLOUD_ICON。「雲量マップ」と同じ予報）で、雨・雪・気温はない。DOM なし（単体テストが読む）。
import { SKY_SETS } from "../icons/sky";
import { quoteName } from "../sql/text";
import type { Panel } from "./model";
import { type Resolver, type Template, panel } from "./templates";
import { type At, has, tabs, treeAt, viewAt } from "./templates-parts";
import { SKY_DAYS, dayName, interestData, skyMap } from "./templates-plan";

const q = quoteName;
const AREA = "TBL_NAMED_AREA";

/** 「晴れ」とみなす雲量（%。はじめの天気アイコンのいちばん上の段と同じ）。 */
export const CLEAR = 20;
/** 3 時間ごとの雲量の先の長さ（日）と、3 時間ごとの天気の表の時刻（時。撮像に要る日中）。 */
const HOURLY_DAYS = 3;
const HOURS = [6, 9, 12, 15, 18];
/** 北から順に並べる（天気予報と同じ。緯度 90° の線からの距離）。 */
const NORTH_FIRST = `ST_DISTANCE_KM("SHAPE", 'LINESTRING (-180 90, 180 90)')`;

/** 今日から n 日後の日付（n は式でもよい）。 */
const dayAt = (n: number | string) => `DATE(NOW(), ${typeof n === "number" ? `'+${n} day'` : `'+' || ${n} || ' day'`})`;
/** 雲量 c の、アイコンと数字（予報がなければ空）。 */
const skyText = (c: string) => `CLOUD_ICON(${c}) || ' ' || ${c} || '%'`;

/** 地域 1 つが 1 行、cells（見出しと日時の式）が列の表: アイコンと雲量。 */
function skyRows(r: Resolver, id: string, title: string, data: string, at: At, cells: [string, string][], note: string): Panel {
  const [name, key] = [q(r.col(AREA, "name")), q(r.col(AREA, "id"))];
  return panel(id, "table", title, at, {
    data, text: `SELECT ${name} AS "地名",
  ${cells.map(([label], i) => `${skyText(`c${i}`)} AS ${q(label)}`).join(",\n  ")},
  ${key}
FROM (SELECT ${name}, ${key}, ${NORTH_FIRST} AS north,
  ${cells.map(([, when], i) => `CLOUD_COVER("SHAPE", ${when}) AS c${i}`).join(",\n  ")}
  FROM ${q(data)})
ORDER BY north NULLS LAST, 1`,
    empty: "関心地域なし", note: `${note}。北から順に表示。行を押すと、その地域に絞り込み。段とアイコンは「設定…」の「天気アイコン」で変更可能。雨・雪の区別なし`,
  });
}

/** 週間の天気: 今日から SKY_DAYS 日の日中。 */
const week = (r: Resolver, id: string, data: string, at: At): Panel =>
  skyRows(r, id, "週間の天気", data, at, Array.from({ length: SKY_DAYS }, (_x, n) => [dayName(n), dayAt(n)]), "その地点の日中（9・12・15 時）の雲量の予報の平均");

/** 今日・明日の日中を 3 時間ごとに。 */
const hours = (r: Resolver, id: string, data: string, at: At): Panel =>
  skyRows(r, id, "今日・明日（3 時間ごと）", data, at, [0, 1].flatMap((n) => HOURS.map((h): [string, string] => [`${dayName(n)} ${h} 時`, `datetime(${dayAt(n)}, '+${h} hours')`])), "雲量の予報を 3 時間ごとに表示（時刻は画面の時刻の表示の時間帯）");

/** 雲量の移り変わり: 今から 3 時間ごとに、今日を入れて HOURLY_DAYS 日。地域の平均なので、1 つ選べばその地域の値。 */
function trend(id: string, data: string, at: At): Panel {
  return panel(id, "chart", "雲量の移り変わり", at, {
    data, link: "filter", text: `WITH RECURSIVE h(n) AS (SELECT CAST(strftime('%H', NOW()) AS INTEGER) / 3 * 3 UNION ALL SELECT n + 3 FROM h WHERE n < ${HOURLY_DAYS * 24 - 3}),
t AS (SELECT datetime(DATE(NOW()), '+' || n || ' hours') AS d FROM h)
SELECT CAST(strftime('%d', t.d) AS INTEGER) || ' 日 ' || CAST(strftime('%H', t.d) AS INTEGER) || ' 時' AS "日時", ROUND(AVG(CLOUD_COVER(a."SHAPE", t.d))) AS "雲量（%）"
FROM t CROSS JOIN ${q(data)} a GROUP BY t.d ORDER BY t.d`,
    chart: { kind: "bar", x: "日時", ys: ["雲量（%）"], color: "", colors: { "雲量（%）": "#94a3b8" }, opts: { orient: "v" } },
    rules: [{ column: "雲量（%）", op: "<=", value: String(CLEAR), color: "#f59e0b", background: "" }],
    empty: "関心地域なし", note: `現在から明後日の終わりまでの雲量の予報を 3 時間ごとに表示。地域の平均（地域を 1 つ選択すると、その地域の値）。橙は晴れ（雲量 ${CLEAR} % 以下）`,
  });
}

/** 次に晴れる日と、最も雲の少ない日（今日から SKY_DAYS 日の中）。晴れる日の早い順。 */
function clearDay(r: Resolver, id: string, data: string, at: At): Panel {
  const [name, key] = [q(r.col(AREA, "name")), q(r.col(AREA, "id"))];
  const label = `CAST(substr(d, 6, 2) AS INTEGER) || '/' || CAST(substr(d, 9, 2) AS INTEGER) || '（' || substr('日月火水木金土', strftime('%w', d) + 1, 1) || '） ' || ${skyText("c")}`;
  return panel(id, "table", "次に晴れる日", at, {
    data, text: `WITH RECURSIVE k(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM k WHERE n < ${SKY_DAYS - 1}),
w AS (SELECT a."OBJECTID" AS oid, a.${name}, a.${key}, ${dayAt("k.n")} AS d, CLOUD_COVER(a."SHAPE", ${dayAt("k.n")}) AS c FROM ${q(data)} a CROSS JOIN k),
s AS (SELECT *, ${label} AS t,
  ROW_NUMBER() OVER (PARTITION BY oid ORDER BY c > ${CLEAR}, d) AS first, -- ${CLEAR}: 晴れとみなす雲量（%）
  ROW_NUMBER() OVER (PARTITION BY oid ORDER BY c, d) AS best
  FROM w WHERE c IS NOT NULL)
SELECT ${name} AS "地名", COALESCE(MAX(CASE WHEN first = 1 AND c <= ${CLEAR} THEN t END), 'なし') AS "次に晴れる日",
  MAX(CASE WHEN best = 1 THEN t END) AS "最も雲の少ない日", ${key}
FROM s GROUP BY oid ORDER BY MIN(CASE WHEN c <= ${CLEAR} THEN d END) NULLS LAST, MIN(c), 1`,
    empty: "予報なし", note: `今日から ${SKY_DAYS} 日の、日中の雲量の予報から判定。晴れは雲量 ${CLEAR} % 以下（「編集」の問いの数値で変更可能）。「なし」は、この間に晴れる日なし`,
  });
}

export const WEATHER_TEMPLATES: Template[] = [
  {
    id: "weather", title: "天気ボード", needs: [AREA],
    description: "関心地域の天気を 1 画面に表示。今日の天気アイコンと雲の動きの地図、週間・3 時間ごとの天気、雲量の移り変わり、次に晴れる日。地域を選択すると、その地域に絞り込み。大画面にも対応",
    make: (r) => {
      const areas = interestData(r);
      const d = areas.name;
      // 地域を選んでも寄らない（まわりの雲の動きが見えるまま）。地名はどの縮尺でも
      const map = skyMap(r, "t2", d, [0, 0, 5, 11]);
      return {
        title: "天気ボード", description: "関心地域の雲量の予報を天気アイコンで（雨・雪・気温はなし）", period: "",
        sky: SKY_SETS.find(([name]) => name === "天気の絵")![1], refresh: 30,
        data: [areas], links: [],
        panels: [
          treeAt("t1", "地域", "area", d, ["id", "name"].filter((x) => has(r, AREA, x)).map((x) => r.col(AREA, x))),
          { ...map, title: "今日の天気", map: map.map.map((x) => ({ ...x, label: { text: "{地名}", from: 0 } })), mapOpts: { ...map.mapOpts!, follow: false } },
          viewAt("t3", "cloud_map", [0, 11, 5, 4], "", "", undefined, { title: "雲の動き" }),
          ...tabs([week(r, "t4", d, [5, 0, 7, 7]), hours(r, "t5", d, [5, 0, 7, 7])]),
          trend("t6", d, [5, 7, 7, 4]),
          clearDay(r, "t7", d, [5, 11, 4, 4]),
          viewAt("t8", "clock", [9, 11, 3, 4], "", "", { clocks: [{ zone: "Asia/Tokyo" }, { zone: "UTC" }] }),
        ],
      };
    },
  },
];
