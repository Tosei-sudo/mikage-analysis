// 表示の部品「接続の状態」（A21。設計「設定のサービスごとに、つながる・遅い・止まっている・最後の更新。大画面用」）。
// 設定ファイルの表ごとに、レイヤーの情報だけを聞き（query はしない）、答えの速さと editingInfo の最後の更新を見る。
// 聞き方はこのページのいつもの読み方（MIKAGE から開いたときはもらったトークンで直接、できなければ MIKAGE を通す）。
// DOM なし（単体テストが読む）。
import { stampOf } from "../sql/cache";

/** 状態（並びは悪い順）。 */
export type ConnState = "down" | "slow" | "ok" | "wait";
export const CONN_LABEL: Record<ConnState, string> = { down: "止まっている", slow: "遅い", ok: "つながる", wait: "確認中" };
const ORDER: Record<ConnState, number> = { down: 0, slow: 1, ok: 2, wait: 3 };

/** 見え方（view.opts）: 確かめる間隔（秒）と、遅いとみなす速さ（ミリ秒）。 */
export interface ConnOpts {
  every: number;
  slow: number;
}
export const CONN_EVERY = [30, 60, 300, 900] as const;
export const CONN_SLOW = [1000, 3000, 10000] as const;

export function connOpts(v: Record<string, unknown> | undefined): ConnOpts {
  const every = typeof v?.every === "number" && (CONN_EVERY as readonly number[]).includes(v.every) ? v.every : 60;
  const slow = typeof v?.slow === "number" && (CONN_SLOW as readonly number[]).includes(v.slow) ? v.slow : 3000;
  return { every, slow };
}

/** 表 1 つの確かめた結果。 */
export interface ConnCheck {
  /** 答えまでの時間（ms）。答えがなければ null。 */
  ms: number | null;
  /** 最後の更新（ms。レイヤーが言わなければ null）。 */
  edited: number | null;
  /** 止まっている理由（"" は答えた）。 */
  error: string;
  /** 確かめた時刻（ms）。 */
  at: number;
}

export function connState(c: ConnCheck | undefined, slow: number): ConnState {
  if (!c) return "wait";
  if (c.error) return "down";
  return c.ms !== null && c.ms >= slow ? "slow" : "ok";
}

/** 答え（レイヤーの情報）→ 結果。 */
export function checked(info: unknown, ms: number, at: number): ConnCheck {
  return { ms: Math.round(ms), edited: stampOf(info), error: "", at };
}

/** サービス（…/FeatureServer・…/MapServer。なければレイヤーの URL）とサーバー（ホスト）。 */
export function serviceOf(url: string): { service: string; host: string; name: string } {
  const clean = (url || "").replace(/[?#].*$/, "").replace(/\/+$/, "");
  const m = /^(https?:\/\/([^/]+)(?:\/[^?#]*?)?\/rest\/services\/(.+?)\/(FeatureServer|MapServer))(?:\/\d+)?$/i.exec(clean);
  if (m) return { service: m[1], host: m[2], name: m[3] };
  const host = /^https?:\/\/([^/]+)/i.exec(clean)?.[1] ?? "";
  return { service: clean, host, name: clean.replace(/^https?:\/\/[^/]+/i, "") || clean };
}

/** 表（設定ファイルの順） → サービスごとの組（悪い順。組の中も悪い順、同じなら設定ファイルの順）。 */
export function connGroups<T extends { url: string }>(list: T[], checks: Record<string, ConnCheck>, slow: number):
  { service: string; host: string; name: string; state: ConnState; items: { t: T; state: ConnState; check?: ConnCheck }[] }[] {
  const groups = new Map<string, { service: string; host: string; name: string; items: { t: T; state: ConnState; check?: ConnCheck; i: number }[] }>();
  list.forEach((t, i) => {
    const s = serviceOf(t.url);
    const g = groups.get(s.service) ?? { ...s, items: [] };
    const check = checks[t.url];
    g.items.push({ t, state: connState(check, slow), check, i });
    groups.set(s.service, g);
  });
  const worst = (items: { state: ConnState }[]): ConnState => items.reduce<ConnState>((w, x) => (ORDER[x.state] < ORDER[w] ? x.state : w), "wait");
  return [...groups.values()]
    .map((g) => ({ ...g, state: g.items.some((x) => x.state !== "wait") ? worst(g.items.filter((x) => x.state !== "wait")) : "wait" as ConnState,
      items: [...g.items].sort((a, b) => ORDER[a.state] - ORDER[b.state] || a.i - b.i) }))
    .sort((a, b) => ORDER[a.state] - ORDER[b.state]);
}

/** 状態ごとの数（表の数）。 */
export function connCounts(states: ConnState[]): Record<ConnState, number> {
  const out: Record<ConnState, number> = { down: 0, slow: 0, ok: 0, wait: 0 };
  for (const s of states) out[s]++;
  return out;
}

/** 経った時間の言葉（「3 分前」「2 時間前」「5 日前」）。 */
export function agoText(ms: number, now: number): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return "1 分以内";
  if (s < 3600) return `${Math.floor(s / 60)} 分前`;
  if (s < 86400) return `${Math.floor(s / 3600)} 時間前`;
  return `${Math.floor(s / 86400)} 日前`;
}
