// グラフの見た目: 系列ごとの色と凡例、細かな決め方（向き・積み上げ・基準線など。SQL の画面のグラフとダッシュボードのグラフのパネル）。
import { useState, type ReactNode } from "react";
import { PaletteIcon, PlusIcon, RotateCcwIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Check, Note } from "@/components/app";
import { hexColor } from "../../icons/picker";
import { seriesColor } from "./chart-deck";
import { LEGEND_MODES, TIME_PARTS, barVertical, seriesOf, type ChartBand, type ChartGuide, type ChartKind, type ChartOpts, type LegendMode, type Model, type TimePart } from "./chart-model";
import { UNUSUAL_BY, UNUSUAL_K, type UnusualBy } from "./chart-unusual";

export interface LookValue {
  colors?: Record<string, string>;
  legend?: LegendMode;
  opts?: ChartOpts;
}

const LEGEND_AT: [NonNullable<ChartOpts["legendAt"]>, string][] = [["top", "上"], ["bottom", "下"], ["left", "左"], ["right", "右"]];
const SORTS: ["" | NonNullable<ChartOpts["sort"]>, string][] = [["", "問いの順"], ["value", "値の大きい順"], ["valueAsc", "値の小さい順"], ["name", "名前の順"]];
const STACKS: ["" | NonNullable<ChartOpts["stack"]>, string][] = [["", "並べる"], ["stack", "積み上げ"], ["percent", "100% 積み上げ"]];

/** 空の決め方は落とす（保存する JSON を短く）。 */
function tidy(o: ChartOpts): ChartOpts | undefined {
  const out = Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== false && v !== "" && !(Array.isArray(v) && !v.length))) as ChartOpts;
  return Object.keys(out).length ? out : undefined;
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-2">
      <span className="w-16 shrink-0 text-muted-foreground">{label}</span>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">{children}</div>
    </div>
  );
}

/** グラフの細かな決め方（種類に合うものだけ）。series は今の結果の系列（右の軸を選ぶ）、ordered は項目に並びがある（自動の向きが縦棒）。 */
export function ChartOptsFields({ kind, value, series, ordered = false, onChange }: { kind: ChartKind; value: ChartOpts | undefined; series: string[]; ordered?: boolean; onChange: (v: ChartOpts | undefined) => void }) {
  const o = value ?? {};
  const set = (patch: Partial<ChartOpts>) => onChange(tidy({ ...o, ...patch }));
  const bar = kind === "bar";
  const columns = bar && (o.orient ? o.orient === "v" : ordered);
  const lineLike = kind === "line" || kind === "area";
  const guides = o.guides ?? [];
  const bands = o.bands ?? [];
  const setGuide = (i: number, patch: Partial<ChartGuide>) => set({ guides: guides.map((g, k) => (k === i ? { ...g, ...patch } : g)) });
  const setBand = (i: number, patch: Partial<ChartBand>) => set({ bands: bands.map((b, k) => (k === i ? { ...b, ...patch } : b)) });
  const marks = new Set(o.marks ?? []);
  const toggleMark = (m: "avg" | "median", on: boolean) => { const next = new Set(marks); if (on) next.add(m); else next.delete(m); set({ marks: [...next] as ("avg" | "median")[] }); };
  const heat = o.heat ?? { rows: "weekday" as TimePart, cols: "hour" as TimePart };
  // 足した形: 箱ひげは向き・並べ方・基準線、タイムラインは行の並べ方、凡例はタイムラインとレーダー、値の表示は箱ひげ・タイムライン以外
  const box = kind === "box";
  const flat = kind === "sankey" || kind === "treemap" || kind === "sunburst" || kind === "funnel";
  return (
    <div className="chartOpts flex flex-col gap-2 text-xs">
      {box ? (
        <Row label="向き">
          <NativeSelect size="sm" value={o.orient ?? ""} aria-label="箱の向き" onChange={(e) => set({ orient: e.target.value === "h" ? "h" : undefined })}>
            <NativeSelectOption value="">縦の箱</NativeSelectOption><NativeSelectOption value="h">横の箱</NativeSelectOption>
          </NativeSelect>
        </Row>
      ) : null}
      {box || kind === "timeline" ? (
        <Row label="並べ方">
          <NativeSelect size="sm" value={o.sort ?? ""} aria-label="並べ方" onChange={(e) => set({ sort: (e.target.value || undefined) as ChartOpts["sort"] })}>
            {(box ? [["", "名前の順"], ["value", "中央値の大きい順"], ["valueAsc", "中央値の小さい順"]] : [["", "始まりの早い順"], ["name", "名前の順"], ["data", "データの順"]]).map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
          </NativeSelect>
        </Row>
      ) : null}
      {bar ? (
        <Row label="向き">
          <NativeSelect size="sm" value={o.orient ?? ""} aria-label="棒の向き" onChange={(e) => set({ orient: e.target.value === "v" || e.target.value === "h" ? e.target.value : undefined })}>
            <NativeSelectOption value="">自動（日付・月・曜日・幅は縦棒、ほかは横棒）</NativeSelectOption>
            <NativeSelectOption value="h">横棒</NativeSelectOption><NativeSelectOption value="v">縦棒</NativeSelectOption>
          </NativeSelect>
        </Row>
      ) : null}
      {bar || lineLike ? (
        <Row label="系列">
          <NativeSelect size="sm" value={o.stack ?? ""} aria-label="積み上げ" onChange={(e) => set({ stack: (e.target.value || undefined) as ChartOpts["stack"] })}>
            {STACKS.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
          </NativeSelect>
          {lineLike ? <Check checked={Boolean(o.smooth)} onChange={(v) => set({ smooth: v || undefined })} className="text-xs">滑らかな線</Check> : null}
        </Row>
      ) : null}
      {bar || kind === "pie" ? (
        <Row label="並べ方">
          <NativeSelect size="sm" value={o.sort ?? ""} aria-label="並べ方" onChange={(e) => set({ sort: (e.target.value || undefined) as ChartOpts["sort"] })}>
            {SORTS.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
          </NativeSelect>
        </Row>
      ) : null}
      {kind === "pie" ? (
        <Row label="円">
          <label className="inline-flex items-center gap-1">ドーナツ
            <Input type="number" min={0} max={80} step={10} className="h-7 w-16 text-xs" aria-label="内側の半径（%）" value={o.donut ?? 0} onChange={(e) => set({ donut: Number(e.target.value) > 0 ? Math.min(80, Number(e.target.value)) : undefined })} />%
          </label>
          <label className="inline-flex items-center gap-1">「その他」に
            <Input type="number" min={0} max={50} step={1} className="h-7 w-16 text-xs" aria-label="「その他」にまとめる割合（%）" value={o.other ?? 0} onChange={(e) => set({ other: Number(e.target.value) > 0 ? Math.min(50, Number(e.target.value)) : undefined })} />% 未満
          </label>
        </Row>
      ) : null}
      {kind === "hist" ? (
        <Row label="ビンの数">
          <Input type="number" min={2} max={100} className="h-7 w-20 text-xs" aria-label="ビンの数" placeholder="自動" value={o.bins ?? ""} onChange={(e) => set({ bins: e.target.value ? Math.min(100, Math.max(2, Math.round(Number(e.target.value)))) : undefined })} />
        </Row>
      ) : null}
      {kind === "heat" ? (
        <Row label="行と列">
          <NativeSelect size="sm" value={heat.rows} aria-label="ヒートの行" onChange={(e) => set({ heat: { ...heat, rows: e.target.value as TimePart } })}>
            {TIME_PARTS.map(([k, l]) => <NativeSelectOption key={k} value={k}>行: {l}</NativeSelectOption>)}
          </NativeSelect>
          <NativeSelect size="sm" value={heat.cols} aria-label="ヒートの列" onChange={(e) => set({ heat: { ...heat, cols: e.target.value as TimePart } })}>
            {TIME_PARTS.map(([k, l]) => <NativeSelectOption key={k} value={k}>列: {l}</NativeSelectOption>)}
          </NativeSelect>
        </Row>
      ) : null}
      {box || kind === "timeline" ? null : <Row label="文字">
        <Check checked={Boolean(o.labels)} onChange={(v) => set({ labels: v || undefined })} className="text-xs">値を表示</Check>
        {lineLike || columns || kind === "hist" ? <Check checked={Boolean(o.rotate)} onChange={(v) => set({ rotate: v || undefined })} className="text-xs">横軸の文字を斜めに</Check> : null}
      </Row>}
      {kind !== "heat" && !flat && !box ? (
        <Row label="凡例の位置">
          <NativeSelect size="sm" value={o.legendAt ?? "top"} aria-label="凡例の位置" onChange={(e) => set({ legendAt: e.target.value === "top" ? undefined : e.target.value as ChartOpts["legendAt"] })}>
            {LEGEND_AT.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
          </NativeSelect>
        </Row>
      ) : null}
      {(lineLike || columns) && series.length >= 2 && o.stack !== "percent" ? (
        <Row label="右の軸">
          {series.map((n) => (
            <Check key={n} checked={(o.right ?? []).includes(n)} className="text-xs" label={`「${n}」を右の軸に`}
              onChange={(v) => set({ right: v ? [...(o.right ?? []), n] : (o.right ?? []).filter((x) => x !== n) })}>{n}</Check>
          ))}
        </Row>
      ) : null}
      {bar || lineLike || kind === "hist" ? (
        <Row label="線">
          <Check checked={marks.has("avg")} onChange={(v) => toggleMark("avg", v)} className="text-xs">平均</Check>
          <Check checked={marks.has("median")} onChange={(v) => toggleMark("median", v)} className="text-xs">中央値</Check>
        </Row>
      ) : null}
      {bar || lineLike ? (
        <Row label="いつもと違う">
          <NativeSelect size="sm" value={o.unusual?.by ?? ""} aria-label="いつもと違うに印" title="ふだんの幅（平均 ± 標準偏差の何倍か）の外の点に印。折れ線・面は幅を帯で表示"
            onChange={(e) => set({ unusual: e.target.value ? { by: e.target.value as UnusualBy, k: o.unusual?.k ?? 2 } : undefined })}>
            <NativeSelectOption value="">印なし</NativeSelectOption>
            {UNUSUAL_BY.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
          </NativeSelect>
          {o.unusual ? (
            <NativeSelect size="sm" value={String(o.unusual.k)} aria-label="ふだんの幅" onChange={(e) => set({ unusual: { ...o.unusual!, k: Number(e.target.value) } })}>
              {UNUSUAL_K.map((k) => <NativeSelectOption key={k} value={String(k)}>± {k}σ</NativeSelectOption>)}
            </NativeSelect>
          ) : null}
        </Row>
      ) : null}
      {kind !== "pie" && kind !== "heat" && !flat && kind !== "radar" && kind !== "timeline" ? (
        <div className="flex flex-col gap-1">
          <span className="text-muted-foreground">基準線（目標・上限など、値の軸の上の線）</span>
          {guides.map((g, i) => (
            <div key={i} className="guide flex items-center gap-1">
              <Input type="number" className="h-7 w-24 text-xs" aria-label="基準線の値" value={Number.isFinite(g.value) ? g.value : ""} onChange={(e) => setGuide(i, { value: Number(e.target.value) })} />
              <Input className="h-7 min-w-0 flex-1 text-xs" aria-label="基準線の名前" placeholder="名前（目標など）" value={g.label} onChange={(e) => setGuide(i, { label: e.target.value })} />
              <input type="color" className="h-6 w-8 shrink-0 cursor-pointer rounded border bg-transparent p-0" aria-label="基準線の色" value={g.color ?? "#5d6677"} onChange={(e) => setGuide(i, { color: e.target.value })} />
              <Button variant="ghost" size="icon-xs" aria-label="この基準線を削除" onClick={() => set({ guides: guides.filter((_g, k) => k !== i) })}><XIcon /></Button>
            </div>
          ))}
          <div><Button variant="outline" size="xs" disabled={guides.length >= 8} onClick={() => set({ guides: [...guides, { value: 0, label: "" }] })}><PlusIcon />基準線を追加</Button></div>
        </div>
      ) : null}
      {bar || lineLike || kind === "scatter" ? (
        <div className="flex flex-col gap-1">
          <span className="text-muted-foreground">網掛け（{bar ? "項目" : "横軸"}の範囲。日付は YYYY-MM-DD）</span>
          {bands.map((b, i) => (
            <div key={i} className="band flex items-center gap-1">
              <Input className="h-7 w-28 text-xs" aria-label="網掛けの始め" placeholder="から" value={b.from} onChange={(e) => setBand(i, { from: e.target.value })} />
              <span>〜</span>
              <Input className="h-7 w-28 text-xs" aria-label="網掛けの終わり" placeholder="まで" value={b.to} onChange={(e) => setBand(i, { to: e.target.value })} />
              <Input className="h-7 min-w-0 flex-1 text-xs" aria-label="網掛けの名前" placeholder="名前" value={b.label} onChange={(e) => setBand(i, { label: e.target.value })} />
              <Button variant="ghost" size="icon-xs" aria-label="この網掛けを削除" onClick={() => set({ bands: bands.filter((_b, k) => k !== i) })}><XIcon /></Button>
            </div>
          ))}
          <div><Button variant="outline" size="xs" disabled={bands.length >= 8} onClick={() => set({ bands: [...bands, { from: "", to: "", label: "" }] })}><PlusIcon />網掛けを追加</Button></div>
        </div>
      ) : null}
    </div>
  );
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

/** 「見た目」のボタン（色と凡例・細かな決め方。押すと欄を開く。グラフの中身（系列・並び）は開いたときに求める）。 */
export function ChartLookButton({ kind, value, model, onChange }: { kind: ChartKind; value: LookValue; model: () => Model | null; onChange: (v: LookValue) => void }) {
  const [open, setOpen] = useState(false);
  const m = open ? model() : null;
  const list = m ? seriesOf(m) : [];
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" className="chartLook"><PaletteIcon />見た目</Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="max-h-[70vh] w-96 overflow-auto p-3">
        {open ? (
          <div className="flex flex-col gap-3">
            <ChartOptsFields kind={kind} value={value.opts} series={list.filter((x) => !x.other).map((x) => x.name)} ordered={Boolean(m && barVertical(m, undefined))} onChange={(opts) => onChange({ ...value, opts })} />
            {kind !== "heat" ? <ChartLookFields value={value} series={list} onChange={onChange} /> : null}
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
