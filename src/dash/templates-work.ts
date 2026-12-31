// テンプレート「現場の作業」（2026-12-22）: 判読の作業台・観測記録の確認・当直と引き継ぎ・撮像依頼のまとめ役・イベント対応。
// 毎日の作業を 1 画面で（見る部品と、MIKAGE の入力の部品を並べる。書き込むのは MIKAGE から開いたときだけ）。DOM なし（単体テストが読む）。
import { quoteName } from "../sql/text";
import type { DataLink } from "./link";
import type { DataDef, MapLayer } from "./model";
import { masterCardData, masterCardPanelSql } from "./master-cards";
import { EVENT_COLORS, REQUEST_COLORS, overlayOf, overlaySpec } from "./overlays";
import { satStatusData, satStatusPanel } from "./satstatus";
import { SATELLITE_TABLES, type Template, chart, count, panel } from "./templates";
import { type At, BUILDING, EVENT, EVENT_LINK, IMG, OBS, REF, REQ, across, calendarAt, has, imageColumns, imagesData, in3d, inputAt, link, listSql, obsData, obsList, plainData, tabs, topList, treeAt, viewAt } from "./templates-parts";

const q = quoteName;
const ASSIGN = "TBL_ASSIGNMENT";
const HANDOVER = "TBL_HANDOVER_MEMO";
const SAT = "TBL_SATELLITE";

export const WORK_TEMPLATES: Template[] = [
  {
    id: "workbench", title: "判読の作業台", needs: [IMG, OBS],
    description: "新着画像のカードから 1 枚を選択すると、その画像を表示。対象物を押して測り、観測記録を作成。前後の画像の対象物の継続・消失、画像の評価・判読済み・分担まで同じ画面で実施。期間（既定は 7 日）",
    make: (r) => {
      const img = "画像";
      const obs = "観測記録";
      const id = r.col(IMG, "id");
      const time = r.col(IMG, "acquired");
      return {
        title: "判読の作業台", description: "画像を選択し、表示・記録・評価・判読済みの登録", period: "7d",
        data: [imagesData(r, img), obsData(r, obs)],
        links: [link(obs, r.col(OBS, "imageId"), img, id)],
        panels: [
          topList("t1", "センサー", img, r.col(IMG, "sensor")),
          panel("t2", "imageCards", "画像のカード", [0, 0, 3, 20], {
            data: img, text: `SELECT * FROM ${q(img)} ORDER BY ${q(time)} DESC LIMIT 200`,
            note: "新着画像と同じカード（新しい順に 200 枚まで）。押すと右の画像・記録・評価をその画像に切り替え。MIKAGE から開いたときのみ使用可能",
          }),
          viewAt("t3", "image_view", [3, 0, 5, 14], img, time),
          inputAt("t7", "obs_new", [8, 0, 4, 14], img, time),
          panel("t4", "table", "画像の観測記録", [3, 14, 5, 6], { data: obs, text: obsList(r, obs), empty: "この画像の観測記録なし" }),
          ...tabs([inputAt("t5", "review", [8, 14, 4, 6], img, time), inputAt("t6", "work", [8, 14, 4, 6], img, time)]),
        ],
      };
    },
  },
  {
    id: "recordCheck", title: "観測記録の確認", needs: [OBS],
    description: "確認待ちの記録の確認・差し戻しと、記録の場所・対象物の流れを見ながらの記録の編集。確認の状態・記録者と期間（既定は 30 日）で絞り込み",
    make: (r) => {
      const d = "観測記録";
      const time = r.col(OBS, "imageTime");
      const state = has(r, OBS, "reviewState");
      return {
        title: "観測記録の確認", description: "確認待ちの記録の確認済み・差し戻し・編集", period: "30d",
        data: [obsData(r, d)], links: [],
        panels: [
          ...(state ? [topList("t1", "確認の状態", d, r.col(OBS, "reviewState"))] : []),
          topList("t2", "記録者", d, r.col(OBS, "recordedBy")),
          inputAt("t3", "check", [0, 0, 4, 8]),
          panel("t4", "map", "記録の場所", [4, 0, 4, 8], { data: d, build: count(), mapOpts: { popup: true, legend: false, scale: true, follow: true } }),
          inputAt("t5", "obs_edit", [8, 0, 4, 8], d, time),
          panel("t6", "table", "記録の一覧（押すと編集の対象に設定）", [0, 8, 6, 7], { data: d, text: obsList(r, d, state ? [["reviewState", "確認の状態"]] : []) }),
          viewAt("t7", "obs_flow", [6, 8, 6, 7], d, time),
        ],
      };
    },
  },
  {
    id: "shift", title: "当直と引き継ぎ", needs: [IMG],
    uses: ["TBL_ALERT_LOG", "TBL_BUILDING_CHANGE", "TBL_REQUEST_APPROVAL", "TBL_REQUEST_SHOT", EVENT, ASSIGN, HANDOVER, ...SATELLITE_TABLES],
    description: "日本時間と UTC の時計、通報・新着画像・建物の変化などの通知の流れ、予定のカレンダー、衛星の状況、分担の状況と、引き継ぎメモの作成。交代時の確認を 1 画面で実施",
    make: (r) => {
      const data: DataDef[] = [];
      const cal = calendarAt("t2", ["event", "shot", "outage", "handover"], r, [4, 0, 5, 9]);
      if (cal) data.push(...cal.data);
      if (r.has(SAT)) data.push(satStatusData(r));
      const work = "分担";
      if (r.has(ASSIGN)) data.push(plainData(r, ASSIGN, work, "imageId"));
      return {
        title: "当直と引き継ぎ", description: "現在の出来事・今後の予定・画像の分担・申し送り", period: "",
        data, links: [],
        panels: [
          // 撮像予定や衛星は UTC で話すことが多いので、日本時間と並べる
          viewAt("t6", "clock", [0, 0, 4, 4], "", "", { clocks: [{ zone: "Asia/Tokyo" }, { zone: "UTC" }] }),
          viewAt("t1", "notices", [0, 4, 4, 12]),
          ...across([4, 0, 8, 9], [
            cal ? [5, (at) => ({ ...cal.panel, x: at[0], y: at[1], w: at[2], h: at[3] })] : null,
            r.has(SAT) ? [3, (at) => satStatusPanel("t3", "衛星の状況", at)] : null,
          ]),
          ...across([4, cal || r.has(SAT) ? 9 : 0, 8, cal || r.has(SAT) ? 7 : 16], [
            r.has(ASSIGN) ? [1, (at) => viewAt("t4", "assignments", at, work)] : null,
            [1, (at) => inputAt("t5", "handover", at)],
          ]),
        ],
      };
    },
  },
  {
    id: "requestDesk", title: "撮像依頼のまとめ役", needs: [REQ],
    description: "撮像依頼を申請中・差し戻し・有効・無効のボードで仕分け。押した依頼の詳細・範囲の地図と、期限までに撮れそうにない依頼を表示。チームと区分で絞り込み",
    make: (r) => {
      const d = "撮像依頼";
      const status = has(r, REQ, "status") ? r.col(REQ, "status") : "";
      const group = r.col(REQ, "group");
      return {
        title: "撮像依頼のまとめ役", description: "依頼の承認・停止・再開と、詳細・範囲・見込み", period: "",
        data: [plainData(r, REQ, d)], links: [],
        panels: [
          treeAt("t1", "チーム", "team", d, [group]),
          ...(has(r, REQ, "category") ? [topList("t2", "区分", d, r.col(REQ, "category"))] : []),
          inputAt("t3", "request_board", [0, 0, 8, 9], d),
          inputAt("t4", "request_detail", [8, 0, 4, 9], d),
          panel("t5", "map", "依頼の範囲", [0, 9, 6, 7], {
            data: d, text: `SELECT * FROM ${q(d)}`, map: [overlaySpec("撮像依頼", "area", status, REQUEST_COLORS, 0.35)], mapOpts: { popup: true, legend: true, scale: true, follow: true },
          }),
          viewAt("t6", "hard_requests", [6, 9, 6, 7], d),
        ],
      };
    },
  },
  {
    id: "eventDesk", title: "イベント対応", needs: [EVENT], uses: [EVENT_LINK, OBS, IMG, REF, BUILDING],
    description: "イベントのカードを選択すると、範囲と期間の中の観測記録・参考情報、紐付けた画像に絞り込み。範囲と記録は「3D マップ」でも表示。タイムラインと、イベントの作成・画像の追加の入力もあり。期間（既定は 90 日）は記録・画像を読み込む範囲",
    make: (r) => {
      const card = masterCardData("event", r)!;
      const ev = card.data.name;
      const key = card.key;
      const e = (role: string) => `e.${q(r.col(EVENT, role))}`;
      const data: DataDef[] = [card.data];
      const links: DataLink[] = [];
      const add = (d: DataDef) => {
        data.push(d);
        links.push(link(ev, key, d.name, key));
      };
      // イベントのもの: 紐付けたものと、期間（終了がなければ今まで）と範囲の中のもの。イベントと記録の組ごとに 1 行
      const inEvent = (kind: string, name: string, time: string, types: string[]): DataDef => {
        const t = r.table(kind);
        const c = (role: string) => `t.${q(r.col(kind, role))}`;
        const linked = r.has(EVENT_LINK)
          ? `SELECT l.${q(r.col(EVENT_LINK, "event"))} AS ev, l.${q(r.col(EVENT_LINK, "item"))} AS item FROM ${r.table(EVENT_LINK)} l WHERE l.${q(r.col(EVENT_LINK, "type"))} IN (${types.map((x) => `'${x}'`).join(", ")})
  UNION
  `
          : "";
        const text = `WITH p AS (
  ${linked}SELECT ${e("id")} AS ev, ${c("id")} AS item FROM ${r.table(EVENT)} e JOIN ${t} t
    ON ${c(time)} >= ${e("start")} AND ${c(time)} <= COALESCE(${e("end")}, NOW()) AND ST_INTERSECTS(t."SHAPE", e."SHAPE") = 1
)
SELECT p.ev AS ${q(key)}, t.* FROM p JOIN ${t} t ON ${c("id")} = p.item${has(r, kind, "deleted") ? `\nWHERE ${c("deleted")} IS NULL` : ""}`;
        return { name, lang: "sql", text, key: kind === OBS ? "OBJECTID" : r.col(kind, "id"), time: r.col(kind, time) };
      };
      const obs = "イベントの観測記録";
      if (r.has(OBS)) add(inEvent(OBS, obs, "imageTime", ["observation"]));
      const ref = "イベントの参考情報";
      if (r.has(REF)) add(inEvent(REF, ref, "time", ["referenceInfo", "info"]));
      const img = "イベントの画像";
      if (r.has(IMG) && r.has(EVENT_LINK)) {
        add({
          name: img, lang: "sql", key: r.col(IMG, "id"), time: r.col(IMG, "acquired"),
          text: `SELECT l.${q(r.col(EVENT_LINK, "event"))} AS ${q(key)}, ${imageColumns(r, "i").join(", ")}\nFROM ${r.table(EVENT_LINK)} l JOIN ${r.table(IMG)} i ON i.${q(r.col(IMG, "id"))} = l.${q(r.col(EVENT_LINK, "item"))}\nWHERE l.${q(r.col(EVENT_LINK, "type"))} = 'image'`,
        });
      }
      const refSpec = overlayOf("reference", r)?.spec;
      const layers: MapLayer[] = [
        ...(r.has(REF) && refSpec ? [{ id: "ref", title: "参考情報", data: ref, lang: "sql" as const, text: "", link: "filter" as const, map: [{ ...refSpec, color: has(r, REF, "reliability") ? r.col(REF, "reliability") : "" }] }] : []),
        ...(r.has(OBS) ? [{ id: "obs", title: "観測記録", data: obs, lang: "sql" as const, text: "", link: "filter" as const, map: [] }] : []),
      ];
      const bottom: At = [6, 9, 6, 6];
      const lists = tabs([
        r.has(OBS) ? panel("t6", "table", "観測記録", bottom, { data: obs, text: obsList(r, obs) }) : null,
        r.has(REF) ? panel("t7", "table", "参考情報", bottom, {
          data: ref, text: listSql(r, REF, ref, [["time", "日時", "time"], ["title", "題"], ["source", "出典"], ["reliability", "確度"], ["summary", "要約"]], [r.col(REF, "id")], `${q(r.col(REF, "time"))} DESC`),
        }) : null,
        r.has(IMG) && r.has(EVENT_LINK) ? panel("t8", "table", "紐付けた画像", bottom, {
          data: img, text: listSql(r, IMG, img, [["acquired", "撮像日時", "time"], ["sensor", "センサー"], ["angle", "オフナディア角"]], [r.col(IMG, "id")], `${q(r.col(IMG, "acquired"))} DESC`),
        }) : null,
      ]);
      const state = has(r, EVENT, "status");
      const map = panel("t3", "map", "範囲と記録", [3, 0, 5, 9], {
        data: ev, link: "filter", text: `SELECT ${[key, "名前"].map(q).join(", ")}, ${state ? '"状態", ' : ""}"開始", "終了", "SHAPE" FROM ${q(ev)}`,
        map: [overlaySpec("イベントの範囲", "area", state ? "状態" : "", EVENT_COLORS, 0.25)], layers, mapOpts: { popup: true, legend: true, scale: true, follow: true },
      });
      return {
        title: "イベント対応", description: "イベントごとの範囲・期間の中の記録・参考情報・画像", period: "90d",
        data, links,
        panels: [
          ...(state ? [topList("t1", "状態", ev, "状態")] : []),
          panel("t2", "masterCard", "イベントのカード", [0, 0, 3, 9], { data: ev, text: masterCardPanelSql(ev), build: null, masterCard: { kind: "event", key } }),
          ...tabs([map, in3d(r, map, "t9")]),
          inputAt("t4", "events", [8, 0, 4, 9], r.has(IMG) && r.has(EVENT_LINK) ? img : ""),
          panel("t5", "chart", "イベントの期間", [0, 9, lists.length ? 6 : 12, 6], {
            data: ev, link: "highlight", text: `SELECT ${q(key)}, "名前", "開始", COALESCE("終了", NOW()) AS "終わり"${state ? ', "状態"' : ""} FROM ${q(ev)} WHERE "開始" IS NOT NULL ORDER BY "開始" DESC`,
            chart: { ...chart("bar"), kind: "timeline", x: "名前", ys: ["開始", "終わり"], color: state ? "状態" : "", ...(state ? { colors: EVENT_COLORS } : {}) },
            note: "開始〜終了の帯（終了がなければ現在まで）。帯を押すとそのイベントを選択",
          }),
          ...lists,
        ],
      };
    },
  },
];
