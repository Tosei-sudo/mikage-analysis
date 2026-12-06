/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import preact from "@preact/preset-vite";
import { viteSingleFile } from "vite-plugin-singlefile";

// 1 つの HTML にまとめる（ファイルとして開いたページは、別ファイルのモジュールも WebAssembly も読めないため）
export default defineConfig({
  plugins: [preact(), viteSingleFile()],
  build: { target: "es2022", outDir: "dist", assetsInlineLimit: Infinity },
  test: { include: ["tests/unit/**/*.test.ts"] },
});
