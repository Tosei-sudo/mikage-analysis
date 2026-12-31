// SPARQL リファレンス: やりたいことから引く書き方
import type { Item } from "./types";

export const HOWTO: Item[] = [
  // ---- たどる ----
  {
    id: "howto_below", group: "たどる", name: "ある地域と、その下のすべての記録を探す", words: "配下 傘下 下の地域 含む 階層",
    short: "関係:上位* で、自分と下のすべてに広げる",
    examples: [{ code: "SELECT ?地域名 ?記録\nWHERE {\n  ?地域 関係:上位* 地域:NA-1 ; rdfs:label ?地域名 .\n  ?記録 a 種類:観測記録 ; 関係:地域 ?地域 .\n}\nORDER BY ?地域名 ?記録", part: "?地域 関係:上位* 地域:NA-1 ." }],
    see: ["path_plus", "parent"],
  },
  {
    id: "howto_chain", group: "たどる", name: "組織 → 所属 → 観測記録と、複数の段をたどる", words: "経路 つなげる 組織の観測 最近どこにいたか",
    short: "行を 1 段ずつ追加する",
    examples: [{ title: "組織に属する対象物が、どこで観測されたか", code: "SELECT ?組織名 ?地域名 (COUNT(?記録) AS ?件数)\nWHERE {\n  ?組織 a 種類:組織 ; rdfs:label ?組織名 ; 関係:所属 ?対象物 .\n  ?記録 a 種類:観測記録 ; 関係:対象物 ?対象物 ; 関係:地域/rdfs:label ?地域名 .\n}\nGROUP BY ?組織名 ?地域名\nORDER BY ?組織名 ?地域名" }],
    see: ["triple", "path_seq"],
  },
  {
    id: "howto_together", group: "たどる", name: "同じ画像に写っていた組み合わせを探す", words: "共起 一緒 同時 ペア 組",
    short: "同じ ?画像 を 2 つの記録に書く",
    body: ["`STR(?a) < STR(?b)` で、同じ組の重複と、同じ記録どうしの組を除く。"],
    examples: [{ code: "SELECT ?名前1 ?名前2 (COUNT(DISTINCT ?画像) AS ?画像の数)\nWHERE {\n  ?記録1 関係:画像 ?画像 ; 関係:対象物 ?対象物1 .\n  ?記録2 関係:画像 ?画像 ; 関係:対象物 ?対象物2 .\n  FILTER(STR(?対象物1) < STR(?対象物2))\n  ?対象物1 rdfs:label ?名前1 .\n  ?対象物2 rdfs:label ?名前2 .\n}\nGROUP BY ?名前1 ?名前2\nORDER BY DESC(?画像の数) ?名前1 ?名前2" }],
    see: ["path_inverse", "sql_join"],
  },
  {
    id: "howto_between", group: "たどる", name: "2 つの記録の間にあるものを探す", words: "経由 仲立ち 共通 つながりの理由",
    short: "間を ?間 と書き、両側から同じものを指す",
    examples: [{ title: "あさひ丸と横須賀港の両方につながるもの", code: "SELECT ?間 ?種類\nWHERE {\n  ?間 (関係:所属|関係:対象物) 対象物:T-1 .\n  ?間 (関係:拠点|関係:地域) 地域:NA-2 .\n  ?間 a ?種類 .\n}\nORDER BY ?間" }],
    see: ["path_or", "any_relation"],
  },
  {
    id: "howto_class", group: "たどる", name: "大分類ごとに数える", words: "分類体系 上の分類 船舶 まとめる",
    short: "関係:分類/関係:上位* で、上位の分類にも計上する",
    examples: [
      { title: "すべての段の分類ごとの件数", code: "SELECT ?分類名 (COUNT(DISTINCT ?記録) AS ?件数)\nWHERE {\n  ?記録 a 種類:観測記録 ; 関係:分類/関係:上位* ?分類 .\n  ?分類 rdfs:label ?分類名 .\n}\nGROUP BY ?分類名\nORDER BY DESC(?件数) ?分類名" },
      { title: "「船舶」とその下のみ", code: "SELECT ?記録 ?種別\nWHERE {\n  ?記録 a 種類:観測記録 ; 属性:KIND ?種別 ; 関係:分類/関係:上位*/rdfs:label \"船舶\" .\n}\nORDER BY ?記録\nLIMIT 4", part: "?記録 関係:分類/関係:上位*/rdfs:label \"船舶\" ." },
    ],
    see: ["path_plus", "count"],
  },
  // ---- ないものを探す ----
  {
    id: "howto_missing", group: "ないものを探す", name: "紐付いていないものを探す", words: "漏れ 欠け 未登録 所属なし 孤立",
    short: "FILTER NOT EXISTS で、つながりのないものを残す",
    examples: [
      { title: "画像のない撮像依頼", code: "SELECT ?依頼 ?名前\nWHERE {\n  ?依頼 a 種類:撮像依頼 ; rdfs:label ?名前 .\n  FILTER NOT EXISTS { ?依頼 関係:撮像 ?画像 }\n}\nORDER BY ?依頼" },
      { title: "どの組織の拠点でもない地域", code: "SELECT ?地域 ?名前\nWHERE {\n  ?地域 a 種類:地域 ; rdfs:label ?名前 .\n  FILTER NOT EXISTS { ?組織 a 種類:組織 ; 関係:拠点 ?地域 }\n}\nORDER BY ?地域" },
    ],
    see: ["exists", "minus"],
  },
  {
    id: "howto_new", group: "ないものを探す", name: "12 月に初めて現れた対象物を探す", words: "新規 初出 初めて それまでなかった 増えた",
    short: "期間内の記録があり、それ以前の記録がないもの",
    examples: [{ title: "その地域では初めての対象物", code: "SELECT ?地域名 ?対象物名 ?日時\nWHERE {\n  ?記録 a 種類:観測記録 ; 関係:対象物 ?対象物 ; 関係:地域 ?地域 ; 属性:IMAGE_TIME ?日時 .\n  FILTER(?日時 >= \"2026-12-01T00:00:00\"^^xsd:dateTime)\n  FILTER NOT EXISTS {\n    ?前 a 種類:観測記録 ; 関係:対象物 ?対象物 ; 関係:地域 ?地域 ; 属性:IMAGE_TIME ?前の日時 .\n    FILTER(?前の日時 < ?日時)\n  }\n  ?対象物 rdfs:label ?対象物名 .\n  ?地域 rdfs:label ?地域名 .\n}\nORDER BY ?日時 ?対象物名" }],
    see: ["exists", "date_filter"],
  },
  // ---- 数える・最新 ----
  {
    id: "howto_count", group: "数える・最新", name: "種類・種別ごとの件数を数える", words: "集計 多い順 内訳 グループ",
    short: "GROUP BY でまとめて COUNT(*)",
    examples: [{ code: "SELECT ?地域名 (COUNT(*) AS ?件数)\nWHERE { ?記録 a 種類:観測記録 ; 関係:地域/rdfs:label ?地域名 }\nGROUP BY ?地域名\nORDER BY DESC(?件数) ?地域名" }],
    see: ["group_by", "count", "howto_zero"],
  },
  {
    id: "howto_zero", group: "数える・最新", name: "0 件の項目も含めて数える", words: "ゼロ 0 件 すべて出す 一覧に残す",
    short: "数える側を OPTIONAL に入れ、COUNT(?記録) で数える",
    examples: [{ code: "SELECT ?組織名 (COUNT(?対象物) AS ?所属の数)\nWHERE {\n  ?組織 a 種類:組織 ; rdfs:label ?組織名 .\n  OPTIONAL { ?組織 関係:所属 ?対象物 }\n}\nGROUP BY ?組織名\nORDER BY DESC(?所属の数) ?組織名" }],
    notes: ["`COUNT(*)` では、0 件の項目も 1 と数えられる。"],
    see: ["optional", "count"],
  },
  {
    id: "howto_month", group: "数える・最新", name: "月ごと・日ごとの件数を数える", words: "月別 日別 推移 時系列",
    short: "SUBSTR(STR(?日時), 1, 7) でまとめる",
    body: ["日ごとは `SUBSTR(STR(?日時), 1, 10)`、年ごとは `YEAR(?日時)`。"],
    examples: [{ code: "SELECT ?年月 (COUNT(*) AS ?件数)\nWHERE { ?記録 a 種類:観測記録 ; 属性:IMAGE_TIME ?日時 }\nGROUP BY (SUBSTR(STR(?日時), 1, 7) AS ?年月)\nORDER BY ?年月", part: "GROUP BY (SUBSTR(STR(?日時), 1, 7) AS ?年月)" }],
    see: ["group_by", "date_parts"],
  },
  {
    id: "howto_bins", group: "数える・最新", name: "幅ごとに数える（分布）", words: "ヒストグラム 階級 50 m ごと",
    short: "xsd:integer(FLOOR(?値 / 幅) * 幅) でまとめる",
    notes: ["整数と小数の混在する列では、計算した 150 と 150.0 が別のまとまりになる。`xsd:integer( )` でそろえる。"],
    examples: [{ title: "長さを 50 m ごとに", code: "SELECT ?以上 (COUNT(*) AS ?件数)\nWHERE { ?記録 a 種類:観測記録 ; 属性:LENGTH_M ?長さ }\nGROUP BY (xsd:integer(FLOOR(?長さ / 50) * 50) AS ?以上)\nORDER BY ?以上", part: "GROUP BY (xsd:integer(FLOOR(?長さ / 50) * 50) AS ?以上)" }],
    see: ["round", "if", "casts"],
  },
  {
    id: "howto_latest", group: "数える・最新", name: "対象ごとに最新の 1 件を取り出す", words: "最後 直近 今の状態 最新 1 件ずつ",
    short: "「それより後の記録がない」もののみを残す",
    examples: [{ title: "対象物ごとの最後の観測", code: "SELECT ?対象物名 ?日時 ?活動\nWHERE {\n  ?記録 a 種類:観測記録 ; 関係:対象物 ?対象物 ; 属性:IMAGE_TIME ?日時 ; 属性:ACTIVITY ?活動 .\n  ?対象物 rdfs:label ?対象物名 .\n  FILTER NOT EXISTS {\n    ?後 関係:対象物 ?対象物 ; 属性:IMAGE_TIME ?後の日時 .\n    FILTER(?後の日時 > ?日時)\n  }\n}\nORDER BY ?対象物名" }],
    notes: ["記録が多いと遅くなる。先に種類や期間で絞り込む。"],
    see: ["exists", "min_max", "sql_window"],
  },
  {
    id: "howto_recent", group: "数える・最新", name: "直近 30 日に絞り込む", words: "最近 過去 何日前 今日から 期間",
    short: "NOW() を日本時間に変換し、30 日を引いて文字で比較する",
    examples: [{ code: "SELECT ?記録 ?日時\nWHERE {\n  ?記録 a 種類:観測記録 ; 属性:IMAGE_TIME ?日時 .\n  FILTER(STR(?日時) >= STR(ADJUST(NOW(), \"PT9H\"^^xsd:dayTimeDuration) - \"P30D\"^^xsd:dayTimeDuration))\n}\nORDER BY DESC(?日時)", part: "FILTER(STR(?日時) >= STR(ADJUST(NOW(), \"PT9H\"^^xsd:dayTimeDuration) - \"P30D\"^^xsd:dayTimeDuration))", varies: "実行した日で変わる" }],
    body: ["6 時間なら `PT6H`、7 日なら `P7D` に変更する。"],
    see: ["now", "date_filter"],
  },
  {
    id: "howto_event", group: "数える・最新", name: "イベントの期間中の記録を探す", words: "期間に入る 重なる 訓練 行事 紐付いていない",
    short: "開始と終了を ?名前 で受け取り、FILTER で比較する",
    examples: [{ title: "期間中なのに、イベントに紐付いていない記録", code: "SELECT ?イベント名 ?記録 ?日時\nWHERE {\n  ?イベント a 種類:イベント ; rdfs:label ?イベント名 ; 属性:START_AT ?開始 ; 属性:END_AT ?終了 .\n  ?記録 a 種類:観測記録 ; 属性:IMAGE_TIME ?日時 .\n  FILTER(?日時 >= ?開始 && ?日時 < ?終了)\n  FILTER NOT EXISTS { ?イベント 関係:イベント ?記録 }\n}\nORDER BY ?記録" }],
    see: ["date_filter", "exists"],
  },
  // ---- 出す ----
  {
    id: "howto_list", group: "結果の形", name: "1 つの欄に並べて表示する", words: "カンマ区切り まとめる 一覧 つなげる",
    short: "GROUP_CONCAT で連結する",
    examples: [{ title: "地域ごとの、観測された対象物", code: "SELECT ?地域名 (GROUP_CONCAT(?対象物名; SEPARATOR=\"、\") AS ?対象物)\nWHERE {\n  { SELECT DISTINCT ?地域名 ?対象物名\n    WHERE { ?記録 a 種類:観測記録 ; 関係:地域/rdfs:label ?地域名 ; 関係:対象物/rdfs:label ?対象物名 }\n    ORDER BY ?対象物名 }\n}\nGROUP BY ?地域名\nORDER BY ?地域名" }],
    see: ["group_concat"],
  },
  {
    id: "howto_graph", group: "結果の形", name: "結果をネットワーク図に表示する", words: "図 可視化 線 点 グラフ",
    short: "表示したい線だけを CONSTRUCT で作成し、「ネットワーク図に表示」を押す",
    examples: [{ title: "組織と対象物と、観測された地域", code: "CONSTRUCT {\n  ?組織 関係:所属 ?対象物 .\n  ?対象物 関係:地域 ?地域 .\n}\nWHERE {\n  ?組織 a 種類:組織 ; 関係:所属 ?対象物 .\n  ?記録 a 種類:観測記録 ; 関係:対象物 ?対象物 ; 関係:地域 ?地域 .\n}" }],
    body: ["間の観測記録を省いて、対象物と地域を直接結ぶような、記録にない線も作成可能。", "SELECT の結果でも、記録の列があれば点として図に表示される。"],
    see: ["construct"],
  },
];
