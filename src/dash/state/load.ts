// データを読む・データのパネルを問い直す・地図の見えている範囲で絞る・MIKAGE の表を自動でつなぐ。互いに呼び合うので 1 つのファイルに。
import { status } from "../../core/esri";
import type { DayRange } from "../../sql/narrow";
import * as sql from "../../ui/sql/state";
import { areaShapes, loadAreas } from "../areas";
import { type AreaWkt, type Box, splitBox } from "../aoi";
import { withCalc } from "../calc";
import { type DataLink, autoLinks } from "../link";
import { parameters, quoteName } from "../../sql/text";
import { type DataDef, type Layout, buildSql, builtPanel, MAX_DATA, ofPanel, withLayers } from "../model";
import { dataFollows } from "../clock-links";
import { clockAt } from "../page-clock";
import { Resolver } from "../templates";
import * as masters from "../masters";
import { aoiReady, aoiVersion, aoiWaits, listReady, listWaits, onAoi, usesAoi } from "../../sql/aoi";
import { cloudMisses } from "../../orbit/cloud-point";
import type { AreaShapes } from "../../map/build";
import WKT from "ol/format/WKT";
import { type DataResult, layout, values, results, lastRun, dataResults, selections, aoiSet, aoi, wantsShapeFor, panelById } from "./core";
import { change } from "./history";
import {
  setAoiTimer, store, panelText, full, dataEpoch, loads, wholeData, setData, wantFor, extraDays, lacking, markRunning, linkedResult, aoiTimer,
  stamps,
} from "./answers";
import { satLinked, refreshTrees } from "./selectors";

/** 衛星名でつないだら、衛星カタログをまだ読んでいなければ読む（読めたら問い直す）。 */
function loadSatNames(): void {
  const s = masters.info.peek().satellite.state;
  // 読んでいる最中（衛星の条件のパネルから）でも、読み終えたら全部を問い直す
  if (satLinked() && (s === "idle" || s === "running")) void masters.load(["satellite"], () => relink());
}

// ---- データと連動 --------------------------------------------------------------------------------------

/** データごとの読み込みの番（読み直すたびに増える）。 */
const loadTurn = new Map<string, number>();

/** 日の範囲を足す（読んでいない範囲があれば読む。null は外す）。 */
export function needDays(key: string, want: { data: string; ranges: DayRange[] } | null): void {
  const { [key]: had, ...rest } = extraDays.peek();
  if (JSON.stringify(had ?? null) === JSON.stringify(want)) return;
  extraDays.value = want ? { ...rest, [key]: want } : rest;
  if (want && lacking().includes(want.data)) loadData([want.data]);
}

/** 「すべて読む」: 画像カタログの直近だけを読んだデータを、期間を決めずに読み直す。 */
export function readWhole(name: string): void {
  wholeData.add(name);
  loadData([name]);
}

/**
 * データを読む（MIKAGE から。読めたらページの中の SQLite に入れ、データのパネルを問い直す）。force で要求が多くても読む。
 * quiet: 読み直す間隔で読み直す（読み込み中の印を出さず、読めるまで今の答えのまま）。
 */
export function loadData(names: string[], force = false, quiet = false): void {
  const defs = layout.peek().data.filter((d) => names.includes(d.name));
  if (!defs.length) return;
  if (!quiet) {
    for (const d of defs) setData(d.name, { ...dataResults.peek()[d.name], state: "running" });
    markRunning(defs.map((d) => d.name));
  }
  const mine = dataEpoch;
  // 同じデータを読み直し始めたら、前の読み込みの答えは捨てる（後から届いた古い答えで上書きしない）
  const turn = new Map(defs.map((d) => [d.name, (loadTurn.get(d.name) ?? 0) + 1]));
  for (const [n, t] of turn) loadTurn.set(n, t);
  const stale = (name: string) => mine !== dataEpoch || loadTurn.get(name) !== turn.get(name);
  void (async () => {
    for (const d of defs) {
      if (stale(d.name)) continue;
      let r: DataResult;
      const want = wantFor(d);
      const asked = () => {
        if (want) loads.set(d.name, want);
        else loads.delete(d.name);
      };
      try {
        if (!d.text.trim()) throw new Error("問いなし");
        const own = Object.fromEntries(parameters(d.text).map((n) => [n, values.peek()[n] ?? ""]));
        let seen = "";
        const a = await sql.query(d.lang, d.text, own, { force, cancelled: () => stale(d.name), shape: wantsShapeFor("data", d.text), stamps: (x) => { seen = x; }, ...(want ? { want } : {}), now: dataFollows(d) ? clockAt() : null });
        if (stale(d.name)) continue;
        stamps.set(d.name, seen);
        asked();
        const problems: string[] = [];
        store.load(d.name, withCalc(a, d.calc, problems), a.time);
        // 地域の ID・地名だけのデータが届いた: 範囲で絞るのに地域の形が要る
        if (aoi.peek()?.box && store.needsAreas()) syncAoi();
        r = { state: "done", rows: a.rows.length, columns: store.columns(d.name), cut: a.cut, ...(problems.length ? { problems } : {}), ...(a.span ? { span: a.span } : {}), used: a.used, over: a.over };
        if (problems.length) status(`データ「${d.name}」: ${problems.join("。")}`, "warn");
      } catch (e) {
        if (stale(d.name)) continue;
        // 読み直す間隔で読めなかった: 前のデータのまま（次の間隔でまた）
        if (quiet && dataResults.peek()[d.name]?.state === "done") continue;
        r = e instanceof sql.ManyReads ? { state: "many", requests: e.requests, error: e.message } : { state: "error", error: (e as Error).message };
        asked();
        // 「すべて読む」で読めなかった（上限を超えたなど）: 直近だけに戻して読み直す（下の relink で）
        if (r.state === "error" && wholeData.delete(d.name)) status(`データ「${d.name}」: すべては読めない（${r.error}）。直近だけに戻した`, "warn", true);
      }
      setData(d.name, r);
      // 足したばかりのデータは、読めたら MIKAGE の表の決まった組でほかのデータとつなぐ
      if (fresh.delete(d.name) && r.state === "done") autoLink([d.name]);
      // 組織で絞る条件はデータの列（日時・対象物）を見る
      refreshTrees();
      relink(undefined, quiet);
    }
    lastRun.value = Date.now();
  })();
}

/**
 * データのパネルを問い直す（ページの中の SQLite だけ。ids なしはデータのパネルすべて）。
 * keepAt: 読み直す間隔で読み直したとき（「いつの答え」を前のままにして、地図を寄せ直さない）。
 */
export function relink(ids?: string[], keepAt = false): void {
  // 期間を広げたなどで、読んだ範囲では足りないデータは読み直す（読めたらここへ戻る）
  const short = lacking();
  if (short.length) loadData(short);
  // 条件「地域」の「位置」: 関心地域を読んでから絞る（読めたら onAoi で問い直す）
  const zoneWait = syncZones();
  const want = ids ? new Set(ids) : null;
  const next = { ...results.peek() };
  const waiting: string[] = [];
  for (const p of withLayers(layout.peek().panels)) {
    if (!p.data || (want && !want.has(p.id))) continue;
    if (!p.text.trim()) {
      delete next[p.id];
      continue;
    }
    const was = next[p.id];
    // IN_AOI: 関心地域を読んでから
    if (zoneWait && p.link !== "none") {
      next[p.id] = { ...was, state: "running" };
      continue;
    }
    if (aoiWaits(p.text, values.peek())) {
      waiting.push(p.id);
      next[p.id] = { ...was, state: "running" };
      continue;
    }
    const misses = cloudMisses();
    const r = linkedResult(p);
    // 雲量の予報を読んでいる: 前の答えのまま待つ（読めたら cloudsRead で計算し直す）
    if (cloudMisses() !== misses && r.state === "done") {
      next[p.id] = { ...(was?.answer ? was : r), state: "running" };
      continue;
    }
    if (keepAt && was?.answer && r.answer) {
      r.answer.at = was.answer.at;
      if (r.base && was.base) r.base.at = was.base.at;
      else if (r.base) r.base.at = was.answer.at;
    }
    next[p.id] = r;
  }
  results.value = next;
  if (waiting.length) void aoiReady(waiting.map((id) => panelById(id)!.text).join("\n"), values.peek()).then(() => relink(waiting, keepAt));
}

// ---- 地図の見えている範囲（AOI）で絞る -----------------------------------------------------------------

/** 「はじめから表示範囲で絞り込む」の地図（何枚もあれば先のもの）。 */
export function initialAoi(l: Layout): { panel: string; box: Box | null } | null {
  const p = l.panels.find((x) => x.kind === "map" && x.mapOpts?.extent);
  return p ? { panel: p.id, box: null } : null;
}

/** 地図の範囲の絞り込みを付ける（1 枚だけ: 前の地図のものは外れる）・外す（null）。範囲は地図のパネルが moveAoi で知らせる。 */
export function setAoi(panel: string | null): void {
  if ((aoiSet.peek()?.panel ?? null) === panel) return;
  window.clearTimeout(aoiTimer);
  aoiSet.value = panel ? { panel, box: null } : null;
  syncAoi();
  relink();
}

/** 地図を動かし終えてから問い直すまで（ホイールの続けての拡大・縮小で何度も問い直さない。ミリ秒）。 */
const AOI_WAIT = 150;

/** 地図のパネルから: 見えている範囲が変わった。 */
export function moveAoi(panel: string, box: Box): void {
  const a = aoiSet.peek();
  if (!a || a.panel !== panel || (a.box && a.box.every((v, i) => v === box[i]))) return;
  const first = !a.box;
  aoiSet.value = { panel, box };
  window.clearTimeout(aoiTimer);
  setAoiTimer(window.setTimeout(() => {
    // 入る記録が変わらなければ問い直さない。範囲を決めている地図は描き直さない
    if (syncAoi() || first) relink(withLayers(layout.peek().panels).filter((p) => p.data && p.link !== "none" && !ofPanel(p.id, panel)).map((p) => p.id));
  }, first ? 0 : AOI_WAIT));
}

let areaWkts: { of: AreaShapes; get: AreaWkt } | null = null;
/** 地域の形を WKT で引く（地域の ID・地名だけのデータの位置）。 */
function areaWkt(): AreaWkt | null {
  const of = areaShapes.peek();
  if (!of) return null;
  if (areaWkts?.of !== of) {
    const wkt = new WKT();
    const kept = new Map<string, string>();
    areaWkts = { of, get: (key) => {
      const g = of.get(key);
      if (!g) return null;
      let t = kept.get(key);
      if (t === undefined) kept.set(key, (t = wkt.writeGeometry(g, { dataProjection: "EPSG:4326", featureProjection: "EPSG:3857" })));
      return t;
    } };
  }
  return areaWkts.get;
}

/** 置き場に渡した「位置」の条件（パネルの id → 渡したときの並び・km・関心地域の版）。 */
const zoneSigs = new Map<string, string>();
/** 条件「地域」の「位置」を置き場に渡す（変わったものだけ調べ直す）。関心地域を読むのを待つなら true。 */
function syncZones(): boolean {
  const sels = selections.peek().filter((x) => x.zone);
  if (sels.some((x) => listWaits(x.zone!.list))) {
    void listReady();
    return true;
  }
  if (sels.length) needAreas();
  for (const id of [...zoneSigs.keys()]) if (!sels.some((x) => x.panel === id)) {
    zoneSigs.delete(id);
    store.setZone(id, null);
  }
  for (const x of sels) {
    const sig = `${dataEpoch}|${aoiVersion()}|${JSON.stringify(x.zone)}`;
    if (zoneSigs.get(x.panel) === sig) continue;
    zoneSigs.set(x.panel, sig);
    store.setZone(x.panel, x.zone!, areaWkt());
  }
  return false;
}
// 関心地域を読んだ・読み直した: 「位置」の条件と、IN_AOI を使うデータのパネルを問い直す
onAoi(() => {
  if (!layout.peek().data.length) return;
  const uses = withLayers(layout.peek().panels).some((p) => p.data && usesAoi(panelText(p)));
  if (uses || selections.peek().some((x) => x.zone)) relink();
});

/** 地域の ID・地名だけで位置が決まるデータがあれば、地域の形を読む（読めたら渡し直して問い直す）。 */
function needAreas(): void {
  if (!areaShapes.peek() && store.needsAreas()) void loadAreas().then(() => { if (areaShapes.peek() && syncAoi()) relink(); });
}

/** 置き場に今の範囲を渡す（どれかのデータで入る記録が変わったら true）。 */
function syncAoi(): boolean {
  const box = aoi.peek()?.box;
  if (box) needAreas();
  return store.setAoi(box ? splitBox(box) : null, areaWkt());
}

// ---- MIKAGE の表を自動でつなぐ -------------------------------------------------------------------------

/** 足したばかりのデータ（読めたら、MIKAGE の表の決まった組でほかのデータと自動でつなぐ）。 */
export const fresh = new Set<string>();

/** 設定ファイルの表（テンプレート・MIKAGE の部品の表と列の名前）。 */
export const resolver = () => new Resolver(sql.tables.peek().map((t) => ({ name: t.name, kind: t.kind, roles: t.roles, columns: t.columns })));

const HISTORY = "TBL_REQUEST_HISTORY";

/** データ「依頼の履歴」（画像 → 撮像依頼をたどる: 撮像した画像の画像 ID と依頼 ID だけ。期間では絞らない）。表がなければ null。 */
export function historyBridge(): DataDef | null {
  const r = resolver();
  if (!r.has(HISTORY)) return null;
  const req = quoteName(r.col(HISTORY, "requestId"));
  const img = quoteName(r.col(HISTORY, "imageId"));
  const text = `SELECT DISTINCT ${req} AS "REQ_ID", ${img} AS "IMAGE_ID"\nFROM ${quoteName(r.table(HISTORY))}\nWHERE ${img} IS NOT NULL AND ${img} <> ''`;
  return { name: "依頼の履歴", lang: "sql", text, key: "", time: "-" };
}

/**
 * MIKAGE の表の決まった組でつなぐ（names のデータを、読めたほかのデータと。link.ts の autoLinks）。画像の記録と撮像依頼が
 * つながらなければ、依頼の履歴を足して画像 ID でたどる。つないだものは下の欄で知らせる（「データ…」で外せる）。
 */
function autoLink(names: string[]): void {
  const l = layout.peek();
  const loaded = l.data.filter((d) => store.has(d.name)).map((d) => ({ name: d.name, columns: store.columns(d.name) }));
  const plan = autoLinks(loaded, l.links, names.filter((n) => store.has(n)));
  let bridge: DataDef | null = null;
  if (plan.bridge && l.data.length < MAX_DATA) {
    const b = historyBridge();
    if (b && !l.data.some((d) => d.text === b.text)) {
      let name = b.name;
      for (let n = 2; l.data.some((d) => d.name === name); n++) name = `${b.name}${n}`;
      bridge = { ...b, name };
    }
  }
  if (!plan.links.length && !bridge) return;
  const links = [...l.links, ...plan.links];
  if (bridge) setDataDefs([...l.data, bridge], links);
  else {
    change({ ...l, links });
    full.clear();
    loadSatNames();
    relink();
  }
  const words = plan.links.map((x) => `${x.from}・${x.to}（${x.fromColumn === x.toColumn ? x.fromColumn : `${x.fromColumn} ＝ ${x.toColumn}`}）`);
  if (bridge) words.push(`画像と撮像依頼は「${bridge.name}」でたどる`);
  status(`つなぐ列を自動で追加: ${words.join("、")}（「データ…」で変更）`);
}

/** データとつなぐ列を変える（変えたデータは読み直す。renames: 名前を変えたデータ 前 → 後。そのデータのパネルも付け替える）。 */
export function setDataDefs(data: DataDef[], links: DataLink[], renames: Record<string, string> = {}): void {
  const before = layout.peek().data.map((d) => (renames[d.name] ? { ...d, name: renames[d.name] } : d));
  // 足したデータ（読めたら自動でつなぐ）
  for (const d of data) if (!before.some((b) => b.name === d.name)) fresh.add(d.name);
  for (const [from, to] of Object.entries(renames)) {
    if (from === to) continue;
    // 置き場は前の名前のまま: 落として、新しい名前で読み直す
    if (store.has(from)) store.drop(from);
    setData(from, null);
  }
  const names = new Set(data.map((d) => d.name));
  const panels = layout.peek().panels.map((p) => {
    const to = renames[p.data];
    // 地図に重ねたレイヤーのデータも付け替える
    const layers = p.layers?.some((l) => renames[l.data] && renames[l.data] !== l.data)
      ? { layers: p.layers.map((l) => (renames[l.data] && renames[l.data] !== l.data ? { ...l, data: renames[l.data] } : l)) } : {};
    if (!to || to === p.data) return { ...p, ...layers };
    return { ...p, ...layers, data: to, text: p.build ? buildSql(p.kind, to, p.build) : p.cross ? builtPanel({ ...p, data: to }).text : p.text };
  });
  change({ ...layout.peek(), data, links: links.filter((l) => names.has(l.from) && names.has(l.to)), panels });
  for (const d of before) if (!names.has(d.name)) {
    store.drop(d.name);
    setData(d.name, null);
  }
  selections.value = selections.peek().filter((x) => names.has(x.data));
  const changed = data.filter((d) => {
    const b = before.find((x) => x.name === d.name);
    return !b || b.text !== d.text || b.lang !== d.lang || JSON.stringify(b.calc ?? []) !== JSON.stringify(d.calc ?? []) || dataResults.peek()[d.name]?.state !== "done";
  });
  full.clear();
  for (const d of changed) wholeData.delete(d.name);
  if (changed.length) loadData(changed.map((d) => d.name));
  loadSatNames();
  relink();
}
