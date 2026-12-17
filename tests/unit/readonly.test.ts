// テーブルには書き込まない（ArcGIS の query とレイヤーの情報だけ）。外からは何も読み込まない。
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(__dirname, "..", "..");
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx|js|css|html)$/.test(n) ? [p] : [];
  });
}
const sources = [...files(join(root, "src")), join(root, "index.html")];

describe("読むだけ", () => {
  it("書き込みの操作を呼ばない", () => {
    for (const f of sources) expect(readFileSync(f, "utf-8"), f).not.toMatch(/applyEdits|addFeatures|updateFeatures|deleteFeatures|calculate\b|truncate\b/);
  });
  it("外のファイルを読み込まない（閉じたネットワークで動く）", () => {
    for (const f of sources) {
      const s = readFileSync(f, "utf-8");
      expect(s, f).not.toMatch(/<script[^>]+src=["']https?:|<link[^>]+href=["']https?:|@import\s+(url\()?["']?https?:|import\s[^;]*from\s+["']https?:/);
    }
  });
});

describe("同梱したライブラリ", () => {
  it("THIRD_PARTY_LICENSES に名前と版がある（アイコンの絵の Tabler Icons も）", () => {
    const text = readFileSync(join(root, "THIRD_PARTY_LICENSES"), "utf-8");
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf-8"));
    const NAME: Record<string, string> = { echarts: "Apache ECharts", ol: "OpenLayers", jszip: "JSZip", pptxgenjs: "PptxGenJS", oxigraph: "Oxigraph", react: "React", "@tabler/icons": "Tabler Icons" };
    for (const dep of [...Object.keys(pkg.dependencies), "@tabler/icons"]) {
      const version = JSON.parse(readFileSync(join(root, "node_modules", dep, "package.json"), "utf-8")).version as string;
      expect(text, dep).toContain(`${NAME[dep] ?? dep} ${version.replace(/-build\d+$/, "")}`);
    }
  });
});
