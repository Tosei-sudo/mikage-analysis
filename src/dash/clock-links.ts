// ページの時刻（page-clock.ts）と、パネル・データのつなぎ方: どれが連動できるか・はじめから連動するか・選んだ行で時刻を動かすか。
// 保存するのは、はじめと違うときだけ（Panel.clock・MapLayer.clock・DataDef.clock・Panel.clockFrom）。DOM なし（単体テストが読む）。
import { msOfText } from "../core/zone";
import type { DataDef, Panel } from "./model";

/** 時刻を書かなければ「今」を使う関数（衛星の位置・地点の雲量）と、今の日時。 */
const PLACES = /\bSAT_(POINT|LAT|LON|ALT_KM|TRACK|REACH)\s*\(/i;
const CLOUDS = /\bCLOUD_COVER\s*\(/i;
const NOW = /\bNOW\s*\(/i;
/** 問いの答えが、今の時刻で変わるか。 */
export const usesTime = (text: string): boolean => PLACES.test(text) || CLOUDS.test(text) || NOW.test(text);
export const usesNow = (text: string): boolean => NOW.test(text);

/** 連動できる表示の部品と、はじめから連動するか。 */
const VIEWS: Record<string, (opts: Record<string, unknown>) => boolean> = {
  cloud_map: () => true,
  // 「現在時刻に追従」を外したものは、止めておく見方
  sat_pass: (o) => o.follow !== false,
  clock: () => false,
};
/** 自分の一覧（撮像の機会など）で選んだ回の日時を持つ、表示の部品。 */
const CHOOSES = new Set(["plan_access", "next_shot", "delivery_trial", "sky"]);

type Asked = Pick<Panel, "kind" | "text" | "view" | "clock">;

/** このパネルを、ページの時刻に連動できるか（時刻で変わる部品・問い）。 */
export function clockable(p: Asked): boolean {
  if (p.kind === "view") return Object.hasOwn(VIEWS, p.view?.part ?? "");
  return p.kind !== "text" && p.kind !== "selector" && usesTime(p.text);
}

/** はじめから連動するか: 雲量マップ・衛星パスと、衛星の位置・今の雲量を出す問い。NOW() だけの問い（経過日数・期限）は実際の時刻。 */
export function clockDefault(p: Asked): boolean {
  if (p.kind === "view") return VIEWS[p.view?.part ?? ""]?.(p.view?.opts ?? {}) ?? false;
  return PLACES.test(p.text) || (CLOUDS.test(p.text) && !NOW.test(p.text));
}

/** ページの時刻に連動しているか。 */
export const followsClock = (p: Asked): boolean => clockable(p) && (p.clock ?? clockDefault(p));

/** 連動の付け外し → 保存する値（はじめと同じなら書かない）。 */
export const clockValue = (p: Asked, on: boolean): boolean | undefined => (on === clockDefault(p) ? undefined : on);

/** データの NOW() などを、ページの時刻にしているか。 */
export const dataFollows = (d: Pick<DataDef, "clock" | "text" | "lang">): boolean => Boolean(d.clock) && d.lang === "sql" && usesTime(d.text);

/** 選んだ行の日時へページの時刻を動かせるパネルか（列があるかは、読んだデータで決まる）。 */
export const choosesTime = (p: Pick<Panel, "kind" | "view" | "data">): boolean => (p.kind === "view" ? CHOOSES.has(p.view?.part ?? "") : Boolean(p.data) && p.kind !== "text" && p.kind !== "selector");
/** 自分の一覧で選ぶ部品か（日時の列は選ばない）。 */
export const ownTimes = (p: Pick<Panel, "kind" | "view">): boolean => p.kind === "view" && CHOOSES.has(p.view?.part ?? "");

/** 日時の列を決めずに動かす（データの日時の列）。 */
export const AUTO_COLUMN = "*";

const DAY_ONLY = /^\d{4}-\d{2}-\d{2}$/;
/** 選んだ行の日時（文字）→ ページの時刻。日付だけなら、その日の正午。読めなければ null。 */
export function timeOfValue(v: unknown): number | null {
  if (typeof v !== "string") return null;
  const text = v.trim();
  return msOfText(DAY_ONLY.test(text) ? `${text} 12:00:00` : text);
}
