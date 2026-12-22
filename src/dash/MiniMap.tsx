// パネルの中の小さな地図（観測記録の分析のパネルが、計算した結果を地図で見せる）。地図のパネルと同じ OpenLayers の地図
// （PanelMap）・背景地図・凡例で、レイヤーはパネルが作った行（形状の WKT の列）と描き方。押した行をパネルに返す。
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { type Hit, type LegendGroup, type MapInput, PanelMap } from "./panel-map";
import { useCalmKey } from "../core/look";
import type { LayerSpec } from "../map/spec";
import * as ms from "../ui/map/state";

/** 1 つのレイヤー（行と描き方）。key はパネルの中で重ならない名前。 */
export interface MiniLayer {
  key: string;
  title: string;
  columns: string[];
  rows: unknown[][];
  spec: LayerSpec;
}

/** 形状の WKT の列を、色分けの列の値ごとの色で描く決め方（draw: point・area）。 */
export function miniSpec(name: string, draw: "point" | "area", color: string, colors: Record<string, string>, shape = "SHAPE"): LayerSpec {
  return {
    name, draw, place: { kind: "wkt", col: shape }, place2: null, time: "", group: "", color, colorMode: "category", size: "", weight: "",
    radius: 16, cell: 1, cellShape: "hex", agg: "count", cluster: false, opacity: draw === "area" ? 0.55 : 0.95, visible: true,
    icons: Object.fromEntries(Object.entries(colors).map(([k, c]) => [k, { color: c }])),
  };
}

const NONE = new Set<number>();

/**
 * layers: 描くもの（変わったら描き直す。fit が変わったら寄せ直す）。selected: レイヤーごとの印を付ける行。
 * onPick: 押した行（何もないところは null）。
 */
export function MiniMap({ layers, fit, selected, onPick, className }: {
  layers: MiniLayer[];
  fit: string;
  selected?: Map<string, Set<number>>;
  onPick?: (key: string, row: number, add: boolean) => void;
  className?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const ctl = useRef<PanelMap | null>(null);
  const [legend, setLegend] = useState<LegendGroup[]>([]);
  const [tip, setTip] = useState<{ text: string; x: number; y: number } | null>(null);
  const pick = useRef<(hit: Hit | null, add: boolean) => void>(() => {});
  pick.current = (hit, add) => { if (hit) onPick?.(hit.key, hit.row, add); };
  useEffect(() => {
    if (!box.current) return;
    ctl.current = new PanelMap(box.current, (hit, add) => pick.current(hit, add), (text, x, y) => setTip(text ? { text, x, y } : null));
    return () => { ctl.current?.dispose(); ctl.current = null; };
  }, []);
  const base = ms.baseMap.value;
  useEffect(() => { ctl.current?.setBase(base); }, [base]);
  const at = useRef(Date.now());
  const lookKey = useCalmKey();
  useEffect(() => {
    if (!ctl.current) return;
    at.current = Date.now();
    const inputs: MapInput[] = layers.map((l) => ({
      key: l.key, specs: [{ ...l.spec, name: l.title }], data: { columns: l.columns, rows: l.rows, at: at.current, text: l.key }, looks: null,
      selected: selected?.get(l.key) ?? NONE, areas: null, ...(layers.length > 1 ? { title: l.title } : {}),
    }));
    setLegend(ctl.current.set(inputs, fit, `${fit}|${at.current}`));
  }, [layers, fit, lookKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const marks = selected ? [...selected].map(([k, v]) => `${k}:${[...v].slice(0, 500).join(",")}`).join("|") : "";
  useEffect(() => { for (const l of layers) ctl.current?.select(l.key, selected?.get(l.key) ?? NONE); }, [marks]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className={cn("miniMap relative min-h-0 flex-1 overflow-hidden rounded-md border", className)}>
      <div ref={box} className="panelMap absolute inset-0" />
      {legend.length ? (
        <div className="mapLegend absolute bottom-6 left-1.5 z-10 max-h-[70%] max-w-[60%] overflow-auto rounded-md border bg-card/95 px-2 py-1.5 text-[11px] shadow-xs">
          {legend.map((g, i) => (
            <div key={i} className="flex flex-col gap-0.5 not-first:mt-1.5">
              {legend.length > 1 ? <div className="font-semibold">{g.name}</div> : null}
              {g.items.map(([c, l], k) => (
                <div key={k} className="flex items-center gap-1.5"><span className="size-2.5 shrink-0 rounded-sm" style={{ background: c }} /><span className="overflow-hidden text-ellipsis whitespace-nowrap">{l}</span></div>
              ))}
            </div>
          ))}
        </div>
      ) : null}
      {tip ? <div className="pointer-events-none absolute z-20 max-w-64 rounded border bg-popover px-1.5 py-0.5 text-[11px] whitespace-pre-line shadow" style={{ left: tip.x + 12, top: tip.y + 12 }}>{tip.text}</div> : null}
    </div>
  );
}
