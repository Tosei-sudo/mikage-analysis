// SQL・地図の画面の左上（「データ」のタブ）: 作業データ（.sqlite）と分析ノート（.json）。
import { signal } from "@preact/signals-react";
import { status, modal } from "../../core/esri.js";
import { el } from "../../core/util.js";
import { usedTables } from "../../core/classification";
import { fileStamp, saveText } from "../../export/save";
import { work, workLabel } from "../../work/store";
import { NoteError, chartFromNote, chartToNote, noteJson, parseNote, type Note, type NoteAnalysis, type NoteEntry } from "../../notes/note";
import { missingColumns } from "../../map/spec";
import { views } from "../views";
import * as ms from "../map/state";
import * as ctl from "../map/ctl";
import * as an from "../map/analysis";
import * as st from "./state";
import { closeWork, openWork, saveWork } from "./work";
import { autoSpec } from "./chart-model";
import { LinkButton } from "./parts";
import { ArrowUpIcon, FolderOpenIcon, LayoutDashboardIcon, NotebookPenIcon, SaveIcon, XIcon } from "lucide-react";
import * as dash from "../../dash/state";
import { panelFromEntry, panelId } from "../../dash/model";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Bar, Note as Hint, Section } from "@/components/app";

// ---- 作業データ ----------------------------------------------------------------------------------

/** 左の欄の小さなファイルの入口（「開く…」）。ボタンの見た目のラベルの中に、隠したファイルの入力。 */
function OpenFile({ accept, title, onFile }: { accept: string; title?: string; onFile: (f: File) => void }) {
  return (
    <Button asChild variant="outline" size="xs" title={title}>
      <label className="cursor-pointer"><FolderOpenIcon />開く…
        <input type="file" accept={accept} className="hidden" onChange={(e) => {
          const input = e.target;
          const f = input.files?.[0];
          input.value = "";
          if (f) onFile(f);
        }} />
      </label>
    </Button>
  );
}

export function WorkBox() {
  const w = work.value;
  return (
    <Section title="作業データ" label="作業データ" className="sideBox">
      {w ? <div className="note on rounded bg-accent px-1.5 py-0.5 text-xs text-accent-foreground" title="この表はサーバーから取得せず、このファイルの行を使用">{workLabel(w)}</div>
        : <Hint>取得した表を .sqlite に保存すると、次回はサーバーから取得せずに続きの分析が可能</Hint>}
      <Bar className="btns mt-1.5 gap-1">
        <Button variant="outline" size="xs" disabled={st.running.value} onClick={() => void saveWork()}><SaveIcon />保存…</Button>
        <OpenFile accept=".sqlite,.sqlite3,.db,application/vnd.sqlite3" title="保存した作業データ（.sqlite）を開く" onFile={(f) => void openWork(f)} />
        {w ? <Button variant="ghost" size="xs" onClick={closeWork}>閉じる</Button> : null}
      </Bar>
    </Section>
  );
}

// ---- 分析ノート ----------------------------------------------------------------------------------

export const note = signal<Note | null>(null);
/** 実行している項目の番号。 */
const runningEntry = signal<number | null>(null);


function firstLine(text: string): string {
  const comment = /^\s*(?:--|#)\s*(.+)$/m.exec(text);
  if (comment) return comment[1].trim().slice(0, 60);
  return "";
}

/** 今の結果（とその見せ方）をノートに足す。view を省くと、今の見せ方（表・グラフ・地図）。 */
export async function addToNote(view?: NoteEntry["view"]): Promise<void> {
  const r = st.result.value;
  if (!r) {
    status("ノートに追加する結果なし。先に実行", "warn");
    return;
  }
  const n = note.value;
  const input = el("input", { type: "text", value: firstLine(r.sql) || `問い ${(n?.entries.length ?? 0) + 1}`, style: "width: 100%" }) as HTMLInputElement;
  const ok = await modal("分析ノートに追加", [
    el("p", { text: "問いと値、表示方法（表・グラフ・地図の設定）をノートに追加。行の保存なし（開くときに再取得）" }),
    el("label", { class: "lab" }, "題名 ", input),
  ], [{ label: "取消", value: null }, { label: "追加", value: true, cls: "primary" }]);
  if (!ok) return;
  let shown = view ?? st.resultTab.value;
  // 地図で見せないなら、レイヤーは自分で決めたものだけ
  const map = ms.specsOf(r, { chosen: shown !== "map" });
  if (shown === "map" && !map.length) shown = "table";
  const spec = st.chartSpec.value ?? (shown === "chart" ? autoSpec(r.columns, r.rows) : null);
  const asked = r.lang === "sql" ? st.askedParameters.value : [];
  const entry: NoteEntry = {
    title: input.value.trim() || `問い ${(n?.entries.length ?? 0) + 1}`,
    lang: r.lang,
    text: r.sql,
    values: Object.fromEntries(asked.map((k) => [k, st.values.value[k] ?? ""])),
    view: shown,
    chart: spec ? chartToNote(spec, r.columns) : null,
    map,
  };
  const analysis = an.forNote(entry.map.map((m) => m.name));
  if (analysis) entry.analysis = analysis as unknown as NoteAnalysis;
  note.value = { title: n?.title ?? "分析ノート", savedAt: n?.savedAt ?? "", entries: [...(n?.entries ?? []), entry] };
  status(`ノートに「${entry.title}」を追加（${note.value.entries.length} 件）。ファイルに残すには「保存」`);
}

export function saveNote(): void {
  const n = note.value;
  if (!n?.entries.length) return;
  const saved = { ...n, savedAt: new Date().toISOString() };
  note.value = saved;
  const used = usedTables(saved.entries.flatMap((e) => st.tablesIn(e.lang, e.text)).map((t) => t.name));
  saveText(`分析ノート_${fileStamp()}.json`, noteJson(saved), "application/json", { what: "web-note", used, count: saved.entries.length });
}

export async function openNote(file: File): Promise<void> {
  try {
    const problems: string[] = [];
    const n = parseNote(await file.text(), problems);
    note.value = n;
    status(`分析ノートを読み込み: ${file.name}（${n.entries.length} 件）${problems.length ? `。${problems.join("、")}` : ""}`, problems.length ? "warn" : "ok");
  } catch (e) {
    status(`分析ノートの読み込みに失敗: ${e instanceof NoteError ? e.message : (e as Error).message}`, "bad");
  }
}

/** ノートの項目を実行し、残した見せ方で出す。 */
export async function runEntry(i: number): Promise<void> {
  const e = note.value?.entries[i];
  if (!e || st.running.value) return;
  runningEntry.value = i;
  try {
    st.mode.value = e.lang === "sparql" ? "sparql" : "sql";
    if (e.lang === "sparql") st.sparql.value = e.text;
    else st.sql.value = e.text;
    st.values.value = { ...st.values.value, ...e.values };
    const shown = await ms.withoutFollow(async () => {
      await st.run();
      const r = st.result.value;
      if (!r || r.sql !== e.text.trim() || st.error.value) return null;
      const chart = e.chart ? chartFromNote(e.chart, r.columns) : null;
      if (e.chart && !chart) status(`「${e.title}」のグラフの列が結果にないため、グラフを再設定`, "warn");
      st.chartSpec.value = chart;
      const specs = e.map.filter((spec) => {
        const missing = missingColumns(spec, r.columns);
        if (missing.length) status(`地図のレイヤー「${spec.name}」の列が結果になし: ${missing.join("、")}`, "warn");
        return !missing.length;
      });
      if (specs.length) {
        ctl.fitWhenReady();
        ms.showSpecs(specs, r);
      }
      return specs;
    });
    if (!shown) return;
    if (views.current !== "sql") views.show("sql");
    const analysis = e.analysis && shown.length ? an.fromNote(e.analysis) : null;
    if (analysis) an.params.value = analysis;
    st.showResult(shown.length && (analysis || e.view === "map") ? "map" : e.view === "chart" ? "chart" : "table");
    if (st.resultTab.value === "map") st.showSide(analysis ? "analysis" : "layers");
    if (analysis) await an.run();
  } finally {
    runningEntry.value = null;
  }
}

function removeEntry(i: number): void {
  const n = note.value;
  if (!n) return;
  note.value = { ...n, entries: n.entries.filter((_x, k) => k !== i) };
}

function moveEntry(i: number, by: -1 | 1): void {
  const n = note.value;
  if (!n) return;
  const list = [...n.entries];
  const j = i + by;
  if (j < 0 || j >= list.length) return;
  [list[i], list[j]] = [list[j], list[i]];
  note.value = { ...n, entries: list };
}

const VIEW_LABEL = { table: "表", chart: "グラフ", map: "地図" } as const;

export function NotesBox() {
  const n = note.value;
  return (
    <Section title={`分析ノート${n ? `（${n.entries.length}）` : ""}`} label="分析ノート" className="sideBox">
      {!n?.entries.length ? <Hint>結果の「ノートに追加」で、問いと表示方法を .json に保存可能</Hint> : (
        <ol className="entries flex max-h-40 list-decimal flex-col overflow-auto pl-5 text-xs marker:text-muted-foreground">
          {n.entries.map((e, i) => (
            <li key={i} className={cn("py-px", runningEntry.value === i && "busy")}>
              <div className="flex items-center gap-1">
                <LinkButton className="flex-1 overflow-hidden text-ellipsis whitespace-nowrap" title={`${e.lang === "sparql" ? "SPARQL" : "SQL"}・${VIEW_LABEL[e.view]}で表示。クリックで実行`} disabled={st.running.value} onClick={() => void runEntry(i)}>
                  {e.title}{runningEntry.value === i ? " …" : ""}
                </LinkButton>
                <span className="kind text-[11px] whitespace-nowrap text-muted-foreground">{e.lang === "sparql" ? "SPARQL" : "SQL"}・{e.analysis && an.AN_ORDER.includes(e.analysis.kind as an.AnKind) ? an.AN_LABEL[e.analysis.kind as an.AnKind] : `${VIEW_LABEL[e.view]}${e.map.length && e.view !== "map" ? "・地図" : ""}`}</span>
                <Button variant="ghost" size="icon-xs" className="text-muted-foreground" title="ダッシュボードに追加" aria-label="ダッシュボードに追加" onClick={() => { dash.adding.value = { panel: panelFromEntry(e, panelId()), fromResult: false }; }}><LayoutDashboardIcon /></Button>
                <Button variant="ghost" size="icon-xs" className="text-muted-foreground" title="上へ" aria-label="上へ" onClick={() => moveEntry(i, -1)}><ArrowUpIcon /></Button>
                <Button variant="ghost" size="icon-xs" className="text-muted-foreground" title="削除" aria-label="削除" onClick={() => removeEntry(i)}><XIcon /></Button>
              </div>
            </li>
          ))}
        </ol>
      )}
      <Bar className="btns mt-1.5 gap-1">
        <Button variant="outline" size="xs" disabled={!st.result.value} onClick={() => void addToNote()}><NotebookPenIcon />ノートに追加</Button>
        <Button variant="outline" size="xs" disabled={!n?.entries.length} onClick={saveNote}><SaveIcon />保存</Button>
        <OpenFile accept=".json,application/json" onFile={(f) => void openNote(f)} />
        {n ? <Button variant="ghost" size="xs" title="ノートを閉じる（ファイルは残る）" onClick={() => { note.value = null; }}>閉じる</Button> : null}
      </Bar>
    </Section>
  );
}
