// 保存・複製・前の版・共有・削除。
import { batch, signal } from "@preact/signals-react";
import { status } from "../../core/esri";
import * as api from "../api";
import { type DashItem, layoutValue, paramsOf } from "../model";
import { type Past, type Version, NO_CHANGES, changesText, describeChanges } from "../revisions";
import { type Member, canSave } from "../sharing";
import { type Publishing, backToPublished, homeId, newDraft, viaDraft } from "../review";
import { forget } from "../prefs";
import {
  renewId, setStored, sure, item, stored, viewing, layout, editing, dirty, practice, values, opening, selections, period, alone, said, nextId, syncHash,
  initialPeriod, versionOf, called, type Refused, refusedBy,
} from "./core";
import { clearHistory } from "./history";
import { initialSelections } from "./selectors";
import { relink } from "./load";
import { stopRuns } from "./run";
import { swap } from "./swap";
import { runAll } from "./refresh";
import { loadList, show, open, openSame, close, savePractice, cancelEdit } from "./open";

/** 今の編集を保存する形で（今の共通の条件の値が、はじめの値になる）。 */
export function versionNow(): Version {
  const it = item.peek()!;
  const l = layout.peek();
  return {
    title: it.title.trim() || "ダッシュボード", description: it.description, shared: it.shared,
    layout: layoutValue({ ...l, params: paramsOf(l.panels, Object.entries(values.peek()).map(([name, value]) => ({ name, value }))) }),
  };
}

/** 番号のない断り: 編集中に共有が変わり、保存できなくなったか。 */
const shutBy = async (e: unknown, id: string): Promise<Refused | undefined> => {
  if (!(e instanceof api.DashError) || e.id) return undefined;
  return api.one(id).then((now) => (canSave(now) ? undefined : "shut"), () => undefined);
};
/** 編集中に作成者が公開の仕方を変えていた: 保存先を確認用に（まだない確認用なら公開中に）替える。替えたら true。 */
async function turned(e: unknown, it: DashItem): Promise<boolean> {
  if (!(e instanceof api.DashError) || e.id || !it.id || (it.draftOf && it.revision)) return false;
  const now = await api.one(homeId(it)).catch(() => null);
  if (!now || item.peek() !== it || !canSave(now) || viaDraft(now) === Boolean(it.draftOf)) return false;
  takePeople(now);
  return true;
}
/** その続き（合わせて保存など。together.ts が置く）。答えは保存できたか。 */
let onRefused: ((why: Refused) => Promise<boolean>) | null = null;
export const whenRefused = (f: typeof onRefused): void => { onRefused = f; };

/**
 * 答えが届かず、できたか分からない保存。MIKAGE には残っているかもしれないので、次の保存で断られたとき（先に変更あり）に、
 * 先に保存したのが自分のこの保存かを together.ts が見分ける。
 */
export interface Unsure {
  id: string;
  /** 編集を始めた版と、できていればその保存の版。 */
  from: number;
  revision: number;
  sent: Version;
  /** 送ったときの、編集中の自分の版（合わせて保存のときは、ほかの人の変更を入れる前のもの）と、いっしょに保存したほかの人の版。 */
  mine: Version;
  others?: { who: string; revision: number };
}
export const unsures = signal<Unsure[]>([]);
/** できたか分からない保存を控える（断られたものは、残っていないので控えない。元の版の違うものは、もう使わない）。 */
export function keepUnsure(e: unknown, u: Unsure): void {
  if (!refusedBy(e)) unsures.value = [...unsures.peek().filter((x) => x.id === u.id && x.from === u.from), u];
}

/** 保存。 */
export async function saveNow(): Promise<boolean> {
  const got = await alone("save", () => saveItem());
  return typeof got === "string" ? (await onRefused?.(got)) ?? false : got ?? false;
}

async function saveItem(again = true): Promise<boolean | Refused> {
  const it = item.peek();
  if (!it) return false;
  if (practice.peek()) return savePractice();
  const sent = layout.peek();
  const next = versionNow();
  try {
    const { item: saved, note } = await api.save({
      ...(it.id ? { id: it.id, revision: it.revision } : { newId: nextId }), ...next,
      changes: changesText(describeChanges(stored && versionOf(stored), next)),
    });
    void loadList();
    // 待つ間に別のダッシュボードを開いた（リンクなどで）: 保存だけ
    if (item.peek() !== it) {
      said(`${called(saved)}を保存`, note);
      return true;
    }
    renewId();
    setStored(saved);
    // 待つ間に SQL の画面などから足したものは、編集中のまま残す
    if (layout.peek() !== sent) {
      item.value = saved;
      syncHash();
      status(`${called(saved)}を保存（保存中に加えた変更は未保存${note ? `。${note}` : ""}）`, "warn");
      return true;
    }
    batch(() => {
      item.value = saved;
      layout.value = saved.layout ?? next.layout;
      editing.value = false;
      dirty.value = false;
    });
    clearHistory();
    syncHash();
    said(`${called(saved)}を保存${saved.draftOf ? "。公開するまで、公開中の版は変更なし" : ""}`, note);
    return true;
  } catch (e) {
    if (again && await turned(e, it)) return saveItem(false);
    const why = it.id && stored && item.peek() === it ? refusedBy(e) ?? await shutBy(e, it.id) : undefined;
    if (why && onRefused && item.peek() === it) return why;
    if (it.id) keepUnsure(e, { id: it.id, from: it.revision, revision: it.revision + 1, sent: next, mine: next });
    status(`保存に失敗: ${(e as Error).message}`, "bad", true);
    return false;
  }
}

/** ほかの人の版（theirs）の上に、合わせたものを保存する（出すのは rebase。断られたら投げる）。 */
export async function saveMerged(theirs: DashItem, v: Version, changes: string[]): Promise<{ item: DashItem; note: string }> {
  const got = await api.save({ id: theirs.id, revision: theirs.revision, ...v, layout: layoutValue(v.layout), changes: changesText(changes) });
  void loadList();
  return got;
}

/**
 * 元の版を it に替え、v を出す（ほかの人の変更を取り込んだとき・合わせて保存したとき）。見ている期間・条件の値・選択は残す。
 * done は保存したもの（編集を終える）。そうでなければ編集を続ける。元に戻すは、ここまでを忘れる（取り込んだ変更まで戻さないように）。
 */
export function rebase(it: DashItem, v: Version, done: boolean): void {
  const before = layout.peek();
  const known = new Set(before.panels.map((p) => p.id));
  setStored(it);
  batch(() => {
    item.value = done ? it : { ...it, title: v.title, description: v.description, shared: v.shared };
    swap(v.layout);
    // 取り込んだ条件のパネルのはじめの値・はじめの期間
    const added = initialSelections(v.layout).filter((x) => !known.has(x.panel));
    if (added.length) selections.value = [...selections.peek(), ...added];
    const span = v.layout.period ?? "";
    if (span !== (before.period ?? "") && (!span || !period.peek() || period.peek() === initialPeriod(before, {}))) period.value = initialPeriod(v.layout, {});
    editing.value = !done;
    dirty.value = !done && describeChanges(versionOf(it), versionNow())[0] !== NO_CHANGES;
  });
  clearHistory();
  syncHash();
  relink();
}

/** 編集中の自分の版を、別のダッシュボードとして保存して開く（自分のみ。元のダッシュボードは、ほかの人の版のまま）。 */
export async function saveApart(): Promise<boolean> {
  return (await alone("copy", async () => {
    const it = item.peek();
    if (!it) return false;
    try {
      const v = versionNow();
      const { item: saved, note } = await api.save({ newId: nextId, ...v, title: `${v.title}（自分の版）`, shared: false, changes: `「${stored?.title ?? it.title}」の編集中の自分の版を保存` });
      said(`「${saved.title}」として保存（自分のみ。公開の範囲は「共有…」で設定）`, note);
      if (item.peek() === it) {
        // （残したので、破棄してよいかは聞かない）
        dirty.value = false;
        await open(saved.id, values.peek());
      }
      void loadList();
      return true;
    } catch (e) {
      status(`保存に失敗: ${(e as Error).message}`, "bad", true);
      return false;
    }
  })) ?? false;
}

/** 複製（自分のダッシュボードとして保存し、開く。past は変更履歴の版。なければ今見ているもの）。 */
export async function duplicate(past: Past | null = viewing.peek()): Promise<void> {
  await alone("copy", async () => {
    const it = item.peek();
    if (!it) return;
    try {
      const from = past ? await api.revision(it.id, past.revision) : { title: it.title, description: it.description, layout: layout.peek() };
      const { item: saved, note } = await api.save({
        newId: nextId, title: `${from.title || it.title}（コピー）`, description: from.description, shared: false, layout: layoutValue(from.layout),
        changes: `「${it.title}」${past ? `の版 ${past.revision} ` : ""}を複製`,
      });
      said(`「${saved.title}」として保存（自分のみ。公開の範囲は「共有…」で設定）`, note);
      // 待つ間に別のダッシュボードを開いていたら、そのまま
      if (item.peek() === it) await open(saved.id, values.peek());
      void loadList();
    } catch (e) {
      status(`複製に失敗: ${(e as Error).message}`, "bad", true);
    }
  });
}

/** 変更履歴の前の版を見る（見るだけ。null で今の版に戻る）。 */
export async function viewVersion(past: Past | null): Promise<void> {
  const it = stored;
  if (!it?.id || editing.peek()) return;
  opening.value = true;
  try {
    const found: string[] = [];
    const version = past ? { ...past, ...(await api.revision(it.id, past.revision, found)) } : null;
    // 待つ間に別のダッシュボードを開いた・編集を始めた
    if (stored !== it || editing.peek()) return;
    stopRuns();
    show(it, values.peek(), found, version);
    runAll();
  } catch (e) {
    status(`版 ${past?.revision ?? ""} の取得に失敗: ${(e as Error).message}`, "bad", true);
  } finally {
    opening.value = false;
  }
}

/** 前の版に戻す（編集できる人のみ。その版の中身を新しい版として保存するので、今の版も履歴に残る）。 */
export async function restoreVersion(past: Past): Promise<void> {
  const it = stored;
  if (!it?.id || !canSave(it) || editing.peek()) return;
  if (!(await sure(`版 ${past.revision} に戻す`, `題名・説明・パネルなどを版 ${past.revision} の内容に戻し、新しい版として保存（現在の版は履歴に残る）${viaDraft(it) ? "。公開したことのある版のため、承認なしで直ちに全員に反映" : ""}`, "戻す"))) return;
  await alone("save", async () => {
    try {
      const v = await api.revision(it.id, past.revision);
      const changes = `版 ${past.revision} に戻す`;
      const { item: saved, note } = viaDraft(it) ? await api.restore(it.id, it.revision, past.revision, changes) : await api.save({
        id: it.id, revision: it.revision, title: v.title || it.title, description: v.description, shared: it.shared, layout: layoutValue(v.layout), changes,
      });
      void loadList();
      said(`「${saved.title}」を版 ${past.revision} に戻して保存（版 ${saved.revision}）`, note);
      if (stored !== it) return;
      stopRuns();
      show(saved, {}, []);
      syncHash();
      runAll();
    } catch (e) {
      status(`版 ${past.revision} への復元に失敗: ${(e as Error).message}`, "bad", true);
    }
  });
}

/** 共有の相手・作成者・公開の仕方を変えたあと（題や構成は、編集中のものをそのまま残す。now は公開中のもの）。 */
function takePeople(now: DashItem): void {
  const people = { owner: now.owner, mine: now.mine, role: now.role, members: now.members, shared: now.shared, publishing: now.publishing };
  const change = (it: DashItem): DashItem => {
    const next = { ...it, ...people };
    // 編集中に公開の仕方を変えた: 続きは確認用の編集に（まだない確認用なら、その逆）
    if (editing.peek() && viaDraft(next)) return newDraft(next);
    return next.draftOf && !next.revision && now.publishing !== "review" ? backToPublished(next) : next;
  };
  if (stored && homeId(stored) === now.id) setStored(change(stored));
  if (item.peek() && homeId(item.peek()!) === now.id) item.value = change(item.peek()!);
  syncHash();
  void loadList();
}

/** 確認用の申請が変わったあと（題や構成はそのまま。now は確認用のもの）。 */
export function takeAsked(now: Pick<DashItem, "id" | "asked">): void {
  if (stored?.id === now.id) setStored({ ...stored, asked: now.asked });
  if (item.peek()?.id === now.id) item.value = { ...item.peek()!, asked: now.asked };
}

/** 共有の相手（members は、選べる表のときだけ）と「全員の一覧に表示」・公開の仕方を変える。owner があれば、続けて作成者も。 */
export async function shareNow(id: string, to: { members?: Member[]; shared: boolean } | null, publishing: Publishing | null = null, owner = ""): Promise<boolean> {
  return (await alone("share", async () => {
    try {
      let now = to ? await api.share(id, to) : null;
      if (now) takePeople(now);
      if (publishing !== null) {
        now = await api.publishHow(id, publishing);
        takePeople(now);
      }
      if (owner) {
        now = await api.handOver(id, owner);
        takePeople(now);
      }
      if (now) status(owner ? `「${now.title}」の作成者を ${now.owner} に変更` : `「${now.title}」の共有を変更`);
      return true;
    } catch (e) {
      status(`${owner ? "作成者" : "共有"}の変更に失敗: ${(e as Error).message}`, "bad", true);
      return false;
    }
  })) ?? false;
}

export async function removeNow(): Promise<void> {
  const it = item.peek();
  if (!it?.id) return close(true);
  if (it.draftOf && !it.revision) return cancelEdit();
  if (!(await (it.draftOf ? sure("確認用の削除", `「${it.title}」の確認用を削除（取り消し不可。公開中の版は維持）`, "削除", true)
    : sure("ダッシュボードの削除", `「${it.title}」を削除（取り消し不可。共有のリンクも使用不可${it.draft ? "。確認用も削除" : ""}）`, "削除", true)))) return;
  await alone("delete", async () => {
    try {
      const note = await api.remove(it.id, it.revision);
      if (!it.draftOf) forget(it.id);
      said(`${called(it)}を削除`, note);
      if (item.peek() === it && it.draftOf) {
        // （消したので、破棄してよいかは聞かない）
        dirty.value = false;
        editing.value = false;
        void loadList();
        await openSame(it.draftOf);
      } else if (item.peek() === it) await close(true);
      else void loadList();
    } catch (e) {
      status(`削除に失敗: ${(e as Error).message}`, "bad", true);
    }
  });
}
