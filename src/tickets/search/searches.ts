// 保存した検索の決まり（DOM なし）: 中身の読み方、当てはまるチケットの数、だれが直せるか。
import type { Project, Row, Setting } from "../api";
import * as m from "../model";

export interface Search { view: "list" | "board"; filter: m.Filter; sort: m.Sort; q: string }
export function readSearch(body: unknown): Search {
  const v = (body && typeof body === "object" ? body : {}) as { view?: unknown; filter?: unknown; sort?: { key?: unknown; desc?: unknown }; q?: unknown };
  const key = v.sort?.key;
  return {
    view: v.view === "board" ? "board" : "list", filter: m.cleanFilter(v.filter), q: typeof v.q === "string" ? v.q.trim() : "",
    sort: typeof key === "string" && key in m.SORT_WORD ? { key: key as m.SortKey, desc: v.sort?.desc === true } : m.DEFAULT_SORT,
  };
}
export const sameSearch = (a: Search, b: Search): boolean => a.view === b.view && a.q === b.q && m.sameFilter(a.filter, b.filter) && a.sort.key === b.sort.key && a.sort.desc === b.sort.desc;
/** 当てはまるチケット（言葉は番号・題名などだけで数える。内容とコメントは窓口の検索なので入れない）。 */
export function countOf(s: Search, rows: Row[], eye: m.Eye): number {
  const words = m.wordsOf(s.q);
  const f = words.length && m.sameFilter(s.filter, m.OPEN_ONLY) ? {} : s.filter;
  return rows.reduce((n, r) => n + Number(m.passes(r, f, eye) && m.matches(r, words)), 0);
}
/** そのプロジェクトで出す検索（すべてのプロジェクト用のものも）。自分のものか、全員に出しているもの。 */
export const searchesFor = (settings: Setting[], project: string, user: string): Setting[] =>
  settings.filter((s) => s.type === "SEARCH" && (!s.project || s.project === project) && (s.shared || same(s.owner, user))).sort((a, b) => a.order - b.order || a.name.localeCompare(b.name, "ja"));
export const same = (a: string, b: string): boolean => a.toUpperCase() === b.toUpperCase();
/** 直せるか（窓口と同じ: 作った本人・プロジェクトの管理者・開発者グループ）。 */
export const mayEdit = (s: Setting, user: string, p: Project | undefined, developer: boolean): boolean => same(s.owner, user) || developer || Boolean(s.project && p?.can.manage);
