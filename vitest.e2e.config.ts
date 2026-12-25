import { defineConfig } from "vitest/config";
import ByTime from "./tests/e2e/sequencer";

// サンプルのデータの「自分」（チーム 第1班の人・自分の関心地点の持ち主）は環境変数 USERNAME（なければ OS のユーザー名）で、
// 模擬サーバーと MIKAGE の Web サーバーの両方がこれを読む。テストは root で書いてあるので、どの機械でも root にそろえる
// （GitHub Actions は runner、Windows は各自の名前）。ここで決めると、テストが立てるサーバーすべてに渡る
process.env.USERNAME = "root";

// ブラウザでのテスト: ビルドした dist/index.html を MIKAGE の模擬サーバー（QGIS_SKYWATCH の scripts/mock_esri）につなぐ。
// npm run e2e（MIKAGE_DIR に QGIS_SKYWATCH のフォルダ。既定は隣の ../QGIS_SKYWATCH）
export default defineConfig({
  test: {
    include: ["tests/e2e/**/*.test.ts"],
    globalSetup: ["tests/e2e/setup.ts"],
    testTimeout: 120_000,
    hookTimeout: 120_000,
    // 画面の部品ははじめて出すときに読むので、expect.poll の既定（1 秒）では遅い機械で足りない
    expect: { poll: { timeout: 15_000 } },
    fileParallelism: false,
    // 何組かに分けて回すとき（--shard）は、かかる時間がそろうように分ける
    sequence: { sequencer: ByTime },
  },
});
