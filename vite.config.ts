/// <reference types="vitest/config" />
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { defineConfig, type Plugin } from "vite";
import preact from "@preact/preset-vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const SQLITE_DIST = fileURLToPath(new URL("./node_modules/@sqlite.org/sqlite-wasm/dist/", import.meta.url));
const OXIGRAPH = fileURLToPath(new URL("./node_modules/oxigraph/", import.meta.url));

/** wasm を gzip して base64 にした文字を返す仮のモジュール（ブラウザで DecompressionStream で戻す）。 */
const WASM_MODULES: Record<string, string> = {
  "virtual:sqlite-wasm": SQLITE_DIST + "sqlite3.wasm",
  "virtual:oxigraph-wasm": OXIGRAPH + "web_bg.wasm",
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
];

/** SQLite と Oxigraph の WebAssembly を HTML の中に。 */
function inlineWasm(): Plugin {
  return {
    name: "mikage-inline-wasm",
    enforce: "pre",
    resolveId: (source) => (source in WASM_MODULES ? "\0" + source : null),
    load(source) {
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

// 1 つの HTML にまとめる（ファイルとして開いたページは、別ファイルのモジュールも WebAssembly も読めないため）
export default defineConfig({
  plugins: [inlineWasm(), preact(), viteSingleFile()],
  build: { target: "es2022", outDir: "dist", assetsInlineLimit: Infinity },
  // SPARQL のワーカーも HTML の中に（?worker&inline: Blob から立てる）
  worker: { format: "iife", plugins: () => [inlineWasm()] },
  optimizeDeps: { exclude: ["@sqlite.org/sqlite-wasm", "oxigraph"] },
  test: { include: ["tests/unit/**/*.test.ts"] },
});
