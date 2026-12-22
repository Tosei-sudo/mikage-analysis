// テーブルには書き込まない（ArcGIS の query とレイヤーの情報だけ）。外からは何も読み込まない。
// 例外は 3 つ: 空間 ETL の「Web ツールとして公開」（.sd を上げる・公開する・グループに共有する。src/etl/publish.ts の中だけ）と、
// Web ツール「日次の計算」への材料のアップロード・計算・結果・アップロードの削除（src/daily/service.ts の中だけ）、
// 3D マップの標高の読み取り（イメージサービスの情報・exportImage・LERC のタイル。src/map3d/heights.ts の中だけ）。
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

const DAILY = join(root, "src", "daily", "service.ts");

describe("読むだけの例外: 空間 ETL の Web ツールの公開", () => {
  const PUBLISH = join(root, "src", "etl", "publish.ts");
  it("ArcGIS への書き込み（アップロード・公開・共有）は src/etl/publish.ts にだけある", () => {
    for (const f of sources.filter((x) => x !== PUBLISH && x !== DAILY)) {
      expect(readFileSync(f, "utf-8"), f).not.toMatch(/PublishingTools|uploads\/upload|Publish%20Service%20Definition|\/share\b|\/unshare\b|\/addItem\b|\/updateItem\b/);
    }
  });
  it("publish.ts は公開と共有だけ（表への書き込み・サービスやアイテムの削除・共有の取り消しはしない）", () => {
    const s = readFileSync(PUBLISH, "utf-8");
    expect(s).toMatch(/uploads\/upload/);
    expect(s).not.toMatch(/applyEdits|addFeatures|updateFeatures|deleteFeatures|deleteItems?\b|\/delete\b|deleteService|\/unshare\b|\/updateItem\b|\/addItem\b|\/edit\b/);
  });
});

describe("読むだけの例外: Web ツール「日次の計算」", () => {
  it("ジョブ・アップロードの操作（submitJob・uploads）は src/daily/service.ts にだけある（空間 ETL の公開・呼び出しの説明は別）", () => {
    const etl = join(root, "src", "etl");
    for (const f of sources.filter((x) => x !== DAILY && !x.startsWith(etl))) expect(readFileSync(f, "utf-8"), f).not.toMatch(/submitJob|\/uploads\//);
  });
  it("service.ts は材料のアップロード・計算・結果・アップロードの削除だけ（表・アイテム・サービス・公開には触れない）", () => {
    const s = readFileSync(DAILY, "utf-8");
    expect(s).toMatch(/uploads\/upload/);
    expect(s).not.toMatch(/applyEdits|addFeatures|updateFeatures|deleteFeatures|PublishingTools|deleteItems?\b|deleteService|\/share\b|\/addItem\b|\/updateItem\b|\/edit\b|FeatureServer|MapServer/);
    // 送る先はタスク（submitJob・jobs/…）とアップロード（upload・{itemID}/delete）だけ
    const urls = [...s.matchAll(/`\$\{this\.svc\.(service|task)\}([^`]*)`/g)].map((m) => `${m[1]}${m[2].replace(/\$\{[^}]+\}/g, "{id}")}`);
    expect(new Set(urls)).toEqual(new Set(["service/uploads/upload", "service/uploads/{id}/delete", "task/submitJob", "task/jobs/{id}", "task/jobs/{id}/results/result", "task/jobs/{id}/cancel"]));
  });
});

describe("読むだけの例外: 3D マップの標高", () => {
  const HEIGHTS = join(root, "src", "map3d", "heights.ts");
  it("イメージサービスの exportImage を呼ぶのは src/map3d/heights.ts だけ", () => {
    for (const f of sources.filter((x) => x !== HEIGHTS)) expect(readFileSync(f, "utf-8"), f).not.toMatch(/\/exportImage\b/);
  });
  it("heights.ts が送るのは、サービスの情報・exportImage・タイルだけ（どれも GET）", () => {
    const s = readFileSync(HEIGHTS, "utf-8");
    const urls = [...s.matchAll(/`\$\{dem\.url\}([^`]*)`/g)].map((m) => m[1].replace(/\?.*$/s, "").replace(/\$\{[^}]+\}/g, "{n}"));
    expect(new Set(urls)).toEqual(new Set(["", "/exportImage", "/tile/{n}/{n}/{n}"]));
    expect(s).not.toMatch(/method:|FormData|applyEdits|\/(add|update|delete)\b/);
  });
});

describe("外の公開データ: NOAA の GFS（雲量マップ）", () => {
  const GFS = join(root, "src", "orbit", "gfs.ts");
  it("置き場を読むのは src/orbit/gfs.ts だけ。送るのは予報の回・時刻だけ（GET。地図の範囲・サインインは送らない）", () => {
    for (const f of sources.filter((x) => x !== GFS)) expect(readFileSync(f, "utf-8"), f).not.toMatch(/noaa-gfs|amazonaws\.com/);
    const s = readFileSync(GFS, "utf-8");
    expect(s.match(/fetch\(/g)).toHaveLength(1);
    expect(s).toMatch(/fetch\(URL_ROOT \+ path, \{\s*credentials: "omit", referrerPolicy: "no-referrer"/);
    expect(s).not.toMatch(/method:|FormData|body:/);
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
