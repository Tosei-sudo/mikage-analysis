// 地図・3D マップのパネルの記録: パネルの問いと重ねたレイヤーから、描く「組」（MapInput。元の違うものごと）・選択と強調の印・寄せ直す
// 目印を作る（地図の Panels.tsx の MapBody と、3D マップの Map3dBody.tsx が同じものを使う）。
import { useEffect, useMemo, useRef, useState } from "react";
import { useCalmKey } from "../core/look";
import { imageOf, loadImages } from "../icons/icons";
import { type SkyStep, skyMarks } from "../icons/sky";
import { imagesIn } from "../map/point-icon";
import { autoSpecs, type LayerSpec } from "../map/spec";
import { cellText } from "../sql/csv";
import { parameters } from "../sql/text";
import { areaShapes, loadAreas } from "./areas";
import { tables, type Answer } from "../ui/sql/state";
import * as masters from "./masters";
import { type MapLayer, type Panel, layerPanel } from "./model";
import type { MapInput } from "./panel-map";
import { markColor, mergeLooks, ruleLooks } from "./rules";
import { type Look, rowObjects, style } from "./script";
import * as st from "./state";
import { lineWkt, viewLayers, viewMapInputs, viewSpec } from "./view-layers";
import { followsClock, hasSun } from "./clock-links";
import { pageNow } from "./page-clock";
import { SUN_COLORS, sunImage, sunLine } from "../orbit/daylight";

export const NONE = new Set<number>();
/** 地図のパネルで式の style を問う行の上限。 */
export const MAP_STYLE_ROWS = 20_000;

/** 式の style を問う（items が変わったら問い直す）。 */
export function useLooks(code: string, items: unknown[] | null): { looks: (Look | null)[] | null; error: string } {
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

/** 押して絞り込みで選んでいる行（押す列の値が今の値と同じ行）。 */
export function pickedRows(p: Panel, a: Answer): Set<number> {
  const out = new Set<number>();
  if (!p.pick) return out;
  const v = st.values.value[p.pick.param] ?? "";
  const i = a.columns.indexOf(p.pick.column);
  if (!v || i < 0) return out;
  a.rows.forEach((r, k) => { if (cellText(r[i]) === v) out.add(k); });
  return out;
}

/** 地図の組の入力を、中身が同じなら同じものに（同じ組は描き直さない）。 */
function useSteady(): (key: string, deps: unknown[], make: () => MapInput) => MapInput {
  const kept = useRef(new Map<string, { deps: unknown[]; input: MapInput }>());
  return (key, deps, make) => {
    const had = kept.current.get(key);
    if (had && had.deps.length === deps.length && had.deps.every((d, i) => d === deps[i])) return had.input;
    const input = make();
    kept.current.set(key, { deps, input });
    return input;
  };
}

/** 重ねたレイヤーの題（なければ「レイヤー n」）。 */
export const layerTitle = (l: MapLayer, i: number) => l.title.trim() || `レイヤー ${i + 2}`;

const skyKept = new WeakMap<LayerSpec[], { a: Answer; sky: readonly SkyStep[]; specs: LayerSpec[] }>();
/** 点の層で、色の列の値が天気アイコン（CLOUD_ICON の文字）なら、その記号で描く（層に決めた記号があればそれ）。 */
function withSky(specs: LayerSpec[], a: Answer, sky: readonly SkyStep[]): LayerSpec[] {
  const had = skyKept.get(specs);
  if (had && had.a === a && had.sky === sky) return had.specs;
  const next = specs.map((s) => {
    const i = s.draw === "point" && s.color && s.colorMode === "category" ? a.columns.indexOf(s.color) : -1;
    const marks = i < 0 ? null : skyMarks(new Set(a.rows.map((r) => r[i])), sky);
    return marks ? { ...s, icons: { ...marks, ...s.icons } } : s;
  });
  const out = next.every((s, i) => s === specs[i]) ? specs : next;
  skyKept.set(specs, { a, sky, specs: out });
  return out;
}

/** 記号の画像を読む（読めたら 1 増える: 地図を描き直す目印）。 */
function useIconImages(urls: string[]): number {
  const [ready, setReady] = useState(0);
  const key = [...new Set(urls)].join("\n");
  useEffect(() => {
    if (!key) return;
    const list = key.split("\n");
    if (list.every((u) => imageOf(u))) return;
    let live = true;
    void loadImages(list).then(() => { if (live) setReady((n) => n + 1); });
    return () => { live = false; };
  }, [key]);
  return ready;
}

const MINUTE = 60_000;
/** 実際の時刻を見直す間隔（ページの時刻に連動していない日照域）。 */
const SUN_MS = 30_000;
/** 日照域の時刻（ms、分まで）。ページの時刻に連動していなければ、実際の今。日照域のない地図は 0（時刻が動いても描き直さない）。 */
function useSunTime(p: Panel): number {
  const on = hasSun(p);
  const linked = on && followsClock(p);
  const [real, setReal] = useState(Date.now);
  useEffect(() => {
    if (!on || linked) return;
    setReal(Date.now());
    const timer = window.setInterval(() => setReal(Date.now()), SUN_MS);
    return () => window.clearInterval(timer);
  }, [on, linked]);
  return on ? Math.floor((linked ? pageNow.value : real) / MINUTE) * MINUTE : 0;
}

/** 昼夜の境目と、太陽高度の下限の線の色（明るい地図でも暗い地図でも見える色）。 */
const EDGE_COLOR = "#475569";
const MIN_COLOR = "#ea801e";
/** 日照域: 地面の塗りと、昼夜の境目・太陽高度 min 度の線。押しても反応しない。 */
function sunInput(key: string, ms: number, min: number): MapInput {
  const lines: [string, number, string][] = [["昼夜の境目", 0, EDGE_COLOR], ...(min > 0 ? [[`太陽高度 ${min}°`, min, MIN_COLOR] as [string, number, string]] : [])];
  return {
    key, title: "日照域", fit: false, quiet: true, areas: null, selected: NONE, raster: sunImage(ms, min),
    specs: [viewSpec("日照域", { opacity: 1, label: { text: "{線}", size: 11 } })],
    data: { columns: ["線", "SHAPE"], rows: lines.map(([name, h]) => [name, lineWkt(sunLine(ms, h))]), at: ms, text: "" },
    looks: lines.map(([, , color]) => ({ color, width: 2 })),
    legend: [
      [SUN_COLORS.day, `日照域（太陽高度 ${min}° 以上）`], ...(min > 0 ? [[SUN_COLORS.low, `太陽高度 0〜${min}°`] as [string, string]] : []), [SUN_COLORS.night, "夜（太陽高度 0° 未満）"],
    ],
  };
}

/** 描く組と、その印・目印。 */
export function useMapInputs(p: Panel, a: Answer, r?: st.PanelResult) {
  const results = st.results.value;
  // 重ねたレイヤー（出すもの）と、その答え
  const layers = useMemo(() => (p.layers ?? []).map((l, i) => ({ l, i, lp: layerPanel(p, l) })).filter((x) => !x.l.hidden), [p]);
  const groupPanels = useMemo(() => [p, ...layers.map((x) => x.lp)], [p, layers]);
  const sels = st.selections.value;
  const selectable = groupPanels.some((g) => Boolean(g.data && results[g.id]?.dims?.length));
  const sky = st.skySteps.value;
  const specs = useMemo((): LayerSpec[] | string => {
    if (p.map.length) return withSky(p.map, a, sky);
    if (!p.text.trim()) return [];
    const auto = autoSpecs(p.title || "結果", a);
    return typeof auto === "string" ? auto : withSky(auto, a, sky);
  }, [p.map, p.title, a, sky]);
  const layerSpecs = layers.map(({ l, lp }) => {
    const la = results[lp.id]?.answer;
    if (!la) return null;
    if (l.map.length) return withSky(l.map, la, sky);
    const auto = autoSpecs(l.title || "レイヤー", la);
    return typeof auto === "string" ? auto : withSky(auto, la, sky);
  });
  const drawn = useIconImages([specs, ...layerSpecs].flatMap((x) => (Array.isArray(x) ? imagesIn(x) : [])));
  const areaOf = (x: LayerSpec[] | string | null) => Array.isArray(x) && x.some((s) => s.place.kind === "area" || s.place2?.kind === "area");
  const needsAreas = areaOf(specs) || layerSpecs.some(areaOf);
  const areas = areaShapes.value;
  // 表の一覧を読み終える前に開いたとき（共有のリンク）・読み直したときにも、地域の形を読み直す
  const tableCount = tables.value.length;
  useEffect(() => { if (needsAreas && !areas) void loadAreas(); }, [needsAreas, areas, tableCount, a]);
  // 観測記録の名札（分類名(名前)）は、分類体系の呼び方で（読めたら描き直す）
  const obsOf = (x: LayerSpec[] | string | null) => Array.isArray(x) && x.some((s) => s.draw === "obs");
  const needsNames = obsOf(specs) || layerSpecs.some(obsOf);
  useEffect(() => { if (needsNames) masters.needClassNames(); }, [needsNames, tableCount, a]);
  const classNames = masters.classNames.value;
  const items = useMemo(() => (p.script.trim() && a.rows.length <= MAP_STYLE_ROWS ? rowObjects(a.columns, a.rows) : null), [a, p.script]);
  const { looks: scripted, error } = useLooks(p.script, items);
  // 色のルールは記録の色に（式の見た目が勝つ）
  const ruled = useMemo(() => ruleLooks(p.rules, a.columns, a.rows)?.map((l) => (l ? { color: markColor(l) } : null)) ?? null, [p.rules, a]);
  const looks = useMemo(() => mergeLooks(ruled, scripted), [ruled, scripted]);
  /** 組ごとの印（選択・強調。押して絞り込み）。 */
  const picked = p.data ? r?.marked ?? NONE : pickedRows(p, a);
  const marks = new Map<string, Set<number>>([[p.id, picked], ...layers.map(({ lp }) => [lp.id, results[lp.id]?.marked ?? NONE] as [string, Set<number>])]);
  const marksKey = [...marks].map(([k, v]) => `${k}:${v.size ? [...v].slice(0, 2000).join(",") : ""}`).join("|");
  const anyMarked = [...marks.values()].some((v) => v.size > 0);
  const steady = useSteady();
  const lookKey = useCalmKey();
  const multi = layers.length > 0;
  const inputs: MapInput[] = [];
  if (typeof specs !== "string") {
    inputs.push(steady(p.id, [specs, a, looks, areas, p.text, multi, lookKey, drawn, obsOf(specs) && classNames], () => ({
      key: p.id, specs, data: { columns: a.columns, rows: a.rows as unknown[][], at: a.at, text: p.text }, looks, selected: picked, areas,
      ...(multi ? { title: p.title.trim() || "パネルの問い" } : {}),
    })));
  }
  layers.forEach(({ l, i, lp }, k) => {
    const la = results[lp.id]?.answer;
    const sp = layerSpecs[k];
    if (!la || !Array.isArray(sp)) return;
    // 色のルールは、その列があるレイヤーにも
    inputs.push(steady(lp.id, [sp, la, areas, lp.text, layerTitle(l, i), p.rules, lookKey, drawn, obsOf(sp) && classNames], () => ({
      key: lp.id, specs: sp, data: { columns: la.columns, rows: la.rows as unknown[][], at: la.at, text: lp.text },
      looks: ruleLooks(p.rules, la.columns, la.rows)?.map((x) => (x ? { color: markColor(x) } : null)) ?? null,
      selected: marks.get(lp.id) ?? NONE, areas, title: layerTitle(l, i),
    })));
  });
  // 表示の部品（撮像の機会・次に撮れる日 …）がページで計算して重ねるもの
  const views = viewMapInputs(viewLayers.value);
  // 格子の画像（雲量）は、記録を隠さないようにいちばん下に
  inputs.unshift(...views.filter((x) => x.raster));
  inputs.push(...views.filter((x) => !x.raster));
  // 日照域は、さらにその下に
  const sunAt = useSunTime(p);
  const sunMin = p.mapOpts?.sun;
  if (sunMin !== undefined) inputs.unshift(steady(`sun:${p.id}`, [sunAt, sunMin, lookKey], () => sunInput(`sun:${p.id}`, sunAt, sunMin)));
  // 寄せ直すのは、問い・共通の条件の値が変わったときと、読み直した全体の答え（地図を動かしていなければ）。
  // 絞り込み・更新の間隔の計算し直しでは寄せ直さない
  const vals = st.values.value;
  const fitKey = [p, ...layers.map((x) => x.lp)].map((g) => `${g.data}|${g.lang}|${g.text}|${JSON.stringify(parameters(g.text).map((n) => vals[n] ?? ""))}`).join("||");
  const dataKey = [String(r?.base?.at ?? a.at), ...layers.map(({ lp }) => { const x = results[lp.id]; return String(x?.base?.at ?? x?.answer?.at ?? ""); })].join("|");
  // ほかのパネルで選んだら寄せて光らせる（選びが消えたら全体に戻す）
  const mine = new Set(groupPanels.map((g) => g.id));
  const othersKey = sels.filter((x) => !mine.has(x.panel)).map((x) => (x.zone ? JSON.stringify(x.zone) : x.where)).join("|");
  const rowsAll = a.rows.length + layers.reduce((n, { lp }) => n + (results[lp.id]?.answer?.rows.length ?? 0), 0);
  // 重ねたレイヤーの読めなかった理由・位置の列なし
  const layerNotes = layers.flatMap(({ l, i, lp }, k) => {
    const x = results[lp.id];
    const why = x?.state === "error" || x?.state === "many" ? x.error : typeof layerSpecs[k] === "string" ? layerSpecs[k] : "";
    return why ? [`${layerTitle(l, i)}: ${why}`] : [];
  });
  return { inputs, specs, layers, groupPanels, marks, marksKey, anyMarked, selectable, picked, multi, rowsAll, fitKey, dataKey, othersKey, layerNotes, error, needsAreas, plain: items === null && Boolean(p.script.trim()) && a.rows.length > MAP_STYLE_ROWS };
}
export type MapInputs = ReturnType<typeof useMapInputs>;
