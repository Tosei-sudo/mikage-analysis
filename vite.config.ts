/// <reference types="vitest/config" />
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { defineConfig, type Plugin } from "vite";
import preact from "@preact/preset-vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const SQLITE_DIST = fileURLToPath(new URL("./node_modules/@sqlite.org/sqlite-wasm/dist/", import.meta.url));

/**
 * SQLite の WebAssembly を HTML の中に（gzip して base64。ブラウザで DecompressionStream で戻す）。
 * ライブラリの `new URL("…", import.meta.url)`（wasm・OPFS とワーカーの別ファイル）は、ビルドがそのまま中に入れないように外す
 * （このページはメインのスレッドで、メモリの中のデータベースしか使わない）。
 */
function sqliteWasm(): Plugin {
  const id = "virtual:sqlite-wasm";
  return {
    name: "mikage-sqlite-wasm",
    enforce: "pre",
    resolveId: (source) => (source === id ? "\0" + id : null),
    load(source) {
      if (source !== "\0" + id) return null;
      const gz = gzipSync(readFileSync(SQLITE_DIST + "sqlite3.wasm"), { level: 9 });
      return `export default ${JSON.stringify(gz.toString("base64"))};`;
    },
    transform(code, source) {
      if (!source.replaceAll("\\", "/").includes("@sqlite.org/sqlite-wasm/dist/index.mjs")) return null;
      const out = code
        .replace('new URL("sqlite3.wasm", import.meta.url).href', '"sqlite3.wasm"')
        .replace('new URL("sqlite3-opfs-async-proxy.js", import.meta.url)', 'new URL("sqlite3-opfs-async-proxy.js", location.href)')
        .replace('new URL("sqlite3-worker1.mjs", import.meta.url)', 'new URL("sqlite3-worker1.mjs", location.href)');
      if (out.includes('import.meta.url)')) this.error("sqlite-wasm に外していない new URL(…, import.meta.url) が残っている");
      return { code: out, map: null };
    },
  };
}

// 1 つの HTML にまとめる（ファイルとして開いたページは、別ファイルのモジュールも WebAssembly も読めないため）
export default defineConfig({
  plugins: [sqliteWasm(), preact(), viteSingleFile()],
  build: { target: "es2022", outDir: "dist", assetsInlineLimit: Infinity },
  optimizeDeps: { exclude: ["@sqlite.org/sqlite-wasm"] },
  test: { include: ["tests/unit/**/*.test.ts"] },
});
