// 語 → 1 行の説明（入力の候補に出す）。本文を読むので、使うときに読む。
import { SQL } from "./sql";

export const SHORTS: ReadonlyMap<string, string> = new Map(SQL.flatMap((x) => (x.keys ?? []).map((k): [string, string] => [k, x.short.replace(/\*\*|`/g, "")])));
