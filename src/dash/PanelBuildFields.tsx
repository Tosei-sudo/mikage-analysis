// パネルの編集の窓の、問いの欄: データから項目と値を選ぶ・SQL や SPARQL で書く。
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { CommitInput, FieldRow, Note, Notice } from "@/components/app";
import { niceWidth } from "../sql/bins";
import { fixDateMinus } from "../sql/dates";
import { AoiInsert } from "../ui/aoi/AoiField"; // IN_AOI を入れるボタン
import { sqlField } from "../ui/reference/open";
import { ReferenceButton } from "../ui/reference/ReferenceButton"; // SQL・SPARQL の書き方
import { isMoreKind } from "../ui/sql/chart-more";
import { CHART_KINDS, columnKinds, type ChartKind } from "../ui/sql/chart-model";
import { DateMinusNotice } from "../ui/sql/parts";
import { SpatialFields } from "./AdvancedFields";
import { MoreChartFields, switchNoteKind } from "./ChartMore";
import { ColumnSelect } from "./ColumnSelect";
import type { ColumnKind } from "./data";
import { FACET_KINDS } from "./facet";
import { FacetFields } from "./FacetFields";
import { boardPlace } from "./hints"; // SQL の入力の候補
import { DrawFields } from "./LayerFields";
import { MAPS, PART_BINS, RECORDS, TIME_BINS, binOf, buildChart, buildKinds, isParamName, splits, type BuildSpec, type Panel, type PanelKind, type TimeBin } from "./model";
import { MORE_NOTES } from "./ObsMoreFields"; // 観測記録の分析のパネル
import { type PanelDraft, minusOf } from "./panel-draft";
import { MeasureSelect } from "./SharedParts"; // 共通の指標
import * as st from "./state";

/** 押して絞り込みができる種類（自分の問いのとき）。 */
const PICKABLE = new Set<PanelKind>(["table", "list", "chart", "map", "map3d"]);
/** 空間の集計ができる種類（面ごとの数: 表・グラフ・地図の色分け）。 */
const SPATIAL = new Set<PanelKind>(["chart", "table", "map", "map3d"]);

/** 項目と値を選んでいるとき（build がある）の、窓の値。 */
type Built = PanelDraft & { b: BuildSpec };

/** 分けて並べる欄（合う形のときだけ）。 */
function FacetRow({ p, b, chart, set }: PanelDraft, columns: string[], x: string) {
  if (p.kind !== "chart" || !FACET_KINDS.has(chart.kind) || b?.spatial || b?.records) return null;
  return <FacetFields value={p.facet} columns={columns.filter((c) => c !== x && !/^SHAPE$/i.test(c))} pie={chart.kind === "pie"} onChange={(facet) => set({ facet })} />;
}

// ---- データから項目と値を選ぶ ------------------------------------------------------------------------

/** 記録をそのまま使う種類の説明。 */
function recordsNote(kind: PanelKind): string {
  if (kind === "goal") return "データの記録を日時の順に累計し、目標・上限と比較";
  if (kind === "presence") return "データの観測記録を個体 × 日・週・月の表で表示（期間より前の記録も消失・不在の判定に使用）";
  if (kind === "card") return "データの観測記録を個体・分類ごとのカードで表示（諸元・全長は MIKAGE の分類体系から取得）";
  return MORE_NOTES[kind] || `データの記録をそのまま${MAPS.has(kind) ? "地図に表示（位置の列は自動。詳細な設定は「SQL で作成」から）" : "1 件ずつ表示"}`;
}

/** 数の項目の「幅ごと」。 */
function WidthField({ p, b, setBuild }: Built) {
  /** 数の項目の幅（「幅ごと」を選んだとき。値の幅をおよそ 10 に分ける）。 */
  const autoWidth = () => { const r = st.dataRange(p.data, b.group); return r ? niceWidth(r[0], r[1]) : 1; };
  return (
    <>
      <NativeSelect size="sm" value={b.width ? "width" : ""} aria-label="まとめ方" onChange={(e) => setBuild({ width: e.target.value === "width" ? autoWidth() : undefined })}>
        <NativeSelectOption value="">そのまま</NativeSelectOption>
        <NativeSelectOption value="width">幅ごと</NativeSelectOption>
      </NativeSelect>
      {b.width ? (
        <span className="inline-flex items-center gap-1 text-xs">幅
          <CommitInput className="h-7 w-20 text-xs" type="number" min="0" step="any" value={String(b.width)} aria-label="幅"
            onCommit={(v) => { const w = Number(v); if (Number.isFinite(w) && w > 0) setBuild({ width: w }); }} />
        </span>
      ) : null}
    </>
  );
}

/** 項目のまとめ方（日時は分〜年ごと、数は幅ごと、文字・面はなし）。 */
function BinField(d: Built) {
  const { b, dkinds, setBuild } = d;
  if (b.spatial) return null;
  const kind = b.group && !b.time ? dkinds[b.group] : "";
  if (kind === "number") return <WidthField {...d} />;
  if (kind === "text") return null;
  return (
    <NativeSelect size="sm" value={b.time} aria-label="まとめ方" onChange={(e) => setBuild({ time: e.target.value as TimeBin, width: undefined })}>
      {TIME_BINS.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
    </NativeSelect>
  );
}

/** 列の種類に合わないまとめ方を外す。 */
function unfit(kind: ColumnKind | undefined): Partial<BuildSpec> {
  if (kind === "date") return { width: undefined };
  if (kind === "number") return { time: "" };
  return kind === "text" ? { time: "", width: undefined } : {};
}

function GroupField(d: Built) {
  const { p, b, dcols, dkinds, setBuild } = d;
  const table = p.kind === "table";
  const note = b.spatial ? "面の名前の列（地名・関心地域の名前）ごとに集計"
    : table ? "なしの場合は記録の一覧" : "この列の値ごとに集計（日時は分〜年ごと、月（1〜12 月）・曜日などの取り出し。数は幅ごと）";
  return (
    <FieldRow label="項目" note={note}>
      <ColumnSelect value={b.group} columns={dcols} none={table && !b.spatial ? "なし（記録の一覧）" : "列を選択"} label="項目の列" onChange={(group) => setBuild({ group, ...unfit(dkinds[group]) })} />
      <BinField {...d} />
    </FieldRow>
  );
}

function ValueField({ p, b, dcols, setBuild }: Built) {
  /** 共通の指標・ダッシュボードの指標（空間の集計では使わない）。 */
  const metric = b.spatial ? undefined : b.metric;
  const shared = st.layout.value.metrics?.some((m) => m.shared && m.name === metric);
  const note = b.spatial ? `値の列はデータ「${b.spatial.records}」の列`
    : metric ? (shared ? "全ダッシュボードで同じ式（式は「共通の指標」の画面で変更）" : "名前を付けた式で集計（式は右上の「…」の「指標…」）") : undefined;
  return (
    <FieldRow label="値" note={note}>
      <MeasureSelect data={p.data} metric={metric} measure={b.measure} plain={Boolean(b.spatial)} label="集計"
        onChange={(v) => setBuild(v.metric ? { metric: v.metric, measure: "count", of: "" } : { measure: v.measure, metric: undefined })} />
      {b.measure !== "count" && !metric ? <ColumnSelect value={b.of} columns={b.spatial ? st.dataColumns(b.spatial.records) : dcols} none="値の列を選択" label="値の列" onChange={(v) => setBuild({ of: v })} /> : null}
    </FieldRow>
  );
}

/** グラフの形の説明。 */
function shapeNote(b: BuildSpec): string | undefined {
  if (b.records) return "記録をそのまま渡し、グラフ側で集計";
  if (PART_BINS.has(b.time)) return "月（1〜12 月）・曜日・日・時は棒・折れ線・面・円";
  if (b.time && buildKinds(b)[0] === "bar") return "月・四半期・年ごとは棒・折れ線・面・円";
  return binOf(b) ? "幅ごとは棒・折れ線・面" : undefined;
}

function BuiltChartField({ b, chart, dcols, dkinds, set, setBuild }: Built) {
  // 集計に合う形と、記録をそのまま渡す足した形（タイムライン・サンキーなど）
  const kinds = CHART_KINDS.filter(([k]) => buildKinds(b).includes(k) || isMoreKind(k));
  const kindOf = (c: string) => dkinds[c];
  // 足した形は記録をそのまま（列はグラフの決め方）、集計の形に戻すと項目・値から
  const change = (kind: ChartKind) => (isMoreKind(kind)
    ? set({ build: { ...b, records: true, time: "", width: undefined }, chart: switchNoteKind(chart, kind, dcols, kindOf) })
    : set({ build: { ...b, records: undefined }, chart: buildChart({ ...b, records: undefined }, { ...chart, kind }) }));
  return (
    <FieldRow label="グラフ" note={shapeNote(b)}>
      <NativeSelect size="sm" value={kinds.some(([k]) => k === chart.kind) ? chart.kind : kinds[0][0]} aria-label="グラフの形" onChange={(e) => change(e.target.value as ChartKind)}>
        {kinds.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
      </NativeSelect>
      {splits(chart.kind) && !b.records ? <ColumnSelect value={b.split} columns={dcols} none="色分けなし" label="色分け" onChange={(v) => setBuild({ split: v })} /> : null}
      {b.records ? <MoreChartFields chart={chart} columns={dcols} kindOf={kindOf} onChange={(c) => set({ chart: c })} /> : null}
    </FieldRow>
  );
}

/** データから、項目と値を選んで作る。 */
export function BuildFields(d: Built) {
  const { p, b, dcols } = d;
  const isChart = p.kind === "chart";
  const byArea = MAPS.has(p.kind) && Boolean(b.spatial);
  /** 記録をそのまま使う種類（面ごとに数える地図は除く）。 */
  const whole = RECORDS.has(p.kind) && !byArea;
  const records = isChart && Boolean(b.records);
  return (
    <>
      {!dcols.length ? <Notice tone="warn">データ「{p.data}」の読み込み待ち（読み込み後に列を選択可能）</Notice> : null}
      {whole ? <FieldRow label="記録"><Note>{recordsNote(p.kind)}</Note></FieldRow> : null}
      {SPATIAL.has(p.kind) ? <SpatialFields p={p} b={b} setBuild={d.setBuild} /> : null}
      {(isChart && !records) || p.kind === "table" || byArea ? <GroupField {...d} /> : null}
      {!whole && (p.kind !== "table" || b.group) && !records ? <ValueField {...d} /> : null}
      {isChart ? <BuiltChartField {...d} /> : null}
      {FacetRow(d, dcols, b.group)}
    </>
  );
}

// ---- SQL・SPARQL で書く ---------------------------------------------------------------------------

const sqlArea = () => document.querySelector<HTMLTextAreaElement>("[data-aoi-sql=panel]");

function queryNote(p: Panel) {
  if (p.data) return <>データの名前を表として使用（例: SELECT 種類, COUNT(*) AS 件数 FROM {p.data} GROUP BY 1）。選択の連動には、結果の列のうちデータと同じ名前の列を使用</>;
  if (p.kind === "selector") return "候補を取得する問い（固定の候補のみの場合は空欄）";
  return p.kind === "text" ? "なしの場合は文字のみ" : "共通の条件は SQL の :名前（ダッシュボードの上部に入力欄を表示）";
}

function QueryField({ p, b, set }: PanelDraft) {
  const minus = minusOf(p, b);
  return (
    <FieldRow label="問い" note={queryNote(p)}>
      {!p.data ? (
        <NativeSelect size="sm" value={p.lang} aria-label="問いの言語" onChange={(e) => set({ lang: e.target.value as "sql" | "sparql" })}>
          <NativeSelectOption value="sql">SQL</NativeSelectOption>
          <NativeSelectOption value="sparql">SPARQL</NativeSelectOption>
        </NativeSelect>
      ) : null}
      <Textarea rows={p.kind === "text" || p.kind === "selector" ? 3 : 6} className="font-mono text-xs" value={p.text} data-aoi-sql="panel" {...sqlField("問い", p.data ? "sql" : p.lang, undefined, boardPlace(p.data))} aria-label="問い" spellCheck={false} onChange={(e) => set({ text: e.target.value })} />
      {p.lang === "sql" || p.data ? <AoiInsert sql={p.text} onSql={(text) => set({ text })} area={sqlArea} /> : null}
      <ReferenceButton area={sqlArea} />
      {minus.length ? <DateMinusNotice found={minus} fixLabel="日数の差に変換" onFix={() => set({ text: fixDateMinus(p.text, minus) })} /> : null}
    </FieldRow>
  );
}

/** 答えの列で決めるグラフ。 */
function AnswerChartField({ chart, answer, columns, set }: PanelDraft) {
  const kinds = answer ? columnKinds(answer.columns, answer.rows) : [];
  const kindOf = (c: string) => kinds[columns.indexOf(c)];
  return (
    <FieldRow label="グラフ" note="横軸なしの場合は結果に応じて自動">
      <NativeSelect size="sm" value={chart.kind} aria-label="グラフの形" onChange={(e) => set({ chart: switchNoteKind(chart, e.target.value as ChartKind, columns, kindOf) })}>
        {CHART_KINDS.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
      </NativeSelect>
      {isMoreKind(chart.kind) ? (
        columns.length ? <MoreChartFields chart={chart} columns={columns} kindOf={kindOf} onChange={(c) => set({ chart: c })} /> : <Note>「試しに実行」で列を選択可能</Note>
      ) : <>
      <ColumnSelect value={chart.x} columns={columns} none="横軸: 自動" label="横軸" onChange={(v) => set({ chart: v ? { ...chart, x: v } : null })} />
      {chart.kind !== "hist" ? <ColumnSelect value={chart.ys[0] ?? ""} columns={columns} none="値: 件数" label="値" onChange={(v) => set({ chart: { ...chart, ys: v ? [v] : [] } })} /> : null}
      {splits(chart.kind) || chart.kind === "scatter" ? <ColumnSelect value={chart.color} columns={columns} none="色分けなし" label="色分け" onChange={(v) => set({ chart: { ...chart, color: v } })} /> : null}
      </>}
    </FieldRow>
  );
}

/** 押して絞り込みの決め方が使えるか（なければ使える）。 */
export const pickOk = (p: Panel) => !p.pick || Boolean(p.pick.column && isParamName(p.pick.param));

function PickField({ p, columns, set }: PanelDraft) {
  return (
    <FieldRow label="押して絞り込み" note="押した行のこの列の値を、共通の条件 :名前 に設定（他のパネルはその :名前 で絞り込み）">
      <ColumnSelect value={p.pick?.column ?? ""} columns={columns} none="なし" label="押す列" onChange={(v) => set({ pick: v ? { column: v, param: p.pick?.param ?? "" } : null })} />
      {p.pick ? (
        <span className="inline-flex items-center gap-1 text-xs">→ :
          <Input className="h-7 w-32 text-xs" value={p.pick.param} aria-label="反映先の :名前" aria-invalid={!pickOk(p)} onChange={(e) => set({ pick: { ...p.pick!, param: e.target.value.trim() } })} />
        </span>
      ) : null}
    </FieldRow>
  );
}

/** 自分の問いか、データを表として問う。 */
export function QueryFields(d: PanelDraft) {
  const { p, columns, chart, answer, set } = d;
  return (
    <>
      <QueryField {...d} />
      {p.kind === "chart" ? <AnswerChartField {...d} /> : null}
      {columns.length || p.facet ? FacetRow(d, columns, chart.x) : null}
      {MAPS.has(p.kind) ? (
        <DrawFields map={p.map} title={p.title} answer={answer} tall={p.kind === "map3d"} onChange={(map) => set({ map })}
          note="詳細な設定（大きさ・記号・時刻など）は「SQL で開いて編集」の地図で変更（「パネルに反映」で元の画面に戻る）" />
      ) : null}
      {PICKABLE.has(p.kind) && !p.data ? <PickField {...d} /> : null}
    </>
  );
}
