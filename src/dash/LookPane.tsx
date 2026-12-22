// 編集中の右の欄「大きさと見た目」: このパネル（幅・高さ・文字・色・枠）と全体（テンプレート・横幅・段の高さ・パネルの間・文字・色・枠）。
// 変えるとすぐ反映、Ctrl+Z で戻る。
import { useEffect, useState, type ComponentProps, type ReactNode } from "react";
import { RotateCcwIcon, XIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Check, Note } from "@/components/app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Slider } from "@/components/ui/slider";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { COLS, GAP_PX, HEIGHT_MODES, KIND_LABEL, MAX_H, MIN_H, MIN_W, ROW_PX, SIZE_RANGE, STEPS, type HeightMode, type Panel } from "./model";
import { panelTitle } from "./PanelExtras";
import { isDark } from "../core/dark";
import { status } from "../core/esri.js";
import { PALETTES, PRESETS, ROUND_PX, ROUND_RANGE, STANDARD, TEXT_RANGE, boardShown, paletteColors, panelShown, presetOf, tokensOf, type BoardLook, type PaletteId, type PanelLook } from "./look";
import * as st from "./state";

// ---- 欄の部品 ---------------------------------------------------------------------------------------

/** 見出しのついたまとまり。 */
function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2 border-t pt-3" aria-label={title}>
      <h4 className="text-xs font-semibold">{title}</h4>
      {children}
    </section>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-7 items-center gap-2 text-xs">
      <span className="w-20 shrink-0 text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}

/** 数: 矢印（▲▼・↑↓）はすぐ、打ったときは Enter か、ほかへ移ったときに渡す（打っている途中の数で動かさない）。 */
function Num({ value, min, max, onChange, className, ...props }: { value: number; min: number; max: number; onChange: (v: number) => void } & Omit<ComponentProps<"input">, "value" | "onChange" | "min" | "max">) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = (t: string) => {
    const n = Number(t);
    if (!t.trim() || !Number.isFinite(n)) return setText(String(value));
    const v = Math.min(max, Math.max(min, Math.round(n)));
    setText(String(v));
    if (v !== value) onChange(v);
  };
  return (
    <Input {...props} type="number" min={min} max={max} step={1} value={text} className={`h-7 w-18 px-2 text-xs tabular-nums ${className ?? ""}`}
      onChange={(e) => { setText(e.target.value); if (!(e.nativeEvent as InputEvent).inputType) commit(e.target.value); }}
      onBlur={() => commit(text)} onKeyDown={(e) => { if (e.key === "Enter") commit(text); }} />
  );
}

/** つまみと数。 */
function Slide({ label, value, min, max, step = 1, unit, onChange }: { label: string; value: number; min: number; max: number; step?: number; unit: string; onChange: (v: number) => void }) {
  return (
    <Row label={label}>
      <Slider className="min-w-0 flex-1" aria-label={label} min={min} max={max} step={step} value={[Math.min(max, Math.max(min, value))]} onValueChange={([v]) => onChange(v)} />
      <Num aria-label={`${label}（${unit}）`} className="w-15" value={value} min={min} max={max} onChange={onChange} />
      <span className="w-4 text-muted-foreground">{unit}</span>
    </Row>
  );
}

/** 色: 決めていなければ今の色を薄い枠で見せて「自動」、決めたら値と、自動に戻すボタン。 */
function Color({ label, value, now, auto = "自動", onChange }: { label: string; value: string | undefined; now: string; auto?: string; onChange: (v: string | undefined) => void }) {
  return (
    <Row label={label}>
      <input type="color" aria-label={label} className={cn("h-6 w-9 shrink-0 cursor-pointer rounded border bg-transparent p-0", !value && "border-dashed")} value={value ?? now} onChange={(e) => onChange(e.target.value)} />
      {value ? (
        <>
          <span className="tabular-nums">{value}</span>
          <Button variant="ghost" size="icon-xs" className="ml-auto" title={`${auto}に戻す`} aria-label={`${label}を${auto}に戻す`} onClick={() => onChange(undefined)}><RotateCcwIcon /></Button>
        </>
      ) : <span className="text-muted-foreground">{auto}</span>}
    </Row>
  );
}

/** グラフの配色（8 色の帯から選ぶ）。 */
function Palettes({ value, dark, onChange }: { value: PaletteId; dark: boolean; onChange: (v: PaletteId) => void }) {
  return (
    <div role="radiogroup" aria-label="グラフの配色" className="flex flex-col gap-1">
      {PALETTES.map((x) => (
        <button key={x.id} type="button" role="radio" aria-checked={value === x.id} data-palette={x.id} onClick={() => onChange(x.id)}
          className={cn("flex cursor-pointer items-center gap-2 rounded-md border px-2 py-1 text-left text-xs hover:bg-muted", value === x.id && "border-primary ring-1 ring-primary")}>
          <span className="flex shrink-0 overflow-hidden rounded-sm" aria-hidden>{paletteColors(x.id, dark).map((c) => <span key={c} className="h-3.5 w-3" style={{ background: c }} />)}</span>
          <span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{x.label}</span>
        </button>
      ))}
    </div>
  );
}

type Patch<T> = { [K in keyof T]?: T[K] | undefined };

/** 文字の大きさ・枠（このパネルと全体で同じ）。look は今当たっている値。 */
function TextAndFrame({ look, onChange, children }: { look: PanelLook; onChange: (patch: Patch<PanelLook>) => void; children: ReactNode }) {
  return (
    <>
      <Section title="文字">
        <Slide label="本文" unit="%" min={TEXT_RANGE[0]} max={TEXT_RANGE[1]} step={5} value={look.text ?? 100} onChange={(text) => onChange({ text })} />
        <Slide label="題" unit="%" min={TEXT_RANGE[0]} max={TEXT_RANGE[1]} step={5} value={look.head ?? 100} onChange={(head) => onChange({ head })} />
        <Note>表の行の高さ・グラフの文字もいっしょに変わる</Note>
      </Section>
      {children}
      <Section title="枠">
        <Check checked={look.header !== false} onChange={(on) => onChange({ header: on })}>題を表示</Check>
        <Check checked={look.frame !== false} onChange={(on) => onChange({ frame: on })}>枠線</Check>
        <Slide label="角の丸み" unit="px" min={ROUND_RANGE[0]} max={ROUND_RANGE[1]} value={look.round ?? ROUND_PX} onChange={(round) => onChange({ round })} />
      </Section>
    </>
  );
}

/** 画面に出ている大きさ（px。変わったら追う）。 */
function useShownSize(id: string): { w: number; h: number } | null {
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  useEffect(() => {
    const el = document.querySelector<HTMLElement>(`.dashGrid section[data-panel="${CSS.escape(id)}"]`);
    if (!el) return setSize(null);
    const ro = new ResizeObserver(() => setSize({ w: el.offsetWidth, h: el.offsetHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, [id]);
  return size;
}

// ---- このパネル --------------------------------------------------------------------------------------

/** 全体と同じ値なら、パネルでは決めていないことにするもの。 */
const SAME = new Set(["text", "head", "round", "header", "frame", "chart"]);

function PanelPart({ p }: { p: Panel }) {
  // 重ねたタブは、重ねる先のパネルの大きさ
  const host = (p.stack && st.layout.value.panels.find((x) => x.id === p.stack)) || p;
  const shown = useShownSize(host.id);
  const { look: board, theme } = st.layout.value;
  const own = p.look ?? {};
  const now = panelShown(board, p.look, isDark(theme));
  // 全体と同じ値に戻したら、パネルの決め方は外す（あとで全体を変えたら付いてくる）
  const base: PanelLook = { text: 100, head: 100, round: ROUND_PX, header: true, frame: true, chart: "standard", ...board };
  const put = (patch: Patch<PanelLook>) => st.setPanelLook(p.id, Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, SAME.has(k) && v === base[k as keyof PanelLook] ? undefined : v])));
  return (
    <>
      <Note>「{panelTitle(p) || KIND_LABEL[p.kind]}」（ほかのパネルを押すと切り替え）</Note>
      <Section title="大きさ">
        <Row label="幅">
          <Num aria-label="幅" value={host.w * STEPS} min={MIN_W * STEPS} max={COLS * STEPS} onChange={(v) => st.resizePanel(host.id, { w: v / STEPS })} />
          <span className="text-muted-foreground">/ {COLS * STEPS}{shown ? `（約 ${shown.w} px）` : ""}</span>
        </Row>
        <Row label="高さ">
          <Num aria-label="高さ" value={host.h * STEPS} min={MIN_H * STEPS} max={MAX_H * STEPS} onChange={(v) => st.resizePanel(host.id, { h: v / STEPS })} />
          <span className="text-muted-foreground">{shown ? `約 ${shown.h} px` : ""}</span>
        </Row>
        <Note>パネルの角・辺をつかんでも変更可能。隣のパネルとの境目がいっしょに動く</Note>
      </Section>
      <TextAndFrame look={{ ...base, ...own }} onChange={put}>
        <Section title="色">
          <Color label="背景" value={own.bg} now={now.tokens["--card"]} auto="全体と同じ" onChange={(bg) => put({ bg })} />
          <Color label="文字" value={own.ink} now={now.tokens["--foreground"]} auto={own.bg ? "自動（背景に合わせる）" : "全体と同じ"} onChange={(ink) => put({ ink })} />
          <Color label="題" value={own.title} now={now.title || now.tokens["--foreground"]} auto={board?.title ? "全体と同じ" : "文字と同じ"} onChange={(title) => put({ title })} />
          <Color label="枠線" value={own.line} now={now.tokens["--border"]} auto={own.bg ? "自動（背景に合わせる）" : "全体と同じ"} onChange={(line) => put({ line })} />
          <span className="text-xs text-muted-foreground">グラフの配色</span>
          <Palettes value={own.chart ?? base.chart!} dark={now.dark} onChange={(chart) => put({ chart })} />
        </Section>
      </TextAndFrame>
      <div className="flex flex-col gap-2 border-t pt-3">
        <Button variant="outline" size="sm" onClick={() => { st.copyPanelLook(p.id); status(p.look ? "ほかのパネルも同じ見た目に変更" : "ほかのパネルの見た目を標準（全体と同じ）に変更"); }}>ほかのパネルにも同じ見た目</Button>
        <Button variant="outline" size="sm" disabled={!p.look} onClick={() => st.clearPanelLook(p.id)}>標準に戻す</Button>
      </div>
    </>
  );
}

// ---- 全体 -------------------------------------------------------------------------------------------

/** テンプレートの見本（画面の背景の上にパネル 2 枚と、グラフの色）。 */
function PresetCard({ id, label, look, on, dark }: { id: string; label: string; look: BoardLook; on: boolean; dark: boolean }) {
  const page = boardShown(look, dark);
  const panel = panelShown(look, undefined, dark);
  const t = panel.tokens;
  return (
    <button type="button" role="radio" aria-checked={on} data-preset={id} onClick={() => st.applyPreset(id)}
      className={cn("flex cursor-pointer flex-col gap-1 rounded-md border p-1 text-xs hover:bg-muted", on && "border-primary ring-1 ring-primary")}>
      <span aria-hidden className="flex h-12 w-full gap-1 rounded-sm p-1.5" style={{ background: page.tokens?.["--board"] ?? STANDARD[dark ? "dark" : "light"]["--board"] }}>
        <span className="flex flex-1 flex-col justify-between rounded-[3px] border p-1" style={{ background: t["--card"], borderColor: t["--border"] }}>
          <span className="h-1 w-4/5 rounded-full" style={{ background: t["--foreground"] }} />
          <span className="h-1 w-1/2 rounded-full" style={{ background: page.tokens?.["--primary"] ?? t["--primary"] }} />
        </span>
        <span className="flex flex-1 items-end gap-0.5 rounded-[3px] border p-1" style={{ background: t["--card"], borderColor: t["--border"] }}>
          {[60, 100, 40, 80].map((h, i) => <span key={h} className="flex-1 rounded-[1px]" style={{ height: `${h}%`, background: t[`--s${i + 1}`] }} />)}
        </span>
      </span>
      <span className="text-center">{label}</span>
    </button>
  );
}

function BoardPart() {
  const l = st.layout.value;
  const size = l.size ?? {};
  const look = l.look ?? {};
  const dark = isDark(l.theme);
  const page = boardShown(l.look, dark);
  const now = panelShown(l.look, undefined, dark);
  const std = STANDARD[page.dark ? "dark" : "light"];
  const preset = presetOf(l.look);
  const put = (patch: Patch<BoardLook>) => st.setBoardLook(patch);
  return (
    <>
    <Section title="テンプレート">
      <div role="radiogroup" aria-label="テンプレート" className="grid grid-cols-2 gap-2">
        {PRESETS.map((x) => <PresetCard key={x.id} {...x} on={preset === x.id} dark={dark} />)}
      </div>
    </Section>
    <Section title="画面の大きさ">
      <Row label="横幅">
        <NativeSelect size="sm" aria-label="画面の横幅" value={size.width ? "px" : ""}
          onChange={(e) => st.setBoardSize({ width: e.target.value ? Math.max(SIZE_RANGE.width[0], document.querySelector<HTMLElement>(".dashGrid")?.offsetWidth ?? 1600) : undefined })}>
          <NativeSelectOption value="">画面いっぱい</NativeSelectOption>
          <NativeSelectOption value="px">決めた幅</NativeSelectOption>
        </NativeSelect>
        {size.width ? <><Num aria-label="画面の横幅（px）" className="w-20" value={size.width} min={SIZE_RANGE.width[0]} max={SIZE_RANGE.width[1]} onChange={(v) => st.setBoardSize({ width: v })} /><span className="text-muted-foreground">px</span></> : null}
      </Row>
      {size.width ? <Note>画面より狭ければ中央に、広ければ横にスクロール</Note> : null}
      <Row label="高さ">
        <NativeSelect size="sm" aria-label="画面の高さ" value={l.height} onChange={(e) => st.setLayoutProps({ height: e.target.value as HeightMode })}>
          {HEIGHT_MODES.map(([k, label]) => <NativeSelectOption key={k} value={k}>{label.split("（")[0]}</NativeSelectOption>)}
        </NativeSelect>
      </Row>
      {l.height === "scroll" ? <Slide label="1 段の高さ" unit="px" min={SIZE_RANGE.row[0]} max={SIZE_RANGE.row[1]} value={size.row ?? ROW_PX} onChange={(row) => st.setBoardSize({ row })} /> : null}
      <Slide label="パネルの間" unit="px" min={SIZE_RANGE.gap[0]} max={SIZE_RANGE.gap[1]} value={size.gap ?? GAP_PX} onChange={(gap) => st.setBoardSize({ gap })} />
    </Section>
    <TextAndFrame look={look} onChange={put}>
      <Section title="色">
        <Color label="画面の背景" value={look.page} now={page.tokens?.["--board"] ?? std["--board"]} onChange={(v) => put({ page: v })} />
        <Color label="パネルの背景" value={look.bg} now={now.tokens["--card"]} onChange={(bg) => put({ bg })} />
        <Color label="文字" value={look.ink} now={now.tokens["--foreground"]} auto="自動（背景に合わせる）" onChange={(ink) => put({ ink })} />
        <Color label="題" value={look.title} now={now.title || now.tokens["--foreground"]} auto="文字と同じ" onChange={(title) => put({ title })} />
        <Color label="枠線" value={look.line} now={now.tokens["--border"]} auto="自動（背景に合わせる）" onChange={(line) => put({ line })} />
        <Color label="強調" value={look.accent} now={(page.tokens ?? tokensOf({}, page.dark))["--primary"]} onChange={(accent) => put({ accent })} />
        <span className="text-xs text-muted-foreground">グラフの配色</span>
        <Palettes value={look.chart ?? "standard"} dark={now.dark} onChange={(chart) => put({ chart })} />
      </Section>
    </TextAndFrame>
    <div className="flex flex-col gap-2 border-t pt-3">
      <Button variant="outline" size="sm" disabled={!l.look && !l.size} onClick={() => st.clearBoardLook()}>標準に戻す</Button>
      <Note>パネルごとに決めた見た目はそのまま</Note>
    </div>
    </>
  );
}

export function LookPane() {
  const tab = st.lookTab.value;
  const p = st.layout.value.panels.find((x) => x.id === st.lookPanel.value && !x.dock);
  return (
    <aside aria-label="大きさと見た目" className="lookPane flex w-80 shrink-0 flex-col gap-3 overflow-auto border-l bg-background p-4">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold">大きさと見た目</h3>
        <Button variant="ghost" size="icon-xs" aria-label="大きさと見た目の欄を閉じる" onClick={() => { st.lookOpen.value = false; }}><XIcon /></Button>
      </div>
      <Tabs value={tab} onValueChange={(v) => { st.lookTab.value = v as "panel" | "board"; }}>
        <TabsList aria-label="対象" className="w-full">
          <TabsTrigger value="panel">このパネル</TabsTrigger>
          <TabsTrigger value="board">全体</TabsTrigger>
        </TabsList>
      </Tabs>
      {tab === "board" ? <BoardPart /> : p ? <PanelPart key={p.id} p={p} /> : <Note>変えるパネルを押して選択</Note>}
    </aside>
  );
}
