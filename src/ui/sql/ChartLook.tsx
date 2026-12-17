// グラフの見た目: 系列ごとの色と凡例（SQL の画面のグラフとダッシュボードのグラフのパネル）。
import { useState } from "react";
import { PaletteIcon, RotateCcwIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Note } from "@/components/app";
import { hexColor } from "../../icons/picker";
import { seriesColor } from "./chart-deck";
import { LEGEND_MODES, type LegendMode } from "./chart-model";

export interface LookValue {
  colors?: Record<string, string>;
  legend?: LegendMode;
}

/** 系列の色と凡例を決める欄（series は今の結果の系列）。 */
export function ChartLookFields({ value, series, onChange }: { value: LookValue; series: { name: string; other: boolean }[]; onChange: (v: LookValue) => void }) {
  const colors = value.colors ?? {};
  const set = (name: string, color: string | null) => {
    const next = { ...colors };
    if (color) next[name] = color;
    else delete next[name];
    onChange({ ...value, colors: Object.keys(next).length ? next : undefined });
  };
  return (
    <div className="flex flex-col gap-2 text-xs">
      <label className="flex items-center gap-2">
        <span className="w-12 shrink-0 text-muted-foreground">凡例</span>
        <NativeSelect size="sm" value={value.legend ?? "auto"} aria-label="凡例" onChange={(e) => onChange({ ...value, legend: e.target.value === "auto" ? undefined : e.target.value as LegendMode })}>
          {LEGEND_MODES.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
        </NativeSelect>
      </label>
      <div className="flex flex-col gap-1">
        <span className="text-muted-foreground">系列の色</span>
        {series.length ? (
          <ul className="flex max-h-56 flex-col gap-1 overflow-auto">
            {series.map((s, i) => {
              const own = colors[s.name];
              return (
                <li key={s.name} className="flex items-center gap-2">
                  <input type="color" className="h-6 w-8 shrink-0 cursor-pointer rounded border bg-transparent p-0" value={own ?? hexColor(seriesColor(i, s.other))}
                    aria-label={`「${s.name}」の色`} onChange={(e) => set(s.name, e.target.value)} />
                  <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap" title={s.name}>{s.name}</span>
                  {own ? <Button variant="ghost" size="icon-xs" title="既定の色に戻す" aria-label={`「${s.name}」の色を既定に戻す`} onClick={() => set(s.name, null)}><RotateCcwIcon /></Button> : null}
                </li>
              );
            })}
          </ul>
        ) : <Note>系列なし（結果を出すと選択可能）</Note>}
      </div>
      <Note>凡例を押すとその系列の表示・非表示、ダブルクリックでその系列のみ表示</Note>
    </div>
  );
}

/** 「色と凡例」のボタン（押すと欄を開く。系列は開いたときに求める）。 */
export function ChartLookButton({ value, series, onChange }: { value: LookValue; series: () => { name: string; other: boolean }[]; onChange: (v: LookValue) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" className="chartLook"><PaletteIcon />色と凡例</Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 p-3">
        {open ? <ChartLookFields value={value} series={series()} onChange={onChange} /> : null}
      </PopoverContent>
    </Popover>
  );
}
