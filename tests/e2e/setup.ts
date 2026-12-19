// 模擬サーバーを毎回サンプルのデータで立て、終わったら止める。
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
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

export default async function setup(project: TestProject) {
  const dir = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
  const script = join(dir, "scripts", "mock_esri", "mock_esri.py");
  if (!existsSync(script)) throw new Error(`${script} がない: 環境変数 MIKAGE_DIR に QGIS_SKYWATCH のフォルダを指定`);
  if (!existsSync(join(__dirname, "..", "..", "dist", "index.html"))) throw new Error("dist/index.html がない: 先に npm run build");
  const data = mkdtempSync(join(tmpdir(), "mikage-analysis-e2e-"));
  const python = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
  // サンプルのデータの「自分」（チーム 第1班の人）は環境変数 USERNAME（なければ OS のユーザー名）。
  // テストは root で書いてあるので、どの機械（GitHub Actions は runner、Windows は各自の名前）でも root にそろえる
  const env = { ...process.env, USERNAME: "root" };
  const server: ChildProcess = spawn(python, [script, "--data", data, "--port", String(PORT), "--reset", "--quiet"], { stdio: "inherit", env });
  await waitFor(`http://127.0.0.1:${PORT}/arcgis/rest/services?f=json`, 30_000);
  project.provide("config", join(data, "config.mock.jsonc"));
  return () => {
    server.kill();
    rmSync(data, { recursive: true, force: true });
  };
}

declare module "vitest" {
  export interface ProvidedContext {
    config: string;
  }
}
