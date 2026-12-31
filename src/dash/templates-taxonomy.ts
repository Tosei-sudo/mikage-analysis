// テンプレート「分類体系と活動の棚卸し」（2026-12-26 tsudo「ユーザーが増えてきて…分類体系や活動のリストがカオスになってきた」）: 使っていない・
// 似た名前・1 チームだけが使う分類と活動を、件数と最後に記録した日で並べる。読むだけ（直すのは MIKAGE の「分類体系の編集」）。DOM なし（単体テストが読む）。
import { quoteName } from "../sql/text";
import type { DataLink } from "./link";
import type { CellRule, DataDef, Panel } from "./model";
import { type Resolver, type Template, chart, count, notDeleted, panel } from "./templates";
import { OBS, has, listSql, link, topList } from "./templates-parts";

const q = quoteName;
const TAXONOMY = "TBL_TAXONOMY";
const USERS = "TBL_USERS";

/** この日数より前から記録がなければ「使っていない」（1 年・90 日）。追加からこの日数（90 日）までの分類は、まだ記録がなくても「未使用」にしない。 */
const [LONG, SOME] = [365, 90];
/** この似方（NAME_SIMILAR、0〜100）から「似た名前」に。 */
const ALIKE = 60;
/** どの大分類にもあってよい名前（同じ名前の組に入れない）。 */
const COMMON = ["その他", "不明", "未分類"];

/** 使用状況（この順・この色）。 */
export const USE_COLORS: Record<string, string> = { 未使用: "#dc2626", "1 年以上なし": "#f59e0b", "90 日以上なし": "#fcd34d", 追加したばかり: "#94a3b8", 使用中: "#2563eb" };
const USE = Object.keys(USE_COLORS);
const useSql = (n: string, last: string, made = "") => `CASE WHEN COALESCE(${n}, 0) = 0 THEN ${made ? `CASE WHEN DAYS_BETWEEN(${made}, NOW()) < ${SOME} THEN '追加したばかり' ELSE '未使用' END` : "'未使用'"}
    WHEN DAYS_BETWEEN(${last}, NOW()) >= ${LONG} THEN '1 年以上なし' WHEN DAYS_BETWEEN(${last}, NOW()) >= ${SOME} THEN '90 日以上なし' ELSE '使用中' END`;
const USE_RULES: CellRule[] = [
  { column: "使用状況", op: "=", value: "未使用", color: "#b91c1c", background: "#fee2e2" },
  { column: "使用状況", op: "=", value: "1 年以上なし", color: "", background: "#fef3c7" },
  { column: "使用状況", op: "=", value: "90 日以上なし", color: "", background: "#fef9c3" },
];

/** 道筋「船舶 > 貨物船」の大分類・末の名前。 */
const topOf = (path: string) => `TRIM(SUBSTR(${path}, 1, INSTR(${path} || ' >', ' >') - 1))`;
const leafOf = (path: string) => `REPLACE(${path}, RTRIM(${path}, REPLACE(${path}, '>', '')), '')`;

/** 問いの頭: 分類（cls）と、記録を種別・活動・人ごとに数えたもの（used。path は記録の分類の道筋）。 */
function baseSql(r: Resolver): string {
  const t = (role: string) => `t.${q(r.col(TAXONOMY, role))}`;
  const o = (role: string) => `o.${q(r.col(OBS, role))}`;
  const byId = has(r, OBS, "classId") && has(r, TAXONOMY, "id");
  const at = has(r, OBS, "created") ? `COALESCE(${o("created")}, ${o("imageTime")})` : o("imageTime");
  const deleted = has(r, OBS, "deleted") ? ` WHERE ${o("deleted")} IS NULL` : "";
  const who = has(r, OBS, "recordedBy") ? o("recordedBy") : "NULL";
  const team = r.has(USERS) && has(r, USERS, "team") && has(r, OBS, "recordedBy");
  const u = (role: string) => `u.${q(r.col(USERS, role))}`;
  const named = (role: string) => `SELECT ${u(role)} AS name, NULLIF(${u("team")}, '') AS team FROM ${r.table(USERS)} u`;
  // 記録の分類: 種別が今の分類ならその分類、でなければ分類 ID の分類（MIKAGE と同じ）。kin は分類と、その下のどれかに記録のある道筋
  return `WITH cls AS (
  SELECT ${t("path")} AS path, ${byId ? t("id") : "NULL"} AS id FROM ${r.table(TAXONOMY)} t WHERE ${t("path")} <> '#諸元項目'
), seen AS (
  SELECT ${o("kind")} AS kind, ${byId ? o("classId") : "NULL"} AS id, ${o("activity")} AS act, ${who} AS who, COUNT(*) AS n, MAX(${at}) AS last
  FROM ${r.table(OBS)} o${deleted} GROUP BY 1, 2, 3, 4
)${team ? `, member AS (
  SELECT name, MIN(team) AS team FROM (${named("user")}${has(r, USERS, "recorder") ? ` UNION ALL ${named("recorder")}` : ""}) m GROUP BY 1
)` : ""}, used AS (
  SELECT COALESCE(k.path, i.path, s.kind) AS path, s.act, s.who, SUM(s.n) AS n, MAX(s.last) AS last${team ? ", COALESCE(m.team, 'チームなし') AS team" : ""}
  FROM seen s LEFT JOIN (SELECT DISTINCT path FROM cls) k ON k.path = s.kind
  LEFT JOIN (SELECT id, MIN(path) AS path FROM cls GROUP BY 1) i ON i.id = s.id${team ? " LEFT JOIN member m ON m.name = s.who" : ""} GROUP BY 1, 2, 3
), kin AS (
  SELECT c.path, k.path AS below FROM (SELECT DISTINCT path FROM cls) c JOIN (SELECT DISTINCT path FROM used) k ON k.path = c.path OR INSTR(k.path, c.path || ' > ') = 1
)`;
}

export const TAXONOMY_TEMPLATES: Template[] = [
  {
    id: "taxonomyReview", title: "分類体系と活動の棚卸し", needs: [TAXONOMY, OBS], uses: [USERS],
    description: "分類と活動の使用件数・最後に記録した日・使用者とチーム、似た名前の組、手入力の活動を一覧に表示。未使用の分類や重なっている分類を見つけ、統合するか残すかを判断する材料",
    make: (r) => {
      const [cls, act, alike, actAlike, obs] = ["分類", "活動一覧", "似た分類", "似た活動", "観測記録"];
      const base = baseSql(r);
      const team = r.has(USERS) && has(r, USERS, "team") && has(r, OBS, "recordedBy");
      const [path, id] = [r.col(TAXONOMY, "path"), r.col(TAXONOMY, "id")];
      const made = r.hasCol(TAXONOMY, "CREATED_DATE");
      const by = r.hasCol(TAXONOMY, "CREATED_USER");
      const people = `COUNT(DISTINCT u.who) AS "人"${team ? `, COUNT(DISTINCT u.team) AS "チーム数", REPLACE(GROUP_CONCAT(DISTINCT u.team ORDER BY u.team), ',', '、') AS "使用チーム"` : ""}`;
      const shown = team ? `"人", "チーム数", "使用チーム"` : `"人"`;
      const kinds = `${base}, total AS (SELECT k.path, SUM(u.n) AS n FROM kin k JOIN used u ON u.path = k.below GROUP BY 1)`;
      const word = `TRIM(CASE WHEN INSTR(REPLACE(j.value, '：', ':'), ':') > 0 THEN SUBSTR(j.value, INSTR(REPLACE(j.value, '：', ':'), ':') + 1) ELSE j.value END)`;
      const list = `t.${q(r.col(TAXONOMY, "activities"))}`;
      const clean = ["'\"', ''", "'\\', ''", "'、', ','", "CHAR(10), ','", "CHAR(13), ','"].reduce((x, y) => `REPLACE(${x}, ${y})`, list);
      const data: DataDef[] = [
        {
          name: cls, lang: "sql", key: "分類", time: "-",
          text: `${base}, sum AS (
  SELECT k.path, SUM(u.n) AS n, MAX(u.last) AS last, ${people} FROM kin k JOIN used u ON u.path = k.below GROUP BY 1
)
SELECT t.${q(path)}, ${has(r, TAXONOMY, "id") ? `t.${q(id)}, ` : ""}t.${q(path)} AS "分類", ${topOf(`t.${q(path)}`)} AS "大分類",
  ${useSql("s.n", "s.last", made ? `t."CREATED_DATE"` : "")} AS "使用状況",
  COALESCE(s.n, 0) AS "件数", SUBSTR(s.last, 1, 10) AS "最後の記録", ${shown},
  (SELECT COUNT(*) FROM cls b WHERE INSTR(b.path, t.${q(path)} || ' > ') = 1) AS "下の分類"${made ? `, t."CREATED_DATE" AS "追加した日"` : ""}${by ? `, t."CREATED_USER" AS "追加者"` : ""}
FROM ${r.table(TAXONOMY)} t LEFT JOIN sum s ON s.path = t.${q(path)} WHERE t.${q(path)} <> '#諸元項目'`,
        },
        {
          name: alike, lang: "sql", key: "", time: "-",
          text: `${kinds}, name AS (
  SELECT t.path, ${topOf("t.path")} AS top, TRIM(${leafOf("t.path")}) AS leaf, COALESCE(n.n, 0) AS n FROM cls t LEFT JOIN total n ON n.path = t.path
), pair AS (
  SELECT a.path AS a, b.path AS b, a.top, b.top AS top2, a.n AS an, b.n AS bn, NAME_SIMILAR(a.leaf, b.leaf) AS alike
  FROM name a JOIN name b ON a.path < b.path AND (a.top = b.top OR a.leaf = b.leaf)
  WHERE INSTR(b.path, a.path || ' > ') <> 1 AND a.leaf NOT IN (${COMMON.map((x) => `'${x}'`).join(", ")})
)
SELECT top AS "大分類", CASE WHEN alike = 100 THEN '同じ名前' ELSE '似た名前' END AS "重なり", alike AS "似方",
  CASE WHEN an >= bn THEN a ELSE b END AS "分類", MAX(an, bn) AS "件数", CASE WHEN an >= bn THEN b ELSE a END AS "似た分類", MIN(an, bn) AS "似た分類の件数"
FROM pair WHERE alike >= ${ALIKE}`,
        },
      ];
      if (has(r, TAXONOMY, "activities")) {
        // 分類の「活動」の欄（「停止: 停泊、錨泊、移動: 航行」）を 1 語ずつに。見出しは外す
        const words = `${base}, listed AS (
  SELECT ${topOf(`t.${q(path)}`)} AS top, ${word} AS word, COUNT(DISTINCT t.${q(path)}) AS classes
  FROM ${r.table(TAXONOMY)} t, json_each('["' || REPLACE(${clean}, ',', '","') || '"]') j WHERE COALESCE(${list}, '') <> '' GROUP BY 1, 2
), done AS (
  SELECT ${topOf("u.path")} AS top, TRIM(u.act) AS word, SUM(u.n) AS n, MAX(u.last) AS last, ${people}
  FROM used u WHERE COALESCE(TRIM(u.act), '') <> '' GROUP BY 1, 2
), word AS (
  SELECT top, word FROM listed WHERE word <> '' UNION SELECT top, word FROM done
)`;
        data.push({
          name: act, lang: "sql", key: "", time: "-",
          text: `${words}
SELECT w.top AS "大分類", w.word AS "活動",
  CASE WHEN l.word IS NOT NULL THEN '一覧にあり' WHEN w.top IN (SELECT top FROM listed) THEN '手入力' ELSE '一覧なし' END AS "一覧",
  ${useSql("d.n", "d.last")} AS "使用状況", COALESCE(d.n, 0) AS "件数", SUBSTR(d.last, 1, 10) AS "最後の記録", ${shown}
FROM word w LEFT JOIN listed l ON l.top = w.top AND l.word = w.word LEFT JOIN done d ON d.top = w.top AND d.word = w.word`,
        }, {
          name: actAlike, lang: "sql", key: "", time: "-",
          text: `${words}, name AS (
  SELECT w.top, w.word, COALESCE(d.n, 0) AS n FROM word w LEFT JOIN done d ON d.top = w.top AND d.word = w.word
)
SELECT a.top AS "大分類", NAME_SIMILAR(a.word, b.word) AS "似方", CASE WHEN a.n >= b.n THEN a.word ELSE b.word END AS "活動", MAX(a.n, b.n) AS "件数",
  CASE WHEN a.n >= b.n THEN b.word ELSE a.word END AS "似た活動", MIN(a.n, b.n) AS "似た活動の件数"
FROM name a JOIN name b ON a.top = b.top AND a.word < b.word WHERE NAME_SIMILAR(a.word, b.word) >= ${ALIKE}`,
        });
      }
      const acts = data.some((d) => d.name === act);
      const kind = r.col(OBS, "kind");
      data.push({ name: obs, lang: "sql", key: "OBJECTID", time: r.col(OBS, "imageTime"), text: `SELECT * FROM ${r.table(OBS)}${notDeleted(r, OBS)}` });
      const links: DataLink[] = [
        link(cls, path, obs, kind), link(cls, "大分類", alike, "大分類"),
        ...(acts ? [link(cls, "大分類", act, "大分類"), link(act, "大分類", actAlike, "大分類")] : []),
      ];
      const tile = (n: number, title: string, d: string, where: string, unit = ""): Panel => panel(`n${n}`, "number", title, [n * 2, 0, 2, 2], {
        data: d, text: `SELECT COUNT(*) AS "数" FROM ${q(d)}${where ? ` WHERE ${where}` : ""}`, number: { value: "数", reference: "", unit },
      });
      const wide = (cols: string[]) => cols.filter(Boolean).join(", ");
      return {
        title: "分類体系と活動の棚卸し", description: "未使用の分類・重なっている分類と活動", period: "", data, links,
        panels: [
          topList("t1", "大分類", cls, "大分類"),
          tile(0, "分類", cls, ""),
          tile(1, "未使用の分類", cls, `"使用状況" = '未使用'`),
          tile(2, "1 年以上記録のない分類", cls, `"使用状況" = '1 年以上なし'`),
          tile(3, "似た名前の分類（組）", alike, ""),
          team ? tile(4, "1 チームのみが使用する分類", cls, `"チーム数" = 1 AND "下の分類" = 0`) : tile(4, "1 人のみが使用する分類", cls, `"人" = 1 AND "下の分類" = 0`),
          acts ? tile(5, "手入力の活動", act, `"一覧" = '手入力'`) : tile(5, "使用中の分類", cls, `"使用状況" = '使用中'`),
          panel("t2", "table", "分類の使用状況（未使用が先）", [0, 2, 7, 9], {
            data: cls, link: "filter", rules: USE_RULES, note: "件数は下の分類の分も含む。押すと、下の「選択した分類の記録」をその分類に絞り込み",
            text: `SELECT ${wide([`"分類"`, `"使用状況"`, `"件数"`, `"最後の記録"`, `"人"`, team ? `"使用チーム"` : "", made ? `SUBSTR("追加した日", 1, 10) AS "追加日"` : "", by ? `"追加者"` : ""])} FROM ${q(cls)} ORDER BY CASE "使用状況" ${USE.map((x, i) => `WHEN '${x}' THEN ${i}`).join(" ")} END, "最後の記録", "分類"`,
          }),
          panel("t3", "table", "似た名前の分類", [7, 2, 5, 9], {
            data: alike, link: "filter", empty: "似た名前の分類なし", rules: [{ column: "重なり", op: "=", value: "同じ名前", color: "", background: "#fee2e2" }],
            text: `SELECT "重なり", "分類", "件数", "似た分類", "似た分類の件数" FROM ${q(alike)} ORDER BY "似方" DESC, "分類"`,
            note: "名前の文字の重なりから判定。左が記録の多い方（統合する場合に残す候補）",
          }),
          panel("t4", "chart", "大分類ごとの使用状況", [0, 11, 7, 5], {
            data: cls, chart: { ...chart("bar"), x: "大分類", ys: USE, colors: USE_COLORS, legend: "show", opts: { stack: "stack" } },
            text: `SELECT "大分類", ${USE.map((x) => `SUM("使用状況" = '${x}') AS "${x}"`).join(", ")} FROM ${q(cls)} GROUP BY 1 ORDER BY COUNT(*) DESC`,
          }),
          made ? panel("t5", "chart", "月ごとに増えた分類", [7, 11, 5, 5], { data: cls, build: count({ group: "追加した日", time: "month" }), chart: chart("bar") })
            : panel("t5", "chart", "使用状況の割合", [7, 11, 5, 5], { data: cls, build: count({ group: "使用状況" }), chart: { ...chart("pie"), colors: USE_COLORS } }),
          ...(acts ? [
            panel("t6", "table", "活動の使用状況（手入力・件数の少ない順）", [0, 16, 7, 8], {
              data: act, link: "filter", rules: [{ column: "一覧", op: "=", value: "手入力", color: "", background: "#dbeafe" }, ...USE_RULES],
              text: `SELECT ${wide([`"大分類"`, `"活動"`, `"一覧"`, `"使用状況"`, `"件数"`, `"最後の記録"`, `"人"`, team ? `"使用チーム"` : ""])} FROM ${q(act)} ORDER BY "一覧" <> '手入力', "件数", "大分類", "活動"`,
              note: "「手入力」は、その大分類のどの分類の「活動」にもない言葉",
            }),
            panel("t7", "table", "似た名前の活動", [7, 16, 5, 8], {
              data: actAlike, link: "filter", empty: "似た名前の活動なし", text: `SELECT "大分類", "活動", "件数", "似た活動", "似た活動の件数" FROM ${q(actAlike)} ORDER BY "似方" DESC, "活動"`,
            }),
          ] : []),
          panel("t8", "table", "選択した分類の記録（新しい順）", [0, acts ? 24 : 16, 12, 6], {
            data: obs, link: "filter", empty: "記録なし",
            text: listSql(r, OBS, obs, [["imageTime", "撮像日時", "time"], ["kind", "種別"], ["objectName", "名前"], ["activity", "活動"], ["note", "備考"], ["recordedBy", "記録者"], ["imageName", "画像"]], [r.col(OBS, "id")], `${q(r.col(OBS, "imageTime"))} DESC LIMIT 1000`),
          }),
        ],
      };
    },
  },
];
