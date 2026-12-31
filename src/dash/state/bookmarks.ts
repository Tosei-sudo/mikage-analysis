// 条件の組と、共有のリンク。
import { batch } from "@preact/signals-react";
import { status } from "../../core/esri";
import { S } from "../../core/data";
import { type Selection, notWhere } from "../link";
import { type Bookmark, type BookmarkSel, MAX_BOOKMARKS, paramsOf, portOf, shareUrl } from "../model";
import { crossDims } from "../cross";
import { homeId } from "../review";
import { isPeriod } from "../period";
import { item, layout, editing, values, selections, period, sessionMarks, params, linkIdOf, PERIOD_KEY, panelById } from "./core";
import { change } from "./history";
import { full } from "./answers";
import { selectorSelection, selectorLinkValues } from "./selectors";
import { relink } from "./load";
import { setValues } from "./values";
import { whereFor, wordsFor } from "./select";

// ---- 共有 ----------------------------------------------------------------------------------------------

export const sharePort = () => portOf(S.cfg?.raw);

/** 今見ているもの（published は、確認用でも公開中のもの）を、今の値のまま開くリンク。 */
export function shareLink(withValues = true, published = false): string {
  const it = item.peek();
  const span = period.peek();
  const own: Record<string, string> = span && span !== (layout.peek().period ?? "") && !params.peek().some((x) => x.name === PERIOD_KEY) ? { [PERIOD_KEY]: span } : {};
  return it?.id ? shareUrl(published ? homeId(it) : linkIdOf(it), sharePort(), withValues ? { ...selectorLinkValues(), ...own, ...values.peek() } : {}) : "";
}

// ---- 条件の組 ------------------------------------------------------------------------------------------

const plain = (v: unknown): v is string | number | null => v === null || typeof v === "string" || (typeof v === "number" && Number.isFinite(v));

/** 今の共通の条件・選択・期間（地図の範囲の絞り込みは除く）。 */
export function bookmarkNow(name: string): Bookmark {
  const sels: BookmarkSel[] = selections.peek().flatMap((x): BookmarkSel[] => {
    if (x.pick) return [{ panel: x.panel, pick: x.pick }];
    if (!x.dims.length || !x.tuples.length || !x.tuples.every((t) => t.every(plain))) return [];
    return [{ panel: x.panel, dims: x.dims, tuples: x.tuples as BookmarkSel["tuples"], ...(x.not ? { not: true } : {}), label: x.label }];
  });
  const vals = Object.fromEntries(Object.entries(values.peek()).filter(([, v]) => v !== ""));
  return { name, values: vals, sels, ...(period.peek() ? { period: period.peek() } : {}) };
}

/** 今の条件に名前を付けて残す（編集中はダッシュボードに。見ているときはこの画面を閉じるまで）。 */
export function addBookmark(name: string): void {
  const n = name.trim().slice(0, 80);
  if (!n) return;
  const b = bookmarkNow(n);
  if (editing.peek()) {
    const list = (layout.peek().bookmarks ?? []).filter((x) => x.name !== n);
    change({ ...layout.peek(), bookmarks: [...list, b].slice(-MAX_BOOKMARKS) });
    status(`条件の組「${n}」を追加（保存が必要）`);
  } else {
    sessionMarks.value = [...sessionMarks.peek().filter((x) => x.name !== n), b].slice(-MAX_BOOKMARKS);
    status(`条件の組「${n}」を追加（この画面を閉じるまで有効。登録は作成者が編集で実行）`);
  }
}

export function removeBookmark(name: string, session: boolean): void {
  if (session) sessionMarks.value = sessionMarks.peek().filter((x) => x.name !== name);
  else if (editing.peek()) change({ ...layout.peek(), bookmarks: (layout.peek().bookmarks ?? []).filter((x) => x.name !== name) });
}

/** 条件の組を当てはめる（共通の条件・選択・期間を、組のとおりに。組にない共通の条件は空に）。 */
export function applyBookmark(b: Bookmark, run = true, done = `条件の組「${b.name}」`): void {
  const l = layout.peek();
  const sels: Selection[] = [];
  for (const x of b.sels) {
    const p = panelById(x.panel, l.panels);
    if (!p?.data) continue;
    if (x.pick) {
      const y = selectorSelection(p, x.pick);
      if (y) sels.push(y);
      continue;
    }
    if (!x.dims?.length || !x.tuples?.length) continue;
    const key = l.data.find((d) => d.name === p.data)?.key ?? "";
    // クロス集計表: 行・列を変えたあとの組は、値の並びが合わないので当てはめない
    if (p.kind === "cross" && (!p.cross || crossDims(p.cross).join("\u0001") !== x.dims.join("\u0001"))) continue;
    const where = whereFor(p, x.dims, x.tuples);
    sels.push({
      panel: p.id, data: p.data, dims: x.dims, tuples: x.tuples, where: x.not ? notWhere(where) : where,
      label: x.label || `${x.not ? "除外: " : ""}${wordsFor(p, x.dims, x.tuples, key)}`, ...(x.not ? { not: true } : {}),
    });
  }
  const next = Object.fromEntries(paramsOf(l.panels, l.params).map((x) => [x.name, b.values[x.name] ?? ""]));
  batch(() => {
    selections.value = sels;
    if (period.peek() && b.period && isPeriod(b.period)) period.value = b.period;
  });
  full.clear();
  if (!run) {
    values.value = { ...values.peek(), ...next };
    return;
  }
  setValues(next);
  relink();
  status(done);
}
