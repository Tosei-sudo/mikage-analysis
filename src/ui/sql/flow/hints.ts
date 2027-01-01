// 「組み立て」の入力欄の、入力の候補の元（ui/sql/hints）: つながる部品までの列と、その値（もとの表の列までたどる）。
import { columnsAt } from "../../../sql/flow";
import { inputName } from "../../../sql/flow-parts";
import type { Book } from "../hints/complete";
import { columnsOfSql } from "../hints/outline";
import type { Place } from "../hints/place";
import * as fs from "./state";

/** 部品につながる部品を、names の名前の表として足す。 */
function withInputs(book: Book, id: string, name: (i: number) => string, own: Book["tables"]): Book {
  const c = fs.ctx.peek();
  const from = fs.flow.peek().links.filter((l) => l.to === id).map((l) => l.from);
  const tables = from.map((x, i) => ({ name: name(i), title: c.names.get(x) ?? "", columns: columnsAt(c, x) }));
  return {
    ...book, tables: [...tables, ...own],
    values: (table, column) => {
      const i = tables.findIndex((t) => t.name.toUpperCase() === table.toUpperCase());
      if (i < 0) return book.values?.(table, column) ?? [];
      const origin = columnsOfSql(fs.sqlTo(from[i]), book.tables).find((x) => x.name.toUpperCase() === column.toUpperCase());
      return origin?.column ? book.values?.(origin.table, origin.column) ?? [] : [];
    },
  };
}

/** 式だけの欄（絞り込みの条件・計算列の式）: つながる部品の列。 */
export const partPlace = (id: string, where = false): Place => (book) => ({
  ...withInputs(book, id, () => "入力", []), around: where ? ["SELECT * FROM 入力 WHERE ", ""] : ["SELECT ", " FROM 入力"],
});
/** 「SQL を書く」: 入力1・入力2… と、設定ファイルの表。 */
export const codePlace = (id: string): Place => (book) => withInputs(book, id, inputName, book.tables);
