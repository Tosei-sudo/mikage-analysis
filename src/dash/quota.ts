// 入力の部品「年間撮像上限」（チームの配分）の決まり: 答えの形・帯の割合・ドラッグで移せるか・移した後・配分の設定の確かめ
// （DOM なし。単体テストが読む）。決めるのは MIKAGE（mikage/input/quota/move・set。core/request/quota.py の plan_move・plan_set）。
// ここの決まりは、ドラッグ中の見せ方と、送る前に言えること（同じ言葉）のため。
import { partsOf } from "../core/zone";

/** 配分 1 つ（チームの配分か未配分。team "" は未配分）。 */
export interface QuotaPool {
  team: string;
  /** 画面の言葉（「第1班の配分」「未配分」）。 */
  word: string;
  share: number;
  used: number;
  pending: number;
  remaining: number;
}

/** チームの行（チームの表の並び。配分のないチームは、どの配分から使うか）。 */
export interface QuotaTeam {
  team: string;
  depth: number;
  /** 配分（なしは null: pool の配分から使う）。 */
  share: number | null;
  /** そのチーム自身の撮像済み・見込み（下のチームは含まない）。 */
  ownUsed: number;
  ownPending: number;
  /** 使う配分のチーム（"" は未配分）。 */
  pool: string;
  /** 配分のあるチーム: その配分の使用（配分のない下のチームの分も）と残り。 */
  used?: number;
  pending?: number;
  remaining?: number;
}

/** 年間撮像上限 1 つ（センサー・モード）。 */
export interface QuotaRow {
  sensor: string;
  mode: string;
  label: string;
  /** 上限（null は上限なし: 数えるだけ）。 */
  limit: number | null;
  period: string;
  first: string;
  last: string;
  /** 当初の消費枚数（MIKAGE より前に使った分）。 */
  initial: number;
  used: number;
  pending: number;
  uncounted: number;
  /** 当初 + 撮像済み。 */
  consumed: number;
  remaining: number | null;
  pace: number | null;
  ahead: boolean;
  paceText: string;
  note: string;
  shots: number;
  /** チームの配分があるか。 */
  shared: boolean;
  teams: QuotaTeam[];
  pools: QuotaPool[];
  noTeam?: { used: number; pending: number };
  editable?: boolean;
}

export interface QuotaLogRow {
  at: number | null;
  actor: string;
  action: string;
  text: string;
  sensor: string;
  mode: string;
  from: string;
  to: string;
  scenes: number | null;
  reason: string;
}

/** 一覧（POST list の答え）。 */
export interface QuotaList {
  store: string;
  year: number;
  /** 数えた日（今日の年の差し替え: YYYY-MM-DD）。 */
  day: string;
  sensors: string[];
  quotas: QuotaRow[];
  teams: { name: string; depth: number; active: boolean }[];
  /** チームの配分の表があるか。 */
  shares: boolean;
  editable: boolean;
  log: QuotaLogRow[];
  problems: string[];
}

export const UNSHARED = "未配分";

/** 年の言葉（-1 去年・0 今年・1 来年。day の月日の時点）。 */
export function yearWord(offset: number, day = ""): string {
  const word = offset < 0 ? "昨年" : offset > 0 ? "来年" : "今年";
  const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(day);
  return m ? `${word}（${Number(m[1])}/${Number(m[2])} 時点）` : word;
}

/** 帯の割合（%: 撮像済み・見込み。合わせて 100 まで。全体 0 以下は 0）。 */
export function barOf(used: number, pending: number, whole: number | null): { used: number; pending: number; over: boolean } {
  if (!whole || whole <= 0) return { used: 0, pending: 0, over: used + pending > 0 };
  const u = Math.min(100, Math.max(0, (used / whole) * 100));
  const p = Math.min(100 - u, Math.max(0, (pending / whole) * 100));
  return { used: u, pending: p, over: used + pending > whole };
}

/** ペースの言葉（118%）。 */
export const paceWord = (pace: number | null): string => (pace === null ? "" : `${Math.round(pace * 100)}%`);

const key = (t: string) => t.trim().toLowerCase();
export const sameTeam = (a: string, b: string) => key(a) === key(b);
export const teamWord = (t: string) => t || UNSHARED;

/** 配分（チーム。"" は未配分。配分のないチームは null）。 */
export function poolOf(q: QuotaRow, team: string): QuotaPool | null {
  return q.pools.find((p) => sameTeam(p.team, team)) ?? null;
}

/** ドラッグを始められるか（配分があり、残りが 1 以上）。 */
export function movableFrom(q: QuotaRow, team: string): boolean {
  const p = poolOf(q, team);
  return Boolean(q.limit !== null && p && p.remaining > 0);
}

/** 落とすと何になるか（MIKAGE の plan_move の決まりと同じ言葉で断る）。 */
export function dropWord(q: QuotaRow, from: string, to: string): { ok: boolean; word: string } {
  if (sameTeam(from, to)) return { ok: false, word: "移動先は別のチームを指定" };
  const src = poolOf(q, from);
  if (!src) return { ok: false, word: `「${from}」に配分なし` };
  if (src.remaining <= 0) return { ok: false, word: `「${teamWord(from)}」に残りなし` };
  const dst = poolOf(q, to);
  return { ok: true, word: dst ? `${teamWord(to)}へ移動` : `${to}に配分を作成` };
}

/** 移す枚数の確かめ（"" は言うことなし）。 */
export function scenesProblem(q: QuotaRow, from: string, to: string, scenes: string): string {
  const d = dropWord(q, from, to);
  if (!d.ok) return d.word;
  const n = Number(scenes.trim());
  if (!/^\d+$/.test(scenes.trim()) || !Number.isInteger(n) || n < 1) return "移動する枚数は 1 以上の整数";
  const src = poolOf(q, from)!;
  if (n > src.remaining) return `移動できるのは「${teamWord(from)}」の残り ${src.remaining} 枚まで`;
  return "";
}

/** 移した後の残り（移す元・移す先）。 */
export function afterMove(q: QuotaRow, from: string, to: string, n: number): { from: number; to: number; toBefore: number } {
  const src = poolOf(q, from);
  const dst = poolOf(q, to);
  const toBefore = dst ? dst.remaining : 0;
  return { from: (src?.remaining ?? 0) - n, to: toBefore + n, toBefore };
}

/** 移す枚数の初めの値（残りの 10 枚まで）。 */
export const firstScenes = (q: QuotaRow, from: string): number => Math.max(1, Math.min(10, poolOf(q, from)?.remaining ?? 1));

/** 配分の設定の欄（チームの行の並び: チーム → 今の配分の文字）。 */
export function shareDraft(q: QuotaRow): Record<string, string> {
  return Object.fromEntries(q.teams.map((t) => [t.team, t.share === null ? "" : String(t.share)]));
}

/** 配分できる枚数（上限 − 当初の消費枚数）。 */
export const capacityOf = (q: QuotaRow): number => Math.max(0, (q.limit ?? 0) - q.initial);

/** 配分の設定の確かめ: 送るもの（変わったチームだけ。空は配分をなくす = null）・合計・言うこと。 */
export function shareChanges(q: QuotaRow, draft: Record<string, string>): { changes: Record<string, number | null>; total: number; problem: string } {
  const changes: Record<string, number | null> = {};
  let total = 0;
  let problem = "";
  for (const t of q.teams) {
    const v = (draft[t.team] ?? "").trim();
    if (v === "") {
      if (t.share !== null) changes[t.team] = null;
      continue;
    }
    const n = Number(v);
    if (!/^\d+$/.test(v) || !Number.isInteger(n) || n < 0) {
      problem ||= `「${t.team}」の配分は 0 以上の整数（空でなし）`;
      continue;
    }
    total += n;
    if (n !== t.share) changes[t.team] = n;
  }
  const cap = capacityOf(q);
  if (!problem && total > cap) problem = `配分の合計 ${total} 枚が配分できる ${cap} 枚（上限 ${q.limit} 枚${q.initial ? `・当初 ${q.initial} 枚` : ""}）を超える`;
  return { changes, total, problem };
}

/** 記録の日時（12/18 15:02。年が違えば 2025/12/18 15:02。選んだ時刻で）。 */
export function logTime(ms: number | null, now = Date.now()): string {
  if (ms === null || !Number.isFinite(ms)) return "";
  const d = partsOf(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  const year = d.year !== partsOf(now).year ? `${d.year}/` : "";
  return `${year}${d.month}/${pad(d.day)} ${pad(d.hour)}:${pad(d.minute)}`;
}
