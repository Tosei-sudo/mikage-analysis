// 背景地図を直接（map/base-way.ts）: MIKAGE に地図の道を聞き、直接読む。社内の地図は同じオリジンにだけ token=、
// 直接で 1 つも読めないうちに届かない・断られた地図は MIKAGE 経由に切り替える（10 分）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RETRY_MS, forgetRoutes, wayLines } from "../../src/core/direct";
import { mikage } from "../../src/core/mikage";
import { baseWay, baseWayNote, baseWays, forgetBaseWays, teachBases } from "../../src/map/base-way";
import type { BaseMap } from "../../src/map/basemap";

const ESRI: BaseMap = { id: "in", label: "社内", type: "esri", url: "https://gis.example.jp/server/rest/services/Base/VectorTileServer", attributions: "", maxZoom: 20, style: "" };
const XYZ: BaseMap = { id: "gsi", label: "地理院", type: "xyz", url: "https://cyberjapandata.gsi.go.jp/xyz/std/{z}/{x}/{y}.png", attributions: "", maxZoom: 18, style: "" };
const TILE = "https://cyberjapandata.gsi.go.jp/xyz/std/5/28/12.png";

interface Call { url: string; init: RequestInit }
let calls: Call[];
let routes: unknown[];
/** 地図のサーバーの答えを順に（Error は届かない）。 */
let answers: (Error | { status: number; text?: string; type?: string })[];
let now: number;
const clock = () => now;

beforeEach(() => {
  calls = [];
  routes = [];
  answers = [];
  now = 1_000_000;
  mikage.on = true;
  mikage.direct = true;
  forgetRoutes();
  forgetBaseWays();
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init });
    if (url === "mikage/token") return new Response(JSON.stringify(routes.shift() ?? { direct: false, why: "答えなし" }), { status: 200 });
    if (url.startsWith("mikage/base?u=")) return new Response("via", { status: 200 });
    const a = answers.shift();
    if (a instanceof Error) throw a;
    return new Response(a?.text ?? "tile", { status: a?.status ?? 200, headers: { "Content-Type": a?.type ?? "image/png" } });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  mikage.on = false;
  mikage.direct = false;
});

const sent = () => calls.filter((c) => c.url !== "mikage/token" && !c.url.startsWith("mikage/base"));
const through = () => calls.filter((c) => c.url.startsWith("mikage/base"));
const asked = () => calls.filter((c) => c.url === "mikage/token").map((c) => JSON.parse(String(c.init.body)) as Record<string, unknown>);

describe("背景地図を直接", () => {
  it("MIKAGE に地図の道を聞き（base）、直接読む（資格情報なし、Referer はオリジンだけ）", async () => {
    routes = [{ direct: true, token: "", expires: 0 }];
    const way = await baseWay(XYZ, clock);
    expect(asked()).toEqual([{ url: XYZ.url, renew: false, base: true }]);
    expect(way?.load).toBeTypeOf("function");
    const r = await way!.load!(TILE);
    expect(await r.text()).toBe("tile");
    expect(sent()[0].url).toBe(TILE);
    expect(sent()[0].init).toMatchObject({ mode: "cors", credentials: "omit", referrerPolicy: "origin" });
    expect(through()).toEqual([]);
    expect(baseWays.value.gsi).toEqual({ direct: true, why: "" });
    expect(wayLines.value).toEqual(["cyberjapandata.gsi.go.jp: 直接"]);
  });

  it("社内の地図: トークンは地図と同じオリジンにだけ URL で付け、498 なら聞き直して 1 度だけやり直す", async () => {
    routes = [{ direct: true, token: "t1", expires: now + 3_600_000 }, { direct: true, token: "t2", expires: now + 3_600_000 }];
    const way = await baseWay(ESRI, clock);
    answers = [{ status: 200, text: "{}", type: "application/json" }, { status: 200, text: '{"error":{"code":498}}', type: "application/json" }, { status: 200, text: "{}", type: "application/json" }, { status: 200 }];
    await way!.load!(`${ESRI.url}?f=json`);
    expect(sent()[0].url).toBe(`${ESRI.url}?f=json&token=t1`);
    const r = await way!.load!(`${ESRI.url}/resources/styles/root.json`);
    expect(r.status).toBe(200);
    expect(sent().slice(1).map((c) => c.url)).toEqual([`${ESRI.url}/resources/styles/root.json?token=t1`, `${ESRI.url}/resources/styles/root.json?token=t2`]);
    expect(asked().map((a) => a.renew)).toEqual([false, true]);
    // 別のオリジン（スタイルが名指すフォントなど）にはトークンを付けない
    await way!.load!("https://fonts.example.org/a.pbf");
    expect(sent()[3].url).toBe("https://fonts.example.org/a.pbf");
  });

  it("直接で 1 つも読めないうちに届かなければ、その地図を MIKAGE 経由に（スタイルを MIKAGE に読ませてから）、10 分後に直接を試し直す", async () => {
    routes = [{ direct: true, token: "", expires: 0 }];
    const way = await baseWay(ESRI, clock);
    answers = [new TypeError("Failed to fetch")];
    const r = await way!.load!(`${ESRI.url}?f=json`);
    expect(await r.text()).toBe("via");
    expect(through().map((c) => decodeURIComponent(c.url.slice("mikage/base?u=".length)))).toEqual([
      `${ESRI.url}/resources/styles/root.json`, `${ESRI.url}?f=json`, `${ESRI.url}?f=json`,
    ]);
    // それからはその地図は MIKAGE を通す
    await way!.load!(`${ESRI.url}/tile/1/0/0.pbf`);
    expect(sent()).toHaveLength(1);
    expect(baseWays.value.in).toEqual({ direct: false, why: "直接の接続不可（サーバーの CORS の許可か、ネットワーク）" });
    expect(baseWayNote("in")).toBe("タイルは MIKAGE 経由で取得（直接の接続不可（サーバーの CORS の許可か、ネットワーク））");
    expect(wayLines.value[0]).toMatch(/^gis\.example\.jp: MIKAGE 経由/);
    // 作り直しても 10 分は MIKAGE 経由（MIKAGE に道も聞かない）
    const again = await baseWay(ESRI, clock);
    expect(again).toEqual({ via: expect.any(Function) });
    expect(asked()).toHaveLength(1);
    now += RETRY_MS + 1;
    routes = [{ direct: true, token: "", expires: 0 }];
    expect((await baseWay(ESRI, clock))?.load).toBeTypeOf("function");
  });

  it("1 つでも直接で読めたオリジンの失敗は、そのタイルだけ（地図は直接のまま。届かなかったタイルは MIKAGE に聞く）", async () => {
    routes = [{ direct: true, token: "", expires: 0 }];
    const way = await baseWay(XYZ, clock);
    answers = [{ status: 200 }, new TypeError("Failed to fetch"), { status: 404 }];
    await way!.load!(TILE);
    // 「ない」の答えに CORS の許可がないサーバーかもしれない: MIKAGE が本当の答えを返す
    expect(await (await way!.load!(TILE)).text()).toBe("via");
    expect(through()).toHaveLength(1);
    expect((await way!.load!(TILE)).status).toBe(404);
    expect(through()).toHaveLength(1);
    expect(baseWays.value.gsi.direct).toBe(true);
  });

  it("断られた地図（403）は MIKAGE 経由に", async () => {
    routes = [{ direct: true, token: "", expires: 0 }];
    const way = await baseWay(XYZ, clock);
    answers = [{ status: 403 }];
    expect(await (await way!.load!(TILE)).text()).toBe("via");
    expect(baseWays.value.gsi).toEqual({ direct: false, why: "直接ではサーバーが受け付けない（403）" });
  });

  it("起動し直した MIKAGE には、MIKAGE 経由の地図のスタイルを読ませ直す", async () => {
    const styles = [`${ESRI.url}/resources/styles/root.json`, `${ESRI.url}?f=json`];
    const read = () => through().splice(0).map((c) => decodeURIComponent(c.url.slice("mikage/base?u=".length)));
    // はじめから MIKAGE 経由の地図
    routes = [{ direct: false, why: "SAML のサインインは MIKAGE が担当" }];
    await baseWay(ESRI, clock);
    await teachBases();
    expect(read()).toEqual(styles);
    // 途中で MIKAGE 経由にした地図: 起動の印が変わったら、次のタイルの前に
    forgetBaseWays();
    calls = [];
    mikage.server = "a";
    forgetRoutes();
    routes = [{ direct: true, token: "", expires: 0 }];
    const way = await baseWay(ESRI, clock);
    answers = [new TypeError("Failed to fetch")];
    await way!.load!(`${ESRI.url}?f=json`);
    const tile = `${ESRI.url}/tile/1/0/0.pbf`;
    calls = [];
    await way!.load!(tile);
    expect(read()).toEqual([tile]);
    mikage.server = "b";
    calls = [];
    await way!.load!(tile);
    await way!.load!(tile);
    expect(read()).toEqual([...styles, tile, tile]);
    mikage.server = "";
  });

  it("MIKAGE が「MIKAGE 経由」と答えた地図・analysisDirect が false・ファイルとして開いたとき", async () => {
    routes = [{ direct: false, why: "SAML のサインインは MIKAGE が担当" }];
    expect(await baseWay(ESRI, clock)).toEqual({ via: expect.any(Function) });
    expect(baseWayNote("in")).toBe("タイルは MIKAGE 経由で取得（SAML のサインインは MIKAGE が担当）");
    mikage.direct = false;
    expect(await baseWay(XYZ, clock)).toEqual({ via: expect.any(Function) });
    expect(baseWayNote("gsi")).toBe("タイルは MIKAGE 経由で取得");
    mikage.on = false;
    expect(await baseWay(XYZ, clock)).toBeUndefined();
  });
});
