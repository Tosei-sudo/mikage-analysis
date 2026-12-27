// 「SQL を書く」の結果の列を SQLite に聞く: 入力と、文に出る表を空の表で作り、書いた SQL を実行する（サーバーへは聞かない）。DOM なし。
import { AnalysisError, type Column, Database, col } from "./engine";
import { type Probe, type TablesOf, find } from "./flow-base";
import { SHAPE, fold, parameters, referenced } from "./text";

type Answer = ReturnType<Probe>;
interface Input { name: string; columns: Column[] }

function ask(sql: string, inputs: Input[]): Answer {
  const db = new Database();
  try {
    for (const x of inputs) db.add(x.name, x.columns, []);
    const { columns } = db.run(sql, Object.fromEntries(parameters(sql).map((n) => [n, ""])));
    const twice = columns.find((x, i) => columns.findIndex((y) => fold(y) === fold(x)) < i);
    if (twice) return `結果に同じ名前の列が 2 つ（${twice}）。AS で別の名前にする`;
    // 入力と同じ名前の列は、日時・位置などの扱いも同じに
    return columns.map((name) => {
      const from = inputs.map((x) => find(x.columns, name)).find(Boolean);
      return from ? { ...from, name: from.name === SHAPE ? SHAPE : name, oid: false } : col(name, "REAL");
    });
  } catch (e) {
    if (e instanceof AnalysisError) return e.message;
    throw e;
  } finally {
    db.close();
  }
}

/** 覚えておく答えの数（打つたび・ほかの部品を動かすたびに、同じ文を何度も聞かれる）。 */
const MOST = 60;

/** 列を調べる関数。known: 今の表の列と、文に直接書ける表の名前（線でつながなくても読める）。SQLite をまだ読み込んでいなければ null。 */
export function probeWith(known: () => { tables: TablesOf; names: string[] } | null): Probe {
  const done = new Map<string, Answer>();
  return (sql, inputs) => {
    const now = known();
    if (!now) return null;
    const own = new Set(inputs.map((x) => fold(x.name)));
    const all: Input[] = [...inputs, ...referenced(sql, now.names).filter((x) => !own.has(fold(x))).map((name) => ({ name, columns: now.tables(name)?.columns ?? [] }))];
    // 列がまだ分からない入力があれば、分かってから
    if (all.some((x) => !x.columns.length)) return null;
    const key = JSON.stringify([sql, all.map((x) => [x.name, x.columns.map((c) => [c.name, c.type, c.date])])]);
    if (!done.has(key)) {
      if (done.size >= MOST) done.delete(done.keys().next().value!);
      done.set(key, ask(sql, all));
    }
    return done.get(key)!;
  };
}
