// ページの時刻（page-clock.ts）と、パネル・データのつなぎ方: どれが連動できるか・はじめから連動するか・選んだ行で時刻を動かすか。
// 保存するのは、はじめと違うときだけ（Panel.clock・MapLayer.clock・DataDef.clock・Panel.clockFrom）。DOM なし（単体テストが読む）。
import { msOfText } from "../core/zone";
import { type DataDef, type Panel, MAPS } from "./model";

/** 時刻を書かなければ「今」を使う関数（衛星の位置・地点の雲量）と、今の日時。 */
const PLACES = /\bSAT_(POINT|LAT|LON|ALT_KM|TRACK|REACH)\s*\(/i;
const CLOUDS = /\bCLOUD_COVER\s*\(/i;
const NOW = /\bNOW\s*\(/i;
/** 形の引数らしい書き方（SHAPE の列・WKT・衛星の位置）。 */
const SHAPED = /SHAPE|GEOM|WKT|\b(SAT|ST)_|\bPOINT\b/i;

/** 関数の引数（文 text の、開きかっこの次 from から。かっこと '…'・"…" の中の「,」では分けない）。 */
function argsAt(text: string, from: number): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = from;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (c === "'" || c === '"') {
      const end = text.indexOf(c, i + 1);
      if (end < 0) break;
      i = end;
    } else if (c === "(") depth++;
    else if (c === ")" && depth-- === 0) return [...out, text.slice(start, i)];
    else if (c === "," && depth === 0) {
      out.push(text.slice(start, i));
      start = i + 1;
    }
  }
  return [...out, text.slice(start)];
}

/**
 * 日時を省いた（今の）太陽高度を出すか: SUN_ELEVATION(形)・SUN_ELEVATION(経度, 緯度)。
 * 撮像日時などの日時を書いたもの（画像ごとの太陽高度）は、今の時刻で変わらない。
 */
export const usesSunNow = (text: string): boolean => [...text.matchAll(/\bSUN_ELEVATION\s*\(/gi)].some((m) => {
  const args = argsAt(text, m.index + m[0].length);
  return args.length === 1 || (args.length === 2 && !SHAPED.test(args[0]));
});

/** 問いの答えが、今の時刻で変わるか。 */
export const usesTime = (text: string): boolean => PLACES.test(text) || CLOUDS.test(text) || NOW.test(text) || usesSunNow(text);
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

/** 連動を決めるのに見るもの（地図に重ねたレイヤーは、レイヤーごとに）。 */
export type Asked = Pick<Panel, "kind" | "text" | "view" | "clock" | "mapOpts">;

/** 日照域を重ねた地図・3D マップか。 */
export const hasSun = (p: Pick<Panel, "kind" | "mapOpts">): boolean => MAPS.has(p.kind) && p.mapOpts?.sun !== undefined;

/** このパネルを、ページの時刻に連動できるか（時刻で変わる部品・問い・日照域を重ねた地図）。 */
export function clockable(p: Asked): boolean {
  if (p.kind === "view") return Object.hasOwn(VIEWS, p.view?.part ?? "");
  return p.kind !== "text" && p.kind !== "selector" && (hasSun(p) || usesTime(p.text));
}

/**
 * はじめから連動するか: 雲量マップ・衛星パス・日照域と、衛星の位置・今の雲量・今の太陽高度を出す問い。NOW() だけの問い（経過日数・
 * 期限）は実際の時刻。連動はパネルに 1 つなので、日照域を重ねた地図の問いは、NOW() も日照域と同じ時刻になる。
 */
export function clockDefault(p: Asked): boolean {
  if (p.kind === "view") return VIEWS[p.view?.part ?? ""]?.(p.view?.opts ?? {}) ?? false;
  return hasSun(p) || PLACES.test(p.text) || ((CLOUDS.test(p.text) || usesSunNow(p.text)) && !NOW.test(p.text));
}

/** ページの時刻に連動しているか。 */
export const followsClock = (p: Asked): boolean => clockable(p) && (p.clock ?? clockDefault(p));
/** 時刻が動いたら、問いの答えも変わるか（日照域だけの地図は、塗り直すだけで問い直さない）。 */
export const asksClock = (p: Asked): boolean => p.kind !== "view" && usesTime(p.text) && followsClock(p);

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
