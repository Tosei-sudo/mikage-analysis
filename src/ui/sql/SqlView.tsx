// SQL・地図の画面: 左の欄は「データ」（作業データ・ノート・表の一覧と例）「レイヤー」「分析」のタブ、まん中に SQL・SPARQL（または簡易集計）と値、
// 下に結果（表・グラフ・地図を切り替える。選んだ行は 3 つで共通）。地図のときは入力欄を 1 行にたたみ、地図を広くする。
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ChartColumnIcon, ChevronRightIcon, ChevronUpIcon, CopyIcon, DownloadIcon, FileTextIcon, FilterIcon, FilterXIcon, LayoutDashboardIcon, MapIcon, NotebookPenIcon, PlayIcon, PlusIcon,
  RefreshCwIcon, ScrollTextIcon, SearchIcon, Share2Icon, TableIcon, TagIcon, XIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Bar, Check, CommitInput, InlineField, Note, Notice } from "@/components/app";
import { S } from "../../core/data";
import { fit, refresh, select } from "../../graph/graph";
import { status } from "../../core/esri";
import { browserClient } from "../../sql/client";
import type { Column } from "../../sql/engine";
import { conditionProblem, esriColumns, Table } from "../../sql/esri-read";
import { AGGREGATES, Builder, JOIN_TYPES, aliases, buildSql, examples, newFigure, newJoin, suggestJoin } from "../../sql/builder";
import { TIME_BINS, type TimeBin } from "../../sql/bins";
import { csvText, tsvText } from "../../sql/csv";
import { AnalysisError } from "../../sql/engine";
import { CHART_KINDS, ChartSpec, autoSpec, build, columnKinds } from "./chart-model";
import { ChartLookButton } from "./ChartLook";
import { MORE_HINT, MoreColumns, colsOf, specOfCols } from "./ChartMoreFields";
import { isMoreKind, switchKind } from "./chart-more";
import { copyText, fileStamp, saveCsv, saveText, type Source } from "../../export/save";
import { ResultTable, viewOf } from "./ResultTable";
import { candidates, guessColumns, pieces } from "./words";
import { sparqlCandidates, sparqlPieces } from "./sparql-words";
import { LinkBuilder, SparqlNav, sparqlToGraph } from "./SparqlParts";
import { BUILDER, BUILDER_ROW, ColumnList, DateMinusNotice, ExampleButton, Flag, NavBox, NavHead, NavItem, PREVIEW, TOKEN } from "./parts";
import { dateMinus, fixDateMinus } from "../../sql/dates";
import { turtle } from "../../sparql/results";
import * as st from "./state";
import { refresh as refreshWork } from "./work";
import { NotesBox, WorkBox, addToNote } from "./Side";
import { HistoryButton } from "./HistoryButton";
import { move } from "./recall";
import { work } from "../../work/store";
import * as dash from "../../dash/state";
import { aoiParams } from "../../sql/aoi";
import { AoiInsert, AoiPicker, AoiValue } from "../aoi/AoiField";
import { forSaving } from "../../export/parts";
import { FixButton, ReferenceButton } from "../reference/ReferenceButton";
import { fieldTick, sqlField } from "../reference/open";
import { part } from "../../core/parts";
import { later } from "../later";
import { MOST, hand, idsIn, recordColumn } from "../../manage/handed";
import * as G from "../graph/state";
import type { ChartSource } from "./chart-export";

// グラフ（ECharts）は、はじめて出すときに読む
const Chart = later(() => import("./Chart").then((m) => m.Chart));
// 地図も
const MapView = later(() => import("../map/MapView").then((m) => m.MapView));
const MapTools = later(() => import("../map/MapView").then((m) => m.MapTools));
const MapSaves = later(() => import("../map/MapView").then((m) => m.MapSaves));
const FlowBuilder = later(() => import("./flow/FlowBuilder").then((m) => m.FlowBuilder));
const MapSide = later(() => import("../map/MapView").then((m) => m.MapSide));
async function saveChart(as: "png" | "pptx", src: ChartSource): Promise<void> {
  const m = await forSaving(() => import("./chart-export"));
  await (as === "png" ? m.chartPng(src) : m.chartPptx(src));
}

/** 表の列（聞いたもの、なければ MIKAGE の表の定義からの見込み）。 */
function columnsFor(t: Table): Column[] {
  return st.columnsOf.value[t.name] ?? guessColumns(t);
}
function allTables() {
  return [...st.tables.value.map((t) => ({ name: t.name, title: t.title, columns: columnsFor(t) })), ...st.localTables()];
}

// ---- 表の一覧 ----------------------------------------------------------------------------------

function TableList({ insert }: { insert: (text: string) => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const list = st.tables.value;
  const f = filter.trim().toLowerCase();
  const shown = list.filter((t) => !f || t.name.toLowerCase().includes(f) || t.title.toLowerCase().includes(f));
  const expand = async (t: Table) => {
    const next = open === t.name ? null : t.name;
    setOpen(next);
    if (next && !st.columnsOf.value[t.name]) {
      try {
        const info = await browserClient().layer(t.url, false);
        st.columnsOf.value = { ...st.columnsOf.value, [t.name]: esriColumns(t, info.fields) };
      } catch (e) {
        status(`${t.name} の列の取得に失敗: ${(e as Error).message}`, "warn");
      }
    }
  };
  const cond = st.conditions.value;
  const own = list.filter((t) => !t.extra);
  const extra = list.filter((t) => t.extra);
  const item = (t: Table) => (
        <NavItem key={t.name} drag={t.name} name={t.name} title={st.mode.value === "flow" ? "図に配置（ドラッグも可能）" : "SQL に入力"} onName={() => insert(t.name)}
          open={open === t.name} onToggle={() => void expand(t)} toggleTitle="列と読み込み条件"
          flag={cond[t.name] ? <Flag title={`読み込み条件: ${cond[t.name]}`}>条件</Flag> : null} sub={t.title}>
          <label className="flex flex-col gap-1 text-muted-foreground" title="サーバーで絞り込む WHERE 句。この表は常にこの条件で取得">読み込み条件
            <CommitInput className="h-7 font-mono text-xs" value={cond[t.name] ?? ""} placeholder="例: CREATED_DATE >= DATE '2026-11-01'"
              onCommit={(v) => { st.conditions.value = { ...st.conditions.value, [t.name]: v.trim() }; }} />
          </label>
          {cond[t.name] && conditionProblem(cond[t.name]) ? <div className="err text-destructive">{conditionProblem(cond[t.name])}</div> : null}
          {t.where ? <Note>設定ファイルの where: <code className="font-mono">{t.where}</code></Note> : null}
          <ColumnList items={columnsFor(t).map((c) => ({ name: c.name, note: [c.alias, c.date ? "日時" : c.type === "TEXT" ? "" : c.type].filter(Boolean).join("・"), onClick: () => insert(c.name) }))} />
          {st.columnsOf.value[t.name] ? null : t.extra ? <Note>列はレイヤーの情報から（取得に失敗したときは再度 ▸）</Note>
            : <Note>MIKAGE の表の定義からの推定。レイヤーの情報を取得すると実際の列を表示</Note>}
        </NavItem>
  );
  return (
    <NavBox>
      <NavHead>設定ファイルの表（{own.length}）</NavHead>
      <div className="relative px-3 pb-1.5">
        <SearchIcon className="pointer-events-none absolute top-1/2 left-5 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input type="search" className="h-7 pl-7 text-xs" placeholder="表を検索" aria-label="表を検索" value={filter} onChange={(e) => setFilter(e.target.value)} />
      </div>
      {!list.length ? <Note className="px-3">設定ファイルを開くと、表の一覧を表示</Note> : null}
      {shown.filter((t) => !t.extra).map(item)}
      {extra.length ? <NavHead>その他の表（{extra.length}）</NavHead> : null}
      {extra.length ? <Note className="px-3 pb-1">設定ファイルの analysisTables（データベースのビューなど）</Note> : null}
      {shown.filter((t) => t.extra).map(item)}
      <NavHead>このページの表</NavHead>
      {st.localTables().map((t) => (
        <NavItem key={t.name} drag={t.name} name={t.name} title={st.mode.value === "flow" ? "図に配置（ドラッグも可能）" : "SQL に入力"} onName={() => insert(t.name)} sub={`${t.title}（${t.columns.map((c) => c.name).join(", ")}）`} />
      ))}
      <Examples />
    </NavBox>
  );
}

function Examples() {
  const list = useMemo(() => examples(st.tables.value), [st.tables.value]);
  if (!list.length) return null;
  return (
    <>
      <NavHead>例</NavHead>
      {list.map((x) => (
        <ExampleButton key={x.name} onClick={() => {
          st.sql.value = x.sql;
          if (x.builder) st.builder.value = x.builder;
          st.mode.value = "sql";
        }}>{x.name}</ExampleButton>
      ))}
    </>
  );
}

// ---- SQL の入力 --------------------------------------------------------------------------------

/** 色分けの下書きと入力の文字は、ぴったり重ねる（同じ字・行の高さ・余白）。 */
const CODE = "absolute inset-0 m-0 px-2.5 py-2 font-mono text-[13px] leading-normal break-words whitespace-pre-wrap [tab-size:2]";

/** room: 右上に「たたむ」を置く分だけ、文字を空ける。 */
function Editor({ area, room }: { area: { current: HTMLTextAreaElement | null }; room: boolean }) {
  const pre = useRef<HTMLPreElement>(null);
  const [caret, setCaret] = useState(0);
  const [hide, setHide] = useState(false);
  const sparql = st.lang.value === "sparql";
  const target = sparql ? st.sparql : st.sql;
  const text = target.value;
  const names = useMemo(() => new Set(allTables().map((t) => t.name.toUpperCase())), [st.tables.value]);
  const parts = useMemo(() => (sparql ? sparqlPieces(text + "\n") : pieces(text + "\n", names)), [text, names, sparql]);
  const sugg = useMemo(() => (hide ? { start: 0, items: [] }
    : sparql ? sparqlCandidates(text, caret, st.tables.value.flatMap(columnsFor))
    : candidates(text, caret, allTables())), [text, caret, hide, sparql, st.columnsOf.value, st.tables.value]);
  // 関数の候補には、リファレンスの 1 行の説明を（はじめて候補に出たときに読む）
  const [shorts, setShorts] = useState<typeof import("../../reference/shorts").SHORTS | null>(null);
  const wantShorts = !shorts && sugg.items.some((c) => c.kind === "function");
  useEffect(() => { if (wantShorts) void part(() => import("../../reference/shorts")).then((m) => setShorts(m.SHORTS), () => {}); }, [wantShorts]);
  const accept = (s: string) => {
    const a = area.current!;
    const next = text.slice(0, sugg.start) + s + text.slice(caret);
    target.value = next;
    const at = sugg.start + s.length;
    requestAnimationFrame(() => { a.focus(); a.setSelectionRange(at, at); setCaret(at); });
  };
  const sync = () => {
    if (pre.current && area.current) { pre.current.scrollTop = area.current.scrollTop; pre.current.scrollLeft = area.current.scrollLeft; }
  };
  return (
    <div className="editorWrap flex flex-col gap-1">
      <div className="editor relative h-44 min-h-24 resize-y overflow-hidden rounded-md border border-input bg-surface shadow-xs focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50">
        <pre ref={pre} aria-hidden="true" className={cn(CODE, room && "pr-20", "pointer-events-none overflow-hidden text-foreground")}>
          {parts.map(([k, v], i) => (k === "plain" || !TOKEN[k] ? v : <span key={i} className={TOKEN[k]}>{v}</span>))}
        </pre>
        <textarea ref={area} spellCheck={false} value={text} aria-label={sparql ? "SPARQL" : "SQL"} {...sqlField(sparql ? "SPARQL の入力欄" : "SQL の入力欄", st.lang.value)}
          className={cn(CODE, room && "pr-20", "size-full resize-none overflow-auto border-0 bg-transparent text-transparent caret-foreground outline-none placeholder:text-muted-foreground")}
          placeholder={sparql ? "SELECT ?地域 ?名前 WHERE { ?地域 a 種類:地域 ; rdfs:label ?名前 }（左の種類・関係をクリックで入力。Ctrl+Enter で実行）"
            : "SELECT … FROM 表 WHERE …（左の表の名前をクリックで入力。Ctrl+Enter で実行）"}
          onChange={(e) => { const a = e.currentTarget; target.value = a.value; setCaret(a.selectionStart); setHide(false); }}
          onKeyUp={(e) => setCaret(e.currentTarget.selectionStart)}
          onClick={(e) => setCaret(e.currentTarget.selectionStart)}
          onScroll={sync}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); void st.run(); return; }
            if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
              e.preventDefault();
              const a = e.currentTarget;
              void move(e.key === "ArrowUp").then((moved) => {
                if (moved) requestAnimationFrame(() => { a.setSelectionRange(a.value.length, a.value.length); setCaret(a.value.length); setHide(true); });
              });
              return;
            }
            if (e.key === "Tab" && sugg.items.length) { e.preventDefault(); accept(sugg.items[0].text); return; }
            if (e.key === "Escape") setHide(true);
            if (e.key === " " && e.ctrlKey) { e.preventDefault(); setHide(false); }
          }} />
      </div>
      <div className="sugg flex min-h-6 flex-wrap items-center gap-1" aria-live="polite">
        {sugg.items.length ? <Note>候補（Tab で 1 つ目）:</Note> : sparql
          ? <Note>Ctrl+Enter で実行。接頭辞（種類: 関係: 属性: 地域: など）の宣言は不要。読み取りのみ（SELECT・ASK・CONSTRUCT・DESCRIBE）</Note>
          : <Note>Ctrl+Enter で実行。:名前 は実行時に入力</Note>}
        {sugg.items.map((c) => (
          <Button key={c.kind + c.text} variant="outline" size="xs" title={(c.kind === "function" && shorts?.[st.lang.value].get(c.text.replace("(", "").toUpperCase())) || c.note} onClick={() => accept(c.text)}
            className={cn("font-mono font-normal", c.kind === "table" && "border-(--s3)", c.kind === "column" && "border-dashed")}>{c.text}</Button>
        ))}
        {sparql ? null : <span className="ml-auto"><AoiInsert sql={text} onSql={(v) => { st.sql.value = v; }} area={() => area.current} /></span>}
      </div>
    </div>
  );
}

// ---- 簡易集計 ------------------------------------------------------------------------------

function BuilderForm() {
  const b = st.builder.value;
  const set = (patch: Partial<Builder>) => { st.builder.value = { ...b, ...patch }; };
  const list = st.tables.value;
  const tableOf = (name: string) => list.find((t) => t.name === name);
  const al = aliases(b);
  const colsOfAlias = (a: string) => { const t = tableOf(al.find(([x]) => x === a)?.[1] ?? ""); return t ? columnsFor(t) : []; };
  const allCols = al.flatMap(([a]) => colsOfAlias(a).map((c) => `${a}.${c.name}`));
  const dateRefs = new Set(al.flatMap(([a]) => colsOfAlias(a).filter((c) => c.date).map((c) => `${a}.${c.name}`)));
  const isDateRef = (ref: string) => dateRefs.has(ref);
  /** まとめ方（まとめる列にある日時の列だけ残す。change で変える）。 */
  const binsFor = (group: string[], change: Record<string, TimeBin> = {}): Record<string, TimeBin> | undefined => {
    const next = Object.fromEntries(Object.entries({ ...(b.bins ?? {}), ...change }).filter(([k, v]) => v && group.includes(k) && isDateRef(k)));
    return Object.keys(next).length ? next : undefined;
  };
  /** AOI を変える（なくなれば条件ごと外す）。 */
  const setAoi = (patch: Partial<NonNullable<Builder["aoi"]>>) => {
    const { aoi, ...rest } = st.builder.value;
    const next = { of: "t0", items: [], km: "", ...aoi, ...patch };
    st.builder.value = next.items.length || next.km ? { ...rest, aoi: next } : rest;
  };
  let preview = "";
  let problem = "";
  try { preview = b.table ? buildSql(b) : ""; } catch (e) { problem = e instanceof AnalysisError ? e.message : String(e); }
  useEffect(() => { if (preview) st.sql.value = preview; }, [preview]);
  const colSelect = (value: string, onChange: (v: string) => void, options = allCols, empty = "（選択）", label = "列") => (
    <NativeSelect size="sm" aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      <NativeSelectOption value="">{empty}</NativeSelectOption>
      {options.map((c) => <NativeSelectOption key={c} value={c}>{c}</NativeSelectOption>)}
    </NativeSelect>
  );
  return (
    <div className={BUILDER}>
      <div className={BUILDER_ROW}>
        <InlineField label="基にする表">
          <NativeSelect size="sm" value={b.table} onChange={(e) => set({ table: e.target.value, joins: [], ...(b.aoi ? { aoi: { ...b.aoi, of: "t0" } } : {}), group: [], figures: b.figures.length ? b.figures : [newFigure()] })}>
            <NativeSelectOption value="">（選択）</NativeSelectOption>
            {list.map((t) => <NativeSelectOption key={t.name} value={t.name}>{t.name}（{t.title}）</NativeSelectOption>)}
          </NativeSelect>
        </InlineField>
        <Badge variant="secondary" className="font-mono">t0</Badge>
      </div>
      {b.joins.map((j, i) => {
        const left = colsOfAlias(j.of || "t0").map((c) => c.name);
        const right = tableOf(j.table) ? columnsFor(tableOf(j.table)!).map((c) => c.name) : [];
        const upd = (patch: Partial<typeof j>) => set({ joins: b.joins.map((x, k) => (k === i ? { ...x, ...patch } : x)) });
        return (
          <div className={BUILDER_ROW} key={i}>
            <InlineField label={`結合 t${i + 1}`}>
              <NativeSelect size="sm" value={j.table} onChange={(e) => {
                const name = e.target.value;
                const l = tableOf(al.find(([x]) => x === (j.of || "t0"))?.[1] ?? "");
                const r = tableOf(name);
                const pair = l && r ? suggestJoin({ ...l, columns: columnsFor(l) }, { ...r, columns: columnsFor(r) }) : null;
                upd({ table: name, left: pair?.[0] ?? "", right: pair?.[1] ?? "" });
              }}>
                <NativeSelectOption value="">（選択）</NativeSelectOption>
                {list.map((t) => <NativeSelectOption key={t.name} value={t.name}>{t.name}</NativeSelectOption>)}
              </NativeSelect>
            </InlineField>
            <span className="inline-flex items-center gap-1 font-mono text-xs">
              <NativeSelect size="sm" value={j.of || "t0"} title="左の表" aria-label="左の表" onChange={(e) => upd({ of: e.target.value })}>
                {al.slice(0, i + 1).map(([a]) => <NativeSelectOption key={a} value={a}>{a}</NativeSelectOption>)}
              </NativeSelect>
              .{colSelect(j.left, (v) => upd({ left: v }), left, "（選択）", "左の列")} = t{i + 1}.{colSelect(j.right, (v) => upd({ right: v }), right, "（選択）", "右の列")}
            </span>
            <NativeSelect size="sm" value={j.type} aria-label="結合の方法" onChange={(e) => upd({ type: e.target.value as "inner" | "left" })}>
              {Object.entries(JOIN_TYPES).map(([k, [label]]) => <NativeSelectOption key={k} value={k}>{label}</NativeSelectOption>)}
            </NativeSelect>
            <Button variant="ghost" size="xs" onClick={() => set({ joins: b.joins.filter((_x, k) => k !== i), ...(b.aoi ? { aoi: { ...b.aoi, of: "t0" } } : {}) })}>削除</Button>
          </div>
        );
      })}
      <div className={BUILDER_ROW}>
        <Button variant="outline" size="xs" disabled={!b.table} onClick={() => set({ joins: [...b.joins, newJoin("", "", "")] })}><PlusIcon />結合を追加</Button>
      </div>
      <div className={cn(BUILDER_ROW, "aoiRow")}>
        <span className="text-xs text-muted-foreground" title="AOI（関心地域・地図で描いた形）に一部でも重なる記録のみに絞り込む">AOI</span>
        <AoiPicker items={b.aoi?.items ?? []} km={b.aoi?.km ?? ""} onItems={(items) => setAoi({ items })} onKm={(km) => setAoi({ km })} />
        {b.aoi && b.joins.length ? (
          <InlineField label="位置">
            <NativeSelect size="sm" value={b.aoi.of} aria-label="AOI と比較する位置の表" onChange={(e) => setAoi({ of: e.target.value })}>
              {al.map(([a]) => <NativeSelectOption key={a} value={a}>{a}.SHAPE</NativeSelectOption>)}
            </NativeSelect>
          </InlineField>
        ) : null}
      </div>
      <div className={BUILDER_ROW}>
        <InlineField label="条件（WHERE）" className="flex-1">
          <CommitInput className="h-7 flex-1 font-mono text-xs" value={b.where} placeholder="例: t0.SCORE >= 0.5 AND t1.SENSOR = :sensor"
            onCommit={(v) => { st.builder.value = { ...st.builder.value, where: v }; }} />
        </InlineField>
      </div>
      <div className={BUILDER_ROW}>
        <span className="text-xs text-muted-foreground">グループ</span>
        {b.group.map((g, i) => (
          <ButtonGroup key={i}>
            {colSelect(g, (v) => set({ group: b.group.map((x, k) => (k === i ? v : x)).filter(Boolean), bins: binsFor(b.group.map((x, k) => (k === i ? v : x)).filter(Boolean)) }))}
            {isDateRef(g) ? (
              <NativeSelect size="sm" aria-label="まとめ方" value={b.bins?.[g] ?? ""} onChange={(e) => set({ bins: binsFor(b.group, { [g]: e.target.value as TimeBin }) })}>
                {TIME_BINS.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
              </NativeSelect>
            ) : null}
          </ButtonGroup>
        ))}
        <span className="inline-flex">{colSelect("", (v) => v && set({ group: [...b.group, v] }), allCols, "＋ 追加", "グループの列を追加")}</span>
      </div>
      <div className={BUILDER_ROW}>
        <span className="text-xs text-muted-foreground">集計</span>
        {b.figures.map((f, i) => (
          <ButtonGroup key={i}>
            <NativeSelect size="sm" aria-label="集計の方法" value={f.function} onChange={(e) => set({ figures: b.figures.map((x, k) => (k === i ? { ...x, function: e.target.value } : x)) })}>
              {Object.entries(AGGREGATES).map(([k, [label]]) => <NativeSelectOption key={k} value={k}>{label}</NativeSelectOption>)}
            </NativeSelect>
            {f.function !== "count" ? colSelect(f.column, (v) => set({ figures: b.figures.map((x, k) => (k === i ? { ...x, column: v } : x)) })) : null}
            <Button variant="outline" size="icon-sm" title="この集計を削除" onClick={() => set({ figures: b.figures.filter((_x, k) => k !== i) })}><XIcon /></Button>
          </ButtonGroup>
        ))}
        <Button variant="outline" size="xs" onClick={() => set({ figures: [...b.figures, newFigure()] })}><PlusIcon />集計を追加</Button>
      </div>
      <div className={BUILDER_ROW}>
        {Object.keys(b.bins ?? {}).length ? <Note>まとめ方を指定した列の順（月の順など）</Note>
          : <Check checked={b.descending} onChange={(v) => set({ descending: v })}>1 つ目の集計の多い順</Check>}
        <InlineField label="上位">
          <CommitInput type="number" min={0} className="h-7 w-24 text-xs" value={b.limit || ""} placeholder="すべて"
            onCommit={(v) => { st.builder.value = { ...st.builder.value, limit: Math.max(0, Math.trunc(Number(v) || 0)) }; }} />
          <span>件</span>
        </InlineField>
      </div>
      {problem ? <div className="err text-xs text-destructive">{problem}</div> : preview ? <pre className={PREVIEW}>{preview}</pre> : <Note>基にする表を選択すると、ここに SQL を表示</Note>}
    </div>
  );
}

// ---- 結果 --------------------------------------------------------------------------------------

/** 選んだ行の値に合う、ネットワーク図に読んだ点。 */
/** 選んだ行に合うネットワーク図の点（行の順）。点の ID（種類|キー）の値があればそれだけ、なければキーで合わせる。 */
function nodesFor(rows: unknown[][]): string[] {
  const nodes = S.nodes;
  const byKey = new Map<string, string[]>();
  for (const n of nodes.values()) byKey.set(String(n.key), [...(byKey.get(String(n.key)) ?? []), n.id]);
  const cells = rows.map((r) => r.filter((v) => v !== null && v !== undefined).map((v) => String(v).trim()).filter(Boolean));
  const byId = cells.flatMap((c) => c.filter((v) => nodes.has(v)));
  if (byId.length) return [...new Set(byId)];
  return [...new Set(cells.flatMap((c) => c.flatMap((v) => byKey.get(v) ?? [])))];
}

/**
 * 点をネットワーク図に出す: 隠した種類・点を戻し、まとめた点は開き、図を作り直して、出した点が見えるように寄せる。
 * 観測記録を対象物にまとめているときは、その対象物の点になる。戻り値は図の点の数。
 */
function showInGraph(ids: string[]): number {
  const want = new Set(ids);
  const graph = S;
  for (const id of ids) {
    const n = S.nodes.get(id);
    if (!n) continue;
    S.shown.add(id);
    S.walked.delete(id);
    S.hiddenNodes.delete(id);
    S.hiddenKinds.delete(n.kind);
  }
  for (const v of graph.view?.nodes ?? []) if (v.group && v.group.ids.some((id) => want.has(id))) S.openGroups.add(v.id);
  refresh(0.4);
  const vids = [...new Set(ids.map((id) => (graph.view!.byId.has(id) ? id : graph.view!.nodes.find((v) => v.merged && v.merged.includes(id))?.id)).filter(Boolean))] as string[];
  if (!vids.length) return 0;
  select(vids[0]);
  graph.autoFit = vids; // 配置が落ち着くまで、出した点に寄せ続ける
  fit(vids);
  return vids.length;
}

/** 表・グラフ・地図の切り替え。 */
function ResultSwitch() {
  return (
    <ToggleGroup type="single" variant="outline" size="sm" value={st.resultTab.value} aria-label="結果の表示方法" onValueChange={(v) => { if (v) st.showResult(v as st.ResultTab); }}>
      <ToggleGroupItem value="table" className="px-2.5"><TableIcon />表</ToggleGroupItem>
      <ToggleGroupItem value="chart" className="px-2.5"><ChartColumnIcon />グラフ</ToggleGroupItem>
      <ToggleGroupItem value="map" className="px-2.5" title="位置の列（形状 SHAPE・経度と緯度・地域の ID・地名）で地図に表示"><MapIcon />地図</ToggleGroupItem>
    </ToggleGroup>
  );
}

function Results({ showGraph }: { showGraph: () => void }) {
  const r = st.result.value;
  const onMap = st.resultTab.value === "map";
  // 地図は、1 度出したら隠すだけ（見ていた所を残す）
  const been = useRef(false);
  if (onMap) been.current = true;
  return (
    <div className="results flex min-h-0 flex-1 flex-col gap-1.5">
      {r ? <ResultBody r={r} showGraph={showGraph} /> : (
        <>
          <Bar className="noResult gap-2"><ResultSwitch />{onMap ? <div className="ml-auto"><MapTools /></div> : null}</Bar>
          {onMap ? null : (
            <div className="flex flex-1 items-center justify-center rounded-md border border-dashed">
              <Note className="max-w-md text-center">{st.lang.value === "sparql" ? "ここに結果を表示。種類・関係の名前をクリックして SPARQL を入力するか、左の「例」から選択" : "ここに結果を表示。表の名前をクリックして SQL を入力するか、左の「例」から選択"}</Note>
            </div>
          )}
        </>
      )}
      {been.current ? <div id="mapView" className={cn("flex min-h-0 flex-1", !onMap && "hidden")}><MapView /></div> : null}
    </div>
  );
}

/** 記録 ID の列がある結果から、「データ管理」の「記録の付け直し」へ（管理者だけ）。 */
function RelabelButton({ r, picked }: { r: st.Outcome; picked: readonly unknown[][] }) {
  const at = recordColumn(r.columns);
  if (at < 0 || !G.manageOn.value) return null;
  const open = () => {
    const ids = idsIn(picked.length ? picked : r.rows, at);
    if (!ids.length) status(`「${r.columns[at]}」に記録 ID なし`, "warn");
    else if (ids.length > MOST) status(`一度に付け直し可能なのは ${MOST.toLocaleString("ja-JP")} 件まで（現在 ${ids.length.toLocaleString("ja-JP")} 件）。条件を追加するか、行を選択`, "warn");
    else hand(ids);
  };
  return <Button id="btnRelabelRows" variant="outline" size="sm" title="選択した行（なければすべて）の記録の分類・活動を、「データ管理」で一括変更" onClick={open}><TagIcon />記録の付け直し…</Button>;
}

function ResultBody({ r, showGraph }: { r: st.Outcome; showGraph: () => void }) {
  const tab = st.resultTab.value;
  const [sort, setSort] = useState<[number, 1 | -1] | null>(null);
  const spec = st.chartSpec.value;
  const setSpec = (x: ChartSpec) => { st.chartSpec.value = x; };
  useEffect(() => { setSort(null); }, [r]);
  const sel = st.selected.value;
  const view = viewOf(r.rows, sort, st.onlySelected.value ? sel : null);
  const chart = spec ?? autoSpec(r.columns, r.rows);
  const kinds = columnKinds(r.columns, r.rows);
  const onSelect = (rows: number[], add: boolean) => {
    const next = new Set(add ? sel : []);
    for (const i of rows) { if (add && next.has(i) && rows.length === 1) next.delete(i); else next.add(i); }
    st.selected.value = next;
  };
  const picked = [...sel].sort((a, b) => a - b).map((i) => r.rows[i]);
  const graphForm = Boolean(r.triples);
  const toGraph = async () => {
    const ids = r.lang === "sparql" ? await sparqlToGraph(r, [...sel].sort((a, b) => a - b)) : nodesFor(picked);
    if (!ids.length) {
      status(r.lang === "sparql" ? "記録（地域:… など）の値がないため、図に表示する点なし" : "選択した行の値に合う点がネットワーク図になし。ネットワーク図で取得してから選択", "warn");
      return;
    }
    showGraph();
    const shown = showInGraph(ids);
    status(`ネットワーク図に ${shown} 点を表示`);
  };
  const setChart = (patch: Partial<ChartSpec>) => setSpec({ ...chart, ...patch });
  const chartSrc = { columns: r.columns, rows: r.rows, view, spec: chart, lang: r.lang, used: r.used };
  const saved = (count?: number): Source => ({ what: "web-sql", used: r.used, count });
  const colOptions = (filter?: (k: string) => boolean) => r.columns.map((c, i) => (!filter || filter(kinds[i]) ? <NativeSelectOption key={i} value={i}>{c}</NativeSelectOption> : null));
  const n = (v: number) => v.toLocaleString("ja-JP");
  const minus = r.lang === "sql" ? dateMinus(r.sql, st.isDateIn(r.sql)) : [];
  return (
    <>
      <div className="resBar flex flex-col gap-1.5">
        <Bar className="gap-2">
          <ResultSwitch />
          <span className="text-sm font-semibold tabular-nums">{n(r.rows.length)} 行</span>
          <Note>{r.seconds.toFixed(1)} 秒{r.cut ? `・上限 ${n(r.rows.length)} 行で打ち切り` : ""}</Note>
          {sel.size ? <Badge variant="secondary" className="tabular-nums">選択 {n(sel.size)} 行</Badge> : null}
          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            {tab === "map" ? <MapTools /> : null}
            <ButtonGroup>
              <Button variant="outline" size="sm" disabled={!sel.size && !st.onlySelected.value} onClick={() => { st.onlySelected.value = !st.onlySelected.value; }}>
                {st.onlySelected.value ? <><FilterXIcon />絞り込みを解除</> : <><FilterIcon />選択した行で絞り込み</>}
              </Button>
              <Button variant="outline" size="sm" disabled={!sel.size} onClick={st.clearSelected}>選択を解除</Button>
            </ButtonGroup>
          </div>
        </Bar>
        <Bar className="items-start gap-2">
          {r.reads.length ? (
            <details className="reads group min-w-0 flex-1 basis-20 py-1.5 text-xs text-muted-foreground open:basis-full">
              <summary className="cursor-pointer overflow-hidden text-ellipsis whitespace-nowrap select-none hover:text-foreground">取得した表（{r.reads.map(([name, k]) => `${name} ${n(k)} 行`).join("・")}）{r.loaded !== undefined ? `・RDF ${n(r.loaded)} トリプル` : ""}</summary>
              <ul className="mt-1 list-disc pl-5">{r.reads.map(([name, k, note]) => <li key={name}><code className="font-mono">{name}</code> {n(k)} 行{note ? `（${note}）` : ""}</li>)}</ul>
            </details>
          ) : null}
          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            <Button variant="outline" size="sm" disabled={!sel.size && !graphForm} title={graphForm ? "3 つ組（選択した行、なければすべて）の記録どうしを関係の線で結んで表示" : "選択した行の ID に合う点をネットワーク図に表示"} onClick={() => void toGraph()}><Share2Icon />ネットワーク図に表示</Button>
            <Button variant="outline" size="sm" title="問いと現在の表示方法（表・グラフ・地図）を分析ノートに追加" onClick={() => void addToNote()}><NotebookPenIcon />ノートに追加</Button>
            <Button id="btnAddToDash" variant="outline" size="sm" title="問いと現在の表示方法（表・グラフ・地図）をダッシュボードのパネルとして追加"
              onClick={() => { const p = dash.panelFromResult(tab); if (p) dash.adding.value = { panel: p, fromResult: true }; }}><LayoutDashboardIcon />ダッシュボードに追加</Button>
            <RelabelButton r={r} picked={picked} />
            <ButtonGroup>
              <Button variant="outline" size="sm" onClick={() => saveCsv(`結果_${fileStamp()}.csv`, csvText(r.columns, view.map((i) => r.rows[i])), saved(view.length))}><DownloadIcon />CSV で保存</Button>
              {graphForm ? <Button variant="outline" size="sm" title="RDF の Turtle（選択した行、なければすべて）" onClick={() => saveText(`結果_${fileStamp()}.ttl`, turtle((sel.size ? [...sel].sort((a, b) => a - b) : r.triples!.map((_t, i) => i)).map((i) => r.triples![i])), "text/turtle", saved())}><FileTextIcon />Turtle で保存</Button> : null}
              <Button variant="outline" size="sm" title="表計算ソフトに貼り付け可能な形式（タブ区切り）" onClick={async () => { await copyText(tsvText(r.columns, view.map((i) => r.rows[i])), saved(view.length)); status("クリップボードへコピー（表計算ソフトに貼り付け可能）"); }}><CopyIcon />コピー</Button>
            </ButtonGroup>
            {tab === "chart" ? (
              <ButtonGroup>
                <Button variant="outline" size="sm" title="題名と凡例付きの画像" onClick={() => void saveChart("png", chartSrc)}><DownloadIcon />PNG で保存</Button>
                <Button variant="outline" size="sm" title="PowerPoint のグラフ（値付きで、後から編集可能）" onClick={() => void saveChart("pptx", chartSrc)}>PowerPoint で保存</Button>
              </ButtonGroup>
            ) : tab === "map" ? <MapSaves /> : null}
          </div>
        </Bar>
      </div>
      {minus.length ? <DateMinusNotice found={minus} onFix={st.mode.value === "sql" && st.sql.value.trim() === r.sql ? () => { st.sql.value = fixDateMinus(r.sql, minus); void st.run(); } : undefined} /> : null}
      {tab === "table" ? (
        <ResultTable columns={r.columns} rows={r.rows} view={view} selected={sel} onSelect={onSelect} sort={sort} onSort={setSort} />
      ) : tab === "map" ? null : (
        <div className="chartPane flex min-h-0 flex-1 flex-col gap-1.5">
          <Bar className="chartBar gap-x-3">
            <InlineField label="グラフの種類">
              <NativeSelect size="sm" value={chart.kind} onChange={(e) => setSpec(switchKind(chart, e.target.value as ChartSpec["kind"], kinds))}>
                {CHART_KINDS.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
              </NativeSelect>
            </InlineField>
            {isMoreKind(chart.kind) ? (
              <MoreColumns kind={chart.kind} columns={r.columns} kindOf={(c) => kinds[r.columns.indexOf(c)]} value={colsOf(chart, r.columns)}
                onChange={(v) => setChart(specOfCols(v, r.columns))} />
            ) : <>
            <InlineField label={chart.kind === "bar" || chart.kind === "pie" ? "項目" : chart.kind === "heat" ? "日時" : "横軸"}>
              <NativeSelect size="sm" value={chart.x} onChange={(e) => setChart({ x: Number(e.target.value) })}>{colOptions()}</NativeSelect>
            </InlineField>
            {chart.kind !== "hist" ? (
              <InlineField label="値">
                <NativeSelect size="sm" value={chart.ys[0] ?? -1} onChange={(e) => setChart({ ys: [Number(e.target.value)] })}>
                  {chart.kind !== "scatter" ? <NativeSelectOption value={-1}>件数</NativeSelectOption> : null}{colOptions((k) => k === "number")}
                </NativeSelect>
              </InlineField>
            ) : null}
            {chart.kind === "line" || chart.kind === "area" || chart.kind === "scatter" || chart.kind === "bar" ? (
              <InlineField label="色分け">
                <NativeSelect size="sm" value={chart.color} onChange={(e) => setChart({ color: Number(e.target.value) })}>
                  <NativeSelectOption value={-1}>なし</NativeSelectOption>{colOptions((k) => k !== "number")}
                </NativeSelect>
              </InlineField>
            ) : null}
            </>}
            <Note title={isMoreKind(chart.kind) ? MORE_HINT[chart.kind] : undefined}>{chart.kind === "scatter" || chart.kind === "line" || chart.kind === "area" ? "ドラッグで範囲を選択。" : "印をクリックでその行を選択。"}Shift・Ctrl で追加</Note>
            <span className="ml-auto" />
            <ChartLookButton kind={chart.kind} value={chart} onChange={(v) => setSpec({ ...chart, colors: v.colors, legend: v.legend, opts: v.opts })}
              model={() => build(r.columns, r.rows, view, chart)} />
          </Bar>
          <Chart columns={r.columns} rows={r.rows} view={view} spec={chart} selected={sel} onSelect={onSelect} />
        </div>
      )}
    </>
  );
}

// ---- 画面 --------------------------------------------------------------------------------------

/** 上の切り替え（SQL・SPARQL・簡易集計）の値。 */
const modeKey = (m: typeof st.mode.value) => (m === "builder" || m === "links" ? "easy" : m);

/** たたんだ入力欄: 問いを 1 行で。押すと開く。 */
function FoldedInput({ onOpen }: { onOpen: () => void }) {
  const text = st.currentSql().replace(/\s+/g, " ");
  const names = new Set(allTables().map((t) => t.name.toUpperCase()));
  return (
    <button type="button" className="foldedInput flex w-full min-w-0 items-center gap-2 rounded-md border border-input bg-surface px-2.5 py-1.5 text-left shadow-xs outline-none hover:border-ring focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
      aria-expanded={false} title="入力欄を開く" onClick={onOpen}>
      <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 overflow-hidden font-mono text-[13px] text-ellipsis whitespace-nowrap">
        {text ? (st.lang.value === "sparql" ? sparqlPieces(text) : pieces(text, names)).map(([k, v], i) => <span key={i} className={TOKEN[k]}>{v}</span>) : <span className="text-muted-foreground">（問いなし）</span>}
      </span>
      <span className="shrink-0 text-xs text-muted-foreground">クリックで入力欄を開く</span>
    </button>
  );
}

const SIDE_LABEL: Record<st.SideTab, string> = { data: "データ", layers: "レイヤー", analysis: "分析" };

export function SqlView({ showGraph }: { showGraph: () => void }) {
  const area = useRef<HTMLTextAreaElement>(null);
  const sparql = st.lang.value === "sparql";
  const insert = (text: string) => {
    if (st.mode.value === "flow") {
      // 表は図に置く。列は、部品の設定で選ぶ
      if (allTables().some((t) => t.name === text)) void part(() => import("./flow/state")).then((m) => { st.folded.value = false; m.place({ kind: "table", table: text }, null, null); }, () => {});
      else status("列は、図の部品を押して右の設定で選択");
      return;
    }
    st.mode.value = sparql ? "sparql" : "sql";
    const target = sparql ? st.sparql : st.sql;
    const a = area.current;
    const v = target.value;
    const [s, e] = a ? [a.selectionStart, a.selectionEnd] : [v.length, v.length];
    st.folded.value = false;
    target.value = v.slice(0, s) + text + v.slice(e);
    requestAnimationFrame(() => { a?.focus(); a?.setSelectionRange(s + text.length, s + text.length); });
  };
  const asked = st.askedParameters.value;
  const aoiNames = sparql ? [] : aoiParams(st.currentSql()).list;
  const mode = st.mode.value;
  const busy = st.running.value;
  const side = st.sideTab.value;
  const onMap = st.resultTab.value === "map";
  const folded = onMap && st.folded.value;
  // 見えている入力欄が替わった: リファレンスの「例を入れる」先を見直す
  useEffect(() => { fieldTick.value += 1; }, [folded]);
  return (
    <div className={cn("sqlLayout grid min-h-0 min-w-0 flex-1", side === "analysis" ? "wide grid-cols-[440px_minmax(0,1fr)]" : "grid-cols-[300px_minmax(0,1fr)]")}>
      <aside className="sqlSide flex min-h-0 flex-col border-r bg-surface">
        <Tabs value={side} onValueChange={(v) => st.showSide(v as st.SideTab)} className="px-3 pt-2.5 pb-1.5">
          <TabsList className="sideTabs w-full" aria-label="左の欄">
            {Object.entries(SIDE_LABEL).map(([k, l]) => <TabsTrigger key={k} value={k}>{l}</TabsTrigger>)}
          </TabsList>
        </Tabs>
        {side === "data" ? (
          <>
            <WorkBox />
            <NotesBox />
            {sparql ? <SparqlNav insert={insert} /> : <TableList insert={insert} />}
          </>
        ) : <MapSide tab={side} />}
      </aside>
      <section className="sqlMain flex min-h-0 min-w-0 flex-col gap-2 overflow-x-hidden overflow-y-auto px-3 py-2.5">
        <Bar className="sqlBar gap-2">
          <ToggleGroup type="single" variant="outline" size="sm" value={modeKey(mode)} aria-label="入力方法" onValueChange={(v) => {
            st.folded.value = false; // 今の入力方法をもう一度押したとき（v は空）も、たたんだ欄を開く
            if (v === "easy") st.mode.value = sparql ? "links" : "builder";
            else if (v) st.mode.value = v as "sql" | "sparql" | "flow";
          }}>
            <ToggleGroupItem value="sql" className="px-3">SQL</ToggleGroupItem>
            <ToggleGroupItem value="sparql" className="px-3">SPARQL</ToggleGroupItem>
            <ToggleGroupItem value="easy" className="px-3">簡易集計</ToggleGroupItem>
            <ToggleGroupItem value="flow" className="px-3">組み立て</ToggleGroupItem>
          </ToggleGroup>
          <Button size="sm" className="primary" disabled={busy || !st.currentSql()} onClick={() => void st.run()} title="Ctrl+Enter"><PlayIcon />実行</Button>
          <Button variant="outline" size="sm" disabled={busy || !st.currentSql()} onClick={() => void st.showPlan()} title="サーバーへ送る条件・取得する列・件数を、取得せずに確認"><ScrollTextIcon />読み込み計画</Button>
          <HistoryButton focusEditor={() => { const a = area.current; a?.focus(); a?.setSelectionRange(a.value.length, a.value.length); }} />
          <ReferenceButton size="sm" area={() => { st.folded.value = false; return area.current; }} />
          {busy ? <Button variant="outline" size="sm" onClick={st.cancel}><XIcon />取消</Button> : null}
          {st.progress.value ? <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"><Spinner className="size-3.5 text-primary" />{st.progress.value}</span> : null}
          <div className="ml-auto flex items-center gap-2">
            <InlineField label="表ごとの上限" title="1 つの表から取得する行の上限。超えた場合は中止（読み込み条件か WHERE で絞り込み）">
              <NativeSelect size="sm" value={st.tableLimit.value} onChange={(e) => { st.tableLimit.value = Number(e.target.value); }}>
                <NativeSelectOption value={10000}>10,000 行</NativeSelectOption>
                <NativeSelectOption value={100000}>100,000 行</NativeSelectOption>
                <NativeSelectOption value={300000}>300,000 行</NativeSelectOption>
              </NativeSelect>
            </InlineField>
            <Button variant="outline" size="sm" disabled={busy} onClick={() => void refreshWork()}
              title={work.value ? "作業データの表は、サーバーで変更された行のみ再取得（他の表は取得済みの結果を破棄）" : `取得済みの結果（${st.cacheMinutes.value} 分保持）を破棄し、次の実行でサーバーから再取得`}><RefreshCwIcon />最新を取得</Button>
          </div>
        </Bar>
        {dash.sqlEdit.value ? (
          <Notice className="dashEditing">
            <span className="mr-2">ダッシュボードのパネル「{dash.sqlEdit.value.title}」を編集中。問いを修正して実行し、「パネルに反映」でパネルに戻す</span>
            <span className="mt-1 inline-flex gap-1.5">
              <Button id="btnTakeToPanel" size="xs" onClick={() => dash.takeFromSql()}>パネルに反映</Button>
              <Button variant="outline" size="xs" onClick={() => dash.cancelSqlEdit()}>反映せずに戻る</Button>
            </span>
          </Notice>
        ) : null}
        {/* 開いたら、続けて打てるように入力欄へ */}
        {folded ? <FoldedInput onOpen={() => { st.folded.value = false; requestAnimationFrame(() => area.current?.focus()); }} /> : null}
        {/* たたんでも消さない（打った跡（Ctrl+Z）とカーソルの位置を残す） */}
        <div className={cn("sqlInput relative flex flex-col gap-2", folded && "hidden")}>
          {mode === "builder" || mode === "links" ? (
            <ToggleGroup type="single" variant="outline" size="sm" className="seg sub" value={mode} aria-label="簡易集計の種類" onValueChange={(v) => { if (v) st.mode.value = v as "builder" | "links"; }}>
              <ToggleGroupItem value="builder" className="px-3 text-xs">表で集計（SQL）</ToggleGroupItem>
              <ToggleGroupItem value="links" className="px-3 text-xs">つながりで集計（SPARQL）</ToggleGroupItem>
            </ToggleGroup>
          ) : null}
          {mode === "sql" || mode === "sparql" ? <Editor area={area} room={onMap} /> : mode === "flow" ? <FlowBuilder room={onMap} /> : mode === "builder" ? <BuilderForm /> : <LinkBuilder />}
          {onMap ? <Button variant="secondary" size="xs" className="foldInput absolute top-1.5 right-1.5 z-[2]" title="入力欄を 1 行に折りたたみ、地図を広く表示" onClick={() => { st.folded.value = true; }}><ChevronUpIcon />折りたたむ</Button> : null}
        </div>
        {asked.length ? (
          <div className="params flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <span className="text-xs text-muted-foreground">値</span>
            {asked.map((name) => (
              <span key={name} className="inline-flex items-center gap-1.5">
                <label className="inline-flex items-center gap-1.5 font-mono text-xs">:{name}
                  <Input className="h-7 w-44 text-xs" value={st.values.value[name] ?? ""} placeholder={aoiNames.includes(name) ? "すべて" : undefined}
                    onChange={(e) => { st.values.value = { ...st.values.value, [name]: e.target.value }; }} onKeyDown={(e) => { if (e.key === "Enter") void st.run(); }} />
                </label>
                {aoiNames.includes(name) ? <AoiValue name={name} value={st.values.value[name] ?? ""} onChange={(v) => { st.values.value = { ...st.values.value, [name]: v }; }} /> : null}
              </span>
            ))}
          </div>
        ) : null}
        {st.error.value ? <Notice quiet tone="bad"><span>{st.error.value}<FixButton error={st.error.value} lang={st.lang.value} /></span></Notice> : null}
        <Results showGraph={showGraph} />
      </section>
    </div>
  );
}
