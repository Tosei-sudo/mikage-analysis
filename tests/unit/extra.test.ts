// 設定ファイルの analysisTables（データベースのビューを公開したサービスなど）を SQL の表にする。
import { describe, expect, it } from "vitest";
import { expandExtra, extraEntries, serviceName, sqlName } from "../../src/sql/extra";
import { sqlTables } from "../../src/sql/tables";

const SV = "https://gis.example.jp/server/rest/services/MIKAGE_DASHBOARD/FeatureServer";
const OBS = "https://gis.example.jp/server/rest/services/MIKAGE/FeatureServer/7";

describe("analysisTables の書き方", () => {
  it("サービスの URL・レイヤーの URL・オブジェクト。同じ URL は 1 つ", () => {
    const problems: string[] = [];
    const list = extraEntries([`${SV}/`, { url: `${SV}/3?f=json`, name: "VW_X", label: "ビュー X", where: "STATE = 1" }, SV], problems);
    expect(problems).toEqual([]);
    expect(list).toEqual([
      { url: SV, service: true, name: "", label: "", where: null, at: "analysisTables[0]" },
      { url: `${SV}/3`, service: false, name: "VW_X", label: "ビュー X", where: "STATE = 1", at: "analysisTables[1]" },
    ]);
  });
  it("1 つだけなら配列でなくても", () => {
    expect(extraEntries(SV, []).map((e) => e.at)).toEqual(["analysisTables"]);
  });
  it("読めないものは理由を言って飛ばす", () => {
    const problems: string[] = [];
    const list = extraEntries([3, "https://gis.example.jp/server/rest/services/X/ImageServer", `${SV}/query`, { url: SV, name: "A" }, { url: `${SV}/1`, name: "1 番-表" }], problems);
    expect(list.map((e) => [e.url, e.name])).toEqual([[SV, ""], [`${SV}/1`, "T_1_番_表"]]);
    expect(problems).toHaveLength(5);
    expect(problems[0]).toContain("analysisTables[0]");
    expect(problems[3]).toContain("レイヤーの URL のときだけ");
  });
});

describe("SQL での名前", () => {
  it("所有者を外し、文字・数字・_ 以外は _", () => {
    expect(sqlName("MIKAGE.VW_OBS_RECORD")).toBe("VW_OBS_RECORD");
    expect(sqlName("gdb.MIKAGE.VW_PLAN_SHOT")).toBe("VW_PLAN_SHOT");
    expect(sqlName("観測記録 (ビュー)")).toBe("観測記録_ビュー");
    expect(sqlName("2026 集計")).toBe("T_2026_集計");
    expect(sqlName("…")).toBe("TABLE");
  });
  it("サービスの名前", () => {
    expect(serviceName(SV)).toBe("MIKAGE_DASHBOARD");
    expect(serviceName(`${SV}/3`)).toBe("MIKAGE_DASHBOARD");
  });
});

describe("サービスを開く", () => {
  const info = {
    layers: [
      { id: 0, name: "MIKAGE.VW_OBS_RECORD", type: "Feature Layer" },
      { id: 1, name: "グループ", type: "Group Layer", subLayerIds: [2] },
      { id: 2, name: "VW_NAMED_AREA_STATUS" },
      { id: 5, name: "画像", type: "Raster Layer" },
    ],
    tables: [{ id: 3, name: "VW_PLAN_QUOTA_USAGE" }],
  };
  it("中のレイヤーと表をすべて（グループ・ラスターは除く）。MIKAGE の表と同じ URL は飛ばす", async () => {
    const asked: string[] = [];
    const ask = async (url: string) => { asked.push(url); return url === SV ? info : { name: "MIKAGE.TBL_OBSERVATION" }; };
    const problems: string[] = [];
    const out = await expandExtra(extraEntries([SV, `${SV}/0`, OBS], problems), ask, new Set([OBS.toLowerCase()]), problems);
    expect(problems).toEqual([]);
    expect(asked.sort()).toEqual([SV, `${SV}/0`, OBS].sort());
    expect(out.map((x) => [x.url, x.name, x.title])).toEqual([
      [`${SV}/0`, "VW_OBS_RECORD", "MIKAGE.VW_OBS_RECORD（MIKAGE_DASHBOARD）"],
      [`${SV}/2`, "VW_NAMED_AREA_STATUS", "VW_NAMED_AREA_STATUS（MIKAGE_DASHBOARD）"],
      [`${SV}/3`, "VW_PLAN_QUOTA_USAGE", "VW_PLAN_QUOTA_USAGE（MIKAGE_DASHBOARD）"],
    ]);
  });
  it("名前と題名を書いたレイヤーは聞かない。聞けなかったサービスは理由を言う", async () => {
    const asked: string[] = [];
    const ask = async (url: string) => { asked.push(url); throw new Error("つながらない"); };
    const problems: string[] = [];
    const out = await expandExtra(extraEntries([SV, { url: `${SV}/9`, name: "VW_Y", label: "Y" }], problems), ask, new Set(), problems);
    expect(asked).toEqual([SV]);
    expect(out.map((x) => [x.name, x.title])).toEqual([["VW_Y", "Y（MIKAGE_DASHBOARD）"]]);
    expect(problems[0]).toContain("サービスの情報の取得に失敗: つながらない");
  });
});

describe("表の一覧", () => {
  it("MIKAGE の表のあと。MIKAGE の表の名前・このページの表の名前とは重ねない", () => {
    const srcs = new Map([["TBL_OBSERVATION", [{ spec: { t: "TBL_OBSERVATION" }, url: OBS, at: "observationStores[0].url", label: "", fields: {}, where: null }]]]);
    const tables = sqlTables(srcs, [
      { url: `${SV}/0`, name: "VW_OBS_RECORD", title: "a", where: null, at: "analysisTables/0" },
      { url: `${SV}/1`, name: "TBL_OBSERVATION", title: "b", where: null, at: "analysisTables/1" },
      { url: `${SV}/2`, name: "TBL_SATELLITE", title: "c", where: "X = 1", at: "analysisTables/2" },
      { url: `${SV}/3`, name: "records", title: "d", where: null, at: "analysisTables/3" },
      { url: `${SV}/4`, name: "vw_obs_record", title: "e", where: null, at: "analysisTables/4" },
    ]);
    const obs = tables.find((t) => t.url === OBS)!;
    expect(obs.name).toBe("TBL_OBSERVATION");
    expect(obs.extra).toBeUndefined();
    expect(tables.filter((t) => t.extra).map((t) => [t.name, t.kind, t.where])).toEqual([
      ["VW_OBS_RECORD", "", null], ["TBL_OBSERVATION_2", "", null], ["TBL_SATELLITE_2", "", "X = 1"], ["records_2", "", null], ["vw_obs_record_2", "", null],
    ]);
  });
});
