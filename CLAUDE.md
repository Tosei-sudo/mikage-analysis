# mikage-analysis の約束

- 画面の言葉は日本語。MIKAGE（QGIS_SKYWATCH）と同じ言い方にそろえる
- 読むだけ: ArcGIS には `query` とレイヤーの情報（と、設定ファイルのポータルの Web マップのアイテムの情報・JSON）しか送らない。`applyEdits` などの書き込みは書かない（`tests/unit/readonly.test.ts`）。例外は 3 つ: 空間 ETL の Web ツールの公開（.sd のアップロード・Publish Service Definition・グループへの共有。`src/etl/publish.ts` の中に限る）と、Web ツール「日次の計算」への材料のアップロード・submitJob・ジョブ・結果・アップロードの削除（`src/daily/service.ts` の中に限る）、3D マップの標高の読み取り（設定ファイルの `dem` のイメージサービスの情報・`exportImage`・LERC のタイル。読むだけ。`src/map3d/heights.ts` の中に限る）
- 書き込みは MIKAGE の入力の窓口だけ（`mikage/input/<部品>`。`src/dash/input-api.ts` から。部品の足し方は `src/dash/inputs.ts` の頭）。上の Web ツールの 2 つの例外を除く
- 必ず MIKAGE から開く: ページと部品（`dist/assets/`）は MIKAGE が 127.0.0.1 から配る。実行時に外の URL を読まない（背景地図と、部品「雲量マップ」などの雲量の予報は除く: 設定ファイルの予報サービスと NOAA の GFS。NOAA は `src/orbit/gfs.ts` の中に限る）。ライブラリと WebAssembly はビルドで部品にする。画面・パネル・窓・大きいライブラリは使うときに読む（`later`・`part`。README「ページの分け方」）。同梱したライブラリは `THIRD_PARTY_LICENSES` に全文を足す
- 業務データをブラウザに残さない（localStorage には設定ファイルの中身・表示の好み・サインインのユーザー名だけ。トークンとパスワードは残さない）
- MIKAGE の表を変えたら `npm run sync-schema -- <QGIS_SKYWATCH>` で取り込む
- マージの前に `npm run check`・`npm test`・`npm run e2e`（`MIKAGE_DIR` に QGIS_SKYWATCH）を流す
