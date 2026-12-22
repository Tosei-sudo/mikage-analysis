// 地図・3D マップのパネルに共通の部品: 背景地図の選び方・凡例・押した記録の属性の窓・吹き出し・下に出す知らせ。
import { signal } from "@preact/signals-react";
import { LayersIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem } from "@/components/ui/dropdown-menu";
import { Note } from "@/components/app";
import { skyKey } from "../icons/sky";
import { heatCss } from "../map/heat";
import * as ms from "../ui/map/state";
import { MAP_STYLE_ROWS, type MapInputs } from "./map-inputs";
import type { Panel } from "./model";
import type { LegendGroup } from "./panel-map";
import { SkyText } from "./SkyText";
import { skySteps } from "./state";
import { valueText } from "./values";

/** パネルで選んだ背景地図（パネルの id → 地図と、そのときのパネルの決め方。編集で決め方を変えたら、そちらに従う）。 */
const pickedBases = signal<Record<string, { id: string; over: string }>>({});

/** パネルの背景地図と、選び直す関数: パネルで選んだもの（ページを開いている間。大きく表示しても同じ）→ パネルの決め方 → 地図の画面のもの。 */
export function useBase(p: Panel): [string, (id: string) => void] {
  const own = p.mapOpts?.base ?? "";
  const picks = pickedBases.value;
  const all = ms.baseMap.value;
  const now = picks[p.id]?.over === own ? picks[p.id].id : own && ms.baseMaps().some((b) => b.id === own) ? own : all;
  return [now, (id) => { pickedBases.value = { ...picks, [p.id]: { id, over: own } }; }];
}

/** メニューの「背景地図」。 */
export function BaseItems({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  return (
    <>
      <DropdownMenuLabel className="inline-flex items-center gap-1 text-xs text-muted-foreground"><LayersIcon className="size-3.5" />背景地図</DropdownMenuLabel>
      <DropdownMenuRadioGroup value={value} onValueChange={onChange}>
        <DropdownMenuRadioItem value="">なし</DropdownMenuRadioItem>
        {ms.baseMaps().map((b) => <DropdownMenuRadioItem key={b.id} value={b.id}>{b.label}</DropdownMenuRadioItem>)}
      </DropdownMenuRadioGroup>
    </>
  );
}

/** 凡例。 */
export function MapLegend({ groups }: { groups: LegendGroup[] }) {
  return (
    <div className="mapLegend absolute bottom-6 left-1.5 z-10 max-h-[70%] max-w-[60%] overflow-auto rounded-md border bg-card/95 px-2 py-1.5 text-[11px] shadow-xs">
      {groups.map((g, i) => (
        <div key={i} className="flex flex-col gap-0.5 not-first:mt-1.5">
          {groups.length > 1 || g.heat ? <div className="font-semibold">{g.name}</div> : null}
          {g.heat ? (
            <div className="flex items-center gap-1"><span>少</span><span className="h-2 w-20 rounded-sm" style={{ background: heatCss() }} /><span>多</span></div>
          ) : g.items.map(([c, l]) => ({ c, l, sky: skyKey(l, skySteps.value) })).sort((a, b) => (a.sky?.at ?? 99) - (b.sky?.at ?? 99)).map(({ c, l, sky }, k) => {
            if (sky) return <div key={k} className="skyKey flex items-center gap-1.5"><img src={sky.url} alt={l} className="size-4" />{sky.label}</div>;
            return <div key={k} className="flex items-center gap-1.5"><span className={cn("size-2.5 shrink-0 rounded-sm", c !== "transparent" && "outline -outline-offset-1 outline-foreground/20")} style={{ background: c }} /><span className="overflow-hidden text-ellipsis whitespace-nowrap">{l}</span></div>;
          })}
        </div>
      ))}
    </div>
  );
}

const POPUP_W = 260;

/** 押した記録の属性の窓。 */
export function MapPopup({ columns, row, at, box, title, onClose }: { columns: string[]; row: unknown[]; at: { x: number; y: number }; box: HTMLElement | null; title: string; onClose: () => void }) {
  const w = box?.clientWidth ?? 600;
  const h = box?.clientHeight ?? 400;
  const left = Math.max(4, Math.min(at.x + 10, w - POPUP_W - 4));
  const up = at.y > h / 2;
  const cols = columns.filter((c) => !/^SHAPE$/i.test(c));
  return (
    <div role="dialog" aria-label={`${title || "地図"}の記録`} className="mapPopup absolute z-20 flex flex-col rounded-md border bg-popover text-xs shadow-md"
      style={{ left, width: POPUP_W, ...(up ? { bottom: h - at.y + 8, maxHeight: at.y - 12 } : { top: at.y + 8, maxHeight: h - at.y - 12 }) }}>
      <div className="flex items-center justify-between border-b py-0.5 pr-0.5 pl-2">
        <span className="font-semibold">記録</span>
        <Button variant="ghost" size="icon-xs" aria-label="閉じる" onClick={onClose}><XIcon /></Button>
      </div>
      <dl className="grid min-h-0 grid-cols-[minmax(4rem,max-content)_1fr] gap-x-2 gap-y-0.5 overflow-auto px-2 py-1">
        {cols.map((c) => (
          <div key={c} className="contents">
            <dt className="overflow-hidden text-ellipsis whitespace-nowrap text-muted-foreground" title={c}>{c}</dt>
            <dd className="break-words"><SkyText text={valueText(row[columns.indexOf(c)])} /></dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/** マウスの下の記録の吹き出し。 */
export function MapTip({ tip }: { tip: { text: string; x: number; y: number } | null }) {
  if (!tip) return null;
  return <div className="pointer-events-none absolute z-10 max-w-64 rounded border bg-popover px-2 py-1 text-xs whitespace-pre-wrap shadow" style={{ left: tip.x + 12, top: tip.y + 12 }}>{tip.text}</div>;
}

/** 地図の下に出す知らせ（読めなかった理由・位置の列なし・式の見た目）。base は背景地図を読めなかった理由。 */
export function MapNotes({ p, m, base }: { p: Panel; m: MapInputs; base: string }) {
  return (
    <>
      {typeof m.specs === "string" && m.inputs.length ? <Note className="pt-1 text-destructive">{p.title || "パネルの問い"}: {m.specs}</Note> : null}
      {m.layerNotes.map((t) => <Note key={t} className="layerProblem pt-1 text-destructive">{t}</Note>)}
      {m.needsAreas && ms.areaProblem.value ? <Note className="pt-1 text-destructive">{ms.areaProblem.value}</Note> : null}
      {base ? <Note className="baseProblem pt-1 text-destructive">{base}</Note> : null}
      {m.error ? <Note className="pt-1 text-destructive">{m.error}</Note> : null}
      {m.plain ? <Note className="pt-1">{MAP_STYLE_ROWS.toLocaleString("ja-JP")} 行を超えるため式の見た目は不使用</Note> : null}
    </>
  );
}
