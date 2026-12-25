// 「クリック記録」: 表示の部品「画像を見る」と入力の部品「観測記録の作成」のあいだ（drawn.ts と同じ作り。2026-12-25）。
// 「画像を見る」は、見ている画像と押した点（後端 → 前端 → 側面 → 反対の側面。1〜4 点）を置き、「観測記録の作成」は、その画像の
// 記録・前後の画像の対象物・入力中の形（印）を置く。画像が同じ（ids に入る）ときだけ、互いのものを使う。
// 測るのも書くのも MIKAGE（mikage/input/obs_new/…）。DOM なし（キーの受け口を除く。単体テストが読む）。
import { signal } from "@preact/signals-react";
import { store } from "../core/util.js";

export type Place = [number, number];

/** 「画像を見る」で見ている画像。 */
export interface Scene {
  /** 頼むときの画像 ID（画像カタログの ID。QGIS のレイヤーは観測記録での ID）。 */
  id: string;
  name: string;
  catalog: string;
  time: number | null;
  /** 開いた画像の札（mikage/view/image_view/pixel に渡す）。 */
  handle: string;
}

/** 画像の上の印 1 つ（この画像の記録・前後の画像の対象物・AI の新規・入力中の形）。 */
export interface Mark {
  id: string;
  label: string;
  lon: number;
  lat: number;
  length: number | null;
  width: number | null;
  heading: number | null;
  /** 在・消失・不可（不在も消失の印）。 */
  state: "在" | "消失" | "不可";
  /** AI の結果と一致した対象物（確認不要の確信度以上か）。 */
  ai?: "sure" | "match";
  /** AI が見つけた外形（経度・緯度）。 */
  ring?: Place[] | null;
}

/** 「観測記録の作成」が今扱っている画像と、画像に重ねる印。 */
export interface Board {
  /** 画像 ID（結合画像はどのシーンの ID も）。 */
  ids: string[];
  records: Mark[];
  carried: Mark[];
  /** AI の結果のうち、どの対象物とも一致しないもの（id は結果の札）。 */
  found: Mark[];
  /** 不可範囲。 */
  areas: { ring: Place[]; unseen: string }[];
  /** 入力中の形（測った結果・開いている記録）。 */
  form: Mark | null;
  /** フォームを開いた印の ID（その印の上を押しても、開き直さずに点を置く）。 */
  open: string;
}

/** 置いた点。done: 点数だけ置いた・「決める」を押した（「観測記録の作成」が測る）。 */
export interface Placed {
  scene: Scene;
  points: Place[];
  done: boolean;
}

/** 画面にある「観測記録の作成」（パネルの id。先頭が受ける）。 */
export const takers = signal<string[]>([]);
/** 「クリック記録」が入か。 */
export const clicking = signal(false);
/** 記録したい画像（「画像を見る」で「クリック記録」を入れて見ている画像）。 */
export const asked = signal<Scene | null>(null);
export const placed = signal<Placed | null>(null);
export const board = signal<Board | null>(null);
/** 画像の上の印を押した（n は押すたびに増える）。 */
export const pressed = signal<{ id: string; carried: boolean; n: number } | null>(null);
/** 「画像で見る」（n は押すたびに増える）。 */
export const goTo = signal<{ lon: number; lat: number; length: number | null; n: number } | null>(null);

const KEY = "mikage.analysis.recordPoints";
export const MOST = 4;
/** 点数の言葉（観測記録のドックと同じ）。 */
export const COUNTS: [number, string][] = [[1, "1 点（場所）"], [2, "2 点（後端 → 前端）"], [3, "3 点（＋側面）"], [4, "4 点（＋両側面）"]];
const ORDER = ["後端", "前端", "側面", "反対の側面"];
export const readCount = (raw: string | null): number => (COUNTS.some(([n]) => String(n) === raw) ? Number(raw) : 3);
/** 1 つの対象物を何点で測るか（表示の好みとして覚える）。 */
export const count = signal(readCount(store.get(KEY)));
export function setCount(n: number): void {
  if (n === count.peek() || !COUNTS.some(([k]) => k === n)) return;
  count.value = n;
  store.set(KEY, String(n));
  const p = placed.peek();
  if (p && !p.done && p.points.length >= n) placed.value = { ...p, done: true };
}

/** 点の名前（1 点だけなら「場所」）。 */
export const pointName = (i: number, of: number): string => (of === 1 ? "場所" : ORDER[i] ?? "");

/** 「画像を見る」の案内。 */
export function hintOf(p: Placed | null, n: number): string {
  const at = p && !p.done ? p.points.length : 0;
  const keys = at ? `（${at > 1 || n > 1 ? "Enter でここまで・" : ""}Esc で 1 点戻す）` : "";
  return `${at + 1}/${n} ${pointName(at, n)}をクリック${keys}${p?.done ? "（測り直し）" : ""}`;
}

export const isFor = (b: Board | null, scene: Scene | null): boolean => Boolean(b && scene && b.ids.includes(scene.id));

/** 画像の上を押した（点を 1 つ置く。前の点が済んでいれば新しく置き始める）。 */
export function put(scene: Scene, at: Place): void {
  const p = placed.peek();
  const points = p && !p.done && p.scene.id === scene.id ? [...p.points, at] : [at];
  placed.value = { scene, points, done: points.length >= count.peek() };
}

/** 置いた点だけで決める（Enter・「ここまで」）。 */
export function settle(): boolean {
  const p = placed.peek();
  if (!p || p.done || !p.points.length) return false;
  placed.value = { ...p, done: true };
  return true;
}

/** 最後の 1 点を戻す（Esc・Backspace）。 */
export function back(): boolean {
  const p = placed.peek();
  if (!p || p.done || !p.points.length) return false;
  const points = p.points.slice(0, -1);
  placed.value = points.length ? { ...p, points } : null;
  return true;
}

let presses = 0;
export const press = (id: string, carried: boolean): void => { pressed.value = { id, carried, n: ++presses }; };
export const look = (m: { lon: number; lat: number; length: number | null }): void => { goTo.value = { lon: m.lon, lat: m.lat, length: m.length, n: ++presses }; };

/** 「クリック記録」を切る・「画像を見る」を閉じた。 */
export function stop(): void {
  clicking.value = false;
  asked.value = null;
  const p = placed.peek();
  if (p && !p.done) placed.value = null;
}

/** 「観測記録の作成」が出た・閉じた。 */
export function take(id: string): () => void {
  takers.value = [...takers.peek().filter((x) => x !== id), id];
  return () => {
    const first = takers.peek()[0] === id;
    takers.value = takers.peek().filter((x) => x !== id);
    if (first) {
      board.value = null;
      placed.value = null;
      pressed.value = null;
    }
    if (!takers.peek().length) stop();
  };
}

/**
 * 印の外形（中心からの東・北 m の並び）: 後端 → 前端の線と、幅があれば四角。長さか向きがなければ null（点で描く）。
 */
export function outlineOf(m: Pick<Mark, "length" | "width" | "heading">): { rear: Place; front: Place; box: Place[] | null } | null {
  if (m.length === null || !(m.length > 0) || m.heading === null) return null;
  const a = (m.heading * Math.PI) / 180;
  const along: Place = [(Math.sin(a) * m.length) / 2, (Math.cos(a) * m.length) / 2];
  const rear: Place = [-along[0], -along[1]];
  if (m.width === null || !(m.width > 0)) return { rear, front: along, box: null };
  const side: Place = [(Math.cos(a) * m.width) / 2, (-Math.sin(a) * m.width) / 2];
  const at = (p: Place, k: number): Place => [p[0] + side[0] * k, p[1] + side[1] * k];
  return { rear, front: along, box: [at(rear, 1), at(along, 1), at(along, -1), at(rear, -1)] };
}

// Enter でここまで・Esc と Backspace で 1 点戻す（点を置いている間だけ。文字を入れている欄・窓・メニューのものは受けない）
if (typeof window !== "undefined") {
  window.addEventListener("keydown", (e) => {
    if (!clicking.peek() || !["Enter", "Escape", "Backspace"].includes(e.key) || e.isComposing) return;
    const p = placed.peek();
    if (!p || p.done || document.querySelector("[role=dialog],[role=menu],[role=listbox]")) return;
    if (e.key !== "Escape" && (e.target as HTMLElement | null)?.closest?.("input,textarea,select,button,[contenteditable=true]")) return;
    if (e.key === "Enter" ? settle() : back()) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  }, true);
}
