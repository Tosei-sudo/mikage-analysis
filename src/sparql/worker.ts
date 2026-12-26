// SPARQL のワーカー（Oxigraph）。重い問いで画面が止まらないように、また「取消」でワーカーごと止められるように、別のスレッドで動かす。
// wasm はメインのスレッドがコンパイルして渡す（このファイルはビルドで別の部品になる）。
import { initSync, Store } from "oxigraph/web.js";
import { plainAnswer } from "./terms";

export type Request =
  | { id: number; op: "init"; module: WebAssembly.Module }
  | { id: number; op: "load"; nt: string[] }
  | { id: number; op: "query"; text: string; form: "select" | "ask" | "construct" | "describe"; limit: number };
export type Answer = { id: number; ok: true; value: unknown } | { id: number; ok: false; error: string };

let store: Store | null = null;

function run(m: Request): unknown {
  if (m.op === "init") {
    initSync({ module: m.module });
    store = new Store();
    return true;
  }
  if (!store) throw new Error("SPARQL の準備中");
  if (m.op === "load") {
    store = new Store();
    if (m.nt.length) store.load(m.nt, { format: "application/n-triples", no_transaction: true, lenient: true });
    return store.size;
  }
  return plainAnswer(store.query(m.text), m.form, m.limit);
}

self.onmessage = (e: MessageEvent<Request>) => {
  const m = e.data;
  let answer: Answer;
  try {
    answer = { id: m.id, ok: true, value: run(m) };
  } catch (err) {
    answer = { id: m.id, ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  (self as unknown as Worker).postMessage(answer);
};
