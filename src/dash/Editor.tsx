// ダッシュボードの窓: パネルの編集・ダッシュボードの設定・「ダッシュボードに追加」。
import { useEffect, useState } from "react";
import { Link2Icon, PlusIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { Check, CommitInput, FieldRow, Note, Notice } from "@/components/app";
import { niceWidth } from "../sql/bins";
import { CALC_KINDS, CALC_UNITS, MAX_CALC, type CalcColumn, type CalcKind, type CalcUnit, calcName } from "./calc";
import { type ColumnKind, kindsOf } from "./data";
import { dateMinus, fixDateMinus } from "../sql/dates";
import { DateMinusNotice } from "../ui/sql/parts";
import * as sql from "../ui/sql/state";
import { chartFromNote } from "../notes/note";
import { MoreChartFields, switchNoteKind } from "./ChartMore";
import { isMoreKind } from "../ui/sql/chart-more";
import { CHART_KINDS, autoSpec, barVertical, build, columnKinds, seriesOf, type ChartKind } from "../ui/sql/chart-model";
import { ChartLookFields, ChartOptsFields } from "../ui/sql/ChartLook";
import {
  COMPARED, DASH_USES, DEFAULT_SIZE, EMPTY_KINDS, HEIGHT_MODES, HIDDEN_KINDS, KIND_LABEL, MIKAGE_VIEWS, OBS_KINDS, RULED, THEMES, type Theme, LINK_MODES, PANEL_KINDS, PART_BINS, RECORDS, REFRESH_MINUTES, TIME_BINS, binOf, buildChart, buildKinds, buildTitle, builtPanel, defaultLink, isParamName, measureName,
  LAYERED, MAPS, MAX_DATA, isAoiSelector, isTreeMode, newGauge, newList, newSelector, selectorSql, splits,
  type BuildSpec, type DashUse, type DataDef, type HeightMode, type LinkMode, type Panel, type PanelKind, type TimeBin,
} from "./model";
import { GaugeFields, ListFields, MapOptsFields, NumberFields, ObsFields, RulesFields, SelectorFields, selectorOk } from "./EditorFields";
import { treeSelector } from "./trees";
import { CompareField, DrillFields, GoalFields, SpatialFields, ThroughFields, throughOk } from "./AdvancedFields";
import { newGoal } from "./forecast";
import { freeName } from "./shared";
import { DataBadge, MeasureSelect } from "./SharedParts"; // 共通の指標
import { sharedDataLeft } from "./shared-state";
import { SkyDialog, SkySummary, skyOr } from "./SkyDialog";
import type { SkyStep } from "../icons/sky";
import { TIME_STEPS, SPEEDS, newTimebar, type TimebarSpec } from "./timebar";
import { PERIOD_STARTS } from "./period";
import { InputFields } from "./InputPanels";
import { ViewFields } from "./ViewPanels";
import { VIEW_PARTS } from "./views";
import { INPUT_PARTS } from "./inputs";
import { type DataLink, autoLinks, guessKey, guessLinkColumns, isDataName } from "./link";
import { SCRIPT_EXAMPLES, SCRIPT_MS } from "./script";
import { SharedNow } from "./ShareDialog";
import { canSave } from "./sharing";
import * as st from "./state";
import type { Cap } from "../core/limit";
import { BoardCapRow, BoardLevelRow } from "./BoardLevel";
import { DrawFields, LayersFields, RELOAD_NOTE, ReloadSelect, TICK_NOTE, TickSelect } from "./LayerFields";
import { AmidaEditor } from "./AmidaPanel";
import { RouletteEditor } from "./RoulettePanel";
import { CalendarFields } from "./CalendarFields";
import { newCalendar } from "./calendar";
import { ClockFields } from "./ClockBar";
import { choosesTime, clockable, usesTime } from "./clock-links";
import { FACET_KINDS } from "./facet";
import { FacetFields } from "./FacetFields";
import { CrossFields, crossFromBuild } from "./CrossFields"; // クロス集計表の欄
import { crossOf, crossTitle, newCross } from "./cross";
import { MORE_NOTES, ObsMoreFields } from "./ObsMoreFields"; // 観測記録の分析のパネル
import { AoiInsert } from "../ui/aoi/AoiField"; // IN_AOI を入れるボタン
import { FixButton, ReferenceButton } from "../ui/reference/ReferenceButton"; // SQL の書き方

/** 押して絞り込みができる種類（自分の問いのとき）。 */
const PICKABLE = new Set<PanelKind>(["table", "list", "chart", "map", "map3d"]);
/** 空間の集計ができる種類（面ごとの数: 表・グラフ・地図の色分け）。 */
const SPATIAL = new Set<PanelKind>(["chart", "table", "map", "map3d"]);
/** 式（transform・style）を使う種類。 */
const SCRIPTED = new Set<PanelKind>(["number", "table", "chart", "map", "map3d"]);

function ColumnSelect({ value, columns, onChange, none, label }: { value: string; columns: string[]; onChange: (v: string) => void; none: string; label: string }) {
  const list = value && !columns.includes(value) ? [value, ...columns] : columns;
  return (
    <NativeSelect size="sm" value={value} aria-label={label} onChange={(e) => onChange(e.target.value)}>
      <NativeSelectOption value="">{none}</NativeSelectOption>
      {list.map((c) => <NativeSelectOption key={c} value={c}>{c}</NativeSelectOption>)}
    </NativeSelect>
  );
}

// ---- パネルの編集 ------------------------------------------------------------------------------------

const EMPTY_BUILD: BuildSpec = { group: "", time: "", measure: "count", of: "", split: "" };

/** 編集の窓の答え（列とグラフの系列のため）。 */
function answerOf(p: Panel | null): sql.Answer | null {
  return p ? st.results.peek()[p.id]?.answer ?? null : null;
}

export function PanelEditor() {
  const open = st.editorPanel.value;
  const [p, setP] = useState<Panel | null>(null);
  const [answer, setAnswer] = useState<sql.Answer | null>(null);
  const [trial, setTrial] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setP(open ? { ...open } : null);
    setTrial("");
    setAnswer(answerOf(open));
  }, [open]);
  // 隠し部品のルーレット・あみだくじは専用の窓
  if (open?.kind === "roulette") return <RouletteEditor key={open.id} open={open} />;
  if (open?.kind === "amida") return <AmidaEditor key={open.id} open={open} />;
  if (!open || !p) return null;
  const columns = answer?.columns ?? [];
  const set = (patch: Partial<Panel>) => setP({ ...p, ...patch });
  const dataNames = st.layout.value.data.map((d) => d.name);
  const isData = Boolean(p.data);
  /** 項目と値を選んで作れる種類（文字・条件は SQL か決め方から）。 */
  const buildable = p.kind !== "text" && p.kind !== "selector" && p.kind !== "cross" && !MIKAGE_VIEWS.has(p.kind);
  // 読み込み中に開いた窓にも、読めたところで列を出す（signal を読んで描き直す）
  const loaded = st.dataResults.value[p.data]?.state;
  const dcols = isData && loaded ? st.dataColumns(p.data) : [];
  const b = buildable ? p.build : null;
  const setBuild = (patch: Partial<BuildSpec>) => {
    const next = { ...(b ?? EMPTY_BUILD), ...patch };
    // まとめ方を変えたら、合う形に（日・時ごとは折れ線、月・年ごとは棒）
    const was = p.chart ?? { kind: "bar" as const, x: "", ys: [], color: "" };
    const keep = buildKinds(next).includes(was.kind) && !(b && was.kind === buildKinds(b)[0]);
    const chart = p.kind === "chart" && binOf(next) !== binOf(b) ? buildChart(next, keep ? was : { ...was, kind: buildKinds(next)[0] }) : p.chart;
    set({ build: next, chart });
  };
  const dkinds = isData ? st.dataKinds(p.data) : {};
  const minus = (isData || p.lang === "sql") && p.text.trim() && !b ? dateMinus(p.text, st.isDateFor(p.text)) : [];
  /** 項目の列を選ぶ（列の種類に合わないまとめ方は外す）。 */
  const setGroup = (group: string) => {
    const k = dkinds[group];
    setBuild({ group, ...(k === "date" ? { width: undefined } : k === "number" ? { time: "" } : k === "text" ? { time: "", width: undefined } : {}) });
  };
  /** 数の項目の幅（「幅ごと」を選んだとき。値の幅をおよそ 10 に分ける）。 */
  const autoWidth = (group: string) => { const r = st.dataRange(p.data, group); return r ? niceWidth(r[0], r[1]) : 1; };
  /** 反映する形（データから項目・値を選んだときは SQL・グラフ・数値の列をここで作る）。 */
  const finish = (): Panel => tidy(finishKind());
  const finishKind = (): Panel => {
    if (p.kind === "selector") {
      const s = p.selector ?? newSelector();
      const title = ({ taxonomy: "分類", satellite: "衛星", area: "地域", team: "チーム・人", event: "イベント" } as Record<string, string>)[s.mode] ?? s.column;
      return { ...p, build: null, pick: null, ...(isData ? { lang: "sql" as const, text: selectorSql(p.data, s, st.dataStore().columns(p.data)) } : {}), title: p.title.trim() ? p.title : title };
    }
    if (!isData) return { ...p, data: "", build: null };
    const base = { ...p, lang: "sql" as const, pick: null };
    if (p.kind === "cross") return builtPanel({ ...base, cross: crossOf(p.cross) });
    if (!b) return { ...base, build: null };
    return builtPanel({ ...base, build: b });
  };
  const tryRun = async () => {
    setBusy(true);
    setTrial("");
    try {
      const q = finish();
      const a = isData ? await st.tryHere(q.text) : await st.tryQuery(p.lang, p.text, st.wantsShapeFor(p.kind, p.text));
      setAnswer(a);
      setTrial(`${a.rows.length.toLocaleString("ja-JP")} 行・列 ${a.columns.join("、")}${st.spanNote(a)}`);
    } catch (e) {
      setTrial((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const chart = p.chart ?? { kind: "bar" as const, x: "", ys: [], color: "" };
  const pickOk = !p.pick || (p.pick.column && isParamName(p.pick.param));
  const close = () => { st.editorPanel.value = null; };
  /** 分けて並べる欄（合う形のときだけ）。 */
  const facetField = (list: string[], x: string) => (p.kind === "chart" && FACET_KINDS.has(chart.kind) && !b?.spatial && !b?.records
    ? <FacetFields value={p.facet} columns={list.filter((c) => c !== x && !/^SHAPE$/i.test(c))} pie={chart.kind === "pie"} onChange={(facet) => set({ facet })} /> : null);
  /** 今の結果で描くグラフの中身（系列・並び。結果がなければ null）。 */
  const modelNow = () => {
    const q = finish();
    if (!answer || !q.chart) return null;
    const spec = chartFromNote(q.chart, answer.columns) ?? autoSpec(answer.columns, answer.rows);
    return build(answer.columns, answer.rows, answer.rows.map((_r, i) => i), spec);
  };
  const seriesNow = () => { const m = modelNow(); return m ? seriesOf(m) : []; };
  // データから作るとき: 集計に合う形と、記録をそのまま渡す足した形（タイムライン・サンキーなど）
  const kinds = b ? CHART_KINDS.filter(([k]) => buildKinds(b).includes(k) || isMoreKind(k)) : CHART_KINDS;
  const records = p.kind === "chart" && Boolean(b?.records);
  const answerKinds = answer ? columnKinds(answer.columns, answer.rows) : [];
  const kindOfAnswer = (c: string) => answerKinds[columns.indexOf(c)];
  // 重ねる先: 格子のパネル（自分と、自分に重ねたパネルがあるときは除く）
  const all = st.layout.value.panels;
  const hosts = all.some((x) => x.stack === p.id) ? [] : all.filter((x) => x.id !== p.id && !x.dock && !x.stack);
  const runnable = p.kind !== "text" || Boolean(p.text.trim()) || isData;
  const cols = isData && b ? dcols : columns;
  // 色のルールの列: 今の答えの列（まだなら、データから作るときの答えの列の見当）
  const ruleCols = columns.length ? columns
    : isData && b ? (RECORDS.has(p.kind) || (p.kind === "table" && !b.group) ? dcols : [b.group, p.kind === "chart" ? b.split : "", measureName(b)].filter(Boolean)) : [];
  return (
    <Dialog open onOpenChange={(v) => { if (!v) close(); }}>
      <DialogContent className="max-h-[90vh] overflow-auto sm:max-w-2xl" aria-describedby={undefined}>
        <DialogHeader><DialogTitle>パネルの編集</DialogTitle></DialogHeader>
        <div className="flex flex-col gap-1">
          <FieldRow label="題">
            <Input className="h-8" value={p.title} aria-label="題" placeholder={isData && b ? buildTitle(p.kind, p.data, { ...b, facet: p.facet?.column }) : p.kind === "cross" && p.cross ? crossTitle(p.cross) : ""} onChange={(e) => set({ title: e.target.value })} />
          </FieldRow>
          <FieldRow label="種類">
            <NativeSelect size="sm" value={p.kind} aria-label="種類" onChange={(e) => {
              const kind = e.target.value as PanelKind;
              const [w, h] = DEFAULT_SIZE[kind];
              const toBuild = kind !== "text" && kind !== "selector" && kind !== "cross";
              set({
                kind, link: p.link === defaultLink(p.kind) ? defaultLink(kind) : p.link, number: kind === "number" ? p.number ?? { value: "", reference: "", unit: "" } : p.number,
                gauge: kind === "gauge" ? p.gauge ?? newGauge() : p.gauge, list: kind === "list" ? p.list ?? newList() : p.list,
                selector: kind === "selector" ? p.selector ?? newSelector() : p.selector, dock: kind === "selector" ? p.dock ?? "" : undefined,
                goal: kind === "goal" ? p.goal ?? newGoal() : p.goal,
                obs: OBS_KINDS.has(kind) ? p.obs ?? {} : p.obs,
                input: kind === "input" ? p.input ?? { part: INPUT_PARTS[0].id } : p.input,
                view: kind === "view" ? p.view ?? { part: VIEW_PARTS[0]?.id ?? "" } : p.view,
                calendar: kind === "calendar" ? p.calendar ?? newCalendar() : p.calendar,
                cross: kind === "cross" ? p.cross ?? crossFromBuild(p.build) : p.cross,
                build: toBuild && p.data ? p.build ?? (p.text.trim() && p.kind !== "cross" ? null : { ...EMPTY_BUILD }) : null,
                ...(p.text || p.body ? {} : { w, h }),
              });
            }}>
              {PANEL_KINDS.filter(([k]) => !HIDDEN_KINDS.has(k)).map(([k, label]) => <NativeSelectOption key={k} value={k}>{label}</NativeSelectOption>)}
            </NativeSelect>
          </FieldRow>
          <FieldRow label="元" note={p.kind === "text" ? "問いがあれば、本文の {列名} に 1 行目の値（{行数} は行の数）" : p.kind === "selector" ? "データから: 列の値を候補に、データを絞る" : dataNames.length ? "データから作ると、同じデータのパネルどうしが選択で連動" : "データ（連動の元）は上の「データ…」で追加"}>
            <NativeSelect size="sm" value={p.data} aria-label="元のデータ" onChange={(e) => {
              const data = e.target.value;
              set({
                data, build: data && buildable ? p.build ?? { ...EMPTY_BUILD } : null, text: data && !p.build ? "" : p.text, lang: data ? "sql" : p.lang,
                ...(p.kind === "selector" && !data && p.selector && !p.selector.param && !isTreeMode(p.selector.mode) ? { selector: { ...p.selector, param: "値" } } : {}),
                // 分類のツリー・衛星: 新しいデータの列で見当を付け直す
                ...(p.kind === "selector" && data && p.selector && isTreeMode(p.selector.mode) ? { selector: { ...treeSelector(p.selector.mode, st.dataColumns(data), { column: p.selector.column }, st.timeColumnOf(data)), look: p.selector.look, all: p.selector.all, ...(p.selector.group ? { group: p.selector.group } : {}) } } : {}),
              });
            }}>
              <NativeSelectOption value="">{p.kind === "text" ? "自分の問い（なしは文字だけ）" : p.kind === "selector" ? "自分の問い・決めた候補" : p.kind === "cross" ? "データを選択" : "自分の問い（SQL・SPARQL）"}</NativeSelectOption>
              {dataNames.map((n) => <NativeSelectOption key={n} value={n}>データ「{n}」</NativeSelectOption>)}
            </NativeSelect>
            {isData && buildable ? (
              <NativeSelect size="sm" value={b ? "build" : "sql"} aria-label="作り方" onChange={(e) => set(e.target.value === "build" ? { build: { ...EMPTY_BUILD } } : { build: null, text: b ? builtPanel(p).text : p.text })}>
                <NativeSelectOption value="build">項目と値を選ぶ</NativeSelectOption>
                <NativeSelectOption value="sql">SQL で書く</NativeSelectOption>
              </NativeSelect>
            ) : null}
            {isData ? <DataBadge d={st.layout.value.data.find((d) => d.name === p.data)} /> : null}
          </FieldRow>
          {p.kind === "input" ? <InputFields p={p} set={set} columns={dcols.length ? dcols : columns} /> : null}
          {p.kind === "view" ? <ViewFields p={p} set={set} columns={dcols.length ? dcols : columns} /> : null}
          {p.kind === "text" ? (
            <FieldRow label="本文" note="# 見出し・- 箇条書き・空行で段落">
              <Textarea rows={8} value={p.body} aria-label="本文" onChange={(e) => set({ body: e.target.value })} />
            </FieldRow>
          ) : null}
          {p.kind === "cross" ? <CrossFields p={p} set={set} columns={dcols} /> : isData && b ? (
            <>
              {!dcols.length ? <Notice tone="warn">データ「{p.data}」の読み込み待ち（読めると列を選択可能）</Notice> : null}
              {RECORDS.has(p.kind) && !(MAPS.has(p.kind) && b.spatial) ? (
                <FieldRow label="記録"><Note>{p.kind === "goal" ? "データの記録を日時の順に足して、目標・上限と比べる" : p.kind === "presence" ? "データの観測記録を個体 × 日・週・月の表に（期間の前の記録も消失・不在を決めるのに使う）" : p.kind === "card" ? "データの観測記録を個体・分類ごとのカードに（諸元・全長は MIKAGE の分類体系から）" : MORE_NOTES[p.kind] ? MORE_NOTES[p.kind] : `データの記録をそのまま${MAPS.has(p.kind) ? "地図に（位置の列は自動。細かな決め方は「SQL で書く」から）" : "1 件ずつ"}`}</Note></FieldRow>
              ) : null}
              {SPATIAL.has(p.kind) ? <SpatialFields p={p} b={b} setBuild={setBuild} /> : null}
              {(p.kind === "chart" && !records) || p.kind === "table" || (MAPS.has(p.kind) && b.spatial) ? (
                <FieldRow label="項目" note={b.spatial ? "面の名前の列（地名・関心地域の名前）ごとに数える" : p.kind === "table" ? "なしは記録の一覧" : "この列の値ごとに集計（日時は分〜年ごと、月（1〜12 月）・曜日などの取り出し。数は幅ごと）"}>
                  <ColumnSelect value={b.group} columns={dcols} none={p.kind === "table" && !b.spatial ? "なし（記録の一覧）" : "列を選択"} label="項目の列" onChange={setGroup} />
                  {b.spatial ? null : b.group && dkinds[b.group] === "number" && !b.time ? (
                    <>
                      <NativeSelect size="sm" value={b.width ? "width" : ""} aria-label="まとめ方" onChange={(e) => setBuild({ width: e.target.value === "width" ? autoWidth(b.group) : undefined })}>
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
                  ) : b.group && dkinds[b.group] === "text" && !b.time ? null : (
                    <NativeSelect size="sm" value={b.time} aria-label="まとめ方" onChange={(e) => setBuild({ time: e.target.value as TimeBin, width: undefined })}>
                      {TIME_BINS.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
                    </NativeSelect>
                  )}
                </FieldRow>
              ) : null}
              {(!RECORDS.has(p.kind) || (MAPS.has(p.kind) && b.spatial)) && (p.kind !== "table" || b.group) && !records ? (
                <FieldRow label="値" note={b.metric && !b.spatial ? (st.layout.value.metrics?.some((m) => m.shared && m.name === b.metric) ? "全ダッシュボードで同じ式（式は「共通の指標」の画面で変更）" : "名前を付けた式で集計（式は右上の「…」の「指標…」）") : b.spatial ? `値の列はデータ「${b.spatial.records}」の列` : undefined}>
                  <MeasureSelect data={p.data} metric={b.spatial ? undefined : b.metric} measure={b.measure} plain={Boolean(b.spatial)} label="集計"
                    onChange={(v) => setBuild(v.metric ? { metric: v.metric, measure: "count", of: "" } : { measure: v.measure, metric: undefined })} />
                  {b.measure !== "count" && !(b.metric && !b.spatial) ? <ColumnSelect value={b.of} columns={b.spatial ? st.dataColumns(b.spatial.records) : dcols} none="値の列を選択" label="値の列" onChange={(v) => setBuild({ of: v })} /> : null}
                </FieldRow>
              ) : null}
              {p.kind === "chart" ? (
                <FieldRow label="グラフ" note={records ? "記録をそのまま渡し、グラフが集計" : PART_BINS.has(b.time) ? "月（1〜12 月）・曜日・日・時は棒・折れ線・面・円" : b.time && buildKinds(b)[0] === "bar" ? "月・四半期・年ごとは棒・折れ線・面・円" : binOf(b) ? "幅ごとは棒・折れ線・面" : undefined}>
                  <NativeSelect size="sm" value={kinds.some(([k]) => k === chart.kind) ? chart.kind : kinds[0][0]} aria-label="グラフの形" onChange={(e) => {
                    const kind = e.target.value as ChartKind;
                    // 足した形は記録をそのまま（列はグラフの決め方）、集計の形に戻すと項目・値から
                    if (isMoreKind(kind)) set({ build: { ...b, records: true, time: "", width: undefined }, chart: switchNoteKind(chart, kind, dcols, (c) => dkinds[c]) });
                    else set({ build: { ...b, records: undefined }, chart: buildChart({ ...b, records: undefined }, { ...chart, kind }) });
                  }}>
                    {kinds.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
                  </NativeSelect>
                  {splits(chart.kind) && !records ? <ColumnSelect value={b.split} columns={dcols} none="色分けなし" label="色分け" onChange={(v) => setBuild({ split: v })} /> : null}
                  {records ? <MoreChartFields chart={chart} columns={dcols} kindOf={(c) => dkinds[c]} onChange={(c) => set({ chart: c })} /> : null}
                </FieldRow>
              ) : null}
              {facetField(dcols, b.group)}
            </>
          ) : p.kind === "selector" && isData ? null : (p.kind !== "text" || p.text.trim() || !isData) ? (
            <>
              <FieldRow label="問い" note={isData ? <>データの名前を表として使う（例: SELECT 種類, COUNT(*) AS 件数 FROM {p.data} GROUP BY 1）。選択の連動は、結果の列のうちデータと同じ名前の列で</> : p.kind === "selector" ? "候補を読む問い（決めた候補だけなら空）" : p.kind === "text" ? "なしは文字だけ" : "共通の条件は SQL の :名前（ダッシュボードの上に入力欄）"}>
                {!isData ? (
                  <NativeSelect size="sm" value={p.lang} aria-label="問いの言語" onChange={(e) => set({ lang: e.target.value as "sql" | "sparql" })}>
                    <NativeSelectOption value="sql">SQL</NativeSelectOption>
                    <NativeSelectOption value="sparql">SPARQL</NativeSelectOption>
                  </NativeSelect>
                ) : null}
                <Textarea rows={p.kind === "text" || p.kind === "selector" ? 3 : 6} className="font-mono text-xs" value={p.text} data-aoi-sql="panel" data-sql-field={p.lang === "sql" || isData ? "問い" : undefined} aria-label="問い" spellCheck={false} onChange={(e) => set({ text: e.target.value })} />
                {p.lang === "sql" || isData ? <AoiInsert sql={p.text} onSql={(text) => set({ text })} area={() => document.querySelector<HTMLTextAreaElement>("[data-aoi-sql=panel]")} /> : null}
                {p.lang === "sql" || isData ? <ReferenceButton area={() => document.querySelector<HTMLTextAreaElement>("[data-aoi-sql=panel]")} /> : null}
                {minus.length ? <DateMinusNotice found={minus} fixLabel="日数の差に直す" onFix={() => set({ text: fixDateMinus(p.text, minus) })} /> : null}
              </FieldRow>
              {p.kind === "chart" ? (
                <FieldRow label="グラフ" note="横軸なしは結果に合わせて自動">
                  <NativeSelect size="sm" value={chart.kind} aria-label="グラフの形" onChange={(e) => set({ chart: switchNoteKind(chart, e.target.value as ChartKind, columns, kindOfAnswer) })}>
                    {CHART_KINDS.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
                  </NativeSelect>
                  {isMoreKind(chart.kind) ? (
                    columns.length ? <MoreChartFields chart={chart} columns={columns} kindOf={kindOfAnswer} onChange={(c) => set({ chart: c })} /> : <Note>「試しに実行」で列を選択可能</Note>
                  ) : <>
                  <ColumnSelect value={chart.x} columns={columns} none="横軸: 自動" label="横軸" onChange={(v) => set({ chart: v ? { ...chart, x: v } : null })} />
                  {chart.kind !== "hist" ? <ColumnSelect value={chart.ys[0] ?? ""} columns={columns} none="値: 件数" label="値" onChange={(v) => set({ chart: { ...chart, ys: v ? [v] : [] } })} /> : null}
                  {splits(chart.kind) || chart.kind === "scatter" ? <ColumnSelect value={chart.color} columns={columns} none="色分けなし" label="色分け" onChange={(v) => set({ chart: { ...chart, color: v } })} /> : null}
                  </>}
                </FieldRow>
              ) : null}
              {columns.length || p.facet ? facetField(columns, chart.x) : null}
              {MAPS.has(p.kind) ? (
                <DrawFields map={p.map} title={p.title} answer={answer} tall={p.kind === "map3d"} onChange={(map) => set({ map })}
                  note="細かな決め方（大きさ・記号・時刻など）は「SQL で開いて編集」から地図の画面で（「パネルに反映」で戻す）" />
              ) : null}
              {PICKABLE.has(p.kind) && !isData ? (
                <FieldRow label="押して絞り込み" note="押した行のこの列の値を、共通の条件 :名前 に入れる（ほかのパネルがその :名前 で絞る）">
                  <ColumnSelect value={p.pick?.column ?? ""} columns={columns} none="なし" label="押す列" onChange={(v) => set({ pick: v ? { column: v, param: p.pick?.param ?? "" } : null })} />
                  {p.pick ? (
                    <span className="inline-flex items-center gap-1 text-xs">→ :
                      <Input className="h-7 w-32 text-xs" value={p.pick.param} aria-label="入れる :名前" aria-invalid={!pickOk} onChange={(e) => set({ pick: { ...p.pick!, param: e.target.value.trim() } })} />
                    </span>
                  ) : null}
                </FieldRow>
              ) : null}
            </>
          ) : null}
          {p.kind === "number" ? <NumberFields p={p} set={set} columns={columns} built={Boolean(isData && b)} /> : null}
          {p.kind === "gauge" ? <GaugeFields p={p} set={set} columns={columns} built={Boolean(isData && b)} /> : null}
          {p.kind === "list" ? <ListFields p={p} set={set} columns={cols} /> : null}
          {p.kind === "selector" ? <SelectorFields p={p} set={set} columns={isData ? dcols : columns} /> : null}
          {MAPS.has(p.kind) ? <MapOptsFields p={p} set={set} /> : null}
          {MAPS.has(p.kind) ? <LayersFields p={p} set={set} /> : null}
          {p.kind === "calendar" ? <CalendarFields p={p} set={set} columns={cols} rows={(answer?.rows ?? []) as unknown[][]} /> : null}
          {p.kind === "calendar" ? <LayersFields p={p} set={set} /> : null}
          {p.kind === "goal" ? <GoalFields p={p} set={set} columns={isData && b ? dcols : columns} /> : null}
          {OBS_KINDS.has(p.kind) ? <ObsFields p={p} set={set} columns={isData ? dcols : columns} /> : null}
          {OBS_KINDS.has(p.kind) ? <ObsMoreFields p={p} set={set} /> : null}
          {isData && COMPARED.has(p.kind) ? <CompareField p={p} set={set} /> : null}
          {isData && b && (p.kind === "chart" || p.kind === "table") && !b.spatial && !records ? <DrillFields p={p} set={set} b={b} columns={dcols} /> : null}
          {p.kind === "chart" || p.kind === "table" ? <ThroughFields p={p} set={set} columns={columns.length ? columns : ruleCols} /> : null}
          {RULED.has(p.kind) ? <RulesFields p={p} set={set} columns={ruleCols} /> : null}
          {runnable && p.kind !== "selector" ? (
            <FieldRow label="">
              <Button variant="outline" size="xs" disabled={busy || (!isData && !p.text.trim())} onClick={() => void tryRun()}>試しに実行</Button>
              {trial ? <Note className="w-full">{trial}{p.lang === "sql" || isData ? <FixButton error={trial} /> : null}</Note> : null}
            </FieldRow>
          ) : null}
          {p.kind === "chart" ? (
            <FieldRow label="見た目">
              <div className="flex w-full max-w-md flex-col gap-2">
                <ChartOptsFields kind={chart.kind} value={chart.opts} series={seriesNow().map((x) => x.name)} ordered={(() => { const m = modelNow(); return Boolean(m && barVertical(m, undefined)); })()} onChange={(opts) => set({ chart: { ...chart, opts } })} />
                <ChartLookFields value={chart} series={seriesNow()} onChange={(v) => set({ chart: { ...chart, colors: v.colors, legend: v.legend } })} />
              </div>
            </FieldRow>
          ) : null}
          {tickable(p) ? (
            <FieldRow label="更新の間隔" note={TICK_NOTE}>
              <TickSelect value={p.tick} onChange={(tick) => set({ tick })} />
            </FieldRow>
          ) : null}
          <ClockFields p={p} set={set} />
          {isData && !(p.kind === "selector" && isAoiSelector(p.selector)) ? (
            <FieldRow label="ほかの選択で" note={p.kind === "selector" ? "ほかの条件・選択で候補を絞る（絞り込む）か、すべて出す（連動しない）" : "同じデータ（つないだデータも）のほかのパネルで選んだとき。地図は「強調する」が既定"}>
              <NativeSelect size="sm" value={p.link} aria-label="ほかの選択で" onChange={(e) => set({ link: e.target.value as LinkMode })}>
                {LINK_MODES.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
              </NativeSelect>
            </FieldRow>
          ) : null}
          <FieldRow label="説明" note="題の横の ⓘ で出す（データの出どころ・見方など）">
            <Textarea rows={2} value={p.note ?? ""} aria-label="説明" onChange={(e) => set({ note: e.target.value })} />
          </FieldRow>
          {EMPTY_KINDS.has(p.kind) ? (
            <FieldRow label="行がないとき">
              <Input className="h-8" value={p.empty ?? ""} aria-label="行がないときの文字" placeholder="データなし" onChange={(e) => set({ empty: e.target.value })} />
            </FieldRow>
          ) : null}
          {p.kind !== "selector" && hosts.length ? (
            <FieldRow label="重ねる" note="ほかのパネルと同じ場所にタブで重ねる（押して切り替え）">
              <NativeSelect size="sm" value={p.stack ?? ""} aria-label="重ねる先" onChange={(e) => set({ stack: e.target.value || undefined })}>
                <NativeSelectOption value="">重ねない</NativeSelectOption>
                {hosts.map((h) => <NativeSelectOption key={h.id} value={h.id}>「{h.title || KIND_LABEL[h.kind]}」のタブに</NativeSelectOption>)}
              </NativeSelect>
            </FieldRow>
          ) : null}
          {SCRIPTED.has(p.kind) ? (
            <FieldRow label="式" note={<>JavaScript。transform(rows) で値の変更{isData ? "（データのパネルでは不使用）" : ""}、style(x) で色・文字。道具: num(v, 桁)・date(v, "YYYY-MM-DD")・scale(v, 最小, 最大, [色…])・palette(i)。外への通信・このページへの操作は不可、{SCRIPT_MS / 1000} 秒で打ち切り</>}>
              <Button variant="outline" size="xs" onClick={() => set({ script: p.script.trim() ? p.script : SCRIPT_EXAMPLES[p.kind] ?? "" })} disabled={Boolean(p.script.trim())}>手本を入れる</Button>
              <Textarea rows={7} className="font-mono text-xs" value={p.script} aria-label="式" spellCheck={false} placeholder="// 式なし" onChange={(e) => set({ script: e.target.value })} />
            </FieldRow>
          ) : null}
          {!pickOk ? <Notice tone="warn">:名前 は文字で始まり、文字・数字・_ のみ</Notice> : null}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={close}>やめる</Button>
          <Button id="panelApply" disabled={!pickOk || !selectorOk(p) || !throughOk(p)} onClick={() => { st.putPanel(finish()); close(); }}>反映</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** 空の説明・行がないときの文字・重ねる先を落とす（条件のパネルは重ねない）。 */
function tidy(p: Panel): Panel {
  const { note, empty, stack, rules, goal, drill, through, compare, tick, clock, clockFrom, layers, obs, calendar, cross, facet, ...rest } = p;
  // 問いのないレイヤーは落とす
  const usedLayers = (layers ?? []).filter((l) => l.data || l.text.trim());
  const kept = (rules ?? []).filter((r) => r.column && (r.color || r.background));
  const levels = (drill?.levels ?? []).filter((l) => l.column);
  const grouped = p.kind === "chart" || p.kind === "table";
  return {
    ...rest,
    ...(p.kind === "goal" ? { goal: goal ?? newGoal() } : {}),
    ...(OBS_KINDS.has(p.kind) ? { obs: obs ?? {} } : {}),
    ...(levels.length && grouped && p.data && p.build && !p.build.spatial ? { drill: { levels } } : {}),
    ...(through && grouped ? { through } : {}),
    ...(compare && COMPARED.has(p.kind) && p.data ? { compare } : {}),
    ...(note?.trim() ? { note } : {}),
    ...(empty?.trim() && EMPTY_KINDS.has(p.kind) ? { empty } : {}),
    ...(stack && p.kind !== "selector" ? { stack } : {}),
    ...(kept.length && RULED.has(p.kind) ? { rules: kept } : {}),
    ...(tick && tickable(p) ? { tick } : {}),
    ...(clock !== undefined && clockable(p) ? { clock } : {}),
    ...(clockFrom && choosesTime(p) ? { clockFrom } : {}),
    ...(usedLayers.length && LAYERED.has(p.kind) ? { layers: usedLayers.map((l) => (l.lang === "sparql" && !l.data ? { ...l, tick: undefined } : l)) } : {}),
    ...(p.kind === "calendar" ? { calendar: calendar ?? newCalendar() } : {}),
    ...(p.kind === "cross" ? { cross: cross ?? newCross() } : {}),
    ...(facet && p.kind === "chart" && (!p.chart || FACET_KINDS.has(p.chart.kind)) && !p.build?.spatial && !p.build?.records ? { facet } : {}),
  };
}

/** 更新の間隔を決められるパネル（問いのあるもの。自分の SPARQL の問いは除く）。 */
const tickable = (p: Panel) => p.kind !== "text" && p.kind !== "selector" && !(!p.data && p.lang === "sparql");

// ---- ダッシュボードの設定 --------------------------------------------------------------------------------

export function SettingsDialog() {
  const open = st.settingsOpen.value;
  const it = st.item.value;
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [shared, setShared] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [height, setHeight] = useState<HeightMode>("fit");
  const [theme, setTheme] = useState<Theme>("");
  const [splash, setSplash] = useState("");
  const [period, setPeriod] = useState("");
  const [timebar, setTimebar] = useState<TimebarSpec | null>(null);
  const [clockBar, setClockBar] = useState(false);
  const [use, setUse] = useState<DashUse>("");
  const [sky, setSky] = useState<SkyStep[] | undefined>();
  const [skyOpen, setSkyOpen] = useState(false);
  const [level, setLevel] = useState("");
  const [cap, setCap] = useState<Cap | undefined>();
  useEffect(() => {
    if (!open || !it) return;
    setSky(st.layout.peek().sky);
    setLevel(st.layout.peek().level ?? "");
    setCap(st.layout.peek().cap);
    setPeriod(st.layout.peek().period ?? "");
    setUse(st.layout.peek().use ?? "");
    setTimebar(st.layout.peek().timebar ?? null);
    setClockBar(Boolean(st.layout.peek().clockBar));
    setTitle(it.title);
    setDescription(it.description);
    setShared(it.shared);
    setRefresh(st.layout.peek().refresh);
    setHeight(st.layout.peek().height);
    setTheme(st.layout.peek().theme ?? "");
    setSplash(st.layout.peek().splash ?? "");
    // 開いたときだけ（窓から共有の相手を変えても、打っている途中の題などを残す）
  }, [open, it?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!open || !it) return null;
  const close = () => { st.settingsOpen.value = false; };
  return (
    <Dialog open onOpenChange={(v) => { if (!v) close(); }}>
      <DialogContent className="max-h-[90vh] overflow-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>ダッシュボードの設定</DialogTitle>
          <DialogDescription>保存すると表（TBL_DASHBOARD）に反映。共通の条件の今の値が、開いたときの値に</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-1">
          <FieldRow label="題"><Input className="h-8" value={title} aria-label="ダッシュボードの題" onChange={(e) => setTitle(e.target.value)} /></FieldRow>
          <FieldRow label="説明"><Textarea rows={3} value={description} aria-label="説明" onChange={(e) => setDescription(e.target.value)} /></FieldRow>
          <FieldRow label="見せる相手">
            {it.id ? <SharedNow /> : <Check checked={shared} onChange={setShared}>全員の一覧に表示（外すと自分のみ。リンクを知っていれば開く）</Check>}
          </FieldRow>
          <BoardLevelRow value={level} onChange={setLevel} />
          <BoardCapRow value={cap} onChange={setCap} />
          <FieldRow label="自動更新">
            <NativeSelect size="sm" value={String(refresh)} aria-label="自動更新の既定" onChange={(e) => setRefresh(Number(e.target.value))}>
              {REFRESH_MINUTES.map((m) => <NativeSelectOption key={m} value={String(m)}>{m ? `${m} 分ごと` : "なし"}</NativeSelectOption>)}
            </NativeSelect>
          </FieldRow>
          <FieldRow label="使い方" note={use === "wall" ? "大画面で全体の状況を見る。入力の部品は表示だけ（書き込みのボタンなし）" : "手元で分析・作業の補助に。入力の部品（MIKAGE から開いたとき）で書き込み可"}>
            <NativeSelect size="sm" value={use} aria-label="使い方" onChange={(e) => setUse(e.target.value as DashUse)}>
              {DASH_USES.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
            </NativeSelect>
          </FieldRow>
          <FieldRow label="高さ" note={height === "fit" ? "段の高さを画面に合わせて伸び縮み（壁の画面・全画面向き）" : "段の高さは決まったまま、下へいくらでも伸ばせる（編集中は端へ運ぶと自動でスクロール）"}>
            <NativeSelect size="sm" value={height} aria-label="高さ" onChange={(e) => setHeight(e.target.value as HeightMode)}>
              {HEIGHT_MODES.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
            </NativeSelect>
          </FieldRow>
          <FieldRow label="明るさ" note="壁の画面・暗い部屋では「暗い」（このダッシュボードを出している間だけ）">
            <NativeSelect size="sm" value={theme} aria-label="明るさ" onChange={(e) => setTheme(e.target.value as Theme)}>
              {THEMES.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
            </NativeSelect>
          </FieldRow>
          <FieldRow label="期間の切り替え" note="上の欄に「すべて・今日・7 日・30 日・90 日・今月・今年・期間を指定」。データのパネルを、データごとの日時の列（「データ…」で変更可能）で絞る">
            <NativeSelect size="sm" value={period} aria-label="期間の切り替え" onChange={(e) => setPeriod(e.target.value)}>
              {PERIOD_STARTS.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
            </NativeSelect>
          </FieldRow>
          <FieldRow label="ページの時刻" note="今に追従・選んだ時刻・再生（早送り）。連動したパネル（雲量マップ・衛星パス・衛星の位置など。パネルごとに付け外し）が、この時刻で動く。出さなくても連動はそのまま">
            <Check checked={clockBar} onChange={setClockBar}>上に時刻の欄を出す</Check>
          </FieldRow>
          <FieldRow label="期間の再生" note="上に時刻の帯と ▶。1 日（1 週・1 か月）ずつ期間を進めて、データのパネル（地図・グラフ・数値）を一緒に動かす">
            <NativeSelect size="sm" value={timebar?.step ?? ""} aria-label="期間の再生" onChange={(e) => setTimebar(e.target.value ? { ...(timebar ?? newTimebar()), step: e.target.value as TimebarSpec["step"] } : null)}>
              <NativeSelectOption value="">出さない</NativeSelectOption>
              {TIME_STEPS.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
            </NativeSelect>
            {timebar ? (
              <>
                <NativeSelect size="sm" value={String(timebar.ms)} aria-label="再生の速さ" onChange={(e) => setTimebar({ ...timebar, ms: Number(e.target.value) })}>
                  {SPEEDS.map(([k, l]) => <NativeSelectOption key={k} value={String(k)}>{l}</NativeSelectOption>)}
                </NativeSelect>
                <Check checked={timebar.cumulative} onChange={(v) => setTimebar({ ...timebar, cumulative: v })}>はじめからの累計</Check>
              </>
            ) : null}
          </FieldRow>
          <FieldRow label="天気アイコン" note="SQL の CLOUD_ICON(雲量) が返す文字と絵。雲量は CLOUD_COVER(経度, 緯度, 日時) か CLOUD_COVER(形状, 日時)（日付だけなら日中の平均）">
            <SkySummary steps={skyOr(sky)} />
            <Button id="dashSky" variant="outline" size="xs" onClick={() => setSkyOpen(true)}>変更…</Button>
          </FieldRow>
          <FieldRow label="開いたときの案内" note="開くたびに最初に出す文（見方・データの説明など。空なら出さない）">
            <Textarea rows={3} value={splash} aria-label="開いたときの案内" onChange={(e) => setSplash(e.target.value)} />
          </FieldRow>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={close}>やめる</Button>
          <Button onClick={() => {
            st.setItemProps({ title: title.trim() || it.title, description: description.trim(), ...(it.id ? {} : { shared }) });
            const l = st.layout.peek();
            if (refresh !== l.refresh || height !== l.height || theme !== (l.theme ?? "") || splash !== (l.splash ?? "") || period !== (l.period ?? "") || use !== (l.use ?? "") || level !== (l.level ?? "")) {
              st.setLayoutProps({ refresh, height, theme, splash, period: period || undefined, use: use || undefined, level: level || undefined });
            }
            if (JSON.stringify(timebar ?? null) !== JSON.stringify(st.layout.peek().timebar ?? null)) st.setAdvanced({ timebar: timebar ?? undefined });
            if (clockBar !== Boolean(st.layout.peek().clockBar)) st.setClockBar(clockBar);
            if (JSON.stringify(cap) !== JSON.stringify(st.layout.peek().cap)) st.setLayoutProps({ cap });
            if (JSON.stringify(sky) !== JSON.stringify(st.layout.peek().sky)) st.setSky(sky);
            close();
          }}>反映</Button>
        </DialogFooter>
        {skyOpen ? <SkyDialog value={skyOr(sky)} onApply={setSky} onClose={() => setSkyOpen(false)} /> : null}
      </DialogContent>
    </Dialog>
  );
}

// ---- データ ------------------------------------------------------------------------------------------

interface DraftData extends DataDef {
  /** 開いたときの名前（名前を変えたら付け替える）。"" は新しいデータ。 */
  orig: string;
  /** 試しに実行した結果（列・行の数・列の種類）か誤り。 */
  trial?: { columns: string[]; rows: number; note: string; kinds: Record<string, ColumnKind> } | { error: string };
}

/** 計算する列 1 行（名前・種類・元の列・単位）。cols は元の列、dates はそのうちの日時の列。 */
function CalcRow({ c, cols, dates, bad, onChange, onRemove }: {
  c: CalcColumn; cols: string[]; dates: string[]; bad: string; onChange: (c: CalcColumn) => void; onRemove: () => void;
}) {
  // 名前を変えていなければ、元の列・単位に合わせて名前も変える
  const put = (patch: Partial<CalcColumn>) => {
    const next = { ...c, ...patch };
    onChange(c.name === calcName(c) ? { ...next, name: calcName(next) } : next);
  };
  const pick = (value: string, label: string, onPick: (v: string) => void, list = dates) => (
    <NativeSelect size="sm" value={value} aria-label={label} aria-invalid={!value} onChange={(e) => onPick(e.target.value)}>
      <NativeSelectOption value="">{label}</NativeSelectOption>
      {(value && !list.includes(value) ? [value, ...list] : list).map((x) => <NativeSelectOption key={x} value={x}>{x}</NativeSelectOption>)}
    </NativeSelect>
  );
  return (
    <div className="calcRow flex flex-wrap items-center gap-1.5 text-xs">
      <Input className="h-7 w-52 text-xs" value={c.name} aria-label="計算する列の名前" aria-invalid={Boolean(bad)} onChange={(e) => onChange({ ...c, name: e.target.value })} />
      <span>＝</span>
      <NativeSelect size="sm" value={c.kind} aria-label="計算の種類" onChange={(e) => put({ kind: e.target.value as CalcKind, to: "", by: "" })}>
        {CALC_KINDS.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
      </NativeSelect>
      {c.kind === "diff" ? (
        <>{pick(c.from, "始めの日時", (v) => put({ from: v }))}<span>から</span>{pick(c.to, "終わりの日時", (v) => put({ to: v }))}<span>まで</span></>
      ) : (
        <>
          {pick(c.from, "日時の列", (v) => put({ from: v }))}
          <NativeSelect size="sm" value={c.by} aria-label="ごとに分ける列" onChange={(e) => put({ by: e.target.value })}>
            <NativeSelectOption value="">すべてで 1 つの並び</NativeSelectOption>
            {cols.filter((x) => !/^SHAPE$/i.test(x)).map((x) => <NativeSelectOption key={x} value={x}>{x}ごと</NativeSelectOption>)}
          </NativeSelect>
        </>
      )}
      <span>・単位</span>
      <NativeSelect size="sm" value={c.unit} aria-label="単位" onChange={(e) => put({ unit: e.target.value as CalcUnit })}>
        {CALC_UNITS.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
      </NativeSelect>
      <Button variant="ghost" size="icon-xs" aria-label="この計算する列を削除" onClick={onRemove}><XIcon /></Button>
      {bad ? <span className="text-destructive">{bad}</span> : null}
    </div>
  );
}

/** 自動でつなぐ組の説明（ボタンのポインターの説明）。 */
const AUTO_LINK_NOTE = "MIKAGE の表どうしを決まった列で: 観測記録 ID・撮像依頼 ID・画像 ID・イベント・建物・分類 ID（分類体系と）・個体・地域の管理番号、衛星カタログの衛星名と、ほかの表の衛星名（撮像依頼は衛星の並び、画像はセンサー）。まとまりごとに 1 本だけ（輪にしない）。画像と撮像依頼は依頼の履歴の画像 ID でたどる";

export function DataDialog() {
  const open = st.dataOpen.value;
  const [defs, setDefs] = useState<DraftData[]>([]);
  const [links, setLinks] = useState<DataLink[]>([]);
  const [busy, setBusy] = useState("");
  const [autoNote, setAutoNote] = useState("");
  useEffect(() => {
    if (!open) return;
    setDefs(st.layout.peek().data.map((d) => ({ ...d, orig: d.name })));
    setLinks(st.layout.peek().links.map((l) => ({ ...l })));
    setAutoNote("");
  }, [open]);
  if (!open) return null;
  const close = () => { st.dataOpen.value = false; };
  // 読んだ列（計算する列は除く）と、その種類
  const colsOf = (d: DraftData) => {
    const own = new Set((d.calc ?? []).map((c) => c.name));
    return (d.trial && "columns" in d.trial ? d.trial.columns : st.dataColumns(d.orig || d.name)).filter((c) => !own.has(c));
  };
  const kindsFor = (d: DraftData): Record<string, ColumnKind> => (d.trial && "kinds" in d.trial ? d.trial.kinds : st.dataKinds(d.orig || d.name));
  const calcBad = (d: DraftData) => (d.calc ?? []).map((c, j) => {
    if (!c.name.trim()) return "名前を入力";
    if (colsOf(d).some((x) => x.toLowerCase() === c.name.trim().toLowerCase()) || (d.calc ?? []).findIndex((x) => x.name.trim().toLowerCase() === c.name.trim().toLowerCase()) !== j) return "同じ名前の列あり";
    if (!c.from || (c.kind === "diff" && !c.to)) return "日時の列を選択";
    return "";
  });
  const set = (i: number, patch: Partial<DraftData>) => setDefs(defs.map((d, k) => (k === i ? { ...d, ...patch } : d)));
  const names = defs.map((d) => d.name);
  const left = defs.length < MAX_DATA ? sharedDataLeft(defs) : [];
  const bad = defs.map((d, i) => (!isDataName(d.name) ? "名前は文字で始まり、文字・数字・_ のみ（__ で始まる名前は不可）" : names.indexOf(d.name) !== i ? "同じ名前のデータあり" : ""));
  const tryRun = async (i: number) => {
    const d = defs[i];
    setBusy(d.name);
    try {
      const a = await st.tryQuery(d.lang, d.text, st.wantsShapeFor("data", d.text));
      const key = d.key || guessKey(a.columns, a.rows);
      const kinds = kindsOf(a.columns, a.rows);
      setDefs((now) => now.map((x, k) => (k === i ? { ...x, key, trial: { columns: a.columns, rows: a.rows.length, note: st.spanNote(a), kinds: Object.fromEntries(a.columns.map((c, j) => [c, kinds[j]])) } } : x)));
    } catch (e) {
      setDefs((now) => now.map((x, k) => (k === i ? { ...x, trial: { error: (e as Error).message } } : x)));
    } finally {
      setBusy("");
    }
  };
  const add = () => {
    let n = defs.length + 1;
    while (names.includes(`データ${n}`)) n++;
    setDefs([...defs, { name: `データ${n}`, lang: "sql", text: "", key: "", orig: "" }]);
  };
  const linkOk = (l: DataLink) => names.includes(l.from) && names.includes(l.to) && l.from !== l.to && l.fromColumn && l.toColumn;
  const ok = bad.every((b) => !b) && links.every(linkOk) && defs.every((d) => calcBad(d).every((x) => !x));
  const apply = () => {
    const renames: Record<string, string> = {};
    for (const d of defs) if (d.orig && d.orig !== d.name) renames[d.orig] = d.name;
    const fixed = links.map((l) => ({ ...l }));
    st.setDataDefs(defs.map(({ name, lang, text, key, time, calc, reload, clock, shared }) => ({ name, lang, text, key, ...(time ? { time } : {}), ...(shared ? { shared } : {}), ...(reload && lang === "sql" ? { reload } : {}), ...(clock && lang === "sql" ? { clock } : {}),
      ...(calc?.length ? { calc: calc.map((c) => ({ ...c, name: c.name.trim() })) } : {}) })), fixed, renames);
    close();
  };
  const column = (data: string, value: string, onChange: (v: string) => void, label: string) => {
    const d = defs.find((x) => x.name === data);
    return <ColumnSelect value={value} columns={d ? colsOf(d) : []} none="列を選択" label={label} onChange={onChange} />;
  };
  return (
    <Dialog open onOpenChange={(v) => { if (!v) close(); }}>
      <DialogContent className="max-h-[90vh] overflow-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>データ</DialogTitle>
          <DialogDescription>
            連動の元。記録 1 件が 1 行の問い（例: 観測記録の種類・活動・撮像日時・位置・ID）。開いたとき・更新のときに読み、ページの中の表（データの名前）に入れる。
            同じデータから作ったパネルどうしは、選ぶと連動（ブラウザには残さない）
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          {defs.map((d, i) => {
            const cols = colsOf(d);
            const loaded = st.dataResults.value[d.orig];
            return (
              <section key={i} className="dataDef flex flex-col gap-1 rounded-md border p-2.5" aria-label={`データ「${d.name}」`}>
                <FieldRow label="名前" note="SQL では表の名前として使う">
                  <Input className="h-8 w-48" value={d.name} aria-label="データの名前" aria-invalid={Boolean(bad[i])} onChange={(e) => set(i, { name: e.target.value.trim() })} />
                  <DataBadge d={d} />
                  <span className="flex-1" />
                  <Button variant="ghost" size="xs" className="text-destructive" onClick={() => {
                    setDefs(defs.filter((_x, k) => k !== i));
                    setLinks(links.filter((l) => l.from !== d.name && l.to !== d.name));
                  }}>削除</Button>
                </FieldRow>
                {bad[i] ? <Notice tone="warn">{bad[i]}</Notice> : null}
                <FieldRow label="問い">
                  <NativeSelect size="sm" value={d.lang} disabled={Boolean(d.shared)} aria-label="データの問いの言語" onChange={(e) => set(i, { lang: e.target.value as "sql" | "sparql", trial: undefined })}>
                    <NativeSelectOption value="sql">SQL</NativeSelectOption>
                    <NativeSelectOption value="sparql">SPARQL</NativeSelectOption>
                  </NativeSelect>
                  <Button variant="outline" size="xs" disabled={!d.text.trim() || Boolean(busy)} onClick={() => void tryRun(i)}>試しに実行</Button>
                  <Textarea rows={4} className="font-mono text-xs" value={d.text} readOnly={Boolean(d.shared)} data-aoi-sql={`data-${i}`} data-sql-field={d.lang === "sql" && !d.shared ? `データ「${d.name}」の問い` : undefined} aria-label="データの問い" spellCheck={false} onChange={(e) => set(i, { text: e.target.value, trial: undefined })} />
                  {d.lang === "sql" && !d.shared ? <AoiInsert sql={d.text} onSql={(text) => set(i, { text, trial: undefined })} area={() => document.querySelector<HTMLTextAreaElement>(`[data-aoi-sql=data-${i}]`)} /> : null}
                  {d.lang === "sql" && !d.shared ? <ReferenceButton area={() => document.querySelector<HTMLTextAreaElement>(`[data-aoi-sql=data-${i}]`)} /> : null}
                  {(() => {
                    const minus = d.lang === "sql" && !d.shared ? dateMinus(d.text, sql.isDateIn(d.text)) : [];
                    return minus.length ? <DateMinusNotice found={minus} fixLabel="日数の差に直す" onFix={() => set(i, { text: fixDateMinus(d.text, minus), trial: undefined })} /> : null;
                  })()}
                  {d.trial ? <Note className="w-full">{"error" in d.trial ? <>{d.trial.error}{d.lang === "sql" ? <FixButton error={d.trial.error} /> : null}</> : `${d.trial.rows.toLocaleString("ja-JP")} 行・列 ${d.trial.columns.join("、")}${d.trial.note}`}</Note>
                    : loaded?.state === "done" ? <Note className="w-full">読み込み済み {loaded.rows?.toLocaleString("ja-JP")} 行</Note> : null}
                </FieldRow>
                {d.lang === "sql" ? (
                  <FieldRow label="読み直す間隔" note={RELOAD_NOTE}>
                    <ReloadSelect value={d.reload} onChange={(reload) => set(i, { reload })} />
                  </FieldRow>
                ) : null}
                {d.lang === "sql" && (usesTime(d.text) || d.clock) ? (
                  <FieldRow label="NOW() の時刻" note="ページの時刻にすると、時刻を動かしたときに、その時刻で読み直す（衛星の位置・雲量の「今」も）">
                    <NativeSelect size="sm" value={d.clock ? "page" : ""} aria-label="NOW() の時刻" onChange={(e) => set(i, { clock: e.target.value ? true : undefined })}>
                      <NativeSelectOption value="">実際の時刻</NativeSelectOption>
                      <NativeSelectOption value="page">ページの時刻</NativeSelectOption>
                    </NativeSelect>
                  </FieldRow>
                ) : null}
                {d.shared ? null : <FieldRow label="ID の列" note="地図・表で選んだ記録をこの列の値で見分ける（なしは結果の列で）">
                  <ColumnSelect value={d.key} columns={cols} none="なし" label="ID の列" onChange={(v) => set(i, { key: v })} />
                </FieldRow>}
                {st.layout.value.period && !d.shared ? (
                  <FieldRow label="期間の列" note="上の期間の切り替えで絞る日時の列">
                    <NativeSelect size="sm" value={d.time ?? ""} aria-label="期間の列" onChange={(e) => set(i, { time: e.target.value || undefined })}>
                      <NativeSelectOption value="">自動{st.dataStore().timeColumn(d.orig || d.name) ? `（${st.dataStore().timeColumn(d.orig || d.name)}）` : ""}</NativeSelectOption>
                      <NativeSelectOption value="-">期間で絞らない</NativeSelectOption>
                      {(d.time && d.time !== "-" && !cols.includes(d.time) ? [d.time, ...cols] : cols).filter((c) => !/^SHAPE$/i.test(c)).map((c) => <NativeSelectOption key={c} value={c}>{c}</NativeSelectOption>)}
                    </NativeSelect>
                  </FieldRow>
                ) : null}
                <FieldRow label="計算する列" note="日時の差・前の記録からの間隔を数の列として足す（項目・値・条件・色のルールで使用可能）">
                  <div className="flex w-full flex-col gap-1">
                    {(d.calc ?? []).map((c, j) => {
                      const kinds = kindsFor(d);
                      const dates = cols.filter((x) => kinds[x] === "date" || !(x in kinds));
                      return <CalcRow key={j} c={c} cols={cols} dates={dates} bad={calcBad(d)[j]}
                        onChange={(x) => set(i, { calc: (d.calc ?? []).map((y, k) => (k === j ? x : y)) })}
                        onRemove={() => set(i, { calc: (d.calc ?? []).filter((_y, k) => k !== j) })} />;
                    })}
                    <div>
                      <Button variant="outline" size="xs" disabled={!cols.length || (d.calc?.length ?? 0) >= MAX_CALC} onClick={() => {
                        const kinds = kindsFor(d);
                        const dates = cols.filter((x) => kinds[x] === "date");
                        const c = { kind: "diff" as const, from: dates[0] ?? "", to: dates[1] ?? "", by: "", unit: "day" as const };
                        set(i, { calc: [...(d.calc ?? []), { ...c, name: calcName(c) }] });
                      }}><PlusIcon />計算する列を追加</Button>
                      {!cols.length ? <Note className="inline pl-2">列が読めると追加可能（「試しに実行」）</Note> : null}
                    </div>
                  </div>
                </FieldRow>
              </section>
            );
          })}
          <div className="flex flex-wrap gap-1.5">
            <Button variant="outline" size="sm" onClick={add}><PlusIcon />データを追加</Button>
            {left.length ? (
              <NativeSelect size="sm" className="h-8" value="" aria-label="共通のデータを追加" onChange={(e) => {
                const x = left.find((y) => y.id === e.target.value);
                if (x) setDefs([...defs, { ...x.def, name: freeName(x.def.name, defs), orig: "" }]);
              }}>
                <NativeSelectOption value="">＋ 共通のデータを追加</NativeSelectOption>
                {left.map((x) => <NativeSelectOption key={x.id} value={x.id}>{x.def.name}</NativeSelectOption>)}
              </NativeSelect>
            ) : null}
          </div>
          <section className="flex flex-col gap-1.5 rounded-md border p-2.5" aria-label="つなぐ列">
            <h3 className="text-sm font-semibold">つなぐ列</h3>
            <Note>別のデータどうしを属性か位置で結ぶ（例: 観測記録の IMAGE_ID ＝ 画像の IMAGE_ID、観測記録の SHAPE と位置が重なる 地域の SHAPE）。片方で選ぶと、もう片方も結びつく記録に絞り込み（位置は形状の列どうし。多いと重い）。分類体系とは CLASS_ID か PATH で結ぶと、選んだ分類とその下の分類の記録に絞り込み（CLASS_ID が空の記録は KIND で）。撮像依頼の衛星（SATELLITES）のように値がいくつも入る列は、どれか 1 つが合えば。衛星名どうしは別名も同じ衛星。MIKAGE の表のデータを足すと、決まった組で自動でつなぐ</Note>
            {links.map((l, i) => {
              const setL = (patch: Partial<DataLink>) => setLinks(links.map((x, k) => (k === i ? { ...x, ...patch } : x)));
              return (
                <div key={i} className="dataLink flex flex-wrap items-center gap-1.5 text-xs">
                  <NativeSelect size="sm" value={l.from} aria-label="つなぐデータ（1 つ目）" onChange={(e) => setL({ from: e.target.value, fromColumn: "" })}>
                    {names.map((n) => <NativeSelectOption key={n} value={n}>{n}</NativeSelectOption>)}
                  </NativeSelect>
                  {column(l.from, l.fromColumn, (v) => setL({ fromColumn: v }), "つなぐ列（1 つ目）")}
                  <NativeSelect size="sm" value={l.spatial ? "spatial" : "equal"} aria-label="つなぎ方" onChange={(e) => {
                    const spatial = e.target.value === "spatial";
                    const shape = (n: string, now: string) => (spatial ? colsOf(defs.find((d) => d.name === n)!).find((c) => /^SHAPE$/i.test(c)) ?? now : now);
                    setL({ spatial: spatial || undefined, fromColumn: shape(l.from, l.fromColumn), toColumn: shape(l.to, l.toColumn) });
                  }}>
                    <NativeSelectOption value="equal">＝（同じ値）</NativeSelectOption>
                    <NativeSelectOption value="spatial">と位置が重なる</NativeSelectOption>
                  </NativeSelect>
                  <NativeSelect size="sm" value={l.to} aria-label="つなぐデータ（2 つ目）" onChange={(e) => setL({ to: e.target.value, toColumn: "" })}>
                    {names.map((n) => <NativeSelectOption key={n} value={n}>{n}</NativeSelectOption>)}
                  </NativeSelect>
                  {column(l.to, l.toColumn, (v) => setL({ toColumn: v }), "つなぐ列（2 つ目）")}
                  <Button variant="ghost" size="icon-xs" aria-label="このつなぎを削除" onClick={() => setLinks(links.filter((_x, k) => k !== i))}><XIcon /></Button>
                  {!linkOk(l) ? <span className="text-destructive">別のデータと列を選択</span> : null}
                </div>
              );
            })}
            <div>
              <Button variant="outline" size="xs" disabled={defs.length < 2} onClick={() => {
                const [a, b] = [defs[0], defs[1]];
                const [fromColumn, toColumn] = guessLinkColumns(colsOf(a), colsOf(b));
                setLinks([...links, { from: a.name, fromColumn, to: b.name, toColumn }]);
              }}><PlusIcon />つなぐ列を追加</Button>
              <Button variant="outline" size="xs" className="ml-1.5" id="dataAutoLink" disabled={defs.length < 2} title={AUTO_LINK_NOTE} onClick={() => {
                // 読めたデータ（列がわかるもの）どうしを、決まった組で。画像と撮像依頼は依頼の履歴を足してたどる
                const known = defs.map((d) => ({ name: d.name, columns: colsOf(d) })).filter((d) => d.columns.length);
                const plan = autoLinks(known, links);
                const bridge = plan.bridge ? st.historyBridge() : null;
                const add = bridge && defs.length < MAX_DATA && !defs.some((d) => d.text === bridge.text);
                let name = bridge?.name ?? "";
                for (let n = 2; add && names.includes(name); n++) name = `${bridge!.name}${n}`;
                setLinks([...links, ...plan.links]);
                if (add) setDefs([...defs, { ...bridge!, name, orig: "" }]);
                setAutoNote(!plan.links.length && !add ? "新しくつなぐ組なし（列が読めたデータどうしで見る。読めていなければ「試しに実行」）"
                  : `${plan.links.length} 組を追加${add ? `。画像と撮像依頼は「${name}」を足してたどる（反映後に読み、つなぐ）` : ""}`);
              }}><Link2Icon />MIKAGE の表を自動でつなぐ</Button>
              {defs.length < 2 ? <Note className="inline pl-2">データが 2 つ以上のとき</Note> : autoNote ? <Note className="inline pl-2">{autoNote}</Note> : null}
            </div>
          </section>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={close}>やめる</Button>
          <Button id="dataApply" disabled={!ok} onClick={apply}>反映</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---- ダッシュボードに追加 ------------------------------------------------------------------------------

export function AddDialog() {
  const adding = st.adding.value;
  const [kind, setKind] = useState<PanelKind | "data">("table");
  const [title, setTitle] = useState("");
  const [target, setTarget] = useState("");
  useEffect(() => {
    if (!adding) return;
    setKind(adding.panel.kind);
    setTitle(adding.panel.title);
    if (!st.listing.peek()) void st.loadList();
    const it = st.item.peek();
    setTarget(it?.id && (st.editing.peek() || canSave(it)) ? it.id : "");
  }, [adding]);
  if (!adding) return null;
  const targets = (st.listing.value?.items ?? []).filter(canSave);
  const close = () => { st.adding.value = null; };
  const dataName = title.trim().replace(/[^\p{L}\p{M}\p{N}_]+/gu, "_").replace(/^(?=[\p{N}_])/u, "データ") || "データ";
  const ok = () => {
    if (kind === "data") {
      const r = sql.result.peek();
      const p = adding.panel;
      void st.addDataTo(target, { name: isDataName(dataName) ? dataName : "データ", lang: p.lang, text: p.text, key: r ? guessKey(r.columns, r.rows) : "" });
      return;
    }
    const base = adding.fromResult && kind !== adding.panel.kind ? st.panelFromResult(kind) ?? adding.panel : adding.panel;
    const [w, h] = DEFAULT_SIZE[kind];
    void st.addTo(target, { ...base, kind, title: title.trim(), w, h, number: kind === "number" ? base.number ?? { value: "", reference: "", unit: "" } : base.number, link: defaultLink(kind) });
  };
  return (
    <Dialog open onOpenChange={(v) => { if (!v) close(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>ダッシュボードに追加</DialogTitle>
          <DialogDescription>問いと見せ方をパネルとして追加（結果の行は残さず、開くたびに読み直す）。「データ」は連動の元として追加（そこからパネルを作る）</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-1">
          <FieldRow label="追加先">
            <NativeSelect size="sm" value={target} aria-label="追加先" onChange={(e) => setTarget(e.target.value)}>
              <NativeSelectOption value="">新しいダッシュボード</NativeSelectOption>
              {targets.map((x) => <NativeSelectOption key={x.id} value={x.id}>{x.mine ? x.title : `${x.title}（${x.owner} 作成）`}</NativeSelectOption>)}
            </NativeSelect>
          </FieldRow>
          <FieldRow label="見せ方">
            <NativeSelect size="sm" value={kind} aria-label="見せ方" onChange={(e) => setKind(e.target.value as PanelKind | "data")}>
              {PANEL_KINDS.filter(([k]) => k !== "text" && !HIDDEN_KINDS.has(k)).map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
              {adding.fromResult && adding.panel.text ? <NativeSelectOption value="data">データ（連動の元）</NativeSelectOption> : null}
            </NativeSelect>
          </FieldRow>
          <FieldRow label={kind === "data" ? "名前" : "題"} note={kind === "data" ? `データの名前（SQL の表の名前）: ${dataName}` : undefined}>
            <Input className="h-8" value={title} aria-label="パネルの題" placeholder={kind === "data" ? "観測記録" : KIND_LABEL[kind]} onChange={(e) => setTitle(e.target.value)} />
          </FieldRow>
          {st.listing.value?.readOnly ? <Notice tone="warn">追加は MIKAGE から開いたときのみ可能</Notice> : null}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={close}>{st.writing.value === "add" ? "閉じる" : "やめる"}</Button>
          <Button id="dashAddOk" disabled={Boolean(st.listing.value?.readOnly) || Boolean(st.writing.value)} onClick={ok}>
            {st.writing.value === "add" ? <><Spinner />追加中…</> : st.writing.value === "save" ? <><Spinner />保存中…</> : "追加"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
