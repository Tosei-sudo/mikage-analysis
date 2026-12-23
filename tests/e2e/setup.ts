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
  // サンプルの衛星の軌道は PC の暦の今日・明日に合わせて作る。使う PC と同じ日本時間にそろえる（UTC の機械だと、日本時間の
  // 0〜9 時に日付がずれて「明日」の撮像機会がなくなる）
  project.provide("day", new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10));
  const server: ChildProcess = spawn(python, [script, "--data", data, "--port", String(PORT), "--reset", "--quiet"], { stdio: "inherit", env: { ...process.env, TZ: "Asia/Tokyo" } });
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
    /** 模擬サーバーを立てた日（日本時間の YYYY-MM-DD）。撮像の機会は、この日と次の日の分がある。 */
    day: string;
  }
}
