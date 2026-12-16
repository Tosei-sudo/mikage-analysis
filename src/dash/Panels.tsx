// パネルの中身（数値・表・グラフ・地図・文字）。式の style はここで問う（見えているものだけ）。
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import { cn } from "@/lib/utils";
import { Note } from "@/components/app";
import { cellText } from "../sql/csv";
import { Chart, autoSpec, build, fmtNum, markKeys } from "../ui/sql/Chart";
import { chartFromNote } from "../notes/note";
import { autoLayer, type LayerSpec } from "../map/spec";
import * as ms from "../ui/map/state";
import type { Answer } from "../ui/sql/state";
import { PanelMap } from "./panel-map";
import { type Look, rowObjects, style } from "./script";
import type { Panel } from "./model";
import * as st from "./state";

/** 表のパネルに出す行の上限。 */
const TABLE_ROWS = 500;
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

export function NumberBody({ p, a }: { p: Panel; a: Answer }) {
  const spec = p.number ?? { value: "", reference: "", unit: "" };
  const vi = spec.value ? a.columns.indexOf(spec.value) : -1;
  const ri = spec.reference ? a.columns.indexOf(spec.reference) : -1;
  const value = spec.value ? (vi >= 0 ? a.rows[0]?.[vi] ?? null : null) : a.rows.length;
  const reference = ri >= 0 ? a.rows[0]?.[ri] ?? null : null;
  const items = useMemo(() => [{ value, reference, rows: rowObjects(a.columns, a.rows.slice(0, 1000)) }], [a, value, reference]);
  const { looks, error } = useLooks(p.script, items);
  const look = looks?.[0] ?? null;
  const [n, r] = [num(value), num(reference)];
  const diff = n !== null && r !== null ? n - r : null;
  const missing = spec.value && vi < 0 ? `列「${spec.value}」なし` : "";
  return (
    // 文字の大きさはパネルの高さに合わせる（「画面に合わせる」で段が低くなっても収まるように）
    <div className="flex h-full min-h-0 flex-col items-center justify-center overflow-hidden rounded-md px-2 text-center [container-type:size]" style={{ background: look?.background }}>
      <div className="number max-w-full overflow-hidden text-[clamp(1rem,46cqh,2.25rem)] leading-tight font-semibold tabular-nums text-ellipsis whitespace-nowrap" style={{ color: look?.color }} title={cellText(value)}>
        {look?.text ?? (missing ? "—" : `${show(value)}${spec.unit ? ` ${spec.unit}` : ""}`)}
      </div>
      <div className="mt-[min(0.25rem,3cqh)] max-w-full overflow-hidden text-[clamp(0.625rem,17cqh,0.75rem)] text-ellipsis whitespace-nowrap text-muted-foreground">
        {look?.sub ?? (missing || (diff !== null ? `${spec.reference} ${fmtNum(r!)}（${diff >= 0 ? "+" : ""}${fmtNum(diff)}）` : ""))}
      </div>
      {error ? <Note className="mt-1 text-destructive">{error}</Note> : null}
    </div>
  );
}

// ---- 表 --------------------------------------------------------------------------------------------

export function TableBody({ p, a }: { p: Panel; a: Answer }) {
  const shown = useMemo(() => a.rows.slice(0, TABLE_ROWS), [a]);
  const items = useMemo(() => (p.script.trim() ? rowObjects(a.columns, shown) : null), [a, shown, p.script]);
  const { looks, error } = useLooks(p.script, items);
  const picked = pickedRows(p, a);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1 overflow-auto rounded-md border">
        <table className="w-max min-w-full border-collapse text-xs">
          <thead>
            <tr>{a.columns.map((c) => <th key={c} className="sticky top-0 z-[1] h-7 border-b bg-muted px-1.5 text-left font-semibold whitespace-nowrap">{c}</th>)}</tr>
          </thead>
          <tbody>
            {shown.map((r, k) => {
              const look = looks?.[k] ?? null;
              return (
                <tr key={k} className={cn(p.pick && "cursor-pointer hover:bg-accent/60", picked.has(k) && "bg-accent")} style={{ color: look?.color, background: picked.has(k) ? undefined : look?.background }}
                  onClick={() => pickRow(p, a, k)}>
                  {a.columns.map((c, i) => {
                    const cell = look?.cells?.[c];
                    return <td key={c} className="h-6 max-w-[24rem] overflow-hidden border-b border-border/60 px-1.5 text-ellipsis whitespace-nowrap" style={{ color: cell?.color, background: cell?.background }}>
                      {cell?.text ?? show(r[i])}
                    </td>;
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {a.rows.length > TABLE_ROWS ? <Note className="pt-1">先頭の {TABLE_ROWS.toLocaleString("ja-JP")} 行（全 {a.rows.length.toLocaleString("ja-JP")} 行）</Note> : null}
      {error ? <Note className="pt-1 text-destructive">{error}</Note> : null}
    </div>
  );
}

// ---- グラフ ----------------------------------------------------------------------------------------

export function ChartBody({ p, a }: { p: Panel; a: Answer }) {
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
  const selected = pickedRows(p, a);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-0 flex-1 flex-col">
        <Chart columns={a.columns} rows={a.rows} view={view} spec={spec} selected={selected} small look={look}
          onSelect={(rows) => { if (rows.length) pickRow(p, a, rows[0]); else if (p.pick) st.setValues({ [p.pick.param]: "" }); }} />
      </div>
      {error ? <Note className="pt-1 text-destructive">{error}</Note> : null}
    </div>
  );
}

// ---- 地図 ------------------------------------------------------------------------------------------

export function MapBody({ p, a }: { p: Panel; a: Answer }) {
  const box = useRef<HTMLDivElement>(null);
  const ctl = useRef<PanelMap | null>(null);
  const [tip, setTip] = useState<{ text: string; x: number; y: number } | null>(null);
  const specs = useMemo((): LayerSpec[] | string => {
    if (p.map.length) return p.map;
    const auto = autoLayer(p.title || "結果", a.columns, a.rows);
    return typeof auto === "string" ? auto : [auto];
  }, [p.map, p.title, a]);
  const needsAreas = typeof specs !== "string" && specs.some((s) => s.place.kind === "area" || s.place2?.kind === "area");
  const areas = ms.areaShapes.value;
  useEffect(() => { if (needsAreas && !areas) void ms.loadAreas(); }, [needsAreas, areas]);
  const items = useMemo(() => (p.script.trim() && a.rows.length <= MAP_STYLE_ROWS ? rowObjects(a.columns, a.rows) : null), [a, p.script]);
  const { looks, error } = useLooks(p.script, items);
  const picked = pickedRows(p, a);
  const pickedKey = [...picked].join(",");
  const pickRef = useRef((row: number) => pickRow(p, a, row));
  pickRef.current = (row: number) => pickRow(p, a, row);
  useEffect(() => {
    if (!box.current) return;
    ctl.current = new PanelMap(box.current, (row) => pickRef.current(row), (text, x, y) => setTip(text ? { text, x, y } : null));
    return () => { ctl.current?.dispose(); ctl.current = null; };
  }, []);
  useEffect(() => {
    if (!ctl.current || typeof specs === "string") return;
    ctl.current.set({ specs, data: { columns: a.columns, rows: a.rows as unknown[][], at: a.at, text: p.text }, looks, selected: picked, areas });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [specs, a, looks, pickedKey, areas, p.text]);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="relative min-h-0 flex-1 overflow-hidden rounded-md border">
        <div ref={box} className="panelMap absolute inset-0" />
        {tip ? <div className="pointer-events-none absolute z-10 max-w-64 rounded border bg-popover px-2 py-1 text-xs whitespace-pre-wrap shadow" style={{ left: tip.x + 12, top: tip.y + 12 }}>{tip.text}</div> : null}
        {typeof specs === "string" ? <div className="absolute inset-0 flex items-center justify-center p-3"><Note>{specs}</Note></div> : null}
      </div>
      {needsAreas && ms.areaProblem.value ? <Note className="pt-1 text-destructive">{ms.areaProblem.value}</Note> : null}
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
