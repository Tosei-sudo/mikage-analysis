// 計画・レポート・設定・詳細の続きが何度も使う小さなもの: 設定の引き方、失敗と結果の知らせ方、保存・コピーの出どころ。状態と保存は ../state.ts。
import type { Source } from "../../core/audit";
import { current, levelNamed, usedTables } from "../../core/classification";
import { status } from "../../core/esri.js";
import type { Option, Plan, Setting, TicketSet } from "../api";
import * as m from "../model";
import * as st from "../state";

/** プロジェクトの選択肢（使っているもの。並び順）。 */
export const optionsOf = (project: string, type: Option["type"]): Option[] => m.optionsOf(st.home.value, project, type);
export const plansNow = (): Plan[] => st.home.value?.plans ?? [];
/** プロジェクトの設定（種類ごと。並び順）。 */
export const settingsOf = (project: string, type: string): Setting[] =>
  (st.home.value?.settings ?? []).filter((s) => s.project === project && s.type === type).sort((a, b) => a.order - b.order || a.name.localeCompare(b.name, "ja"));
/** 1 プロジェクトに 1 行の設定（目標の時間・進める順番・項目・承認）。 */
export const oneSetting = (project: string, type: string): Setting | undefined => settingsOf(project, type)[0];

export const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));
/** 失敗を右下に出す（窓の中では、窓に出す）。 */
export const fail = (what: string, e: unknown): void => status(`${what}に失敗: ${messageOf(e)}`, "bad");
export const say = (text: string): void => status(text);

/** 保存・コピーするものの出どころ（機密区分の印と監査ログ）。level: 中に出るチケットの区分。 */
export const ticketSource = (count?: number, level = ""): Source => ({ what: "web-tickets", used: usedTables(["TBL_TICKET"]), raised: levelNamed(current.peek(), level), ...(count === undefined ? {} : { count }) });

/** いくつかのチケットを、まとめて直す（1 件ずつの保存と違い、断られたものだけ残る）。断られた件数を返す。 */
export async function saveMany(ids: string[], set: TicketSet, more: { addLabels?: string[]; removeLabels?: string[]; note?: string } = {}): Promise<{ rows: number; refused: { id: string; no: string; why: string }[] }> {
  const v = await st.call<{ rows: Parameters<typeof st.putRows>[0]; refused: { id: string; no: string; why: string }[] }>("bulk", { ids, set, ...more });
  st.putRows(v.rows);
  return { rows: v.rows.length, refused: v.refused };
}
/** 断られたものを、理由ごとに 1 行で。 */
export function refusedWords(list: { no: string; why: string }[]): string {
  const by = new Map<string, string[]>();
  for (const x of list) by.set(x.why, [...(by.get(x.why) ?? []), x.no]);
  return [...by].map(([why, nos]) => `${nos.slice(0, 5).join("・")}${nos.length > 5 ? ` ほか ${nos.length - 5} 件` : ""}: ${why}`).join("／");
}
