// 表示の部品「接続の状態」（A21）: 見え方、状態の決め方（止まっている・遅い・つながる・確認中）、サービスごとの組（悪い順）、
// 経った時間の言葉。
import { describe, expect, it } from "vitest";
import { agoText, checked, connCounts, connGroups, connOpts, connState, serviceOf } from "../../src/dash/connections";
import { viewPart } from "../../src/dash/views";

const S = "https://gis.example.jp/arcgis/rest/services";

describe("接続の状態", () => {
  it("部品: 連動の見出し、ページだけで出せる、対象なし", () => {
    const p = viewPart("connections")!;
    expect([p.group, p.mikage, p.target]).toEqual(["link", false, null]);
  });
  it("見え方: 決めた値だけ（ほかは 60 秒・3 秒）", () => {
    expect(connOpts(undefined)).toEqual({ every: 60, slow: 3000 });
    expect(connOpts({ every: 300, slow: 10000 })).toEqual({ every: 300, slow: 10000 });
    expect(connOpts({ every: 7, slow: "x" })).toEqual({ every: 60, slow: 3000 });
  });
  it("状態: 答えなしは止まっている、遅いは決めた速さ以上、まだなら確認中。最後の更新は editingInfo", () => {
    const ok = checked({ editingInfo: { lastEditDate: 1000, dataLastEditDate: 2000 } }, 120.4, 5000);
    expect(ok).toEqual({ ms: 120, edited: 2000, error: "", at: 5000 });
    expect(connState(ok, 3000)).toBe("ok");
    expect(connState({ ...ok, ms: 3000 }, 3000)).toBe("slow");
    expect(connState({ ...ok, ms: null, error: "サーバーに接続不可" }, 3000)).toBe("down");
    expect(connState(undefined, 3000)).toBe("wait");
    expect(checked({}, 10, 0).edited).toBeNull();
  });
  it("サービスとサーバー（レイヤーの番号を外す。サービスでない URL はそのまま）", () => {
    expect(serviceOf(`${S}/MIKAGE/Obs/FeatureServer/3?token=x`)).toEqual({ service: `${S}/MIKAGE/Obs/FeatureServer`, host: "gis.example.jp", name: "MIKAGE/Obs" });
    expect(serviceOf(`${S}/Base/MapServer/`).name).toBe("Base");
    expect(serviceOf("https://x.example/data/table.json")).toEqual({ service: "https://x.example/data/table.json", host: "x.example", name: "/data/table.json" });
  });
  it("サービスごとの組: 組も中身も悪い順（同じなら設定ファイルの順）、確認中だけの組は最後", () => {
    const t = (n: string, svc: string, layer: number) => ({ name: n, url: `${S}/${svc}/FeatureServer/${layer}` });
    const list = [t("a", "Obs", 0), t("b", "Obs", 1), t("c", "Cat", 0), t("d", "Req", 0), t("e", "Obs", 2)];
    const c = (ms: number | null, error = "") => ({ ms, edited: null, error, at: 0 });
    const checks = { [list[0].url]: c(100), [list[1].url]: c(5000), [list[2].url]: c(null, "応答なし"), [list[4].url]: c(50) };
    const groups = connGroups(list, checks, 3000);
    expect(groups.map((g) => [g.name, g.state, g.items.map((x) => `${x.t.name}:${x.state}`)])).toEqual([
      ["Cat", "down", ["c:down"]], ["Obs", "slow", ["b:slow", "a:ok", "e:ok"]], ["Req", "wait", ["d:wait"]],
    ]);
    expect(connCounts(list.map((x) => connState(checks[x.url], 3000)))).toEqual({ down: 1, slow: 1, ok: 2, wait: 1 });
  });
  it("経った時間の言葉", () => {
    const now = 10 * 86400_000;
    expect([30_000, 5 * 60_000, 3 * 3600_000, 2 * 86400_000].map((d) => agoText(now - d, now))).toEqual(["1 分以内", "5 分前", "3 時間前", "2 日前"]);
  });
});
