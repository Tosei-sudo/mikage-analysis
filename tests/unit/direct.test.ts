// ArcGIS へ直接（core/direct.ts）: MIKAGE にもらったトークンでこのページから読む。期限の前・断られたときに聞き直す、
// つながらないサーバーは MIKAGE 経由に戻して 10 分後に試し直す、MIKAGE が「MIKAGE 経由」と答えたレイヤーはそのとおりに。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NO_TIMES, RENEW_MS, RETRY_MS, forgetRoutes, layerKey, readFromMikage, refusal, routeFor, wayLines, wayText } from "../../src/core/direct";
import { mikage } from "../../src/core/mikage";

const LAYER = "https://gis.example.jp/server/rest/services/MIKAGE/FeatureServer/3";
const OTHER = "https://open.example.org/arcgis/rest/services/A/FeatureServer/0";

interface Call { url: string; init: RequestInit; body: Record<string, string> }
let calls: Call[];
/** MIKAGE の答え（mikage/token）を順に。 */
let routes: unknown[];
/** サーバーの答えを順に（Error は届かない）。 */
let answers: (string | Error | { status: number; text: string })[];
let now: number;
const clock = () => now;

function bodyOf(init: RequestInit): Record<string, string> {
  const b = init.body;
  if (b instanceof URLSearchParams) return Object.fromEntries(b);
  if (typeof b === "string") return JSON.parse(b) as Record<string, string>;
  return {};
}

beforeEach(() => {
  calls = [];
  routes = [];
  answers = [];
  now = 1_000_000;
  mikage.on = true;
  mikage.direct = true;
  forgetRoutes();
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init, body: bodyOf(init) });
    if (url === "mikage/token") {
      const r = routes.shift();
      if (r === 404) return new Response("{}", { status: 404 });
      return new Response(JSON.stringify(r ?? { direct: false, why: "答えなし" }), { status: 200 });
    }
    if (url === "mikage/esri") return new Response(JSON.stringify({ via: "mikage" }), { status: 200 });
    const a = answers.shift();
    if (a instanceof Error) throw a;
    if (a && typeof a === "object") return new Response(a.text, { status: a.status });
    return new Response(a ?? JSON.stringify({ features: [] }), { status: 200 });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  mikage.on = false;
  mikage.direct = false;
});

const direct = (token = "", expires = 0) => ({ direct: true, token, expires });
const sent = () => calls.filter((c) => c.url !== "mikage/token" && c.url !== "mikage/esri");
const asked = () => calls.filter((c) => c.url === "mikage/token");
const throughMikage = () => calls.filter((c) => c.url === "mikage/esri");

describe("直接読む", () => {
  it("MIKAGE にもらったトークンをフォームに入れて送る（Referer はオリジンだけ、資格情報は送らない）", async () => {
    routes.push(direct("t1", now + 60 * 60_000));
    answers.push('{"features":[1]}');
    const a = await readFromMikage(`${LAYER}/query`, { where: "1=1" }, clock);
    expect(a).toEqual({ status: 200, text: '{"features":[1]}' });
    expect(asked()[0].body).toEqual({ url: `${LAYER}/query`, renew: false, zones: true });
    const [s] = sent();
    expect(s.url).toBe(`${LAYER}/query`);
    expect(s.body).toEqual({ where: "1=1", f: "json", token: "t1" });
    expect(s.init).toMatchObject({ method: "POST", mode: "cors", credentials: "omit", referrerPolicy: "origin" });
    expect(throughMikage()).toEqual([]);
    expect(wayText.value).toBe("通信: ArcGIS へ直接");
    expect(wayLines.value).toEqual(["gis.example.jp: 直接"]);
  });

  it("同じレイヤーは聞き直さず、期限の 4 分前を切ったら聞き直す", async () => {
    routes.push(direct("t1", now + 10 * 60_000), direct("t2", now + 70 * 60_000));
    await readFromMikage(LAYER, {}, clock);
    await readFromMikage(`${LAYER}/query`, { where: "1=1" }, clock);
    expect(asked().length).toBe(1);
    now += 10 * 60_000 - RENEW_MS + 1;
    await readFromMikage(`${LAYER}/query`, { where: "1=1" }, clock);
    expect(asked().length).toBe(2);
    expect(sent().map((c) => c.body.token)).toEqual(["t1", "t1", "t2"]);
  });

  it("サインインなしのサーバーはトークンなし・Referer なし", async () => {
    routes.push(direct());
    await readFromMikage(OTHER, {}, clock);
    expect(sent()[0].body).toEqual({ f: "json" });
    expect(sent()[0].init.referrerPolicy).toBe("no-referrer");
  });

  it("同時に読み始めても MIKAGE に聞くのは 1 度", async () => {
    routes.push(direct("t1", now + 60 * 60_000));
    await Promise.all([readFromMikage(LAYER, {}, clock), readFromMikage(`${LAYER}/query`, {}, clock), routeFor(LAYER)]);
    expect(asked().length).toBe(1);
  });
});

describe("断られたとき", () => {
  it("498: MIKAGE に新しいトークンを聞いて 1 度やり直す", async () => {
    routes.push(direct("old", now + 60 * 60_000), direct("new", now + 60 * 60_000));
    answers.push('{"error":{"code":498,"message":"Invalid token."}}', '{"features":[]}');
    const a = await readFromMikage(`${LAYER}/query`, {}, clock);
    expect(a!.text).toBe('{"features":[]}');
    expect(asked()[1].body).toEqual({ url: `${LAYER}/query`, renew: true, zones: true });
    expect(sent().map((c) => c.body.token)).toEqual(["old", "new"]);
  });

  it("新しいトークンでも断られたら Referer なしで 1 度、それでもだめなら MIKAGE 経由に", async () => {
    routes.push(direct("a", now + 60 * 60_000), direct("b", now + 60 * 60_000));
    answers.push('{"error":{"code":498}}', '{"error":{"code":498}}', '{"features":[]}');
    await readFromMikage(LAYER, {}, clock);
    expect(sent().map((c) => c.init.referrerPolicy)).toEqual(["origin", "origin", "no-referrer"]);
    // 次からもこのサーバーは Referer なし
    await readFromMikage(LAYER, {}, clock);
    expect(sent()[3].init.referrerPolicy).toBe("no-referrer");

    forgetRoutes();
    calls = [];
    routes.push(direct("a", now + 60 * 60_000), direct("b", now + 60 * 60_000));
    answers.push('{"error":{"code":499}}', '{"error":{"code":498}}', '{"error":{"code":498}}');
    expect(await readFromMikage(LAYER, {}, clock)).toEqual({ status: 200, text: '{"via":"mikage"}' });
    expect(throughMikage().length).toBe(1);
    expect(wayText.value).toBe("通信: MIKAGE 経由");
    expect(wayLines.value[0]).toContain("直接ではサーバーが受け付けない（498）");
  });

  it("トークンなしで断られた・サーバーの前でサインインを求められた: MIKAGE 経由", async () => {
    routes.push(direct());
    answers.push('{"error":{"code":499,"message":"Token Required"}}');
    await readFromMikage(OTHER, {}, clock);
    expect(throughMikage().length).toBe(1);
    routes.push(direct("t", 0));
    answers.push({ status: 401, text: "<html>401 Unauthorized</html>" });
    await readFromMikage(LAYER, {}, clock);
    expect(throughMikage().length).toBe(2);
  });

  it("権限がない（JSON の 403）などのサーバーの答えはそのまま返す", async () => {
    routes.push(direct("t", 0));
    answers.push('{"error":{"code":403,"message":"You do not have permissions"}}');
    const a = await readFromMikage(LAYER, {}, clock);
    expect(a!.text).toContain("permissions");
    expect(throughMikage()).toEqual([]);
  });
});

describe("つながらないとき・MIKAGE 経由のとき", () => {
  it("直接つながらないサーバーは MIKAGE 経由にし、10 分後に直接を試し直す", async () => {
    routes.push(direct("t", now + 60 * 60_000));
    answers.push(new TypeError("Failed to fetch"));
    expect(await readFromMikage(LAYER, { where: "1=1" }, clock)).toEqual({ status: 200, text: '{"via":"mikage"}' });
    expect(throughMikage()[0].body).toEqual({ url: LAYER, params: { where: "1=1" } });
    // 同じサーバーのほかのレイヤーも、しばらくは直接を試さない
    await readFromMikage(LAYER.replace("/3", "/4"), {}, clock);
    expect(sent().length).toBe(1);
    expect(throughMikage().length).toBe(2);
    expect(wayLines.value[0]).toContain("直接の接続不可");
    now += RETRY_MS + 1;
    await readFromMikage(LAYER, {}, clock);
    expect(sent().length).toBe(2);
    expect(wayText.value).toBe("通信: ArcGIS へ直接");
  });

  it("MIKAGE が MIKAGE 経由と答えたレイヤーは MIKAGE を通し、理由を出す", async () => {
    routes.push({ direct: false, why: "SAML のサインインは MIKAGE が担当" }, direct());
    await readFromMikage(LAYER, {}, clock);
    await readFromMikage(OTHER, {}, clock);
    expect(throughMikage().length).toBe(1);
    expect(sent().map((c) => c.url)).toEqual([OTHER]);
    expect(wayText.value).toBe("通信: 直接・一部 MIKAGE 経由");
    expect(wayLines.value).toEqual(["gis.example.jp: MIKAGE 経由（SAML のサインインは MIKAGE が担当）", "open.example.org: 直接"]);
  });

  it("「MIKAGE 経由」の答えは 10 分ごとに聞き直す（QGIS の起動の途中に聞いた答えを使い続けない）", async () => {
    routes.push({ direct: false, why: "統合 Windows 認証の準備中" }, direct());
    await readFromMikage(LAYER, {}, clock);
    now += RETRY_MS;
    await readFromMikage(LAYER, {}, clock);
    expect([asked().length, throughMikage().length, sent().length]).toEqual([1, 2, 0]);
    now += 1;
    await readFromMikage(LAYER, {}, clock);
    expect([asked().length, throughMikage().length, sent().length]).toEqual([2, 2, 1]);
  });

  it("analysisDirect が false の MIKAGE: トークンを聞かずに MIKAGE を通す", async () => {
    mikage.direct = false;
    await readFromMikage(LAYER, {}, clock);
    expect(asked()).toEqual([]);
    expect(throughMikage().length).toBe(1);
  });

  it("相手が MIKAGE でない（窓口がない）: null", async () => {
    routes.push(404);
    expect(await readFromMikage(LAYER, {}, clock)).toBeNull();
  });
});

describe("日時の時間帯の直しのある表（timeZone）", () => {
  const zoned = (data: string, service = "") => ({ ...direct("t", now + 60 * 60_000), zone: { data, service } });
  const INFO = JSON.stringify({ fields: [{ name: "ACQ", type: "esriFieldTypeDate" }, { name: "N", type: "esriFieldTypeInteger" }] });

  it("レイヤーの情報を 1 度読み、条件の日時をサービスの時計に、答えの日付を本当の時刻にして直接", async () => {
    routes.push(zoned("Asia/Tokyo"));
    answers.push(INFO, JSON.stringify({ features: [{ attributes: { ACQ: Date.UTC(2026, 11, 1, 9), N: 1 } }] }));
    const a = await readFromMikage(`${LAYER}/query`, { where: "ACQ >= TIMESTAMP '2026-12-01 00:00:00'", outFields: "*" }, clock);
    expect(JSON.parse(a!.text)).toEqual({ features: [{ attributes: { ACQ: Date.UTC(2026, 11, 1, 0), N: 1 } }] });
    expect(sent().map((c) => [c.url, c.body.where])).toEqual([
      [LAYER, undefined],
      [`${LAYER}/query`, "ACQ >= TIMESTAMP '2026-12-01 09:00:00'"],
    ]);
    expect(sent()[1].body).toMatchObject({ outFields: "*", token: "t" });
    // 2 度目はレイヤーの情報を読まない・MIKAGE に聞き直さない
    answers.push(JSON.stringify({ features: [] }));
    await readFromMikage(`${LAYER}/query`, { where: "ACQ < TIMESTAMP '2026-12-01 00:00:00'" }, clock);
    expect(sent().map((c) => c.url)).toEqual([LAYER, `${LAYER}/query`, `${LAYER}/query`]);
    expect(sent()[2].body.where).toBe("ACQ < TIMESTAMP '2026-12-01 09:00:00'");
    expect(asked().length).toBe(1);
    expect(throughMikage()).toEqual([]);
    expect(wayText.value).toBe("通信: ArcGIS へ直接");
  });

  it("サービスの時間帯はレイヤーの dateFieldsTimeReference（serviceTimeZone があればそちら）", async () => {
    routes.push(zoned("Asia/Tokyo"));
    answers.push(JSON.stringify({ fields: [{ name: "ACQ", type: "esriFieldTypeDate" }], dateFieldsTimeReference: { timeZone: "Tokyo Standard Time" } }),
      JSON.stringify({ features: [{ attributes: { ACQ: 5 } }] }));
    const a = await readFromMikage(`${LAYER}/query`, { where: "ACQ >= TIMESTAMP '2026-12-01 00:00:00'" }, clock);
    expect(sent()[1].body.where).toBe("ACQ >= TIMESTAMP '2026-12-01 00:00:00'");
    expect(JSON.parse(a!.text).features[0].attributes.ACQ).toBe(5);

    forgetRoutes();
    calls = [];
    routes.push(zoned("Asia/Tokyo", "UTC"));
    answers.push(JSON.stringify({ fields: [{ name: "ACQ", type: "esriFieldTypeDate" }], dateFieldsTimeReference: { timeZone: "Tokyo Standard Time" } }));
    await readFromMikage(`${LAYER}/query`, { where: "ACQ >= TIMESTAMP '2026-12-01 00:00:00'" }, clock);
    expect(sent()[1].body.where).toBe("ACQ >= TIMESTAMP '2026-12-01 09:00:00'");
  });

  it("レイヤーの情報そのものと、日付のない答えはそのまま", async () => {
    routes.push(zoned("Asia/Tokyo"));
    answers.push(INFO, JSON.stringify({ count: 3 }));
    expect((await readFromMikage(LAYER, {}, clock))!.text).toBe(INFO);
    expect((await readFromMikage(`${LAYER}/query`, { returnCountOnly: "true" }, clock))!.text).toBe('{"count":3}');
    expect(sent().length).toBe(2);
  });

  it("ブラウザで読めない時間帯の名前・レイヤーの情報が読めない: MIKAGE 経由（MIKAGE が直す）", async () => {
    routes.push(zoned("Mars/Base"));
    expect(await readFromMikage(`${LAYER}/query`, { where: "1=1" }, clock)).toEqual({ status: 200, text: '{"via":"mikage"}' });
    expect(wayLines.value[0]).toContain(NO_TIMES);

    forgetRoutes();
    calls = [];
    routes.push(zoned("Asia/Tokyo"));
    answers.push('{"error":{"code":400,"message":"Invalid URL"}}');
    await readFromMikage(`${LAYER}/query`, { where: "1=1" }, clock);
    expect(throughMikage().map((c) => c.body)).toEqual([{ url: `${LAYER}/query`, params: { where: "1=1" } }]);
  });
});

describe("決まり", () => {
  it("レイヤーの目印と、断られたかの見分け", () => {
    expect(layerKey(`${LAYER}/query?f=json`)).toBe(layerKey(`${LAYER}/`));
    expect(refusal({ status: 200, text: '{"error":{"code":498}}' })).toBe(498);
    expect(refusal({ status: 498, text: '{"error":{"code":"499"}}' })).toBe(499);
    expect(refusal({ status: 200, text: '{"error":{"code":400}}' })).toBe(0);
    expect(refusal({ status: 403, text: "<html>Forbidden</html>" })).toBe(403);
    expect(refusal({ status: 403, text: '{"error":{"code":403}}' })).toBe(0);
    expect(refusal({ status: 200, text: "x".repeat(5000) })).toBe(0);
  });
});
