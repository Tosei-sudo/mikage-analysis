// ダッシュボードの「承認してから公開」の決まり（DOM なし。単体テストが読む）。保存は確認用（TBL_DASHBOARD の別の行。ID は公開中の
// DB- を DR- にしたもの）に入り、申請した人以外の「編集できる」人が承認すると公開中に写る。書くのも決まりを守らせるのも
// MIKAGE（core/dashboard_review.py）で、ここは公開中との違い・自動の点検・ボタンの出し方だけ。
import type { DashItem, Panel } from "./model";
import { PLACE, type Version, NO_CHANGES, bodyWords, describeChanges, even, nameOf, same } from "./revisions";
import { canSave } from "./sharing";

/** 公開の仕方（"" は保存したらすぐ反映）。 */
export type Publishing = "" | "review";
export const PUBLISH_MODES: [Publishing, string][] = [["", "保存したらすぐ反映"], ["review", "承認してから公開"]];

/** 確認用の申請（asked: 申請中、returned: 差し戻し。note は申請のメモか差し戻しの理由）。 */
export interface Asked {
  state: "asked" | "returned";
  by: string;
  at: number | null;
  note: string;
  returnedBy: string;
  returnedAt: number | null;
}
/** 公開を申請中か（公開中の項目の、確認用のあらまし）。 */
export const isAsked = (it: { draft?: Draft }): boolean => it.draft?.asked?.state === "asked";
/** 公開中の項目に付く、確認用のあらまし（編集できる人だけに来る）。 */
export interface Draft {
  id: string;
  revision: number;
  updated: number | null;
  updatedBy: string;
  asked: Asked | null;
}

const fold = (v: string): string => v.trim().toUpperCase();

/** 確認用の ID（MIKAGE の core/dashboard_review.py の draft_id と同じ）。 */
export const draftIdOf = (id: string): string => (id.startsWith("DB-") ? `DR-${id.slice(3)}` : "");
/** 公開中の ID（確認用でもそのダッシュボードのもの。お気に入り・最近・共有はこちらで）。 */
export const homeId = (it: { id: string; draftOf?: string }): string => it.draftOf || it.id;
/** 保存が確認用に入るもの（公開中のほう）。 */
export const viaDraft = (it: { publishing?: Publishing; draftOf?: string }): boolean => it.publishing === "review" && !it.draftOf;

/** まだ確認用のないダッシュボードを、確認用として編集し始める形（最初の保存で MIKAGE が行を足す）。 */
export function newDraft(it: DashItem): DashItem {
  const { draft: _none, ...rest } = it;
  return { ...rest, id: draftIdOf(it.id), draftOf: it.id, published: it.revision, revision: 0, asked: null };
}
/** その逆（まだ保存していない確認用の編集をやめたとき）。 */
export function backToPublished(it: DashItem): DashItem {
  const { draftOf, published, asked: _none, ...rest } = it;
  return { ...rest, id: draftOf ?? it.id, revision: published ?? it.revision };
}

/** 確認用に対して、この人ができること。 */
export interface Can {
  /** 公開を申請する（申請中でない）。 */
  ask: boolean;
  /** 申請を取り消す。 */
  unask: boolean;
  /** 承認して公開・差し戻し（申請した人以外）。 */
  approve: boolean;
  /** 承認なしで公開（作成者のみ）。 */
  alone: boolean;
}
export function canOf(it: DashItem, user: string): Can {
  const may = Boolean(it.draftOf) && it.revision > 0 && canSave(it);
  const asked = it.asked?.state === "asked";
  const own = asked && fold(it.asked!.by) === fold(user);
  return { ask: may && !asked, unask: may && asked, approve: may && asked && !own, alone: may && it.role === "owner" };
}

// ---- 公開中との違い ------------------------------------------------------------------------------------

export type Mark = "added" | "changed" | "removed" | "moved";
export const MARK_LABEL: Record<Mark, string> = { added: "追加", changed: "変更", removed: "削除", moved: "移動" };
export interface ChangeRow {
  mark: Mark;
  text: string;
  /** 押すと見せるパネル（確認用にあるもの）。 */
  panel?: string;
}

/** 公開中（before）と確認用（after）の違い。パネルごとに 1 行、ほかの設定は変更履歴と同じ文。 */
export function changeRows(before: Version, after: Version): ChangeRow[] {
  const a = even(before.layout).panels;
  const b = even(after.layout).panels;
  const was = new Map(a.map((p) => [p.id, p]));
  const now = new Set(b.map((p) => p.id));
  const rows: ChangeRow[] = [];
  const moved: Panel[] = [];
  for (const p of b) {
    const old = was.get(p.id);
    if (!old) rows.push({ mark: "added", text: nameOf(p), panel: p.id });
    else {
      const words = bodyWords(old, p);
      if (words) rows.push({ mark: "changed", text: `${nameOf(p)}の${words}`, panel: p.id });
      else if ([...PLACE].some((k) => !same(old[k as keyof Panel], p[k as keyof Panel]))) moved.push(p);
    }
  }
  for (const p of a) if (!now.has(p.id)) rows.push({ mark: "removed", text: nameOf(p) });
  if (moved.length) rows.push({ mark: "moved", text: `${moved.length === 1 ? nameOf(moved[0]) : `パネル ${moved.length} 枚`}の位置・大きさ`, ...(moved.length === 1 ? { panel: moved[0].id } : {}) });
  const all = new Set([...was.keys(), ...now]);
  const rest = describeChanges(before, after, { skip: all, still: all });
  return [...rows, ...rest.filter((x) => x !== NO_CHANGES).map((text): ChangeRow => ({ mark: "changed", text }))];
}

/** パネルの印（追加・変更だけ。位置だけ変わったものには付けない）。 */
export const panelMarks = (rows: ChangeRow[]): Map<string, "added" | "changed"> =>
  new Map(rows.flatMap((r) => (r.panel && (r.mark === "added" || r.mark === "changed") ? [[r.panel, r.mark] as const] : [])));

// ---- 自動の点検 ----------------------------------------------------------------------------------------

export interface Check {
  ok: boolean;
  text: string;
  panel?: string;
}
/** パネルの今の答え（state/core.ts の PanelResult のうち、点検に使うもの）。 */
export interface Answered {
  state: "running" | "done" | "error" | "many";
  error?: string;
  scriptError?: string;
  answer?: { rows: unknown[] };
}

/** 自動の点検: すべてのデータ・パネルを読めたか・データがあるか・式に誤りがないか（読んでいる間は null）。文字・条件など、問いのないパネルは見ない。 */
export function checksOf(panels: Panel[], results: Record<string, Answered | undefined>, data: Record<string, Omit<Answered, "answer"> | undefined> = {}): Check[] | null {
  const sources = Object.entries(data).flatMap(([name, r]) => (r ? [{ name, r }] : []));
  if (sources.some(({ r }) => r.state === "running")) return null;
  const lost = sources.flatMap(({ name, r }): Check[] => (r.state === "error" ? [{ ok: false, text: `データ「${name}」を読めない: ${r.error || "理由不明"}` }]
    : r.state === "many" ? [{ ok: false, text: `データ「${name}」は読み込みが多く、まだ読んでいない` }] : []));
  const seen = panels.flatMap((p) => (results[p.id] ? [{ p, r: results[p.id]! }] : []));
  if (seen.some(({ r }) => r.state === "running")) return null;
  const bad = lost.length ? lost : seen.flatMap(({ p, r }): Check[] => (r.state === "error" ? [{ ok: false, text: `${nameOf(p)}を読めない: ${r.error || "理由不明"}`, panel: p.id }]
    : r.state === "many" ? [{ ok: false, text: `${nameOf(p)}は読み込みが多く、まだ読んでいない`, panel: p.id }] : []));
  const empty = seen.flatMap(({ p, r }): Check[] => (r.state === "done" && r.answer && !r.answer.rows.length ? [{ ok: false, text: `${nameOf(p)}にデータなし`, panel: p.id }] : []));
  const script = seen.flatMap(({ p, r }): Check[] => (r.scriptError ? [{ ok: false, text: `${nameOf(p)}の式に誤り: ${r.scriptError}`, panel: p.id }] : []));
  if (!seen.length) return [{ ok: true, text: "データを読むパネルなし" }];
  return [
    ...(bad.length ? bad : [{ ok: true, text: `${seen.length} 枚のパネルをすべて読み込み` }]),
    ...(empty.length ? empty : bad.length ? [] : [{ ok: true, text: "すべてのパネルにデータあり" }]),
    ...script,
  ];
}

// ---- 新しい版の知らせ ----------------------------------------------------------------------------------

/** 見ている画面に、新しい版があるか（gone は、確認用が公開されたか削除された）。 */
export function newerThan(it: DashItem, told: { revision?: number; gone?: boolean }): "" | "newer" | "gone" {
  if (told.gone || (it.draftOf && it.revision > 0 && told.revision === 0)) return "gone";
  return (told.revision ?? 0) > it.revision ? "newer" : "";
}
