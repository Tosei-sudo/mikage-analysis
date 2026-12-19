// 試作（DuckDB を試す）: 単体テストを、DuckDB の影つきで流す。
import { defineConfig, mergeConfig } from "vitest/config";
import base from "../../vite.config.ts";

const config = mergeConfig(base, defineConfig({ test: { setupFiles: ["tests/duck/shadow-setup.ts"], pool: "forks", testTimeout: 60_000 } }));
config.test!.include = (process.env.DUCK_INCLUDE ?? "tests/unit/**/*.test.ts").split(",");
export default config;
