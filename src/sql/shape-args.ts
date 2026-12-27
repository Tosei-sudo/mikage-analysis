// 形（WKT）の関数の引数を、SQLite のメモリからじかに読む。位置で結合する SQL は、左の行 × 右の行だけ関数を呼び、そのたびに同じ WKT が届く。
// 毎回 JavaScript の文字に直すと遅いので、届いたバイトの並びを前に見た形と比べ、同じならその形を使う（バイトはすべて比べる: 別の形と
// 取り違えない）。形の読み方・比べ方は geo.ts。
import type { Database as Db, Sqlite3Static } from "@sqlite.org/sqlite-wasm";
import { type Shape, SHAPES_CHARS, SHAPES_MAX, shapeOf } from "./geo";

/** 前に見た引数 1 つ。next: 前に、この次に届いたもの（表の行は同じ順に届く）。twin: 見出しの同じ別のもの。 */
interface Held { size: number; words: Float64Array; tail: Uint8Array; shape: Shape | null; next: Held | null; twin: Held | null }

/** 1 つの文の間に覚える数と、バイト数。超えたら忘れて覚え直す。 */
const RUN_MAX = 200_000;
const RUN_BYTES = 64_000_000;

let held = new Map<number, Held>();
let count = 0;
let bytes = 0;
let version = 0;

function forget(): void {
  held = new Map();
  count = 0;
  bytes = 0;
  version++;
}

/** 文を実行し終えたら、多すぎる形を忘れる（少なければ、次の問いのために覚えておく）。 */
export function trimShapeArgs(): void {
  if (count > SHAPES_MAX || bytes > SHAPES_CHARS) forget();
}
/** 覚えている引数の数（テスト・計測）。 */
export const shapeArgsHeld = (): number => count;

const TEXT = 3;
let view: Float64Array | null = null;
/** SQLite のメモリを 8 バイトずつ（WKT は英数字と記号だけなので、数として比べても NaN にならない）。メモリが広がったら作り直す。 */
const floats = (u8: Uint8Array): Float64Array => (view?.buffer === u8.buffer ? view : (view = new Float64Array(u8.buffer)));

/** 引数の読み手（SQLite の値のポインタ → 形。文字でない・形として読めないものは null）。引数の場所ごとに 1 つ。 */
function reader(s: Sqlite3Static): (value: number) => Shape | null {
  const w = s.wasm;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const x = w.exports as any;
  const decoder = new TextDecoder();
  let last: Held | null = null;
  let seen = version;
  const same = (h: Held, at: number, size: number, f64: Float64Array, u8: Uint8Array): boolean => {
    if (h.size !== size) return false;
    const { words, tail } = h;
    const from = at >> 3;
    for (let i = 0; i < words.length; i++) if (words[i] !== f64[from + i]) return false;
    const rest = at + words.length * 8;
    for (let i = 0; i < tail.length; i++) if (tail[i] !== u8[rest + i]) return false;
    return true;
  };
  return (value) => {
    if (x.sqlite3_value_type(value) !== TEXT) return null;
    const at = Number(x.sqlite3_value_text(value));
    const size: number = x.sqlite3_value_bytes(value);
    if (!at) return null;
    const u8 = w.heap8u() as Uint8Array;
    // 8 バイトずつ比べられる場所にないもの（ふつうはない）は、文字に直して
    if (at & 7) return shapeOf(decoder.decode(u8.slice(at, at + size)));
    const f64 = floats(u8);
    if (seen !== version) [last, seen] = [null, version];
    if (last) {
      if (same(last, at, size, f64, u8)) return last.shape;
      const { next } = last;
      if (next && same(next, at, size, f64, u8)) return (last = next).shape;
    }
    const [from, words] = [at >> 3, size >> 3];
    let key = size;
    const step = Math.max(1, words >> 3);
    const u32 = w.heap32u() as Uint32Array;
    for (let i = 0; i < words; i += step) key = Math.imul(key ^ u32[(from + i) * 2], 0x01000193) ^ u32[(from + i) * 2 + 1];
    for (let i = at + words * 8; i < at + size; i++) key = Math.imul(key ^ u8[i], 0x01000193);
    let h = held.get(key) ?? null;
    while (h && !same(h, at, size, f64, u8)) h = h.twin;
    if (!h) {
      if (count >= RUN_MAX || bytes + size > RUN_BYTES) {
        forget();
        [last, seen] = [null, version];
      }
      h = { size, words: f64.slice(from, from + words), tail: u8.slice(at + words * 8, at + size), shape: shapeOf(decoder.decode(u8.slice(at, at + size))), next: null, twin: held.get(key) ?? null };
      held.set(key, h);
      count++;
      bytes += size;
    }
    if (last) last.next = h;
    return (last = h).shape;
  };
}

/** 形 2 つ（と数）の関数を作る。f の答えの null は NULL。 */
export type ShapeFunction = (a: Shape, b: Shape, far: number) => number | null;

const installed = new WeakMap<Sqlite3Static, Map<string, number>>();

/** 形 2 つの関数 name を db に足す。far: 3 つ目の引数の数（なければ 0）。どちらかが形でない・far が数でないときは NULL。 */
export function addShapeFunction(s: Sqlite3Static, db: Db, name: string, arity: 2 | 3, f: ShapeFunction): void {
  const w = s.wasm;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const x = w.exports as any;
  let made = installed.get(s);
  if (!made) installed.set(s, (made = new Map()));
  let pointer = made.get(name);
  if (pointer === undefined) {
    const [one, two] = [reader(s), reader(s)];
    const run = (ctx: number, _count: number, values: number) => {
      try {
        const args = w.heap32u() as Uint32Array;
        const at = Number(values) >> 2;
        const [first, second] = [args[at], args[at + 1]];
        let far = 0;
        if (arity === 3) {
          const third = args[at + 2];
          const type = x.sqlite3_value_type(third);
          // 数でなければ、数と読める文字だけ（画面の値「:近さ」は文字で届く）
          far = type === 1 || type === 2 ? x.sqlite3_value_double(third) : type === TEXT ? numberOf(w.cstrToJs(x.sqlite3_value_text(third)) as string) : NaN;
        }
        const a = one(first);
        const b = a && two(second);
        const out = a && b && Number.isFinite(far) ? f(a, b, far) : null;
        if (out === null) x.sqlite3_result_null(ctx);
        else if (Number.isInteger(out)) x.sqlite3_result_int(ctx, out);
        else x.sqlite3_result_double(ctx, out);
      } catch (e) {
        s.capi.sqlite3_result_error_js(ctx as never, e as never);
      }
    };
    pointer = Number(w.installFunction("v(pip)", run as never));
    made.set(name, pointer);
  }
  const { SQLITE_UTF8, SQLITE_DETERMINISTIC } = s.capi;
  const code = s.capi.sqlite3_create_function(db.pointer as never, name, arity, (SQLITE_UTF8 | SQLITE_DETERMINISTIC) as never, 0 as never, pointer as never, 0 as never, 0 as never);
  if (code) throw new Error(`${name}: ${code}`);
}

const numberOf = (text: string): number => (text.trim() ? Number(text) : NaN);
