// 表示の部品「上限シミュレーション」（A6）と「撮れそうにない依頼」（B3）の、画面に出す前の形（DOM なし。単体テストが読む）。
// 計算は MIKAGE の日次の計算を移した src/request（simulate・daily）。言い方・列は MIKAGE の「上限シミュレーション」の画面
// （ui/limit_sim_dialog.py）と同じ。見るだけで、台帳には書かない。
import { CATEGORIES } from "../request/rows";
import { type ImagingRequest, priorityText } from "../request/model";
import { type Day, addDays, jstDay } from "../request/py";
import { type Simulation, type SystemChange, MOST_DAYS, SUMMARY, changeOf, deadlineText } from "../request/simulate";
import { TAKEN } from "../request/daily";
import type { ExportSystem } from "../request/systems";

export { MOST_DAYS };
/** 日数の既定（MIKAGE の画面と同じ）。 */
export const DEFAULT_DAYS = 14;

/** 画面の説明（MIKAGE と同じ）。 */
export const HINT = "日ごとの上限や使用するシステムを変更した場合に、今後何件が枠超過・次のシステムへ回送・期限切れになるかを試算。採用した依頼は撮像できたものとして計算。最適化なしの見込み";

/** システムの表の 1 行（入力のまま。上限は空欄で制限なし）。 */
export interface SystemRow {
  system: string;
  label: string;
  use: boolean;
  count: string;
  scenes: string;
  /** 区分 → 枠（定点・臨時）。 */
  quota: Record<string, string>;
}

export const SYSTEM_COLUMNS = ["使用", "システム", "件数上限", "枚数上限", ...CATEGORIES.map((c) => `${c}枠`)];
export const DAY_COLUMNS = ["日", "候補", "採用", "まとめ", "枠超過", "年間上限", "使用時間", "障害", "回送", "雲量", "該当なし", "機会なし", "繰り上げ",
  "持ち越し", "欠測", "期限切れ", "使用"];
export const EXPIRED_COLUMNS = ["期限", "依頼", "区分", "優先度", "最終日の理由"];

const asText = (n: number | null | undefined) => (n === null || n === undefined ? "" : String(n));

/** 設定の値のシステムの表。 */
export function systemRows(systems: readonly ExportSystem[]): SystemRow[] {
  return systems.map((s) => {
    const ch = changeOf(s);
    return {
      system: s.system, label: s.label, use: true, count: asText(ch.count), scenes: asText(ch.scenes),
      quota: Object.fromEntries(CATEGORIES.map((c) => [c, asText(ch.quota[c])])),
    };
  });
}

/** 入れた上限: 0 以上の整数（小数は切り捨て。全角の数字も）、空欄や数でないものは上限なし（null）。 */
export function limitOf(text: string): number | null {
  const t = text.trim().replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
  if (!t) return null;
  const n = Number(t);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.trunc(n));
}

/** 表が試すもの（システム名 → SystemChange）。 */
export function changesOf(rows: readonly SystemRow[]): Map<string, SystemChange> {
  const out = new Map<string, SystemChange>();
  for (const r of rows) {
    const quota: Record<string, number | null> = {};
    for (const c of CATEGORIES) {
      const n = limitOf(r.quota[c] ?? "");
      if (n !== null) quota[c] = n;
    }
    out.set(r.system, { enabled: r.use, count: limitOf(r.count), scenes: limitOf(r.scenes), quota });
  }
  return out;
}

/** 表が設定の値と違うか。 */
export function rowsChanged(rows: readonly SystemRow[], systems: readonly ExportSystem[]): boolean {
  return JSON.stringify([...changesOf(rows).entries()]) !== JSON.stringify([...changesOf(systemRows(systems)).entries()]);
}

/** 合計の 1 行: 項目・設定の値・試算・差（差がなければ ""）・悪くなったか。 */
export interface SummaryRow {
  label: string;
  base: number;
  trial: number;
  diff: string;
  worse: boolean | null;
}

export function summaryRows(base: Simulation, trial: Simulation): SummaryRow[] {
  return SUMMARY.map(([label, get]) => {
    const b = get(base), t = get(trial);
    const diff = t === b ? "" : `${t - b > 0 ? "+" : ""}${t - b}`;
    return { label, base: b, trial: t, diff, worse: t === b ? null : label === "採用" ? t < b : t > b };
  });
}

/** 日ごとの 1 行（DAY_COLUMNS の順）と、期限切れがあるか。 */
export function dayRows(sim: Simulation, labels: ReadonlyMap<string, string>): { cells: (string | number)[]; expired: number }[] {
  const limits = new Map(sim.systems.map((s) => [s.system, s]));
  return sim.days.map((d) => {
    const used: string[] = [];
    for (const [name, [n, scenes]] of d.used) {
      const s = limits.get(name);
      const count = s && s.limit.count !== undefined ? `${n}/${s.limit.count}` : String(n);
      const sc = s && s.limit.scenes !== undefined ? `${scenes}/${s.limit.scenes}` : String(scenes);
      used.push(`${labels.get(name) ?? name} ${count} 件・${sc} 枚`);
    }
    return {
      cells: [d.day, d.candidates, d.taken, d.merged, d.over, d.quota, d.useTime, d.outage, d.spilled, d.cloud, d.noSystem, d.noPass, d.raised,
        d.carried, d.lost, d.expired.length, used.join("　")],
      expired: d.expired.length,
    };
  });
}

/** 期限切れの 1 行。 */
export interface ExpiredRow {
  id: string;
  cells: string[];
}

export function expiredRows(sim: Simulation): ExpiredRow[] {
  return sim.expired.map((e) => {
    const r = e.request;
    return { id: r.id, cells: [deadlineText(r), r.name || r.id, r.category, priorityText(r.priority), e.reason] };
  });
}

/** 明日（日本時間）。 */
export const tomorrow = (now: number = Date.now()): Day => addDays(jstDay(now), 1);

/** 状態の行（MIKAGE と同じ言い方）。 */
export function doneText(start: Day, days: number, requests: number, systems: number, notes: readonly string[]): string {
  let text = `${start} から ${days} 日・依頼 ${requests} 件で試算（台帳への書き込みなし）`;
  if (!systems) text += "（出力するシステムなし。管理者に連絡: requestExports）";
  return [text, ...notes].join("。");
}

// ---- 撮れそうにない依頼（B3） ------------------------------------------------------------------

/** 依頼の見込み。 */
export type Outlook = "期限切れ" | "未定" | "採用";

/** 依頼ごとの見込みの 1 行。 */
export interface RequestOutlook {
  request: ImagingRequest;
  /** 期限（日本時間の日）。 */
  deadline: Day;
  /** 期限までの日数（今日 0）。 */
  left: number;
  outlook: Outlook;
  /** 採用の日（最初）。 */
  taken: Day | null;
  /** 見送りの日数と、いちばん多い理由。 */
  held: number;
  reason: string;
}

/**
 * 依頼ごとに、シミュレーションの日で採用されたか・期限切れか（期間内1回で、期限が試算の最初の日 from 以後のもの）。
 * 期限までの日数は today（日本時間の今日）から。
 */
export function outlooks(sim: Simulation, requests: readonly ImagingRequest[], from: Day, today: Day = from): RequestOutlook[] {
  const expired = new Map(sim.expired.map((e) => [e.request.id, e]));
  const last = sim.days.length ? sim.days[sim.days.length - 1].day : from;
  const out: RequestOutlook[] = [];
  for (const r of requests) {
    if (r.status !== "有効" || r.achieve !== "期間内1回" || !Number.isFinite(r.end)) continue;
    const deadline = jstDay(r.end);
    if (deadline < from) continue;
    let taken: Day | null = null;
    const reasons = new Map<string, number>();
    let held = 0;
    for (const d of sim.days) {
      for (const c of d.cands) {
        if (c.request.id !== r.id) continue;
        if (c.result === TAKEN) taken ??= d.day;
        else {
          held++;
          const why = c.reason || "見送り";
          reasons.set(why, (reasons.get(why) ?? 0) + 1);
        }
      }
    }
    const e = expired.get(r.id);
    const reason = e?.reason || [...reasons.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || "";
    // 範囲の一部・回数の一部だけ採用になり、残りが期限切れになる依頼は、期限切れ（上限シミュレーションの「期限切れ」と同じ数に）
    const outlook: Outlook = e ? "期限切れ" : taken ? "採用" : deadline <= last ? "期限切れ" : "未定";
    out.push({ request: r, deadline, left: Math.round((Date.parse(deadline) - Date.parse(today)) / 86_400_000), outlook, taken, held, reason });
  }
  const rank = (o: RequestOutlook) => (o.outlook === "期限切れ" ? 0 : o.outlook === "未定" ? 1 : 2);
  return out.sort((a, b) => rank(a) - rank(b) || a.deadline.localeCompare(b.deadline) || a.request.priority - b.request.priority);
}

/** 撮れそうにない依頼の説明。 */
export const HARD_HINT = "期間内1回の依頼ごとに、期限までに採用される見込みを表示（設定の上限で期限まで試算。枠・年間上限・使用時間・雲量・障害を考慮）。期限切れになる依頼を先頭に表示。押すと選択（内容は「撮像依頼の詳細」に表示）";

/** 期間内1回の有効な依頼の、いちばん遅い期限までの日数（start から。1〜MOST_DAYS）。 */
export function horizonFor(requests: readonly ImagingRequest[], start: Day): number {
  let last = start;
  for (const r of requests) {
    if (r.status !== "有効" || r.achieve !== "期間内1回" || !Number.isFinite(r.end)) continue;
    const d = jstDay(r.end);
    if (d > last) last = d;
  }
  const n = Math.round((Date.parse(last) - Date.parse(start)) / 86_400_000) + 1;
  return Math.max(1, Math.min(MOST_DAYS, n));
}

/** 見込みの理由の言い方。 */
export function outlookText(o: RequestOutlook): string {
  if (o.outlook === "期限切れ") return `${o.taken ? `${o.taken} に一部のみ採用。残りの` : ""}最終日の理由: ${o.reason || "見送り"}${o.held > 1 ? `（見送り ${o.held} 日）` : ""}`;
  if (o.outlook === "未定") return `${MOST_DAYS} 日の試算の範囲では採用なし（期限はその後）${o.reason ? `。最も多い見送りの理由: ${o.reason}` : ""}`;
  return "";
}
