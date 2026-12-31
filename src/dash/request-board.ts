// 入力の部品「撮像依頼の有効・無効」（まとめ役のボード）の決まり: 枠・動かせる先・断る理由・絞り込み（DOM なし。単体テストが読む）。
// 決めるのは MIKAGE（mikage/input/request_board/move。承認制の settle）。ここの決まりは、ドラッグ中の見せ方（離すと何になるか・
// 置けない理由）と、理由を聞くかどうかのため。MIKAGE の core/dash_inputs/request_board.py の MOVES・REFUSALS と同じ。

/** 枠（MIKAGE の名前）。 */
export type Lane = "draft" | "returned" | "active" | "off";
export const LANE_WORDS: Record<Lane, string> = { draft: "申請中", returned: "差し戻し", active: "有効", off: "無効" };

/** カード 1 枚（MIKAGE の board の答え）。 */
export interface BoardCard {
  store: string;
  id: string;
  name: string;
  group: string;
  status: string;
  period: string;
  priority: string;
  requester: string;
  /** 申請の中身（新規・承認後の変更: …・出し直し: …）。 */
  asked: string;
  state: string;
  updated: number | null;
  overlaps?: number;
  lane: Lane;
  end: number | null;
  approvedBy: string;
  approvedAt: number | null;
  /** 差し戻し・停止: 誰が・いつ・理由。 */
  by?: string;
  at?: number | null;
  reason?: string;
}

/** 却下（直近の一覧。見るだけ）。 */
export interface RejectedRow {
  store: string;
  id: string;
  name: string;
  group: string;
  requester: string;
  reason: string;
  by: string;
  at: number | null;
}

export interface Board {
  allowed: boolean;
  groups: string[];
  teams: { name: string; under: string[] }[];
  lanes: Record<Lane, BoardCard[]>;
  more: Record<Lane, boolean>;
  rejected: RejectedRow[];
  rejectedDays: number;
  notes: string[];
}

/** 動かし方（決定・理由が要るか・離すと何になるか）。 */
export interface Move {
  action: string;
  reason: boolean;
}

/** (今の状態, 落とす枠) → 動かし方。 */
const MOVES: Record<string, Partial<Record<Lane, Move>>> = {
  申請中: { active: { action: "承認", reason: false }, returned: { action: "差し戻し", reason: true }, off: { action: "却下", reason: true } },
  有効: { off: { action: "停止", reason: false } },
  停止: { active: { action: "再開", reason: false } },
};

/** 置けない理由（今の状態, 落とす枠）。 */
const REFUSALS: Record<string, string> = {
  "有効>draft": "承認済みは申請中への変更不可（停止する場合は無効へ）",
  "有効>returned": "承認済みは差し戻し不可（停止する場合は無効へ）",
  "停止>draft": "停止中は申請中への変更不可（再開は有効へ）",
  "停止>returned": "停止中は差し戻し不可（再開は有効へ）",
};

/** カードの今の枠（状態から）。 */
export function laneOf(status: string): Lane | null {
  return status === "申請中" ? "draft" : status === "差し戻し" ? "returned" : status === "有効" ? "active" : status === "停止" ? "off" : null;
}

/** 動かせるカードか（差し戻し中・却下済みは動かさない）。 */
export const movable = (status: string): boolean => Boolean(MOVES[status]);

/** 1 枚を枠へ: 動かし方か、置けない理由（同じ枠は null: 何もしない）。 */
export function moveOf(status: string, to: Lane): Move | { refused: string } | null {
  if (laneOf(status) === to) return null;
  const m = MOVES[status]?.[to];
  if (m) return m;
  return { refused: REFUSALS[`${status}>${to}`] ?? (status === "却下" ? "却下済みは変更不可" : status === "差し戻し" ? "差し戻し中（申請者の再申請待ち）" : `${status}から${LANE_WORDS[to]}への変更は不可`) };
}

/** 何枚かを枠へ: 動かすもの・置けないもの（理由つき）・理由を聞くか・離すと何になるかの言葉。 */
export function dropOf(cards: BoardCard[], to: Lane): { moving: BoardCard[]; refused: { card: BoardCard; why: string }[]; reason: string; word: string } {
  const moving: BoardCard[] = [];
  const refused: { card: BoardCard; why: string }[] = [];
  const actions: string[] = [];
  let reason = "";
  for (const c of cards) {
    const m = moveOf(c.status, to);
    if (m === null) continue;
    if ("refused" in m) {
      refused.push({ card: c, why: m.refused });
      continue;
    }
    moving.push(c);
    if (!actions.includes(m.action)) actions.push(m.action);
    if (m.reason && !reason) reason = m.action;
  }
  const word = moving.length ? `離すと${actions.join("・")}${moving.length > 1 ? `（${moving.length} 件）` : ""}` : refused.length ? refused[0].why : "";
  return { moving, refused, reason, word };
}

/** 絞り込み（チームとその下・ほかのパネルの選択の ID・言葉（名前・依頼者・チーム））。 */
export interface CardFilter {
  under: string[] | null;
  scope: Set<string> | null;
  find: string;
}

const fold = (s: string) => s.normalize("NFKC").toLowerCase().trim();

export function cardShown(c: { id: string; name: string; group: string; requester: string }, f: CardFilter): boolean {
  if (f.under && !f.under.some((g) => fold(g) === fold(c.group))) return false;
  if (f.scope && !f.scope.has(c.id)) return false;
  const q = fold(f.find);
  return !q || [c.name, c.requester, c.group, c.id].some((x) => fold(x || "").includes(q));
}

/** 日付（ms）を「12/17」の言葉に（日本時間。なしは ""）。 */
export function dayText(ms: number | null | undefined, year = false): string {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return "";
  const d = new Date(ms + 9 * 3600000);
  const md = `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
  return year ? `${d.getUTCFullYear()}/${md}` : md;
}
