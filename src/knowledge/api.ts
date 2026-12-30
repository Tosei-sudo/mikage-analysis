// ナレッジの窓口（MIKAGE の入力の窓口の knowledge/…、QGIS_SKYWATCH の mikage/core/dash_inputs/knowledge.py）の型と頼み。
// 取り決めは QGIS_SKYWATCH の docs/features/knowledge.md。書くのは MIKAGE だけで、記事も下書きもブラウザに残さない。
// 時刻はすべてエポックのミリ秒。
import { status } from "../core/esri";
import { newDashId } from "../dash/api";
import { inputAsk } from "../dash/input-api";

export type Kind = "IDENTIFY" | "METHOD" | "CLASS_RULE" | "WORK_RULE";
export type State = "DRAFT" | "WAITING" | "RETURNED" | "PUBLISHED";

export interface Person { user: string; name: string }
export interface KindInfo { id: Kind; name: string; about: string; approval: boolean; reviewMonths: number; template: string }
export interface Member { id: string; name: string; aliases: string[] }
export interface ClassRow { id: string; path: string[]; aliases: string[]; members: Member[] }

export interface Home {
  user: string;
  /** 担当「管理者」（いつでも、全部の記事の管理人）。 */
  manager: boolean;
  now: number; note: string;
  people: Person[]; kinds: KindInfo[]; reviewMonths: number[]; classes: ClassRow[];
  /** 記事に機密区分を持てるか・写真が使えるか・観測記録があるか。 */
  levels: boolean; attachments: boolean; fileMax: number; records: boolean;
}

/** 記事が扱う分類か個体。name: 今の名前（分類は「船舶 > 護衛艦」）。of: 個体の分類。gone: 分類から消えた。 */
export interface Link { kind: "CLASS" | "MEMBER"; id: string; name: string; of?: string; gone?: true }

/** 記事の中身（公開した記事・版・書いているもの）。 */
export interface Content { kind: Kind; title: string; summary: string; links: Link[]; reviewMonths: number; level: string }

export interface Article extends Content {
  id: string; body: string;
  manager: string; firstBy: string; firstAt: number | null;
  /** 今の版を書いた人。 */
  by: string; at: number | null;
  reviewAt: number | null; checkedBy: string; checkedAt: number | null; archived: boolean; revision: number;
}
export interface Revision extends Content {
  id: string; article: string; state: State; revision: number; base: number; body?: string; note: string;
  by: string; at: number | null; decidedBy: string; decidedAt: number | null; decidedNote: string;
}
export interface Figure {
  id: string; article: string; file: string; obs: string; image: string; imageTime: number | null; satellite: string;
  sensorType: string; place: string; kind: string; by: string; at: number | null; level: string;
}
/** つながる分類・個体の今の諸元。name は、分類なら「船舶 > 護衛艦」。 */
export interface Specs { id: string; name: string; specs: { name: string; text: string }[] }

export interface Whole {
  /** null は、まだ公開していない（下書き・承認待ちだけ）。 */
  article: Article | null;
  revisions: Revision[]; mine: Revision | null; waiting: Revision[]; figures: Figure[]; specs: Specs[];
  /** publish: 承認なしで公開できる。 */
  can: { publish: boolean; decide: boolean; archive: boolean; manager: boolean; check: boolean };
}
export interface Shelf { now: number; articles: Article[]; mine: Revision[]; waiting: Revision[] }
export type Why = "BOTH" | "MEMBER" | "CLASS" | "ABOVE";
export type Near = Article & { why: Why; about: string };
export interface Uncovered { days: number; classes: { id: string; path: string[]; count: number; above: boolean }[] }

/** 写真に選べる観測記録。lon・lat・span・file・px・py は切り抜きの見本（dash/views/obs-flow.ts の chipQuery と同じ）。 */
export interface RecordRow {
  id: string; name: string; kind: string; image: string; imageName: string; time: number | null; satellite: string; confidence: string;
  lon: number | null; lat: number | null; span: number; file: string; px: number | null; py: number | null; level: string;
}

/** 保存・下書きで送るもの。base: 書き始めたときの版（新しい記事は 0）。 */
export interface Sent extends Omit<Content, "links"> { id: string; base: number; body: string; links: { kind: string; id: string }[]; note: string }
export interface Conflict { article: string; revision: number; by: string; at: number | null; note: string }
export type Saved = { conflict?: undefined; state: State; article: string; revision: number } | { conflict: Conflict };

/** 記事・写真の新しい ID（答えが届かず頼み直すときは、同じ ID で頼む。2 つにならないように）。 */
export const newArticle = (): string => newDashId("KN-");
export const newFigure = (): string => newDashId("KF-");

/** 窓口への頼み（body なしは GET、ありは POST）。断られたら MIKAGE の理由の Error。伝えること（note）はそのまま出す。 */
export async function call<T>(path: string, body?: unknown): Promise<T> {
  const v = await inputAsk<T & { note?: string }>(`knowledge/${path}`, body);
  if (body !== undefined && typeof v?.note === "string" && v.note) status(v.note, "warn");
  return v;
}
/** GET の道（空の値は付けない。並びは同じ名前をくり返す）。 */
export function ask(path: string, params: Record<string, string | number | string[] | null | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    for (const x of Array.isArray(v) ? v : [v]) if (x !== null && x !== undefined && x !== "") q.append(k, String(x));
  }
  const text = q.toString();
  return text ? `${path}?${text}` : path;
}
