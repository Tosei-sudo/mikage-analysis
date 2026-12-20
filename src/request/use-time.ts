// 衛星の使用時間（MIKAGE の mikage/core/request/use_time.py を移したもの）。
// 衛星はパス（同じ軌道方向の半周）ごとに、最初の撮像の始め − システムの準備秒（useTime.setupSeconds）から最後の撮像の終わりまで使う。
// useTime.perPass（1 パス）・perDay（1 日、JST）を超える割り当ては試さない（USE_PASS・USE_DAY）。手動（と書き出し済み）は注意つきで超えてよい。
// 軌道で割り当てない衛星（数え方）は、1 行を 1 パスとして、準備秒とシーンの長さ ÷ GROUND_SPEED。
// 軌道のパス（撮像のまとまり）を見る部分は、軌道での割り当て（shots）を移すときに足す。DOM なし。
import { type SatelliteSpec, platformKey } from "./plan";
import { pyRound } from "./py";
import { systemOfSatellite } from "./route";
import { type ExportSystem, type UseTime, limited } from "./systems";

/** 見送りの理由: 撮れるパスすべてで、衛星の 1 パスの秒を超える。 */
export const USE_PASS = "使用時間の上限（1 パス）";
/** 見送りの理由: 撮れる衛星すべてで、1 日の秒を超える。 */
export const USE_DAY = "使用時間の上限（1 日）";
/** 手動で使用時間を超えて採用したときの注意の頭。 */
export const USE_OVER = "使用時間の上限を超える（";
/** 軌道で割り当てない衛星の下をシーンが過ぎる速さ（km/s）。 */
export const GROUND_SPEED = 7.0;
export const LOW_SHARE = 0.1;
const EPS = 1e-6;

/** 「1,200」（秒の整数）。 */
export const secondsText = (s: number): string => pyRound(s).toLocaleString("en-US");

/** ほかの日に出したショットの使用（TBL_REQUEST_SHOT）: 衛星の名前と使用。 */
export interface OtherUse {
  satellite: string;
  start: number;
  end: number;
  ascending: boolean;
  passId: string;
}

/** その日の割り当ての衛星の使用時間と、同じパスのほかの日のショットの使用（Python の UseBook）。 */
export class UseBook {
  others: OtherUse[];
  /** その日のショット（軌道で割り当てるとき。数え方だけなら null）。 */
  book: unknown = null;
  sats: SatelliteSpec[] = [];
  index = new Map<SatelliteSpec, number>();
  /** 衛星（機体）→ そのシステムの使用時間の決まり。 */
  rules = new Map<string, UseTime>();
  /** 衛星（機体）→ 数え方の行ごとの秒。 */
  counted = new Map<string, number[]>();

  constructor(others: readonly OtherUse[] = []) {
    this.others = [...others];
  }

  /** 割り当ての始め: その日のショット（数え方だけなら null）・衛星・システム。 */
  bind(book: unknown, sats: readonly SatelliteSpec[], systems: readonly ExportSystem[]): void {
    this.book = book;
    this.sats = [...sats];
    this.index = new Map(this.sats.map((s, i) => [s, i]));
    this.counted = new Map();
    this.rules = new Map();
    for (const s of this.sats) {
      const key = platformKey(s);
      const system = systemOfSatellite(s, systems);
      if (system !== null && !this.rules.has(key)) this.rules.set(key, system.useTime);
    }
    // ほかの日のショット（others、軌道のパス）は、軌道での割り当てを移すときに読む
  }

  /** 数え方の 1 行の使用（秒）: 準備秒とシーンの長さ ÷ GROUND_SPEED。 */
  countedSeconds(system: ExportSystem, sat: SatelliteSpec, scenes: number): number {
    return system.useTime.setup + (Math.max(0, scenes) * Math.max(0, sat.length)) / GROUND_SPEED;
  }

  /** 数え方の 1 行（それだけで 1 パス）が上限を超えるか: (USE_PASS か USE_DAY, 何が超えるか)。 */
  checkCounted(system: ExportSystem, sat: SatelliteSpec | null, scenes: number): [string, string] | null {
    const rule = system.useTime;
    if (!limited(rule) || sat === null) return null;
    const now = this.countedSeconds(system, sat, scenes);
    if (rule.perPass !== null && now > rule.perPass + EPS) {
      return [USE_PASS, `1 パス ${secondsText(rule.perPass)} 秒まで・この行で ${secondsText(now)} 秒`];
    }
    if (rule.perDay !== null) {
      let day = (this.counted.get(platformKey(sat)) ?? []).reduce((a, b) => a + b, 0);
      if (this.book !== null && this.index.has(sat)) day += this.daySecondsOf(this.index.get(sat)!);
      if (day + now > rule.perDay + EPS) {
        return [USE_DAY, `1 日 ${secondsText(rule.perDay)} 秒まで・この日 ${secondsText(day + now)} 秒`];
      }
    }
    return null;
  }

  takeCounted(system: ExportSystem, sat: SatelliteSpec | null, scenes: number): void {
    if (sat !== null && limited(system.useTime)) {
      const key = platformKey(sat);
      if (!this.counted.has(key)) this.counted.set(key, []);
      this.counted.get(key)!.push(this.countedSeconds(system, sat, scenes));
    }
  }

  /** 軌道のパスのその日の秒（軌道での割り当てを移すときに足す）。 */
  protected daySecondsOf(_i: number): number {
    return 0;
  }

  /** その日のショットの使用（シミュレーションの次の日へ）。数え方だけなら []。 */
  own(): OtherUse[] {
    return [];
  }

  /** 「使用時間の上限を超える（ICEYE-X27 1 パス 300 秒まで・このパスで 320 秒・手動で採用）」。 */
  static warning(sat: SatelliteSpec, over: [string, string]): string {
    return `${USE_OVER}${sat.name} ${over[1]}・手動で採用）`;
  }
}
