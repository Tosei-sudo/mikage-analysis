// 2 時期の変化: 同じ地域（ほかの条件で絞る）の 2 つの期間の観測記録を比べ、個体（モノ）ごとに増えた・消えた・動いた・変わらない・
// 確認なしに分ける。DOM なし（単体テストが読む）。
//
// 増えた: 前の期間に在の記録がなく、後の期間にある。消えた: 前にあり、後は不在・消失の記録だけ（見て、いなかった）。
// 確認なし: 前にあり、後の期間に記録がない（不可だけのときも）。動いた・変わらない: 両方にあり、最後の在の位置が決めた距離より
// 離れているか。位置はそれぞれの期間の最後の在の記録。
import { msAt, partsOf } from "../core/zone";
import { type ObsRow, bucketStart, byTime } from "./obs";
import type { ChangeBack } from "./obs-more";
import { distanceKm } from "./obs-unusual";

const DAY = 86_400_000;

export type ChangeKind = "増えた" | "消えた" | "動いた" | "確認なし" | "変わらない";
export const CHANGE_KINDS: ChangeKind[] = ["増えた", "消えた", "動いた", "確認なし", "変わらない"];
/** 色（増えた 緑・消えた 赤・動いた 橙・確認なし 薄い灰・変わらない 灰）。 */
export const CHANGE_COLORS: Record<ChangeKind, string> = { 増えた: "#16a34a", 消えた: "#dc2626", 動いた: "#f59e0b", 確認なし: "#d4d4d8", 変わらない: "#71717a" };

/** 期間（[始め, 終わり]。ミリ秒、終わりを含む）。 */
export type Span = [number, number];

const dayStart = (d: string): number | null => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  return m ? msAt(Number(m[1]), Number(m[2]), Number(m[3])) : null;
};
const shiftDays = (t: number, days: number) => {
  const p = partsOf(t);
  return msAt(p.year, p.month, p.day + days, p.hour, p.minute, p.second);
};

/**
 * 後の期間と前の期間。span 0 は上の欄の期間（range。なければ 7 日）、ほかは今日までの span 日。前の期間は back で
 * （直前の同じ長さ・4 週前・1 年前）。
 */
export function periodsOf(span: number, back: ChangeBack, range: [string, string] | undefined, now: number): { a: Span; b: Span } {
  let b: Span;
  const lo = span === 0 && range?.[0] ? dayStart(range[0]) : null;
  const hi = span === 0 && range?.[1] ? dayStart(range[1]) : null;
  if (lo !== null || hi !== null) {
    const end = hi !== null ? shiftDays(hi, 1) - 1 : shiftDays(bucketStart(now, "day"), 1) - 1;
    b = [lo ?? shiftDays(end + 1, -7), end];
  } else {
    const end = shiftDays(bucketStart(now, "day"), 1) - 1;
    b = [shiftDays(end + 1, -(span || 7)), end];
  }
  const days = Math.max(1, Math.round((b[1] + 1 - b[0]) / DAY));
  let a: Span;
  if (back === "year") {
    const p0 = partsOf(b[0]);
    const p1 = partsOf(b[1] + 1);
    a = [msAt(p0.year - 1, p0.month, p0.day), msAt(p1.year - 1, p1.month, p1.day) - 1];
  } else {
    const shift = back === "4w" ? 28 : days;
    a = [shiftDays(b[0], -shift), shiftDays(b[1] + 1, -shift) - 1];
  }
  return { a, b };
}

export interface Seen {
  t: number;
  row: number;
  at: [number, number] | null;
}
export interface ChangeItem {
  who: string;
  name: string;
  kind: string;
  what: ChangeKind;
  /** 前・後の期間の最後の在の記録（ないときは null）。 */
  a: Seen | null;
  b: Seen | null;
  /** 動いた距離（km。両方に位置があるとき）。 */
  km: number | null;
  /** 2 つの期間の記録の行。 */
  rows: number[];
}

export interface Changes {
  items: ChangeItem[];
  counts: Record<ChangeKind, number>;
}

/** 2 つの期間を比べる（どちらにも在の記録がない個体は出さない）。 */
export function changesOf(list: ObsRow[], where: (i: number) => [number, number] | null, spans: { a: Span; b: Span }, km: number): Changes {
  const inSpan = (t: number | null, s: Span) => t !== null && t >= s[0] && t <= s[1];
  const byWho = new Map<string, { a: ObsRow[]; b: ObsRow[] }>();
  for (const o of list) {
    const inA = inSpan(o.t, spans.a);
    const inB = inSpan(o.t, spans.b);
    if (!inA && !inB) continue;
    const x = byWho.get(o.who) ?? { a: [], b: [] };
    (inB ? x.b : x.a).push(o);
    byWho.set(o.who, x);
  }
  const counts = Object.fromEntries(CHANGE_KINDS.map((k) => [k, 0])) as Record<ChangeKind, number>;
  const items: ChangeItem[] = [];
  const lastSeen = (rs: ObsRow[]): Seen | null => {
    const seen = rs.filter((o) => o.state === "在").sort(byTime);
    const o = seen[seen.length - 1];
    return o ? { t: o.t!, row: o.i, at: where(o.i) } : null;
  };
  for (const [who, { a, b }] of byWho) {
    const sa = lastSeen(a);
    const sb = lastSeen(b);
    if (!sa && !sb) continue;
    let what: ChangeKind;
    let dist: number | null = null;
    if (sa && sb) {
      dist = sa.at && sb.at ? distanceKm(sa.at, sb.at) : null;
      what = dist !== null && dist > km ? "動いた" : "変わらない";
    } else if (sb) {
      what = "増えた";
    } else {
      what = b.some((o) => o.state === "不在" || o.state === "消失") ? "消えた" : "確認なし";
    }
    counts[what]++;
    const all = [...a, ...b].sort(byTime);
    const top = all[all.length - 1];
    items.push({ who, name: top.name, kind: top.kind, what, a: sa, b: sb, km: dist, rows: all.map((o) => o.i) });
  }
  const order = new Map(CHANGE_KINDS.map((k, i) => [k, i]));
  items.sort((x, y) => order.get(x.what)! - order.get(y.what)! || (y.km ?? 0) - (x.km ?? 0) || x.name.localeCompare(y.name, "ja", { numeric: true }));
  return { items, counts };
}
