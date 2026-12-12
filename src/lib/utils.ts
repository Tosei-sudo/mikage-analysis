import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

/** Tailwind のクラスをまとめる（後のものが前の同じ種類を上書き）。shadcn/ui の部品が使う。 */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
