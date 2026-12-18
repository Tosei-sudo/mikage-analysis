// パネルの中身（数値・表・グラフ・地図・文字）。式の style はここで問う（見えているものだけ）。
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { LassoIcon, ScanIcon, SquareDashedIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import { Note } from "@/components/app";
import { cellText } from "../sql/csv";
import { Chart, autoSpec, build, fmtNum, markKeys } from "../ui/sql/Chart";
import { chartFromNote } from "../notes/note";
import { autoLayer, type LayerSpec } from "../map/spec";
import * as ms from "../ui/map/state";
import { tables, type Answer } from "../ui/sql/state";
import { parameters } from "../sql/text";
import { PanelMap, baseProblem, type MapTool } from "./panel-map";
import { TablePanel } from "./TablePanel";
import { type Look, rowObjects, style } from "./script";
import type { Panel } from "./model";
import * as st from "./state";

/** 表のパネルで式の style を問う行の上限。 */
const TABLE_STYLE_ROWS = 5000;
const NONE = new Set<number>();
/** 地図のパネルで式の style を問う行の上限。 */
const MAP_STYLE_ROWS = 20_000;

/** 式の style を問う（items が変わったら問い直す）。 */
function useLooks(code: string, items: unknown[] | null): { looks: (Look | null)[] | null; error: string } {
  const [out, setOut] = useState<{ looks: (Look | null)[] | null; error: string }>({ looks: null, error: "" });
  useEffect(() => {
    let live = true;
    if (!items || !code.trim()) {
      setOut({ looks: null, error: "" });
      return;
    }
    style(code, items).then((looks) => { if (live) setOut({ looks, error: "" }); }, (e) => { if (live) setOut({ looks: null, error: (e as Error).message }); });
    return () => { live = false; };
  }, [code, items]);
  return out;
}

const num = (v: unknown): number | null => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "bigint") return Number(v);
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return null;
};

const show = (v: unknown) => {
  const n = num(v);
  return n !== null && typeof v !== "string" ? fmtNum(n) : cellText(v);
};

/** 押して絞り込みで選んでいる行（押す列の値が今の値と同じ行）。 */
function pickedRows(p: Panel, a: Answer): Set<number> {
  const out = new Set<number>();
  if (!p.pick) return out;
  const v = st.values.value[p.pick.param] ?? "";
  const i = a.columns.indexOf(p.pick.column);
  if (!v || i < 0) return out;
  a.rows.forEach((r, k) => { if (cellText(r[i]) === v) out.add(k); });
  return out;
}

function pickRow(p: Panel, a: Answer, row: number): void {
  if (!p.pick) return;
  const i = a.columns.indexOf(p.pick.column);
  if (i >= 0) st.pick(p, cellText(a.rows[row]?.[i]));
}

// ---- 数値 ------------------------------------------------------------------------------------------

/** 数値の値（1 行目のこの列、列なしは行数）。 */
function numberValue(spec: { value: string }, a: Answer): unknown {
  const vi = spec.value ? a.columns.indexOf(spec.value) : -1;
  return spec.value ? (vi >= 0 ? a.rows[0]?.[vi] ?? null : null) : a.rows.length;
}

export function NumberBody({ p, a, r }: { p: Panel; a: Answer; r?: st.PanelResult }) {
  const spec = p.number ?? { value: "", reference: "", unit: "" };
  const vi = spec.value ? a.columns.indexOf(spec.value) : -1;
  const ri = spec.reference ? a.columns.indexOf(spec.reference) : -1;
  const value = spec.value ? (vi >= 0 ? a.rows[0]?.[vi] ?? null : null) : a.rows.length;
  const reference = ri >= 0 ? a.rows[0]?.[ri] ?? null : null;
  const items = useMemo(() => [{ value, reference, rows: rowObjects(a.columns, a.rows.slice(0, 1000)) }], [a, value, reference]);
  const { looks, error } = useLooks(p.script, items);
  const look = looks?.[0] ?? null;
  const [n, rv] = [num(value), num(reference)];
  const diff = n !== null && rv !== null ? n - rv : null;
  const missing = spec.value && vi < 0 ? `列「${spec.value}」なし` : "";
  // ほかの選択で絞り込んだときは、全体の値を下に
  const whole = r?.base ? numberValue(spec, r.base) : undefined;
  return (
    // 文字の大きさはパネルの高さに合わせる（「画面に合わせる」で段が低くなっても収まるように）
    <div className="flex h-full min-h-0 flex-col items-center justify-center overflow-hidden rounded-md px-2 text-center [container-type:size]" style={{ background: look?.background }}>
      <div className="number max-w-full overflow-hidden text-[clamp(1rem,46cqh,2.25rem)] leading-tight font-semibold tabular-nums text-ellipsis whitespace-nowrap" style={{ color: look?.color }} title={cellText(value)}>
        {look?.text ?? (missing ? "—" : `${show(value)}${spec.unit ? ` ${spec.unit}` : ""}`)}
      </div>
      <div className="mt-[min(0.25rem,3cqh)] max-w-full overflow-hidden text-[clamp(0.625rem,17cqh,0.75rem)] text-ellipsis whitespace-nowrap text-muted-foreground">
        {look?.sub ?? (missing || (whole !== undefined ? `絞り込み中（全体 ${show(whole)}${spec.unit ? ` ${spec.unit}` : ""}）` : diff !== null ? `${spec.reference} ${fmtNum(rv!)}（${diff >= 0 ? "+" : ""}${fmtNum(diff)}）` : ""))}
      </div>
      {error ? <Note className="mt-1 text-destructive">{error}</Note> : null}
    </div>
  );
}

// ---- 表 --------------------------------------------------------------------------------------------

export function TableBody({ p, a, r }: { p: Panel; a: Answer; r?: st.PanelResult }) {
  const items = useMemo(() => (p.script.trim() ? rowObjects(a.columns, a.rows.slice(0, TABLE_STYLE_ROWS)) : null), [a, p.script]);
  const { looks, error } = useLooks(p.script, items);
  const marked = p.data ? r?.marked ?? NONE : pickedRows(p, a);
  const clickable = Boolean(p.data ? r?.dims?.length : p.pick);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <TablePanel columns={a.columns} rows={a.rows} marked={marked} clickable={clickable} looks={looks}
        onPick={(row, add) => (p.data ? st.selectRows(p, [row], add) : pickRow(p, a, row))} />
      {r?.base ? <Note className="pt-1">{a.rows.length.toLocaleString("ja-JP")} 行（全体 {r.base.rows.length.toLocaleString("ja-JP")} 行から絞り込み）</Note> : null}
      {error ? <Note className="pt-1 text-destructive">{error}</Note> : null}
    </div>
  );
}

// ---- グラフ ----------------------------------------------------------------------------------------

export function ChartBody({ p, a, r }: { p: Panel; a: Answer; r?: st.PanelResult }) {
  const spec = useMemo(() => (p.chart ? chartFromNote(p.chart, a.columns) : null) ?? autoSpec(a.columns, a.rows), [p.chart, a]);
  const view = useMemo(() => a.rows.map((_r, i) => i), [a]);
  const keys = useMemo(() => {
    if (!p.script.trim()) return null;
    const model = build(a.columns, a.rows, view, spec);
    return model ? markKeys(model, a.columns, a.rows, spec) : null;
  }, [a, view, spec, p.script]);
  const items = useMemo(() => keys?.map(([, x]) => ({ ...x, row: x.row === null ? null : rowObjects(a.columns, [a.rows[x.row]])[0] })) ?? null, [keys, a]);
  const { looks, error } = useLooks(p.script, items);
  const look = useMemo(() => {
    if (!keys || !looks) return undefined;
    const out: Record<string, { color?: string; label?: string }> = {};
    keys.forEach(([k], i) => { const l = looks[i]; if (l) out[k] = { color: l.color, label: l.label }; });
    return out;
  }, [keys, looks]);
  const selected = p.data ? r?.marked ?? NONE : pickedRows(p, a);
  // 絞り込んだときは全体を薄く重ねる（列が同じとき）
  const base = r?.base && r.base.columns.join("\u0001") === a.columns.join("\u0001") ? r.base.rows : null;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-0 flex-1 flex-col">
        <Chart columns={a.columns} rows={a.rows} view={view} spec={spec} selected={selected} small look={look} base={base}
          onSelect={(rows, add, range) => {
            if (p.data) st.selectRows(p, rows, add, false, range);
            else if (rows.length) pickRow(p, a, rows[0]);
            else if (p.pick) st.setValues({ [p.pick.param]: "" });
          }} />
      </div>
      {error ? <Note className="pt-1 text-destructive">{error}</Note> : null}
    </div>
  );
}

// ---- 地図 ------------------------------------------------------------------------------------------

export function MapBody({ p, a, r }: { p: Panel; a: Answer; r?: st.PanelResult }) {
  const box = useRef<HTMLDivElement>(null);
  const ctl = useRef<PanelMap | null>(null);
  const [tip, setTip] = useState<{ text: string; x: number; y: number } | null>(null);
  const [tool, setTool] = useState<MapTool>("");
  const own = st.selections.value.find((x) => x.panel === p.id);
  const byExtent = Boolean(own?.extent);
  const selectable = Boolean(p.data && r?.dims?.length);
  const specs = useMemo((): LayerSpec[] | string => {
    if (p.map.length) return p.map;
    const auto = autoLayer(p.title || "結果", a.columns, a.rows);
    return typeof auto === "string" ? auto : [auto];
  }, [p.map, p.title, a]);
  const needsAreas = typeof specs !== "string" && specs.some((s) => s.place.kind === "area" || s.place2?.kind === "area");
  const areas = ms.areaShapes.value;
  // 表の一覧を読み終える前に開いたとき（共有のリンク）・読み直したときにも、地域の形を読み直す
  const tableCount = tables.value.length;
  useEffect(() => { if (needsAreas && !areas) void ms.loadAreas(); }, [needsAreas, areas, tableCount, a]);
  const baseId = ms.baseMap.value;
  const items = useMemo(() => (p.script.trim() && a.rows.length <= MAP_STYLE_ROWS ? rowObjects(a.columns, a.rows) : null), [a, p.script]);
  const { looks, error } = useLooks(p.script, items);
  const picked = p.data ? r?.marked ?? NONE : pickedRows(p, a);
  const pickedKey = p.data ? picked : [...picked].join(",");
  const pickRef = useRef((_row: number | null, _add: boolean) => {});
  pickRef.current = (row, add) => {
    if (p.data) st.selectRows(p, row === null ? [] : [row], add);
    else if (row !== null) pickRow(p, a, row);
  };
  const areaRef = useRef((_rows: number[], _add: boolean, _extent: boolean) => {});
  areaRef.current = (rows, add, extent) => { if (p.data) st.selectRows(p, rows, add, extent); };
  useEffect(() => {
    if (!box.current) return;
    ctl.current = new PanelMap(box.current, (row, add) => pickRef.current(row, add), (text, x, y) => setTip(text ? { text, x, y } : null),
      (rows, add, extent) => areaRef.current(rows, add, extent));
    return () => { ctl.current?.dispose(); ctl.current = null; };
  }, []);
  // 寄せ直すのは、問い・共通の条件の値が変わったときと、読み直した全体の答え（地図を動かしていなければ）。絞り込みでは寄せ直さない
  const vals = st.values.value;
  const fitKey = `${p.data}|${p.lang}|${p.text}|${JSON.stringify(parameters(p.text).map((n) => vals[n] ?? ""))}`;
  const dataKey = String(r?.base?.at ?? a.at);
  useEffect(() => {
    if (!ctl.current) return;
    // 位置の列がない結果では、前の答えの印を残さない（地図は背景だけに）
    ctl.current.set({ specs: typeof specs === "string" ? [] : specs, data: { columns: a.columns, rows: a.rows as unknown[][], at: a.at, text: p.text }, looks, selected: picked, areas, fitKey, dataKey });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [specs, a, looks, areas, p.text]);
  // 背景地図は地図の画面で選んだもの（変えたらパネルも変える）
  useEffect(() => { ctl.current?.setBase(baseId); }, [baseId]);
  useEffect(() => { ctl.current?.select(picked); /* 描き直さずに印だけ */ }, [pickedKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { ctl.current?.setTool(tool); }, [tool]);
  useEffect(() => {
    const off = () => setTool("");
    window.addEventListener("dash:clear-tools", off);
    return () => window.removeEventListener("dash:clear-tools", off);
  }, []);
  const toggleExtent = () => {
    if (byExtent) {
      ctl.current?.setExtentFilter(false);
      st.clearSelection(p.id);
    } else {
      setTool("");
      ctl.current?.setExtentFilter(true);
    }
  };
  useEffect(() => { if (!byExtent) ctl.current?.setExtentFilter(false); }, [byExtent]);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="relative min-h-0 flex-1 overflow-hidden rounded-md border">
        <div ref={box} className="panelMap absolute inset-0" />
        {selectable ? (
          <div className="mapTools absolute top-1.5 right-1.5 z-10 flex gap-0.5 rounded-md border bg-card/90 p-0.5 shadow-xs">
            <Button variant={tool === "box" ? "secondary" : "ghost"} size="icon-xs" aria-pressed={tool === "box"} title="四角で囲んで選ぶ（Ctrl で足す）" aria-label="四角で選ぶ"
              onClick={() => setTool(tool === "box" ? "" : "box")}><SquareDashedIcon /></Button>
            <Button variant={tool === "lasso" ? "secondary" : "ghost"} size="icon-xs" aria-pressed={tool === "lasso"} title="投げ縄で囲んで選ぶ（Ctrl で足す）" aria-label="投げ縄で選ぶ"
              onClick={() => setTool(tool === "lasso" ? "" : "lasso")}><LassoIcon /></Button>
            <Button variant={byExtent ? "secondary" : "ghost"} size="icon-xs" aria-pressed={byExtent} title="表示範囲で絞り込む（地図を動かすと選び直す）" aria-label="表示範囲で絞り込む"
              onClick={toggleExtent}><ScanIcon /></Button>
          </div>
        ) : null}
        {tip ? <div className="pointer-events-none absolute z-10 max-w-64 rounded border bg-popover px-2 py-1 text-xs whitespace-pre-wrap shadow" style={{ left: tip.x + 12, top: tip.y + 12 }}>{tip.text}</div> : null}
        {typeof specs === "string" ? <div className="absolute inset-0 flex items-center justify-center p-3"><Note className="rounded bg-card/90 px-2 py-1">{specs}</Note></div>
          : !a.rows.length ? <div className="pointer-events-none absolute inset-x-0 bottom-2 flex justify-center"><Note className="noRows rounded bg-card/90 px-2 py-0.5">該当する記録なし（0 件）</Note></div> : null}
      </div>
      {needsAreas && ms.areaProblem.value ? <Note className="pt-1 text-destructive">{ms.areaProblem.value}</Note> : null}
      {baseProblem.value ? <Note className="baseProblem pt-1 text-destructive">{baseProblem.value}</Note> : null}
      {error ? <Note className="pt-1 text-destructive">{error}</Note> : null}
      {items === null && p.script.trim() && a.rows.length > MAP_STYLE_ROWS ? <Note className="pt-1">{MAP_STYLE_ROWS.toLocaleString("ja-JP")} 行を超えるため式の見た目は不使用</Note> : null}
    </div>
  );
}

// ---- 文字 ------------------------------------------------------------------------------------------

/** 文字のパネル（# 見出し・- 箇条書き・空行で段落。HTML にはしない）。 */
export function TextBody({ p }: { p: Panel }) {
  const blocks: ReactNode[] = [];
  let list: string[] = [];
  let para: string[] = [];
  const flush = () => {
    if (list.length) blocks.push(<ul key={blocks.length} className="ml-5 list-disc">{list.map((t, i) => <li key={i}>{t}</li>)}</ul>);
    if (para.length) blocks.push(<p key={blocks.length} className="whitespace-pre-wrap">{para.join("\n")}</p>);
    list = [];
    para = [];
  };
  for (const line of p.body.split(/\r?\n/)) {
    const h = /^(#{1,3})\s+(.*)$/.exec(line);
    const li = /^\s*[-・]\s+(.*)$/.exec(line);
    if (h) {
      flush();
      blocks.push(h[1].length === 1 ? <h3 key={blocks.length} className="text-base font-semibold">{h[2]}</h3> : <h4 key={blocks.length} className="text-sm font-semibold">{h[2]}</h4>);
    } else if (li) {
      if (para.length) flush();
      list.push(li[1]);
    } else if (!line.trim()) flush();
    else {
      if (list.length) flush();
      para.push(line);
    }
  }
  flush();
  return <div className="textPanel flex h-full flex-col gap-1.5 overflow-auto text-sm">{blocks.length ? blocks : <Note>（文字なし）</Note>}</div>;
}

export type { SqlValue };
