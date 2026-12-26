// 語 → 1 行の説明（入力の候補に出す）。本文を読むので、使うときに読む。
import { SPARQL } from "./sparql";
import { SQL } from "./sql";
import type { Entry, Lang } from "./types";

const shorts = (items: Entry[]): ReadonlyMap<string, string> => new Map(items.flatMap((x) => (x.keys ?? []).map((k): [string, string] => [k, x.short.replace(/\*\*|`/g, "")])));
export const SHORTS: Record<Lang, ReadonlyMap<string, string>> = { sql: shorts(SQL), sparql: shorts(SPARQL) };
