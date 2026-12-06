// 地図の画面: 左に背景地図・層（決め方）・凡例、まん中に地図、下に時間の帯（再生）。
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { status } from "../../core/esri.js";
import { AGG_LABEL, DRAW_LABEL, DRAW_ORDER, columnRoles, placeColumns, type LayerSpec, type Place } from "../../map/spec";
import { heatCss } from "../../map/heat";
import { histogram, timeLabel, DAY } from "../../map/time";
import * as sql from "../sql/state";
import * as ms from "./state";
import * as ctl from "./ctl";
import { addToNote } from "../sql/Side";
import { AnalysisPanel } from "./Analysis";
import * as an from "./analysis";
import { categoryScale } from "../../map/colors";
import { iconMarkup, plainIcon, type IconSpec } from "../../icons/icons";
import { hexColor, iconDiff, openIconDialog, pickIcon } from "../../icons/picker";
import { forgetValueIcon } from "../../icons/prefs";
import { mikage } from "../../core/mikage";
import { fileStamp, safeName, saveText } from "../../export/save";

const fmt = (n: number) => n.toLocaleString("ja-JP");

/** 凡例・決め方の小さな記号。 */
function Ico({ icon, color, size = 14 }: { icon: IconSpec; color: string; size?: number }) {
  return <span class="icoWrap" dangerouslySetInnerHTML={{ __html: iconMarkup(icon, color, size) }} />;
}

// ---- 決め方 --------------------------------------------------------------------------------------

function ColSelect({ value, onChange, columns, empty, label }: { value: string; onChange: (v: string) => void; columns: string[]; empty?: string; label: string }) {
  return (
    <label>{label}
      <select value={value} onChange={(e) => onChange((e.target as HTMLSelectElement).value)}>
        {empty !== undefined ? <option value="">{empty}</option> : null}
        {value && !columns.includes(value) ? <option value={value}>{value}（結果にない）</option> : null}
        {columns.map((c) => <option key={c} value={c}>{c}</option>)}
      </select>
    </label>
  );
}

function PlaceEdit({ place, onChange, columns, label }: { place: Place; onChange: (p: Place) => void; columns: string[]; label: string }) {
  const first = (want: string[]) => want.find((c) => columns.includes(c)) ?? columns[0] ?? "";
  const roles = useMemo(() => columnRoles(columns, []), [columns]);
  return (
    <div class="place">
      <label>{label}
        <select value={place.kind} onChange={(e) => {
          const k = (e.target as HTMLSelectElement).value as Place["kind"];
          if (k === "lonlat") onChange({ kind: "lonlat", lon: first(["LON", "LONGITUDE", "経度", ...roles.lon]), lat: first(["LAT", "LATITUDE", "緯度", ...roles.lat]) });
          else onChange({ kind: k, col: first(k === "wkt" ? ["SHAPE"] : ["NAMED_AREA_ID"]) });
        }}>
          <option value="wkt">形状の列（WKT）</option>
          <option value="lonlat">経度と緯度の列</option>
          <option value="area">地域の ID の列（地域の形）</option>
        </select>
      </label>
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
    <div class="symbols">
      <div class="symRow">
        <span class="lbl">記号</span>
        <Ico icon={layerSym ?? {}} color={layerColor} size={20} />
        <button type="button" class="small" aria-label={`${s.name}の記号を変える`} onClick={() => void editLayer()}>変える…</button>
        <button type="button" class="small" disabled={!s.icon} onClick={() => ms.updateSpec(layer.id, { icon: undefined })}>元に戻す</button>
      </div>
      {category ? (
        <>
          {named.map((k) => (
            <div key={k} class="symRow value">
              <Ico icon={ctl.symbolOf(s, k) ?? {}} color={s.icons?.[k]?.color ?? plain?.color(k) ?? "var(--s1)"} size={18} />
              <span class="val" title={k}>{k}</span>
              <button type="button" class="small" aria-label={`「${k}」の記号と色を変える`} onClick={() => void editValue(k)}>変える…</button>
              {s.icons?.[k] ? <button type="button" class="small" onClick={() => { const rest = { ...s.icons }; delete rest[k]; forgetValueIcon(k); ms.updateSpec(layer.id, { icons: Object.keys(rest).length ? rest : undefined }); }}>元に戻す</button> : null}
            </div>
          ))}
          {others.length ? (
            <label>ほかの値
              <select value="" onChange={(e) => { const v = (e.target as HTMLSelectElement).value; if (v) void editValue(v); }}>
                <option value="">（選ぶと記号と色を変えられる）</option>
                {others.map((k) => <option key={k} value={k}>{k}</option>)}
              </select>
            </label>
          ) : null}
        </>
      ) : s.color ? <p class="note">値の大きさ・正負で色分けしているので、色は変えない（記号だけ）。</p> : null}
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
  return (
    <div class="layerEdit">
      <label>名前 <input type="text" value={s.name} onChange={(e) => set({ name: (e.target as HTMLInputElement).value.trim() || s.name })} /></label>
      <label>描き方
        <select value={s.draw} onChange={(e) => {
          const draw = (e.target as HTMLSelectElement).value as LayerSpec["draw"];
          set({ draw, place2: draw === "pair" ? s.place2 ?? s.place : s.place2, colorMode: draw === "area" && s.color && nums.includes(s.color) ? "value" : s.colorMode });
        }}>
          {DRAW_ORDER.map((d) => <option key={d} value={d}>{DRAW_LABEL[d]}</option>)}
        </select>
      </label>
      <PlaceEdit label={s.draw === "pair" ? "始まりの位置" : "位置"} place={s.place} columns={cols} onChange={(p) => set({ place: p })} />
      {s.draw === "pair" ? <PlaceEdit label="終わりの位置" place={s.place2 ?? s.place} columns={cols} onChange={(p) => set({ place2: p })} /> : null}
      {(s.place.kind === "area" || (s.draw === "pair" && s.place2?.kind === "area")) && ms.areaProblem.value ? <div class="err">{ms.areaProblem.value}</div> : null}
      {(s.place.kind === "area" || (s.draw === "pair" && s.place2?.kind === "area")) && !ms.areaShapes.value && !ms.areaProblem.value ? <div class="note busy">地域の形を読んでいます…</div> : null}
      <ColSelect label="時刻" value={s.time} columns={[...roles.time, ...others.filter((c) => !roles.time.includes(c))]} empty="（なし）" onChange={(v) => set({ time: v })} />
      {s.draw === "track" ? <ColSelect label="個体（線を分ける列）" value={s.group} columns={others} empty="（全部で 1 本）" onChange={(v) => set({ group: v })} /> : null}
      {s.draw !== "heat" && s.draw !== "grid" ? (
        <>
          <ColSelect label="色" value={s.color} columns={others} empty="（1 色）" onChange={(v) => set({ color: v, colorMode: v && nums.includes(v) && s.colorMode === "category" ? "value" : v && !nums.includes(v) ? "category" : s.colorMode })} />
          {s.color ? (
            <label>色の付け方
              <select value={s.colorMode} onChange={(e) => set({ colorMode: (e.target as HTMLSelectElement).value as LayerSpec["colorMode"] })}>
                <option value="category">種類（多い 3 つ + その他）</option>
                <option value="value">値の大きさ（青の濃さ 5 段）</option>
                <option value="diverging">正と負（青 ↔ 赤、0 は灰色）</option>
              </select>
            </label>
          ) : null}
        </>
      ) : null}
      {s.draw === "point" ? (
        <>
          <ColSelect label="大きさ" value={s.size} columns={nums.filter((c) => !placeCols.has(c))} empty="（同じ）" onChange={(v) => set({ size: v })} />
          <label class="check"><input type="checkbox" checked={s.cluster} onChange={(e) => set({ cluster: (e.target as HTMLInputElement).checked })} /> 近い点を件数でまとめる</label>
          <SymbolEdit layer={layer} />
        </>
      ) : null}
      {s.draw === "heat" ? (
        <>
          <ColSelect label="重み" value={s.weight} columns={nums.filter((c) => !placeCols.has(c))} empty="（件数）" onChange={(v) => set({ weight: v })} />
          <label>半径 <input type="range" min={4} max={60} value={s.radius} onInput={(e) => set({ radius: Number((e.target as HTMLInputElement).value) })} /> {s.radius} px</label>
        </>
      ) : null}
      {s.draw === "grid" ? (
        <>
          <label>格子
            <select value={s.cellShape} onChange={(e) => set({ cellShape: (e.target as HTMLSelectElement).value as LayerSpec["cellShape"] })}>
              <option value="hex">六角形</option><option value="square">四角</option>
            </select>
            <input type="number" min={0.01} step="any" value={s.cell} onChange={(e) => { const v = Number((e.target as HTMLInputElement).value); if (v > 0) set({ cell: v }); }} /> km
          </label>
          <ColSelect label="足す列" value={s.weight} columns={nums.filter((c) => !placeCols.has(c))} empty="（件数を数える）" onChange={(v) => set({ weight: v, agg: v ? (s.agg === "count" ? "sum" : s.agg) : "count" })} />
          {s.weight ? (
            <label>集計
              <select value={s.agg} onChange={(e) => set({ agg: (e.target as HTMLSelectElement).value as LayerSpec["agg"] })}>
                <option value="sum">{AGG_LABEL.sum}</option><option value="mean">{AGG_LABEL.mean}</option>
              </select>
            </label>
          ) : null}
        </>
      ) : null}
      <label>不透明度 <input type="range" min={0.1} max={1} step={0.05} value={s.opacity} onInput={(e) => set({ opacity: Number((e.target as HTMLInputElement).value) })} /> {Math.round(s.opacity * 100)}%</label>
      <div class="bar left">
        <button type="button" class="small" disabled={!r || r.at === layer.data.at} title="決め方はそのままで、行を今の SQL・SPARQL の結果にする" onClick={() => ms.replaceData(layer.id)}>今の結果に入れ替える</button>
        <button type="button" class="small" onClick={() => {
          const text = ctl.geojsonOf(layer.id);
          if (text) saveText(`${safeName(s.name)}_${fileStamp()}.geojson`, text, "application/geo+json");
        }}>GeoJSON で保存</button>
        <button type="button" class="small" title="この層の行（全部の列。形は WKT の文字）" onClick={() => ms.layerCsv(layer)}>CSV で保存</button>
      </div>
      <details class="src"><summary>この層の問い（{fmt(layer.data.rows.length)} 行）</summary><pre>{layer.data.text}</pre></details>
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
    <nav class="mapSide">
      <div class="seg sideTabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === "layers"} class={tab === "layers" ? "on" : ""} onClick={() => { an.sideTab.value = "layers"; }}>層と背景</button>
        <button type="button" role="tab" aria-selected={tab === "analysis"} class={tab === "analysis" ? "on" : ""} onClick={() => { an.sideTab.value = "analysis"; }}>分析</button>
      </div>
      {tab === "analysis" ? <AnalysisPanel /> : <LayersPanel list={list} bases={bases} legs={legs} />}
    </nav>
  );
}

function LayersPanel({ list, bases, legs }: { list: ms.MapLayer[]; bases: ReturnType<typeof ms.baseMaps>; legs: typeof ctl.legends.value }) {
  return (
    <>
      <h3>背景地図</h3>
      <div class="pad">
        <select aria-label="背景地図" value={ms.baseMap.value} onChange={(e) => ms.chooseBaseMap((e.target as HTMLSelectElement).value)}>
          <option value="">なし</option>
          {bases.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
        </select>
        <p class="note">設定ファイルの baseMaps の地図。{mikage.on ? "タイルは MIKAGE を通して読む。" : "タイルはその URL から読む。"}</p>
      </div>
      <div class="bar sideHead"><h3>層（{list.length}）</h3><span class="spacer" /><button type="button" class="small" title="ネットワーク図の種類のアイコンと、アイコンのファイルの書き出し・読み込み（地図の値ごとの記号も入る）" onClick={() => void openIconDialog()}>アイコン…</button></div>
      {!list.length ? <p class="note pad">SQL・SPARQL の結果の「地図で見る」で、ここに層ができる。位置は形状（SHAPE）・経度と緯度・地域の ID の列から取る。</p> : null}
      {[...list].reverse().map((l) => {
        const open = ms.editing.value === l.id;
        const leg = legs.find((x) => x.id === l.id);
        return (
          <div key={l.id} class={`mlayer${open ? " open" : ""}`}>
            <div class="row">
              <input type="checkbox" checked={l.spec.visible} title="見せる" aria-label={`${l.spec.name} を見せる`} onChange={(e) => ms.updateSpec(l.id, { visible: (e.target as HTMLInputElement).checked })} />
              <button type="button" class="link name" aria-expanded={open} onClick={() => { ms.editing.value = open ? null : l.id; }}>{l.spec.name}</button>
              <span class="kind">{DRAW_LABEL[l.spec.draw]}</span>
              <button type="button" class="icon" title="上へ（前に描く）" onClick={() => ms.moveLayer(l.id, 1)}>↑</button>
              <button type="button" class="icon" title="下へ" onClick={() => ms.moveLayer(l.id, -1)}>↓</button>
              <button type="button" class="icon" title="外す" onClick={() => ms.removeLayer(l.id)}>×</button>
            </div>
            {leg && l.spec.visible ? (
              <div class="legend">
                {leg.heat ? <span class="chip"><i class="ramp" style={{ background: heatCss() }} />少ない → 多い</span> : null}
                {leg.items.map(([c, t, icon]) => <span key={c + t} class="chip">{icon && !plainIcon(icon) ? <Ico icon={icon} color={c} /> : <i style={{ background: c }} />}{t}</span>)}
                <div class="note">{leg.note}</div>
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
    <div class="timeBand">
      <div class="bar">
        <b>時間</b>
        <button type="button" class="small" onClick={play} title="選んだ幅のまま、時間を進める">{ms.playing.value ? "■ 止める" : "▶ 再生"}</button>
        <label>速さ <select value={ms.speed.value} onChange={(e) => { ms.speed.value = Number((e.target as HTMLSelectElement).value); }}>
          <option value={60}>ゆっくり（60 秒）</option><option value={20}>ふつう（20 秒）</option><option value={8}>はやく（8 秒）</option>
        </select></label>
        <label class="check"><input type="checkbox" checked={ms.cumulative.value} onChange={(e) => { ms.cumulative.value = (e.target as HTMLInputElement).checked; }} /> 通った跡を残す</label>
        <span class="note">{win ? `${timeLabel(win[0], hist.width)} 〜 ${timeLabel(win[1], hist.width)}` : `${timeLabel(lo, hist.width)} 〜 ${timeLabel(hi, hist.width)}（すべて）`}・{fmt(shown)} 行</span>
        <span class="spacer" />
        <button type="button" class="small" disabled={!win} onClick={() => { ms.playing.value = false; ms.timeWindow.value = null; }}>すべての時間</button>
      </div>
      <svg ref={svg} class="band" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" role="img" aria-label="時刻ごとの行の数。ドラッグで期間を選ぶ"
        onPointerDown={(e) => { (e.currentTarget as SVGSVGElement).setPointerCapture(e.pointerId); ms.playing.value = false; setDrag(tOf(e.clientX)); }}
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
          return c ? <rect key={i} x={i * bw + 0.5} y={HEIGHT - h} width={Math.max(1, bw - 1)} height={h} rx={1} class={inside ? "on" : "off"}><title>{`${timeLabel(t0, hist.width)}: ${fmt(c)} 行`}</title></rect> : null;
        })}
        {win ? <rect class="win" x={xOf(win[0])} y={0} width={Math.max(2, xOf(win[1]) - xOf(win[0]))} height={HEIGHT} /> : null}
      </svg>
      <div class="ticks"><span>{timeLabel(lo, hist.width)}</span><span>{timeLabel(hi, hist.width)}</span></div>
    </div>
  );
}

// ---- 画面 --------------------------------------------------------------------------------------

export function MapView() {
  const host = useRef<HTMLDivElement>(null);
  const tip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (host.current && tip.current) ctl.mount(host.current, tip.current);
  }, []);
  const sel = sql.selected.value.size;
  return (
    <div class={`mapLayout${an.sideTab.value === "analysis" ? " wide" : ""}`}>
      <Side />
      <section class="mapMain">
        <div class="mapBar">
          <button type="button" onClick={() => ctl.fitAll()} disabled={!ms.layers.value.length}>全体を表示</button>
          <button type="button" disabled={!sel} onClick={() => { if (!ctl.fitSelected()) status("選んだ行は、見えている層にない", "warn"); }}>選んだ行に寄る{sel ? `（${fmt(sel)}）` : ""}</button>
          <button type="button" disabled={!sel} onClick={() => { sql.selected.value = new Set(); }}>選択を外す</button>
          <button type="button" disabled={!ms.layers.value.length} onClick={() => void ctl.exportPng()}>PNG で保存</button>
          <button type="button" disabled={!ms.layers.value.length} title="凡例つきの地図の画像を 1 枚のスライドに" onClick={() => void ctl.exportPptx()}>PowerPoint で保存</button>
          <button type="button" disabled={!sql.result.value || !ms.layers.value.some(ms.linked)} title="今の結果の問いと、その結果から作った層の決め方を、分析ノートに足す（開くと地図で出る）" onClick={() => void addToNote("map")}>ノートに足す</button>
          <span class="note">押すと行を選ぶ（Shift・Ctrl で足す）。Ctrl を押しながらドラッグで囲んで選ぶ。選んだ行は SQL・SPARQL の結果の表でも選ばれる。</span>
        </div>
        <div class="mapCanvas" ref={host}>
          <div class="mapTip hidden" ref={tip} />
        </div>
        <TimeBand />
      </section>
    </div>
  );
}
