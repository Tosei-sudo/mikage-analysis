// SPARQL リファレンスの本文（章の順）。画面は src/ui/reference/、例の結果は sparql-results.json。DOM なし。
import type { Chapter, Entry, Item } from "./types";
import { ERROR } from "./sparql-error";
import { FUNCTION } from "./sparql-function";
import { HOWTO } from "./sparql-howto";
import { NAMES } from "./sparql-names";
import { CONDITION, PATH } from "./sparql-pattern";
import { SQLDIFF } from "./sparql-sql";
import { START, STATEMENT } from "./sparql-start";

const of = (chapter: Chapter, items: Item[]): Entry[] => items.map((x) => ({ ...x, chapter }));

export const SPARQL: Entry[] = [
  ...of("start", START), ...of("howto", HOWTO), ...of("statement", STATEMENT), ...of("path", PATH), ...of("condition", CONDITION),
  ...of("function", FUNCTION), ...of("names", NAMES), ...of("sqldiff", SQLDIFF), ...of("error", ERROR),
];
