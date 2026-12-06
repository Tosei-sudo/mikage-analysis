# mikage-analysis

MIKAGE の管理データ（観測記録・撮像依頼・画像・地域・組織・建物・イベントなど）を、QGIS の外のブラウザで分析するツール。ビルドすると 1 つの HTML になり、ファイルとして開くだけで動く（インストール不要、外から何も読み込まないので閉じたネットワークでも動く）。

いまできること: データのつながりのネットワーク図（QGIS_SKYWATCH の `tools/data_network.html` から移した）、SQL（SQLite）での集計、SPARQL（Oxigraph）でのつながりの問い。地図・分析ノート・MIKAGE からの起動を順に足す。

## 使い方

1. `mikage-analysis.html`（リリースに付けたもの。自分でビルドしたときは `dist/index.html`）を Edge か Chrome で開く
2. 「設定ファイルを開く…」で MIKAGE の設定ファイル（`config.json`）を選ぶ（ページに落としてもよい）。サインインは設定ファイルの `signIn` のとおり（統合 Windows 認証・ポータルのトークン・ユーザー名とパスワード）
3. 上の「ネットワーク図」「SQL・SPARQL」で画面を切り替える

テーブルには書き込まない（ArcGIS REST の `query` とレイヤーの情報だけを読む）。読んだデータはブラウザを閉じると消える。

### ネットワーク図

- 点 = 1 件の記録（色 = まとまり、形 = 種類、大きさ = つながりの数）。線 = ID の列でのつながり（紐付けの表は関係の名前つき）
- 押すと詳細（属性・つながり）、ダブルクリックで 1 段広げる、2 点を選ぶと経路、「種類でまとめる」で表どうしのつながり
- 名前・ID で探した点から「起点から」たどるか、「全部」で期間の記録をまとめて読む
- 観測記録はモノにまとめる・端の点は件数でまとめる・つながりのない点も出す、を左で切り替え。PNG で保存

### SQL

QGIS の「データ分析」と同じ書き方（SQLite の SQL。表は `TBL_…`、日付は `2026-12-06 09:30:00` のような現地時刻の文字）。

- 左に設定ファイルの表とこのページの表（`RECORDS` = ネットワーク図の点、`LINKS` = 線）。名前を押すと SQL に入り、▸ で列が見える。表ごとに「読み込み条件」（ArcGIS の WHERE）を書ける
- 「実行」（Ctrl+Enter）で、SQL に出てくる表だけを読んで SQLite で実行する。読み方は MIKAGE の「データ分析」と同じ:
  - 使う列だけ、WHERE・ON の条件のうちサーバーで絞れるものはサーバーで絞る（Oracle でも通る形に直す。日付は前後 1 日広げて読み、正確な絞り込みは SQLite で）
  - 結合は小さい表から読み、得たキーで相手の表を絞る（`IN` を 500 ずつ）
  - 同じサーバーへは 4 つずつ並べて送る。要求が 50 回を超えそうなら確かめる
  - 読んだ表は 5 分のあいだ覚えて使い回す（変更の時刻が変わったら読み直す。設定の `analysisCacheMinutes`）。「最新にする」で忘れる
- 「読み込み計画」で、読まずに表ごとの条件・読む列・件数・要求の数を見られる
- 読み取り（SELECT）の 1 文だけ。`:名前` と書くと実行のときに値を聞く
- 「かんたん集計」: 表・結合・条件・まとめる列・集計を選ぶと SQL ができる。左の「例」は設定ファイルの表に合わせた集計の例
- 結果は「表」と「グラフ」（棒・折れ線・散布図・ヒストグラム）。表の行・グラフの棒や点を押す（Shift・Ctrl で足す、グラフはドラッグで範囲）と両方で選ばれる。「選んだもので絞る」「ネットワーク図で見る」「CSV で保存」「コピー」（タブ区切り）
- 1 表の上限（既定 100,000 行）を超えたら止まる。読み込み条件か WHERE で絞る

### SPARQL

「SQL・SPARQL」の画面で「SPARQL」を選ぶ。記録どうしのつながりを、何段もたどって問える（`関係:上位+` など）。

- 記録は `種類:組織` などの種類を持ち、名前は `rdfs:label`、列の値は `属性:列名`（数は数、日付は日時）、ID の列でのつながりは `関係:名前`（ネットワーク図の線の名前と同じ）。紐付け・履歴の表の行は `行:表名-OBJECTID` で、`関係:元`・`関係:先` と行の列を持つ
- 記録の IRI は `組織:ORG-0001` のように「種類:ID」。接頭辞（`種類:`・`関係:`・`属性:`・`行:`・種類ごとの `地域:` など、`rdf:`・`rdfs:`・`xsd:`）は書かなくてよい
- 「実行」で、問いに出てくる 種類・関係・属性 から読む表と列を決め、読んだ行を RDF にして Oxigraph で問う。読み方（サーバーで絞る・4 つずつ・覚えた答え・50 回を超えたら確かめる）は SQL と同じで、表ごとの読み込み条件もそのまま効く。述語が変数の問いと `DESCRIBE` は全部の表を読む
- 「読み込み計画」で、表ごとに読む理由（どの名前で読むか）・読む列・件数を見られる
- 読み取り（`SELECT`・`ASK`・`CONSTRUCT`・`DESCRIBE`）だけ。`INSERT` などの書き換えと `SERVICE`（外のサーバー）は断る。書き方の誤りは書いた行と文字の位置で出る
- 左に種類（▸ で属性）・紐付けの表・関係の名前・例。「かんたん集計」→「つながりで数える」: 起点の種類・たどる関係・相手の種類を選ぶと SPARQL ができる
- 結果は SQL と同じ表とグラフ。`CONSTRUCT`・`DESCRIBE` の結果は「ネットワーク図で見る」で関係の線つきの図になり、「Turtle で保存」できる。`SELECT` は選んだ行の記録を図に出す
- 実行はワーカーの中なので、重い問いでも画面は止まらない。「取消」でワーカーごと止める。同じデータなら読み込み直さずに次の問いを実行する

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
- 1 つの HTML にする理由: ファイルとして開いたページ（`file://`）は、別ファイルのモジュールも WebAssembly も読めない。ライブラリと WebAssembly はビルドで中に入れる（SQLite と Oxigraph の wasm は gzip と base64 にして中に入れ、`DecompressionStream` で戻す。`vite.config.ts`。Oxigraph はページの中に入れたワーカーで動かし、wasm はページで組み立てて渡す）
- 同梱したライブラリのライセンスは `THIRD_PARTY_LICENSES`。ライブラリを足したら全文を足す

### 構成

| 場所 | 中身 |
|---|---|
| `src/core/` | 表の読み方（`schema.js`）、設定ファイル（`config.js`）、サインインと ArcGIS への問い合わせ（`esri.js`）、読んだ記録（`data.js`） |
| `src/graph/` | ネットワーク図（Canvas と力学の配置） |
| `src/ui/` | 画面（凡例・詳細・探す・ツールバー）。`src/ui/sql/` は SQL・SPARQL の画面（Preact） |
| `src/sql/` | SQL: SQLite の実行と守り（`engine.ts`）、読み込み計画（`plan.ts`、MIKAGE の `analysis_plan.py` を移したもの）、ArcGIS から表を読む（`esri-read.ts`）、覚えた答え（`cache.ts`）、かんたん集計（`builder.ts`）、CSV（`csv.ts`） |
| `src/sparql/` | SPARQL: 名前と IRI（`names.ts`）、表の行を RDF に（`rdf.ts`）、問いの名前から読む表と列を決める（`query.ts`・`plan.ts`）、Oxigraph のワーカー（`worker.ts`・`engine.ts`）、結果の表と Turtle（`results.ts`）、例とつながりで数える（`examples.ts`） |
| `src/schema/mikage-schema.json` | MIKAGE から取り込んだ表の定義 |
| `tests/unit/`・`tests/e2e/` | 単体テストとブラウザのテスト |

`src/core`・`src/graph`・`src/ui` の `.js` は `tools/data_network.html`（QGIS_SKYWATCH PR #464）から移したままのもので、型を付けていない（`@ts-nocheck`）。新しく書くところは TypeScript にする。
