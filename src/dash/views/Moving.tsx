// 表示の部品「移動体（AIS・ADS-B）」（A14）: 設定ファイルの movingFeeds のフィードをライブで、履歴ファイル（CSV・GeoJSON）は
// 時刻を送って、船舶・航空機を地図に出す（向きで回る記号と直近の航跡。MIKAGE の「画像 ▸ 移動体（AIS・ADS-B）」と同じ見え方）。
// ブラウザからフィードへ直接つなぐ（WebSocket・SSE・Stream Service・定期取得）。定期取得で CORS などで直接読めないものだけ
// MIKAGE の表示の窓口（mikage/view/moving/poll）が中継する。ほかのパネルで画像を選ぶと、その範囲を出し、撮像時刻に合わせられる
// （MIKAGE の「撮像時刻に同期」）。受けたもの・開いたファイルはページのメモリだけに置く（閉じれば消える）。
import { useEffect, useMemo, useRef, useState } from "react";
import OlMap from "ol/Map";
import View from "ol/View";
import Feature from "ol/Feature";
import Polygon from "ol/geom/Polygon";
import VectorLayer from "ol/layer/Vector";
import VectorSource from "ol/source/Vector";
import { defaults as defaultControls } from "ol/control/defaults";
import ScaleLine from "ol/control/ScaleLine";
import { fromLonLat } from "ol/proj";
import { createEmpty, extend, isEmpty } from "ol/extent";
import { Fill, Stroke, Style } from "ol/style";
import type BaseLayer from "ol/layer/Base";
import { PauseIcon, PlayIcon, XIcon } from "lucide-react";
import { Check, FieldRow, Note, Notice } from "@/components/app";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { S } from "../../core/data.js";
import { msOfText, timeText } from "../../core/zone";
import { parseShape } from "../../sql/geo";
import { quoteName } from "../../sql/text";
import { baseLayer } from "../../map/basemap";
import { baseWay } from "../../map/base-way";
import { cssColor } from "../../map/colors";
import { useLook } from "../../core/look";
import * as ms from "../../ui/map/state";
import { historyRows, movingFeedsOf, MOVING_KINDS, type FeedConfig, type MovingKind } from "../../moving/read";
import { KIND_COLORS, MovingLayer, symbolCanvas, type Drawn, type MovingSettings } from "../../moving/layer";
import { cardColumns } from "../image-cards";
import { catalogOfData } from "../mikage-views";
import * as st from "../state";
import type { ViewFieldsProps, ViewProps } from "../ViewPanels";
import { Num } from "./common";

/** 見え方（p.view.opts）。分は null で種類の既定。 */
export interface MovingOpts {
  /** つなぐフィード（設定ファイルの label。null はすべて）。 */
  feeds: string[] | null;
  trail: number | null;
  stale: number | null;
  remove: number | null;
}

const minutes = (v: unknown, max: number): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.min(max, v) : null);
export function movingOptsOf(v: Record<string, unknown>): MovingOpts {
  const feeds = Array.isArray(v.feeds) ? v.feeds.filter((x): x is string => typeof x === "string").slice(0, 50) : null;
  return { feeds, trail: minutes(v.trail, 1440), stale: minutes(v.stale, 1440), remove: minutes(v.remove, 10080) };
}

/** パネルの見え方 → レイヤーの分（決めていないものは種類の既定）。 */
const settingsOf = (o: MovingOpts): Partial<MovingSettings> => ({
  ...(o.trail !== null ? { trailMinutes: o.trail } : {}), ...(o.stale !== null ? { staleMinutes: o.stale } : {}), ...(o.remove !== null ? { removeMinutes: o.remove } : {}),
});

/** 設定ファイルのフィード（使えるもの）と、書き方の誤り。 */
export function configFeeds(): { feeds: FeedConfig[]; problems: string[] } {
  const problems: string[] = [];
  const raw = (S.cfg as { raw?: Record<string, unknown> } | null)?.raw;
  return { feeds: movingFeedsOf(raw?.movingFeeds, problems), problems };
}

/** 再生の速さ（実時間の何倍）。 */
const SPEEDS: [number, string][] = [[1, "×1"], [10, "×10"], [60, "×60"], [600, "×600"]];

/** 画像の範囲（WKT の面 → 地図の座標の輪）。 */
function footprintOf(wkt: unknown): number[][][] | null {
  if (typeof wkt !== "string") return null;
  const s = parseShape(wkt);
  const poly = s?.polys[0];
  return poly?.length ? poly.map((ring) => ring.map((p) => fromLonLat(p))) : null;
}

export function MovingView({ p, r, targets, opts, call }: ViewProps) {
  const o = useMemo(() => movingOptsOf(opts), [opts]);
  const { feeds, problems } = useMemo(() => configFeeds(), []);
  const wanted = useMemo(() => feeds.filter((f) => o.feeds === null || o.feeds.includes(f.label)), [feeds, o.feeds]);
  // この画面だけで止めたフィード（パネルの編集で決めたものは opts.feeds）
  const [off, setOff] = useState<Set<string>>(new Set());
  const [, setTick] = useState(0);
  const host = useRef<HTMLDivElement>(null);
  useLook(); // パネルの色が変わったら、名前の色を塗り直す（下の effect）
  const mapRef = useRef<OlMap | null>(null);
  const layers = useRef(new Map<string, MovingLayer>());
  const [histories, setHistories] = useState<MovingLayer[]>([]);
  const [time, setTime] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(60);
  const [tip, setTip] = useState<{ d: Drawn; layer: MovingLayer; x: number; y: number } | null>(null);
  const [fileError, setFileError] = useState("");
  /** 位置の入った範囲へ寄せ続ける（人が地図を動かすまで）と、寄せたときに位置のあった層。 */
  const follow = useRef(true);
  const fittedTo = useRef("");
  const refit = useRef(() => {});
  const footLayer = useRef<VectorLayer<VectorSource<Feature>> | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const bump = useRef<ReturnType<typeof setTimeout> | null>(null);
  const changed = () => {
    if (bump.current) return;
    bump.current = setTimeout(() => {
      bump.current = null;
      setTick((n) => n + 1);
    }, 300);
  };

  // 地図
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const map = new OlMap({ target: el, controls: defaultControls({ rotate: false, attributionOptions: { collapsible: true } }).extend([new ScaleLine()]), view: new View({ center: fromLonLat([137.5, 37.5]), zoom: 4, maxZoom: 19 }) });
    const foot = new VectorLayer({ source: new VectorSource<Feature>(), style: new Style({ stroke: new Stroke({ color: "#7c3aed", width: 2, lineDash: [6, 4] }), fill: new Fill({ color: "rgba(124,58,237,0.06)" }) }), zIndex: 5 });
    map.addLayer(foot);
    footLayer.current = foot;
    map.on("pointermove", (e) => {
      if (e.dragging) return;
      let found: { d: Drawn; layer: MovingLayer } | null = null;
      map.forEachFeatureAtPixel(e.pixel, (f, l) => {
        for (const m of [...layers.current.values(), ...historiesRef.current]) {
          if (m.layer !== l) continue;
          const d = m.drawnOf(f);
          if (d) found = { d, layer: m };
        }
        return Boolean(found);
      }, { hitTolerance: 4 });
      const f = found as { d: Drawn; layer: MovingLayer } | null;
      setTip(f ? { ...f, x: e.pixel[0], y: e.pixel[1] } : null);
    });
    // 大きさが変わったら（見出しの折り返し・全画面）寄せ直す。人が動かしたあとはそのまま
    const ro = new ResizeObserver(() => { map.updateSize(); if (fittedTo.current) refit.current(); });
    ro.observe(el);
    const moved = () => { follow.current = false; };
    el.addEventListener("pointerdown", moved, true);
    el.addEventListener("wheel", moved, { capture: true, passive: true });
    mapRef.current = map;
    return () => {
      ro.disconnect();
      map.setTarget(undefined);
      mapRef.current = null;
    };
  }, []);
  const historiesRef = useRef<MovingLayer[]>([]);
  historiesRef.current = histories;

  // 背景地図（地図のパネルと同じ）
  const base = ms.baseMap.value;
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    let gone = false;
    let added: BaseLayer | null = null;
    const b = ms.baseMaps().find((x) => x.id === base);
    if (b) {
      void (async () => {
        try {
          const layer = await baseLayer(b, await baseWay(b));
          if (gone) return;
          layer.setZIndex(-1);
          added = layer;
          map.getLayers().insertAt(0, layer);
        } catch { /* 背景地図なしで描く */ }
      })();
    }
    return () => {
      gone = true;
      if (added) map.removeLayer(added);
    };
  }, [base]);

  // フィードにつなぐ・切る
  const on = wanted.filter((f) => !off.has(f.label));
  const onKey = on.map((f) => f.label).join("\n");
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const keep = new Set(on.map((f) => f.label));
    for (const [label, m] of layers.current) {
      if (keep.has(label)) continue;
      m.close();
      map.removeLayer(m.layer);
      layers.current.delete(label);
    }
    for (const f of on) {
      if (layers.current.has(f.label)) continue;
      const m = new MovingLayer({ feed: f, settings: settingsOf(o), relay: () => call<unknown>("/poll", undefined, { feed: f.label }), onChange: changed });
      m.layer.setZIndex(10);
      layers.current.set(f.label, m);
      map.addLayer(m.layer);
    }
    changed();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onKey]);
  useEffect(() => () => {
    for (const m of layers.current.values()) m.close();
    layers.current.clear();
  }, []);

  // 見え方・時刻・名前の色
  const settingsKey = JSON.stringify(settingsOf(o));
  const all = [...layers.current.values(), ...histories];
  useEffect(() => {
    for (const m of all) m.setSettings(settingsOf(o));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settingsKey, histories]);
  useEffect(() => {
    const ink = cssColor("--foreground", host.current) || "#111111";
    const halo = cssColor("--surface", host.current) || "#ffffff";
    for (const m of all) {
      m.setInk(ink, halo);
      m.setTime(time);
    }
  });

  // はじめて位置が来たら（フィードごと）、その範囲へ寄せる
  const count = all.reduce((n, m) => n + m.shown(), 0);
  refit.current = () => {
    const map = mapRef.current;
    if (!map || !follow.current) return;
    const ext = createEmpty();
    for (const m of all) { const e = m.source.getExtent(); if (e) extend(ext, e); }
    if (!isEmpty(ext)) map.getView().fit(ext, { padding: [32, 32, 32, 32], maxZoom: 12 });
  };
  useEffect(() => {
    const now = all.filter((m) => m.shown()).map((m) => m.feed.label).join("\n");
    if (!now || now === fittedTo.current) return;
    const before = new Set(fittedTo.current.split("\n"));
    fittedTo.current = now;
    // 層が減っただけなら動かさない
    if (now.split("\n").some((x) => !before.has(x))) refit.current();
  });

  // 時刻の範囲（持っている報告の最初〜最後。ライブは今まで）
  let lo = Infinity;
  let hi = -Infinity;
  for (const m of all) {
    const range = m.store.range();
    if (range) {
      lo = Math.min(lo, range[0]);
      hi = Math.max(hi, range[1]);
    }
  }
  const live = layers.current.size > 0;
  if (live && Number.isFinite(lo)) hi = Math.max(hi, Date.now());
  const hasRange = Number.isFinite(lo) && hi > lo;
  // 再生（範囲はライブの報告のたびに変わる: 止まらないよう、刻みのときに見る）
  const span = useRef({ lo, hi, live });
  span.current = { lo, hi, live };
  useEffect(() => {
    if (!playing) return;
    const id = setInterval(() => {
      setTime((t) => {
        const s = span.current;
        const next = (t ?? s.lo) + speed * 500;
        if (next >= s.hi) {
          setPlaying(false);
          return s.live ? null : s.hi;
        }
        return next;
      });
    }, 500);
    return () => clearInterval(id);
  }, [playing, speed]);
  const togglePlay = () => {
    // 終わりまで見たあとは、はじめから
    if (!playing && time !== null && time >= hi) setTime(lo);
    setPlaying(!playing);
  };

  // ほかのパネルで選んだ画像: 範囲と撮像時刻
  const cat = useMemo(() => catalogOfData(p.data), [p.data]);
  const image = targets[0] ?? null;
  const imageKey = image?.id ?? "";
  const shot = useMemo(() => {
    if (!image || !cat) return null;
    const c = cardColumns(cat.table);
    const v = image.row[c.acquired];
    const at = typeof v === "number" ? v : typeof v === "string" ? msOfText(v) : null;
    let ring: number[][][] | null = null;
    try {
      const a = st.tryLocal(`SELECT SHAPE FROM ${quoteName(p.data)} WHERE ${quoteName(c.id)} = '${imageKey.replace(/'/g, "''")}'`);
      ring = footprintOf(a.rows[0]?.[0]);
    } catch { /* 範囲なし */ }
    return { at, ring };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [imageKey, cat, p.data, r?.answer]);
  useEffect(() => {
    const src = footLayer.current?.getSource();
    if (!src) return;
    src.clear();
    if (shot?.ring) src.addFeature(new Feature({ geometry: new Polygon(shot.ring) }));
  }, [shot]);
  const sync = () => {
    if (!shot) return;
    setPlaying(false);
    if (shot.at !== null) setTime(shot.at);
    const map = mapRef.current;
    const ext = footLayer.current?.getSource()?.getExtent();
    follow.current = false;
    if (map && ext && !isEmpty(ext)) map.getView().fit(ext, { padding: [40, 40, 40, 40], maxZoom: 14 });
  };

  const openFile = async (f: File) => {
    setFileError("");
    try {
      const rows = historyRows(new Uint8Array(await f.arrayBuffer()), f.name);
      const m = new MovingLayer({ feed: { label: f.name, type: "poll", url: f.name }, settings: settingsOf(o), history: true, onChange: changed });
      m.addRows(rows);
      if (!m.store.tracks.size) {
        setFileError(`${f.name}: ${m.statusDetail || "位置の報告なし"}`);
        return;
      }
      m.layer.setZIndex(9);
      mapRef.current?.addLayer(m.layer);
      follow.current = true;
      fittedTo.current = "";
      setHistories((h) => [...h, m]);
    } catch (e) {
      setFileError(`${f.name}: ${(e as Error).message}`);
    }
  };
  const closeHistory = (m: MovingLayer) => {
    m.close();
    mapRef.current?.removeLayer(m.layer);
    setHistories((h) => h.filter((x) => x !== m));
    // 見るものがなくなったら、時刻も戻す
    if (!live && histories.length === 1) {
      setPlaying(false);
      setTime(null);
    }
  };

  const shownAt = time ?? (live ? null : hasRange ? hi : null);
  return (
    <div className="moving flex h-full min-h-0 flex-col gap-1.5">
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        {feeds.length ? null : <Note>設定ファイルに移動体のフィード（movingFeeds）なし: 履歴ファイルだけ</Note>}
        {wanted.map((f) => {
          const m = layers.current.get(f.label);
          return (
            <span key={f.label} className="movingFeed inline-flex items-center gap-1" data-feed={f.label} data-status={m?.status ?? "off"}>
              <Check checked={!off.has(f.label)} label={`${f.label} につなぐ`} onChange={(v) => setOff((s) => { const n = new Set(s); if (v) n.delete(f.label); else n.add(f.label); return n; })}>
                <span className="font-medium">{f.label}</span>
              </Check>
              <span className={m?.status === "error" ? "text-destructive" : "text-muted-foreground"}>{m ? m.statusText() : "切断"}</span>
            </span>
          );
        })}
        {histories.map((m) => (
          <span key={m.feed.label} className="movingHistory inline-flex items-center gap-1" data-file={m.feed.label}>
            <span className="font-medium">{m.feed.label}</span>
            <span className="text-muted-foreground">{m.statusText()}</span>
            <Button variant="ghost" size="icon-xs" aria-label={`${m.feed.label} を閉じる`} onClick={() => closeHistory(m)}><XIcon /></Button>
          </span>
        ))}
        <span className="ml-auto inline-flex items-center gap-1.5">
          {image && shot ? (
            <Button id="movingSync" variant="outline" size="sm" className="h-6 px-2 text-xs" disabled={shot.at === null} onClick={sync}
              title={shot.at === null ? "画像に撮像日時なし" : `画像 ${image.id} の撮像時刻（${timeText(shot.at, true)}）の位置に`}>撮像時刻に合わせる</Button>
          ) : null}
          <Button id="movingOpen" variant="outline" size="sm" className="h-6 px-2 text-xs" onClick={() => file.current?.click()}>履歴ファイルを開く…</Button>
          <input ref={file} type="file" accept=".csv,.tsv,.txt,.json,.geojson" className="hidden" aria-label="履歴ファイル"
            onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void openFile(f); }} />
        </span>
      </div>
      {problems.length ? <Notice tone="warn" className="shrink-0">{problems.join("、")}</Notice> : null}
      {fileError ? <Notice tone="bad" className="shrink-0">{fileError}</Notice> : null}
      <div className="relative min-h-0 flex-1 overflow-hidden rounded-md border">
        <div ref={host} className="absolute inset-0" />
        {tip ? (
          <div className="movingTip pointer-events-none absolute z-10 max-w-72 rounded-md border bg-popover px-2 py-1 text-xs text-popover-foreground shadow" style={{ left: tip.x + 12, top: tip.y + 12 }}>
            <div className="font-medium">{tip.d.label}</div>
            <div className="text-muted-foreground">{[
              tip.d.track.name && tip.d.track.name !== tip.d.track.id ? `ID ${tip.d.track.id}` : "", tip.d.track.kind ?? tip.layer.kindText(),
              timeText(tip.d.fixTime, true), tip.d.speed !== null ? `速度 ${Math.round(tip.d.speed * 10) / 10}` : "",
              tip.d.dir !== null ? `向き ${Math.round(tip.d.dir)}°` : "", tip.d.interpolated ? "補間" : tip.d.faded ? "古い" : "最新",
            ].filter(Boolean).join("・")}</div>
            <div className="text-muted-foreground">{tip.layer.feed.label}</div>
          </div>
        ) : null}
        <span className="movingCount pointer-events-none absolute top-1.5 right-2 rounded bg-background/80 px-1.5 text-xs">
          {`${count.toLocaleString()} 件${shownAt !== null ? `・${timeText(shownAt, true)} の位置` : live ? "・ライブ" : ""}`}
        </span>
      </div>
      {hasRange ? (
        <div className="movingTime flex shrink-0 items-center gap-2 text-xs">
          <Button variant="outline" size="icon-xs" aria-label={playing ? "止める" : "再生"} onClick={togglePlay}>{playing ? <PauseIcon /> : <PlayIcon />}</Button>
          <NativeSelect size="sm" value={String(speed)} aria-label="再生の速さ" onChange={(e) => setSpeed(Number(e.target.value))}>
            {SPEEDS.map(([k, l]) => <NativeSelectOption key={k} value={String(k)}>{l}</NativeSelectOption>)}
          </NativeSelect>
          <input type="range" className="min-w-0 flex-1" aria-label="時刻" min={lo} max={hi} step={1000} value={shownAt ?? hi}
            onChange={(e) => { setPlaying(false); setTime(Number(e.target.value)); }} />
          <span className="shrink-0 tabular-nums">{timeText(lo, true)} 〜 {timeText(hi, true)}</span>
          {live ? <Button id="movingLive" variant="outline" size="sm" className="h-6 px-2 text-xs" disabled={time === null} onClick={() => { setPlaying(false); setTime(null); }}>ライブ</Button> : null}
        </div>
      ) : null}
      <Legend />
    </div>
  );
}

/** 記号の凡例。 */
function Legend() {
  const items = useMemo(() => (Object.keys(MOVING_KINDS) as MovingKind[]).map((k) => [k, symbolCanvas(k, KIND_COLORS[k], true, 14).toDataURL()] as const), []);
  return (
    <div className="movingLegend flex shrink-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
      {items.map(([k, url]) => <span key={k} className="inline-flex items-center gap-1"><img src={url} alt="" className="size-3.5" />{MOVING_KINDS[k]}</span>)}
      <span>向きで回る・線は直近の航跡・薄いものは報告が古い・紫の点線は選んだ画像の範囲</span>
    </div>
  );
}

/** パネルの編集の欄（つなぐフィード・航跡・古い・消す）。 */
export function MovingFields({ opts, setOpts }: ViewFieldsProps) {
  const o = movingOptsOf(opts);
  const { feeds, problems } = configFeeds();
  const set = (patch: Partial<MovingOpts>) => setOpts({ ...o, ...patch });
  return (
    <>
      <FieldRow label="フィード" note={feeds.length ? "設定ファイルの movingFeeds のうち、開いたときにつなぐもの" : "設定ファイルに movingFeeds なし（履歴ファイルだけ）"}>
        <div className="flex flex-wrap gap-x-3 gap-y-1">
          {feeds.map((f) => (
            <Check key={f.label} checked={o.feeds === null || o.feeds.includes(f.label)}
              onChange={(v) => {
                const now = o.feeds ?? feeds.map((x) => x.label);
                const next = v ? [...new Set([...now, f.label])] : now.filter((x) => x !== f.label);
                set({ feeds: next.length === feeds.length ? null : next });
              }}>{f.label}</Check>
          ))}
        </div>
      </FieldRow>
      {problems.length ? <Notice tone="warn">{problems.join("、")}</Notice> : null}
      <FieldRow label="航跡（分）" note="空は種類の既定（船舶 30・航空機 5）">
        <Num value={o.trail} max={1440} width="w-24" label="航跡の分" onChange={(v) => set({ trail: v })} onEmpty={() => set({ trail: null })} />
      </FieldRow>
      <FieldRow label="古い（分）" note="最後の報告がこれより古いと薄く（空は 船舶 10・航空機 1）">
        <Num value={o.stale} max={1440} width="w-24" label="古いとみなす分" onChange={(v) => set({ stale: v })} onEmpty={() => set({ stale: null })} />
      </FieldRow>
      <FieldRow label="消す（分）" note="これより古いと消す（空は 船舶 30・航空機 5）">
        <Num value={o.remove} max={10080} width="w-24" label="消すまでの分" onChange={(v) => set({ remove: v })} onEmpty={() => set({ remove: null })} />
      </FieldRow>
    </>
  );
}
