// 「外形の入力」の絵: 今の記録と、次に囲む記録のまわりを、先に MIKAGE から取っておく（mikage/view/obs_flow/chip。画像を MIKAGE が GDAL で切り出す）。
// 絵はメモリだけに持ち、並びから遠くなったら捨てる。
import { signal } from "@preact/signals-react";
import { MIKAGE_GONE } from "../core/mikage";
import { type ViewQuery, viewBlob } from "../dash/views";

/** 絵が写す範囲（切り出しの中心からの m）。 */
export interface Seen { x: number; y: number; w: number; h: number }
export interface Pic { url: string; seen: Seen; key: string }
/** key: 同じ絵かを比べる鍵、id: 何の絵か（同じ id の新しい絵が届くまでは、前の絵を出しておく）。 */
export interface Want { id: string; key: string; q: ViewQuery; seen: Seen }

export const pics = signal<ReadonlyMap<string, Pic>>(new Map());
/** 先の絵は 2 つずつ（今の記録の絵は、待たせずに頼む）。 */
const AT_ONCE = 2;
let wants: Want[] = [];
const asking = new Map<string, string>();
/** 絵を取れなかった: 読めない（画像の記録として飛ばす）か、MIKAGE に届かなかった（つながったら頼み直す）。 */
let failed = (_id: string, _why: string): void => {};
let read = (_id: string): void => {};

export function onPictures(use: { failed: typeof failed; read: typeof read }): void {
  ({ failed, read } = use);
}
/** 要る絵（先頭が今の記録。前から順に頼む）と、捨てない絵。 */
export function want(list: Want[], keep: ReadonlySet<string>): void {
  wants = list;
  const gone = [...pics.peek()].filter(([id]) => !keep.has(id));
  if (gone.length) {
    const next = new Map(pics.peek());
    for (const [id, p] of gone) { URL.revokeObjectURL(p.url); next.delete(id); }
    pics.value = next;
  }
  pump();
}
function pump(): void {
  wants.forEach((w, i) => {
    if (pics.peek().get(w.id)?.key === w.key || asking.get(w.id) === w.key || (i && asking.size >= AT_ONCE)) return;
    asking.set(w.id, w.key);
    void ask(w);
  });
}
async function ask(w: Want): Promise<void> {
  let blob: Blob | null = null;
  let why = "";
  try {
    blob = await viewBlob("obs_flow", "chip", w.q);
  } catch (e) {
    why = (e as Error).message;
  }
  // 頼んだあとに、別の広さを頼み直した: 遅れて届いた方は使わない
  if (asking.get(w.id) !== w.key) return;
  asking.delete(w.id);
  const still = wants.some((x) => x.id === w.id);
  if (blob && still) {
    const old = pics.peek().get(w.id);
    pics.value = new Map(pics.peek()).set(w.id, { url: URL.createObjectURL(blob), seen: w.seen, key: w.key });
    if (old) setTimeout(() => URL.revokeObjectURL(old.url), 1000);
    read(w.id);
  } else if (!blob) {
    wants = wants.filter((x) => x.id !== w.id);
    if (why !== MIKAGE_GONE) failed(w.id, why);
  }
  pump();
}
