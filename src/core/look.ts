// 見た目（色・文字の大きさ）を、置いた所ごとに読む。ダッシュボードはパネルごとに色と文字の大きさを変えられるので、
// canvas に描くもの（グラフ・地図の印）と px で測るものは、画面全体ではなく自分のいるパネルの値を使う。
import { createContext, useContext, useDeferredValue, useMemo } from "react";
import { inkOver } from "../map/colors";

/** 今いる所の見た目（ダッシュボードのパネル。ほかの画面では画面全体のもの）。 */
export interface LookNow {
  /** 色の変数（--s1 など → 色）。null は画面全体の変数を読む。 */
  tokens: Record<string, string> | null;
  /** 色の組の名前（変わったら描き直す）。 */
  key: string;
  /** 暗い背景か。null は画面全体と同じ。 */
  dark: boolean | null;
  /** 中身を拡大している倍率（canvas の細かさに掛ける）。 */
  scale: number;
}
export const LookContext = createContext<LookNow>({ tokens: null, key: "", dark: null, scale: 1 });
export const useLook = (): LookNow => useContext(LookContext);
/** 描き直しの重いもの（地図の層）が見る色の組の名前。色のつまみを動かしている間は、手が空いてから追いつく。 */
export const useCalmKey = (): string => useDeferredValue(useLook().key);

/** グラフの色 --s1〜--s8 で塗った上に置く字の色（標準の配色では 緑・黄・桃の上だけ濃い字）。 */
const STANDARD_INK = [0, 0, 1, 1, 1, 0, 0, 0].map((d) => (d ? "#18181b" : "#ffffff"));
export function useSeriesInk(): string[] {
  const { tokens } = useLook();
  return useMemo(() => (tokens ? STANDARD_INK.map((_c, i) => inkOver(tokens[`--s${i + 1}`])) : STANDARD_INK), [tokens]);
}

/** canvas の細かさ（拡大しても文字がぼけないように。倍率が少し変わるたびには作り直さない）。 */
export const sharpness = (scale: number): number => (scale <= 1.05 ? 1 : Math.ceil(scale * 2) / 2);

/** 文字の大きさの倍率（変数 --fs。拡大せずに描く地図の名札・凡例など）。 */
export const textScale = (el: Element): number => Number(getComputedStyle(el).getPropertyValue("--fs")) || 1;

/** 中身を拡大している倍率（画面の座標と、中の px を行き来するとき）。 */
export const scaleOf = (el: Element | null): number => Number(el?.closest("[data-scale]")?.getAttribute("data-scale")) || 1;

/** 画面の座標 → その要素の左上からの px（拡大している中の px）。 */
export function localPoint(el: Element, e: { clientX: number; clientY: number }): [number, number] {
  const b = el.getBoundingClientRect();
  const k = scaleOf(el);
  return [(e.clientX - b.left) / k, (e.clientY - b.top) / k];
}

/** 拡大した中から外へ出すもの（ドラッグの影・メニューの足場）の行き先。全画面のときはその中。 */
export const outside = (): Element => document.fullscreenElement ?? document.body;
