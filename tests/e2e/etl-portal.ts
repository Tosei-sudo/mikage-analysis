// 空間 ETL の公開のテスト用: ポータル（sharing/rest）とフェデレーションしたサーバー（PublishingTools）の模擬。
// ページは http://127.0.0.1:<MIKAGE のポート> から直接呼ぶので、CORS の答え（ページのオリジン）を返す。トークン etl-fake がない要求は断る。
// 受けた書き込み（アップロード・公開・共有）は writes に残す（テストが中身を確かめる）。
import { createServer, type IncomingMessage, type Server } from "node:http";

export const TOKEN = "etl-fake";
export const USER = "etl-fake";
export const GROUPS = [{ id: "g-admin", title: "MIKAGE 管理者" }, { id: "g-etl", title: "ETL 実行" }];

export interface Write {
  what: "upload" | "publish" | "share";
  detail: Record<string, string>;
}

export interface PortalMock {
  port: number;
  portal: string;
  server: string;
  writes: Write[];
  /** 公開した Web ツール（フォルダ/名前 → .sd の種類）。 */
  services: Map<string, string>;
  /** ページから来た要求（メソッドと道。クエリは除く）。 */
  asked: string[];
  /** URL のクエリにトークンが載った要求があったか（トークンは POST の中身だけで送る）。 */
  tokenInUrl: boolean;
  close(): Promise<void>;
}

function read(req: IncomingMessage): Promise<Buffer> {
  return new Promise((ok, fail) => {
    const parts: Buffer[] = [];
    req.on("data", (b: Buffer) => parts.push(b));
    req.on("end", () => ok(Buffer.concat(parts)));
    req.on("error", fail);
  });
}

/** フォーム（x-www-form-urlencoded・multipart）の値と、multipart のファイル。 */
async function form(req: IncomingMessage, body: Buffer): Promise<{ values: Record<string, string>; file: { name: string; text: string } | null }> {
  const type = req.headers["content-type"] ?? "";
  const url = new URL(req.url ?? "/", "http://x");
  const values: Record<string, string> = Object.fromEntries(url.searchParams);
  if (type.startsWith("multipart/form-data")) {
    const fd = await new Request("http://x/", { method: "POST", headers: { "content-type": type }, body: new Uint8Array(body) }).formData();
    let file: { name: string; text: string } | null = null;
    for (const [k, v] of fd.entries()) {
      if (typeof v === "string") values[k] = v;
      else file = { name: v.name, text: await v.text() };
    }
    return { values, file };
  }
  for (const [k, v] of new URLSearchParams(body.toString("utf8"))) values[k] = v;
  return { values, file: null };
}

export function startPortal(port: number, folder = "MIKAGE_ETL"): Promise<PortalMock> {
  const base = `http://127.0.0.1:${port}`;
  const writes: Write[] = [];
  const services = new Map<string, string>(); // "MIKAGE_ETL/Name" → 種類
  const items: { id: string; owner: string; title: string; type: string; url: string; groups: string[] }[] = [];
  const uploads = new Map<string, { name: string; text: string }>();
  const jobs = new Map<string, { polls: number; ok: boolean; message: string; url: string }>();
  const asked: string[] = [];
  let n = 0;
  const server: Server = createServer(async (req, res) => {
    const origin = req.headers.origin;
    const head: Record<string, string> = { "Content-Type": "application/json; charset=utf-8" };
    if (origin) {
      head["Access-Control-Allow-Origin"] = origin;
      head["Vary"] = "Origin";
    }
    if (req.method === "OPTIONS") {
      res.writeHead(204, { ...head, "Access-Control-Allow-Methods": "GET, POST", "Access-Control-Allow-Headers": "content-type" });
      return res.end();
    }
    const send = (v: unknown) => {
      res.writeHead(200, head);
      res.end(JSON.stringify(v));
    };
    const path = decodeURIComponent(new URL(req.url ?? "/", base).pathname);
    asked.push(`${req.method} ${path}`);
    if (/[?&]token=/.test(req.url ?? "")) mock.tokenInUrl = true;
    const { values, file } = await form(req, await read(req));
    if (values.token !== TOKEN) return send({ error: { code: 499, message: "Token Required" } });
    // ---- ポータル
    if (path === "/portal/sharing/rest/community/self") {
      return send({ username: USER, fullName: "ETL 担当", role: "org_publisher", groups: GROUPS, privileges: ["portal:publisher:publishServerGPServices", "portal:user:shareToGroup"] });
    }
    if (path === "/portal/sharing/rest/portals/self/servers") {
      return send({ servers: [{ id: "s1", name: "gis.example（模擬）", url: `${base}/server`, adminUrl: `${base}/server`, isHosted: true, serverType: "ArcGIS", serverRole: "HOSTING_SERVER", serverFunction: "" }] });
    }
    if (path === "/portal/sharing/rest/search") {
      return send({ total: items.length, results: items.filter((i) => values.q?.includes(i.owner)).map(({ groups: _g, ...i }) => i) });
    }
    const share = path.match(/^\/portal\/sharing\/rest\/content\/users\/([^/]+)\/items\/([^/]+)\/share$/);
    if (share) {
      const item = items.find((i) => i.id === share[2]);
      if (!item) return send({ error: { code: 400, message: "Item does not exist or is inaccessible." } });
      const want = (values.groups ?? "").split(",").filter(Boolean);
      item.groups = [...new Set([...item.groups, ...want])];
      writes.push({ what: "share", detail: { item: item.id, groups: want.join(",") } });
      return send({ notSharedWith: want.filter((g) => !GROUPS.some((x) => x.id === g)), itemId: item.id });
    }
    // ---- サーバー
    if (path === "/server/rest/info") return send({ currentVersion: 11.3, authInfo: { isTokenBasedSecurity: true } });
    if (path === "/server/rest/services") return send({ currentVersion: 11.3, folders: ["Hosted", folder, "System", "Utilities"], services: [] });
    const gp = path.match(/^\/server\/rest\/services\/(?:([^/]+)\/)?([^/]+)\/GPServer$/);
    if (gp && gp[1] !== "System") {
      const key = `${gp[1] ?? ""}/${gp[2]}`;
      if (!services.has(key)) return send({ error: { code: 404, message: "Service not found or not started", details: [] } });
      return send({ executionType: "esriExecutionTypeAsynchronous", tasks: ["Run"] });
    }
    const P = "/server/rest/services/System/PublishingTools/GPServer";
    if (path === `${P}/uploads/upload` && file) {
      const id = `i${++n}-${Date.now()}`;
      uploads.set(id, file);
      writes.push({ what: "upload", detail: { itemID: id, name: file.name, size: String(file.text.length) } });
      return send({ success: true, item: { itemID: id, itemName: file.name, description: values.description ?? "", date: Date.now(), committed: true } });
    }
    if (path === `${P}/Publish Service Definition/submitJob`) {
      const up = uploads.get(values.in_sdp_id ?? "");
      if (!up) return send({ error: { code: 400, message: "Unable to complete operation.", details: ["Item not found."] } });
      const name = up.text.match(/<Name>([^<]+)<\/Name>/)?.[1] ?? up.name.replace(/\.sd$/, "");
      const replace = /esriServiceDefinitionType_Replacement/.test(up.text);
      const key = `${folder}/${name}`;
      const id = `j${++n}`;
      const url = `${base}/server/rest/services/${folder}/${name}/GPServer`;
      writes.push({ what: "publish", detail: { name, type: replace ? "Replacement" : "New", options: values.in_publish_options ?? "" } });
      if (services.has(key) && !replace) {
        jobs.set(id, { polls: 0, ok: false, message: `Service '${folder}/${name}.GPServer' already exists.`, url });
      } else {
        services.set(key, replace ? "Replacement" : "New");
        jobs.set(id, { polls: 0, ok: true, message: "", url });
        if (!items.some((i) => i.url === url)) items.push({ id: `item${n}`, owner: USER, title: name, type: "Geoprocessing Service", url, groups: [] });
      }
      return send({ jobId: id, jobStatus: "esriJobSubmitted" });
    }
    const job = path.match(new RegExp(`^${P}/Publish Service Definition/jobs/([^/]+)(/results/out_rest_svc_url)?$`));
    if (job) {
      const j = jobs.get(job[1]);
      if (!j) return send({ error: { code: 400, message: "Invalid job" } });
      if (job[2]) return send({ paramName: "out_rest_svc_url", dataType: "GPString", value: j.url });
      j.polls++;
      if (j.polls < 2) return send({ jobId: job[1], jobStatus: "esriJobExecuting", messages: [{ type: "esriJobMessageTypeInformative", description: "Executing..." }] });
      return send({
        jobId: job[1], jobStatus: j.ok ? "esriJobSucceeded" : "esriJobFailed",
        messages: [{ type: "esriJobMessageTypeInformative", description: "Submitted." }, ...(j.ok ? [] : [{ type: "esriJobMessageTypeError", description: j.message }])],
      });
    }
    send({ error: { code: 404, message: `模擬にない: ${path}` } });
  });
  const mock: PortalMock = {
    port, portal: `${base}/portal`, server: `${base}/server`, writes, services, asked, tokenInUrl: false,
    close: () => new Promise<void>((done) => { server.closeAllConnections(); server.close(() => done()); }),
  };
  return new Promise((ok) => server.listen(port, "127.0.0.1", () => ok(mock)));
}
