// ダッシュボードの状態（src/dash/state/）は、並びの上のファイルだけを読む（互いに読み合う輪を作らない。README「ダッシュボードの状態」）。
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(__dirname, "..", "..", "src");
const DIR = join(SRC, "dash", "state");
const ORDER = [
  "core", "answers", "selectors", "history", "load", "run", "values", "swap", "refresh", "select", "bookmarks", "open", "panels", "blanks", "save",
  "records", "sqlview", "drill",
];

const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n);
  return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(n) ? [p] : [];
});

describe("ダッシュボードの状態のファイル", () => {
  it("並びにあるファイルだけを置く", () => {
    expect(readdirSync(DIR).map((n) => n.replace(/\.ts$/, "")).sort()).toEqual([...ORDER].sort());
  });
  it("並びの上のファイルだけを読む", () => {
    ORDER.forEach((name, i) => {
      const read = [...readFileSync(join(DIR, `${name}.ts`), "utf-8").matchAll(/from "\.\/([\w-]+)"/g)].map((m) => m[1]);
      expect(read.filter((n) => ORDER.indexOf(n) >= i), name).toEqual([]);
    });
  });
  it("使う側は入口の state.ts から読む", () => {
    const direct = files(SRC).filter((f) => !f.startsWith(DIR) && f !== join(SRC, "dash", "state.ts"))
      .filter((f) => /(from |import\()"(\.\.?\/)+(dash\/)?state\/[\w-]+"/.test(readFileSync(f, "utf-8")));
    expect(direct.map((f) => relative(SRC, f))).toEqual([]);
  });
});
