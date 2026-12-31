// テンプレート「品質と報告」（2026-12-22）: 画像の評価・AI 検出の精度・AI教師データの書き出し・週のまとめ。DOM なし（単体テストが読む）。
import { quoteName } from "../sql/text";
import type { DataLink } from "./link";
import type { DataDef, Panel } from "./model";
import { firstData, firstMetric } from "./shared-first";
import { REVIEW_COLORS, overlaySpec } from "./overlays";
import { type Resolver, SATELLITE_TABLES, type Template, chart, count, notDeleted, panel } from "./templates";
import { type At, IMG, OBS, across, has, imagesData, link, listSql, obsData, plainData, topList, tree, viewAt } from "./templates-parts";
import { treeSelector } from "./trees";

const q = quoteName;
const REVIEW = "TBL_IMAGE_REVIEW";
const AI = "TBL_AI_RESULT";
const DONE = "TBL_IMAGE_DONE";
const ALERT = "TBL_ALERT_LOG";
const HISTORY = "TBL_REQUEST_HISTORY";
const TAXONOMY = "TBL_TAXONOMY";
const RATINGS = Object.keys(REVIEW_COLORS);
const WEEK = ["月", "火", "水", "木", "金", "土", "日"];

/** 種別（分類の道「船舶 > 貨物船」）の大分類。 */
const topKind = (r: Resolver) => { const k = q(r.col(OBS, "kind")); return `TRIM(SUBSTR(${k}, 1, INSTR(${k} || ' >', ' >') - 1))`; };

export const QUALITY_TEMPLATES: Template[] = [
  {
    id: "imageReviews", title: "画像の評価", needs: [REVIEW],
    description: "画像の評価（可・一部・不可）の割合と可視率を、日ごと・衛星ごと・地名ごと・理由ごとに表示。地名の最後の評価の地図と一覧も表示。期間（既定は 30 日）は撮像日時",
    make: (r) => {
      const d = "画像の評価";
      const c = (role: string) => r.col(REVIEW, role);
      const rating = q(c("rating"));
      const time = c("imageTime");
      const by = (group: string, expr = q(group), limit = "") => `SELECT ${expr} AS ${q(group)}, ${RATINGS.map((x) => `SUM(CASE WHEN ${rating} = '${x}' THEN 1 ELSE 0 END) AS "${x}"`).join(", ")} FROM ${q(d)} GROUP BY 1 ORDER BY ${limit ? `COUNT(*) DESC LIMIT ${limit}` : "1"}`;
      const stacked = (x: string, percent: boolean) => ({ ...chart("bar"), x, ys: RATINGS, colors: REVIEW_COLORS, legend: "show" as const, opts: { stack: percent ? "percent" as const : "stack" as const } });
      const visible = has(r, REVIEW, "visible");
      const reasons = has(r, REVIEW, "reasons");
      const reason = q(c("reasons"));
      const area = has(r, REVIEW, "areaName") ? c("areaName") : c("areaId");
      return {
        title: "画像の評価", description: "画像の評価の割合と、可でない理由", period: "30d",
        data: [firstData(r, "reviews", d)], links: [],
        metrics: [firstMetric(r, "good", d), ...(visible ? [firstMetric(r, "visible", d)] : [])],
        panels: [
          topList("t1", "衛星", d, c("satellite")),
          ...(has(r, REVIEW, "reviewedBy") ? [topList("t11", "評価者", d, c("reviewedBy"))] : []),
          panel("t2", "gauge", "「可」の割合", [0, 0, 3, 4], { data: d, build: count({ metric: firstMetric(r, "good").name }) }),
          panel("t3", "number", "評価", [3, 0, 3, visible ? 2 : 4], { data: d, build: count(), number: { value: "", reference: "", unit: "件" } }),
          ...(visible ? [panel("t4", "number", "平均の可視率", [3, 2, 3, 2], { data: d, build: count({ metric: firstMetric(r, "visible").name }), number: { value: "", reference: "", unit: "" } })] : []),
          panel("t5", "chart", "日ごとの評価", [6, 0, 6, 4], { data: d, text: by(time, `SUBSTR(${q(time)}, 1, 10)`), chart: stacked(time, false) }),
          panel("t6", "chart", "衛星ごとの割合", [0, 4, 6, 5], { data: d, text: by(c("satellite")), chart: stacked(c("satellite"), true) }),
          panel("t7", "chart", "地名ごとの割合（評価の多い 20）", [6, 4, 6, 5], { data: d, text: by(area, q(area), "20"), chart: stacked(area, true) }),
          ...across([0, 9, 12, 6], [
            reasons ? [4, (at) => panel("t8", "chart", "可でない理由", at, {
              data: d, chart: { ...chart("bar"), x: "理由", ys: ["件数"] },
              // 理由は「雲,霞」「雲、霞」のように並ぶので、1 つずつに分けて数える
              text: `SELECT TRIM(j.value) AS "理由", COUNT(*) AS "件数" FROM ${q(d)}, json_each('["' || REPLACE(REPLACE(REPLACE(${reason}, '"', ''), '、', ','), ',', '","') || '"]') j WHERE COALESCE(${reason}, '') <> '' AND TRIM(j.value) <> '' GROUP BY 1 ORDER BY 2 DESC`,
              empty: "理由のある評価なし",
            })] : null,
            [4, (at) => panel("t9", "map", "地名の最後の評価", at, {
              data: d, link: "filter", map: [overlaySpec("画像の評価", "area", c("rating"), REVIEW_COLORS, 0.5)], mapOpts: { popup: true, legend: true, scale: true, follow: true },
              text: `SELECT * FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY ${q(area)} ORDER BY ${q(time)} DESC) AS "順" FROM ${q(d)}) WHERE "順" = 1`,
            })],
            [4, (at) => panel("t10", "table", "評価の一覧", at, {
              data: d, text: listSql(r, REVIEW, d, [["imageTime", "撮像日時", "time"], ["rating", "評価"], ["visible", "可視率"], ["areaName", "地名"], ["reasons", "理由"], ["satellite", "衛星"], ["reviewedBy", "評価者"], ["imageName", "画像"]], [has(r, REVIEW, "id") ? c("id") : "OBJECTID"], `${q(time)} DESC`),
              rules: [{ column: "評価", op: "=", value: "不可", color: "", background: "#fee2e2", row: true }, { column: "評価", op: "=", value: "一部", color: "", background: "#fef3c7", row: true }],
            })],
          ]),
        ],
      };
    },
  },
  {
    id: "aiAccuracy", title: "AI 検出の精度", needs: [AI, OBS],
    description: "外部 AI の検出を観測記録（正解）と照合し、正検出・誤検出・見落とし、適合率・再現率、モデルごとの推移と検出の地図を表示。モデル・クラスで絞り込み。期間（既定は 30 日）は検出日時",
    make: (r) => {
      const d = "AI検出";
      const truth = "観測記録";
      const time = r.col(AI, "detectedAt");
      const image = r.col(AI, "imageId");
      const [cls, model] = [r.col(AI, "class"), r.col(AI, "model")];
      const deleted = notDeleted(r, OBS);
      const view = (id: string, title: string, at: At, tab: string) => viewAt(id, "ai_results", at, d, time, { truth, tab }, { title });
      return {
        title: "AI 検出の精度", description: "AI の検出と観測記録の照合（検出のある画像の記録を正解とみなす）", period: "30d",
        data: [
          plainData(r, AI, d, "id", "detectedAt"),
          // 正解: 検出のある画像の記録だけを読む。撮像日時では絞らない（前に撮った画像を今週検出しても、正解が欠けないように）
          { name: truth, lang: "sql", key: "OBJECTID", time: "-", text: `SELECT * FROM ${r.table(OBS)}${deleted}${deleted ? " AND" : " WHERE"} ${q(r.col(OBS, "imageId"))} IN (SELECT ${q(image)} FROM ${r.table(AI)})` },
        ],
        links: [link(d, image, truth, r.col(OBS, "imageId"))],
        panels: [
          ...(has(r, AI, "model") ? [topList("t1", "モデル", d, model)] : []),
          topList("t2", "クラス", d, cls),
          view("t3", "観測記録との照合", [0, 0, 6, 8], "match"),
          view("t4", "画像ごとの検出", [6, 0, 6, 6], "images"),
          view("t5", "モデルごとの推移", [0, 8, 6, 8], "trend"),
          panel("t6", "map", "検出の場所", [6, 6, 6, 10], {
            data: d, link: "filter", text: `SELECT * FROM ${q(d)}`, map: [overlaySpec("AI検出", "area", cls, {}, 0.4)],
            layers: [{ id: "obs", title: "観測記録", data: truth, lang: "sql", text: "", map: [], link: "filter" }], mapOpts: { popup: true, legend: true, scale: true, follow: true },
          }),
        ],
      };
    },
  },
  {
    id: "teachData", title: "AI教師データの書き出し", needs: [OBS], uses: [TAXONOMY, IMG, ...SATELLITE_TABLES],
    description: "分類体系のツリーと衛星のツリーで絞り込んだ、観測記録のある画像の一覧から画像を選択し、画像ごとの GeoJSON（画像ファイルの画素での枠）を ZIP で保存。押した画像と種別ごとの記録の数も表示。期間（既定は 90 日）は撮像日時",
    make: (r) => {
      const d = "観測記録";
      const time = r.col(OBS, "imageTime");
      const [kind, image] = [r.col(OBS, "kind"), r.col(OBS, "imageId")];
      const present = has(r, OBS, "present") ? `${q(r.col(OBS, "present"))} = 1 AND ` : "";
      return {
        title: "AI教師データの書き出し", description: "分類と衛星で画像を選択し、画像ごとの GeoJSON を ZIP で保存", period: "90d",
        data: [obsData(r, d)], links: [],
        panels: [
          tree("t1", "分類体系", d, { ...treeSelector("taxonomy", []), column: kind }, [0, 0, 3, 10]),
          tree("t2", "衛星", d, { ...treeSelector("satellite", []), column: r.col(OBS, "satellite") }, [0, 10, 3, 8]),
          viewAt("t3", "teach_export", [3, 0, 5, 18], d, time, undefined, { title: "観測記録のある画像" }),
          viewAt("t4", "image_view", [8, 0, 4, 10], d, time, undefined, { title: "押した画像", view: { part: "image_view", column: image } }),
          panel("t5", "chart", "種別ごとの記録（在）", [8, 10, 4, 8], {
            data: d, chart: { ...chart("bar"), x: kind, ys: ["件数"] },
            text: `SELECT ${q(kind)}, COUNT(*) AS "件数" FROM ${q(d)} WHERE ${present}${q(kind)} IS NOT NULL GROUP BY 1 ORDER BY 2 DESC`,
            note: "学習の種別の偏りの目安。棒を押すとその種別の画像に絞り込み",
          }),
        ],
      };
    },
  },
  {
    id: "weekly", title: "週のまとめ", needs: [OBS], uses: [IMG, DONE, ALERT, HISTORY],
    description: "この 7 日の画像・判読・観測記録・通報・撮像率を前の 7 日と比較し、曜日ごと・大分類ごとの件数、増えた個体と消えた個体、場所を 1 枚に表示。「書き出し」で PNG・PowerPoint に保存",
    make: (r) => {
      const obs = "観測記録";
      const time = r.col(OBS, "imageTime");
      const top = topKind(r);
      const data: DataDef[] = [obsData(r, obs)];
      const links: DataLink[] = [];
      const img = "画像";
      const done = "判読済み";
      const alert = "通報";
      const hist = "採用した依頼";
      // まとめの文: 列と文（{列名} に値が入る）
      const says: [string, string][] = [];
      type Block = (at: At) => Panel;
      const numbers: Block[] = [];
      const number = (id: string, title: string, d: string, patch: Partial<Panel>, unit: string) => {
        numbers.push((at) => panel(id, "number", title, at, { data: d, compare: "prev", number: { value: "", reference: "", unit }, ...patch }));
      };
      if (r.has(IMG)) {
        data.push(imagesData(r, img));
        links.push(link(obs, r.col(OBS, "imageId"), img, r.col(IMG, "id")));
        number("t2", "画像", img, { build: count() }, "枚");
        says.push([`(SELECT COUNT(*) FROM ${q(img)}) AS "画像"`, "画像 {画像} 枚"]);
      }
      if (r.has(DONE)) {
        const id = r.col(DONE, "imageId");
        data.push(plainData(r, DONE, done, "OBJECTID", "at"));
        number("t3", "判読した画像", done, { build: count({ measure: "distinct", of: id }) }, "枚");
        says.push([`(SELECT COUNT(DISTINCT ${q(id)}) FROM ${q(done)}) AS "判読"`, "判読した画像 {判読} 枚"]);
      }
      number("t4", "観測記録", obs, { build: count() }, "件");
      const thing = r.col(OBS, "objectId");
      number("t5", "記録した対象物", obs, { build: count({ measure: "distinct", of: thing }) }, "");
      says.push([`COUNT(*) AS "記録", COUNT(DISTINCT ${q(thing)}) AS "対象物"`, "観測記録 {記録} 件（対象物 {対象物}）"]);
      says.push([`(SELECT ${top} || '（' || COUNT(*) || ' 件）' FROM ${q(obs)} WHERE ${q(r.col(OBS, "kind"))} IS NOT NULL GROUP BY ${top} ORDER BY COUNT(*) DESC LIMIT 1) AS "最多"`, "最も多い大分類: {最多}"]);
      if (r.has(ALERT)) {
        data.push(plainData(r, ALERT, alert, "OBJECTID", "reportedAt"));
        if (has(r, ALERT, "obsId")) links.push(link(alert, r.col(ALERT, "obsId"), obs, r.col(OBS, "id")));
        number("t6", "通報した記録", alert, { build: count() }, "件");
        says.push([`(SELECT COUNT(*) FROM ${q(alert)}) AS "通報"`, "通報した記録 {通報} 件"]);
      }
      if (r.has(HISTORY)) {
        data.push(firstData(r, "requests", hist));
        number("t7", "撮像率", hist, { build: count({ metric: firstMetric(r, "captured").name }) }, "");
        says.push([`(SELECT COUNT(*) FROM ${q(hist)}) AS "採用"`, "採用した撮像依頼 {採用} 件"]);
      }
      // 数値は 3 つずつ（3 つまでなら 1 段で高く）
      const rows = [numbers.slice(0, 3), numbers.slice(3)].filter((x) => x.length);
      return {
        title: "週のまとめ", description: "この 7 日と前の 7 日", period: "7d",
        data, links, metrics: r.has(HISTORY) ? [firstMetric(r, "captured", hist)] : undefined,
        panels: [
          panel("t1", "text", "まとめ", [0, 0, 3, 6], {
            data: obs, link: "filter", text: `SELECT ${says.map(([sql]) => sql).join(",\n  ")},\n  SUBSTR(MIN(${q(time)}), 1, 10) AS "始め", SUBSTR(MAX(${q(time)}), 1, 10) AS "終わり"\nFROM ${q(obs)}`,
            body: `# この期間のまとめ\n${says.map(([, text]) => `- ${text}`).join("\n")}\n- 記録のある日: {始め}〜{終わり}`,
          }),
          ...rows.flatMap((row, i) => across([3, i * 3, 9, rows.length > 1 ? 3 : 6], row.map((make) => [1, make]))),
          // 日ではなく曜日で並べる: 7 日なら 1 日ずつになり、片方の週にだけ記録のある日も欠けない
          panel("t8", "chart", "曜日ごとの観測記録（前の期間と）", [0, 6, 6, 5], {
            data: obs, compare: "prev", chart: { ...chart("bar"), x: "曜日", ys: ["件数"], opts: { orient: "v", labels: true } },
            text: `SELECT w."曜日", COUNT(o."番号") AS "件数"\nFROM (${WEEK.map((x, i) => `SELECT ${i} AS "番号", '${x}' AS "曜日"`).join(" UNION ALL ")}) w\nLEFT JOIN (SELECT (CAST(STRFTIME('%w', SUBSTR(${q(time)}, 1, 10)) AS INTEGER) + 6) % 7 AS "番号" FROM ${q(obs)}) o ON o."番号" = w."番号"\nGROUP BY w."番号" ORDER BY w."番号"`,
          }),
          panel("t9", "chart", "大分類ごとの観測記録（前の期間と）", [6, 6, 6, 5], {
            data: obs, compare: "prev", chart: { ...chart("bar"), x: "大分類", ys: ["件数"] }, text: `SELECT ${top} AS "大分類", COUNT(*) AS "件数" FROM ${q(obs)} GROUP BY 1 ORDER BY 2 DESC`,
          }),
          ...across([0, 11, 12, 6], [
            [5, (at) => panel("t10", "obsChange", "増えた・消えた・動いた個体", at, { data: obs, text: `SELECT * FROM ${q(obs)}`, obs: { change: { span: 0, back: "prev", km: 0.5 } } })],
            [4, (at) => panel("t11", "map", "記録の場所", at, { data: obs, build: count(), mapOpts: { popup: true, legend: false, scale: true, follow: true } })],
            r.has(ALERT) ? [3, (at) => panel("t12", "table", "通報（新しい順）", at, {
              data: alert, text: listSql(r, ALERT, alert, [["reportedAt", "通報日時", "time"], ["report", "フォーマット"], ["text", "本文"]], has(r, ALERT, "obsId") ? [r.col(ALERT, "obsId")] : [], `${q(r.col(ALERT, "reportedAt"))} DESC`),
              empty: "この期間の通報なし",
            })] : null,
          ]),
        ],
      };
    },
  },
];
