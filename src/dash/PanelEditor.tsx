// ダッシュボードの窓: パネルの編集。種類・元のデータ・問い（PanelBuildFields.tsx）・種類ごとの欄・見た目と動き。
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { FieldRow, Note, Notice } from "@/components/app";
import { chartFromNote } from "../notes/note";
import { FixButton } from "../ui/reference/ReferenceButton"; // SQL・SPARQL の書き方
import { ChartLookFields, ChartOptsFields } from "../ui/sql/ChartLook";
import { autoSpec, barVertical, build, seriesOf } from "../ui/sql/chart-model";
import * as sql from "../ui/sql/state";
import { CompareField, DrillFields, GoalFields, ThroughFields, throughOk } from "./AdvancedFields";
import { AmidaEditor } from "./AmidaPanel";
import { CalendarFields } from "./CalendarFields";
import { ClockFields } from "./ClockBar";
import { crossTitle } from "./cross";
import { CrossFields } from "./CrossFields"; // クロス集計表の欄
import { GaugeFields, ListFields, MapOptsFields, NumberFields, ObsFields, RulesFields, SelectorFields, selectorOk } from "./EditorFields";
import { InputFields } from "./InputPanels";
import { LayersFields, TICK_NOTE, TickSelect } from "./LayerFields";
import {
  COMPARED, EMPTY_KINDS, HIDDEN_KINDS, KIND_LABEL, LINK_MODES, MAPS, OBS_KINDS, PANEL_KINDS, RULED, buildTitle, isAoiSelector, type BuildSpec, type LinkMode, type Panel, type PanelKind,
} from "./model";
import { ObsMoreFields } from "./ObsMoreFields"; // 観測記録の分析のパネル
import { type PanelDraft, buildPatch, buildable, chartOf, dataPatch, finished, howPatch, kindPatch, ruleColumns, tickable } from "./panel-draft";
import { BuildFields, QueryFields, pickOk } from "./PanelBuildFields";
import { RouletteEditor } from "./RoulettePanel";
import { SCRIPT_EXAMPLES, SCRIPT_MS } from "./script";
import { DataBadge } from "./SharedParts"; // 共通の指標
import * as st from "./state";
import { ViewFields } from "./ViewPanels";

/** 式（transform・style）を使う種類。 */
const SCRIPTED = new Set<PanelKind>(["number", "table", "chart", "map", "map3d"]);

/** 編集の窓の答え（列とグラフの系列のため）。 */
function answerOf(p: Panel | null): sql.Answer | null {
  return p ? st.results.peek()[p.id]?.answer ?? null : null;
}

// ---- 題・種類・元 ----------------------------------------------------------------------------------

/** 題がないときに出す題（データから作る題・クロス集計表の題）。 */
function titleHint({ p, b }: PanelDraft): string {
  if (p.data && b) return buildTitle(p.kind, p.data, { ...b, facet: p.facet?.column });
  return p.kind === "cross" && p.cross ? crossTitle(p.cross) : "";
}

function sourceNote(p: Panel, any: boolean): string {
  if (p.kind === "text") return "問いがあれば、本文の {列名} に 1 行目の値を差し込み（{行数} は行の数）";
  if (p.kind === "selector") return "データから: 列の値を候補として、データを絞り込み";
  return any ? "データから作成すると、同じデータのパネルどうしが選択で連動" : "データ（連動の元）は上の「データ…」で追加";
}

/** データを選ばないときの、元の言葉。 */
const OWN_QUERY: { [K in PanelKind]?: string } = { text: "自分の問い（なしの場合は文字のみ）", selector: "自分の問い・固定の候補", cross: "データを選択" };

function HeadFields(d: PanelDraft) {
  const { p, b, set } = d;
  const { data } = st.layout.value;
  return (
    <>
      <FieldRow label="題">
        <Input className="h-8" value={p.title} aria-label="題" placeholder={titleHint(d)} onChange={(e) => set({ title: e.target.value })} />
      </FieldRow>
      <FieldRow label="種類">
        <NativeSelect size="sm" value={p.kind} aria-label="種類" onChange={(e) => set(kindPatch(p, e.target.value as PanelKind))}>
          {PANEL_KINDS.filter(([k]) => !HIDDEN_KINDS.has(k)).map(([k, label]) => <NativeSelectOption key={k} value={k}>{label}</NativeSelectOption>)}
        </NativeSelect>
      </FieldRow>
      <FieldRow label="元" note={sourceNote(p, data.length > 0)}>
        <NativeSelect size="sm" value={p.data} aria-label="元のデータ" onChange={(e) => set(dataPatch(p, e.target.value))}>
          <NativeSelectOption value="">{OWN_QUERY[p.kind] ?? "自分の問い（SQL・SPARQL）"}</NativeSelectOption>
          {data.map((x) => <NativeSelectOption key={x.name} value={x.name}>データ「{x.name}」</NativeSelectOption>)}
        </NativeSelect>
        {p.data && buildable(p.kind) ? (
          <NativeSelect size="sm" value={b ? "build" : "sql"} aria-label="作成方法" onChange={(e) => set(howPatch(p, e.target.value === "build"))}>
            <NativeSelectOption value="build">項目と値を選択</NativeSelectOption>
            <NativeSelectOption value="sql">SQL で作成</NativeSelectOption>
          </NativeSelect>
        ) : null}
        {p.data ? <DataBadge d={data.find((x) => x.name === p.data)} /> : null}
      </FieldRow>
    </>
  );
}

// ---- 種類ごとの欄 ----------------------------------------------------------------------------------

/** 入力・表示の部品と、文字の本文。 */
function PartFields({ p, set, columns, dcols }: PanelDraft) {
  if (p.kind === "input") return <InputFields p={p} set={set} columns={dcols.length ? dcols : columns} />;
  if (p.kind === "view") return <ViewFields p={p} set={set} columns={dcols.length ? dcols : columns} />;
  if (p.kind !== "text") return null;
  return (
    <FieldRow label="本文" note="# 見出し・- 箇条書き・空行で段落">
      <Textarea rows={8} value={p.body} aria-label="本文" onChange={(e) => set({ body: e.target.value })} />
    </FieldRow>
  );
}

/** 問い: クロス集計表・項目と値・SQL や SPARQL（データの条件のパネル・文字だけのパネルは問いなし）。 */
function SourceFields(d: PanelDraft) {
  const { p, b } = d;
  if (p.kind === "cross") return <CrossFields p={p} set={d.set} columns={d.dcols} />;
  if (p.data && b) return <BuildFields {...d} b={b} />;
  if (p.data && (p.kind === "selector" || (p.kind === "text" && !p.text.trim()))) return null;
  return <QueryFields {...d} />;
}

/** 種類ごとの決め方。 */
function KindFields({ p, b, set, answer, columns, dcols }: PanelDraft) {
  const built = Boolean(p.data && b);
  const cols = built ? dcols : columns;
  const own = p.data ? dcols : columns;
  switch (p.kind) {
    case "number": return <NumberFields p={p} set={set} columns={columns} built={built} />;
    case "gauge": return <GaugeFields p={p} set={set} columns={columns} built={built} />;
    case "list": return <ListFields p={p} set={set} columns={cols} />;
    case "selector": return <SelectorFields p={p} set={set} columns={own} />;
    case "calendar": return <><CalendarFields p={p} set={set} columns={cols} rows={(answer?.rows ?? []) as unknown[][]} /><LayersFields p={p} set={set} /></>;
    case "goal": return <GoalFields p={p} set={set} columns={cols} />;
    default:
      if (MAPS.has(p.kind)) return <><MapOptsFields p={p} set={set} /><LayersFields p={p} set={set} /></>;
      return OBS_KINDS.has(p.kind) ? <><ObsFields p={p} set={set} columns={own} /><ObsMoreFields p={p} set={set} /></> : null;
  }
}

/** 押したときの内訳・元の記録、前の期間との比べ方、色のルール。 */
function MoreFields({ p, b, set, columns, dcols }: PanelDraft) {
  const grouped = p.kind === "chart" || p.kind === "table";
  const ruleCols = ruleColumns(p, b, columns, dcols);
  const records = p.kind === "chart" && Boolean(b?.records);
  return (
    <>
      {p.data && COMPARED.has(p.kind) ? <CompareField p={p} set={set} /> : null}
      {p.data && b && grouped && !b.spatial && !records ? <DrillFields p={p} set={set} b={b} columns={dcols} /> : null}
      {grouped ? <ThroughFields p={p} set={set} columns={ruleCols} /> : null}
      {RULED.has(p.kind) ? <RulesFields p={p} set={set} columns={ruleCols} /> : null}
    </>
  );
}

interface Trial { trial: string; busy: boolean; tryRun: (p: Panel, b: BuildSpec | null) => Promise<void> }
/** 「試しに実行」。待つ間に窓を閉じても続くので、窓の側で持つ（言葉は、開くたびに消す）。 */
function useTrial(open: Panel | null, setAnswer: (a: sql.Answer) => void): Trial {
  const [trial, setTrial] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => setTrial(""), [open]);
  const tryRun = async (p: Panel, b: BuildSpec | null) => {
    setBusy(true);
    setTrial("");
    try {
      const a = p.data ? await st.tryHere(finished(p, b).text) : await st.tryQuery(p.lang, p.text, st.wantsShapeFor(p.kind, p.text));
      setAnswer(a);
      setTrial(`${a.rows.length.toLocaleString("ja-JP")} 行・列 ${a.columns.join("、")}${st.spanNote(a)}`);
    } catch (e) {
      setTrial((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return { trial, busy, tryRun };
}

/** 「試しに実行」と、その結果の言葉。 */
function TrialField({ p, b, trial, busy, tryRun }: PanelDraft & Trial) {
  if (p.kind === "selector" || (p.kind === "text" && !p.text.trim() && !p.data)) return null;
  return (
    <FieldRow label="">
      <Button variant="outline" size="xs" disabled={busy || (!p.data && !p.text.trim())} onClick={() => void tryRun(p, b)}>試しに実行</Button>
      {trial ? <Note className="w-full">{trial}<FixButton error={trial} lang={p.data ? "sql" : p.lang} /></Note> : null}
    </FieldRow>
  );
}

/** グラフの見た目（今の結果の系列・並びで）。 */
function ChartFields({ p, b, chart, answer, set }: PanelDraft) {
  const q = finished(p, b);
  const spec = answer && q.chart ? chartFromNote(q.chart, answer.columns) ?? autoSpec(answer.columns, answer.rows) : null;
  const model = answer && spec ? build(answer.columns, answer.rows, answer.rows.map((_r, i) => i), spec) : null;
  const series = model ? seriesOf(model) : [];
  return (
    <FieldRow label="見た目">
      <div className="flex w-full max-w-md flex-col gap-2">
        <ChartOptsFields kind={chart.kind} value={chart.opts} series={series.map((x) => x.name)} ordered={Boolean(model && barVertical(model, undefined))} onChange={(opts) => set({ chart: { ...chart, opts } })} />
        <ChartLookFields value={chart} series={series} onChange={(v) => set({ chart: { ...chart, colors: v.colors, legend: v.legend } })} />
      </div>
    </FieldRow>
  );
}

// ---- 動き・説明・重ねる・式 --------------------------------------------------------------------------

function StackField({ p, set }: PanelDraft) {
  // 重ねる先: 格子のパネル（自分と、自分に重ねたパネルがあるときは除く）
  const all = st.layout.value.panels;
  const hosts = all.some((x) => x.stack === p.id) ? [] : all.filter((x) => x.id !== p.id && !x.dock && !x.stack);
  if (p.kind === "selector" || !hosts.length) return null;
  return (
    <FieldRow label="重ねる" note="他のパネルと同じ場所にタブで重ねる（押して切り替え）">
      <NativeSelect size="sm" value={p.stack ?? ""} aria-label="重ねる先" onChange={(e) => set({ stack: e.target.value || undefined })}>
        <NativeSelectOption value="">重ねない</NativeSelectOption>
        {hosts.map((h) => <NativeSelectOption key={h.id} value={h.id}>「{h.title || KIND_LABEL[h.kind]}」のタブに</NativeSelectOption>)}
      </NativeSelect>
    </FieldRow>
  );
}

function ScriptField({ p, set }: PanelDraft) {
  return (
    <FieldRow label="式" note={<>JavaScript。transform(rows) で値を変更{p.data ? "（データのパネルでは不使用）" : ""}、style(x) で色・文字を変更。関数: num(v, 桁)・date(v, "YYYY-MM-DD")・scale(v, 最小, 最大, [色…])・palette(i)。外部との通信・このページの操作は不可、{SCRIPT_MS / 1000} 秒で打ち切り</>}>
      <Button variant="outline" size="xs" onClick={() => set({ script: p.script.trim() ? p.script : SCRIPT_EXAMPLES[p.kind] ?? "" })} disabled={Boolean(p.script.trim())}>例を挿入</Button>
      <Textarea rows={7} className="font-mono text-xs" value={p.script} aria-label="式" spellCheck={false} placeholder="// 式なし" onChange={(e) => set({ script: e.target.value })} />
    </FieldRow>
  );
}

function BehaviorFields(d: PanelDraft) {
  const { p, set } = d;
  return (
    <>
      {tickable(p) ? (
        <FieldRow label="更新の間隔" note={TICK_NOTE}>
          <TickSelect value={p.tick} onChange={(tick) => set({ tick })} />
        </FieldRow>
      ) : null}
      <ClockFields p={p} set={set} />
      {p.data && !(p.kind === "selector" && isAoiSelector(p.selector)) ? (
        <FieldRow label="他のパネルの選択" note={p.kind === "selector" ? "他の条件・選択で候補を絞り込む（絞り込む）か、すべて表示（連動しない）" : "同じデータ（結合したデータも含む）の他のパネルで選択したときの動作。地図は「強調する」が既定"}>
          <NativeSelect size="sm" value={p.link} aria-label="他のパネルの選択" onChange={(e) => set({ link: e.target.value as LinkMode })}>
            {LINK_MODES.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
          </NativeSelect>
        </FieldRow>
      ) : null}
      <FieldRow label="説明" note="題の横の ⓘ に表示（データの出典・見方など）">
        <Textarea rows={2} value={p.note ?? ""} aria-label="説明" onChange={(e) => set({ note: e.target.value })} />
      </FieldRow>
      {EMPTY_KINDS.has(p.kind) ? (
        <FieldRow label="行がないとき">
          <Input className="h-8" value={p.empty ?? ""} aria-label="行がないときの文字" placeholder="データなし" onChange={(e) => set({ empty: e.target.value })} />
        </FieldRow>
      ) : null}
      <StackField {...d} />
      {SCRIPTED.has(p.kind) ? <ScriptField {...d} /> : null}
    </>
  );
}

// ---- 窓 --------------------------------------------------------------------------------------------

export function PanelEditor() {
  const open = st.editorPanel.value;
  const [p, setP] = useState<Panel | null>(null);
  const [answer, setAnswer] = useState<sql.Answer | null>(null);
  const trial = useTrial(open, setAnswer);
  useEffect(() => {
    setP(open ? { ...open } : null);
    setAnswer(answerOf(open));
  }, [open]);
  // 隠し部品のルーレット・あみだくじは専用の窓
  if (open?.kind === "roulette") return <RouletteEditor key={open.id} open={open} />;
  if (open?.kind === "amida") return <AmidaEditor key={open.id} open={open} />;
  if (!open || !p) return null;
  const set = (patch: Partial<Panel>) => setP({ ...p, ...patch });
  // 読み込み中に開いた窓にも、読めたところで列を出す（signal を読んで描き直す）
  const loaded = st.dataResults.value[p.data]?.state;
  const b = buildable(p.kind) ? p.build : null;
  const d: PanelDraft = {
    p, set, b, setBuild: (patch) => set(buildPatch(p, b, patch)), chart: chartOf(p), answer, columns: answer?.columns ?? [],
    dcols: p.data && loaded ? st.dataColumns(p.data) : [], dkinds: p.data ? st.dataKinds(p.data) : {},
  };
  const close = () => { st.editorPanel.value = null; };
  return (
    <Dialog open onOpenChange={(v) => { if (!v) close(); }}>
      <DialogContent className="max-h-[90vh] overflow-auto sm:max-w-2xl" aria-describedby={undefined}>
        <DialogHeader><DialogTitle>パネルの編集</DialogTitle></DialogHeader>
        <div className="flex flex-col gap-1">
          <HeadFields {...d} />
          <PartFields {...d} />
          <SourceFields {...d} />
          <KindFields {...d} />
          <MoreFields {...d} />
          <TrialField {...d} {...trial} />
          {p.kind === "chart" ? <ChartFields {...d} /> : null}
          <BehaviorFields {...d} />
          {!pickOk(p) ? <Notice tone="warn">:名前 は文字で始め、文字・数字・_ のみ使用可能</Notice> : null}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={close}>取消</Button>
          <Button id="panelApply" disabled={!pickOk(p) || !selectorOk(p) || !throughOk(p)} onClick={() => { st.putPanel(finished(p, b)); close(); }}>反映</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
