// 比べるテスト（tests/compare/request-*.test.ts）の Python 側を動かす: 場面の並びを JSON で request_py.py に渡し、答えの並びを受け取る。
// MIKAGE（QGIS_SKYWATCH）の場所は MIKAGE_DIR、なければ隣の ../QGIS_SKYWATCH。どちらもなければ MIKAGE は null（テストを飛ばす）。
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

function mikageDir(): string | null {
  for (const dir of [process.env.MIKAGE_DIR, resolve(here, "../../../QGIS_SKYWATCH")]) {
    if (dir && existsSync(resolve(dir, "mikage/core/request/daily.py"))) return dir;
  }
  return null;
}

export const MIKAGE = mikageDir();

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function runRequestPython(cases: unknown[]): any[] {
  const got = spawnSync(process.env.PYTHON || "python3", [resolve(here, "request_py.py")], {
    input: JSON.stringify(cases),
    env: { ...process.env, PYTHONPATH: MIKAGE!, PYTHONIOENCODING: "utf-8" },
    maxBuffer: 1 << 30,
    encoding: "utf8",
  });
  if (got.status !== 0) throw new Error(`Python が止まった: ${got.stderr}`);
  return JSON.parse(got.stdout);
}

/** 決まった種からの乱数（mulberry32）。 */
export function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1));
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)];
  const chance = (p: number) => next() < p;
  const some = <T,>(xs: readonly T[], most = xs.length): T[] => xs.filter(() => chance(0.5)).slice(0, most);
  return { next, int, pick, chance, some };
}

