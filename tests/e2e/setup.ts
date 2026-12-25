// 模擬サーバーを毎回サンプルのデータで立て、終わったら止める。
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { TestProject } from "vitest/node";

const PORT = Number(process.env.MOCK_PORT || 8790);

async function waitFor(url: string, ms: number) {
  const end = Date.now() + ms;
  for (;;) {
    try {
      if ((await fetch(url)).ok) return;
    } catch { /* まだ立っていない */ }
    if (Date.now() > end) throw new Error(`模擬サーバーが ${ms / 1000} 秒で立たない: ${url}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

const DIST = join(__dirname, "..", "..", "dist");
const KINDS: Record<string, string> = { html: "text/html; charset=utf-8", js: "text/javascript", css: "text/css", wasm: "application/wasm" };

/**
 * MIKAGE なしのページ（設定ファイルを自分で開き、サーバーへはページからサインインする使い方。画面そのもののテスト）: ビルドを配るだけのサーバー。
 * アドレスは localhost（127.0.0.1 だと、ページは MIKAGE から開いたと見なす）。
 */
async function servePage(): Promise<Server> {
  const server = createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://localhost").pathname;
    const name = path === "/" ? "index.html" : /^\/assets\/[\w.-]+$/.exec(path)?.[0].slice(1);
    const file = name ? join(DIST, name) : "";
    if (!file || !existsSync(file)) return void res.writeHead(404).end();
    res.writeHead(200, { "Content-Type": KINDS[file.split(".").at(-1)!] ?? "application/octet-stream" }).end(readFileSync(file));
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  return server;
}

export default async function setup(project: TestProject) {
  const dir = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
  const script = join(dir, "scripts", "mock_esri", "mock_esri.py");
  if (!existsSync(script)) throw new Error(`${script} がない: 環境変数 MIKAGE_DIR に QGIS_SKYWATCH のフォルダを指定`);
  if (!existsSync(join(DIST, "index.html"))) throw new Error("dist/index.html がない: 先に npm run build");
  const data = mkdtempSync(join(tmpdir(), "mikage-analysis-e2e-"));
  const python = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
  // サンプルの衛星の軌道は PC の暦の今日・明日に合わせて作る。使う PC と同じ日本時間にそろえる（UTC の機械だと、日本時間の
  // 0〜9 時に日付がずれて「明日」の撮像機会がなくなる）
  project.provide("day", new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10));
  const server: ChildProcess = spawn(python, [script, "--data", data, "--port", String(PORT), "--reset", "--quiet"], { stdio: "inherit", env: { ...process.env, TZ: "Asia/Tokyo" } });
  await waitFor(`http://127.0.0.1:${PORT}/arcgis/rest/services?f=json`, 30_000);
  project.provide("config", join(data, "config.mock.jsonc"));
  const page = await servePage();
  project.provide("page", `http://localhost:${(page.address() as AddressInfo).port}/`);
  return () => {
    server.kill();
    page.close();
    rmSync(data, { recursive: true, force: true });
  };
}

declare module "vitest" {
  export interface ProvidedContext {
    config: string;
    /** MIKAGE なしのページ（ビルドを配るだけのサーバー）のアドレス。 */
    page: string;
    /** 模擬サーバーを立てた日（日本時間の YYYY-MM-DD）。撮像の機会は、この日と次の日の分がある。 */
    day: string;
  }
}
