import type { CSSProperties } from "react";

/** 札の色（地と文字）: 色の変数の名前（--s1 など。"" は灰）から。 */
export function tint(name: string): CSSProperties {
  if (!name) return { backgroundColor: "color-mix(in srgb, var(--muted-foreground) 16%, var(--background))", color: "var(--foreground)" };
  const c = `var(${name})`;
  return { backgroundColor: `color-mix(in srgb, ${c} 18%, var(--background))`, color: `color-mix(in srgb, ${c} 58%, var(--foreground))` };
}
