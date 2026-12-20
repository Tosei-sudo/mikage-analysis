// 空間 ETL: 組み立ての型（線の決まり・名前の決め方は MIKAGE の実行部 spatial_etl.py と同じ）、呼び出し用の PowerShell、
// ブラウザからの公開（ArcGIS REST に送る中身。トークンは POST の中身だけ）。
import { afterEach, describe, expect, it } from "vitest";
import {
  SHELF, addNode, checkLocal, connect, connectProblem, disconnect, emptyPipeline, layoutMissing, paramKey, parsePipeline, pipelineKey,
  pipelineText, removeNodes, resultOutputs, toolName, type EtlNode, type Pipeline,
} from "../../src/etl/model";
import * as pub from "../../src/etl/publish";
import { commandLine, curlExample, powershell, scriptParams } from "../../src/etl/script";

const node = (id: string, kind: EtlNode["kind"], more: Partial<EtlNode> = {}): EtlNode => ({ id, kind, ...more });
const pipeline = (nodes: EtlNode[], more: Partial<Pipeline> = {}): Pipeline => ({ ...emptyPipeline("試し"), nodes, ...more });

describe("名前の決め方（実行部の tool_name・param_key と同じ答え）", () => {
  it("Web ツールの名前", () => {
    // MIKAGE の spatial_etl.tool_name の答え（2026-12-20 に実行部で出したもの）
    const engine: Record<string, string> = {
      "Weekly obs areas": "Weekly_obs_areas", "週次の集計": "MikageEtl", "2026 ports": "MikageEtl_2026_ports", "__a__b": "a_b",
      "a-b c": "a_b_c", ["x".repeat(130)]: "x".repeat(120), "ポート_A1": "A1",
    };
    for (const [name, want] of Object.entries(engine)) expect(toolName(name), name).toBe(want);
  });
  it("実行時の値の入力の名前（英名・英数字の名前・param<k>。report と r<数> と重なりは避ける）", () => {
    const p = pipeline([], {
      params: [
        { name: "基準日時", type: "date", key: "base_time" }, { name: "days", type: "number" }, { name: "日数", type: "number" },
        { name: "DAYS", type: "number" }, { name: "report", type: "text" }, { name: "r1", type: "text" }, { name: "x", type: "text", key: "1bad" },
        { name: "ok_name", type: "text" },
      ],
    });
    expect(p.params.map((_, k) => paramKey(p, k))).toEqual(["base_time", "days", "param3", "param4", "param5", "param6", "x", "ok_name"]);
  });
  it("結果として返す部品は r1・r2…", () => {
    const p = pipeline([
      node("a", "read"), node("w1", "write", { inputs: { in: "a" }, target: { type: "result", format: "csv" } }),
      node("w2", "write", { inputs: { in: "a" }, target: { type: "sde", connection: "本番", name: "T" } }),
      node("w3", "write", { label: "表で返す", inputs: { in: "a" }, target: { type: "result", format: "xlsx" } }),
    ]);
    expect(resultOutputs(p).map((x) => [x.node, x.key])).toEqual([["w1", "r1"], ["w3", "r2"]]);
  });
});

describe("線の決まり", () => {
  const p = pipeline([
    node("a", "read"), node("b", "read"), node("f", "filter", { inputs: { in: "a" } }), node("m", "merge"),
    node("sj", "spatialjoin"), node("w", "write", { inputs: { in: "f" } }),
  ]);
  it("引けない線: 自分へ・書く部品から・ない口・輪になる", () => {
    expect(connectProblem(p, "a", "a", "in")).not.toBe("");
    expect(connectProblem(p, "w", "m", "in")).not.toBe("");
    expect(connectProblem(p, "a", "f", "clip")).not.toBe("");
    expect(connectProblem(connect(p, "f", "m", "in"), "m", "f", "in")).not.toBe("");
    expect(connectProblem(p, "a", "sj", "target")).toBe("");
  });
  it("1 つの口は付け替え、縦につなぐは足していく。外すと消える", () => {
    const one = connect(p, "b", "f", "in");
    expect(one.nodes.find((n) => n.id === "f")!.inputs).toEqual({ in: "b" });
    const many = connect(connect(p, "a", "m", "in"), "b", "m", "in");
    expect(many.nodes.find((n) => n.id === "m")!.inputs).toEqual({ in: ["a", "b"] });
    expect(disconnect(many, "a", "m", "in").nodes.find((n) => n.id === "m")!.inputs).toEqual({ in: ["b"] });
  });
  it("部品を消すと、その部品から来る線も消える", () => {
    const left = removeNodes(p, new Set(["a"]));
    expect(left.nodes.map((n) => n.id)).not.toContain("a");
    expect(left.nodes.find((n) => n.id === "f")!.inputs ?? {}).toEqual({});
  });
});

describe("組み立てのファイル", () => {
  it("棚から置いた部品は既定の接続・フォルダを持つ", () => {
    const s = SHELF.find((x) => x.id === "read-sde")!;
    const { pipeline: p, id } = addNode(emptyPipeline(), s, { x: 10, y: 20 }, { sde: "本番", folder: "共有" });
    expect(p.nodes.find((n) => n.id === id)).toMatchObject({ kind: "read", source: { type: "sde", connection: "本番" }, pos: { x: 10, y: 20 } });
  });
  it("同じ組み立てなら位置や並びが違っても同じ鍵（試し実行が通ったかの判定）", () => {
    const a = pipeline([node("a", "read", { pos: { x: 1, y: 2 }, source: { type: "sde", connection: "本番", name: "T" } })]);
    const b = pipeline([{ source: { name: "T", connection: "本番", type: "sde" }, kind: "read", id: "a", pos: { x: 9, y: 9 } } as EtlNode]);
    expect(pipelineKey(a)).toBe(pipelineKey(b));
    expect(pipelineKey(a)).not.toBe(pipelineKey(pipeline([node("a", "read", { source: { type: "sde", connection: "本番", name: "U" } })])));
  });
  it("保存した文を開き直すと同じ。別の形式は断る。位置のない部品は深さで並べる", () => {
    const p = pipeline([node("a", "read"), node("f", "filter", { inputs: { in: "a" }, where: "X > 1" })]);
    const back = parsePipeline(pipelineText(p));
    expect(pipelineKey(back)).toBe(pipelineKey(p));
    expect(pipelineText(p).indexOf('"format"')).toBeLessThan(pipelineText(p).indexOf('"nodes"'));
    expect(() => parsePipeline('{"format":"other","nodes":[]}')).toThrow();
    const laid = layoutMissing(p);
    expect(laid.nodes[0].pos!.x).toBeLessThan(laid.nodes[1].pos!.x);
  });
  it("手元の点検: 部品なし・入力のない部品", () => {
    expect(checkLocal(emptyPipeline()).map((x) => x.message)).toContain("部品がない");
    const probs = checkLocal(pipeline([node("f", "filter", { where: "X > 1" })]));
    expect(probs.some((x) => x.node === "f")).toBe(true);
  });
});

describe("呼び出し用の PowerShell", () => {
  const p = pipeline([node("a", "read"), node("r", "write", { inputs: { in: "a" }, target: { type: "result", format: "csv" } })], {
    name: "Weekly",
    params: [
      { name: "基準日時", type: "date", key: "base_time", default: "2026-12-20 09:00" }, { name: "Token", type: "text", default: "x" },
      { name: "種類", type: "choice", key: "kind", choices: ["SHIP", "CAR"], default: "SHIP" },
    ],
  });
  const call = { tool: "https://gis.example.jp/server/rest/services/MIKAGE_ETL/Weekly/GPServer", portal: "https://gis.example.jp/portal", windows: true, sync: false, name: "Weekly" };
  it("スクリプト自身の引数（Token・Log・TimeoutMinutes）と重なる値は Value_ を付ける", () => {
    expect(scriptParams(p).map((x) => [x.ps, x.key])).toEqual([["base_time", "base_time"], ["Value_Token", "Token"], ["kind", "kind"]]);
  });
  it("CRLF・選択肢の ValidateSet・日時はミリ秒にして submitJob・結果の r1", () => {
    const ps = powershell(p, call);
    expect(ps).toContain("\r\n");
    expect(ps.replace(/\r\n/g, "")).not.toContain("\n");
    expect(ps).toContain("[ValidateSet('', 'SHIP', 'CAR')][string]$kind = 'SHIP',");
    expect(ps).toContain("$form['base_time'] = ConvertTo-EpochMs $base_time");
    expect(ps).toContain("$form['Token'] = $Value_Token");
    expect(ps).toContain('Invoke-Esri "$Tool/submitJob" $form');
    expect(ps).toContain("/results/r1");
    expect(ps).toContain("generateToken");
    expect(ps).toContain(`$Tool = '${call.tool}/Run'`);
  });
  it("同期は execute、統合 Windows 認証でなければトークンは -Token で渡す", () => {
    const ps = powershell(p, { ...call, sync: true, windows: false });
    expect(ps).toContain('Invoke-Esri "$Tool/execute" $form');
    expect(ps).toContain("$UseWindows = $false");
  });
  it("登録するコマンドの例（空白のある値は引用符）と curl の例", () => {
    expect(commandLine(p, "Weekly")).toBe('powershell -NoProfile -ExecutionPolicy Bypass -File run_etl_Weekly.ps1 -base_time "2026-12-20 09:00" -Value_Token x -kind SHIP -Log C:\\etl\\logs\\Weekly.log');
    expect(curlExample(p, call)).toContain(`${call.tool}/Run/submitJob`);
  });
});

describe("ブラウザからの公開（ArcGIS REST）", () => {
  const S: pub.Session = { portal: "https://gis.example.jp/portal", token: "TOK", user: "etl", expires: 0 };
  const SERVER = "https://gis.example.jp/server";
  let sent: { url: string; body: Record<string, string>; file: string }[] = [];
  /** 道ごとの答え（関数なら毎回呼ぶ）。 */
  function answer(routes: Record<string, unknown | ((n: number) => unknown)>): void {
    const count = new Map<string, number>();
    sent = [];
    pub.useFetch(async (input, init) => {
      const url = String(input);
      const body: Record<string, string> = {};
      let file = "";
      const b = init?.body;
      if (b instanceof FormData) for (const [k, v] of b.entries()) if (typeof v === "string") body[k] = v; else file = (v as File).name;
      else if (b instanceof URLSearchParams) for (const [k, v] of b) body[k] = v;
      sent.push({ url, body, file });
      const key = Object.keys(routes).find((r) => url.endsWith(r));
      if (!key) return new Response(JSON.stringify({ error: { code: 404, message: "not found" } }));
      const n = (count.get(key) ?? 0) + 1;
      count.set(key, n);
      const r = routes[key];
      return new Response(JSON.stringify(typeof r === "function" ? (r as (n: number) => unknown)(n) : r));
    });
  }
  afterEach(() => pub.useFetch((...a) => fetch(...a)));

  it("トークンは POST の中身だけ（URL に載せない）。.sd はファイルとして上げる", async () => {
    answer({ "/uploads/upload": { success: true, item: { itemID: "up1" } } });
    expect(await pub.uploadSd(S, SERVER, new Blob(["sd"]), "Weekly.sd")).toBe("up1");
    expect(sent[0].url).toBe(`${SERVER}/rest/services/System/PublishingTools/GPServer/uploads/upload`);
    expect(sent[0].url).not.toContain("token");
    expect(sent[0].body).toMatchObject({ f: "json", token: "TOK" });
    expect(sent[0].file).toBe("Weekly.sd");
  });
  it("11.3 の上書きは .sd の Replacement に任せる（in_publish_options を送らない）。11.5 からは overwrite を付ける", async () => {
    const routes = {
      "/submitJob": { jobId: "j1" },
      "/jobs/j1": (n: number) => ({ jobStatus: n < 2 ? "esriJobExecuting" : "esriJobSucceeded", messages: [] }),
      "/results/out_rest_svc_url": { value: `${SERVER}/rest/services/MIKAGE_ETL/Weekly/GPServer/` },
    };
    answer(routes);
    const states: string[] = [];
    const r = await pub.publishSd(S, SERVER, "up1", { overwrite: true, version: 11.3, expectedUrl: "x" }, (s) => states.push(s), 1);
    expect(r.url).toBe(`${SERVER}/rest/services/MIKAGE_ETL/Weekly/GPServer`);
    expect(states).toEqual(["esriJobExecuting", "esriJobSucceeded"]);
    expect(sent[0].url).toContain("/Publish%20Service%20Definition/submitJob");
    expect(sent[0].body).toEqual({ in_sdp_id: "up1", in_config_overwrite: "", f: "json", token: "TOK" });
    answer(routes);
    await pub.publishSd(S, SERVER, "up1", { overwrite: true, version: 11.5, expectedUrl: "x" }, () => {}, 1);
    expect(JSON.parse(sent[0].body.in_publish_options)).toEqual({ overwrite: true });
  });
  it("公開の失敗はサーバーのメッセージを添えて伝える", async () => {
    answer({
      "/submitJob": { jobId: "j2" },
      "/jobs/j2": { jobStatus: "esriJobFailed", messages: [{ description: "Submitted." }, { description: "Service already exists." }, { description: "Failed to execute (Publish Service Definition)." }] },
    });
    await expect(pub.publishSd(S, SERVER, "up1", { overwrite: false, version: 11.3, expectedUrl: "x" }, () => {}, 1))
      .rejects.toThrow("公開に失敗（失敗）: Service already exists. / Failed to execute (Publish Service Definition).");
  });
  it("期限切れのトークンは 498 として分かる（画面で取り直す）", async () => {
    answer({ "/uploads/upload": { error: { code: 498, message: "Invalid token." } } });
    const e = await pub.uploadSd(S, SERVER, new Blob(["sd"]), "a.sd").catch((x) => x as pub.PublishError);
    expect(e).toBeInstanceOf(pub.PublishError);
    expect((e as pub.PublishError).code).toBe(498);
    expect((e as pub.PublishError).message).toContain("トークンが無効か期限切れ");
  });
  it("アイテムを URL で探し、選んだグループにだけ共有する（公開・組織全体は触らない）", async () => {
    answer({
      "/sharing/rest/search": { results: [{ id: "i0", owner: "etl", title: "Old", url: `${SERVER}/rest/services/Other/GPServer` }, { id: "i1", owner: "etl", title: "Weekly", url: `${SERVER.replace("https:", "http:")}/rest/services/MIKAGE_ETL/Weekly/GPServer/` }] },
      "/items/i1/share": { notSharedWith: [], itemId: "i1" },
    });
    const item = await pub.findItem(S, `${SERVER}/rest/services/MIKAGE_ETL/Weekly/GPServer`, "etl", 1, 1);
    expect(item).toEqual({ id: "i1", owner: "etl", title: "Weekly" });
    expect(await pub.shareItem(S, item!, ["g1", "g2"])).toEqual([]);
    const share = sent.at(-1)!;
    expect(share.url).toBe(`${S.portal}/sharing/rest/content/users/etl/items/i1/share`);
    expect(share.body).toEqual({ groups: "g1,g2", f: "json", token: "TOK" });
  });
  it("公開の権限（サーバー サービスの公開）・汎用のサーバーを先に・System と Utilities のフォルダは出さない", async () => {
    expect(pub.canPublish(["portal:publisher:publishServerGPServices"])).toBe(true);
    expect(pub.canPublish(["portal:user:shareToGroup"])).toBe(false);
    expect(pub.canPublish([])).toBeNull();
    answer({
      "/portals/self/servers": { servers: [
        { id: "h", name: "hosting", url: `${SERVER}2/`, serverRole: "HOSTING_SERVER", serverFunction: "" },
        { id: "r", name: "raster", url: `${SERVER}3`, serverRole: "FEDERATED_SERVER", serverFunction: "RasterAnalytics" },
        { id: "g", name: "gp", url: SERVER, serverRole: "FEDERATED_SERVER", serverFunction: "" },
      ] },
      "/rest/services": { folders: ["Hosted", "MIKAGE_ETL", "System", "Utilities"] },
    });
    expect((await pub.federatedServers(S)).map((x) => x.id)).toEqual(["h", "g", "r"]);
    expect(await pub.serverFolders(S, SERVER)).toEqual(["Hosted", "MIKAGE_ETL"]);
  });
});
