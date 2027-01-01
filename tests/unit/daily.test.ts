// 日次の計算の材料と Web ツール「日次の計算」（src/daily）: 読んだ答えの覚え方（MIKAGE の Recorder と同じキー・ページングをまとめる・
// 件数の上限・読めなかった理由）、MIKAGE と同じ where、材料の衛星・障害情報の形、ツールの呼び方（トークン・ジョブ・結果・
// 届かないとき）。MIKAGE と同じ材料・同じ計算になるかは e2e（tests/e2e/daily-material.test.ts）が模擬サーバーで確かめる。
import { describe, expect, it } from "vitest";
import { Outage } from "../../src/orbit/outages";
import type { SatelliteSpec } from "../../src/orbit/satellites";
import { materialSettings, outageJson, satelliteJson } from "../../src/daily/material-json";
import { type Ask, ReadError, Recorder, Stopped, askKey, queryKey } from "../../src/daily/recorder";
import { type HistoryRow, type StoreConfig, historyWhere, readDayShots } from "../../src/daily/reads";
import { type PlanView, remembered } from "../../src/dash/plan-files";
import { DailyTool, type Env, ToolFailed, ToolStopped, ToolUnavailable, dailyServiceOf } from "../../src/daily/service";

const URL0 = "https://gis.example/arcgis/rest/services/Requests/FeatureServer/0";

/** 模擬のレイヤー: rows を返す（ページングか、ID の一覧と objectIds）。聞かれたものを覚える。 */
function layer(rows: number, o: { paging: boolean; max: number }): { ask: Ask; asked: Record<string, string>[] } {
  const asked: Record<string, string>[] = [];
  const features = Array.from({ length: rows }, (_, i) => ({ attributes: { OBJECTID: i + 1, NAME: `r${i + 1}` } }));
  const ask: Ask = async (url, params) => {
    asked.push({ url, ...params });
    if (!url.endsWith("/query")) {
      return { fields: [{ name: "OBJECTID", type: "esriFieldTypeOID" }, { name: "NAME", type: "esriFieldTypeString" }, { name: "TARGET_DAY", type: "esriFieldTypeString" }], objectIdField: "OBJECTID",
        maxRecordCount: o.max, advancedQueryCapabilities: { supportsPagination: o.paging } };
    }
    if (params.returnIdsOnly === "true") return { objectIdFieldName: "OBJECTID", objectIds: features.map((f) => f.attributes.OBJECTID).reverse() };
    if (params.objectIds) {
      const ids = new Set(params.objectIds.split(",").map(Number));
      return { features: features.filter((f) => ids.has(f.attributes.OBJECTID)) };
    }
    const from = Number(params.resultOffset ?? 0);
    const n = Number(params.resultRecordCount ?? o.max);
    const page = features.slice(from, from + n);
    return { features: page, exceededTransferLimit: from + n < rows };
  };
  return { ask, asked };
}

describe("読んだ答えを覚える（MIKAGE の Recorder）", () => {
  it("ページングをまとめて 1 つの答えに。同じ問い合わせは 2 度聞かない。レイヤーの情報も覚える", async () => {
    const { ask, asked } = layer(5, { paging: true, max: 2 });
    const rec = new Recorder(ask);
    const got = await rec.queryAll(URL0, "1=1", "*", false);
    expect(got.map((f) => f.attributes!.NAME)).toEqual(["r1", "r2", "r3", "r4", "r5"]);
    const pages = asked.filter((a) => a.url.endsWith("/query"));
    expect(pages.map((a) => a.resultOffset)).toEqual(["0", "2", "4"]);
    expect(pages.every((a) => a.orderByFields === "OBJECTID" && a.returnGeometry === "false" && !a.outSR)).toBe(true);
    await rec.queryAll(`${URL0}/`, "1=1", "*", false);
    expect(asked.length).toBe(4);
    const reads = rec.reads();
    expect(reads.layers.map((l) => l.url)).toEqual([URL0]);
    expect(reads.answers).toEqual([{ op: "query", url: URL0, where: "1=1", outFields: "*", geometry: false, extra: {}, features: got }]);
  });

  it("ページングのないレイヤーは ID の一覧から（形は経度・緯度で）", async () => {
    const { ask, asked } = layer(3, { paging: false, max: 2 });
    const rec = new Recorder(ask);
    const got = await rec.queryAll(URL0, "NAME IS NOT NULL");
    expect(got.map((f) => f.attributes!.OBJECTID)).toEqual([1, 2, 3]);
    const byIds = asked.filter((a) => a.objectIds);
    expect(byIds.map((a) => a.objectIds)).toEqual(["1,2", "3"]);
    expect(byIds.every((a) => a.outSR === "4326" && a.returnGeometry === "true")).toBe(true);
  });

  it("上限を超えたら TooManyError（材料にも理由が入る）、cut なら先頭だけ", async () => {
    const rec = new Recorder(layer(5, { paging: true, max: 2 }).ask);
    await expect(rec.queryAll(URL0, "1=1", "*", false, {}, 3)).rejects.toThrow("件数が上限（3 件）を超過");
    expect(rec.reads().answers[0]).toMatchObject({ error: { kind: "TooManyError" } });
    const cut = await new Recorder(layer(5, { paging: true, max: 2 }).ask).queryAll(URL0, "1=1", "*", false, {}, 3, true);
    expect(cut.length).toBe(3);
  });

  it("読めなかったときは理由を覚える（取消は覚えない）", async () => {
    const rec = new Recorder(async () => {
      throw Object.assign(new Error("トークンが必要"), { code: 499 });
    });
    await expect(rec.askQuery(`${URL0}/query`, { where: "1=1" })).rejects.toBeInstanceOf(ReadError);
    expect(rec.reads().answers).toEqual([{ op: "ask", url: `${URL0}/query`, params: { where: "1=1" }, error: { kind: "EsriError", message: "トークンが必要", code: "499", detail: "" } }]);
    const stopped = new Recorder(layer(1, { paging: true, max: 2 }).ask, () => true);
    await expect(stopped.queryAll(URL0)).rejects.toBeInstanceOf(Stopped);
    expect(stopped.reads().answers).toEqual([]);
  });

  it("照らし合わせのキー: 引用符の外の空白・outFields の順・JSON のキーの順を問わない（f・token は見ない。MIKAGE の _where・_fields・_canon）", () => {
    expect(queryKey(URL0, "A = 'x  y'  AND B=1", "b,A", true)).toBe(queryKey(`${URL0}/`, "A = 'x  y' AND B=1", "A, b", true));
    expect(queryKey(URL0, "A = 'x  y'", "*", true)).not.toBe(queryKey(URL0, "A = 'x y'", "*", true));
    expect(askKey(`${URL0}/query`, { geometry: '{"x":1,"y":2}', f: "json", token: "t" })).toBe(askKey(`${URL0}/query`, { geometry: '{ "y": 2, "x": 1 }' }));
  });
});

describe("MIKAGE と同じ where（store.history_where）", () => {
  const f = { requestId: "REQ_ID", result: "RESULT", captured: "CAPTURED", boostDone: "BOOST_DONE", day: "TARGET_DAY", shotId: "SHOT_ID" };
  const store = { historyFields: f } as unknown as StoreConfig;
  it("まだ追う行・依頼の行・日の範囲", () => {
    expect(historyWhere(store, { openRows: true })).toBe(
      "((RESULT = '採用' AND (CAPTURED = '未判定' OR CAPTURED IS NULL)) OR (CAPTURED = '未撮像' AND (BOOST_DONE = 0 OR BOOST_DONE IS NULL)))");
    expect(historyWhere(store, { requestIds: ["a'b", "c"] })).toBe("REQ_ID IN ('a''b','c')");
    expect(historyWhere(store, { first: "2026-12-01", last: "2026-12-20" })).toBe("TARGET_DAY >= '2026-12-01' AND TARGET_DAY <= '2026-12-20'");
  });
});

describe("対象日の撮像の時刻（過ぎたパスを採用しない・最適化で書き出した案を保つ）", () => {
  const store = { label: "依頼", shots: URL0, shotFields: { shotId: "NAME", day: "TARGET_DAY" } } as unknown as StoreConfig;
  const row = { day: "2026-12-28", result: "採用", captured: "未判定", system: "OPT-X", satellite: "" } as HistoryRow;
  const wheres = async (day: string, history: HistoryRow[], s = store) => {
    const { ask, asked } = layer(1, { paging: true, max: 10 });
    await readDayShots(new Recorder(ask), s, day, history);
    return asked.filter((a) => a.url.endsWith("/query")).map((a) => `${a.where} ${a.returnGeometry}`);
  };
  it("書き出し済みでまだ撮れたか分からない行があるときだけ、その日の撮像の範囲を形なしで 1 回読む（始まる前の日も）", async () => {
    const one = ["TARGET_DAY >= '2026-12-28' AND TARGET_DAY <= '2026-12-28' false"];
    expect(await wheres("2026-12-28", [row, row])).toEqual(one);
    expect(await wheres("2026-12-29", [{ ...row, day: "2026-12-29" }])).toEqual(["TARGET_DAY >= '2026-12-29' AND TARGET_DAY <= '2026-12-29' false"]);
  });
  it("ほかの日・撮像の結果が分かった行・システムのない行だけなら読まない。撮像の範囲の表がなければ読まない", async () => {
    const others = [{ ...row, day: "2026-12-27" }, { ...row, captured: "未撮像" }, { ...row, result: "見送り" }, { ...row, system: "" }];
    expect(await wheres("2026-12-28", others)).toEqual([]);
    expect(await wheres("2026-12-28", [row], { ...store, shots: null })).toEqual([]);
  });
});

describe("材料の形（MIKAGE の項目名）", () => {
  const outage = new Outage({ id: "o1", satellite: "OPT-X1", start: 1, closed: ["true,right", "false,left"], maxOffNadir: 20, noNight: true, ordersPerDay: 3 });
  it("障害情報: snake_case、使えない方向は [昇交か, right|left]", () => {
    const j = outageJson(outage);
    expect(j).toMatchObject({ id: "o1", satellite: "OPT-X1", start: 1, max_off_nadir: 20, no_night: true, orders_per_day: 3, scenes_per_day: null, expected: null });
    expect(j.closed).toEqual([[false, "left"], [true, "right"]]);
  });
  it("衛星: 種別の名前は kind_given、日照は daylight_given、モードなしは null", () => {
    const sat = {
      name: "OPT-X1", id: "99001", tle1: "1", tle2: "2", maxOffNadir: 30, minOffNadir: 0, swath: 12, length: 12, scenesPerPass: 3, minInterval: 0,
      maxPerDay: 0, leadTime: 0, series: "OPT-X", lookSide: "both", sar: false, daylight: true, kindName: "光学", source: "カタログ", kind: "光学",
      maxSquint: 0, aliases: ["optx1"], outages: [outage],
    } as SatelliteSpec;
    const j = satelliteJson(sat);
    expect(j).toMatchObject({ kind_given: "光学", daylight_given: true, sensor: null, mode: null, primary: null, system: null, shotsPerPass: 0, aliases: ["optx1"] });
    expect((j.outages as unknown[]).length).toBe(1);
    expect("kindName" in j || "daylight" in j).toBe(false);
  });
  it("設定ファイルは計算が読むところだけ（サインイン・ほかのサービスは送らない）", () => {
    expect(materialSettings({ signIn: { kind: "portal" }, requestStores: [1], requestExports: [], observationStores: [], timeZones: [] }))
      .toEqual({ requestStores: [1], requestExports: [], timeZones: [] });
  });
});

// ---- Web ツール ----

const SVC = "https://gis.example/server/rest/services/MikageDaily/GPServer";

interface Sent { url: string; form: Record<string, string>; file: boolean }

/** 模擬のツール: answers(url) が答え。送ったもの・トークンの聞き直しを覚える。 */
function tool(answers: (url: string, form: Record<string, string>) => unknown, o: { direct?: boolean; fail?: boolean; mikage?: string } = {}) {
  const sent: Sent[] = [];
  let renewed = 0;
  let now = 0;
  const env: Env = {
    route: async (_url, renew) => {
      if (renew) renewed++;
      return { direct: o.direct ?? true, token: renew ? "t2" : "t1", expires: 0, why: o.direct === false ? "SAML" : "" };
    },
    fetch: (async (url: string, init: RequestInit) => {
      if (o.fail) throw new TypeError("Failed to fetch");
      const body = init.body as FormData | URLSearchParams;
      const form: Record<string, string> = {};
      let file = false;
      body.forEach((v, k) => {
        if (typeof v === "string") form[k] = v;
        else file = true;
      });
      sent.push({ url, form, file });
      return new Response(JSON.stringify(answers(url, form)), { status: 200 });
    }) as typeof fetch,
    now: () => now,
    sleep: async (ms) => {
      now += ms;
    },
  };
  const svc = dailyServiceOf({ service: SVC, task: `${SVC}/DailyPlan`, use: "server", timeoutSeconds: 5, mikage: o.mikage ?? "" })!;
  return { t: new DailyTool(svc, env), sent, renewed: () => renewed };
}

const RESULT = { kind: "mikage-daily-result", version: 2, mikage: "1.2.3", material: "abc", view: { stamp: "s1", cards: [] }, misses: [] };

describe("Web ツール「日次の計算」を呼ぶ", () => {
  it("state の daily を読む（URL でなければ null、時間の既定 180 秒）", () => {
    expect(dailyServiceOf(null)).toBeNull();
    expect(dailyServiceOf({ service: "nope" })).toBeNull();
    expect(dailyServiceOf({ service: `${SVC}/` })).toEqual({ service: SVC, task: `${SVC}/DailyPlan`, use: "server", timeoutSeconds: 180, mikage: "" });
    expect(dailyServiceOf({ service: SVC, use: "local" })!.use).toBe("local");
  });

  it("材料を上げ（multipart のファイル）、計算させ、終わるまで聞いて結果を読む。トークンはフォームに", async () => {
    let polls = 0;
    const { t, sent } = tool((url) => {
      if (url.endsWith("/uploads/upload")) return { success: true, item: { itemID: "i1" } };
      if (url.endsWith("/submitJob")) return { jobId: "j1", jobStatus: "esriJobSubmitted" };
      if (url.endsWith("/jobs/j1")) return { jobId: "j1", jobStatus: ++polls < 3 ? "esriJobExecuting" : "esriJobSucceeded" };
      if (url.endsWith("/jobs/j1/results/result")) return { paramName: "result", dataType: "GPString", value: JSON.stringify(RESULT) };
      return { error: { code: 400, message: "?" } };
    });
    expect(await t.upload(new Blob(["PK"]))).toBe("i1");
    expect(sent[0]).toMatchObject({ url: `${SVC}/uploads/upload`, file: true, form: { f: "json", token: "t1" } });
    const r = await t.run("i1", [{ op: "reset" }]);
    expect(r.view.stamp).toBe("s1");
    const submit = sent.find((x) => x.url.endsWith("/submitJob"))!;
    expect(submit.form).toMatchObject({ material: '{"itemID":"i1"}', changes: '[{"op":"reset"}]', f: "json", token: "t1" });
    expect("write" in submit.form).toBe(false);
    expect(sent.filter((x) => x.url.endsWith("/jobs/j1")).length).toBe(3);
    expect(sent.every((x) => !x.url.includes("token="))).toBe(true);
    await t.remove("i1");
    expect(sent.at(-1)!.url).toBe(`${SVC}/uploads/i1/delete`);
  });

  it("498 はトークンを 1 度だけ聞き直す", async () => {
    let first = true;
    const { t, renewed, sent } = tool(() => {
      if (first) {
        first = false;
        return { error: { code: 498, message: "Invalid token." } };
      }
      return { success: true, item: { itemID: "i2" } };
    });
    expect(await t.upload(new Blob(["PK"]))).toBe("i2");
    expect(renewed()).toBe(1);
    expect(sent.map((x) => x.form.token)).toEqual(["t1", "t2"]);
  });

  it("届かない・MIKAGE 経由のサーバー・版の違うツールは ToolUnavailable（MIKAGE に頼む）", async () => {
    await expect(tool(() => ({}), { fail: true }).t.upload(new Blob(["PK"]))).rejects.toBeInstanceOf(ToolUnavailable);
    await expect(tool(() => ({}), { direct: false }).t.upload(new Blob(["PK"]))).rejects.toThrow("SAML");
    const done = (url: string) => (url.endsWith("/submitJob") ? { jobId: "j", jobStatus: "esriJobSucceeded" } : { value: JSON.stringify(RESULT) });
    await expect(tool(done, { mikage: "9.9.9" }).t.run("i", [])).rejects.toThrow("Web ツールの MIKAGE（1.2.3）がこの MIKAGE（9.9.9）と不一致");
    expect((await tool(done, { mikage: "1.2.3" }).t.run("i", [])).mikage).toBe("1.2.3");
  });

  it("ジョブの失敗はツールのエラーの言葉で ToolFailed。時間切れ・取消はジョブの取り消しを頼む", async () => {
    const failed = tool((url) => (url.endsWith("/submitJob") ? { jobId: "j", jobStatus: "esriJobFailed",
      messages: [{ type: "esriJobMessageTypeError", description: "手の変更（2 番目）: 候補が見つからない" }] } : {}));
    await expect(failed.t.run("i", [])).rejects.toThrow("Web ツール: 手の変更（2 番目）: 候補が見つからない");
    await expect(failed.t.run("i", [])).rejects.toBeInstanceOf(ToolFailed);
    const slow = tool((url) => (url.endsWith("/submitJob") || url.endsWith("/jobs/j") ? { jobId: "j", jobStatus: "esriJobExecuting" } : {}));
    await expect(slow.t.run("i", [])).rejects.toThrow("計算が 5 秒以内に未完了");
    expect(slow.sent.at(-1)!.url).toBe(`${SVC}/DailyPlan/jobs/j/cancel`);
    const stop = tool((url) => (url.endsWith("/submitJob") ? { jobId: "j", jobStatus: "esriJobExecuting" } : {}));
    await expect(stop.t.run("i", [], () => true)).rejects.toBeInstanceOf(ToolStopped);
    expect(stop.sent.at(-1)!.url).toBe(`${SVC}/DailyPlan/jobs/j/cancel`);
  });

  it("最適化は、見つけた案つきで覚える（次の手の変更で探し直させない）。ほかの変更はそのまま", () => {
    const kept = { shots: [{ s: "SAR 1", t: 1, m: ["R-1"] }] };
    const view = { improve: { stage: "最適化済み", text: "", names: "", kept } } as unknown as PlanView;
    expect(remembered({ op: "optimize" }, view)).toEqual({ op: "optimize", plan: kept });
    expect(remembered({ op: "hold", keys: ["R-1"] }, view)).toEqual({ op: "hold", keys: ["R-1"] });
    expect(remembered({ op: "optimize", plan: kept }, {} as PlanView)).toEqual({ op: "optimize", plan: kept });
  });
});
