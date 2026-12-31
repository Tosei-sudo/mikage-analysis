// プロジェクトの設定の下書き（DOM・窓口なし）: 直した項目だけを送る形と、状態のリストの確かめ。
import type { Option, Project } from "../api";

export type ProjectSet = Partial<Pick<Project, "name" | "description" | "color" | "managers" | "createAll" | "createTeams" | "workAll" | "workTeams" | "viewMode" | "maxLevel" | "archived" | "order">>;
export interface Draft {
  set: ProjectSet;
  /** 残す選択肢（状態・種類・部品。並びの順）。null は変えていない。 */
  options: Option[] | null;
  /** 消す状態 → 移す先の状態。 */
  moves: Record<string, string>;
}
export const NOTHING: Draft = { set: {}, options: null, moves: {} };

/** 変えた項目を入れる（元と同じになったら外す）。 */
export function withSet(d: Draft, p: Project, part: ProjectSet): Draft {
  const set = { ...d.set, ...part };
  for (const k of Object.keys(set) as (keyof ProjectSet)[]) if (JSON.stringify(set[k]) === JSON.stringify(p[k])) delete set[k];
  return { ...d, set };
}
const plain = (list: Option[]) => JSON.stringify(list.map((o) => [o.id, o.type, o.name, o.color, o.stateClass ?? "", o.limit ?? null, o.pauses ?? false]));
/** 選択肢の全体（元と同じになったら変えていないことに）。 */
export const withOptions = (d: Draft, now: Option[], next: Option[]): Draft => ({ ...d, options: plain(next) === plain(now) && !Object.keys(d.moves).length ? null : next });
export const isDirty = (d: Draft): boolean => Boolean(Object.keys(d.set).length || d.options);

/** 並べ替え（from を to の前へ。to が "" なら最後）。 */
export function moveBefore(list: Option[], from: string, to: string): Option[] {
  const one = list.find((o) => o.id === from);
  if (!one || from === to) return list;
  const rest = list.filter((o) => o.id !== from);
  const at = to ? rest.findIndex((o) => o.id === to) : rest.length;
  return [...rest.slice(0, at < 0 ? rest.length : at), one, ...rest.slice(at < 0 ? rest.length : at)];
}

/** 保存できない理由（なければ空）。 */
export function problemOf(p: Project, d: Draft): string {
  const v = { ...p, ...d.set };
  if (!v.name.trim()) return "プロジェクトの名前を入力";
  if (!v.managers.length) return "管理者を 1 人以上選択";
  if (!v.createAll && !v.createTeams.length) return "「チケットを作成できる人」のチームを選択";
  if (!v.workAll && !v.workTeams.length) return "「進める人」のチームを選択";
  if (d.options) {
    if (d.options.some((o) => !o.name.trim())) return "状態・種類・部品の名前を入力";
    const seen = new Set<string>();
    for (const o of d.options) {
      const k = `${o.type}\t${o.name.trim()}`;
      if (seen.has(k)) return `同じ名前が 2 つ: ${o.name}`;
      seen.add(k);
    }
    const classes = new Set(d.options.filter((o) => o.type === "STATE").map((o) => o.stateClass));
    if (!classes.has("TODO") || !classes.has("DONE")) return "状態には「未着手」と「完了」の区分が 1 つずつ以上必要";
  }
  return "";
}
