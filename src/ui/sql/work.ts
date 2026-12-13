// 作業データの操作（保存・開く・閉じる・最新にする）。表の一覧と SQL・SPARQL の読み方は store を見る。
import { status } from "../../core/esri.js";
import { el } from "../../core/util.js";
import { modal } from "../../core/esri.js";
import { S } from "../../core/data.js";
import * as cache from "../../sql/cache";
import { browserClient } from "../../sql/client";
import { AnalysisError } from "../../sql/engine";
import { readEsri } from "../../sql/esri-read";
import { loadSqlite } from "../../sql/load";
import { exportWork, importWork } from "../../work/file";
import { refreshWork } from "../../work/refresh";
import { type Work, type WorkTable, readThisSession, stamp, tablesOfWork, work, workLabel, workTable } from "../../work/store";
import * as st from "./state";

const fmt = (n: number) => n.toLocaleString("ja-JP");

function remember(w: Work): void {
  const known = { ...st.columnsOf.value };
  for (const t of w.tables.values()) known[t.name] = t.columns.filter((c) => c.name.toUpperCase() !== "SHAPE");
  st.columnsOf.value = known;
  if (!S.cfg) st.tables.value = tablesOfWork(w);
}

function download(name: string, bytes: Uint8Array, type: string): void {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

const fileStamp = (ms: number) => {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`;
};

/** 「作業データを保存…」: 入れる表を選び、作業データにない表はサーバーからまるごと読み、SQLite のファイルにする。 */
export async function saveWork(): Promise<void> {
  const list = st.tables.value;
  if (!list.length) {
    status("保存する表がない。先に設定ファイルを開く", "warn");
    return;
  }
  const current = work.value;
  const boxes = list.map((t) => {
    const saved = current ? workTable(t) : null;
    const input = el("input", { type: "checkbox", checked: Boolean(saved) || readThisSession.has(t.name), value: t.name }) as HTMLInputElement;
    const cond = st.conditions.value[t.name];
    const what = saved ? `作業データの ${fmt(saved.rows.length)} 行` : "サーバーからすべて取得";
    return [input, el("label", { class: "pick" }, input, el("code", { text: t.name }), ` ${t.title}`,
      el("span", { class: "note", text: ` … ${what}${!saved && cond ? `（読み込み条件 ${cond}）` : ""}` }))] as const;
  });
  const all = el("button", { type: "button", class: "small", text: "すべて選択", onclick: () => boxes.forEach(([i]) => { i.checked = true; }) });
  const none = el("button", { type: "button", class: "small", text: "すべて解除", onclick: () => boxes.forEach(([i]) => { i.checked = false; }) });
  const progress = el("p", { class: "note" });
  let cancelled = false;
  const ok = await modal("作業データを保存", [
    el("p", { text: "選択した表の行を SQLite のファイル（.sqlite）に保存。次回そのファイルを開くと、その表はサーバーから取得せずに続きを分析できる（「最新を取得」で変更された行のみ再取得）" }),
    el("p", { class: "note", text: "作業データにない表は、すべての列（形状は SHAPE の WKT）を読み込み条件のとおりに取得。業務データのファイルのため、置き場所に注意" }),
    el("div", { class: "bar left" }, all, none),
    el("div", { class: "pickList" }, ...boxes.map(([, l]) => l)),
    progress,
  ], [{ label: "取消", value: null }, { label: "保存", value: true, cls: "primary" }], async (_v: unknown, msg: HTMLElement) => {
    const names = boxes.filter(([i]) => i.checked).map(([i]) => i.value);
    if (!names.length) {
      msg.textContent = "表を 1 つ以上選択";
      return false;
    }
    await loadSqlite();
    const client = browserClient({ ignoreWork: true });
    const tables = new Map<string, WorkTable>();
    for (const name of names) {
      if (cancelled) throw new AnalysisError("取消");
      const t = list.find((x) => x.name === name)!;
      const saved = current ? workTable(t) : null;
      if (saved) {
        tables.set(name, saved);
        continue;
      }
      progress.textContent = `${name} を取得中…`;
      const condition = st.conditions.value[name] ?? "";
      const readAt = Date.now();
      const info = await client.layer(t.url, true);
      const got = await readEsri(client, t, condition, { shape: true, limit: st.tableLimit.value, cacheMinutes: st.cacheMinutes.value, cancelled: () => cancelled });
      tables.set(name, { name, title: t.title, kind: t.kind, url: t.url, where: t.where, roles: t.roles, condition, readAt, info, columns: got.columns, rows: got.rows });
    }
    progress.textContent = "ファイルを作成中…";
    const now = Date.now();
    const next: Work = { name: `作業データ_${fileStamp(now)}.sqlite`, savedAt: now, tables };
    const bytes = exportWork(next, S.fileName || "", now);
    download(next.name, bytes, "application/vnd.sqlite3");
    work.value = next;
    remember(next);
    return true;
  });
  cancelled = true;
  if (ok) status(`作業データを保存: ${workLabel(work.value!)}`);
}

/** 「作業データを開く…」のファイル。 */
export async function openWork(file: File): Promise<void> {
  try {
    await loadSqlite();
    const w = importWork(new Uint8Array(await file.arrayBuffer()), file.name);
    const list = st.tables.value;
    if (S.cfg && list.length) {
      // 設定ファイルの表と、名前と URL が合うものだけ使う
      const skipped = [...w.tables.values()].filter((t) => !list.some((x) => x.name === t.name && x.url.replace(/\/+$/, "").toLowerCase() === t.url.replace(/\/+$/, "").toLowerCase()));
      for (const t of skipped) w.tables.delete(t.name);
      if (skipped.length) status(`設定ファイルにない表は使用しない: ${skipped.map((t) => t.name).join("、")}`, "warn");
    }
    if (!w.tables.size) throw new AnalysisError("使用できる表がない");
    work.value = w;
    remember(w);
    cache.clear();
    status(`作業データを読み込み: ${workLabel(w)}。この表はサーバーから取得しない`);
  } catch (e) {
    status(`作業データの読み込みに失敗: ${(e as Error).message}`, "bad");
  }
}

export function closeWork(): void {
  work.value = null;
  if (!S.cfg) st.tables.value = [];
  status("作業データの使用を終了。表はサーバーから取得");
}

/** 「最新にする」: 作業データがあれば変わった行を読み直し、覚えた答えを忘れる。 */
export async function refresh(): Promise<void> {
  cache.clear();
  const w = work.value;
  if (!w) {
    status("取得済みの結果を破棄。次の実行でサーバーから再取得");
    return;
  }
  if (st.running.value) return;
  st.resetStop();
  st.running.value = true;
  st.error.value = "";
  try {
    const [next, done] = await refreshWork(browserClient({ ignoreWork: true }), w, {
      limit: st.tableLimit.value, cancelled: () => st.stopRequested(), progress: (name) => { st.progress.value = `${name} の最新を取得中…`; },
    });
    work.value = { ...next, savedAt: w.savedAt };
    remember(work.value);
    const parts = done.map((d) => d.how === "whole" ? `${d.name} はすべて ${fmt(d.rows)} 行` : `${d.name} は変更 ${fmt(d.read)} 行・削除 ${fmt(d.removed)} 行`);
    status(`作業データの最新を取得（${stamp(Date.now())}）: ${parts.join("、")}。ファイルに残すには「保存…」`);
  } catch (e) {
    st.error.value = `作業データの最新の取得に失敗: ${(e as Error).message}`;
  } finally {
    st.running.value = false;
    st.progress.value = "";
  }
}
