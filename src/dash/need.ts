// データ（連動の元）に要る日の範囲: 上の欄の期間と、それを使うパネルから。画像カタログを読むデータと、日時の列を決めたデータは、
// この範囲だけサーバーから読む（sql/narrow.ts）。期間を広げて読んだ範囲に入らなくなったときだけ読み直す（せばめたとき・選択では読み直さない）。DOM なし。
import { dayText } from "../core/zone";
import { type DayRange, RECENT_DAYS, type Want, merged } from "../sql/narrow";
import { referenced } from "../sql/text";
import { addDays, compareRange } from "./compare";
import { factorOpts, spansOf } from "./factors";
import { spanOf } from "./forecast";
import type { DataLink } from "./link";
import { COMPARED, type Layout, OBS_KINDS, type Panel, withLayers } from "./model";
import { periodRange } from "./period";

/** 期間で絞らないパネル（目標・見通しは期間の始めから、カレンダーは見ている月、観測記録の部品は期間の前の記録も見る）。 */
export const ignoresPeriod = (p: Panel) => p.kind === "goal" || p.kind === "calendar" || OBS_KINDS.has(p.kind);

/** パネルの答えに関わるデータ（元のデータ・SQL に書いたデータと、つないだ先。「連動しない」ならつないだ先は除く）。 */
export function reach(p: Panel, names: string[], links: DataLink[]): Set<string> {
  const out = new Set([p.data, ...referenced(p.text, names)].filter((n) => names.includes(n)));
  if (p.link === "none") return out;
  for (let grew = true; grew;) {
    grew = false;
    for (const l of links) {
      if (out.has(l.from) === out.has(l.to)) continue;
      out.add(l.from).add(l.to);
      grew = true;
    }
  }
  return out;
}

/**
 * データ name に要る範囲。period: 今の期間、picks: 条件のパネルで選んだ日付の範囲、more: ほかに見ている範囲（増減の要因の
 * 窓で比べる期間）、whole: 「すべて読む」。
 * 今日を含む範囲は終わりなしに（日をまたいでも読み直さないように）。
 */
export function wantOf(name: string, l: Pick<Layout, "panels" | "data" | "links" | "timebar">, period: string, opt: { picks?: DayRange[]; more?: DayRange[]; whole?: boolean; now?: number } = {}): Want {
  const now = opt.now ?? Date.now();
  const today = dayText(now);
  const low = addDays(today, 1 - RECENT_DAYS);
  const data = l.data.find((d) => d.name === name);
  const time = data?.time ?? "";
  const names = l.data.map((d) => d.name);
  const users = withLayers(l.panels).filter((p) => p.data && reach(p, names, l.links).has(name));
  const open = ([lo, hi]: DayRange): DayRange => [lo, hi && hi < today ? hi : ""];

  // 増減の要因のパネルは、今の期間と比べる期間
  const factors = users.flatMap((p): DayRange[] => {
    const o = p.view?.part === "factors" && p.data === name ? factorOpts(p.view.opts ?? {}) : null;
    const spans = o && !o.time ? spansOf(o, period, now) : null;
    return spans ? [spans.now, spans.before] : [];
  });
  const more = [...factors, ...(opt.more ?? [])].map(open);

  const range = periodRange(period, now);
  const inside: DayRange[] = [];
  if (range[0] || range[1]) {
    inside.push(open(range), ...more);
    for (const p of users) {
      const back = p.compare && COMPARED.has(p.kind) ? compareRange(range, p.compare) : null;
      if (back) inside.push(open(back));
    }
  }
  const ranges = merged(inside);
  const bounded = ranges.length > 0 && !ranges.some(([lo, hi]) => !lo && !hi);
  // 時刻の帯は、データの日時の範囲をこまにし、「前の記録からの間隔」は期間の前の記録との差を計算する（期間の外の行も要る）
  const outside = Boolean(l.timebar) || Boolean(data?.calc?.some((c) => c.kind === "gap")) || users.some(ignoresPeriod);
  const exact = bounded && time !== "-" && !outside ? ranges : null;

  const goals = users.flatMap((p): DayRange[] => {
    if (p.kind !== "goal" || !p.goal) return [];
    const [from] = spanOf(p.goal.span, now);
    const [was, end] = spanOf(p.goal.span, now, 1);
    return [[dayText(from), ""], ...(p.goal.method === "season" ? [[dayText(was), dayText(end - 1)] as DayRange] : [])];
  });
  // 始まりを決めていない日付の条件（「〜まで」だけ）は、ここでは広げない（全件になるため）
  const recent = merged([[low, ""], ...(bounded ? ranges : []), ...more, ...goals, ...(opt.picks ?? []).filter(([lo]) => lo).map(open)]);
  return { time, exact, recent, low, whole: opt.whole ?? false };
}

/** パネルの問い（データから作らないもの）・試しの実行: 画像カタログに条件がなければ直近だけ。 */
export function directWant(whole = false, now: number = Date.now()): Want {
  const low = addDays(dayText(now), 1 - RECENT_DAYS);
  return { time: "-", exact: null, recent: [[low, ""]], low, whole };
}
