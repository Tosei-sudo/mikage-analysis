// SQL の画面: 左に表の一覧（列・読み込み条件）と例、まん中に SQL（またはかんたん集計）と値、下に結果（表・グラフ）。
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { S } from "../../core/data.js";
import { fit, refresh, select } from "../../graph/graph.js";
import { status } from "../../core/esri.js";
import { browserClient } from "../../sql/client";
import type { Column } from "../../sql/engine";
import { conditionProblem, esriColumns, Table } from "../../sql/esri-read";
import { AGGREGATES, Builder, JOIN_TYPES, aliases, buildSql, examples, newFigure, newJoin, suggestJoin } from "../../sql/builder";
import { csvText, tsvText } from "../../sql/csv";
import { AnalysisError } from "../../sql/engine";
import { Chart, ChartSpec, autoSpec, columnKinds } from "./Chart";
import { chartPng, chartPptx } from "./chart-export";
import { fileStamp, saveCsv, saveText } from "../../export/save";
import { ResultTable, viewOf } from "./ResultTable";
import { candidates, guessColumns, pieces } from "./words";
import { sparqlCandidates, sparqlPieces } from "./sparql-words";
import { LinkBuilder, SparqlNav, sparqlToGraph } from "./SparqlParts";
import { turtle } from "../../sparql/results";
import * as st from "./state";
import { refresh as refreshWork } from "./work";
import { NotesBox, WorkBox, addToNote } from "./Side";
import { work } from "../../work/store";
import * as ms from "../map/state";

/** 表の列（聞いたもの、なければ MIKAGE の表の定義からの見込み）。 */
function columnsFor(t: Table): Column[] {
  return st.columnsOf.value[t.name] ?? guessColumns(t);
}
function allTables() {
  return [...st.tables.value.map((t) => ({ name: t.name, title: t.title, columns: columnsFor(t) })), ...st.LOCAL_TABLES];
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
        status(`${t.name} の列を読めない: ${(e as Error).message}`, "warn");
      }
    }
  };
  const cond = st.conditions.value;
  return (
    <nav class="sqlNav">
      <h3>設定ファイルの表（{list.length}）</h3>
      <div class="find"><input type="search" placeholder="表を探す" value={filter} onInput={(e) => setFilter((e.target as HTMLInputElement).value)} /></div>
      {!list.length ? <p class="note pad">設定ファイルを開くと、読める表がここに並ぶ。</p> : null}
      {shown.map((t) => (
        <div key={t.name} class={`tbl${open === t.name ? " open" : ""}`}>
          <div class="tblRow">
            <button type="button" class="twist" aria-expanded={open === t.name} title="列と読み込み条件" onClick={() => expand(t)}>{open === t.name ? "▾" : "▸"}</button>
            <button type="button" class="link name" title="SQL に入れる" onClick={() => insert(t.name)}>{t.name}</button>
            {cond[t.name] ? <span class="flag" title={`読み込み条件: ${cond[t.name]}`}>条件</span> : null}
          </div>
          <div class="sub">{t.title}</div>
          {open === t.name ? (
            <div class="cols">
              <label class="lab">読み込み条件（サーバーの WHERE。この表はいつもこれで絞る）
                <input type="text" value={cond[t.name] ?? ""} placeholder="例: CREATED_DATE >= DATE '2026-11-01'"
                  onChange={(e) => { st.conditions.value = { ...cond, [t.name]: (e.target as HTMLInputElement).value.trim() }; }} />
              </label>
              {cond[t.name] && conditionProblem(cond[t.name]) ? <div class="err">{conditionProblem(cond[t.name])}</div> : null}
              {t.where ? <div class="note">設定ファイルの where: <code>{t.where}</code></div> : null}
              <ul>
                {columnsFor(t).map((c) => (
                  <li key={c.name}><button type="button" class="link" onClick={() => insert(c.name)}>{c.name}</button> <small>{[c.alias, c.type === "TEXT" ? "" : c.type].filter(Boolean).join("・")}</small></li>
                ))}
              </ul>
              {!st.columnsOf.value[t.name] ? <p class="note">（MIKAGE の表の定義からの見込み。レイヤーの情報を読めば実際の列になる）</p> : null}
            </div>
          ) : null}
        </div>
      ))}
      <h3>このページの表</h3>
      {st.LOCAL_TABLES.map((t) => (
        <div key={t.name} class="tbl">
          <div class="tblRow"><button type="button" class="link name" onClick={() => insert(t.name)}>{t.name}</button></div>
          <div class="sub">{t.title}（{t.columns.map((c) => c.name).join(", ")}）</div>
        </div>
      ))}
      <Examples />
    </nav>
  );
}

function Examples() {
  const list = useMemo(() => examples(st.tables.value), [st.tables.value]);
  if (!list.length) return null;
  return (
    <>
      <h3>例</h3>
      {list.map((x) => (
        <button key={x.name} type="button" class="example" onClick={() => {
          st.sql.value = x.sql;
          if (x.builder) st.builder.value = x.builder;
          st.mode.value = "sql";
        }}>{x.name}</button>
      ))}
    </>
  );
}

// ---- SQL の入力 --------------------------------------------------------------------------------

function Editor({ area }: { area: { current: HTMLTextAreaElement | null } }) {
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
    <div class="editorWrap">
      <div class="editor">
        <pre ref={pre} aria-hidden="true">{parts.map(([k, v], i) => (k === "plain" ? v : <span key={i} class={`t-${k}`}>{v}</span>))}</pre>
        <textarea ref={area} spellcheck={false} value={text} aria-label={sparql ? "SPARQL" : "SQL"}
          placeholder={sparql ? "SELECT ?地域 ?名前 WHERE { ?地域 a 種類:地域 ; rdfs:label ?名前 }（左の種類・関係を押すと入る。Ctrl+Enter で実行）"
            : "SELECT … FROM 表 WHERE …（左の表の名前を押すと入る。Ctrl+Enter で実行）"}
          onInput={(e) => { const a = e.currentTarget as HTMLTextAreaElement; target.value = a.value; setCaret(a.selectionStart); setHide(false); }}
          onKeyUp={(e) => setCaret((e.currentTarget as HTMLTextAreaElement).selectionStart)}
          onClick={(e) => setCaret((e.currentTarget as HTMLTextAreaElement).selectionStart)}
          onScroll={sync}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); void st.run(); return; }
            if (e.key === "Tab" && sugg.items.length) { e.preventDefault(); accept(sugg.items[0].text); return; }
            if (e.key === "Escape") setHide(true);
            if (e.key === " " && e.ctrlKey) { e.preventDefault(); setHide(false); }
          }} />
      </div>
      <div class="sugg" aria-live="polite">
        {sugg.items.length ? <span class="note">候補（Tab で 1 つ目）:</span> : sparql
          ? <span class="note">Ctrl+Enter で実行。接頭辞（種類: 関係: 属性: 地域: など）の宣言は書かなくてよい。読むだけ（SELECT・ASK・CONSTRUCT・DESCRIBE）。</span>
          : <span class="note">Ctrl+Enter で実行。:名前 と書くと、実行のときに値を聞く。</span>}
        {sugg.items.map((c) => <button key={c.kind + c.text} type="button" class={`small k-${c.kind}`} title={c.note} onClick={() => accept(c.text)}>{c.text}</button>)}
      </div>
    </div>
  );
}

// ---- かんたん集計 ------------------------------------------------------------------------------

function BuilderForm() {
  const b = st.builder.value;
  const set = (patch: Partial<Builder>) => { st.builder.value = { ...b, ...patch }; };
  const list = st.tables.value;
  const tableOf = (name: string) => list.find((t) => t.name === name);
  const al = aliases(b);
  const colsOfAlias = (a: string) => { const t = tableOf(al.find(([x]) => x === a)?.[1] ?? ""); return t ? columnsFor(t) : []; };
  const allCols = al.flatMap(([a]) => colsOfAlias(a).map((c) => `${a}.${c.name}`));
  let preview = "";
  let problem = "";
  try { preview = b.table ? buildSql(b) : ""; } catch (e) { problem = e instanceof AnalysisError ? e.message : String(e); }
  useEffect(() => { if (preview) st.sql.value = preview; }, [preview]);
  const colSelect = (value: string, onChange: (v: string) => void, options = allCols, empty = "（選ぶ）") => (
    <select value={value} onChange={(e) => onChange((e.target as HTMLSelectElement).value)}>
      <option value="">{empty}</option>
      {options.map((c) => <option key={c} value={c}>{c}</option>)}
    </select>
  );
  return (
    <div class="builder">
      <div class="row"><label>基にする表 <select value={b.table} onChange={(e) => set({ table: (e.target as HTMLSelectElement).value, joins: [], group: [], figures: b.figures.length ? b.figures : [newFigure()] })}>
        <option value="">（選ぶ）</option>{list.map((t) => <option key={t.name} value={t.name}>{t.name}（{t.title}）</option>)}
      </select></label> <span class="note">t0</span></div>
      {b.joins.map((j, i) => {
        const left = colsOfAlias(j.of || "t0").map((c) => c.name);
        const right = tableOf(j.table) ? columnsFor(tableOf(j.table)!).map((c) => c.name) : [];
        const upd = (patch: Partial<typeof j>) => set({ joins: b.joins.map((x, k) => (k === i ? { ...x, ...patch } : x)) });
        return (
          <div class="row" key={i}>
            <label>結合 t{i + 1} <select value={j.table} onChange={(e) => {
              const name = (e.target as HTMLSelectElement).value;
              const l = tableOf(al.find(([x]) => x === (j.of || "t0"))?.[1] ?? "");
              const r = tableOf(name);
              const pair = l && r ? suggestJoin({ ...l, columns: columnsFor(l) }, { ...r, columns: columnsFor(r) }) : null;
              upd({ table: name, left: pair?.[0] ?? "", right: pair?.[1] ?? "" });
            }}><option value="">（選ぶ）</option>{list.map((t) => <option key={t.name} value={t.name}>{t.name}</option>)}</select></label>
            <select value={j.of || "t0"} title="左の表" onChange={(e) => upd({ of: (e.target as HTMLSelectElement).value })}>{al.slice(0, i + 1).map(([a]) => <option key={a} value={a}>{a}</option>)}</select>
            .{colSelect(j.left, (v) => upd({ left: v }), left)} = t{i + 1}.{colSelect(j.right, (v) => upd({ right: v }), right)}
            <select value={j.type} onChange={(e) => upd({ type: (e.target as HTMLSelectElement).value as "inner" | "left" })}>
              {Object.entries(JOIN_TYPES).map(([k, [label]]) => <option key={k} value={k}>{label}</option>)}
            </select>
            <button type="button" class="small" onClick={() => set({ joins: b.joins.filter((_x, k) => k !== i) })}>外す</button>
          </div>
        );
      })}
      <div class="row"><button type="button" class="small" disabled={!b.table} onClick={() => set({ joins: [...b.joins, newJoin("", "", "")] })}>＋ 表を結合</button></div>
      <div class="row"><label class="grow">条件（WHERE） <input type="text" value={b.where} placeholder="例: t0.SCORE >= 0.5 AND t1.SENSOR = :sensor" onChange={(e) => set({ where: (e.target as HTMLInputElement).value })} /></label></div>
      <div class="row">まとめる列
        {b.group.map((g, i) => <span key={i} class="pick">{colSelect(g, (v) => set({ group: b.group.map((x, k) => (k === i ? v : x)).filter(Boolean) }))}</span>)}
        <span class="pick">{colSelect("", (v) => v && set({ group: [...b.group, v] }), allCols, "＋ 足す")}</span>
      </div>
      <div class="row">集計
        {b.figures.map((f, i) => (
          <span key={i} class="pick">
            <select value={f.function} onChange={(e) => set({ figures: b.figures.map((x, k) => (k === i ? { ...x, function: (e.target as HTMLSelectElement).value } : x)) })}>
              {Object.entries(AGGREGATES).map(([k, [label]]) => <option key={k} value={k}>{label}</option>)}
            </select>
            {f.function !== "count" ? colSelect(f.column, (v) => set({ figures: b.figures.map((x, k) => (k === i ? { ...x, column: v } : x)) })) : null}
            <button type="button" class="small" onClick={() => set({ figures: b.figures.filter((_x, k) => k !== i) })}>×</button>
          </span>
        ))}
        <button type="button" class="small" onClick={() => set({ figures: [...b.figures, newFigure()] })}>＋ 集計</button>
      </div>
      <div class="row">
        <label><input type="checkbox" checked={b.descending} onChange={(e) => set({ descending: (e.target as HTMLInputElement).checked })} /> 1 つ目の集計の大きい順</label>
        <label>上位 <input type="number" min={0} value={b.limit || ""} placeholder="すべて" onChange={(e) => set({ limit: Math.max(0, Math.trunc(Number((e.target as HTMLInputElement).value) || 0)) })} /> 件</label>
      </div>
      {problem ? <div class="err">{problem}</div> : preview ? <pre class="preview">{preview}</pre> : <p class="note">基にする表を選ぶと、SQL がここにできる。</p>}
    </div>
  );
}

// ---- 結果 --------------------------------------------------------------------------------------

/** 選んだ行の値に合う、ネットワーク図に読んだ点。 */
/** 選んだ行に合うネットワーク図の点（行の順）。点の ID（種類|キー）の値があればそれだけ、なければキーで合わせる。 */
function nodesFor(rows: unknown[][]): string[] {
  const nodes = S.nodes as Map<string, { id: string; key: string }>;
  const byKey = new Map<string, string[]>();
  for (const n of nodes.values()) byKey.set(String(n.key), [...(byKey.get(String(n.key)) ?? []), n.id]);
  const cells = rows.map((r) => r.filter((v) => v !== null && v !== undefined).map((v) => String(v).trim()).filter(Boolean));
  const byId = cells.flatMap((c) => c.filter((v) => nodes.has(v)));
  if (byId.length) return [...new Set(byId)];
  return [...new Set(cells.flatMap((c) => c.flatMap((v) => byKey.get(v) ?? [])))];
}

/**
 * 点をネットワーク図に出す: 隠した種類・点を戻し、まとめた点は開き、図を作り直して、出した点が見えるように寄せる。
 * 観測記録をモノにまとめているときは、そのモノの点になる。戻り値は図の点の数。
 */
function showInGraph(ids: string[]): number {
  const want = new Set(ids);
  const graph = S as any;
  for (const id of ids) {
    const n = S.nodes.get(id);
    if (!n) continue;
    S.shown.add(id);
    S.hiddenNodes.delete(id);
    S.hiddenKinds.delete(n.kind);
  }
  for (const v of graph.view?.nodes ?? []) if (v.group && v.group.ids.some((id: string) => want.has(id))) S.openGroups.add(v.id);
  refresh(0.4);
  const vids = [...new Set(ids.map((id) => (graph.view.byId.has(id) ? id : graph.view.nodes.find((v: any) => v.merged && v.merged.includes(id))?.id)).filter(Boolean))] as string[];
  if (!vids.length) return 0;
  select(vids[0]);
  graph.autoFit = vids; // 配置が落ち着くまで、出した点に寄せ続ける
  fit(vids);
  return vids.length;
}

function Results({ showGraph, showMap }: { showGraph: () => void; showMap: () => void }) {
  const r = st.result.value;
  const tab = st.resultTab.value;
  const setTab = (t: "table" | "chart") => { st.resultTab.value = t; };
  const [sort, setSort] = useState<[number, 1 | -1] | null>(null);
  const spec = st.chartSpec.value;
  const setSpec = (x: ChartSpec) => { st.chartSpec.value = x; };
  useEffect(() => { setSort(null); }, [r]);
  if (!r) return <div class="results empty"><p class="note">{st.lang.value === "sparql" ? "結果はここに出る。種類・関係の名前を押して SPARQL を書くか、左の「例」から選ぶ。" : "結果はここに出る。表の名前を押して SQL を書くか、左の「例」から選ぶ。"}</p></div>;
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
      status(r.lang === "sparql" ? "記録（地域:… など）の値がないので、図に出す点がない" : "選んだ行の値に合う点は、ネットワーク図にまだない（ネットワーク図で読んでから選ぶ）", "warn");
      return;
    }
    showGraph();
    const shown = showInGraph(ids);
    status(`ネットワーク図で ${shown} 点を出した`);
  };
  const setChart = (patch: Partial<ChartSpec>) => setSpec({ ...chart, ...patch });
  const chartSrc = { columns: r.columns, rows: r.rows, view, spec: chart, lang: r.lang };
  const colOptions = (filter?: (k: string) => boolean) => r.columns.map((c, i) => (!filter || filter(kinds[i]) ? <option key={i} value={i}>{c}</option> : null));
  return (
    <div class="results">
      <div class="resBar">
        <span class="seg">
          <button type="button" class={tab === "table" ? "on" : ""} onClick={() => setTab("table")}>表</button>
          <button type="button" class={tab === "chart" ? "on" : ""} onClick={() => setTab("chart")}>グラフ</button>
        </span>
        <b>{r.rows.length.toLocaleString("ja-JP")} 行</b>
        <span class="note">{r.seconds.toFixed(1)} 秒{r.cut ? `・上限 ${r.rows.length.toLocaleString("ja-JP")} 行で切った` : ""}</span>
        {sel.size ? <span class="note">選択 {sel.size.toLocaleString("ja-JP")} 行</span> : null}
        <span class="spacer" />
        <button type="button" class="small" disabled={!sel.size && !st.onlySelected.value} onClick={() => { st.onlySelected.value = !st.onlySelected.value; }}>{st.onlySelected.value ? "絞りを外す" : "選んだもので絞る"}</button>
        <button type="button" class="small" disabled={!sel.size} onClick={() => { st.selected.value = new Set(); st.onlySelected.value = false; }}>選択を外す</button>
        <button type="button" class="small" disabled={!sel.size && !graphForm} title={graphForm ? "3 つ組（選んだもの、なければ全部）の記録どうしを、関係の線でつないで出す" : "選んだ行の ID に合う点を、ネットワーク図で出す"} onClick={() => void toGraph()}>ネットワーク図で見る</button>
        <button type="button" class="small" disabled={!r.rows.length} title="位置の列（SHAPE・経度と緯度・地域の ID）から地図に層を作る" onClick={() => { if (ms.addFromResult(r)) showMap(); }}>地図で見る</button>
        <button type="button" class="small" title="問いと見せ方を分析ノートに足す" onClick={() => void addToNote()}>ノートに足す</button>
        <button type="button" class="small" onClick={() => saveCsv(`結果_${fileStamp()}.csv`, csvText(r.columns, view.map((i) => r.rows[i])))}>CSV で保存</button>
        {graphForm ? <button type="button" class="small" title="RDF の Turtle（選んだもの、なければ全部）" onClick={() => saveText(`結果_${fileStamp()}.ttl`, turtle((sel.size ? [...sel].sort((a, b) => a - b) : r.triples!.map((_t, i) => i)).map((i) => r.triples![i])), "text/turtle")}>Turtle で保存</button> : null}
        <button type="button" class="small" title="表計算ソフトに貼れる形（タブ区切り）" onClick={async () => { await navigator.clipboard.writeText(tsvText(r.columns, view.map((i) => r.rows[i]))); status("コピーした（表計算ソフトに貼れる）"); }}>コピー</button>
      </div>
      {r.reads.length ? (
        <details class="reads"><summary>読んだ表（{r.reads.map(([n, k]) => `${n} ${k.toLocaleString("ja-JP")} 行`).join("・")}）{r.loaded !== undefined ? `・RDF ${r.loaded.toLocaleString("ja-JP")} トリプル` : ""}</summary>
          <ul>{r.reads.map(([n, k, note]) => <li key={n}><code>{n}</code> {k.toLocaleString("ja-JP")} 行{note ? `（${note}）` : ""}</li>)}</ul>
        </details>
      ) : null}
      {tab === "table" ? (
        <ResultTable columns={r.columns} rows={r.rows} view={view} selected={sel} onSelect={onSelect} sort={sort} onSort={setSort} />
      ) : (
        <div class="chartPane">
          <div class="chartBar">
            <label>形 <select value={chart.kind} onChange={(e) => setChart({ kind: (e.target as HTMLSelectElement).value as ChartSpec["kind"] })}>
              <option value="bar">棒</option><option value="line">折れ線</option><option value="scatter">散布図</option><option value="hist">ヒストグラム</option>
            </select></label>
            <label>{chart.kind === "bar" ? "項目" : "横軸"} <select value={chart.x} onChange={(e) => setChart({ x: Number((e.target as HTMLSelectElement).value) })}>{colOptions()}</select></label>
            {chart.kind !== "hist" ? (
              <label>値 <select value={chart.ys[0] ?? -1} onChange={(e) => setChart({ ys: [Number((e.target as HTMLSelectElement).value)] })}>
                {chart.kind !== "scatter" ? <option value={-1}>件数</option> : null}{colOptions((k) => k === "number")}
              </select></label>
            ) : null}
            {chart.kind === "line" || chart.kind === "scatter" ? (
              <label>色分け <select value={chart.color} onChange={(e) => setChart({ color: Number((e.target as HTMLSelectElement).value) })}>
                <option value={-1}>なし</option>{colOptions((k) => k !== "number")}
              </select></label>
            ) : null}
            <span class="note">{chart.kind === "scatter" || chart.kind === "line" ? "ドラッグで範囲を選ぶ。" : "棒を押すと、その行を選ぶ。"}Shift・Ctrl で足す。</span>
            <span class="spacer" />
            <button type="button" class="small" title="題と凡例をつけた画像" onClick={() => void chartPng(chartSrc)}>PNG で保存</button>
            <button type="button" class="small" title="PowerPoint のグラフ（値も入り、あとで直せる）" onClick={() => void chartPptx(chartSrc)}>PowerPoint で保存</button>
          </div>
          <Chart columns={r.columns} rows={r.rows} view={view} spec={chart} selected={sel} onSelect={onSelect} />
        </div>
      )}
    </div>
  );
}

// ---- 画面 --------------------------------------------------------------------------------------

export function SqlView({ showGraph, showMap }: { showGraph: () => void; showMap: () => void }) {
  const area = useRef<HTMLTextAreaElement>(null);
  const sparql = st.lang.value === "sparql";
  const insert = (text: string) => {
    st.mode.value = sparql ? "sparql" : "sql";
    const target = sparql ? st.sparql : st.sql;
    const a = area.current;
    const v = target.value;
    const [s, e] = a ? [a.selectionStart, a.selectionEnd] : [v.length, v.length];
    target.value = v.slice(0, s) + text + v.slice(e);
    requestAnimationFrame(() => { a?.focus(); a?.setSelectionRange(s + text.length, s + text.length); });
  };
  const asked = st.askedParameters.value;
  return (
    <div class="sqlLayout">
      <div class="sqlSide">
        <WorkBox />
        <NotesBox />
        {sparql ? <SparqlNav insert={insert} /> : <TableList insert={insert} />}
      </div>
      <section class="sqlMain">
        <div class="sqlBar">
          <span class="seg">
            <button type="button" class={st.mode.value === "sql" ? "on" : ""} onClick={() => { st.mode.value = "sql"; }}>SQL</button>
            <button type="button" class={st.mode.value === "sparql" ? "on" : ""} onClick={() => { st.mode.value = "sparql"; }}>SPARQL</button>
            <button type="button" class={st.mode.value === "builder" || st.mode.value === "links" ? "on" : ""} onClick={() => { st.mode.value = sparql ? "links" : "builder"; }}>かんたん集計</button>
          </span>
          <button type="button" class="primary" disabled={st.running.value || !st.currentSql()} onClick={() => void st.run()} title="Ctrl+Enter">実行</button>
          <button type="button" disabled={st.running.value || !st.currentSql()} onClick={() => void st.showPlan()} title="サーバーへ送る条件・読む列・件数を、読まずに見る">読み込み計画</button>
          {st.running.value ? <button type="button" onClick={st.cancel}>取消</button> : null}
          {st.progress.value ? <span class="note busy">{st.progress.value}</span> : null}
          <span class="spacer" />
          <label title="1 つの表から読む行の上限（超えたらエラー。読み込み条件か WHERE で絞る）">1 表の上限 <select value={st.tableLimit.value} onChange={(e) => { st.tableLimit.value = Number((e.target as HTMLSelectElement).value); }}>
            <option value={10000}>10,000 行</option><option value={100000}>100,000 行</option><option value={300000}>300,000 行</option>
          </select></label>
          <button type="button" disabled={st.running.value} title={work.value ? "作業データの表は、サーバーで変わった行だけ読み直す（ほかの表は覚えた答えを忘れる）" : `覚えた答え（${st.cacheMinutes.value} 分）を忘れ、次の実行でサーバーから読み直す`} onClick={() => void refreshWork()}>最新にする</button>
        </div>
        {st.mode.value === "builder" || st.mode.value === "links" ? (
          <span class="seg sub">
            <button type="button" class={st.mode.value === "builder" ? "on" : ""} onClick={() => { st.mode.value = "builder"; }}>表で集計（SQL）</button>
            <button type="button" class={st.mode.value === "links" ? "on" : ""} onClick={() => { st.mode.value = "links"; }}>つながりで数える（SPARQL）</button>
          </span>
        ) : null}
        {st.mode.value === "sql" || st.mode.value === "sparql" ? <Editor area={area} /> : st.mode.value === "builder" ? <BuilderForm /> : <LinkBuilder />}
        {asked.length ? (
          <div class="params">値:
            {asked.map((n) => (
              <label key={n}>:{n} <input type="text" value={st.values.value[n] ?? ""} onInput={(e) => { st.values.value = { ...st.values.value, [n]: (e.target as HTMLInputElement).value }; }}
                onKeyDown={(e) => { if (e.key === "Enter") void st.run(); }} /></label>
            ))}
          </div>
        ) : null}
        {st.error.value ? <div class="box bad" role="alert">{st.error.value}</div> : null}
        <Results showGraph={showGraph} showMap={showMap} />
      </section>
    </div>
  );
}
