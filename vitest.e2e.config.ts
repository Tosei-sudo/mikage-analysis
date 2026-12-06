import { defineConfig } from "vitest/config";

// ブラウザでのテスト: ビルドした dist/index.html を MIKAGE の模擬サーバー（QGIS_SKYWATCH の scripts/mock_esri）につなぐ。
// npm run e2e（MIKAGE_DIR に QGIS_SKYWATCH のフォルダ。既定は隣の ../QGIS_SKYWATCH）
export default defineConfig({
  test: {
    include: ["tests/e2e/**/*.test.ts"],
    globalSetup: ["tests/e2e/setup.ts"],
    testTimeout: 120_000,
    hookTimeout: 120_000,
    fileParallelism: false,
  },
});
