// SQL・SPARQL の画面の左上: 作業データ（.sqlite）と分析ノート（.json）。
import { signal } from "@preact/signals";
import { status, modal } from "../../core/esri.js";
import { el } from "../../core/util.js";
import { work, workLabel } from "../../work/store";
import { NoteError, chartFromNote, chartToNote, noteJson, parseNote, type Note, type NoteAnalysis, type NoteEntry } from "../../notes/note";
import { missingColumns } from "../../map/spec";
import { views } from "../views";
import * as ms from "../map/state";
import * as ctl from "../map/ctl";
import * as an from "../map/analysis";
import * as st from "./state";
import { closeWork, openWork, saveWork } from "./work";
import { autoSpec } from "./Chart";

// ---- 作業データ ----------------------------------------------------------------------------------

export function WorkBox() {
  const w = work.value;
  return (
    <div class="sideBox" aria-label="作業データ">
      <h3>作業データ</h3>
      {w ? <div class="note on" title="この表はサーバーに聞かずに、このファイルの行を使う">{workLabel(w)}</div>
        : <p class="note">読んだ表を .sqlite に保存すると、次はサーバーに聞かずに続きから分析できる。</p>}
      <div class="btns">
        <button type="button" class="small" disabled={st.running.value} onClick={() => void saveWork()}>保存…</button>
        <label class="button small" title="保存した作業データ（.sqlite）を開く">開く…
          <input type="file" accept=".sqlite,.sqlite3,.db,application/vnd.sqlite3" class="hidden" onChange={(e) => {
            const input = e.target as HTMLInputElement;
            const f = input.files?.[0];
            input.value = "";
            if (f) void openWork(f);
          }} />
        </label>
        {w ? <button type="button" class="small" onClick={closeWork}>閉じる</button> : null}
      </div>
    </div>
  );
}

// ---- 分析ノート ----------------------------------------------------------------------------------

export const note = signal<Note | null>(null);
/** 実行している項目の番号。 */
const runningEntry = signal<number | null>(null);

const p2 = (n: number) => String(n).padStart(2, "0");
const fileStamp = (d = new Date()) => `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}_${p2(d.getHours())}${p2(d.getMinutes())}`;

function firstLine(text: string): string {
  const comment = /^\s*(?:--|#)\s*(.+)$/m.exec(text);
  if (comment) return comment[1].trim().slice(0, 60);
  return "";
}

/** 今の結果（とその見せ方）をノートに足す。view を省くと、表かグラフの今の見せ方。 */
export async function addToNote(view?: NoteEntry["view"]): Promise<void> {
  const r = st.result.value;
  if (!r) {
    status("ノートに足す結果がない（先に実行する）", "warn");
    return;
  }
  const n = note.value;
  const input = el("input", { type: "text", value: firstLine(r.sql) || `問い ${(n?.entries.length ?? 0) + 1}`, style: "width: 100%" }) as HTMLInputElement;
  const ok = await modal("分析ノートに足す", [
    el("p", { text: "問いと値、見せ方（表・グラフ・地図の決め方）をノートに足す。行は入れない（開いたときに読み直す）。" }),
    el("label", { class: "lab" }, "題名 ", input),
  ], [{ label: "やめる", value: null }, { label: "足す", value: true, cls: "primary" }]);
  if (!ok) return;
  const shown = view ?? st.resultTab.value;
  const spec = st.chartSpec.value ?? (shown === "chart" ? autoSpec(r.columns, r.rows) : null);
  const asked = r.lang === "sql" ? st.askedParameters.value : [];
  const entry: NoteEntry = {
    title: input.value.trim() || `問い ${(n?.entries.length ?? 0) + 1}`,
    lang: r.lang,
    text: r.sql,
    values: Object.fromEntries(asked.map((k) => [k, st.values.value[k] ?? ""])),
    view: shown,
    chart: spec ? chartToNote(spec, r.columns) : null,
    map: ms.layers.value.filter((l) => l.data.at === r.at).map((l) => l.spec),
  };
  const analysis = an.forNote(entry.map.map((m) => m.name));
  if (analysis) entry.analysis = analysis as unknown as NoteAnalysis;
  note.value = { title: n?.title ?? "分析ノート", savedAt: n?.savedAt ?? "", entries: [...(n?.entries ?? []), entry] };
  status(`ノートに「${entry.title}」を足した（${note.value.entries.length} 件）。ファイルに残すには「保存」`);
}

export function saveNote(): void {
  const n = note.value;
  if (!n?.entries.length) return;
  const saved = { ...n, savedAt: new Date().toISOString() };
  note.value = saved;
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([noteJson(saved)], { type: "application/json" }));
  a.download = `分析ノート_${fileStamp()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export async function openNote(file: File): Promise<void> {
  try {
    const problems: string[] = [];
    const n = parseNote(await file.text(), problems);
    note.value = n;
    status(`分析ノートを開いた: ${file.name}（${n.entries.length} 件）${problems.length ? `。${problems.join("、")}` : ""}`, problems.length ? "warn" : "ok");
  } catch (e) {
    status(`分析ノートを開けない: ${e instanceof NoteError ? e.message : (e as Error).message}`, "bad");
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
    await st.run();
    const r = st.result.value;
    if (!r || r.sql !== e.text.trim() || st.error.value) return;
    const chart = e.chart ? chartFromNote(e.chart, r.columns) : null;
    if (e.chart && !chart) status(`「${e.title}」のグラフの列が結果にないので、グラフは決め直した`, "warn");
    st.chartSpec.value = chart;
    st.resultTab.value = e.view === "chart" ? "chart" : "table";
    let added = 0;
    for (const spec of e.map) {
      const missing = missingColumns(spec, r.columns);
      if (missing.length) {
        status(`地図の層「${spec.name}」の列が結果にない: ${missing.join("、")}`, "warn");
        continue;
      }
      const same = ms.layers.value.find((l) => l.spec.name === spec.name);
      if (same) ms.removeLayer(same.id);
      ms.addLayer({ ...spec }, ms.dataOf(r));
      added++;
    }
    if (added) ctl.fitWhenReady();
    const analysis = e.analysis && added ? an.fromNote(e.analysis) : null;
    if (analysis) {
      an.params.value = analysis;
      an.sideTab.value = "analysis";
      views.show("map");
      await an.run();
    } else if (e.view === "map" && added) views.show("map");
    else if (views.current !== "sql") views.show("sql");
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
    <div class="sideBox" aria-label="分析ノート">
      <h3>分析ノート{n ? `（${n.entries.length}）` : ""}</h3>
      {!n?.entries.length ? <p class="note">結果の「ノートに足す」で、問いと見せ方を並べて残せる（.json）。</p> : (
        <ol class="entries">
          {n.entries.map((e, i) => (
            <li key={i} class={runningEntry.value === i ? "busy" : ""}>
              <button type="button" class="link" title={`${e.lang === "sparql" ? "SPARQL" : "SQL"}・${VIEW_LABEL[e.view]}で見る。押すと実行`} disabled={st.running.value} onClick={() => void runEntry(i)}>{e.title}</button>
              <span class="kind">{e.lang === "sparql" ? "SPARQL" : "SQL"}・{e.analysis && an.AN_ORDER.includes(e.analysis.kind as an.AnKind) ? an.AN_LABEL[e.analysis.kind as an.AnKind] : `${VIEW_LABEL[e.view]}${e.map.length && e.view !== "map" ? "・地図" : ""}`}</span>
              <button type="button" class="icon" title="上へ" onClick={() => moveEntry(i, -1)}>↑</button>
              <button type="button" class="icon" title="外す" onClick={() => removeEntry(i)}>×</button>
            </li>
          ))}
        </ol>
      )}
      <div class="btns">
        <button type="button" class="small" disabled={!st.result.value} onClick={() => void addToNote()}>ノートに足す</button>
        <button type="button" class="small" disabled={!n?.entries.length} onClick={saveNote}>保存</button>
        <label class="button small">開く…
          <input type="file" accept=".json,application/json" class="hidden" onChange={(e) => {
            const input = e.target as HTMLInputElement;
            const f = input.files?.[0];
            input.value = "";
            if (f) void openNote(f);
          }} />
        </label>
        {n ? <button type="button" class="small" title="ノートを空にする（ファイルは消えない）" onClick={() => { note.value = null; }}>閉じる</button> : null}
      </div>
    </div>
  );
}
