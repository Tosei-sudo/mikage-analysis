// 記事の写真: 窓口から読んだ絵（このページのメモリの中だけ）。同じ写真は 1 回だけ読む。貼り付けた写真は、送る前から出す。
import { useEffect, useState } from "react";
import { ask, call } from "./api";

export interface Picture { url: string; why: string }

/** 同時に頼む数・覚えておく数。 */
const AT_ONCE = 4;
const KEEP = 150;
const store = new Map<string, Promise<string>>();
const queue: (() => void)[] = [];
let busy = 0;

/** 絵を頼む順番待ち（同時に 4 つまで）。 */
export async function inTurn<T>(work: () => Promise<T>): Promise<T> {
  if (busy >= AT_ONCE) await new Promise<void>((go) => queue.push(go));
  busy++;
  try {
    return await work();
  } finally {
    busy--;
    queue.shift()?.();
  }
}
async function read(id: string): Promise<string> {
  const v = await inTurn(() => call<{ type: string; data: string }>(ask("figure", { id })));
  // （画像のほかの種類は、絵として開かない）
  const type = /^image\/(png|jpeg|gif)$/i.test(v.type) ? v.type : "image/png";
  return URL.createObjectURL(new Blob([Uint8Array.from(atob(v.data), (c) => c.charCodeAt(0))], { type }));
}
/** 覚えすぎたら、古いものから捨てる（出ている絵は、読み終えているので消えない）。 */
function trim(): void {
  for (const [id, p] of store) {
    if (store.size <= KEEP) return;
    store.delete(id);
    void p.then((url) => setTimeout(() => URL.revokeObjectURL(url), 60_000), () => {});
  }
}
function pictureOf(id: string): Promise<string> {
  let p = store.get(id);
  if (!p) {
    p = read(id);
    store.set(id, p);
    // 読めなかったものは、次に出すときにもう一度
    p.catch(() => store.delete(id));
    trim();
  }
  return p;
}
/** 貼り付けた写真を、送る前から出す。 */
export function putPicture(id: string, file: Blob): void {
  store.set(id, Promise.resolve(URL.createObjectURL(file)));
}

/** 写真 1 枚（読んでいる間は url も why も ""）。again を変えると、もう一度読む。 */
export function usePicture(id: string, again: unknown = 0): Picture {
  const [now, setNow] = useState<Picture>({ url: "", why: "" });
  useEffect(() => {
    let on = true;
    setNow({ url: "", why: "" });
    if (id) pictureOf(id).then((url) => { if (on) setNow({ url, why: "" }); }, (e: Error) => { if (on) setNow({ url: "", why: e.message }); });
    return () => { on = false; };
  }, [id, again]);
  return now;
}
