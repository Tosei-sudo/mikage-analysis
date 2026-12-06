# mikage-analysis

MIKAGE の管理データ（観測記録・撮像依頼・画像・地域・組織・建物・イベントなど）を、QGIS の外のブラウザで分析するツール。ビルドすると 1 つの HTML になり、ファイルとして開くだけで動く（インストール不要、外から何も読み込まないので閉じたネットワークでも動く）。

いまできること: データのつながりのネットワーク図（QGIS_SKYWATCH の `tools/data_network.html` から移した）。SQL（SQLite）・SPARQL・地図・分析ノート・MIKAGE からの起動を順に足す。

## 使い方

1. `mikage-analysis.html`（リリースに付けたもの。自分でビルドしたときは `dist/index.html`）を Edge か Chrome で開く
2. 「設定ファイルを開く…」で MIKAGE の設定ファイル（`config.json`）を選ぶ（ページに落としてもよい）。サインインは設定ファイルの `signIn` のとおり（統合 Windows 認証・ポータルのトークン・ユーザー名とパスワード）
3. 名前・ID で探した点から「起点から」たどるか、「全部」で期間の記録をまとめて読む

テーブルには書き込まない（ArcGIS REST の `query` とレイヤーの情報だけを読む）。読んだデータはブラウザを閉じると消える。

### ネットワーク図

- 点 = 1 件の記録（色 = まとまり、形 = 種類、大きさ = つながりの数）。線 = ID の列でのつながり（紐付けの表は関係の名前つき）
- 押すと詳細（属性・つながり）、ダブルクリックで 1 段広げる、2 点を選ぶと経路、「種類でまとめる」で表どうしのつながり
- 観測記録はモノにまとめる・端の点は件数でまとめる・つながりのない点も出す、を左で切り替え。PNG で保存

## 開発

Node.js 22 以降。

```sh
npm ci
npm run dev          # 開発用のサーバー
npm run build        # dist/index.html（1 つの HTML）
npm run check        # 型の確認
npm test             # 単体テスト（Vitest）
MIKAGE_DIR=../QGIS_SKYWATCH npm run e2e   # ブラウザのテスト（MIKAGE の模擬サーバーにつなぐ）
npm run sync-schema -- ../QGIS_SKYWATCH   # MIKAGE の表の定義を取り込む
```

- ブラウザのテストは QGIS_SKYWATCH の `scripts/mock_esri`（Python の標準ライブラリだけで動く模擬の ArcGIS サーバー）を、毎回サンプルのデータで立てて使う
- MIKAGE の表・属性名・役割・型は `src/schema/mikage-schema.json`（QGIS_SKYWATCH の `tools/arcgis/export_schema.py` の出力）から知る。MIKAGE の表を変えたら `npm run sync-schema` で取り込み、`npm test` で図の読み方と食い違いがないか確かめる
- 1 つの HTML にする理由: ファイルとして開いたページ（`file://`）は、別ファイルのモジュールも WebAssembly も読めない。ライブラリと WebAssembly はビルドで中に入れる

### 構成

| 場所 | 中身 |
|---|---|
| `src/core/` | 表の読み方（`schema.js`）、設定ファイル（`config.js`）、サインインと ArcGIS への問い合わせ（`esri.js`）、読んだ記録（`data.js`） |
| `src/graph/` | ネットワーク図（Canvas と力学の配置） |
| `src/ui/` | 画面（凡例・詳細・探す・ツールバー） |
| `src/schema/mikage-schema.json` | MIKAGE から取り込んだ表の定義 |
| `tests/unit/`・`tests/e2e/` | 単体テストとブラウザのテスト |

`src/core`・`src/graph`・`src/ui` の `.js` は `tools/data_network.html`（QGIS_SKYWATCH PR #464）から移したままのもので、型を付けていない（`@ts-nocheck`）。新しく書くところは TypeScript にする。
