// 見ている画面が、新しい版に気付く（保存・公開のあとも、開いたままの画面は古い構成のままなので）。版だけを聞くので軽い
// （MIKAGE の mikage/dashboards/version）。大画面（使い方が「大画面」か、全画面）では次の自動更新のときに黙って入れ替え、
// 手元では帯で知らせて、見ている人が選ぶ。編集中の人には together.ts が知らせる。前の MIKAGE（version がない）では何もしない。
import { effect, signal, untracked } from "@preact/signals-react";
import { away, returned } from "../core/link";
import { servedByMikage } from "../core/mikage";
import { currentView } from "../ui/views";
import * as api from "./api";
import { newerThan } from "./review";
import { same } from "./revisions";
import * as st from "./state";

const EVERY_MS = 5 * 60_000;
/** 続けて聞かない間隔（画面を行き来したとき）。 */
const REST_MS = 20_000;

export interface Newer {
  /** 見ているもの。 */
  id: string;
  /** 新しい版がある・確認用（ダッシュボード）がなくなった。 */
  what: "newer" | "gone";
  revision: number;
  user: string;
  at: number | null;
}
/** 帯で知らせる新しい版（null はなし）。 */
export const newer = signal<Newer | null>(null);

/** 見ている人が押さなくても入れ替えるか（だれも操作しない画面）。 */
const unattended = (): boolean => st.layout.peek().use === "wall" || Boolean(document.fullscreenElement);
const still = (): boolean => !st.editing.peek() && !st.viewing.peek() && !st.opening.peek() && !st.writing.peek();

/** 新しい版（なくなった確認用なら公開中）を開く。 */
export const take = (n: Newer): Promise<boolean> => {
  const it = st.item.peek();
  return st.openSame(n.what === "gone" && it?.draftOf ? it.draftOf : n.id);
};

let last = 0;
/** 入れ替えた（知らせた）版（同じ版で開き直し続けない）。 */
let tried = "";
async function look(rest = 0): Promise<void> {
  const it = st.item.peek();
  if (!it?.id || !it.revision || !still() || away.peek() || !servedByMikage() || Date.now() - last < rest) return;
  last = Date.now();
  let told: api.Version;
  try {
    told = await api.version(it.id);
  } catch {
    return; // 前の MIKAGE・届かなかった
  }
  const now = st.item.peek();
  if (now?.id !== it.id || now.revision !== it.revision || !still()) return;
  // 確認用の申請・差し戻しは、版が変わらない
  if (told.asked !== undefined && !same(told.asked, now.asked ?? null)) st.takeAsked({ id: now.id, asked: told.asked });
  const what = newerThan(now, told);
  if (!what) {
    newer.value = null;
    return;
  }
  const n: Newer = { id: now.id, what, revision: told.revision ?? 0, user: told.updatedBy ?? "", at: told.updated ?? null };
  const key = `${n.id}\n${what}\n${n.revision}`;
  if (unattended() && key !== tried && (what === "newer" || now.draftOf)) {
    tried = key;
    await take(n);
  } else newer.value = n;
}

/** 新しい版を見に行き始める（ページのはじめに 1 度だけ呼ぶ）。 */
export function watchVersion(): void {
  // 別のもの・新しい版を開いた、編集を始めた: 知らせを消す
  effect(() => {
    void st.item.value?.id;
    void st.item.value?.revision;
    void st.editing.value;
    newer.value = null;
  });
  // 全部を読み直したとき（「更新」・自動更新・つなぎ直したとき）。開いた直後は、読んだばかりなので聞かない
  let opened: unknown = null;
  effect(() => {
    void st.asked.value;
    const it = untracked(() => st.item.value);
    if (it?.id !== opened) opened = it?.id;
    else void untracked(() => look());
  });
  effect(() => { if (returned.value) void untracked(() => look()); });
  document.addEventListener("visibilitychange", () => { if (!document.hidden && currentView.peek() === "dashboard") void look(REST_MS); });
  setInterval(() => { if (!document.hidden && currentView.peek() === "dashboard") void look(REST_MS); }, EVERY_MS);
}
