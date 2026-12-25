// 衛星とモードの紐付け（satelliteModes。MIKAGE の docs/features/plan.md「衛星とモードの紐付け」）: 設定ファイルと表から、
// 行のある衛星はその行のモードだけ、行のない衛星はセンサー名のモード。計算の決まりが MIKAGE と同じことは tests/compare で。
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ rows: {} as Record<string, Record<string, unknown>[]>, fail: "" }));
vi.mock("../../src/core/data.js", () => ({ S: { cfg: null } })); // 画面を読まない（設定ファイルだけ使う）
vi.mock("../../src/ui/sql/state", () => ({
  tables: { peek: () => Object.keys(state.rows).map((name, i) => ({ name, kind: name, at: "", roles: {}, url: `https://example.com/arcgis/rest/services/M/FeatureServer/${i}` })) },
  forgetTables: () => undefined,
  query: async (_: string, text: string) => {
    const name = text.replace(/^SELECT \* FROM /, "").replace(/"/g, "");
    if (name === state.fail) throw new Error("表がない");
    const rows = state.rows[name], columns = [...new Set(rows.flatMap((r) => Object.keys(r)))];
    return { columns, rows: rows.map((r) => columns.map((c) => r[c] ?? null)) };
  },
}));

import { S } from "../../src/core/data.js";
import { forgetSatellites, loadSatellites } from "../../src/orbit/load";

const TLE1 = "1 99001U 26001A   26359.50000000  .00000100  00000-0  40000-4 0  9990";
const TLE2 = "2 99001  97.8000 300.0000 0001300  90.0000 270.0000 14.80000000    10";
const url = (name: string) => `https://example.com/arcgis/rest/services/M/FeatureServer/${name}`;
const CONFIG = {
  satelliteCatalogs: [{ label: "衛星", url: url("0"), fields: { name: "SAT_NAME", id: "NORAD_ID", satId: "SAT_ID", sensor: "SENSOR", tle1: "TLE1", tle2: "TLE2" } }],
  sensorCatalogs: [{ label: "モード", url: url("1"), fields: { sensor: "SENSOR", mode: "SENSOR_MODE", modeId: "MODE_ID", swath: "SWATH", primary: "IS_DEFAULT" } }],
  satelliteModes: url("2"),
};
const sat = (n: number, name: string) => ({ SAT_ID: `SAT-00000${n}`, SAT_NAME: name, NORAD_ID: String(n), SENSOR: name, TLE1, TLE2 });
const link = (s: number, m: number, d = 0) => ({ LINK_ID: `${s}-${m}`, SAT_ID: `SAT-00000${s}`, MODE_ID: `MODE-00000${m}`, IS_DEFAULT: d });

const modesOf = async () => {
  forgetSatellites();
  const { sats, problems } = await loadSatellites();
  const by: Record<string, string[]> = {};
  for (const s of sats) (by[s.name] ??= []).push(`${s.mode ?? "-"} ${s.swath}${s.primary ? " 既定" : ""}`);
  return { by, problems, sensors: Object.fromEntries(sats.map((s) => [s.name, s.sensor])) };
};

describe("衛星とモードの紐付け", () => {
  beforeEach(() => {
    state.fail = "";
    state.rows = {
      TBL_SATELLITE: [sat(1, "衛星A"), sat(2, "衛星B"), sat(3, "衛星C"), sat(4, "衛星D")],
      TBL_SENSOR_MODE: [
        { MODE_ID: "MODE-000001", SENSOR: "共通", SENSOR_MODE: "α", SWATH: 10, IS_DEFAULT: 1 }, { MODE_ID: "MODE-000002", SENSOR: "共通", SENSOR_MODE: "β", SWATH: 30 },
        { MODE_ID: "MODE-000003", SENSOR: "共通", SENSOR_MODE: "θ", SWATH: 100 }, { MODE_ID: "MODE-000004", SENSOR: "衛星D", SENSOR_MODE: "x", SWATH: 5 },
      ],
      TBL_SATELLITE_MODE_LINK: [link(1, 1), link(1, 2, 1), link(2, 2), link(3, 1), link(3, 3)],
    };
    (S as { cfg: unknown }).cfg = { raw: CONFIG };
  });

  it("A は α・β、B は β、C は α・θ、紐付けのない D はセンサー名のモード（モードは 1 行ずつ）", async () => {
    const { by, problems, sensors } = await modesOf();
    expect(by).toEqual({ 衛星A: ["α 10", "β 30 既定"], 衛星B: ["β 30"], 衛星C: ["α 10 既定", "θ 100"], 衛星D: ["x 5"] });
    expect(problems).toEqual([]);
    // 撮像のセンサー名は衛星のまま（年間撮像上限・障害情報の照合に使う）
    expect(sensors).toEqual({ 衛星A: "衛星A", 衛星B: "衛星B", 衛星C: "衛星C", 衛星D: "衛星D" });
  });

  it("モードのない行は使わずに知らせ、表を読めなければセンサー名のモード", async () => {
    state.rows.TBL_SATELLITE_MODE_LINK = [link(1, 1), link(1, 9), link(4, 8)];
    const lost = await modesOf();
    expect(lost.by).toMatchObject({ 衛星A: ["α 10 既定"], 衛星D: ["x 5"] });
    expect(lost.problems).toEqual(["衛星とモードの紐付け: センサーモードにないモード ID MODE-000008、MODE-000009（2 件）"]);
    state.fail = "TBL_SATELLITE_MODE_LINK";
    const failed = await modesOf();
    expect(failed.by).toMatchObject({ 衛星A: ["- 10"], 衛星D: ["x 5"] });
    expect(failed.problems).toEqual(["衛星とモードの紐付けの取得に失敗: 表がない"]);
  });
});
