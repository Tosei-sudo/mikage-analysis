// 地図の描き方「画像のクイックルック」（B9）のサムネイル: 画像のカードと同じく、MIKAGE の新着画像の窓口で読む
// （MIKAGE に画像を渡し（marks）、サムネイル mikage/feed/thumb?key=… を MIKAGE がサインインのまま読む）。MIKAGE から開いたときだけ。
// 読んだサムネイルはページのメモリにだけ置き、閉じれば消える。
import { effect } from "@preact/signals-react";
import { returned } from "../core/link";
import { mikage } from "../core/mikage";
import * as api from "../feed/api";
import { defaultConditions } from "../feed/model";
import type { LayerData } from "../map/build";
import type { Thumb } from "../map/quicklook";
import type { LayerSpec } from "../map/spec";
import { status } from "../core/esri";
import { quoteName } from "../sql/text";
import { type CardRow, cardColumns, cardRows, catalogLabel, catalogOfText, imageData } from "./image-cards";
import { catalogSources, catalogTables, useData } from "./mikage-views";
import { panelId } from "./model";
import * as st from "./state";

/** 一度にサムネイルを読む画像の数の上限（答えの先頭から）。 */
export const QL_MAX = 300;
/** MIKAGE に一度に渡す画像の数。 */
const MARK_BATCH = 200;

/** 覚えておくサムネイルの数（いま出しているもののほか。新しい画像が入るたびに増えるので、古いものから忘れる）。 */
const THUMBS_KEEP = 1_000;

/** カードの鍵 → サムネイル（使った順）。 */
const thumbs = new Map<string, Thumb>();
/** カードの鍵 → 読み終えたら描き直す地図。 */
const waiting = new Map<string, Set<() => void>>();
/** MIKAGE に渡した画像（カードの鍵）。 */
const given = new Set<string>();
/** カタログ（MIKAGE の名前）→ サムネイルがあるか（読んでいる間は Promise）。 */
const catalogs = new Map<string, boolean | Promise<boolean>>();

// MIKAGE につなぎ直したら、読めなかったサムネイルは次に描くときにもう一度
effect(() => {
  if (!returned.value) return;
  for (const [key, t] of thumbs) if (t === "none") thumbs.delete(key);
  for (const [label, has] of catalogs) if (has === false) catalogs.delete(label);
});

function hasThumbs(label: string): boolean | Promise<boolean> {
  const had = catalogs.get(label);
  if (had !== undefined) return had;
  const ask = (catalog: string) => api.feedPlan({ ...defaultConditions(catalog), acquired: { kind: "none" } }).then((p) => p.catalogs.find((c) => c.label === label)?.thumb);
  const job = ask(label).catch(() => undefined).then((v) => (v === undefined ? ask("").catch(() => undefined) : v)).then((v) => {
    catalogs.set(label, Boolean(v));
    return Boolean(v);
  });
  catalogs.set(label, job);
  return job;
}

function done(key: string, t: Thumb): void {
  thumbs.set(key, t);
  for (const f of waiting.get(key) ?? []) f();
  waiting.delete(key);
}

function loadImage(key: string): void {
  thumbs.set(key, "loading");
  const img = new Image();
  img.decoding = "async";
  img.onload = () => done(key, img);
  img.onerror = () => done(key, "none");
  img.src = api.thumbUrl(key);
}

async function fetchThumbs(cards: CardRow[]): Promise<void> {
  const fresh = cards.filter((c) => !given.has(c.key));
  for (let i = 0; i < fresh.length; i += MARK_BATCH) {
    const part = fresh.slice(i, i + MARK_BATCH);
    for (const c of part) given.add(c.key);
    try {
      await api.feedMarks(part.map((c) => c.found));
    } catch {
      for (const c of part) {
        given.delete(c.key);
        done(c.key, "none");
      }
    }
  }
  for (const c of cards) {
    if (thumbs.get(c.key) !== "loading" || !given.has(c.key)) continue;
    const ok = await hasThumbs(c.catalog);
    if (!ok) done(c.key, "none");
    else loadImage(c.key);
  }
}

/** 使った順の最後に回し、多すぎれば古いものから忘れる（読んでいる途中のものは残す。また要れば読み直す）。 */
function touch(keys: string[]): void {
  for (const key of keys) {
    const t = thumbs.get(key);
    if (t === undefined) continue;
    thumbs.delete(key);
    thumbs.set(key, t);
  }
  for (const [key, t] of thumbs) {
    if (thumbs.size <= Math.max(THUMBS_KEEP, keys.length)) break;
    if (t !== "loading") thumbs.delete(key);
  }
}

/** クイックルックの層の元: 行 → サムネイル（null は MIKAGE なし・画像でない行）と、凡例の下に出す言葉。 */
export interface QuickSource {
  thumb(row: number): Thumb;
  note: string;
}

/**
 * 層の答え（画像カタログを読む問い）→ 行ごとのサムネイル。まだ読んでいないものは読み始め、読めたら redraw。
 * 画像カタログは問いの表（なければ 1 つ目）。オブジェクト ID（OBJECTID）の列が要る（画像のカードと同じ）。
 */
export function quicklookSource(data: LayerData, redraw: () => void): QuickSource {
  if (!mikage.on) return { thumb: () => null, note: "クイックルックは MIKAGE から開いたときのみ使用可能（サムネイルは MIKAGE が取得）" };
  const table = catalogOfText(data.text, catalogTables());
  if (!table) return { thumb: () => null, note: "設定ファイルに画像カタログ（imageCatalogs）なし" };
  const cards = cardRows(data.columns, data.rows, cardColumns(table), catalogLabel(table, catalogSources()), table.url);
  if (!cards.length) return { thumb: () => null, note: data.rows.length ? "画像のオブジェクト ID（OBJECTID）の列なし（問いに OBJECTID を含める）" : "" };
  const shown = cards.slice(0, QL_MAX);
  const byRow = new Map(shown.map((c) => [c.row, c.key]));
  const fresh = shown.filter((c) => !thumbs.has(c.key));
  for (const c of shown) {
    const t = thumbs.get(c.key);
    if (t === undefined || t === "loading") waiting.set(c.key, new Set([...(waiting.get(c.key) ?? []), redraw]));
  }
  for (const c of fresh) thumbs.set(c.key, "loading");
  touch(shown.map((c) => c.key));
  // この地図で出したもの（ほかの地図のために忘れても、出したままにする）
  const mine = new Map<string, Thumb>();
  if (fresh.length) void fetchThumbs(fresh);
  return {
    thumb: (row) => {
      const key = byRow.get(row);
      if (!key) return null;
      const t = thumbs.get(key) ?? mine.get(key) ?? "loading";
      if (t !== "loading") mine.set(key, t);
      return t;
    },
    note: cards.length > QL_MAX ? `サムネイルは先頭の ${QL_MAX} 枚まで（他は範囲のみ）` : "",
  };
}

/**
 * 「画像のクイックルック」を足す: 画像カタログを読むデータ（なければデータ「画像」を足す）の画像を、地図のパネルにサムネイルで並べる。
 * ほかのパネルの選択は強調（選んだ画像を太い縁に）。
 */
export function addQuicklook(): void {
  const tables = catalogTables();
  if (!tables.length) {
    status("設定ファイルに画像カタログ（imageCatalogs）なし", "bad");
    return;
  }
  const l = st.layout.peek();
  const plain = new Set(tables.map((t) => `SELECT * FROM ${t.name}`.toLowerCase()));
  const had = l.data.find((d) => plain.has(d.text.trim().replace(/\s+/g, " ").toLowerCase()));
  const table = had ? catalogOfText(had.text, tables)! : tables[0];
  const { name, data } = had ? { name: had.name, data: l.data } : useData(imageData(table));
  if (data.length !== l.data.length) st.setDataDefs(data, l.links);
  const spec: LayerSpec = {
    name: "クイックルック", draw: "quicklook", place: { kind: "wkt", col: "SHAPE" }, place2: null, time: cardColumns(table).acquired, group: "", color: "",
    colorMode: "category", size: "", weight: "", radius: 16, cell: 1, cellShape: "hex", agg: "count", cluster: false, opacity: 1, visible: true,
  };
  st.putPanel({
    id: panelId(st.layout.peek().panels.map((p) => p.id)), kind: "map", title: "画像のクイックルック", x: 0, y: 0, w: 8, h: 8, lang: "sql",
    text: `SELECT * FROM ${quoteName(name)} ORDER BY ${quoteName(cardColumns(table).acquired)} DESC LIMIT ${QL_MAX}`, chart: null, map: [spec], number: null,
    body: "", script: "", pick: null, data: name, link: "highlight", build: null, mapOpts: { popup: true, legend: false, follow: true },
    note: "画像カタログのサムネイルを画像の範囲の四隅に合わせて表示（MIKAGE から開いたときのみ使用可能。サムネイルは MIKAGE が取得）",
  });
  status("「画像のクイックルック」を追加（パネルの編集で変更）");
}
