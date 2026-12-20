// 個体のいつもと違う動き: 個体ごとの「いつもの場所」（在の記録の位置の中央）と「いつもの確認の間隔」（在の記録の日の間の
// 中央値）から、いつもの場所から外れた最後の確認と、いつもより長く確認のない個体を見つける。DOM なし（単体テストが読む）。
//
// 場所: 最後の在の記録が、いつもの場所（それより前の在の記録の経度・緯度の中央値）から、いつもの範囲（前の記録の 8 割が
//   入る距離）の何倍（ふつう 3 倍）かつ決めた距離より遠い。前の在の記録が 4 件以上のときだけ。
// 確認なし: 最後の在の記録からの日数が、いつもの間隔（在の記録のある日の間の日数の中央値）の何倍かつ決めた日数より長い。
//   在の記録のある日が 4 日以上のときだけ。あとに不在・消失の記録があれば「不在が続く」。
import { type ObsRow, type ObsSpec, bucketStart, byTime, obsColumns, obsRows } from "./obs";
import { type UnusualSpec, newUnusual } from "./obs-more";
import { pointOf } from "./obs-trend";

const DAY = 86_400_000;
/** いつもを決める前の記録（日）の数の下限。 */
export const MIN_HISTORY = 4;

/** 2 点の間の距離（km。球面）。 */
export function distanceKm(a: [number, number], b: [number, number]): number {
  const R = 6371.0088;
  const rad = Math.PI / 180;
  const dLat = (b[1] - a[1]) * rad;
  const dLon = (b[0] - a[0]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** 並びの q の位置の値（0〜1。線形に補う）。 */
export function quantile(values: number[], q: number): number {
  if (!values.length) return NaN;
  const s = [...values].sort((a, b) => a - b);
  const at = (s.length - 1) * q;
  const lo = Math.floor(at);
  const hi = Math.ceil(at);
  return s[lo] + (s[hi] - s[lo]) * (at - lo);
}

/** km の言葉（1 km 未満は m）。 */
export const kmText = (km: number) => (km < 1 ? `${Math.round(km * 1000)} m` : `${km < 10 ? km.toFixed(1) : Math.round(km)} km`);
/** 日数の言葉（1 日未満は時間）。 */
export const daysText = (d: number) => (d < 1 ? `${Math.max(1, Math.round(d * 24))} 時間` : `${d < 10 ? Math.round(d * 10) / 10 : Math.round(d)} 日`);

export type UnusualKind = "場所" | "確認なし";
export interface UnusualHit {
  kind: UnusualKind;
  text: string;
  /** しきい値の何倍か（1 以上）。 */
  ratio: number;
}

export interface Unusual {
  who: string;
  name: string;
  kind: string;
  hits: UnusualHit[];
  /** いちばん大きな ratio。 */
  score: number;
  /** 最後の在の記録（時刻・行）。 */
  lastSeen: { t: number; row: number } | null;
  /** 見た期間の記録の行。 */
  rows: number[];
  /** いつもの場所・いつもの範囲（km）と最後の在の位置。 */
  usual: [number, number] | null;
  spreadKm: number | null;
  latest: [number, number] | null;
}

export interface UnusualResult {
  list: Unusual[];
  /** 見た個体の数（いつもを決められたもの）。 */
  checked: number;
  /** 見た個体のうち記録の少ないもの（いつもを決められない）。 */
  few: number;
}

/**
 * 個体ごとに見る（end: 今として見る時刻。上の欄の期間の終わり、なければ今）。where: 記録の行の位置。
 * いつもと違うものだけ、しきい値の何倍かの大きい順に。
 */
export function unusualOf(list: ObsRow[], where: (i: number) => [number, number] | null, spec: UnusualSpec, end: number): UnusualResult {
  const from = spec.days ? end - spec.days * DAY : -Infinity;
  const byWho = new Map<string, ObsRow[]>();
  for (const o of list) {
    if (o.t === null || o.t > end || o.t < from) continue;
    byWho.set(o.who, [...(byWho.get(o.who) ?? []), o]);
  }
  const out: Unusual[] = [];
  let checked = 0;
  let few = 0;
  for (const [who, recs] of byWho) {
    recs.sort(byTime);
    const seen = recs.filter((o) => o.state === "在");
    const top = recs[recs.length - 1];
    const hits: UnusualHit[] = [];
    let usual: [number, number] | null = null;
    let spreadKm: number | null = null;
    let latest: [number, number] | null = null;
    let enough = false;
    // 場所
    const placed = seen.map((o) => ({ o, p: where(o.i) })).filter((x): x is { o: ObsRow; p: [number, number] } => x.p !== null);
    if (placed.length > MIN_HISTORY) {
      enough = true;
      const last = placed[placed.length - 1];
      const before = placed.slice(0, -1);
      usual = [quantile(before.map((x) => x.p[0]), 0.5), quantile(before.map((x) => x.p[1]), 0.5)];
      spreadKm = quantile(before.map((x) => distanceKm(x.p, usual!)), 0.8);
      latest = last.p;
      const away = distanceKm(last.p, usual);
      const limit = Math.max(spec.km, spreadKm * spec.factor);
      if (away > limit) hits.push({ kind: "場所", text: `いつもの場所から ${kmText(away)}（いつもは ${kmText(spreadKm)} 以内）`, ratio: away / limit });
    } else if (placed.length) {
      latest = placed[placed.length - 1].p;
    }
    // 確認の間隔
    const days = [...new Set(seen.map((o) => Math.round(bucketStart(o.t!, "day") / DAY)))].sort((a, b) => a - b);
    if (days.length >= MIN_HISTORY) {
      enough = true;
      const gaps = days.slice(1).map((d, k) => d - days[k]);
      const usualGap = quantile(gaps, 0.5);
      const lastSeen = seen[seen.length - 1].t!;
      const gap = (end - lastSeen) / DAY;
      const limit = Math.max(spec.gap, usualGap * spec.factor);
      if (gap > limit) {
        const away = recs.some((o) => o.t! > lastSeen && (o.state === "不在" || o.state === "消失"));
        hits.push({ kind: "確認なし", text: `${away ? "不在が続く" : "確認なし"} ${daysText(gap)}（いつもは ${daysText(usualGap)}ごと）`, ratio: gap / limit });
      }
    }
    if (enough) checked++;
    else few++;
    if (!hits.length) continue;
    const ls = seen[seen.length - 1];
    out.push({
      who, name: top.name, kind: top.kind, hits, score: Math.max(...hits.map((h) => h.ratio)),
      lastSeen: ls ? { t: ls.t!, row: ls.i } : null, rows: recs.map((o) => o.i), usual, spreadKm, latest,
    });
  }
  out.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, "ja", { numeric: true }));
  return { list: out, checked, few };
}

/** 円（中心・半径 km）の形（WKT。32 角形）。 */
export function circleWkt(c: [number, number], km: number, n = 32): string {
  const pts: string[] = [];
  const lat = (c[1] * Math.PI) / 180;
  for (let k = 0; k <= n; k++) {
    const a = (2 * Math.PI * (k % n)) / n;
    const dy = (km / 111.32) * Math.sin(a);
    const dx = (km / (111.32 * Math.max(0.01, Math.cos(lat)))) * Math.cos(a);
    pts.push(`${(c[0] + dx).toFixed(6)} ${(c[1] + dy).toFixed(6)}`);
  }
  return `POLYGON ((${pts.join(", ")}))`;
}

/** しきい値で知らせ（いつもと違う点の数）: パネルの答えの観測記録で、いつもと違う個体の数。 */
export function unusualCount(spec: ObsSpec | null | undefined, a: { columns: string[]; rows: unknown[][] }, now: number): number {
  const cols = obsColumns(a.columns, spec ?? {});
  if (!cols.present && !cols.unseen) return 0;
  const si = cols.shape ? a.columns.indexOf(cols.shape) : -1;
  const where = (i: number) => (si >= 0 ? pointOf(a.rows[i]?.[si]) : null);
  return unusualOf(obsRows(a.columns, a.rows, cols), where, spec?.unusual ?? newUnusual(), now).list.length;
}
