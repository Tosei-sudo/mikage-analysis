// MIKAGE の表の行の読み方（mikage/core/request の store.request_of・history_row_of・shot_row_of、groups.groups_of・tree）と、
// その TS への移し（src/request/rows.ts）を比べる。乱数で作った属性（文字の数・空白・範囲外の値・日時の書き方）を同じ JSON で通す。
import { describe, expect, it } from "vitest";
import SCHEMA from "../../src/schema/mikage-schema.json";
import { historyRowOf, requestOf, requestOrder, shotRowOf, teamTree, teamsOf } from "../../src/request/rows";
import { MIKAGE, rng, runRequestPython } from "./request-run";

type Rng = ReturnType<typeof rng>;

/** 表の役割 → 属性名（MIKAGE から取り込んだ表の定義）。 */
function rolesOf(table: string): Record<string, string> {
  const t = (SCHEMA.tables as Record<string, { fields: { name: string; role?: string }[] }>)[table];
  const out: Record<string, string> = {};
  for (const f of t.fields) if (f.role && !(f.role in out)) out[f.role] = f.name;
  return out;
}

const FIELDS = {
  request: rolesOf("TBL_IMAGING_REQUEST"), history: rolesOf("TBL_REQUEST_HISTORY"), shot: rolesOf("TBL_REQUEST_SHOT"),
  group: rolesOf("TBL_REQUEST_GROUP"),
};

const MS = Date.parse("2026-12-20T00:00:00Z");

function numberish(r: Rng): unknown {
  return r.pick([null, "", " ", r.int(-5, 1200), r.int(0, 999) + 0.5, `${r.int(0, 900)}`, ` ${r.int(1, 9)}.25 `, "abc", "1e2", "-3", "nan", "inf", true, 0]);
}

function timeish(r: Rng): unknown {
  const ms = MS + r.int(-40, 40) * 86_400_000 + r.int(0, 86_399) * 1000;
  const iso = new Date(ms).toISOString();
  return r.pick([null, "", ms, ms, `${iso.slice(0, 10)} ${iso.slice(11, 19)}`, iso.slice(0, 10), iso, `${iso.slice(0, 19)}+09:00`, "あした"]);
}

const words = (r: Rng, xs: readonly string[]) => r.pick([null, "", ...xs, ` ${r.pick(xs)} `, "ほか"]);

function requestAttrs(r: Rng, i: number): Record<string, unknown> {
  const f = FIELDS.request;
  const a: Record<string, unknown> = { OBJECTID: r.chance(0.9) ? i + 1 : null };
  a[f.id] = r.chance(0.05) ? r.pick(["", " ", null]) : r.chance(0.1) ? ` R${i} ` : `R${String(i).padStart(3, "0")}`;
  a[f.name] = r.pick([null, "", `依頼${r.int(0, 5)}`, " 港の監視 "]);
  a[f.managementNo] = r.pick([null, "", 120, 120.0, 7.5, "K-12"]);
  a[f.identificationNo] = r.pick([null, 3, "ID9"]);
  a[f.group] = words(r, ["第1班", "第2班"]);
  a[f.category] = words(r, ["定点", "臨時"]);
  a[f.achieve] = words(r, ["毎回", "期間内1回"]);
  a[f.start] = timeish(r);
  a[f.end] = timeish(r);
  a[f.repeat] = r.pick([null, "", "曜日:月水金", " 間隔:2 "]);
  a[f.status] = words(r, ["有効", "停止", "完了", "申請中", "差し戻し", "却下"]);
  a[f.priority] = numberish(r);
  a[f.boost] = numberish(r);
  a[f.kind] = words(r, ["任意", "光学", "SAR", "IR"]);
  a[f.series] = r.pick([null, "", "ALOS, ASNARO", "ALOS、GRUS,", " WorldView "]);
  a[f.satellites] = r.pick([null, "", "ALOS-4,  ICEYE-X2", "、"]);
  a[f.modes] = r.pick([null, "スポットライト"]);
  for (const k of ["offNadirMin", "offNadirMax", "incidenceMin", "incidenceMax", "resolution", "cloudNoGo", "timesGap"]) a[f[k]] = numberish(r);
  a[f.lookSide] = words(r, ["任意", "右", "左"]);
  a[f.orbitDir] = words(r, ["任意", "昇交", "降交"]);
  a[f.timeOfDay] = words(r, ["任意", "昼", "夜", "時刻"]);
  a[f.timeFrom] = r.pick([null, "", "9:00", "１０時", "24:00", "25:00", "7:5", "10時30分", "x"]);
  a[f.timeTo] = r.pick([null, "15:00", "3:00"]);
  a[f.timesMin] = numberish(r);
  a[f.timesMax] = numberish(r);
  a[f.systems] = r.pick([null, "システムA", "システムA、システムB"]);
  a[f.shapeKind] = words(r, ["範囲", "点"]);
  a[f.namedAreaId] = r.pick([null, "", "NA-1"]);
  a[f.requester] = r.pick([null, " 須藤 "]);
  a[f.note] = r.pick([null, "メモ"]);
  a[f.created] = r.pick([null, MS - 86_400_000, "x"]);
  a[f.updated] = r.pick([null, MS]);
  return a;
}

function geometryOf(r: Rng): unknown {
  if (r.chance(0.2)) return r.pick([null, {}, { rings: "x" }]);
  const x = 130 + r.next(), y = 35 + r.next();
  return { rings: [[[x, y, 0], [x + 0.1, y], [x + 0.1, y + 0.1], [x, y]]] };
}

function historyAttrs(r: Rng): Record<string, unknown> {
  const f = FIELDS.history;
  return {
    [f.requestId]: r.pick([null, "", "R001", " R002 "]), [f.day]: r.pick([null, "2026-12-19", "2026-12-19T00:00:00", " 2026-12-18 "]),
    [f.result]: r.pick([null, "", "採用", "見送り", "要求外"]), [f.captured]: r.pick([null, "", "未判定", "撮像済み", "未撮像", "不明"]),
    [f.adoption]: r.pick([null, "採用", "不採用"]), [f.boostDone]: numberish(r), [f.shotId]: r.pick([null, "", "S1", " S2 "]),
  };
}

function shotAttrs(r: Rng): Record<string, unknown> {
  const f = FIELDS.shot;
  return {
    [f.shotId]: r.pick(["S1", " S2 ", ""]), [f.day]: r.pick(["2026-12-19", "2026-12-19 00:00:00", null]), [f.satellite]: r.pick([null, "ALOS-4"]),
    [f.passTime]: timeish(r), [f.scenes]: numberish(r), [f.requestId]: r.pick(["", "R001"]), [f.sensor]: r.pick([null, "PALSAR-3"]),
    [f.mode]: r.pick([null, " スポットライト "]), [f.captured]: r.pick([null, "撮像済み", "未撮像", "x"]), [f.uncounted]: numberish(r),
    [f.team]: r.pick([null, "第1班"]),
  };
}

function groupAttrs(r: Rng, names: string[]): Record<string, unknown> {
  const f = FIELDS.group;
  return {
    OBJECTID: r.int(1, 99), [f.name]: r.pick([...names, "", " ", null]), [f.order]: r.pick([null, "", 1, 2, 2.5, "3", "x", 0]),
    [f.parent]: r.pick([null, "", ...names, "ない班"]), [f.users]: "a, b", [f.active]: r.pick([null, 1, 0]),
  };
}

function caseOf(seed: number) {
  const r = rng(seed);
  const names = ["全体", "第1班", "第2班", "第3班", "第1班", "ＡＢ"];
  return {
    op: "rows", seed, fields: FIELDS,
    requests: Array.from({ length: r.int(1, 12) }, (_, i) => ({ attributes: requestAttrs(r, i), geometry: geometryOf(r) })),
    history: Array.from({ length: r.int(0, 8) }, () => historyAttrs(r)),
    shots: Array.from({ length: r.int(0, 8) }, () => shotAttrs(r)),
    groups: Array.from({ length: r.int(0, 7) }, () => groupAttrs(r, names)),
  };
}

function runTs(c: ReturnType<typeof caseOf>) {
  const requests = requestOrder(c.requests.map((x) => requestOf(x.attributes, x.geometry, c.fields.request)).filter((x) => x !== null));
  const teams = teamsOf(c.groups, c.fields.group);
  return {
    requests: requests.map((q) => {
      const { lookSide, ...rest } = q;
      return { ...rest, lookSide, start: Number.isFinite(q.start) ? q.start : null, end: Number.isFinite(q.end) ? q.end : null };
    }),
    history: c.history.map((a) => historyRowOf(a, c.fields.history)),
    shots: c.shots.map((a) => {
      const s = shotRowOf(a, c.fields.shot);
      return { ...s, passTime: s.passTime !== null && Number.isFinite(s.passTime) ? s.passTime : null };
    }),
    groups: teams.map((g) => [g.name, g.order, g.parent]),
    tree: teamTree(teams).map(([g, d]) => [g.name, d, g.parent]),
  };
}

/** Python の依頼の値のうち TS が持つもの。 */
const KEEP = ["id", "name", "managementNo", "identificationNo", "group", "category", "achieve", "start", "end", "repeat", "status", "priority",
  "boost", "kind", "series", "satellites", "modes", "offNadirMin", "offNadirMax", "incidenceMin", "incidenceMax", "lookSide", "orbitDir",
  "resolution", "timeOfDay", "timeFrom", "timeTo", "cloudNoGo", "timesMin", "timesMax", "timesGap", "systems", "shapeKind", "namedAreaId",
  "requester", "note", "created", "updated", "rings", "objectId"];

const picked = (o: Record<string, unknown>) => Object.fromEntries(KEEP.map((k) => [k, o[k] ?? null]));

describe.skipIf(MIKAGE === null)("MIKAGE の表の行の読み方（Python と同じ）", () => {
  it("依頼・出力履歴・撮像の範囲・チーム", () => {
    const cases = Array.from({ length: 200 }, (_, i) => caseOf(20_000 + i));
    const py = runRequestPython(cases);
    cases.forEach((c, i) => {
      expect(py[i]?.error, `種 ${c.seed}（Python）`).toBeUndefined();
      const ts = JSON.parse(JSON.stringify(runTs(c)));
      ts.requests = ts.requests.map(picked);
      py[i].requests = py[i].requests.map(picked);
      expect(ts, `種 ${c.seed}`).toEqual(py[i]);
    });
  });
});
