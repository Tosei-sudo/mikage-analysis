// 最近読んだ Esri の答え（MIKAGE の mikage/core/analysis_cache.py と同じ決まり）。
// 同じ表への同じ問い合わせは、決めた分数（既定 5 分、0 で使わない）の間はメモリから答える。
// - レイヤーの情報の editingInfo.dataLastEditDate（なければ lastEditDate）が変われば読み直す
// - 「最新にする」ですべて忘れる。このページの中だけ（ブラウザに残さない）。行は全部で MAX_ROWS まで（古いものから捨てる）
// - もう使えない答え（決めた分数を過ぎた・表が変わる前のもの）は、次に聞く・残すときに捨てる。日付で変わる条件（直近 90 日など）は
//   毎日別の問い合わせになるので、捨てないと、開いたままのページに前の日の答えが溜まり続ける
// - 属性を全部持つ答えは、それより少ない列の問い合わせにも使う。形状つきの答えは形状なしにも
// - トークンはキーの一部（ハッシュ。別のサインインは読み直す）

export const DEFAULT_MINUTES = 5;
export const MAX_ROWS = 300_000;
export const MAX_ENTRIES = 200;

interface Entry {
  key: string;
  kind: string;
  url: string;
  /** 持っている属性（小文字）。null は全部。 */
  fields: Set<string> | null;
  geometry: boolean;
  stamp: number | null;
  at: number;
  features?: unknown[];
  count?: number;
}

let entries: Entry[] = [];
const forgotten = new Map<string, number>();
let cleared = 0;

/** 時計（秒）。テストで差し替える。 */
export const clock = { now: (): number => performance.now() / 1000 };

const trimUrl = (url: string) => (url || "").replace(/\/+$/, "");

/** トークンの短いハッシュ（キーに使う。トークンそのものは持たない）。 */
export function tokenHash(token: string | null | undefined): string {
  let h = 0x811c9dc5;
  for (const ch of token || "") {
    h ^= ch.codePointAt(0)!;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16);
}

const keyOf = (kind: string, url: string, where: string, token: string) =>
  JSON.stringify([kind, trimUrl(url), (where || "").split(/\s+/).filter(Boolean).join(" "), tokenHash(token)]);

/** 問い合わせの前に聞く印（答えを keep するときに since に渡す。その間に忘れた答えは残さない）。 */
export function mark(url: string): [number, number] {
  return [cleared, forgotten.get(trimUrl(url)) ?? 0];
}

function sinceKept(url: string, since?: [number, number]): boolean {
  return !since || (since[0] === cleared && since[1] === (forgotten.get(trimUrl(url)) ?? 0));
}

/** レイヤーのデータが最後に変わった時刻（ms）。言わないレイヤーは null。 */
export function stampOf(info: unknown): number | null {
  const editing = info && typeof info === "object" ? (info as Record<string, unknown>).editingInfo : null;
  if (!editing || typeof editing !== "object") return null;
  for (const name of ["dataLastEditDate", "lastEditDate"]) {
    const v = (editing as Record<string, unknown>)[name];
    if (typeof v === "number" && Number.isFinite(v)) return v;
  }
  return null;
}

const fresh = (e: Entry, stamp: number | null, minutes: number, now: number) => now - e.at < minutes * 60 && e.stamp === stamp;
const subset = (a: Set<string>, b: Set<string>) => [...a].every((x) => b.has(x));

/** もう使えない答えを捨てる: 分数を過ぎたもの（どの表も）と、この表の、更新日時が違うもの。 */
function sweep(url: string, stamp: number | null, minutes: number, now: number): void {
  const u = trimUrl(url);
  entries = entries.filter((e) => now - e.at < minutes * 60 && (e.url !== u || e.stamp === stamp));
}

/** 前の答えの地物（fields を持ち、要れば形状も）と、その古さ（秒）。なければ null。 */
export function features(url: string, where: string, token: string, fields: Set<string> | null, geometry: boolean, stamp: number | null,
  minutes: number, now = clock.now()): [unknown[], number] | null {
  if (minutes <= 0) return null;
  // 読み直す前に捨てる（前の答えと新しい答えを、いっしょに持たない）
  sweep(url, stamp, minutes, now);
  const key = keyOf("query", url, where, token);
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (e.key === key && e.features && fresh(e, stamp, minutes, now) && (e.fields === null || (fields !== null && subset(fields, e.fields)))
      && (e.geometry || !geometry)) {
      entries.push(entries.splice(i, 1)[0]);
      return [e.features, now - e.at];
    }
  }
  return null;
}

export function keepFeatures(url: string, where: string, token: string, fields: Set<string> | null, geometry: boolean, stamp: number | null,
  found: unknown[], minutes: number, now = clock.now(), since?: [number, number]): void {
  if (minutes <= 0 || found.length > MAX_ROWS || !sinceKept(url, since)) return;
  const key = keyOf("query", url, where, token);
  sweep(url, stamp, minutes, now);
  const same = (a: Set<string> | null, b: Set<string> | null) => (a === null || b === null ? a === b : a.size === b.size && subset(a, b));
  entries = entries.filter((e) => !(e.key === key && same(e.fields, fields) && e.geometry === geometry));
  entries.push({ key, kind: "query", url: trimUrl(url), fields, geometry, stamp, at: now, features: found });
  trim();
}

/** 前の答えの件数。なければ null。 */
export function count(url: string, where: string, token: string, stamp: number | null, minutes: number, now = clock.now()): number | null {
  if (minutes <= 0) return null;
  const key = keyOf("count", url, where, token);
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (e.key === key && fresh(e, stamp, minutes, now)) return e.count ?? null;
  }
  return null;
}

export function keepCount(url: string, where: string, token: string, stamp: number | null, n: number, minutes: number,
  now = clock.now(), since?: [number, number]): void {
  if (minutes <= 0 || !sinceKept(url, since)) return;
  const key = keyOf("count", url, where, token);
  sweep(url, stamp, minutes, now);
  entries = entries.filter((e) => e.key !== key);
  entries.push({ key, kind: "count", url: trimUrl(url), fields: null, geometry: false, stamp, at: now, count: n });
  trim();
}

/** 持っている答えの数と行の数（テスト・計測）。 */
export const held = (): { entries: number; rows: number } => ({ entries: entries.length, rows: entries.reduce((s, e) => s + (e.features?.length ?? 0), 0) });

/** 表のいちばん新しい答えの古さ（秒）。なければ null。 */
export function age(url: string, stamp: number | null, minutes: number, now = clock.now()): number | null {
  if (minutes <= 0) return null;
  const u = trimUrl(url);
  const ages = entries.filter((e) => e.kind === "query" && e.url === u && fresh(e, stamp, minutes, now)).map((e) => now - e.at);
  return ages.length ? Math.min(...ages) : null;
}

/** この列の違う値がこれより多い表では、残りの違う値は数えない（ID などの列）。 */
const MANY_VALUES = 5000;
/** 持っている答えの、この列の文字の値（多い順に most まで。入力の候補に）と、その値のあった行について say が言うこと（機密区分の文）。 */
export function valuesIn(url: string, field: string, say: (get: (column: string) => unknown) => string, most = 200): { values: string[]; said: Set<string> } {
  const counts = new Map<string, number>();
  const said = new Set<string>();
  for (const e of entries) {
    if (e.url !== trimUrl(url)) continue;
    for (const f of (e.features ?? []) as { attributes?: Record<string, unknown> }[]) {
      const v = f.attributes?.[field];
      if (typeof v !== "string" || !v || v.length > 60) continue;
      const n = counts.get(v);
      if (n === undefined && counts.size >= MANY_VALUES) continue;
      counts.set(v, (n ?? 0) + 1);
      said.add(say((c) => f.attributes?.[c]));
    }
  }
  return { values: [...counts].sort((a, b) => b[1] - a[1]).slice(0, most).map(([v]) => v), said };
}

export function forget(url: string): void {
  const u = trimUrl(url);
  entries = entries.filter((e) => e.url !== u);
  forgotten.set(u, (forgotten.get(u) ?? 0) + 1);
}

/** 「最新にする」: すべて忘れる。 */
export function clear(): void {
  entries = [];
  cleared += 1;
}

function trim(): void {
  const rows = (e: Entry) => (e.features ? e.features.length : 1);
  let total = entries.reduce((s, e) => s + rows(e), 0);
  while (entries.length && (total > MAX_ROWS || entries.length > MAX_ENTRIES)) total -= rows(entries.shift()!);
}
