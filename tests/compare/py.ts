// MIKAGE（QGIS_SKYWATCH の mikage.core）の Python に JSON を通す実行役。TypeScript に移した計算が、同じ入力で MIKAGE と
// 同じ答えになるかを比べるテスト（tests/compare/*.test.ts）が使う。MIKAGE は環境変数 MIKAGE_DIR、なければ隣の ../QGIS_SKYWATCH。
// どちらもなければ mikageDir() は null（テストは飛ばす）。CI は MIKAGE_DIR と Python（numpy）を用意している。
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

/** MIKAGE のフォルダ（mikage/core があるもの。なければ null）。 */
export function mikageDir(): string | null {
  const dir = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
  return existsSync(join(dir, "mikage", "core")) ? dir : null;
}

const python = () => process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");

/**
 * tests/compare の Python の実行役 script（例 "plan_py.py"）に input を JSON で渡し、答えの JSON を返す。
 * 実行役は sys.path に MIKAGE_DIR を足して mikage.core を読む。MIKAGE がなければ null。
 */
export function runPython<T = unknown>(script: string, input: unknown): T | null {
  const dir = mikageDir();
  if (!dir) return null;
  const r = spawnSync(python(), [join(__dirname, script)], {
    input: JSON.stringify(input),
    env: { ...process.env, MIKAGE_DIR: dir, PYTHONIOENCODING: "utf-8", PYTHONDONTWRITEBYTECODE: "1" },
    maxBuffer: 512 * 1024 * 1024,
    encoding: "utf-8",
  });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`${script} が失敗（${r.status}）:\n${r.stderr}`);
  return JSON.parse(r.stdout) as T;
}
