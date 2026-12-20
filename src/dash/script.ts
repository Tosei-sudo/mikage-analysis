// パネルの式（JavaScript）を閉じた場所で動かす。
// 閉じた場所 = 見えない iframe（sandbox="allow-scripts"、別の起点。このページ・localStorage・MIKAGE に触れない）の中のワーカー。
// iframe の CSP で外への通信（fetch・WebSocket・画像）を止める。止まらない式は親が時間で打ち切る（ワーカーごと捨てる）。
// 式が返した文字は文字として出す（HTML にしない）。色は CSS の色として読めるものだけ使う。
import type { SqlValue } from "@sqlite.org/sqlite-wasm";

/** 1 回の式の時間の上限（ミリ秒）。 */
export const SCRIPT_MS = 3000;
/** 式が返す行の上限。 */
const MAX_ROWS = 200_000;

/** 式の誤り（行は式の中の行）。 */
export class ScriptError extends Error {}

export type Row = Record<string, unknown>;

/** 見た目（式の style が返したものを確かめたあと）。 */
export interface Look {
  text?: string;
  sub?: string;
  label?: string;
  color?: string;
  background?: string;
  size?: number;
  opacity?: number;
  /** 地図の面をこの色（透明度込み）で塗り、枠を描かない（雲量の格子）。 */
  fill?: string;
  cells?: Record<string, { text?: string; color?: string; background?: string }>;
}

// ワーカーの中で動くもの（式の前に置く道具と、式の読み込み・実行）。文字列のまま iframe に渡す。
const WORKER = String.raw`
const num = (v, digits) => {
  const n = typeof v === "number" ? v : Number(v);
  if (v === null || v === undefined || v === "" || !Number.isFinite(n)) return "";
  return n.toLocaleString("ja-JP", digits === undefined ? { maximumFractionDigits: 3 } : { minimumFractionDigits: digits, maximumFractionDigits: digits });
};
const pad = (n, w = 2) => String(n).padStart(w, "0");
const date = (v, format = "YYYY-MM-DD") => {
  let d = null;
  if (typeof v === "number") d = new Date(v);
  else if (typeof v === "string" && v.trim()) {
    const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(v);
    d = m ? new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)) : new Date(v);
    if (m) return format.replace(/YYYY|MM|DD|HH|mm|ss/g, (k) => ({ YYYY: m[1], MM: m[2], DD: m[3], HH: m[4] || "00", mm: m[5] || "00", ss: m[6] || "00" })[k]);
  }
  if (!d || isNaN(d.getTime())) return "";
  return format.replace(/YYYY|MM|DD|HH|mm|ss/g, (k) => ({ YYYY: d.getFullYear(), MM: pad(d.getMonth() + 1), DD: pad(d.getDate()), HH: pad(d.getHours()), mm: pad(d.getMinutes()), ss: pad(d.getSeconds()) })[k]);
};
const hex = (c) => { const m = /^#?([0-9a-f]{6})$/i.exec(c); return m ? [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16)) : null; };
const scale = (v, min, max, colors = ["#84b9f3", "#0e3d7e"]) => {
  const n = Number(v);
  if (!Number.isFinite(n) || !colors.length) return colors[0] || "";
  const t = max === min ? 0 : Math.min(1, Math.max(0, (n - min) / (max - min)));
  if (colors.length === 1) return colors[0];
  const f = t * (colors.length - 1);
  const i = Math.min(colors.length - 2, Math.floor(f));
  const [a, b] = [hex(colors[i]), hex(colors[i + 1])];
  if (!a || !b) return colors[Math.round(f)];
  const k = f - i;
  return "#" + a.map((x, j) => Math.round(x + (b[j] - x) * k).toString(16).padStart(2, "0")).join("");
};
const PALETTE = ["#2f6fdb", "#e0732c", "#2f9e6e", "#c2417a", "#7b5cd6", "#b08a1e", "#1f9bb0", "#8c95a6"];
const palette = (i) => PALETTE[((Math.trunc(Number(i)) || 0) % PALETTE.length + PALETTE.length) % PALETTE.length];
const plain = (v) => {
  if (v === null || v === undefined) return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "bigint") return Number(v);
  if (v instanceof Date) return isNaN(v.getTime()) ? null : v.toISOString();
  if (v instanceof Uint8Array) return v;
  try { return JSON.stringify(v); } catch { return String(v); }
};
const plainLook = (v) => {
  if (v === null || v === undefined || typeof v !== "object") return typeof v === "string" ? { color: v } : null;
  const out = {};
  for (const k of ["text", "sub", "label", "color", "background"]) if (v[k] !== undefined && v[k] !== null) out[k] = String(v[k]);
  for (const k of ["size", "opacity"]) if (typeof v[k] === "number") out[k] = v[k];
  if (v.cells && typeof v.cells === "object") {
    out.cells = {};
    for (const [c, x] of Object.entries(v.cells)) {
      if (x === null || x === undefined) continue;
      out.cells[c] = typeof x === "object" ? Object.fromEntries(["text", "color", "background"].filter((k) => x[k] !== undefined && x[k] !== null).map((k) => [k, String(x[k])])) : { text: String(x) };
    }
  }
  return out;
};
const where = (e) => {
  const m = /式:(\d+):(\d+)/.exec(String(e && e.stack || ""));
  return m ? "（" + Math.max(1, Number(m[1]) - 2) + " 行目）" : "";
};
onmessage = (e) => {
  const job = e.data;
  let fns;
  try {
    fns = new Function("num", "date", "scale", "palette", job.code + "\n;return { transform: typeof transform === \"function\" ? transform : null, style: typeof style === \"function\" ? style : null };\n//# sourceURL=式")(num, date, scale, palette);
  } catch (err) {
    postMessage({ error: "式の書き方に誤り" + where(err) + ": " + (err && err.message || err) });
    return;
  }
  try {
    if (job.op === "transform") {
      if (!fns.transform) return postMessage({ rows: null });
      const out = fns.transform(job.rows);
      if (!Array.isArray(out)) return postMessage({ error: "transform は行の配列を返す（return rows.map(…) など）" });
      const columns = [];
      const seen = new Set();
      const rows = [];
      for (const r of out.slice(0, ${MAX_ROWS})) {
        if (!r || typeof r !== "object") continue;
        for (const k of Object.keys(r)) if (!seen.has(k) && columns.length < 200) { seen.add(k); columns.push(k); }
        rows.push(r);
      }
      postMessage({ columns, rows: rows.map((r) => columns.map((c) => plain(r[c]))), cut: out.length > ${MAX_ROWS} });
    } else {
      if (!fns.style) return postMessage({ looks: null });
      postMessage({ looks: job.items.map((x) => plainLook(fns.style(x))) });
    }
  } catch (err) {
    postMessage({ error: "式の実行に失敗" + where(err) + ": " + (err && err.message || err) });
  }
};
`;

// iframe の中（親からの頼みごとにワーカーを作り、答えを親へ返す。打ち切りの頼みでワーカーを捨てる）。
const FRAME = `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Pol${""}icy" content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; worker-src blob:">
<script>
const code = ${JSON.stringify(WORKER)};
const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
const jobs = new Map();
onmessage = (e) => {
  if (e.source !== parent) return;
  const m = e.data;
  if (m.kill) { const w = jobs.get(m.id); if (w) { w.terminate(); jobs.delete(m.id); } return; }
  const w = new Worker(url);
  jobs.set(m.id, w);
  const done = (v) => { if (!jobs.has(m.id)) return; jobs.delete(m.id); w.terminate(); parent.postMessage({ id: m.id, ...v }, "*"); };
  w.onmessage = (r) => done(r.data);
  w.onerror = (err) => { err.preventDefault(); done({ error: "式の実行に失敗: " + (err.message || "") }); };
  w.postMessage(m.job);
};
parent.postMessage({ ready: true }, "*");
</script>`;

let frame: HTMLIFrameElement | null = null;
let ready: Promise<void> | null = null;
let seq = 0;
const waiting = new Map<number, (v: Record<string, unknown>) => void>();

function sandbox(): Promise<HTMLIFrameElement> {
  if (frame && ready) return ready.then(() => frame!);
  const f = document.createElement("iframe");
  f.setAttribute("sandbox", "allow-scripts");
  f.setAttribute("aria-hidden", "true");
  f.tabIndex = -1;
  f.title = "式";
  f.style.cssText = "position:absolute;width:0;height:0;border:0;visibility:hidden";
  frame = f;
  ready = new Promise<void>((resolve) => {
    const on = (e: MessageEvent) => {
      if (e.source !== f.contentWindow) return;
      const v = e.data as { ready?: boolean; id?: number };
      if (v?.ready) return resolve();
      if (typeof v?.id === "number") {
        waiting.get(v.id)?.(v as Record<string, unknown>);
        waiting.delete(v.id);
      }
    };
    window.addEventListener("message", on);
  });
  f.srcdoc = FRAME;
  document.body.appendChild(f);
  return ready.then(() => f);
}

async function ask(job: Record<string, unknown>): Promise<Record<string, unknown>> {
  const f = await sandbox();
  const id = ++seq;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      waiting.delete(id);
      f.contentWindow?.postMessage({ id, kill: true }, "*");
      reject(new ScriptError(`式が ${SCRIPT_MS / 1000} 秒で終わらないため中止（くり返しの終わりを確認）`));
    }, SCRIPT_MS);
    waiting.set(id, (v) => {
      clearTimeout(timer);
      if (typeof v.error === "string") reject(new ScriptError(v.error));
      else resolve(v);
    });
    f.contentWindow?.postMessage({ id, job }, "*");
  });
}

/** 行（列の名前 → 値）にする。 */
export const rowObjects = (columns: string[], rows: SqlValue[][]): Row[] => rows.map((r) => Object.fromEntries(columns.map((c, i) => [c, r[i]])));

/** 式に transform・style があるか（書いていなければ動かさない）。 */
export const hasFunction = (code: string, name: "transform" | "style") => new RegExp(`\\bfunction\\s+${name}\\b|\\b(const|let|var)\\s+${name}\\s*=`).test(code);

/** 値の変更（transform(rows)）。transform がなければ null。 */
export async function transform(code: string, columns: string[], rows: SqlValue[][]): Promise<{ columns: string[]; rows: SqlValue[][]; cut: boolean } | null> {
  if (!code.trim() || !hasFunction(code, "transform")) return null;
  const v = await ask({ op: "transform", code, rows: rowObjects(columns, rows) });
  if (!v.columns) return null;
  return { columns: v.columns as string[], rows: v.rows as SqlValue[][], cut: Boolean(v.cut) };
}

/** 見た目（style(x) を items のそれぞれに）。style がなければ null。 */
export async function style(code: string, items: unknown[]): Promise<(Look | null)[] | null> {
  if (!code.trim() || !hasFunction(code, "style") || !items.length) return null;
  const v = await ask({ op: "style", code, items });
  return Array.isArray(v.looks) ? (v.looks as unknown[]).map(cleanLook) : null;
}

const color = (v: unknown): string | undefined => (typeof v === "string" && v.length <= 60 && typeof CSS !== "undefined" && CSS.supports("color", v) ? v : undefined);
const text = (v: unknown, max = 200): string | undefined => (typeof v === "string" ? v.slice(0, max) : undefined);
const within = (v: unknown, lo: number, hi: number): number | undefined => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : undefined);

/** 式の答え → 使えるところだけ（色は CSS の色、文字は長さを切る）。 */
export function cleanLook(v: unknown): Look | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const out: Look = {};
  const put = <K extends keyof Look>(k: K, x: Look[K] | undefined) => { if (x !== undefined) out[k] = x; };
  put("text", text(o.text));
  put("sub", text(o.sub));
  put("label", text(o.label, 60));
  put("color", color(o.color));
  put("background", color(o.background));
  put("size", within(o.size, 1, 40));
  put("opacity", within(o.opacity, 0, 1));
  if (o.cells && typeof o.cells === "object") {
    const cells: NonNullable<Look["cells"]> = {};
    for (const [k, c] of Object.entries(o.cells as Record<string, Record<string, unknown>>)) {
      const cell = { text: text(c?.text), color: color(c?.color), background: color(c?.background) };
      const kept = Object.fromEntries(Object.entries(cell).filter(([, x]) => x !== undefined));
      if (Object.keys(kept).length) cells[k] = kept;
    }
    if (Object.keys(cells).length) out.cells = cells;
  }
  return Object.keys(out).length ? out : null;
}

/** 式の手本（パネルの種類ごと）。 */
export const SCRIPT_EXAMPLES: Record<string, string> = {
  number: `// 値の変更: 行を受け取り、行を返す（列を足す・値を直す・並べ替える）
// function transform(rows) {
//   return rows.map((r) => ({ ...r, 割合: r.件数 / r.全体 * 100 }));
// }

// 見た目: x = { value, reference, rows }
function style(x) {
  if (x.value >= 100) return { color: "#c22b2b", sub: "多い" };
  return { text: num(x.value, 0) + " 件" };
}`,
  table: `// 見た目: 行ごと（r は列の名前 → 値）
function style(r) {
  if (r.状態 === "未確認") return { background: "#fff4d6", cells: { 状態: { color: "#c22b2b" } } };
}`,
  chart: `// 見た目: 棒・点ごと（x = { x, y, series, row }）
function style(x) {
  return { color: x.y >= 10 ? "#c22b2b" : "#2f6fdb", label: num(x.y) };
}`,
  map: `// 見た目: 行ごと（r は列の名前 → 値）
function style(r) {
  return { color: scale(r.件数, 0, 50, ["#84b9f3", "#c22b2b"]), size: 6, label: r.名前 };
}`,
};
