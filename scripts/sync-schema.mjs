// MIKAGE（QGIS_SKYWATCH）の表の定義を取り込む: npm run sync-schema -- <QGIS_SKYWATCH のフォルダ>
// QGIS_SKYWATCH の tools/arcgis/export_schema.py を呼び、src/schema/mikage-schema.json に書く。
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const FORMAT = 1;
const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "..", "src", "schema", "mikage-schema.json");
const dir = process.argv[2] || process.env.MIKAGE_DIR;
if (!dir) {
  console.error("使い方: npm run sync-schema -- <QGIS_SKYWATCH のフォルダ>（環境変数 MIKAGE_DIR でも可）");
  process.exit(2);
}
const script = join(resolve(dir), "tools", "arcgis", "export_schema.py");
if (!existsSync(script)) {
  console.error(`${script} がない（QGIS_SKYWATCH のフォルダを指定）`);
  process.exit(2);
}
const python = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
const run = spawnSync(python, [script], { encoding: "utf-8", maxBuffer: 64 * 1024 * 1024 });
if (run.status !== 0) {
  console.error(run.stderr || run.error?.message || "export_schema.py が失敗した");
  process.exit(1);
}
const schema = JSON.parse(run.stdout);
if (schema.format !== FORMAT) {
  console.error(`表の定義の形の版が ${schema.format}（このツールは ${FORMAT}）: mikage-analysis 側の取り込みを直す必要がある`);
  process.exit(1);
}
const text = JSON.stringify(schema, null, 1) + "\n";
const before = existsSync(out) ? readFileSync(out, "utf-8") : "";
writeFileSync(out, text);
console.log(before === text ? "変わりなし" : `更新: ${Object.keys(schema.tables).length} 表 → ${out}`);
