// ネットワーク図の描き方（比べるための試作）。今まで / 試作 A（今の図を直す）/ 試作 B（Cytoscape.js）。
// 「?graph=old|a|b」で開くか、図の上の「描き方（試作）」で切り替える。選んだものは表示の好みとして残す。
export type Engine = "old" | "a" | "b";
const KEY = "mikage.analysis.graphEngine";
const ok = (s: string | null): s is Engine => s === "old" || s === "a" || s === "b";
function initial(): Engine {
  try {
    const q = new URLSearchParams(location.search).get("graph");
    if (ok(q)) return q;
    const s = localStorage.getItem(KEY);
    if (ok(s)) return s;
  } catch { /* 読めなければ既定 */ }
  return "a";
}
export const eng: { now: Engine } = { now: initial() };
export function saveEngine(e: Engine): void {
  eng.now = e;
  try { localStorage.setItem(KEY, e); } catch { /* 残せなくてもよい */ }
}
