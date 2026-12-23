// 地図の画面: 左に背景地図・層（決め方）・凡例、まん中に地図、下に時間の帯（再生）。
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowDownIcon, ArrowUpIcon, CrosshairIcon, DownloadIcon, Maximize2Icon, NotebookPenIcon, PlayIcon, SquareIcon, XIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Bar, Check, CommitInput, FieldRow, InlineField, Note } from "@/components/app";
import { Ico } from "@/components/icon";
import { LinkButton, NavHead } from "../sql/parts";
import { status } from "../../core/esri.js";
import { AGG_LABEL, DRAW_LABEL, DRAW_ORDER, columnRoles, placeColumns, type LayerSpec, type Place } from "../../map/spec";
import { heatCss } from "../../map/heat";
import { histogram, timeLabel, DAY } from "../../map/time";
import * as sql from "../sql/state";
import * as ms from "./state";
import * as ctl from "./ctl";
import { LabelControls } from "./LabelControls";
import { addToNote } from "../sql/Side";
import { AnalysisPanel } from "./Analysis";
import * as an from "./analysis";
import { categoryScale } from "../../map/colors";
import { plainIcon, type IconSpec } from "../../icons/icons";
import { hexColor, iconDiff, openIconDialog, pickIcon } from "../../icons/picker";
import { forgetValueIcon } from "../../icons/prefs";
import { mikage } from "../../core/mikage";
import { fileStamp, safeName, saveText } from "../../export/save";
import { baseWayNote } from "../../map/base-way";

const fmt = (n: number) => n.toLocaleString("ja-JP");

/** 層の決め方の 1 行（<label>: テストと名前を押したときのため）。 */
function Row({ label, children, title }: { label: string; children: ReactNode; title?: string }) {
  return <FieldRow as="label" label={label} title={title} labelWidth="4.5rem">{children}</FieldRow>;
}

/** 範囲（不透明度・半径）。 */
function Range({ value, onChange, min, max, step, label }: { value: number; onChange: (v: number) => void; min: number; max: number; step?: number; label: string }) {
  return <input type="range" aria-label={label} className="h-1.5 min-w-0 flex-1 cursor-pointer accent-primary" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />;
}

// ---- 決め方 --------------------------------------------------------------------------------------

function ColSelect({ value, onChange, columns, empty, label }: { value: string; onChange: (v: string) => void; columns: string[]; empty?: string; label: string }) {
  return (
    <Row label={label}>
      <NativeSelect size="sm" containerClassName="w-full" value={value} onChange={(e) => onChange(e.target.value)}>
        {empty !== undefined ? <NativeSelectOption value="">{empty}</NativeSelectOption> : null}
        {value && !columns.includes(value) ? <NativeSelectOption value={value}>{value}（結果になし）</NativeSelectOption> : null}
        {columns.map((c) => <NativeSelectOption key={c} value={c}>{c}</NativeSelectOption>)}
      </NativeSelect>
    </Row>
  );
}

function PlaceEdit({ place, onChange, columns, label }: { place: Place; onChange: (p: Place) => void; columns: string[]; label: string }) {
  const first = (want: string[]) => want.find((c) => columns.includes(c)) ?? columns[0] ?? "";
  const roles = useMemo(() => columnRoles(columns, []), [columns]);
  return (
    <div className="place flex flex-col gap-1 border-l-2 pl-2">
      <Row label={label}>
        <NativeSelect size="sm" containerClassName="w-full" value={place.kind} onChange={(e) => {
          const k = e.target.value as Place["kind"];
          if (k === "lonlat") onChange({ kind: "lonlat", lon: first(["LON", "LONGITUDE", "経度", ...roles.lon]), lat: first(["LAT", "LATITUDE", "緯度", ...roles.lat]) });
          else onChange({ kind: k, col: first(k === "wkt" ? ["SHAPE"] : ["NAMED_AREA_ID"]) });
        }}>
          <NativeSelectOption value="wkt">形状の列（WKT）</NativeSelectOption>
          <NativeSelectOption value="lonlat">経度と緯度の列</NativeSelectOption>
          <NativeSelectOption value="area">地域の ID・地名の列（地域の形）</NativeSelectOption>
        </NativeSelect>
      </Row>
      {place.kind === "lonlat" ? (
        <>
          <ColSelect label="経度" value={place.lon} columns={columns} onChange={(v) => onChange({ ...place, lon: v })} />
          <ColSelect label="緯度" value={place.lat} columns={columns} onChange={(v) => onChange({ ...place, lat: v })} />
        </>
      ) : <ColSelect label="列" value={place.col} columns={columns} onChange={(v) => onChange({ ...place, col: v })} />}
    </div>
  );
}

/** 形・絵・画像だけ（色を除く）。 */
const symbolPart = (i: IconSpec = {}): IconSpec => (i.image ? { image: i.image } : { shape: i.shape ?? "circle", ...(i.glyph ? { glyph: i.glyph } : {}) });

/** 点の層の「記号」: 層の記号（1 色なら色も）と、種類の色分けの値ごとの記号と色。 */
function SymbolEdit({ layer }: { layer: ms.MapLayer }) {
  const s = layer.spec;
  const one = !s.color;
  const category = Boolean(s.color) && s.colorMode === "category";
  const ci = layer.data.columns.indexOf(s.color);
  // 選ぶ前の色（値ごとの色を選んでいないときの色）と、値の多い順
  const plain = useMemo(() => (category && ci >= 0 ? categoryScale(layer.data.rows.map((r) => r[ci])) : null), [layer.data, category, ci]);
  const ranked = useMemo(() => {
    if (!category || ci < 0) return [] as string[];
    const n = new Map<string, number>();
    for (const r of layer.data.rows) if (r[ci] !== null && r[ci] !== undefined && r[ci] !== "") n.set(String(r[ci]), (n.get(String(r[ci])) ?? 0) + 1);
    return [...n.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "ja")).map(([k]) => k);
  }, [layer.data, category, ci]);
  const leg = ctl.legends.value.find((x) => x.id === layer.id);
  const layerColor = one ? s.icon?.color ?? "var(--s1)" : leg?.items[0]?.[0] ?? "var(--s1)";
  const layerSym = ctl.symbolOf(s, null);
  const editLayer = async () => {
    const got = await pickIcon({ title: `${s.name}の記号`, current: { ...layerSym, ...(one && s.icon?.color ? { color: s.icon.color } : {}) }, base: {}, colors: one, color: one ? "var(--s1)" : layerColor });
    if (got === null) return;
    const icon = got === "reset" ? undefined : iconDiff(one ? got : { ...got, color: undefined }, {}, hexColor("var(--s1)"));
    ms.updateSpec(layer.id, { icon });
  };
  const named = (leg?.items.length ? ranked.filter((k) => plain && (plain.key?.(k) !== null || s.icons?.[k])) : []).slice(0, 12);
  const others = ranked.filter((k) => !named.includes(k)).slice(0, 200);
  const editValue = async (key: string) => {
    const base = plain?.color(key) ?? "var(--s1)";
    const cur = s.icons?.[key];
    const got = await pickIcon({ title: `「${key}」の記号と色`, current: { ...symbolPart(ctl.symbolOf(s, key)), ...(cur?.color ? { color: cur.color } : {}) }, base: symbolPart(layerSym), colors: true, color: base });
    if (got === null) return;
    const rest = { ...s.icons };
    delete rest[key];
    if (got === "reset") forgetValueIcon(key);
    else {
      const sym = symbolPart(got);
      const out: IconSpec = JSON.stringify(sym) === JSON.stringify(symbolPart(layerSym)) ? {} : sym;
      if (got.color && got.color.toLowerCase() !== hexColor(base)) out.color = got.color;
      if (Object.keys(out).length) rest[key] = out;
      else forgetValueIcon(key);
    }
    ms.updateSpec(layer.id, { icons: Object.keys(rest).length ? rest : undefined });
  };
  return (
    <div className="symbols mt-0.5 flex flex-col gap-1 border-t pt-1.5">
      <div className="flex min-w-0 items-center gap-1.5">
        <span className="w-[4.5rem] shrink-0 text-xs text-muted-foreground">記号</span>
        <Ico icon={layerSym ?? {}} color={layerColor} size={20} />
        <Button variant="outline" size="xs" aria-label={`${s.name}の記号を変更`} onClick={() => void editLayer()}>変更…</Button>
        <Button variant="ghost" size="xs" disabled={!s.icon} onClick={() => ms.updateSpec(layer.id, { icon: undefined })}>標準に戻す</Button>
      </div>
      {category ? (
        <>
          {named.map((k) => (
            <div key={k} className="flex min-w-0 items-center gap-1.5 pl-2">
              <Ico icon={ctl.symbolOf(s, k) ?? {}} color={s.icons?.[k]?.color ?? plain?.color(k) ?? "var(--s1)"} size={18} />
              <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap text-xs" title={k}>{k}</span>
              <Button variant="outline" size="xs" aria-label={`「${k}」の記号と色を変更`} onClick={() => void editValue(k)}>変更…</Button>
              {s.icons?.[k] ? <Button variant="ghost" size="xs" onClick={() => { const rest = { ...s.icons }; delete rest[k]; forgetValueIcon(k); ms.updateSpec(layer.id, { icons: Object.keys(rest).length ? rest : undefined }); }}>標準に戻す</Button> : null}
            </div>
          ))}
          {others.length ? (
            <Row label="他の値">
              <NativeSelect size="sm" containerClassName="w-full" value="" onChange={(e) => { const v = e.target.value; if (v) void editValue(v); }}>
                <NativeSelectOption value="">（選択で記号と色を変更）</NativeSelectOption>
                {others.map((k) => <NativeSelectOption key={k} value={k}>{k}</NativeSelectOption>)}
              </NativeSelect>
            </Row>
          ) : null}
        </>
      ) : s.color ? <Note>値の大きさ・正負で色分け中のため、変更可能なのは記号のみ</Note> : null}
    </div>
  );
}

function LayerEdit({ layer }: { layer: ms.MapLayer }) {
  const s = layer.spec;
  const cols = layer.data.columns;
  const set = (patch: Partial<LayerSpec>) => ms.updateSpec(layer.id, patch);
  const roles = useMemo(() => columnRoles(cols, layer.data.rows), [layer.data]);
  const nums = roles.num;
  const placeCols = new Set([...placeColumns(s.place), ...(s.place2 ? placeColumns(s.place2) : [])]);
  const others = cols.filter((c) => !placeCols.has(c) && !roles.wkt.includes(c));
  const r = sql.result.value;
  const areaPlace = s.place.kind === "area" || (s.draw === "pair" && s.place2?.kind === "area");
  return (
    <div className="layerEdit flex flex-col gap-1 pt-1.5 pb-1 pl-6">
      <Row label="名前"><CommitInput className="h-7 flex-1 text-xs" value={s.name} onCommit={(v) => set({ name: v.trim() || s.name })} /></Row>
      <Row label="描き方">
        <NativeSelect size="sm" containerClassName="w-full" value={s.draw} onChange={(e) => {
          const draw = e.target.value as LayerSpec["draw"];
          set({ draw, place2: draw === "pair" ? s.place2 ?? s.place : s.place2, colorMode: draw === "area" && s.color && nums.includes(s.color) ? "value" : s.colorMode,
            // 格子のラベルはマスの値、ほかは列の値（行き来したら外す）
            ...((draw === "grid") !== (s.draw === "grid") ? { label: undefined } : {}) });
        }}>
          {DRAW_ORDER.map((d) => <NativeSelectOption key={d} value={d}>{DRAW_LABEL[d]}</NativeSelectOption>)}
        </NativeSelect>
      </Row>
      <PlaceEdit label={s.draw === "pair" ? "始点の位置" : "位置"} place={s.place} columns={cols} onChange={(p) => set({ place: p })} />
      {s.draw === "pair" ? <PlaceEdit label="終点の位置" place={s.place2 ?? s.place} columns={cols} onChange={(p) => set({ place2: p })} /> : null}
      {areaPlace && ms.areaProblem.value ? <div className="err text-xs text-destructive">{ms.areaProblem.value}</div> : null}
      {areaPlace && !ms.areaShapes.value && !ms.areaProblem.value ? <Note className="inline-flex items-center gap-1.5"><Spinner className="size-3" />地域の形を取得中…</Note> : null}
      <ColSelect label="時刻" value={s.time} columns={[...roles.time, ...others.filter((c) => !roles.time.includes(c))]} empty="（なし）" onChange={(v) => set({ time: v })} />
      {s.draw === "track" ? <ColSelect label="個体（線を分ける列）" value={s.group} columns={others} empty="（すべて 1 本）" onChange={(v) => set({ group: v })} /> : null}
      {s.draw !== "heat" && s.draw !== "grid" ? (
        <>
          <ColSelect label="色" value={s.color} columns={others} empty="（1 色）" onChange={(v) => set({ color: v, colorMode: v && nums.includes(v) && s.colorMode === "category" ? "value" : v && !nums.includes(v) ? "category" : s.colorMode })} />
          {s.color ? (
            <Row label="色の付け方">
              <NativeSelect size="sm" containerClassName="w-full" value={s.colorMode} onChange={(e) => set({ colorMode: e.target.value as LayerSpec["colorMode"] })}>
                <NativeSelectOption value="category">種類（多い 3 つ + その他）</NativeSelectOption>
                <NativeSelectOption value="value">値の大きさ（青の濃さ 5 段）</NativeSelectOption>
                <NativeSelectOption value="diverging">正と負（青 ↔ 赤、0 は灰色）</NativeSelectOption>
              </NativeSelect>
            </Row>
          ) : null}
        </>
      ) : null}
      {s.draw === "point" ? (
        <>
          <ColSelect label="大きさ" value={s.size} columns={nums.filter((c) => !placeCols.has(c))} empty="（一定）" onChange={(v) => set({ size: v })} />
          <Check className="text-xs" checked={s.cluster} onChange={(v) => set({ cluster: v })}>近い点を件数で集約</Check>
          <SymbolEdit layer={layer} />
        </>
      ) : null}
      {s.draw === "heat" ? (
        <>
          <ColSelect label="重み" value={s.weight} columns={nums.filter((c) => !placeCols.has(c))} empty="（件数）" onChange={(v) => set({ weight: v })} />
          <Row label="半径"><Range label="半径" min={4} max={60} value={s.radius} onChange={(v) => set({ radius: v })} /><span className="w-12 text-right tabular-nums">{s.radius} px</span></Row>
        </>
      ) : null}
      {s.draw === "grid" ? (
        <>
          <Row label="格子">
            <NativeSelect size="sm" value={s.cellShape} onChange={(e) => set({ cellShape: e.target.value as LayerSpec["cellShape"] })}>
              <NativeSelectOption value="hex">六角形</NativeSelectOption><NativeSelectOption value="square">四角</NativeSelectOption>
            </NativeSelect>
            <CommitInput type="number" min={0.01} step="any" className="h-7 w-20 text-xs" value={s.cell} onCommit={(t) => { const v = Number(t); if (v > 0) set({ cell: v }); }} /> km
          </Row>
          <ColSelect label="合計する列" value={s.weight} columns={nums.filter((c) => !placeCols.has(c))} empty="（件数）" onChange={(v) => set({ weight: v, agg: v ? (s.agg === "count" ? "sum" : s.agg) : "count" })} />
          {s.weight ? (
            <Row label="集計">
              <NativeSelect size="sm" containerClassName="w-full" value={s.agg} onChange={(e) => set({ agg: e.target.value as LayerSpec["agg"] })}>
                <NativeSelectOption value="sum">{AGG_LABEL.sum}</NativeSelectOption><NativeSelectOption value="mean">{AGG_LABEL.mean}</NativeSelectOption>
              </NativeSelect>
            </Row>
          ) : null}
        </>
      ) : null}
      {s.draw !== "heat" ? (
        <FieldRow label="ラベル" labelWidth="4.5rem">
          <LabelControls key={s.draw} spec={s} columns={others} onChange={(label) => set({ label })} />
        </FieldRow>
      ) : null}
      <Row label="不透明度"><Range label="不透明度" min={0.1} max={1} step={0.05} value={s.opacity} onChange={(v) => set({ opacity: v })} /><span className="w-12 text-right tabular-nums">{Math.round(s.opacity * 100)}%</span></Row>
      <Bar className="mt-1 gap-1">
        <Button variant="outline" size="xs" disabled={!r || r.at === layer.data.at} title="設定はそのままで、行を現在の SQL・SPARQL の結果に置換" onClick={() => ms.replaceData(layer.id)}>現在の結果に置換</Button>
        <Button variant="outline" size="xs" onClick={() => {
          const text = ctl.geojsonOf(layer.id);
          if (text) saveText(`${safeName(s.name)}_${fileStamp()}.geojson`, text, "application/geo+json", { what: "web-map", used: ms.usedOfLayer(layer), count: layer.data.rows.length });
        }}><DownloadIcon />GeoJSON で保存</Button>
        <Button variant="outline" size="xs" title="このレイヤーの行（すべての列。形状は WKT の文字）" onClick={() => ms.layerCsv(layer)}><DownloadIcon />CSV で保存</Button>
      </Bar>
      <details className="src text-xs">
        <summary className="cursor-pointer text-muted-foreground select-none hover:text-foreground">このレイヤーの問い（{fmt(layer.data.rows.length)} 行）</summary>
        <pre className="mt-1 max-h-32 overflow-auto rounded-md bg-muted px-1.5 py-1 font-mono text-[11px] leading-snug whitespace-pre-wrap">{layer.data.text}</pre>
      </details>
    </div>
  );
}

// ---- 左の欄 --------------------------------------------------------------------------------------

function Side() {
  const list = ms.layers.value;
  const bases = ms.baseMaps();
  const legs = ctl.legends.value;
  const tab = an.sideTab.value;
  return (
    <nav className="mapSide min-h-0 overflow-auto border-r bg-surface pt-2.5 pb-6 text-sm">
      <Tabs value={tab} onValueChange={(v) => { an.sideTab.value = v as typeof tab; }} className="px-3">
        <TabsList className="sideTabs w-full">
          <TabsTrigger value="layers">レイヤー</TabsTrigger>
          <TabsTrigger value="analysis">分析</TabsTrigger>
        </TabsList>
      </Tabs>
      {tab === "analysis" ? <AnalysisPanel /> : <LayersPanel list={list} bases={bases} legs={legs} />}
    </nav>
  );
}

function LayersPanel({ list, bases, legs }: { list: ms.MapLayer[]; bases: ReturnType<typeof ms.baseMaps>; legs: typeof ctl.legends.value }) {
  return (
    <>
      <NavHead>背景地図</NavHead>
      <div className="flex flex-col gap-1 px-3">
        <NativeSelect size="sm" containerClassName="w-full" aria-label="背景地図" value={ms.baseMap.value} onChange={(e) => ms.chooseBaseMap(e.target.value)}>
          <NativeSelectOption value="">なし</NativeSelectOption>
          {bases.map((b) => <NativeSelectOption key={b.id} value={b.id}>{b.label}</NativeSelectOption>)}
        </NativeSelect>
        <Note>{mikage.on ? baseWayNote(ms.baseMap.value) : "タイルはその URL から取得"}。一覧の変更は管理者に連絡: baseMaps</Note>
      </div>
      <div className="flex items-center gap-2 pr-3">
        <NavHead className="flex-1">レイヤー（{list.length}）</NavHead>
        <Button variant="outline" size="xs" className="mt-2" title="ネットワーク図の種類のアイコンと、アイコンのファイルの保存・インポート（地図の値ごとの記号も含む）" onClick={() => void openIconDialog()}>アイコン…</Button>
      </div>
      {!list.length ? <Note className="px-3">SQL・SPARQL の結果で「地図に追加」を押すと、ここにレイヤーを追加。位置は形状（SHAPE）・経度と緯度・地域の ID・地名の列から取得</Note> : null}
      {[...list].reverse().map((l) => {
        const open = ms.editing.value === l.id;
        const leg = legs.find((x) => x.id === l.id);
        return (
          <div key={l.id} className={cn("mlayer border-b border-border/50 px-3 py-1", open && "open bg-muted/60")}>
            <div className="flex items-center gap-1.5">
              <Check checked={l.spec.visible} title="表示" label={`${l.spec.name} を表示`} onChange={(v) => ms.updateSpec(l.id, { visible: v })} />
              <LinkButton className="name flex-1 overflow-hidden text-ellipsis whitespace-nowrap text-sm font-semibold" aria-expanded={open} onClick={() => { ms.editing.value = open ? null : l.id; }}>{l.spec.name}</LinkButton>
              <span className="kind text-[11px] whitespace-nowrap text-muted-foreground">{DRAW_LABEL[l.spec.draw]}</span>
              <span className="flex">
                <Button variant="ghost" size="icon-xs" className="icon text-muted-foreground" title="上へ（手前に表示）" aria-label="上へ" onClick={() => ms.moveLayer(l.id, 1)}><ArrowUpIcon /></Button>
                <Button variant="ghost" size="icon-xs" className="icon text-muted-foreground" title="下へ" aria-label="下へ" onClick={() => ms.moveLayer(l.id, -1)}><ArrowDownIcon /></Button>
                <Button variant="ghost" size="icon-xs" className="icon text-muted-foreground" title="消去" aria-label="消去" onClick={() => ms.removeLayer(l.id)}><XIcon /></Button>
              </span>
            </div>
            {leg && l.spec.visible ? (
              <div className="legend flex flex-wrap gap-x-2.5 gap-y-0.5 py-0.5 pl-6 text-xs">
                {leg.heat ? <span className="chip inline-flex items-center gap-1"><i className="inline-block h-[11px] w-16 rounded-[3px]" style={{ background: heatCss() }} />少ない → 多い</span> : null}
                {leg.items.map(([c, t, icon]) => (
                  <span key={c + t} className="chip inline-flex items-center gap-1">
                    {icon && !plainIcon(icon) ? <Ico icon={icon} color={c} /> : <i className="inline-block size-[11px] rounded-[3px]" style={{ background: c }} />}{t}
                  </span>
                ))}
                <Note className="basis-full">{leg.note}</Note>
              </div>
            ) : null}
            {open ? <LayerEdit layer={l} /> : null}
          </div>
        );
      })}
    </>
  );
}

// ---- 時間の帯 ------------------------------------------------------------------------------------

const WIDTH = 1000;
const HEIGHT = 46;

function TimeBand() {
  const stats = ctl.timeStats.value;
  const svg = useRef<SVGSVGElement>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const win = ms.timeWindow.value;
  const hist = useMemo(() => (stats ? histogram(stats.times, stats.range[0], stats.range[1]) : null), [stats]);
  useEffect(() => {
    if (!ms.playing.value || !stats) return;
    let last = performance.now();
    let raf = 0;
    const [lo, hi] = stats.range;
    const step = (now: number) => {
      const dt = now - last;
      last = now;
      const w = ms.timeWindow.value ?? [lo, lo + Math.max(DAY, (hi - lo) / 20)];
      const d = ((hi - lo) / (ms.speed.value * 1000)) * dt;
      const end = Math.min(hi, w[1] + d);
      ms.timeWindow.value = ms.cumulative.value ? [lo, end] : [end - (w[1] - w[0]), end];
      if (end >= hi) { ms.playing.value = false; return; }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [ms.playing.value, stats]);
  if (!stats || !hist) return null;
  const [lo, hi] = stats.range;
  const span = Math.max(1, hist.start + hist.counts.length * hist.width - hist.start);
  const xOf = (t: number) => ((t - hist.start) / span) * WIDTH;
  const tOf = (clientX: number) => {
    const r = svg.current!.getBoundingClientRect();
    return hist.start + Math.max(0, Math.min(1, (clientX - r.left) / r.width)) * span;
  };
  const max = Math.max(1, ...hist.counts);
  const bw = WIDTH / hist.counts.length;
  const shown = win ? stats.times.filter((t) => t >= win[0] && t <= win[1]).length : stats.times.length;
  const play = () => {
    if (ms.playing.value) { ms.playing.value = false; return; }
    const w = ms.timeWindow.value;
    if (!w || w[1] >= hi) {
      const width = w && w[1] - w[0] < hi - lo ? w[1] - w[0] : Math.max(DAY, (hi - lo) / 20);
      ms.timeWindow.value = ms.cumulative.value ? [lo, lo + width] : [lo, lo + width];
    }
    ms.playing.value = true;
  };
  return (
    <div className="timeBand flex flex-col gap-1">
      <Bar className="gap-x-3">
        <span className="text-sm font-semibold">時間</span>
        <Button variant="outline" size="sm" onClick={play} title="選択した幅のまま時間を再生">{ms.playing.value ? <><SquareIcon />停止</> : <><PlayIcon />再生</>}</Button>
        <InlineField label="速さ">
          <NativeSelect size="sm" value={ms.speed.value} onChange={(e) => { ms.speed.value = Number(e.target.value); }}>
            <NativeSelectOption value={60}>遅い（60 秒）</NativeSelectOption><NativeSelectOption value={20}>標準（20 秒）</NativeSelectOption><NativeSelectOption value={8}>速い（8 秒）</NativeSelectOption>
          </NativeSelect>
        </InlineField>
        <Check className="text-xs" checked={ms.cumulative.value} onChange={(v) => { ms.cumulative.value = v; }}>軌跡を表示</Check>
        <Note className="tabular-nums">{win ? `${timeLabel(win[0], hist.width)} 〜 ${timeLabel(win[1], hist.width)}` : `${timeLabel(lo, hist.width)} 〜 ${timeLabel(hi, hist.width)}（すべて）`}・{fmt(shown)} 行</Note>
        <Button variant="outline" size="sm" className="ml-auto" disabled={!win} onClick={() => { ms.playing.value = false; ms.timeWindow.value = null; }}>すべての時間</Button>
      </Bar>
      <svg ref={svg} className="band h-[46px] w-full cursor-crosshair touch-none rounded-md border bg-surface" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" role="img" aria-label="時刻ごとの行の数。ドラッグで期間を選択"
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); ms.playing.value = false; setDrag(tOf(e.clientX)); }}
        onPointerMove={(e) => {
          if (drag === null) return;
          const t = tOf(e.clientX);
          ms.timeWindow.value = [Math.min(drag, t), Math.max(drag, t)];
        }}
        onPointerUp={(e) => {
          if (drag !== null && Math.abs(xOf(tOf(e.clientX)) - xOf(drag)) < 3) {
            // 押しただけ: その目盛りの幅を選ぶ
            const i = Math.floor((drag - hist.start) / hist.width);
            ms.timeWindow.value = [hist.start + i * hist.width, hist.start + (i + 1) * hist.width - 1];
          }
          setDrag(null);
        }}>
        {hist.counts.map((c, i) => {
          const h = c ? Math.max(2, (c / max) * (HEIGHT - 4)) : 0;
          const t0 = hist.start + i * hist.width;
          const inside = !win || (t0 + hist.width > win[0] && t0 <= win[1]);
          return c ? <rect key={i} x={i * bw + 0.5} y={HEIGHT - h} width={Math.max(1, bw - 1)} height={h} rx={1} className={inside ? "on fill-(--s1)" : "off fill-border"}><title>{`${timeLabel(t0, hist.width)}: ${fmt(c)} 行`}</title></rect> : null;
        })}
        {win ? <rect className="win pointer-events-none fill-primary/12 stroke-primary [stroke-width:1.5] [vector-effect:non-scaling-stroke]" x={xOf(win[0])} y={0} width={Math.max(2, xOf(win[1]) - xOf(win[0]))} height={HEIGHT} /> : null}
      </svg>
      <div className="flex justify-between text-[11px] text-muted-foreground tabular-nums"><span>{timeLabel(lo, hist.width)}</span><span>{timeLabel(hi, hist.width)}</span></div>
    </div>
  );
}

// ---- 画面 --------------------------------------------------------------------------------------

/** 地図の上に出す行の中身（ctl.ts が .tt・table・.note で書く）。 */
const TIP = "mapTip pointer-events-none absolute z-[5] max-w-[360px] rounded-md border bg-popover px-2 py-1.5 text-xs text-popover-foreground shadow-md [&_.tt]:mb-0.5 [&_.tt]:font-semibold [&_table]:border-collapse [&_td]:break-all [&_th]:pr-2 [&_th]:text-left [&_th]:align-top [&_th]:font-normal [&_th]:whitespace-nowrap [&_th]:text-muted-foreground [&_.note]:text-muted-foreground";

export function MapView() {
  const host = useRef<HTMLDivElement>(null);
  const tip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (host.current && tip.current) ctl.mount(host.current, tip.current);
  }, []);
  const sel = sql.selected.value.size;
  const none = !ms.layers.value.length;
  const wide = an.sideTab.value === "analysis";
  return (
    <div className={cn("mapLayout grid min-h-0 flex-1", wide ? "wide grid-cols-[440px_minmax(0,1fr)]" : "grid-cols-[300px_minmax(0,1fr)]")}>
      <Side />
      <section className="mapMain flex min-h-0 min-w-0 flex-col gap-2 px-3 py-2.5">
        <Bar className="mapBar gap-2">
          <Button variant="outline" size="sm" onClick={() => ctl.fitAll()} disabled={none}><Maximize2Icon />全体を表示</Button>
          <ButtonGroup>
            <Button variant="outline" size="sm" disabled={!sel} onClick={() => { if (!ctl.fitSelected()) status("選択した行は表示中のレイヤーになし", "warn"); }}><CrosshairIcon />選択した行へ移動{sel ? `（${fmt(sel)}）` : ""}</Button>
            <Button variant="outline" size="sm" disabled={!sel} onClick={() => { sql.selected.value = new Set(); }}>選択を解除</Button>
          </ButtonGroup>
          <ButtonGroup>
            <Button variant="outline" size="sm" disabled={none} onClick={() => void ctl.exportPng()}><DownloadIcon />PNG で保存</Button>
            <Button variant="outline" size="sm" disabled={none} title="凡例付きの地図の画像を 1 枚のスライドで保存" onClick={() => void ctl.exportPptx()}>PowerPoint で保存</Button>
          </ButtonGroup>
          <Button variant="outline" size="sm" disabled={!sql.result.value || !ms.layers.value.some(ms.linked)} title="現在の結果の問いと、そのレイヤーの設定を分析ノートに追加（開くと地図に表示）" onClick={() => void addToNote("map")}><NotebookPenIcon />ノートに追加</Button>
          <Note className="min-w-60 flex-1">クリックで行を選択（Shift・Ctrl で追加）。Ctrl＋ドラッグで囲んで選択。選択した行は SQL・SPARQL の結果の表でも選択</Note>
        </Bar>
        <div className="mapCanvas relative min-h-[200px] flex-1 overflow-hidden rounded-md border bg-surface" ref={host}>
          <div className={cn(TIP, "hidden")} ref={tip} />
        </div>
        <TimeBand />
      </section>
    </div>
  );
}
