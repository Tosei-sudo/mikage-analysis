// 入力の部品「撮像計画ファイル出力」の決まり: 採用・見送りの枠・ドロップで MIKAGE に頼むこと・カードの言葉（DOM なし。単体テストが読む）。
// 計算・採否・順番・書き出しは MIKAGE（mikage/input/plan_files/…。QGIS_SKYWATCH の core/dash_inputs/plan_files.py が
// 「撮像計画ファイル出力」のドックと同じ core/request/day_files で）。ここはドラッグ中の見せ方と、離したときの頼み（op）だけ。

/** 部品の様子（MIKAGE の state）。 */
export interface PlanState {
  canWrite?: boolean;
  stores?: string[];
  systems?: { system: string; label: string; folder: boolean }[];
  today?: string;
  tomorrow?: string;
  /** Web ツール「日次の計算」（MIKAGE の設定ファイルの dailyService。なければ null）。 */
  daily?: unknown;
}

/** 候補 1 枚（ドックの表の 1 行と同じ中身）。 */
export interface PlanCard {
  key: string;
  id: string;
  name: string;
  /** 1 日の何回目か（「2 回目」。1 回だけなら ""）。 */
  times: string;
  group: string;
  category: string;
  priority: string;
  out: number | null;
  outText: string;
  /** 採用・見送り。 */
  result: string;
  reason: string;
  merged: string;
  notes: string[];
  warnings: string[];
  system: string;
  systemId: string;
  satellite: string;
  time: number | null;
  scenes: number | null;
  member: boolean;
  together: number;
  cloud: number | null;
  weather: boolean;
  boost: { offer: number; reason: string; taken: boolean } | null;
  /** 手の採否（採用・見送り。"" は計算のまま）。 */
  manual: string;
  /** ほかのシステムで書き出し済み（動かせない）。 */
  pinned: string;
  part: number;
  parts: number;
  sub: boolean;
  carried: boolean;
}

/** 最適化（MIKAGE の core/request/optimize.py）の様子。 */
export interface PlanImprove {
  /** ボタンの言葉: 最適化・最適化済み・最適化し直す。"" は最適化できる依頼がない。 */
  stage: string;
  /** 計算の案との差の 1 行（最適化する前は ""）と、その依頼の名前（吹き出し）。 */
  text: string;
  names: string;
  /** 見つけた案（手の変更を送り直すときに添える。そのまま返すだけで、中は見ない）。 */
  kept: Record<string, unknown> | null;
}

/** 最適化が済んだときのボタンの言葉（押せない）。 */
export const IMPROVED = "最適化済み";

/** 手の変更（/plan_files/change の本体から session を除いたもの）。 */
export type PlanChange = Record<string, unknown>;

/** 手の変更を覚えておく形: 最適化は見つけた案つきに（送り直すたびに探し直させない。MIKAGE の day_view.remembered と同じ）。 */
export function remembered(body: PlanChange, view: PlanView): PlanChange {
  const kept = view.improve?.kept;
  return body.op === "optimize" && !body.plan && kept ? { ...body, plan: kept } : body;
}

/** 計算のあとのボタンの段階（最適化できる案が出ていて、動かせるときだけ。"" は「計算」）。 */
export const stageOf = (view: PlanView | null, canMove: boolean): string => (canMove && view?.improve?.stage) || "";

/** 最適化した案か。 */
export const isImproved = (view: PlanView | null): boolean => Boolean(view?.improve?.kept);

/** 計算の結果（MIKAGE の run・change の答え）。 */
export interface PlanView {
  day: string;
  store: string;
  target: string;
  text: string;
  counts: { all: number; taken: number };
  rooms: { system: string; label: string; text: string }[];
  quota: string[];
  low: boolean;
  cards: PlanCard[];
  shown: number;
  total: number;
  folders: string[];
  /** 最適化の様子（前の MIKAGE にはない）。 */
  improve?: PlanImprove;
  /** 計画の印（候補の採否・順・システム…から。書き出しを頼むときに添える）。 */
  stamp?: string;
  /** どこで計算したか（MIKAGE の答え。server: Web ツール、here: その PC。why: Web ツールで計算できなかったわけ）。 */
  computed?: { on: string; why: string };
  /** 書き出しを頼んだとき: ページの見た計画と MIKAGE が計算し直した計画が同じか。 */
  same?: boolean;
  /** 書き出しを頼んだとき: 計算のあとでデータが変わり、当てられずに飛ばした手の変更（わけ）。 */
  skipped?: string[];
}

/** 書き出しの確認（MIKAGE の prepare の答え）。 */
export interface Prepared {
  ok: boolean;
  text?: string;
  token?: string;
  lines?: string[];
  earlier?: number;
  earlierLine?: string;
  label?: string;
  files?: number;
}

/** 書き出しの結果（MIKAGE の write の答え）。 */
export interface Written {
  ok: boolean;
  text: string;
  paths: string[];
  folders: string[];
}

export const TAKEN = "採用";
export const HELD = "見送り";

/** 枠。 */
export type PlanLane = "taken" | "held";
export const PLAN_LANE_WORDS: Record<PlanLane, string> = { taken: "採用", held: "見送り" };

export const laneOf = (c: PlanCard): PlanLane => (c.result === TAKEN ? "taken" : "held");

/** 動かせる（ほかのシステムで書き出し済みは動かせない）。 */
export const movable = (c: PlanCard): boolean => !c.pinned;

/** 枠ごとのカード（MIKAGE の詰めた順のまま。team はそのチームの依頼だけ）。 */
export function lanes(cards: PlanCard[], team = ""): Record<PlanLane, PlanCard[]> {
  const out: Record<PlanLane, PlanCard[]> = { taken: [], held: [] };
  for (const c of cards) if (!team || c.group === team) out[laneOf(c)].push(c);
  return out;
}

/** カードのチーム（並びは出てきた順。チームなしは除く）。 */
export const teamsOf = (cards: PlanCard[]): string[] => [...new Set(cards.map((c) => c.group).filter(Boolean))];

/** ドロップで MIKAGE に頼むこと（change の body から session を除いたもの）。null は何もしない。 */
export interface PlanDrop {
  op: "take" | "hold" | "move";
  keys: string[];
  before?: string;
  last?: boolean;
  /** ドラッグ中の言葉（「ここに入れる（3 番目）」・「見送りへ」）。 */
  word: string;
}

/**
 * `card` を `to` の枠の、`before`（その枠で前に入れるカードの key。null は最後）へ落としたときの頼み。
 * 採用の中で動かす → move（同じ場所なら何もしない）。見送り → 採用 → take（その場所へ。最後なら last）。→ 見送り → hold。
 * `taken`: 今の採用の枠のカード（言葉の「n 番目」のため。絞り込み中なら見えているもの）。
 * `improved`: 最適化した案（並び順を使わない: 採用の中では動かせず、採用へは場所なし）。
 */
export function dropOf(card: PlanCard, to: PlanLane, before: string | null, taken: PlanCard[], improved = false): PlanDrop | null {
  if (!movable(card)) return null;
  const from = laneOf(card);
  if (to === "held") {
    if (from === "held") return null;
    return { op: "hold", keys: [card.key], word: "見送りへ（手動で見送り）" };
  }
  if (improved) return from === "taken" ? null : { op: "take", keys: [card.key], word: "採用（枠を超えても採用）" };
  const list = taken.filter((c) => c.key !== card.key);
  const at = before === null ? list.length : list.findIndex((c) => c.key === before);
  const place = (at < 0 ? list.length : at) + 1;
  if (from === "taken") {
    const now = taken.findIndex((c) => c.key === card.key);
    const next = taken[now + 1]?.key ?? null;
    if (before === card.key || before === next || (before === null && now === taken.length - 1)) return null;
    return before === null ? { op: "move", keys: [card.key], word: `ここに配置（${place} 番目）` } : { op: "move", keys: [card.key], before, word: `ここに配置（${place} 番目）` };
  }
  const word = `採用（${place} 番目。枠を超えても採用）`;
  return before === null ? { op: "take", keys: [card.key], last: true, word } : { op: "take", keys: [card.key], before, word };
}

/** 見送りの理由の短い言葉（カードの札。「枠超過」・「雲量」・「年間上限」・「手動で見送り」…）。 */
export function reasonTag(c: PlanCard): string {
  if (c.manual === HELD || c.reason.startsWith("手動で見送り")) return "手動で見送り";
  // 最適化した案の「・重なる依頼: 〇〇」は札に入れない（吹き出しと 2 行目に出る）
  const r = c.reason.split("・重なる依頼")[0].trim();
  if (!r) return "";
  const head = r.split(/[（(:：。、]/)[0].trim();
  return head.length > 10 ? `${head.slice(0, 10)}…` : head;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** 撮像の時刻（日本時間の HH:MM。ms）。 */
export function clockText(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return "";
  const d = new Date(ms + 9 * 3600_000);
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

/** カードの 2 行目（採用: 衛星 時刻・優先度・枚数・雲量。見送り: 理由・優先度）。 */
export function cardLine(c: PlanCard): string {
  const prio = c.outText || c.priority;
  const cloud = c.weather && c.cloud !== null ? `雲量 ${c.cloud}%` : "";
  if (c.result === TAKEN) {
    const sat = [c.satellite, clockText(c.time)].filter(Boolean).join(" ");
    const scenes = c.member ? "同乗" : c.scenes !== null ? `${c.scenes} 枚` : "";
    const boost = c.boost?.taken && c.boost.offer ? `← ${c.boost.reason}` : "";
    return [sat, [prio, boost].filter(Boolean).join(""), scenes, cloud].filter(Boolean).join("・");
  }
  return [c.reason, prio, cloud && !c.reason.includes("雲量") ? cloud : ""].filter(Boolean).join("・");
}

/**
 * 日付が変わったあとの対象日（ページは何日も開いたまま）: 計算していなければ、前の「明日」のまま・もう過ぎた日は新しい明日に。
 * 計算した計画が出ている間と、手で選んだ先の日はそのまま。
 */
export function dayAfter(day: string, was: string, today: string, tomorrow: string, planned: boolean): string {
  return !planned && (day === was || (Boolean(today) && day < today)) ? tomorrow : day;
}

/** 対象日の選択肢（今日から 7 日）: [YYYY-MM-DD, 画面の言葉]。選択肢にない今の対象日（過ぎた日の計画が出ている）は頭に足す。 */
export function dayChoices(today: string, tomorrow: string, n = 7, day = ""): [string, string][] {
  const base = Date.parse(`${today}T00:00:00Z`);
  if (!Number.isFinite(base)) return tomorrow ? [[tomorrow, `${tomorrow}（明日）`]] : [];
  const out: [string, string][] = [];
  for (let i = 0; i < n; i++) {
    const d = new Date(base + i * 86400_000).toISOString().slice(0, 10);
    out.push([d, i === 0 ? `${d}（今日）` : d === tomorrow ? `${d}（明日）` : d]);
  }
  if (day && !out.some(([d]) => d === day)) out.unshift([day, day]);
  return out;
}
