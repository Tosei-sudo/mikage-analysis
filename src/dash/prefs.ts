// ダッシュボードの一覧の好み（お気に入り・最近開いたもの・開いたときに出すもの）。このブラウザに残すのはダッシュボードの ID だけ。
import { signal } from "@preact/signals-react";
import { store } from "../core/util.js";

export const STORE_DASH = "mikage.analysis.dashboards";
/** 最近開いたものを覚える数。 */
export const RECENT_MAX = 12;

export interface DashPrefs {
  fav: string[];
  recent: string[];
  /** 開いたときに出すダッシュボード（"" はなし）。 */
  home: string;
}

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const ids = (v: unknown, max: number) => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === "string" && ID.test(x)))].slice(0, max) : []);

export function readPrefs(raw: string | null): DashPrefs {
  try {
    const v = JSON.parse(raw || "null") as Record<string, unknown> | null;
    if (!v || typeof v !== "object") return { fav: [], recent: [], home: "" };
    return { fav: ids(v.fav, 200), recent: ids(v.recent, RECENT_MAX), home: typeof v.home === "string" && ID.test(v.home) ? v.home : "" };
  } catch {
    return { fav: [], recent: [], home: "" };
  }
}

export const prefs = signal<DashPrefs>(readPrefs(store.get(STORE_DASH)));

function put(next: DashPrefs): void {
  prefs.value = next;
  store.set(STORE_DASH, next.fav.length || next.recent.length || next.home ? JSON.stringify(next) : null);
}

export function toggleFav(id: string): void {
  const p = prefs.peek();
  put({ ...p, fav: p.fav.includes(id) ? p.fav.filter((x) => x !== id) : [...p.fav, id] });
}

/** 開いた（最近の先頭に）。 */
export function touch(id: string): void {
  const p = prefs.peek();
  if (p.recent[0] === id) return;
  put({ ...p, recent: [id, ...p.recent.filter((x) => x !== id)].slice(0, RECENT_MAX) });
}

/** 開いたときに出すもの（同じ id でもう一度で外す）。 */
export function toggleHome(id: string): void {
  const p = prefs.peek();
  put({ ...p, home: p.home === id ? "" : id });
}

/** 消したダッシュボードを忘れる。 */
export function forget(id: string): void {
  const p = prefs.peek();
  if (!p.fav.includes(id) && !p.recent.includes(id) && p.home !== id) return;
  put({ fav: p.fav.filter((x) => x !== id), recent: p.recent.filter((x) => x !== id), home: p.home === id ? "" : p.home });
}
