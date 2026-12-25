// テンプレート「観測と分析」（2026-12-22）: 個体カルテ・地名カルテ・いつもと違う動き・時間と場所の傾向・組織ごとの動き・建物の状態。
// 左の木か上の欄で「どれを見るか」を選ぶと、残りのパネルがそれだけになる。どれも見るだけ（書き込む部品はない）。DOM なし（単体テストが読む）。
import { quoteName, sqlQuote } from "../sql/text";
import type { DataLink } from "./link";
import { masterCardData, masterCardPanelSql } from "./master-cards";
import { type CellRule, type DataDef, type MapLayer, type Panel, type SelectorSpec, selectorSql } from "./model";
import { OBS_NAMES, type ObsRole, type ObsSpec } from "./obs";
import { newParts } from "./obs-more";
import { BUILDING_COLORS, overlaySpec } from "./overlays";
import { type Resolver, type Template, chart, count, notDeleted, panel } from "./templates";
import { type At, BUILDING, IMG, OBS, across, has, imagesData, in3d, link, obsData, obsList, tabs, topList, viewAt } from "./templates-parts";
import { treeSelector } from "./trees";

const q = quoteName;
const AREA = "TBL_NAMED_AREA";
const ALERT = "TBL_ALERT_LOG";
const TAXONOMY = "TBL_TAXONOMY";
const MEMBER = "TBL_TAXONOMY_MEMBER";
const PART = "TBL_OBS_PART";
const ORG = "TBL_ORGANIZATION";
const ORG_LINK = "TBL_ORG_LINK";
const CHANGE = "TBL_BUILDING_CHANGE";
const CATEGORY = "TBL_AREA_CATEGORY";

// ---- 部品 ---------------------------------------------------------------------------------------------

/** MIKAGE の観測記録のパネル（動静表・個体のカードなど）の列: 見当の付かない名前（設定ファイルで変えた属性名）だけを書く。 */
function obsCols(r: Resolver): ObsSpec {
  const roles: Partial<Record<ObsRole, string>> = {
    member: "memberId", object: "objectId", name: "objectName", kind: "kind", time: "imageTime", present: "present", unseen: "unseen", activity: "activity",
    deleted: "deleted", areaOid: "namedAreaObjectId", image: "imageName", satellite: "satellite", length: "length", width: "width", heading: "heading", record: "id",
  };
  return Object.fromEntries(Object.entries(roles).filter(([k, role]) => has(r, OBS, role) && !OBS_NAMES[k as ObsRole].includes(r.col(OBS, role).toUpperCase()))
    .map(([k, role]) => [k, r.col(OBS, role)])) as ObsSpec;
}

const tree = (id: string, title: string, data: string, s: SelectorSpec, at?: At): Panel =>
  panel(id, "selector", title, at ?? [0, 0, 3, 2], { data, ...(at ? {} : { dock: "top" as const }), selector: s, text: selectorSql(data, s) });

/** 分類のツリー（分類 ▸ 個体）。at がなければ上の欄に。 */
const kindTree = (r: Resolver, id: string, title: string, data: string, at?: At): Panel => tree(id, title, data, {
  ...treeSelector("taxonomy", []), column: r.col(OBS, "kind"),
  ...(has(r, OBS, "memberId") ? { member: r.col(OBS, "memberId"), memberName: r.col(OBS, "objectName") } : {}),
}, at);

/** 記録の場所の地図（ほかのパネルで選んだものに絞る）。 */
const obsMap = (id: string, title: string, at: At, data: string, layers: MapLayer[] = [], note = ""): Panel => panel(id, "map", title, at, {
  data, build: count(), link: "filter", mapOpts: { popup: true, legend: false, scale: true, follow: true }, ...(layers.length ? { layers } : {}), ...(note ? { note } : {}),
});

/** 動きの線を出す個体の数の上限（多いと線が重なって読めない）。 */
export const MAX_TRACKS = 10;
/** 地図に重ねる動きの線（個体ごと、撮像日時の順。在の記録だけ。MAX_TRACKS 個体まで絞ったときだけ）。 */
function trackLayer(r: Resolver, data: string): MapLayer {
  const c = (role: string) => q(r.col(OBS, role));
  const who = has(r, OBS, "memberId") ? `COALESCE(NULLIF(${c("memberId")}, ''), NULLIF(${c("objectId")}, ''))` : `NULLIF(${c("objectId")}, '')`;
  return {
    id: "track", title: "動き", data, lang: "sql", link: "filter",
    text: `WITH x AS (SELECT "OBJECTID", ${who} AS "個体", ${c("imageTime")} AS "日時", "SHAPE" FROM ${q(data)} WHERE ${c("present")} = 1)
SELECT * FROM x WHERE "個体" IS NOT NULL AND (SELECT COUNT(DISTINCT "個体") FROM x) <= ${MAX_TRACKS}`,
    map: [{
      name: "動き", draw: "track", place: { kind: "wkt", col: "SHAPE" }, place2: null, time: "日時", group: "個体", color: "個体", colorMode: "category", size: "", weight: "",
      radius: 16, cell: 1, cellShape: "hex", agg: "count", cluster: false, opacity: 0.7, visible: true,
    }],
  };
}

/** 組織と、その組織（下の組織も）の観測記録の組の問い（列 org・rec）。MIKAGE の「組織の持つもの」と同じ: 紐付けた個体・対象物・記録と、
 * 紐付けた分類とその下（ほかの組織に紐付いた個体と、下でほかの組織に紐付いた分類は除く）。紐付けの期間があれば、その間に撮った記録だけ。 */
export function orgPairsSql(r: Resolver): string {
  const id = q(r.col(ORG, "id"));
  const l = (role: string) => `l.${q(r.col(ORG_LINK, role))}`;
  const o = (role: string) => `o.${q(r.col(OBS, role))}`;
  const from = `FROM held h JOIN ${r.table(OBS)} o`;
  const bound = (role: string) => (has(r, ORG_LINK, role) ? `substr(${l(role)}, 1, 10)` : "NULL");
  const day = `substr(${o("imageTime")}, 1, 10)`;
  const covers = (x: string) => `(${x}.since IS NULL OR ${day} >= ${x}.since) AND (${x}.until IS NULL OR ${day} <= ${x}.until)`;
  const within = covers("h");
  const tax = r.has(TAXONOMY);
  const member = has(r, OBS, "memberId");
  const parts = [
    ...(member ? [`SELECT h.org, ${o("id")} AS rec ${from} ON ${o("memberId")} = h.item WHERE h.type = 'member' AND ${within}`] : []),
    `SELECT h.org, ${o("id")} AS rec ${from} ON ${o("objectId")} = h.item WHERE h.type = 'thing' AND ${within}`,
    `SELECT h.org, ${o("id")} AS rec ${from} ON ${o("id")} = h.item WHERE h.type = 'observation'`,
  ];
  if (tax) {
    const path = `c.${q(r.col(TAXONOMY, "path"))}`;
    const m = o("memberId");
    parts.push(`SELECT h.org, ${o("id")} AS rec FROM held h JOIN ${r.table(TAXONOMY)} c ON c.${q(r.col(TAXONOMY, "id"))} = h.item
  JOIN ${r.table(OBS)} o ON ${o("kind")} = ${path} OR instr(${o("kind")}, ${path} || ' > ') = 1
  WHERE h.type = 'class' AND ${within}
    -- 下の分類がほかの組織に紐付いていれば、その分類から下は除く（いちばん近い分類の紐付けが先）
    AND NOT EXISTS (SELECT 1 FROM apart a WHERE a.org = h.org AND instr(a.path, ${path} || ' > ') = 1
      AND (${o("kind")} = a.path OR instr(${o("kind")}, a.path || ' > ') = 1) AND ${covers("a")})${member ? `
    -- ほかの組織に紐付いた個体は除く（個体の紐付けが先）
    AND (${m} IS NULL OR ${m} NOT IN (SELECT item FROM held WHERE type = 'member')
      OR ${m} IN (SELECT x.item FROM held x WHERE x.type = 'member' AND x.org = h.org))` : ""}`);
  }
  return `WITH RECURSIVE below(up, org) AS (
  SELECT ${id}, ${id} FROM ${r.table(ORG)}
  UNION SELECT b.up, c.${id} FROM below b JOIN ${r.table(ORG)} c ON c.${q(r.col(ORG, "parent"))} = b.org
),
held AS (
  SELECT b.up AS org, ${l("type")} AS type, ${l("item")} AS item, ${bound("start")} AS since, ${bound("end")} AS until
  FROM below b JOIN ${r.table(ORG_LINK)} l ON ${l("org")} = b.org WHERE ${l("item")} IS NOT NULL
)${tax ? `,
apart AS (
  SELECT u.${id} AS org, c.${q(r.col(TAXONOMY, "path"))} AS path, ${bound("start")} AS since, ${bound("end")} AS until
  FROM ${r.table(ORG)} u JOIN ${r.table(ORG_LINK)} l ON ${l("type")} = 'class' JOIN ${r.table(TAXONOMY)} c ON c.${q(r.col(TAXONOMY, "id"))} = ${l("item")}
  WHERE NOT EXISTS (SELECT 1 FROM below b WHERE b.up = u.${id} AND b.org = ${l("org")})
)` : ""}
${parts.join("\nUNION ")}`;
}

/** 最後の画像からの日数の色（期間の中になしは赤、7 日以上前は黄）。 */
const LAST_RULES: CellRule[] = [
  { column: "最後の画像", op: "=", value: "期間の中になし", color: "", background: "#fee2e2", row: true },
  { column: "経過日数", op: ">=", value: "7", color: "", background: "#fef3c7", row: true },
];

/** 建物の変更記録の項目（FIELD_NAME は属性名）の言葉。 */
const CHANGE_WORDS: [string, string][] = [
  ["name", "建物名"], ["category", "用途"], ["state", "状態"], ["stateDate", "状態の確認日"], ["height", "高さ（m）"], ["eave", "軒の高さ（m）"], ["levels", "階数"],
  ["base", "地面の標高（m）"], ["roofShape", "屋根の形"], ["roofDirection", "棟の向き（度）"], ["note", "メモ"],
];

// ---- テンプレート -------------------------------------------------------------------------------------------

export const OBS_TEMPLATES: Template[] = [
  {
    id: "memberSheet", title: "個体カルテ", needs: [OBS], uses: [MEMBER, TAXONOMY, PART],
    description: "分類のツリーで個体を選ぶと、個体のカード・いた場所と動きの線・動静表・切り出した絵の流れ・可動部がその個体だけに。期間（はじめは 90 日）",
    make: (r) => {
      const d = "観測記録";
      const time = r.col(OBS, "imageTime");
      const obs = obsCols(r);
      return {
        title: "個体カルテ", description: "1 つの個体を、いつ・どこで・何をしていたかまで通して見る", period: "90d",
        data: [obsData(r, d)], links: [],
        panels: [
          kindTree(r, "t1", "分類と個体", d, [0, 0, 3, 17]),
          panel("t2", "card", "個体のカード", [3, 0, 4, 7], { data: d, build: count(), link: "filter", obs }),
          obsMap("t3", "いた場所", [7, 0, 5, 7], d, [trackLayer(r, d)], `線は個体ごとの動き（撮像日時の順。${MAX_TRACKS} 個体までに絞ると出る）`),
          panel("t4", "presence", "動静表", [3, 7, 9, 4], { data: d, build: count(), link: "filter", obs }),
          ...across([3, 11, 9, 6], [
            [5, (at) => viewAt("t5", "obs_flow", at, d, time)],
            r.has(PART) ? [4, (at) => panel("t6", "obsParts", "可動部", at, { data: d, build: count(), link: "filter", obs: { ...obs, parts: { ...newParts(), view: "plan" } } })] : null,
          ]),
        ],
      };
    },
  },
  {
    id: "areaSheet", title: "地名カルテ", needs: [AREA, OBS], uses: [IMG, ALERT, "TBL_IMAGING_REQUEST", "TBL_BUILDING_AREA_LINK", "TBL_REFERENCE_INFO", "TBL_IMAGE_REVIEW", BUILDING],
    description: "地域の木で地名を選ぶと、地名のカード・記録の推移・動静表・最後の画像・通報がその地名だけに。カードの隣の「3D マップ」で地形・建物と記録も。期間（はじめは 30 日）",
    make: (r) => {
      const obs = "観測記録";
      const area = "地名";
      const img = "画像";
      const alert = "通報";
      const a = (role: string) => r.col(AREA, role);
      const time = r.col(OBS, "imageTime");
      // 記録の地名（いちばん小さい地名。MIKAGE が入れる）
      const inArea = r.col(OBS, "namedAreaObjectId");
      const card = masterCardData("area", r)!;
      const areaCols = ["OBJECTID", a("id"), a("name"), a("kind"), "SHAPE"].map(q).join(", ");
      const kind = q(r.col(OBS, "kind"));
      const data: DataDef[] = [
        card.data,
        { name: area, lang: "sql", text: `SELECT ${areaCols} FROM ${r.table(AREA)}${has(r, AREA, "active") ? ` WHERE COALESCE(${q(a("active"))}, 1) <> 0` : ""}`, key: "OBJECTID", time: "-" },
        // 大分類（種別の道のいちばん上）は推移の色分けに
        { ...obsData(r, obs), text: `SELECT *, substr(${kind}, 1, instr(${kind} || ' > ', ' > ') - 1) AS "大分類" FROM ${r.table(OBS)}${notDeleted(r, OBS)}` },
      ];
      const links: DataLink[] = [link(card.data.name, card.key, area, a("id")), link(obs, inArea, area, "OBJECTID")];
      if (r.has(IMG)) {
        data.push(imagesData(r, img));
        links.push({ ...link(img, "SHAPE", area, "SHAPE"), spatial: true });
      }
      if (r.has(ALERT)) {
        // 通報した記録の地名（記録が期間の外でも、地名で絞れるように通報に付ける）
        data.push({
          name: alert, lang: "sql", key: "OBJECTID", time: r.col(ALERT, "reportedAt"),
          text: `SELECT l.*, o.${q(r.col(OBS, "kind"))} AS "種別", o.${q(r.col(OBS, "objectName"))} AS "対象", o.${q(inArea)} AS "地名のOBJECTID"
FROM ${r.table(ALERT)} l LEFT JOIN ${r.table(OBS)} o ON l.${q(r.col(ALERT, "obsId"))} = o.${q(r.col(OBS, "id"))}`,
        });
        links.push(link(alert, "地名のOBJECTID", area, "OBJECTID"));
      }
      const i = (role: string) => q(r.col(IMG, role));
      // 地名と重なる画像（期間の中）のいちばん新しい 1 枚と、枚数
      const lastImages = `SELECT ${q(a("name"))} AS "地名", COALESCE(substr("撮像", 1, 16), '期間の中になし') AS "最後の画像", CAST(DAYS_BETWEEN("撮像", NOW()) AS INTEGER) AS "経過日数",
  "センサー", COALESCE("枚数", 0) AS "枚数", x."OBJECTID"
FROM ${q(area)} x LEFT JOIN (
  SELECT y."OBJECTID" AS k, i.${i("acquired")} AS "撮像", i.${i("sensor")} AS "センサー", COUNT(*) OVER (PARTITION BY y."OBJECTID") AS "枚数",
    ROW_NUMBER() OVER (PARTITION BY y."OBJECTID" ORDER BY i.${i("acquired")} DESC) AS n
  FROM ${q(area)} y JOIN ${q(img)} i ON ST_INTERSECTS(y."SHAPE", i."SHAPE") = 1
) z ON z.k = x."OBJECTID" AND z.n = 1
ORDER BY "撮像" DESC, 1`;
      // 場所を立体で: 地名の範囲と記録を、標高と建物の上に（木で地名を選ぶとそこへ寄る）
      const spot = in3d(r, panel("t7", "map", "", [3, 0, 4, 9], {
        data: area, link: "filter", text: `SELECT ${q(a("name"))} AS "地名", "OBJECTID", "SHAPE" FROM ${q(area)}`,
        map: [{ ...overlaySpec("地名の範囲", "area", "", {}, 0.15), icon: { color: "#db2777" } }],
        layers: [{ id: "obs", title: "観測記録", data: obs, lang: "sql", text: "", map: [], link: "filter" }], mapOpts: { popup: true, legend: false, follow: true },
      }), "t7");
      return {
        title: "地名カルテ", description: "1 つの地名の、記録・動き・画像・通報をまとめて見る", period: "30d",
        data, links,
        panels: [
          tree("t1", "地域", area, { ...treeSelector("area", []), column: "OBJECTID", by: "oid" }, [0, 0, 3, 9]),
          ...tabs([panel("t2", "masterCard", "地名のカード", [3, 0, 4, 9], { data: card.data.name, text: masterCardPanelSql(card.data.name), build: null, link: "filter", masterCard: { kind: "area", key: card.key } }), spot]),
          panel("t3", "chart", "記録の推移", [7, 0, 5, r.has(IMG) ? 4 : 9], {
            data: obs, build: count({ group: time, time: "day", split: "大分類" }), chart: { ...chart("bar"), opts: { stack: "stack" } },
          }),
          ...(r.has(IMG) ? [panel("t4", "table", "最後の画像", [7, 4, 5, 5], {
            data: area, link: "filter", text: lastImages, rules: LAST_RULES, note: "地名と重なる画像（期間の中）のいちばん新しい 1 枚。7 日以上前は黄、期間の中にないものは赤",
          })] : []),
          ...across([0, 9, 12, 7], [
            [7, (at) => panel("t5", "presence", "動静表", at, { data: obs, build: count(), link: "filter", obs: obsCols(r) })],
            r.has(ALERT) ? [5, (at) => panel("t6", "table", "通報", at, {
              data: alert, link: "filter", empty: "期間の中に通報なし",
              text: `SELECT substr(${q(r.col(ALERT, "reportedAt"))}, 1, 16) AS "通報日時", "対象", "種別", ${q(r.col(ALERT, "report"))} AS "フォーマット", ${q(r.col(ALERT, "text"))} AS "通報文", ${q(r.col(ALERT, "reportedBy"))} AS "通報者", "OBJECTID"
FROM ${q(alert)} ORDER BY ${q(r.col(ALERT, "reportedAt"))} DESC`,
            })] : null,
          ]),
        ],
      };
    },
  },
  {
    id: "unusualMoves", title: "いつもと違う動き", needs: [OBS], uses: [MEMBER, TAXONOMY],
    description: "活動の急な増え方、いつもの場所から外れた・長く見ていない個体、前の期間から増えた・消えた・動いた個体を 1 画面で。分類で絞り、押すと地図と一覧がその記録に。期間（はじめは 30 日）",
    make: (r) => {
      const d = "観測記録";
      const obs = obsCols(r);
      return {
        title: "いつもと違う動き", description: "平常との差・個体のいつもと違う動き・2 時期の変化", period: "30d",
        data: [obsData(r, d)], links: [],
        panels: [
          kindTree(r, "t1", "分類と個体", d),
          panel("t2", "obsTrend", "活動の推移（平常との差）", [0, 0, 6, 7], { data: d, build: count(), obs }),
          panel("t3", "obsUnusual", "個体のいつもと違う動き", [6, 0, 6, 7], { data: d, build: count(), obs }),
          panel("t4", "obsChange", "2 時期の変化", [0, 7, 6, 9], { data: d, build: count(), obs, note: "上の欄の期間と、その直前の同じ長さの期間を比べる" }),
          obsMap("t5", "記録の場所", [6, 7, 6, 5], d, [trackLayer(r, d)], `線は個体ごとの動き（${MAX_TRACKS} 個体までに絞ると出る）`),
          panel("t6", "table", "記録の一覧", [6, 12, 6, 4], { data: d, link: "filter", text: obsList(r, d) }),
        ],
      };
    },
  },
  {
    id: "whenWhere", title: "時間と場所の傾向", needs: [OBS], uses: [AREA, MEMBER],
    description: "曜日 × 時刻のカレンダーヒート、記録の集まる場所（ホットスポット）、個体と地名のつながり（ネットワーク図）。在の記録だけを数える。期間（はじめは 90 日）",
    make: (r) => {
      const d = "在の記録";
      const c = (role: string) => `o.${q(r.col(OBS, role))}`;
      const time = r.col(OBS, "imageTime");
      const member = has(r, OBS, "memberId");
      const book = member && r.has(MEMBER);
      const place = r.has(AREA) && has(r, OBS, "namedAreaObjectId");
      const who = [...(book ? [`m.${q(r.col(MEMBER, "name"))}`] : []), c("objectName"), ...(member ? [c("memberId")] : []), c("objectId")].map((x) => `NULLIF(${x}, '')`).join(", ");
      const text = `SELECT o.*, COALESCE(${who}) AS "個体"${place ? `, a.${q(r.col(AREA, "name"))} AS "いた地名"` : ""}
FROM ${r.table(OBS)} o${book ? `\n  LEFT JOIN ${r.table(MEMBER)} m ON m.${q(r.col(MEMBER, "id"))} = ${c("memberId")}` : ""}${place ? `\n  LEFT JOIN ${r.table(AREA)} a ON a."OBJECTID" = ${c("namedAreaObjectId")}` : ""}
WHERE ${c("present")} = 1${has(r, OBS, "deleted") ? ` AND ${c("deleted")} IS NULL` : ""}`;
      const other = place ? "いた地名" : r.col(OBS, "satellite");
      return {
        title: "時間と場所の傾向", description: "いつ・どこに・だれが集まるか", period: "90d",
        data: [{ name: d, lang: "sql", text, key: "OBJECTID", time }], links: [],
        panels: [
          kindTree(r, "t1", "分類と個体", d),
          panel("t2", "chart", "曜日と時刻", [0, 0, 5, 7], {
            data: d, link: "filter", text: `SELECT "OBJECTID", ${q(time)} FROM ${q(d)}`,
            chart: { ...chart("bar"), kind: "heat", x: time, opts: { heat: { rows: "weekday", cols: "hour" } } }, note: "撮像日時の曜日と時刻ごとの記録の件数。ますを押すとその記録に絞る",
          }),
          ...tabs([
            viewAt("t3", "spatial", [5, 0, 7, 9], d, time, { kind: "hotspot", time, step: 7 }, { title: "記録の集まる場所（ホットスポット）" }),
            // 記録が少ないとホットスポットは「有意でない」ばかりになるので、数だけの地図も
            panel("t6", "map", "格子ごとの件数", [5, 0, 7, 9], {
              data: d, build: count(), link: "filter", map: [{ ...overlaySpec("件数", "area", "", {}, 0.7), draw: "grid", cell: 2 }], mapOpts: { popup: true, legend: true, scale: true, follow: false },
            }),
          ]),
          viewAt("t4", "network", [0, 7, 5, 9], d, time, { cols: ["個体", other] }, { title: place ? "個体と地名のつながり" : "個体と衛星のつながり" }),
          panel("t5", "table", "記録の一覧", [5, 9, 7, 7], { data: d, link: "filter", text: obsList(r, d) }),
        ],
      };
    },
  },
  {
    id: "orgMoves", title: "組織ごとの動き", needs: [ORG, ORG_LINK, OBS], uses: [TAXONOMY, MEMBER],
    description: "組織の木で選んだ組織とその下の組織の、カード・記録の推移・場所・一覧。組織の記録は紐付けた個体・対象物・分類・記録（紐付けの期間の中）。期間（はじめは 90 日）",
    make: (r) => {
      const card = masterCardData("org", r)!;
      const orgs = card.data.name;
      const obs = "組織の観測記録";
      const pair = "組織と記録";
      const org = r.col(ORG, "id");
      const id = r.col(OBS, "id");
      const time = r.col(OBS, "imageTime");
      const pairs = orgPairsSql(r);
      const c = (role: string) => `o.${q(r.col(OBS, role))}`;
      const alive = has(r, OBS, "deleted") ? `${c("deleted")} IS NULL` : "";
      const data: DataDef[] = [
        card.data,
        // 組織（下の組織の分も）と記録の組ごとに 1 行
        {
          name: pair, lang: "sql", key: "", time,
          text: `SELECT p.org AS ${q(org)}, g.${q(r.col(ORG, "name"))} AS "組織", ${c("id")}, ${c("imageTime")}
FROM (${pairs}) p JOIN ${r.table(ORG)} g ON g.${q(org)} = p.org JOIN ${r.table(OBS)} o ON ${c("id")} = p.rec${alive ? `\nWHERE ${alive}` : ""}`,
        },
        { name: obs, lang: "sql", key: "OBJECTID", time, text: `SELECT o.* FROM ${r.table(OBS)} o WHERE ${alive ? `${alive} AND ` : ""}${c("id")} IN (SELECT rec FROM (${pairs}))` },
      ];
      return {
        title: "組織ごとの動き", description: "組織（下の組織も）の個体・対象物の記録の推移と場所", period: "90d",
        data, links: [link(orgs, org, pair, org), link(pair, id, obs, id)],
        panels: [
          tree("t1", "組織", orgs, { ...treeSelector("org", []), column: org, by: "org" }, [0, 0, 3, 8]),
          panel("t2", "masterCard", "組織のカード", [3, 0, 4, 8], { data: orgs, text: masterCardPanelSql(orgs), build: null, link: "filter", masterCard: { kind: "org", key: org } }),
          panel("t3", "chart", "記録の推移（組織ごと）", [7, 0, 5, 8], {
            data: pair, build: count({ group: time, time: "week", split: "組織" }), chart: chart("line"), note: "週ごとの件数。上の組織には下の組織の分も入る",
          }),
          obsMap("t4", "記録の場所", [0, 8, 6, 8], obs, [trackLayer(r, obs)], `線は個体ごとの動き（${MAX_TRACKS} 個体までに絞ると出る）`),
          panel("t5", "table", "記録の一覧", [6, 8, 6, 8], { data: obs, link: "filter", text: obsList(r, obs), empty: "期間の中に記録なし" }),
        ],
      };
    },
  },
  {
    id: "buildingState", title: "建物の状態", needs: [BUILDING], uses: [CHANGE, CATEGORY, "TBL_BUILDING_3D", "TBL_BUILDING_OPENING"],
    description: "建物の状態ごとの棟数と地図（「3D マップ」なら状態の色の立体で）、変更記録（いつ・何が・どう変わったか）。棒・地図・変更記録で選んだ建物は立体でも。用途があれば上の欄で絞る",
    make: (r) => {
      const d = "建物";
      const log = "変更記録";
      const b = (role: string) => `b.${q(r.col(BUILDING, role))}`;
      const id = r.col(BUILDING, "id");
      const state = has(r, BUILDING, "state");
      const use = r.has(CATEGORY) && has(r, BUILDING, "category");
      const text = `SELECT b.*, ${state ? `COALESCE(NULLIF(${b("state")}, ''), '不明')` : "'不明'"} AS "状態"${use ? `, COALESCE(c.${q(r.col(CATEGORY, "name"))}, '（なし）') AS "用途"` : ""}
FROM ${r.table(BUILDING)} b${use ? ` LEFT JOIN ${r.table(CATEGORY)} c ON c.${q(r.col(CATEGORY, "id"))} = ${b("category")}` : ""}`;
      const data: DataDef[] = [{ name: d, lang: "sql", text, key: id, time: "-" }];
      const links: DataLink[] = [];
      const c = (role: string) => q(r.col(CHANGE, role));
      // 変わった日時は ArcGIS の編集の記録（作成日時）。列がなければ期間で絞らない
      const at = r.has(CHANGE) && r.hasCol(CHANGE, "CREATED_DATE") ? "CREATED_DATE" : "";
      if (r.has(CHANGE)) {
        data.push({ name: log, lang: "sql", text: `SELECT * FROM ${r.table(CHANGE)}`, key: r.col(CHANGE, "id"), time: at || "-" });
        links.push(link(log, r.col(CHANGE, "building"), d, id));
      }
      const words = CHANGE_WORDS.filter(([role]) => has(r, BUILDING, role)).map(([role, w]) => `WHEN ${sqlQuote(r.col(BUILDING, role))} THEN ${sqlQuote(w)}`).join(" ");
      // 外形（SHAPE）の前・後は長い WKT なので、変わったことだけ
      const value = (role: string) => `CASE WHEN l.${c("field")} = 'SHAPE' THEN '（形）' ELSE COALESCE(NULLIF(l.${c(role)}, ''), '（空）') END`;
      const shown: [string, string][] = [["name", "建物"], ["stateDate", "状態の確認日"], ["height", "高さ（m）"], ["levels", "階数"]];
      const h = r.has(CHANGE) ? 6 : 16;
      const map = panel("t3", "map", "建物の地図", [4, 0, 8, 8], {
        data: d, link: "filter", text: `SELECT ${[...shown.filter(([role]) => has(r, BUILDING, role)).map(([role, w]) => `${q(r.col(BUILDING, role))} AS ${q(w)}`), '"状態"', q(id), '"SHAPE"'].join(", ")} FROM ${q(d)}`,
        map: [overlaySpec("建物", "area", "状態", BUILDING_COLORS, 0.55)], mapOpts: { popup: true, legend: true, scale: true, follow: true },
      });
      return {
        title: "建物の状態", description: "使用中・建設中・解体済みの棟数と場所、変わったところ", period: at ? "all" : "",
        data, links,
        panels: [
          ...(use ? [topList("t1", "用途", d, "用途")] : []),
          panel("t2", "chart", "状態ごとの棟数", [0, 0, 4, h], {
            data: d, text: `SELECT "状態", COUNT(*) AS "棟数", "状態" AS "色" FROM ${q(d)} GROUP BY 1 ORDER BY 2 DESC`,
            // 棒ごとの色は、項目と同じ値の列「色」で分けて付ける
            chart: { ...chart("bar"), x: "状態", ys: ["棟数"], color: "色", colors: BUILDING_COLORS, legend: "hide", opts: { stack: "stack", labels: true } },
          }),
          ...tabs([map, in3d(r, map, "t6")]),
          ...(r.has(CHANGE) ? [panel("t4", "table", "変更記録", [0, 6, 4, 10], {
            data: log, link: "filter", empty: "変更記録なし",
            text: `SELECT ${at ? `substr(l.${q(at)}, 1, 16) AS "日時", ` : ""}b.${q(r.col(BUILDING, "name"))} AS "建物", ${words ? `CASE l.${c("field")} ${words} WHEN 'SHAPE' THEN '外形' ELSE l.${c("field")} END` : `l.${c("field")}`} AS "項目",
  ${value("old")} AS "前", ${value("new")} AS "後", l.${c("source")} AS "確認のもと", l.${c("building")}
FROM ${q(log)} l LEFT JOIN ${q(d)} b ON b.${q(id)} = l.${c("building")}${at ? ` ORDER BY l.${q(at)} DESC` : ""}`,
          })] : []),
          viewAt("t5", "building_3d", [4, 8, 8, 8], d),
        ],
      };
    },
  },
];
