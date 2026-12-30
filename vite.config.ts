/// <reference types="vitest/config" />
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";

/**
 * ライブラリの `new URL("…", import.meta.url)`（wasm・OPFS とワーカーの別ファイル）は、使わないファイルを部品に出さないように外す
 * （SQLite はメインのスレッドでメモリの中のデータベースだけ、Oxigraph はコンパイルした wasm を渡して initSync で使う。
 * wasm は src/core/parts.ts で読んで渡す）。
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

/** 上の直しと、使わないもの（satellite.js の WebAssembly 版）を外す。 */
function libraryFixes(): Plugin {
  return {
    name: "mikage-library-fixes",
    enforce: "pre",
    resolveId: (source, importer) => {
      // satellite.js の WebAssembly 版（まとめて計算する道具。ワーカーと別ファイルの wasm を読む）は使わない: 空のモジュールに
      if (source === "./wasm/index.js" && importer?.replaceAll("\\", "/").includes("satellite.js/dist/index.js")) return "\0satellite-no-wasm";
      return null;
    },
    load: (source) => (source === "\0satellite-no-wasm" ? "export {};" : null),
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

/** ビルドした import() の、部品を読む仕組み（Vite の preload）を、届くのを確かめてから読む自分のもの（src/core/parts.ts の loadPart）に替える。 */
function partLoader(): Plugin {
  const parts = fileURLToPath(new URL("./src/core/parts.ts", import.meta.url));
  return {
    name: "mikage-part-loader",
    apply: "build",
    enforce: "pre",
    load: (id) => (id === "\0vite/preload-helper.js" ? `export { loadPart as __vitePreload } from ${JSON.stringify(parts)};` : null),
  };
}

/** 版: package.json の version と、ビルドしたときのコミット（MIKAGE に取り込んだページがどれかわかるように）。 */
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

/** HTML に版（MIKAGE の取り込みのスクリプトとテストが読む）と、最初には読まない部品の一覧（src/core/parts.ts の prefetchParts が先に読んでおく）。 */
function pageMeta(): Plugin {
  return {
    name: "mikage-page-meta",
    transformIndexHtml: {
      order: "post",
      handler: (html, { bundle = {} }) => {
        const later = Object.keys(bundle).filter((name) => name.startsWith("assets/") && !html.includes(name)).sort();
        return [
          { tag: "meta", attrs: { name: "mikage-analysis-version", content: VERSION }, injectTo: "head" },
          { tag: "script", attrs: { type: "application/json", id: "parts" }, children: JSON.stringify(later.map((name) => `./${name}`)), injectTo: "body" },
        ];
      },
    },
  };
}

/**
 * 部品どうしが互いを読み合う組み合わせ（輪）がないことを確かめる。輪があると、先に動く側から見て相手の中身がまだなく、開いたときに止まる。
 * 出たら、輪の中のライブラリが使っている小さなライブラリも、下の LIBRARIES の同じ組（か、先に読む組）に入れる。
 */
function noCircles(): Plugin {
  return {
    name: "mikage-no-circles",
    generateBundle(_, bundle) {
      const reads = new Map(Object.values(bundle).flatMap((c) => (c.type === "chunk" ? [[c.fileName, c.imports] as const] : [])));
      const done = new Set<string>();
      const visit = (name: string, trail: string[]): void => {
        if (trail.includes(name)) this.error(`部品が互いを読み合っている: ${[...trail.slice(trail.indexOf(name)), name].join(" → ")}`);
        if (done.has(name)) return;
        for (const next of reads.get(name) ?? []) visit(next, [...trail, name]);
        done.add(name);
      };
      for (const name of reads.keys()) visit(name, []);
    },
  };
}

/**
 * 大きいライブラリは、アプリを直しても中身（と名前の印）が変わらないように部品を分ける（名前と分け方だけ。いつ読むかは import() で決まる）。
 * どの部品も使う小さなもの（部品を読む仕組み）は、大きいライブラリに入ると最初に読むことになるので先に分けておく。
 */
const LIBRARIES: [string, RegExp][] = [
  ["parts", /vite[\\/]preload-helper|src[\\/]core[\\/]parts\.ts/],
  ["react", /node_modules[\\/](react|react-dom|scheduler|use-sync-external-store|react-compiler-runtime)[\\/]/],
  ["ui", /node_modules[\\/](lucide-react|@radix-ui|@floating-ui|radix-ui|tailwind-merge|clsx|class-variance-authority|react-remove-scroll|react-remove-scroll-bar|react-style-singleton|use-callback-ref|use-sidecar|aria-hidden|get-nonce|tslib)[\\/]|src[\\/](components[\\/]ui|lib)[\\/]/],
  ["openlayers", /node_modules[\\/](ol|rbush|quickselect|earcut)[\\/]/],
  ["echarts", /node_modules[\\/](echarts|zrender)[\\/]/],
  ["three", /node_modules[\\/]three[\\/]/],
  ["pptxgenjs", /node_modules[\\/]pptxgenjs[\\/]/],
  ["jszip", /node_modules[\\/]jszip[\\/]/],
  ["fullcalendar", /node_modules[\\/](@fullcalendar|@full-ui|temporal-[a-z]+)[\\/]/],
  ["xyflow", /node_modules[\\/](@xyflow|d3-[a-z]+|zustand|classcat)[\\/]/],
  ["tiptap", /node_modules[\\/](@tiptap|prosemirror-[a-z-]+|linkifyjs|fast-equals|orderedmap|rope-sequence|w3c-keyname)[\\/]/],
  ["sqlite", /node_modules[\\/]@sqlite\.org[\\/].*\.mjs$/],
];

// ページは index.html と、使うときに読む部品 assets/（名前に中身の印）。MIKAGE が配る（相対のアドレスで読む）
// 画面は React と shadcn/ui（Tailwind CSS）。signal は @preact/signals-react（部品が読んだ signal が変わると描き直す変換を Babel で）
export default defineConfig({
  plugins: [
    libraryFixes(),
    partLoader(),
    react(),
    babel({ include: /src[\\/].*\.tsx$/, plugins: [["module:@preact/signals-react-transform", { mode: "auto" }]] }),
    tailwindcss(),
    pageMeta(),
    noCircles(),
  ],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  define: { __MIKAGE_ANALYSIS_VERSION__: JSON.stringify(VERSION) },
  base: "./",
  build: {
    target: "es2022",
    outDir: "dist",
    chunkSizeWarningLimit: 2000,
    rolldownOptions: { output: { codeSplitting: { includeDependenciesRecursively: false, groups: LIBRARIES.map(([name, test], i) => ({ name, test, priority: LIBRARIES.length - i })) } } },
  },
  worker: { format: "iife", plugins: () => [libraryFixes()] },
  optimizeDeps: { exclude: ["@sqlite.org/sqlite-wasm", "oxigraph", "lerc"] },
  test: { include: ["tests/unit/**/*.test.ts", "tests/compare/**/*.test.ts"] },
});
