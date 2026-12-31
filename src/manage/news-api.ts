// 「新しく増えた項目」の窓口（MIKAGE の data_manage/news・news_item・news_start・news_keep・news_back）の型と頼み。
// 取り決めは QGIS_SKYWATCH の docs/features/data-management.md「新しく増えた項目」。未確認の数（news_count）は count.ts。
import { inputAsk } from "../dash/input-api";

export type Type = "class" | "word" | "member";
/** 項目の名指し。活動の id は、大分類と言葉の組。 */
export interface Key { type: Type; id: string }
/** 新しい項目。kind: 分類は上の分類、個体は分類、活動は大分類。typed: 記録に手で入力された言葉。by・at: 登録した人と日（活動は最初の記録。null は不明）。 */
export interface Item extends Key { name: string; kind: string; typed: boolean; by: string; team: string; at: number | null }
/** 確認済みの項目。how: このまま・統合で残した・「データ管理」の中で作った。 */
export interface Kept extends Item { how: "keep" | "merge" | "made"; decidedBy: string; decidedAt: number | null }
export interface News {
  /** いつ・だれが始めたか、いつから増えたものを見るか（null: まだ始めていない）。 */
  started: { by: string; at: number; since: number; days: number } | null;
  /** 始める前: 選べる始まりと、そのときの未確認の数。 */
  choices: { days: number; count: number }[];
  news: Item[]; kept: Kept[];
  /** 記録を数えられなかった理由（活動の一部が出ていない）。 */
  why: string;
}
/** 使っている人（記録の多い順）と、活動・個体の最近の記録。 */
export interface About { people: { name: string; rows: number }[]; latest: { kind: string; activity: string; place: string; at: number | null }[] }
export interface Decided { items: Key[]; by: string; at: number }

const call = <T>(path: string, body?: unknown): Promise<T> => inputAsk<T>(`data_manage/${path}`, body);
const only = (items: readonly Key[]): { items: Key[] } => ({ items: items.map(({ type, id }) => ({ type, id })) });

export const news = (): Promise<News> => call("news");
export const about = ({ type, id }: Key): Promise<About> => call(`news_item?type=${type}&id=${encodeURIComponent(id)}`);
export const start = (days: number): Promise<News> => call("news_start", { days });
export const keep = (items: readonly Key[]): Promise<Decided> => call("news_keep", only(items));
export const back = (items: readonly Key[]): Promise<Decided> => call("news_back", only(items));
