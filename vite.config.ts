/// <reference types="vitest/config" />
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const SQLITE_DIST = fileURLToPath(new URL("./node_modules/@sqlite.org/sqlite-wasm/dist/", import.meta.url));
const OXIGRAPH = fileURLToPath(new URL("./node_modules/oxigraph/", import.meta.url));
const LERC = fileURLToPath(new URL("./node_modules/lerc/", import.meta.url));

/** wasm を gzip して base64 にした文字を返す仮のモジュール（ブラウザで DecompressionStream で戻す）。 */
const WASM_MODULES: Record<string, string> = {
  "virtual:sqlite-wasm": SQLITE_DIST + "sqlite3.wasm",
  "virtual:oxigraph-wasm": OXIGRAPH + "web_bg.wasm",
  "virtual:lerc-wasm": LERC + "lerc-wasm.wasm",
};

/**
 * ライブラリの `new URL("…", import.meta.url)`（wasm・OPFS とワーカーの別ファイル）は、ビルドがそのまま中に入れないように外す
 * （SQLite はメインのスレッドでメモリの中のデータベースだけ、Oxigraph はコンパイルした wasm を渡して initSync で使う）。
 */
const URL_FIXES: [string, [string, string][]][] = [
  ["@sqlite.org/sqlite-wasm/dist/index.mjs", [
    ['new URL("sqlite3.wasm", import.meta.url).href', '"sqlite3.wasm"'],
    ['new URL("sqlite3-opfs-async-proxy.js", import.meta.url)', 'new URL("sqlite3-opfs-async-proxy.js", location.href)'],
    ['new URL("sqlite3-worker1.mjs", import.meta.url)', 'new URL("sqlite3-worker1.mjs", location.href)'],
  ]],
  ["oxigraph/web.js", [["new URL('web_bg.wasm', import.meta.url)", "'web_bg.wasm'"]]],
  // LERC（標高のタイル）: Node で動かすときの読み込みも外す（ページでは使わない）
  ["lerc/LercDecode.es.js", [
    ['new URL("lerc-wasm.wasm",import.meta.url).href', '"lerc-wasm.wasm"'],
    ['await import(/*webpackIgnore:true*/"node:module")', "{}"],
    ["e(import.meta.url)", 'e("")'],
  ]],
];

/** SQLite・Oxigraph・LERC の WebAssembly を HTML の中に（satellite.js の WebAssembly 版は入れない）。 */
function inlineWasm(): Plugin {
  return {
    name: "mikage-inline-wasm",
    enforce: "pre",
    resolveId: (source, importer) => {
      if (source in WASM_MODULES) return "\0" + source;
      // satellite.js の WebAssembly 版（まとめて計算する道具。ワーカーと別ファイルの wasm を読む）は使わない: 空のモジュールに
      if (source === "./wasm/index.js" && importer?.replaceAll("\\", "/").includes("satellite.js/dist/index.js")) return "\0satellite-no-wasm";
      return null;
    },
    load(source) {
      if (source === "\0satellite-no-wasm") return "export {};";
      const file = source.startsWith("\0") ? WASM_MODULES[source.slice(1)] : undefined;
      if (!file) return null;
      const gz = gzipSync(readFileSync(file), { level: 9 });
      return `export default ${JSON.stringify(gz.toString("base64"))};`;
    },
    transform(code, source) {
      const path = source.replaceAll("\\", "/");
      const fix = URL_FIXES.find(([end]) => path.includes(end));
      if (!fix) return null;
      let out = code;
      for (const [from, to] of fix[1]) out = out.replace(from, to);
      if (out.includes("import.meta.url)")) this.error(`${fix[0]} に外していない new URL(…, import.meta.url) が残っている`);
      return { code: out, map: null };
    },
  };
}

/** 版: package.json の version と、ビルドしたときのコミット（MIKAGE に取り込んだ HTML がどれかわかるように）。 */
function version(): string {
  const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf-8")) as { version: string };
  let commit = "";
  try {
    commit = execSync("git rev-parse --short HEAD", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
    if (execSync("git status --porcelain", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim()) commit += "+";
  } catch { /* git なし */ }
  return commit ? `${pkg.version} (${commit})` : pkg.version;
}
const VERSION = version();

/** HTML の頭に版（MIKAGE の取り込みのスクリプトとテストが読む）。 */
function versionMeta(): Plugin {
  return {
    name: "mikage-version-meta",
    transformIndexHtml: () => [{ tag: "meta", attrs: { name: "mikage-analysis-version", content: VERSION }, injectTo: "head" }],
  };
}

// 1 つの HTML にまとめる（ファイルとして開いたページは、別ファイルのモジュールも WebAssembly も読めないため）
// 画面は React と shadcn/ui（Tailwind CSS）。signal は @preact/signals-react（部品が読んだ signal が変わると描き直す変換を Babel で）
export default defineConfig({
  plugins: [
    inlineWasm(),
    react(),
    babel({ include: /src[\\/].*\.tsx$/, plugins: [["module:@preact/signals-react-transform", { mode: "auto" }]] }),
    tailwindcss(),
    versionMeta(),
    viteSingleFile(),
  ],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  define: { __MIKAGE_ANALYSIS_VERSION__: JSON.stringify(VERSION) },
  build: { target: "es2022", outDir: "dist", assetsInlineLimit: Infinity },
  // SPARQL のワーカーも HTML の中に（?worker&inline: Blob から立てる）
  worker: { format: "iife", plugins: () => [inlineWasm()] },
  optimizeDeps: { exclude: ["@sqlite.org/sqlite-wasm", "oxigraph", "lerc"] },
  test: { include: ["tests/unit/**/*.test.ts", "tests/compare/**/*.test.ts"] },
});
