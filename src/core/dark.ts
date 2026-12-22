// 明暗: パソコンの設定（prefers-color-scheme）と、ダッシュボードの「明るさ」（html の .light・.dark）。
// canvas に描くもの（グラフ・地図の印・立体）は CSS の変数を読んだときの色のまま残るので、変わったら描き直すために使う。
import { signal } from "@preact/signals-react";

const media = typeof window === "undefined" ? null : window.matchMedia?.("(prefers-color-scheme: dark)") ?? null;
/** パソコンの設定が暗いか（開いている間に変わったら追う）。 */
export const osDark = signal(media?.matches ?? false);
media?.addEventListener("change", (e) => { osDark.value = e.matches; });

/** 今の画面が暗いか（theme はダッシュボードの「明るさ」。"" はパソコンの設定）。 */
export const isDark = (theme: "" | "light" | "dark" = ""): boolean => (theme ? theme === "dark" : osDark.value);
