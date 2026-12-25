// メインのスレッドから SPARQL のワーカーを使う。wasm ははじめて使うときに読んでコンパイルし、ワーカーへ渡す。
import WASM from "oxigraph/web_bg.wasm?url";
import SparqlWorker from "./worker?worker";
import type { Answer, Request } from "./worker";
import { partFile, workerError } from "../core/parts";

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };
type Op = Request extends infer R ? (R extends { id: number } ? Omit<R, "id"> : never) : never;

export class Cancelled extends Error {
  constructor() {
    super("取消");
  }
}

let module: Promise<WebAssembly.Module> | null = null;
let worker: Worker | null = null;
let ready: Promise<unknown> | null = null;
let next = 1;
const pending = new Map<number, Pending>();
/** いまワーカーに入っているデータの印（同じなら読み込み直さない）。 */
let loadedKey: string | null = null;

function send(op: Op, transfer: Transferable[] = []): Promise<unknown> {
  const w = worker!;
  const id = next++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    w.postMessage({ ...op, id }, transfer);
  });
}

function start(): Promise<unknown> {
  if (worker && ready) return ready;
  module ??= WebAssembly.compileStreaming(partFile(WASM)).catch((e) => { module = null; stop(); throw e; });
  const w = new SparqlWorker();
  worker = w;
  loadedKey = null;
  w.onmessage = (e: MessageEvent<Answer>) => {
    const p = pending.get(e.data.id);
    if (!p) return;
    pending.delete(e.data.id);
    if (e.data.ok) p.resolve(e.data.value);
    else p.reject(new Error(e.data.error));
  };
  w.onerror = (e) => {
    const why = workerError("SPARQL の処理", e);
    for (const p of pending.values()) p.reject(why);
    pending.clear();
    stop();
  };
  ready = module.then((m) => send({ op: "init", module: m }));
  return ready;
}

/** ワーカーを止める（「取消」。次の問いで作り直し、データも読み込み直す）。 */
export function stop(): void {
  worker?.terminate();
  worker = null;
  ready = null;
  loadedKey = null;
  for (const p of pending.values()) p.reject(new Cancelled());
  pending.clear();
}

/** データ（N-Triples。いくつかに分けた文字）を入れる。key が前と同じなら入れ直さない。戻り値はトリプルの数（入れ直さなければ null）。 */
export async function load(key: string, nt: () => string[]): Promise<number | null> {
  await start();
  if (loadedKey === key) return null;
  loadedKey = null;
  const n = (await send({ op: "load", nt: nt() })) as number;
  loadedKey = key;
  return n;
}

export async function query(text: string, form: "select" | "ask" | "construct" | "describe", limit: number): Promise<unknown> {
  await start();
  return send({ op: "query", text, form, limit });
}

/** いま問いを実行しているか（「取消」でワーカーを止めるか）。 */
export const busy = () => pending.size > 0;
