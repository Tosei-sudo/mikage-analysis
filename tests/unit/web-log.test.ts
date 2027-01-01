// エラーと主な操作を MIKAGE の監査ログに知らせる（src/core/web-log.ts・audit.ts）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { away } from "../../src/core/link";
import { MIKAGE_GONE, mikage, refusals, windowFetch } from "../../src/core/mikage";
import { CUT, QUIET_MS, WAIT_MS, broke, cutOff, noValues, operate, opened, place, readAgain, readFailed, sendAll, shown } from "../../src/core/web-log";

const LAYER = "https://gis.example/arcgis/rest/services/M/O/FeatureServer/0";
type Told = Record<string, unknown> & { kind: string; action: string };
let told: Told[] = [];
let reply: () => Response | Promise<Response>;
const ok = () => new Response("{}", { status: 200 });
const later = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  told = [];
  reply = ok;
  mikage.on = true;
  refusals.list = [];
  place.screen = () => "ダッシュボード「朝の確認」";
  place.table = (url) => (url === LAYER ? "TBL_OBSERVATION" : "");
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const answer = await reply();
    if (url === "mikage/audit" && answer.ok) told.push(...(JSON.parse(String(init!.body)) as { events: Told[] }).events);
    return answer;
  });
});
afterEach(async () => {
  reply = ok;
  sendAll();
  await later(0);
  mikage.on = false;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("サーバーの読み込みの失敗", () => {
  it("少し待って、出したパネルの名前ごと 1 つ送る（起きた時刻はミリ秒まで）", async () => {
    readFailed(`${LAYER}/query?f=json`, new Error("Unable to perform query."), 812.4);
    shown("TBL_OBSERVATION の取得に失敗: Unable to perform query.", "観測の推移");
    shown("TBL_OBSERVATION の取得に失敗: Unable to perform query.", "観測の地図");
    expect(told).toEqual([]);
    await later(WAIT_MS);
    expect(told).toEqual([{
      kind: "error", action: "web-read", name: LAYER, message: "Unable to perform query.", ms: 812, screen: "ダッシュボード「朝の確認」", version: expect.any(String),
      panels: ["観測の推移", "観測の地図"], late: WAIT_MS / 1000,
    }]);
  });
  it("続く同じ失敗は、回数だけをあとで 1 つ（別の表のものは別）", async () => {
    for (let i = 0; i < 30; i++) {
      readFailed(`${LAYER}/query`, new Error("Unable to perform query."), 10);
      await later(10_000);
    }
    readFailed(`${LAYER.slice(0, -1)}1`, new Error("Unable to perform query."), 10);
    await later(QUIET_MS);
    expect(told.map((e) => [e.name, e.repeated])).toEqual([[LAYER, undefined], [`${LAYER.slice(0, -1)}1`, undefined], [LAYER, 29]]);
    // 回数の行の時刻は、最後の 1 回のもの
    expect(told[2].late).toBeCloseTo((QUIET_MS - 29 * 10_000) / 1000, 0);
  });
  it("ほかの読み方でやり直すもの・取消・QGIS を閉じている間・MIKAGE から開いていないときは残さない", async () => {
    const e = new Error("Invalid field");
    readFailed(`${LAYER}/query`, e, 5);
    readAgain(LAYER, e);
    readFailed(LAYER, new Error("取消"), 5);
    readFailed(LAYER, new Error(MIKAGE_GONE), 5);
    mikage.on = false;
    readFailed(LAYER, new Error("Unable to perform query."), 5);
    mikage.on = true;
    await later(QUIET_MS);
    expect(told).toEqual([]);
  });
});

describe("MIKAGE への通信の途切れ", () => {
  it("QGIS は動いているのに届かなかった窓口を、問いを除いた名前で残す", async () => {
    cutOff("mikage/view/image_view/tile?look=abc&z=1");
    cutOff("mikage/view/image_view/tile?look=abc&z=2");
    await later(WAIT_MS);
    expect(told).toEqual([expect.objectContaining({ kind: "error", action: "web-read", name: "mikage/view/image_view/tile", message: CUT })]);
  });
});

describe("画面に出た知らせ・プログラムの誤り", () => {
  it("MIKAGE が断ったもの（MIKAGE が残す）と、入力の案内は送らない", async () => {
    reply = () => new Response(JSON.stringify({ error: { message: "依頼の保存に失敗: ORA-01438" } }), { status: 500 });
    await expect(windowFetch("mikage/input/request/save", {}, (m) => new Error(m))).rejects.toThrow("ORA-01438");
    reply = ok;
    for (const t of ["依頼の保存に失敗: ORA-01438", "値を入力: :day", "エラー: 取消", "名前を入力", "読み込みが多い（サーバーへ約 80 回の要求）", "依頼: 読み込みが多い（サーバーへ約 80 回の要求）", " "]) shown(t);
    shown("画像のタイル: 応答なし", "画像");
    await later(WAIT_MS);
    expect(told.map((e) => [e.action, e.message, e.panels])).toEqual([["web-shown", "画像のタイル: 応答なし", ["画像"]]]);
  });
  it("プログラムの誤りは起きた所つき。同じ誤りの知らせはパネルの名前だけ足す", async () => {
    broke(new TypeError("x is undefined"), "依頼の表", "\n    at ViewBody");
    shown("このパネルの表示でエラー: x is undefined（「編集…」で設定を確認するか、「更新」で再読み込み）", "依頼の表");
    broke(new Error("ResizeObserver loop completed with undelivered notifications."));
    broke(new DOMException("止めた", "AbortError"));
    await later(WAIT_MS);
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ action: "web-script", message: "x is undefined", panels: ["依頼の表"] });
    expect(told[0].trace).toMatch(/TypeError: x is undefined[\s\S]*at ViewBody$/);
  });
  it("実行した SQL の中の値は伏せる（列と表の名前は残す）", () => {
    expect(noValues("no such column: TBL_OBSERVATION.NOTE")).toBe("no such column: TBL_OBSERVATION.NOTE");
    expect(noValues(`near "WHER": syntax error`)).toBe(`near "WHER": syntax error`);
    expect(noValues(`near "東京 港": syntax error`)).toBe(`near "…": syntax error`);
    expect(noValues(`unrecognized token: "'秘密の名前"`)).toBe(`unrecognized token: "…"`);
    expect(noValues("Invalid where: NAME = 'O''Brien' AND ID IN ('a','b')")).toBe("Invalid where: NAME = '…' AND ID IN ('…','…')");
  });
});

describe("主な操作", () => {
  it("開いたダッシュボードと、公開・計算の結果", async () => {
    opened("朝の確認", "d1");
    await expect(operate("web-daily", "https://gis/GPServer/DailyPlan", async () => { await later(1500); return 7; })).resolves.toBe(7);
    await expect(operate("web-daily", "u", async () => { throw new Error("取消"); }, () => true)).rejects.toThrow("取消");
    await expect(operate("web-publish", "u", async () => { throw new Error("公開: esriJobFailed"); })).rejects.toThrow("esriJobFailed");
    // 画面に出た同じ理由は、2 つに数えない
    shown("公開: esriJobFailed", "Web ツールとして公開");
    await later(WAIT_MS);
    expect(told.map(({ late: _l, ...e }) => e)).toEqual([
      { kind: "open", action: "web-dashboard", name: "朝の確認", id: "d1" },
      { kind: "edit", action: "web-daily", name: "https://gis/GPServer/DailyPlan", result: "ok", ms: 1500 },
      { kind: "edit", action: "web-daily", name: "u", result: "ok", message: "取消", ms: 0 },
      { kind: "edit", action: "web-publish", name: "u", result: "error", message: "公開: esriJobFailed", ms: 0 },
    ]);
  });
  it("QGIS を閉じている間のものは覚えておき、つなぎ直したら送る", async () => {
    reply = () => { throw new TypeError("Failed to fetch"); };
    away.value = true;
    opened("朝の確認", "d1");
    await later(30_000);
    expect(told).toEqual([]);
    reply = ok;
    away.value = false;
    await later(0);
    expect(told).toMatchObject([{ action: "web-dashboard", late: 30 }]);
  });
  it("ページを閉じるときは、待たずに送る", async () => {
    readFailed(LAYER, new Error("Unable to perform query."), 5);
    sendAll();
    await later(0);
    expect(told).toMatchObject([{ action: "web-read", late: 0 }]);
  });
});
