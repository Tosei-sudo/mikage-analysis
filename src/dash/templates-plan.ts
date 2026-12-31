// テンプレート「撮像計画」（2026-12-22）: 今日・明日の撮像予定・次に撮れる機会・撮像依頼の状況・年間撮像上限。
// 予定・依頼・上限の表を、撮像計画の表示の部品（雲量マップ・次に撮れる日・撮像の機会・衛星パス・上限シミュレーション）と並べる。
// 撮像の結果と上限の数え方は MIKAGE と同じ（QGIS_SKYWATCH の mikage/core/request/quota.py。ページの中では src/request/quota.ts）。DOM なし（単体テストが読む）。
import { quoteName } from "../sql/text";
import type { DataLink } from "./link";
import type { CellRule, DataDef, Panel } from "./model";
import { REQUEST_COLORS, overlaySpec } from "./overlays";
import { satStatusData, satStatusPanel } from "./satstatus";
import { type Resolver, SATELLITE_TABLES, type Template, chart, count, panel, satelliteData } from "./templates";
import { type At, REQ, across, has, inputAt, link, tabs, topList, treeAt, viewAt } from "./templates-parts";

const q = quoteName;
const SHOT = "TBL_REQUEST_SHOT";
const HISTORY = "TBL_REQUEST_HISTORY";
const QUOTA = "TBL_IMAGING_QUOTA";
const AREA = "TBL_NAMED_AREA";
const SAT = "TBL_SATELLITE";

/** 撮像の結果の色（済んだものは緑、見込みは青、撮れなかったものは赤、履歴なしは灰）。 */
export const SHOT_COLORS: Record<string, string> = { 撮像済み: "#16a34a", 見込み: "#2563eb", 未撮像: "#dc2626", 不採用: "#f97316", 履歴なし: "#9ca3af" };

/** 日本時間の今日（対象日 TARGET_DAY は日本時間の日。時刻の表示の設定によらない）。 */
const TODAY = "date('now', '+9 hours')";

/** 表の列（なければ NULL）。 */
const col = (r: Resolver, kind: string, alias: string) => (role: string) => (has(r, kind, role) ? `${alias}.${q(r.col(kind, role))}` : "NULL");

/** 撮像の範囲 s に出力履歴 h を付ける（1 つの撮像に依頼の数だけ行が付くので、撮像ごとにまとめる）。 */
const historyJoin = (r: Resolver) => (r.has(HISTORY) ? `\nLEFT JOIN ${r.table(HISTORY)} h ON h.${q(r.col(HISTORY, "shotId"))} = s.${q(r.col(SHOT, "shotId"))}` : "");

/**
 * 撮像の結果（MIKAGE の年間撮像上限と同じ）: 撮像の範囲に結果（撮像済み・未撮像）があればそれ。なければ出力履歴の採用の行に撮像済みが
 * あれば撮像済み、すべて未撮像か不採用なら未撮像・不採用、ほかは見込み。採用の行がなければ不採用（履歴に行なしは履歴なし）。
 */
function shotState(r: Resolver): string {
  const own = col(r, SHOT, "s")("captured");
  if (!r.has(HISTORY)) return `CASE WHEN ${own} IN ('撮像済み', '未撮像') THEN ${own} ELSE '見込み' END`;
  const h = col(r, HISTORY, "h");
  const any = (...conds: string[]) => `MAX(${[`${h("result")} = '採用'`, ...conds].join(" AND ")}) = 1`;
  return `CASE WHEN ${own} IN ('撮像済み', '未撮像') THEN ${own}
  WHEN ${any()} THEN CASE
    WHEN ${any(`${h("captured")} = '撮像済み'`)} THEN '撮像済み'
    WHEN ${any(`COALESCE(${h("captured")}, '') <> '未撮像'`, `COALESCE(${h("adoption")}, '') <> '不採用'`)} THEN '見込み'
    WHEN ${any(`${h("captured")} = '未撮像'`)} THEN '未撮像' ELSE '不採用' END
  WHEN COUNT(${h("shotId")}) > 0 THEN '不採用' ELSE '履歴なし' END`;
}

/** 対象日のおおまかな範囲（日時の列。サーバーで絞る分。ちょうどの日は対象日の文字で。列が空の行は残す）。 */
function roughDays(r: Resolver, from: string, to = ""): string {
  const c = col(r, SHOT, "s")("targetDate");
  if (c === "NULL") return "";
  return ` AND (${c} IS NULL OR ${c} >= ${from})${to ? ` AND (${c} IS NULL OR ${c} < ${to})` : ""}`;
}

// ---- 年間撮像上限 --------------------------------------------------------------------------------------

const quotaLabel = (r: Resolver) => {
  const c = col(r, QUOTA, "q");
  return `${c("sensor")} || '（' || COALESCE(NULLIF(TRIM(${c("mode")}), ''), '全モード') || '）'`;
};

/**
 * データ「年間撮像上限」: 上限 1 つが 1 行。年は今日の入る年（始まりの月から 12 か月。月が 1〜12 でなければ 1 月から）、当初の消費は数え始める日が
 * その年に入るときだけ。
 */
function quotaData(r: Resolver, name: string): DataDef {
  const c = col(r, QUOTA, "q");
  return {
    name, lang: "sql", key: "上限の番号", time: "-",
    text: `SELECT "上限の番号", "上限", "年の枚数", "年の始め", "次の年の始め",
  CASE WHEN "数え始める日" >= "年の始め" AND "数え始める日" < "次の年の始め" THEN "数え始める日" ELSE "年の始め" END AS "数え始め",
  CASE WHEN "数え始める日" >= "年の始め" AND "数え始める日" < "次の年の始め" THEN "当初の消費" ELSE 0 END AS "当初の消費", "メモ"
FROM (SELECT *, date("年の始め", '+1 year') AS "次の年の始め"
  FROM (SELECT *, date(${TODAY}, 'start of year', ("月" - 1) || ' months', CASE WHEN "月" > CAST(strftime('%m', ${TODAY}) AS INTEGER) THEN '-1 years' ELSE '0 years' END) AS "年の始め"
    FROM (SELECT q."OBJECTID" AS "上限の番号", ${quotaLabel(r)} AS "上限", ${c("limit")} AS "年の枚数",
      CASE WHEN ${c("startMonth")} BETWEEN 1 AND 12 THEN CAST(${c("startMonth")} AS INTEGER) ELSE 1 END AS "月",
      COALESCE(${c("initialUsed")}, 0) AS "当初の消費", substr(${c("countFrom")}, 1, 10) AS "数え始める日", ${c("note")} AS "メモ"
      FROM ${r.table(QUOTA)} q WHERE COALESCE(${c("sensor")}, '') <> '')))`,
  };
}

/**
 * データ「数える撮像」: 上限と、それに数える撮像（センサーか衛星の名前とモードが合う撮像の範囲）の組ごとに 1 行。1 年分を読めるように
 * 直近 13 か月（上限の年の中のものだけを数えるのは COUNTED）。
 */
function quotaShots(r: Resolver, name: string): DataDef {
  const c = col(r, QUOTA, "q");
  const s = col(r, SHOT, "s");
  const scenes = `MAX(0, COALESCE(${s("scenes")}, 0))`;
  return {
    name, lang: "sql", key: "", time: "-",
    text: `SELECT q."OBJECTID" AS "上限の番号", ${quotaLabel(r)} AS "上限", substr(${s("day")}, 1, 10) AS "対象日", substr(${s("day")}, 1, 7) AS "月",
  ${s("satellite")} AS "衛星", ${s("team")} AS "チーム", ${scenes} - MIN(${scenes}, COALESCE(${s("uncounted")}, 0)) AS "枚数",
  ${shotState(r)} AS "結果"
FROM ${r.table(SHOT)} s JOIN ${r.table(QUOTA)} q
  ON NAME_KEY(${c("sensor")}) <> '' AND NAME_KEY(${c("sensor")}) IN (NAME_KEY(${s("sensor")}), NAME_KEY(${s("satellite")}))
  AND (COALESCE(NAME_KEY(${c("mode")}), '') = '' OR NAME_KEY(${c("mode")}) = NAME_KEY(${s("mode")}))${historyJoin(r)}
WHERE ${s("day")} >= date('now', '-13 months')${roughDays(r, "date('now', '-13 months')")}
GROUP BY q."OBJECTID", s."OBJECTID"`,
  };
}

/** 上限 a の年に数える撮像 b。 */
const COUNTED = `b."上限の番号" = a."上限の番号" AND b."対象日" >= a."数え始め" AND b."対象日" < a."次の年の始め"`;

/** 残りが年の枚数の 1 割以下は「残りわずか」、ペース（使った割合 ÷ 年の過ぎた割合）が 110% を超えたら「ペースより早い」（MIKAGE と同じ境目）。 */
const QUOTA_RULES: CellRule[] = [["上限超過", "#fee2e2"], ["残りわずか", "#ffedd5"], ["ペースより早い", "#fef9c3"]].map(([value, background]) => ({ column: "状態", op: "=", value, color: "", background, row: true }));

/** 上限ごとの消費・見込み・残り・ペース。 */
const quotaUsage = (quota: string, shots: string) => `WITH u AS (
  SELECT a."上限の番号", a."上限", a."年の枚数" AS n, a."年の始め", a."次の年の始め",
    a."当初の消費" + COALESCE(SUM(CASE WHEN b."結果" = '撮像済み' THEN b."枚数" END), 0) AS used,
    COALESCE(SUM(CASE WHEN b."結果" = '見込み' THEN b."枚数" END), 0) AS pending,
    MIN(1.0, (julianday(${TODAY}) - julianday(a."年の始め") + 1) / (julianday(a."次の年の始め") - julianday(a."年の始め"))) AS gone
  FROM ${q(quota)} a LEFT JOIN ${q(shots)} b ON ${COUNTED}
  GROUP BY a."上限の番号"
), p AS (SELECT *, n - used - pending AS rest, (used + pending) * 1.0 / NULLIF(n, 0) AS share FROM u)
SELECT "上限", used AS "消費", pending AS "見込み", rest AS "残り", n AS "年の枚数",
  ROUND(share * 100, 1) AS "使った割合（%）", ROUND(gone * 100, 1) AS "年の過ぎた割合（%）", ROUND(share / MAX(gone, 1.0 / 12) * 100) AS "ペース（%）",
  CASE WHEN n IS NULL THEN '上限なし' WHEN rest < 0 THEN '上限超過' WHEN rest <= n * 0.1 THEN '残りわずか'
    WHEN share / MAX(gone, 1.0 / 12) > 1.1 THEN 'ペースより早い' ELSE '順調' END AS "状態",
  "年の始め" || '〜' || date("次の年の始め", '-1 day') AS "年"
FROM p ORDER BY "上限"`;

/** 上限の年の 12 か月 × 上限ごとの消費（撮像済みの枚数。撮像のない月も 0 で）。 */
const quotaMonths = (quota: string, shots: string) => `WITH RECURSIVE k(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM k WHERE i < 11)
SELECT substr(date(a."年の始め", k.i || ' months'), 1, 7) AS "月", a."上限", COALESCE(SUM(CASE WHEN b."結果" = '撮像済み' THEN b."枚数" END), 0) AS "消費"
FROM ${q(quota)} a CROSS JOIN k LEFT JOIN ${q(shots)} b ON ${COUNTED} AND b."月" = substr(date(a."年の始め", k.i || ' months'), 1, 7)
GROUP BY a."上限の番号", k.i ORDER BY 1, 2`;

/** データ「関心地域」: 共有の関心地域（使っているもの）。1 件が 1 行、範囲付き。 */
export function interestData(r: Resolver): DataDef {
  const c = (role: string) => q(r.col(AREA, role));
  const cols = ["id", "name", "kind", "country", "parent", "category", "use", "ownerGroup", "note"].filter((x) => has(r, AREA, x)).map(c);
  const where = [has(r, AREA, "active") ? `COALESCE(${c("active")}, 1) <> 0` : "", has(r, AREA, "use") ? `${c("use")} IN ('関心地域', '両方')` : ""].filter(Boolean).join(" AND ");
  return { name: "関心地域", lang: "sql", text: `SELECT "OBJECTID", ${cols.join(", ")}, "SHAPE" FROM ${r.table(AREA)}${where ? ` WHERE ${where}` : ""}`, key: r.col(AREA, "id"), time: "-" };
}

// ---- 天気アイコン（「パネルを追加 ▸ MIKAGE ▸ 天気アイコン」） ------------------------------------------------

/** 天気の表の日数（今日から）。 */
export const SKY_DAYS = 7;
const DAY_NAMES = ["今日", "明日", "明後日"];
/** 天気の表の日の見出し（今日から n 日後）。 */
export const dayName = (n: number) => DAY_NAMES[n] ?? `${n} 日後`;
const dayAfter = (n: number) => (n ? `DATE(NOW(), '+${n} day')` : "DATE(NOW())");
const areaName = (r: Resolver) => `${q(r.col(AREA, "name"))} AS "地名"`;

/** 関心地域ごとの、今日から SKY_DAYS 日の天気アイコン（1 地域 1 行。日中の雲量の平均から）。 */
export function skyTable(r: Resolver, id: string, data: string, at: At): Panel {
  const days = Array.from({ length: SKY_DAYS }, (_x, n) => `CLOUD_ICON(CLOUD_COVER("SHAPE", ${dayAfter(n)})) AS "${dayName(n)}"`);
  return panel(id, "table", "関心地域の天気", at, {
    data, text: `SELECT ${areaName(r)},\n  ${days.join(",\n  ")},\n  ${q(r.col(AREA, "id"))}\nFROM ${q(data)} ORDER BY 1`,
    empty: "関心地域なし", note: "その地点の日中（9・12・15 時）の雲量の予報の平均を、段ごとのアイコンで表示（段とアイコンは「設定…」の「天気アイコン」で変更可能）。雨・雪の区別なし",
  });
}

/** 関心地域の今日の天気アイコンを置いた地図。 */
export function skyMap(r: Resolver, id: string, data: string, at: At): Panel {
  return panel(id, "map", "関心地域の天気（今日）", at, {
    data, text: `SELECT ${areaName(r)}, CLOUD_COVER("SHAPE", ${dayAfter(0)}) AS "雲量",\n  CLOUD_ICON(CLOUD_COVER("SHAPE", ${dayAfter(0)})) AS "天気", ${q(r.col(AREA, "id"))}, "SHAPE"\nFROM ${q(data)}`,
    map: [{ ...overlaySpec("天気", "point", "天気", {}, 1), label: { text: "{地名}", from: 1500 } }], mapOpts: { popup: true, legend: true, scale: true, follow: true },
    note: "その地点の今日の日中（9・12・15 時）の雲量の予報の平均。段とアイコンは「設定…」の「天気アイコン」で変更可能",
  });
}

export const PLAN_TEMPLATES: Template[] = [
  {
    id: "shotPlan", title: "今日・明日の撮像予定", needs: [SHOT], uses: [HISTORY, ...SATELLITE_TABLES],
    description: "今日と明日に撮像する範囲の地図と雲量の予報、衛星ごとの本数、通過時刻順の一覧、衛星の障害を表示。日・衛星・チームで絞り込み",
    make: (r) => {
      const d = "撮像予定";
      const s = col(r, SHOT, "s");
      const id = r.col(SHOT, "shotId");
      const sat = r.col(SHOT, "satellite");
      const pass = q(r.col(SHOT, "passTime"));
      const team = has(r, SHOT, "team") ? r.col(SHOT, "team") : "";
      const day = `substr(${s("day")}, 1, 10)`;
      const roles = ["shotId", "satellite", "passTime", "sensor", "mode", "offNadir", "orbitDir", "lookSide", "scenes", "count", "names", "team"].filter((x) => has(r, SHOT, x));
      const data: DataDef[] = [{
        name: d, lang: "sql", key: id, time: "-", reload: 600,
        text: `SELECT CASE WHEN ${day} = ${TODAY} THEN '今日' ELSE '明日' END AS "日", ${roles.map(s).join(", ")},
  ${shotState(r)} AS "結果", s."SHAPE"
FROM ${r.table(SHOT)} s${historyJoin(r)}
WHERE ${day} IN (${TODAY}, date(${TODAY}, '+1 day'))${roughDays(r, "date('now', '-1 day')", "date('now', '+3 days')")}
GROUP BY s."OBJECTID"`,
      }];
      const links: DataLink[] = [];
      const outage = "衛星の状況";
      if (r.has(SAT)) {
        data.push(satStatusData(r, outage));
        links.push(link(d, sat, outage, "衛星"));
      }
      const list = ([["satellite", "衛星"], ["mode", "モード"], ["offNadir", "オフナディア角"], ["orbitDir", "軌道方向"], ["lookSide", "撮像方向"], ["scenes", "シーン数"], ["names", "依頼"], ["team", "チーム"]] as const).filter(([x]) => has(r, SHOT, x));
      return {
        title: "今日・明日の撮像予定", description: "書き出した撮像計画の今日・明日の分（対象日は日本時間）", period: "",
        data, links,
        panels: [
          topList("t1", "日", d, "日"),
          treeAt("t3", "衛星", "satellite", d, [sat]),
          ...(team ? [treeAt("t4", "チーム", "team", d, [team])] : []),
          panel("t2", "map", "撮像範囲", [0, 0, 7, 10], {
            data: d, text: `SELECT * FROM ${q(d)}`, map: [overlaySpec("撮像範囲", "area", "結果", SHOT_COLORS, 0.6)], mapOpts: { popup: true, legend: true, scale: true, follow: true },
          }),
          panel("t5", "chart", "衛星ごとの本数", [7, 0, 5, 5], {
            data: d, text: `SELECT ${q(sat)}, ${["今日", "明日"].map((x) => `SUM("日" = '${x}') AS "${x}"`).join(", ")} FROM ${q(d)} GROUP BY 1 ORDER BY 1`,
            chart: { kind: "bar", x: sat, ys: ["今日", "明日"], color: "", opts: { stack: "stack", labels: true } }, empty: "今日・明日の撮像予定なし",
          }),
          viewAt("t6", "cloud_map", [7, 5, 5, 5]),
          ...across([0, 10, 12, 7], [
            [8, (at) => panel("t7", "table", "通過時刻順の一覧", at, {
              data: d, text: `SELECT "日", substr(${pass}, 1, 16) AS "通過時刻", ${list.map(([x, label]) => `${q(r.col(SHOT, x))} AS ${q(label)}`).join(", ")}, "結果", ${q(id)} FROM ${q(d)} ORDER BY ${pass}`,
              empty: "今日・明日の撮像予定なし",
            })],
            r.has(SAT) ? [4, (at) => satStatusPanel("t8", outage, at)] : null,
          ]),
        ],
      };
    },
  },
  {
    id: "nextChance", title: "次に撮れる機会", needs: [AREA, SAT], uses: SATELLITE_TABLES.filter((x) => x !== SAT),
    description: "共有の関心地域ごとに次に撮れる日を光学・SAR に分けて表示。地域を選択すると、この先の撮像の機会を衛星 × 時刻で表示。衛星の現在の地上軌跡も表示",
    make: (r) => {
      const areas = interestData(r);
      const d = areas.name;
      const name = q(r.col(AREA, "name"));
      const sats = "衛星";
      return {
        title: "次に撮れる機会", description: "地域ごとの次の撮像の時期（MIKAGE の撮像計画と同じ計算）", period: "",
        data: [areas, satelliteData(r, sats)],
        links: [],
        panels: [
          treeAt("t1", "衛星（衛星パス）", "satellite", sats, ["衛星"]),
          treeAt("t3", "地域", "area", d, ["id", "name"].filter((x) => has(r, AREA, x)).map((x) => r.col(AREA, x)), [0, 0, 3, 19]),
          panel("t2", "map", "関心地域", [3, 0, 5, 10], {
            data: d, text: `SELECT * FROM ${q(d)}`, map: [{ ...overlaySpec("関心地域", "area", "", {}, 0.25), icon: { color: "#2563eb" } }], mapOpts: { popup: true, legend: true, scale: true, follow: true },
          }),
          viewAt("t4", "next_shot", [8, 0, 4, 10], d, "", undefined, { text: `SELECT * FROM ${q(d)} ORDER BY ${name}` }),
          // 衛星パスは地図を世界の広さに広げるので、タブを開いたときだけ
          ...tabs([viewAt("t5", "plan_access", [3, 10, 9, 9], d), viewAt("t6", "sat_pass", [3, 10, 9, 9], sats)]),
        ],
      };
    },
  },
  {
    id: "requestFlow", title: "撮像依頼の状況", needs: [REQ], uses: [HISTORY],
    description: "撮像依頼の進み（出力・採用・撮像）、チームごと・区分ごとの件数、期限が近い依頼、依頼の範囲を表示。チーム・区分・状態で絞り込み",
    make: (r) => {
      const d = "撮像依頼";
      const c = (role: string) => q(r.col(REQ, role));
      const h = (role: string) => col(r, HISTORY, "h")(role);
      const status = has(r, REQ, "status") ? r.col(REQ, "status") : "";
      const category = has(r, REQ, "category") ? r.col(REQ, "category") : "";
      const team = r.col(REQ, "group");
      const flow = r.has(HISTORY);
      // 進み: 出力 = 出力履歴に採用の行、採用 = 撮像する側の採用（撮像済みも）、撮像 = 撮像済みか画像あり
      const shot = `(${h("captured")} = '撮像済み' OR COALESCE(${h("imageId")}, '') <> '')`;
      const stages = ["撮像依頼", "出力", "採用", "撮像"];
      const gone = has(r, REQ, "deleted") ? ` WHERE d.${c("deleted")} IS NULL` : "";
      const data: DataDef = {
        name: d, lang: "sql", key: r.col(REQ, "id"), time: "-",
        text: flow ? `SELECT d.*, 1 AS "撮像依頼", COUNT(${h("requestId")}) > 0 AS "出力",
  COALESCE(MAX(${h("adoption")} = '採用' OR ${shot}), 0) AS "採用", COALESCE(MAX(${shot}), 0) AS "撮像"
FROM ${r.table(REQ)} d LEFT JOIN ${r.table(HISTORY)} h ON ${h("requestId")} = d.${c("id")} AND ${h("result")} = '採用'${gone}
GROUP BY d."OBJECTID"` : `SELECT d.* FROM ${r.table(REQ)} d${gone}`,
      };
      const active = status ? `COALESCE(${q(status)}, '有効') = '有効' AND ` : "";
      const byState = (id: string, title: string, column: string, at: At) => panel(id, "chart", title, at, {
        data: d, text: `SELECT COALESCE(${q(column)}, '（なし）') AS ${q(column)}, ${status ? `${q(status)}, ` : ""}COUNT(*) AS "件数" FROM ${q(d)} GROUP BY 1${status ? ", 2" : ""} ORDER BY 3 DESC`,
        chart: { ...chart("bar"), x: column, ys: ["件数"], color: status, ...(status ? { colors: REQUEST_COLORS, opts: { stack: "stack", orient: "h" } } : {}) },
      });
      const list = ([["name", "依頼"], ["managementNo", "管理番号"], ["group", "チーム"], ["category", "区分"]] as const).filter(([x]) => has(r, REQ, x));
      const step = flow ? `, CASE WHEN "撮像" THEN '撮像' WHEN "採用" THEN '採用' WHEN "出力" THEN '出力' ELSE '出力なし' END AS "進み"` : "";
      return {
        title: "撮像依頼の状況", description: "依頼の進みと、期限が近い依頼", period: "",
        data: [data], links: [],
        panels: [
          treeAt("t1", "チーム", "team", d, [team]),
          ...(category ? [topList("t3", "区分", d, category)] : []),
          ...(status ? [topList("t4", "状態", d, status)] : []),
          ...across([0, 0, 12, 7], [
            flow ? [5, (at) => panel("t5", "chart", "依頼の進み", at, {
              data: d, link: "filter", build: count({ records: true }), chart: { kind: "funnel", x: stages[0], ys: [], color: "", levels: stages.slice(1) },
              note: "撮像依頼 → 出力（撮像計画のファイルに出力）→ 採用（撮像する側が採用）→ 撮像（撮像済みか画像あり）の件数。右は前の段から進まなかった数。押すとその依頼を選択",
            })] : null,
            [4, (at) => byState("t6", "チームごとの件数", team, at)],
            category ? [3, (at) => byState("t7", "区分ごとの件数", category, at)] : null,
          ]),
          panel("t2", "table", "期限が近い依頼", [0, 7, 7, 8], {
            data: d, text: `SELECT ${list.map(([x, label]) => `${c(x)} AS ${q(label)}`).join(", ")}, substr(${c("end")}, 1, 16) AS "期限", CAST(DAYS_BETWEEN(NOW(), ${c("end")}) AS INTEGER) AS "残り日数"${step}, ${c("id")}
FROM ${q(d)} WHERE ${active}${c("end")} >= NOW() ORDER BY ${c("end")} LIMIT 200`,
            rules: [["3", "#fee2e2"], ["7", "#fef3c7"]].map(([value, background]) => ({ column: "残り日数", op: "<" as const, value, color: "", background, row: true })),
            empty: "期限のある有効な依頼なし", note: "有効な依頼を期限の早い順に 200 件まで（残り 3 日を切ったものは赤、7 日を切ったものは黄）",
          }),
          panel("t8", "map", "依頼の範囲", [7, 7, 5, 8], {
            data: d, text: `SELECT * FROM ${q(d)}`, map: [overlaySpec("撮像依頼", "area", status, REQUEST_COLORS, 0.35)], mapOpts: { popup: true, legend: true, scale: true, follow: true },
          }),
        ],
      };
    },
  },
  {
    id: "quotaYear", title: "年間撮像上限", needs: [QUOTA], uses: [SHOT, HISTORY, REQ],
    description: "上限ごとの消費・見込み・残りとペース、チームの配分、月ごとの消費、上限シミュレーションを表示。上限を選択すると、その上限に絞り込み",
    make: (r) => {
      const a = "年間撮像上限";
      const b = "数える撮像";
      const used = r.has(SHOT);
      return {
        title: "年間撮像上限", description: "現在の年の枚数の使用状況と、この先の見通し（MIKAGE の年間撮像上限と同じ数え方）", period: "",
        data: [quotaData(r, a), ...(used ? [quotaShots(r, b)] : [])],
        links: used ? [link(a, "上限の番号", b, "上限の番号")] : [],
        panels: [
          topList("t1", "上限", a, "上限"),
          ...across([0, 0, 12, 10], [
            [6, (at) => inputAt("t2", "quota", at)],
            used ? [6, ([x, y, w]) => panel("t3", "chart", "上限ごとの消費・見込み・残り", [x, y, w, 5], {
              data: a, text: `SELECT "上限", "消費", "見込み", MAX(0, COALESCE("残り", 0)) AS "残り" FROM (${quotaUsage(a, b)})`,
              chart: { kind: "bar", x: "上限", ys: ["消費", "見込み", "残り"], color: "", colors: { 消費: "#16a34a", 見込み: "#60a5fa", 残り: "#d1d5db" }, opts: { stack: "stack", orient: "h", labels: true } },
              note: "消費: 当初の消費と撮像済みの枚数、見込み: 書き出し後で結果待ちの枚数（どちらも数えない枚数を除く）。年の枚数のない上限は残りなし",
            })] : null,
          ]),
          ...(used ? [
            panel("t4", "chart", "月ごとの消費", [6, 5, 6, 5], {
              data: b, text: quotaMonths(a, b), chart: { kind: "bar", x: "月", ys: ["消費"], color: "上限", opts: { stack: "stack", orient: "v" } },
              note: "撮像済みの枚数（数えない枚数を除く）を対象日の月ごとに集計。当初の消費は含まない",
            }),
            panel("t5", "table", "上限ごとのペース", [0, 10, 12, 5], { data: a, text: quotaUsage(a, b), rules: QUOTA_RULES, note: "ペース: 使用した割合（見込みも含む）÷ 年の経過した割合。110% を超えるとペースより早い、残りが 1 割以下は残りわずか" }),
          ] : []),
          ...(r.has(REQ) ? [viewAt("t6", "limit_sim", [0, used ? 15 : 10, 12, 11])] : []),
        ],
      };
    },
  },
];
