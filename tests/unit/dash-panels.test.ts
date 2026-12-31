// ダッシュボードのパネルの中身: テンプレートの自分の SQL のパネル・題の見当・目標の件数・SQL の誤りの文・PowerPoint の表の大きさ。
import { describe, expect, it } from "vitest";
import { buildTitle, type BuildSpec } from "../../src/dash/model";
import { forecast, goalDigits, goalWords, timedValues } from "../../src/dash/forecast";
import { Resolver, TEMPLATES } from "../../src/dash/templates";
import { sqlMessage } from "../../src/sql/engine";
import { fitTable } from "../../src/export/pptx";
import { msAt } from "../../src/core/zone";

const KINDS = ["TBL_OBSERVATION", "TBL_IMAGE_CATALOG", "TBL_IMAGE_DONE", "TBL_NAMED_AREA", "TBL_SATELLITE", "TBL_REQUEST_HISTORY", "TBL_FEATURE_USE", "TBL_TRAINING_RESULT", "TBL_ALERT_LOG"];
const COUNT: BuildSpec = { group: "", time: "", measure: "count", of: "", split: "" };

describe("テンプレートのパネル（自分で書いた SQL）", () => {
  const made = TEMPLATES.map((t) => ({ id: t.id, panels: t.make(new Resolver(KINDS.map((k) => ({ name: k, kind: k, roles: {}, columns: [] })))).panels }));

  it("数を集計した数値は、行の数（いつも 1）でなくその列を出す", () => {
    for (const { id, panels } of made) for (const p of panels) {
      if (p.kind !== "number" || !p.text || !/^SELECT (COUNT|SUM|AVG|ROUND)\(/.test(p.text)) continue;
      const column = p.number?.value ?? "";
      expect(column, `${id} ${p.title}`).not.toBe("");
      expect(p.text, `${id} ${p.title}`).toContain(`AS "${column}"`);
    }
  });

  it("棒でないグラフは項目と値の列を決めてある（空だと形が自動の棒になる）", () => {
    for (const { id, panels } of made) for (const p of panels) {
      if (p.kind !== "chart" || !p.chart || p.chart.kind === "bar") continue;
      expect(p.chart.x, `${id} ${p.title}`).not.toBe("");
      expect(p.chart.ys.length, `${id} ${p.title}`).toBeGreaterThan(0);
    }
  });
});

describe("題・誤りの文", () => {
  it("カレンダーの題はデータの名前（「件数」にしない）", () => {
    expect(buildTitle("calendar", "観測", COUNT)).toBe("観測");
    expect(buildTitle("number", "観測", COUNT)).toBe("件数");
  });
  it("ない列・ない表は日本語だけで", () => {
    expect(sqlMessage(new Error('no such column: "ACQ_TIME" - should this be a string literal in single-quotes?'))).toBe('該当する列なし: "ACQ_TIME"');
    expect(sqlMessage(new Error("no such column: t.NAI"))).toBe("該当する列なし: t.NAI");
    expect(sqlMessage(new Error("no such table: TBL_NAI"))).toBe("該当する表なし: TBL_NAI（使用可能な表は「SQL・地図」の画面の左の「データ」）");
  });
});

describe("目標・見通し", () => {
  const now = msAt(2026, 11, 8);
  const values = Array.from({ length: 7 }, (_v, i) => ({ t: msAt(2026, 11, i + 1), v: 1 }));

  it("件数を数えるときの見通しは整数。値の列・決めた桁はそのとおり", () => {
    const g = forecast([...values, { t: msAt(2026, 11, 3), v: 1 }], { span: "month", method: "linear" }, 100, now);
    expect(g.projected).toBeCloseTo(34.29, 1);
    expect(goalWords(g, { kind: "goal", value: "", unit: "件", digits: null }).text).toBe("このペースでは、月末に 34 件（目標の 34%。あと 66 件 不足）");
    expect(goalWords(g, { kind: "goal", value: "面積", unit: "", digits: null }).text).toContain("34.286");
    expect(goalDigits({ value: "", digits: 1 })).toBe(1);
  });

  it("0 行は「日時の列なし」でなく 0 として", () => {
    expect(timedValues(["日時", "名前"], [], { time: "", value: "" })).toEqual({ values: [], problem: "" });
    expect(timedValues(["名前"], [["a"]], { time: "", value: "" }).problem).toContain("日時の列なし");
  });
});

describe("PowerPoint の表", () => {
  const uuid = "fc374566-2935-4a7a-a1cc-b5b56783daac";
  it("折り返す行が多ければ、下の時刻に重ならない行数まで。列の幅は中身で分ける", () => {
    const head = ["OBJECTID", "OBS_ID", "IMAGE_ID", "IMAGE_NAME", "IMAGE_TIME", "OBJECT_ID", "OBJECT_NAME", "KIND"];
    const rows = Array.from({ length: 18 }, (_v, i) => [String(i), uuid, "OPTX1_20261123_0130", "OPTX1_20261123_0130.tif", "2026-11-23 10:30:00", uuid, "横須賀 支援船 -1", "船舶 > 支援船 > 〇〇級"]);
    const { rows: got, colW } = fitTable(head, rows);
    expect(colW.reduce((n, x) => n + x, 0)).toBeLessThanOrEqual(12.54);
    expect(colW[0]).toBeLessThan(colW[1]);
    expect(got.length).toBeGreaterThan(8);
    expect(got.length).toBeLessThan(18);
  });
  it("短い表はそのまま全部。長い文字は省く", () => {
    const { rows, colW } = fitTable(["種類", "件数"], Array.from({ length: 18 }, (_v, i) => ["貨物船", String(i)]));
    expect(rows.length).toBe(18);
    expect(colW.reduce((n, x) => n + x, 0)).toBeLessThan(4);
    expect(fitTable(["備考"], [["あ".repeat(500)]]).rows[0][0]).toMatch(/^あ+…$/);
  });
});
