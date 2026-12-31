// 表示の部品「建物の立体」（A19）: ほかのパネルで選んだ建物とその周りの建物を立体で（回す・寄る、10 m の格子、LOD3 など
// 3D の表の詳しい形も）。変更記録があれば、選んだ変更の前と後を左右に並べる。形の決め方は MIKAGE の「建物」の「立体」タブと
// 同じ（b3d/scene.ts）。描くのは Three.js（WebGL）、使えなければ Canvas。建物台帳はパネルのデータ、3D の表・開口部・変更記録は
// ArcGIS から読む（読むだけ。このページのメモリだけに持つ）。
import { useEffect, useMemo, useRef, useState } from "react";
import { Note, Notice, FieldRow } from "@/components/app";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { timeText } from "../../core/zone";
import { parseShape } from "../../sql/geo";
import { quoteName } from "../../sql/text";
import { targetColumn } from "../inputs";
import * as st from "../state";
import type { ViewFieldsProps, ViewProps } from "../ViewPanels";
import { useReadMark } from "./common";
import { ledgerNames, ledgerRows, read3d, readChanges, readOpenings, tableOf } from "../../b3d/read";
import {
  type Change, type LedgerBuilding, type Moment, type OpeningRow, type Shown, type ThreeDRow, STATE_COLORS, UNKNOWN, asOf, centreOf, momentsOf, shownOf,
} from "../../b3d/scene";
import { type P2, localOf } from "../../b3d/shape";
import { isDark } from "../../core/dark";
import { useLook } from "../../core/look";
import { faceColor, paletteOf } from "../../b3d/paint";
import { type Stage, ThreeView, webglOk } from "../../b3d/three-view";
import { CanvasView } from "../../b3d/canvas-view";

/** 周りの範囲（m。0 は選んだ建物だけ）と、周りに出す建物の上限。 */
export const AROUND_CHOICES: [number, string][] = [[0, "選択した建物のみ"], [50, "50 m"], [100, "100 m"], [200, "200 m"], [500, "500 m"]];
const MOST_AROUND = 80;
export type Engine = "auto" | "canvas";
export const ENGINES: [Engine, string][] = [["auto", "自動（WebGL、使用不可の場合は Canvas）"], ["canvas", "Canvas（奥から順に描画）"]];

export interface B3dOpts {
  around: number;
  engine: Engine;
}
export function b3dOptsOf(v: Record<string, unknown>): B3dOpts {
  const around = typeof v.around === "number" && AROUND_CHOICES.some(([k]) => k === v.around) ? v.around : 100;
  return { around, engine: v.engine === "canvas" ? "canvas" : "auto" };
}

/** WKT → 形の輪（いちばん広い面の外の輪と穴。経度・緯度）。 */
function ringsOf(wkt: string): P2[][] | null {
  const s = parseShape(wkt);
  if (!s?.polys.length) return null;
  const area = (r: P2[]) => Math.abs(r.reduce((a, p, i) => a + p[0] * r[(i + 1) % r.length][1] - r[(i + 1) % r.length][0] * p[1], 0));
  const best = [...s.polys].sort((a, b) => area(b[0] as P2[]) - area(a[0] as P2[]))[0];
  return best.map((r) => r.map((p): P2 => [p[0], p[1]]));
}

/** 選んだ建物と、真ん中から around m の中の建物（近い順に MOST_AROUND まで）。 */
export function aroundOf(all: LedgerBuilding[], selected: LedgerBuilding, around: number): LedgerBuilding[] {
  const c = centreOf(selected.rings);
  if (!c || around <= 0) return [selected];
  const toLocal = localOf(c);
  const near: [number, LedgerBuilding][] = [];
  for (const b of all) {
    if (b.id === selected.id) continue;
    const pts = b.rings[0].map((p) => toLocal(p[0], p[1]));
    const d = Math.min(...pts.map((p) => Math.hypot(p[0], p[1])));
    if (d <= around) near.push([d, b]);
  }
  near.sort((a, b) => a[0] - b[0]);
  return [selected, ...near.slice(0, MOST_AROUND).map((x) => x[1])];
}

interface Loaded {
  key: string;
  rows: Map<string, ThreeDRow[]>;
  openings: Map<string, OpeningRow[]>;
  changes: Change[];
  error: string;
}

const fmt = (n: number) => (Math.round(n * 10) / 10).toLocaleString("ja-JP");

export function Building3dView({ p, r, targets, column, opts }: ViewProps) {
  const o = useMemo(() => b3dOptsOf(opts), [opts]);
  const [around, setAround] = useState(o.around);
  useEffect(() => setAround(o.around), [o.around]);
  const [moment, setMoment] = useState(-1);
  // 建物は、パネルのデータの全部（選択で絞る前。形 SHAPE はデータの SELECT * にだけ入る）
  const dataState = st.dataResults.value[p.data];
  const all = useMemo(() => {
    if (!p.data || !r?.answer) return null;
    try {
      return st.tryLocal(`SELECT * FROM ${quoteName(p.data)}`);
    } catch {
      return r.base ?? r.answer;
    }
  }, [p.data, r?.answer, dataState]);
  const target = targets[0]?.id ?? "";
  // 建物 ID の列（決めた列・建物台帳の ID の役割・BUILDING_ID の順に、データにあるもの）
  const idColumn = useMemo(() => (all ? targetColumn(all.columns, column || p.view?.column || "", "", tableOf("TBL_BUILDING")?.roles.id ?? "", ["BUILDING_ID"]) : ""), [all, column, p.view?.column]);
  const buildings = useMemo(() => (all && idColumn ? ledgerRows(all.columns, all.rows as unknown[][], idColumn, ringsOf) : []), [all, idColumn]);
  const selected = buildings.find((b) => b.id === target) ?? null;
  const shown = useMemo(() => (selected ? aroundOf(buildings, selected, around) : []), [buildings, selected, around]);
  const origin = useMemo(() => (selected ? centreOf(selected.rings) : null), [selected]);
  const ids = shown.map((b) => b.id);
  const key = `${ids.join(",")}|${origin?.join(",") ?? ""}`;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  // データを読み直したら（「更新」・自動更新）、3D の表・開口部・変更記録も読み直す（読めるまで今の形のまま）
  const read = useReadMark(p.data);
  const seen = useRef(read);
  useEffect(() => {
    if (!selected || !origin) return;
    const fresh = seen.current !== read;
    seen.current = read;
    let live = true;
    void (async () => {
      const out: Loaded = { key, rows: new Map(), openings: new Map(), changes: [], error: "" };
      const problems: string[] = [];
      await Promise.all([
        read3d(ids, origin, fresh).then((m) => { out.rows = m; }, (e: Error) => problems.push(`建物の 3D の読み込みに失敗（${e.message}）`)),
        readOpenings(ids).then((m) => { out.openings = m; }, (e: Error) => problems.push(`開口部の読み込みに失敗（${e.message}）`)),
        readChanges(selected.id).then((c) => { out.changes = c; }, (e: Error) => problems.push(`変更記録の読み込みに失敗（${e.message}）`)),
      ]);
      out.error = problems.join("。");
      if (live) setLoaded(out);
    })();
    return () => { live = false; };
    // key がそろえば同じ読み込み
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, read]);
  useEffect(() => setMoment(-1), [target]);

  const names = useMemo(() => ledgerNames(), []);
  const moments = useMemo(() => (loaded?.key === key ? momentsOf(loaded.changes, names) : []), [loaded, key, names]);
  const m: Moment | null = moment >= 0 ? moments[moment] ?? null : null;
  const stages = useMemo((): Stage[] => {
    if (!selected || !origin || loaded?.key !== key) return [];
    const make = (b: LedgerBuilding | null, id: string): Shown => {
      if (!b) return { id, name: selected.name, state: "", faces: [], lod: 0, from: "なし（台帳に未登録）", top: null, outline: [] };
      return shownOf(b, loaded.rows.get(b.id) ?? [], loaded.openings.get(b.id) ?? [], origin);
    };
    const others = shown.slice(1).map((b) => make(b, b.id));
    const color = (b: LedgerBuilding | null) => STATE_COLORS[b?.state ?? ""] ?? STATE_COLORS[UNKNOWN];
    if (!m) return [{ label: "", buildings: [make(selected, selected.id), ...others], selected: selected.id, outlineColor: color(selected) }];
    const before = asOf(selected, loaded.changes, m.at - 1, names);
    const after = asOf(selected, loaded.changes, m.until, names);
    return [
      { label: `前（${timeText(m.at)} より前）`, buildings: [make(before, selected.id), ...others], selected: selected.id, outlineColor: color(before) },
      { label: `後（${timeText(m.until)}）`, buildings: [make(after, selected.id), ...others], selected: selected.id, outlineColor: color(after) },
    ];
  }, [selected, origin, loaded, key, shown, m, names]);

  if (!all) return <div className="flex h-full"><div className="m-auto"><Spinner /></div></div>;
  if (!selected) {
    return <Note>{target ? `建物「${target}」の外形（SHAPE）なし（データに形状の列が必要: SELECT *）` : "建物を選択"}</Note>;
  }
  const mine = stages[0]?.buildings[0];
  return (
    <div className="b3d flex h-full min-h-0 flex-col gap-1.5">
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        <span className="b3dTitle min-w-0 overflow-hidden text-ellipsis whitespace-nowrap font-medium">{selected.name || selected.id}</span>
        {selected.state ? (
          <span className="inline-flex items-center gap-1">
            <span className="inline-block size-2.5 rounded-full" style={{ background: STATE_COLORS[selected.state] ?? STATE_COLORS[UNKNOWN] }} aria-hidden />
            {selected.state}
          </span>
        ) : null}
        {mine && !m ? <span className="b3dFrom text-muted-foreground">{mine.top !== null ? `高さ ${fmt(mine.top)} m・` : ""}{mine.from}{mine.lod ? `・LOD${mine.lod}` : ""}</span> : null}
        <span className="ml-auto inline-flex items-center gap-1.5">
          <NativeSelect size="sm" value={String(around)} aria-label="周りの範囲" onChange={(e) => setAround(Number(e.target.value))}>
            {AROUND_CHOICES.map(([k, l]) => <NativeSelectOption key={k} value={String(k)}>{k ? `周り ${l}` : l}</NativeSelectOption>)}
          </NativeSelect>
          <NativeSelect size="sm" value={String(moment)} aria-label="変化の前後" disabled={!moments.length} onChange={(e) => setMoment(Number(e.target.value))}>
            <NativeSelectOption value="-1">{moments.length ? "現在の形状" : "変更の記録なし"}</NativeSelectOption>
            {moments.map((x, i) => <NativeSelectOption key={i} value={String(i)}>{`${timeText(x.at)} の前後（${x.what.join("・")}）`}</NativeSelectOption>)}
          </NativeSelect>
        </span>
      </div>
      {loaded?.error ? <Notice tone="warn" className="shrink-0">{loaded.error}</Notice> : null}
      <div className="relative min-h-0 flex-1 overflow-hidden rounded-md border">
        {loaded?.key === key ? <Viewer stages={stages} engine={o.engine} /> : <div className="flex h-full"><div className="m-auto"><Spinner /></div></div>}
      </div>
      {m ? <Note className="shrink-0">{`変更: ${m.what.join("・")}${m.source ? `（${m.source}${m.image ? `・画像 ${m.image}` : ""}）` : ""}。周りの建物は現在の形状`}</Note> : null}
      <Legend />
    </div>
  );
}

/** このパネルが暗い背景か。 */
const useDark = (): boolean => {
  const { dark } = useLook();
  return dark ?? isDark(st.layout.value.theme);
};

/** 面の色の凡例（MIKAGE の「立体」と同じ色）。 */
function Legend() {
  const pal = paletteOf(useDark());
  const items: [string, string][] = [
    ["屋根", faceColor({ kind: "roof", rings: [] }, pal)], ["壁", faceColor({ kind: "wall", rings: [] }, pal)],
    ["窓", faceColor({ kind: "opening", rings: [], what: "窓" }, pal)], ["扉", faceColor({ kind: "opening", rings: [], what: "扉" }, pal)],
    ["開いた開口部", faceColor({ kind: "opening", rings: [], state: "開" }, pal)],
  ];
  return (
    <div className="b3dLegend flex shrink-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
      {items.map(([l, c]) => (
        <span key={l} className="inline-flex items-center gap-1"><span className="inline-block size-2.5 rounded-sm border" style={{ background: c }} aria-hidden />{l}</span>
      ))}
      <span>選択した建物の外形は状態の色・周りの建物は淡色・格子は 10 m</span>
    </div>
  );
}

/** 絵（Three.js か Canvas）と、北の印・場面の名前・建物の説明（指したとき）。 */
function Viewer({ stages, engine }: { stages: Stage[]; engine: Engine }) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<ThreeView | CanvasView | null>(null);
  const [heading, setHeading] = useState(35);
  const [tip, setTip] = useState<{ s: Shown; x: number; y: number } | null>(null);
  const [kind, setKind] = useState<"webgl" | "canvas">(engine === "canvas" ? "canvas" : "webgl");
  const dark = useDark();
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const hover = (s: Shown | null, x: number, y: number) => setTip(s ? { s, x, y } : null);
    let v: ThreeView | CanvasView;
    let k: "webgl" | "canvas" = "canvas";
    if (engine === "auto" && webglOk()) {
      try {
        v = new ThreeView(el, paletteOf(dark), hover);
        k = "webgl";
      } catch {
        v = new CanvasView(el, paletteOf(dark), hover);
      }
    } else v = new CanvasView(el, paletteOf(dark), hover);
    v.onChange(() => setHeading(v.heading()));
    view.current = v;
    setKind(k);
    return () => {
      v.dispose();
      view.current = null;
    };
  }, [engine, dark]);
  useEffect(() => {
    const v = view.current;
    if (!v) return;
    v.set(stages, paletteOf(dark));
    setHeading(v.heading());
  }, [stages, dark, kind, engine]);
  return (
    <div className="relative h-full w-full" data-engine={kind}>
      <div ref={host} className="absolute inset-0" />
      {stages.length > 1 ? stages.map((s, i) => (
        <span key={i} className="b3dStage pointer-events-none absolute top-1 rounded bg-background/80 px-1.5 text-xs font-medium" style={{ left: `calc(${(i * 100) / stages.length}% + 6px)` }}>{s.label}</span>
      )) : null}
      {stages.length > 1 ? <span className="pointer-events-none absolute inset-y-0 left-1/2 w-px bg-border" aria-hidden /> : null}
      <svg className="pointer-events-none absolute right-2 top-2 size-9" viewBox="-18 -18 36 36" role="img" aria-label="北">
        <circle r="16" className="fill-background/80 stroke-border" />
        <g transform={`rotate(${-heading})`}>
          <path d="M0 -12 L5 3 L0 0 L-5 3 Z" fill={paletteOf(dark).north} />
        </g>
        <text y="14" textAnchor="middle" fontSize="8" className="fill-muted-foreground">北</text>
      </svg>
      <span className="pointer-events-none absolute bottom-1 right-2 text-[10px] text-muted-foreground">{kind === "webgl" ? "WebGL" : engine === "canvas" ? "Canvas" : "Canvas（WebGL は使用不可）"}</span>
      {tip ? (
        <div className="b3dTip pointer-events-none absolute z-10 max-w-64 rounded-md border bg-popover px-2 py-1 text-xs text-popover-foreground shadow" style={{ left: tip.x + 12, top: tip.y + 12 }}>
          <div className="font-medium">{tip.s.name || tip.s.id}</div>
          <div className="text-muted-foreground">{[tip.s.state, tip.s.top !== null ? `高さ ${fmt(tip.s.top)} m` : "", tip.s.from, tip.s.lod ? `LOD${tip.s.lod}` : ""].filter(Boolean).join("・")}</div>
        </div>
      ) : null}
    </div>
  );
}

/** パネルの編集の欄（周りの範囲・描き方）。 */
export function Building3dFields({ opts, setOpts }: ViewFieldsProps) {
  const o = b3dOptsOf(opts);
  const has3d = Boolean(tableOf("TBL_BUILDING_3D"));
  return (
    <>
      <FieldRow label="周りの建物" note={`選択した建物からこの距離以内の建物も淡色で表示（近い順に ${MOST_AROUND} 棟まで）`}>
        <NativeSelect size="sm" value={String(o.around)} aria-label="周りの範囲（既定）" onChange={(e) => setOpts({ ...o, around: Number(e.target.value) })}>
          {AROUND_CHOICES.map(([k, l]) => <NativeSelectOption key={k} value={String(k)}>{l}</NativeSelectOption>)}
        </NativeSelect>
      </FieldRow>
      <FieldRow label="描き方" note={has3d ? "3D の表（建物の 3D）の詳細な形状も描画" : "設定ファイルに建物の 3D の表（buildings.threeD）なし: 台帳の数値と箱のみ"}>
        <NativeSelect size="sm" value={o.engine} aria-label="描き方" onChange={(e) => setOpts({ ...o, engine: e.target.value as Engine })}>
          {ENGINES.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
        </NativeSelect>
      </FieldRow>
    </>
  );
}
