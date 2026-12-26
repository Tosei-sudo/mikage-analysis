// SQL リファレンスの本文（章の順）。画面は src/ui/reference/、例の結果は sql-results.json。DOM なし。
import type { Chapter, Entry, Item } from "./types";
import { BOARD } from "./sql-board";
import { CONDITION } from "./sql-condition";
import { ERROR } from "./sql-error";
import { FUNCTION } from "./sql-function";
import { HOWTO } from "./sql-howto";
import { MIKAGE } from "./sql-mikage";
import { ORACLE } from "./sql-oracle";
import { START } from "./sql-start";
import { STATEMENT } from "./sql-statement";

const of = (chapter: Chapter, items: Item[]): Entry[] => items.map((x) => ({ ...x, chapter }));

export const SQL: Entry[] = [
  ...of("start", START), ...of("howto", HOWTO), ...of("statement", STATEMENT), ...of("condition", CONDITION), ...of("function", FUNCTION),
  ...of("mikage", MIKAGE), ...of("board", BOARD), ...of("oracle", ORACLE), ...of("error", ERROR),
];
