// 同時の編集（2026-12-23 tsudo の選択「全部作る」）: 編集中の人の表示と、ほかの人が先に保存したダッシュボードへの「合わせて保存」。
//
// - 編集の間は、編集中と MIKAGE に伝え（1 分ごと。mikage/dashboards/editing、表 TBL_DASHBOARD_EDITING）、ほかに編集中の人と
//   今の版を聞く。先に保存されていれば帯で知らせ、「取り込む」でその場で合わせられる（保存のときにも合わせる）。
// - 保存が E301（ほかの人が先に変更）で断られたら、その版を読み、元・自分・相手の 3 つを合わせて（merge.ts）保存し直す。
//   両方が同じところを変えていれば窓（MergeDialog.tsx）で選んでから。E302（削除済み）と、編集中に共有が外れて保存できなくなったときは、別のダッシュボードとして残せる。
// - 同じ人が 2 つの画面で編集したときも同じ（「別の画面」と言う）。先に保存したのが、答えの届かなかった自分の前の保存なら、そう言う
//   （「別の画面」と言うと、ほかの人が直したように読める）。直していなければ、もう保存しない。前の MIKAGE（editing がない）では、編集中の人が出ないだけ。
import { computed, effect, signal, untracked } from "@preact/signals-react";
import { status } from "../core/esri";
import { away, returned } from "../core/link";
import { servedByMikage } from "../core/mikage";
import * as api from "./api";
import { type Clash, type Merged, type Side, decide, mergeVersions } from "./merge";
import type { DashItem, Layout } from "./model";
import { newDraft, newerThan } from "./review";
import { type Version, NO_CHANGES, describeChanges, even, same } from "./revisions";
import { isLinked } from "./shared";
import { latest, readBook } from "./shared-book";
import * as st from "./state";

const EVERY_MS = 60_000;
/** 合わせ直す回数（保存しようとするたびにほかの人が保存していたら、あきらめて知らせる）。 */
const TRIES = 4;

/** 保存した人の呼び方（分からなければ「ほかの人」、自分なら「別の画面」）。 */
const isMe = (user: string): boolean => Boolean(user) && user.toUpperCase() === (st.listing.peek()?.user ?? "").toUpperCase();
const callOf = (user: string | undefined): string => (!user ? "ほかの人" : isMe(user) ? "別の画面" : user);
/** 答えの届かなかった自分の保存の呼び方。 */
const OWN = "自分の前の保存";
/** 「suzuki の」「ほかの人の」。 */
export const whose = (who: string): string => `${who}${/[!-~]$/.test(who) ? " " : ""}の`;
/** 「suzuki が」「ほかの人が」「別の画面で」。 */
export const byWhom = (who: string): string => whose(who).slice(0, -1) + (who === "別の画面" || who === OWN ? "で" : "が");

/** 日本語の文の中で名前の前に置く空き（「編集中に suzuki が」「編集中にほかの人が」）。 */
export const lead = (who: string): string => (/^[!-~]/.test(who) ? " " : "");

// ---- 編集中の人 ---------------------------------------------------------------------------------------

/** この画面の印（開いている間ずっと同じ）。 */
const WINDOW = api.newDashId("DE-");
/** 編集しているダッシュボードの ID（"" は編集していない・まだ保存していない）。 */
const at = computed(() => (st.editing.value && !st.readOnly.value ? st.item.value?.id ?? "" : ""));
const told = signal<(api.Told & { id: string }) | null>(null);

async function ask(): Promise<void> {
  const id = at.peek();
  if (!id || away.peek() || !servedByMikage()) return;
  try {
    const got = await api.editing(id, WINDOW);
    if (at.peek() === id) told.value = { ...got, id };
    // 答えを待つ間に編集を終えた（終えたと伝えたあとに届いたかもしれない）
    else leave(id);
  } catch { /* 前の MIKAGE・届かなかった: 次の 1 分に */ }
}
const leave = (id: string): void => { if (servedByMikage()) void api.editing(id, WINDOW, false).catch(() => {}); };

/** 編集を始めたら聞き始め、終えたら終えたと伝える（ページのはじめに 1 度だけ呼ぶ）。 */
export function watchEditing(): void {
  let was = "";
  let timer: ReturnType<typeof setInterval> | undefined;
  effect(() => {
    const id = at.value;
    if (id === was) return;
    clearInterval(timer);
    if (was) leave(was);
    was = id;
    told.value = null;
    if (!id) return;
    void untracked(ask);
    timer = setInterval(() => void ask(), EVERY_MS);
  });
  // MIKAGE を起動し直したら、すぐ聞き直す
  effect(() => { if (returned.value) void untracked(ask); });
  addEventListener("pagehide", () => { if (was) leave(was); });
  addEventListener("pageshow", (e) => { if (e.persisted) void ask(); });
}

/** ほかに編集中の人（上の欄の印。title はいつから）。 */
export const others = computed(() => {
  const list = told.value && told.value.id === at.value ? told.value.editors : [];
  if (!list.length) return null;
  const people = list.filter((x) => !x.mine);
  // 狭い画面では、名前だけ（MergeDialog.tsx の EditingBadge）
  return people.length ? { list, name: `${people[0].user}${people.length > 1 ? ` ほか ${people.length - 1} 人` : ""}`, rest: " も編集中" } : { list, name: "自分の別の画面", rest: "でも編集中" };
});

/** この編集で送った、できたか分からない保存（新しい順）。 */
const unsureOf = (base: DashItem, all: st.Unsure[]): st.Unsure[] => all.filter((u) => u.id === base.id && u.from === base.revision).reverse();

/** 編集中に、ほかの人が先に保存した版（帯で知らせる）・削除した。 */
export const ahead = computed(() => {
  const t = told.value;
  if (!t || t.id !== at.value) return null;
  const it = st.item.value;
  if (it && newerThan(it, t) === "gone") return { gone: true as const };
  // 答えの届かなかった自分の保存（違っても、保存のときに合わせる）
  if (it && isMe(t.updatedBy ?? "") && unsureOf(it, st.unsures.value).some((u) => u.revision === t.revision)) return null;
  return t.revision !== undefined && t.revision > (st.item.value?.revision ?? 0) ? { gone: false as const, who: callOf(t.updatedBy), revision: t.revision, at: t.updated ?? null } : null;
});

// ---- 合わせる ----------------------------------------------------------------------------------------

/** 合わせるもの（選ぶところがあれば窓に出す）。 */
export interface Joining {
  /** 合わせて保存する・保存せずに編集中のものへ取り込む。 */
  how: "save" | "take";
  theirs: DashItem;
  /** 先に保存した人と、その版。 */
  who: string;
  version: number;
  merged: Merged;
  /** 選んだもの（ないものは、まだ選んでいない = 自分のもの）。 */
  picks: Record<string, Side>;
  /** 合わせたときの自分の版と構成（構成は、保存を待つ間に変わったかを見る）。 */
  mine: Version;
  sent: Layout;
  /** 窓の中の知らせ（保存する間にさらに新しい版ができた・保存できなかった）。 */
  note: string;
}
/** 開いている窓（null は閉じている）。 */
export const joining = signal<Joining | null>(null);
/** 取り込んだ変更（保存・取り込みのあとの帯）。 */
export const taken = signal<{ id: string; who: string; revision: number; lines: string[] } | null>(null);
effect(() => { const id = st.item.value?.id; if (taken.peek() && taken.peek()!.id !== id) taken.value = null; });

/** 先に保存した人（元の版のあとに何度か保存されていれば、変更履歴から全員）。 */
async function savers(theirs: DashItem, since: number): Promise<string> {
  const last = callOf(theirs.updatedBy);
  if (theirs.revision <= since + 1 || !st.listing.peek()?.revisions) return last;
  try {
    const names = (await api.revisions(theirs.id)).filter((x) => x.revision > since && x.revision <= theirs.revision).map((x) => callOf(x.user));
    return [...new Set([last, ...names])].join("・");
  } catch {
    return last;
  }
}

/** base の編集がまだ続いているか（待つ間に別のダッシュボードを開いた・編集をやめたら、合わせない）。 */
const going = (base: DashItem): boolean => st.storedNow() === base && st.editing.peek() && st.item.peek()?.id === base.id;
/** 同じところの、同じ選び（合わせ直しても、選んだままでよい）。 */
const sameClash = (a: Clash, b: Clash): boolean => a.key === b.key && same(a.mine, b.mine) && same(a.theirs, b.theirs);
/** 窓を出すか（まだ選んでいないところがある・上限を超えた）。 */
const asks = (j: Joining): boolean => j.merged.clashes.some((c) => !j.picks[c.key]) || Boolean(decide(j.merged, j.picks).over);

/** ほかの人が保存した版。編集中に公開された（削除された）確認用は、今の公開中から始める次の確認用。 */
async function newest(base: DashItem): Promise<DashItem> {
  try {
    return await api.one(base.id);
  } catch (e) {
    if (!base.draftOf || st.refusedBy(e) !== "gone") throw e;
    return newDraft(await api.one(base.draftOf));
  }
}
/** 知らせに出す版（次の確認用なら、公開中の版）。 */
const numberOf = (it: DashItem): number => it.revision || it.published || 0;
/** 共通の指標の控えは、3 つとも今の定義で比べる（定義が変わった分は、だれの変更でもない）。 */
const today = (v: Version): Version => ({ ...v, layout: latest(v.layout) });

/** 答えの届かなかった自分の保存が、MIKAGE に残っていたか（残っていれば、その保存）。 */
async function arrived(theirs: DashItem, base: DashItem): Promise<st.Unsure | null> {
  const body = (v: Pick<Version, "title" | "description" | "layout">) => [v.title, v.description || "", even(latest(v.layout))];
  for (const u of unsureOf(base, st.unsures.peek())) {
    if (u.revision > theirs.revision) continue;
    // そのあとにほかの人も保存していれば、変更履歴のその版と比べる
    const then = u.revision === theirs.revision ? { ...st.versionOf(theirs), user: theirs.updatedBy ?? "" } : await api.revision(theirs.id, u.revision).catch(() => null);
    if (then && (!then.user || isMe(then.user)) && same(body(then), body(u.sent))) return u;
  }
  return null;
}
/** 先に保存した人の呼び方と、その版（own: 残っていた自分の保存）。 */
async function firstBy(theirs: DashItem, base: DashItem, own: st.Unsure | null): Promise<{ who: string; version: number }> {
  if (own?.revision === theirs.revision) return own.others ? { who: own.others.who, version: own.others.revision } : { who: OWN, version: own.revision };
  const who = await savers(theirs, own?.revision ?? base.revision);
  return { who: [...new Set([...who.split("・"), ...(own?.others?.who.split("・") ?? [])])].join("・"), version: numberOf(theirs) };
}

/** ほかの人の版を読んで合わせる。prev は合わせ直す前のもの（同じところの選び方は残す）。 */
async function meet(how: Joining["how"], base: DashItem, prev: Joining | null): Promise<Joining | null> {
  const theirs = await newest(base);
  const own = await arrived(theirs, base);
  const { who, version } = await firstBy(theirs, base, own);
  if (theirs.layout && isLinked(theirs.layout)) await readBook();
  if (!going(base)) return null;
  if (theirs.layout) theirs.layout = latest(theirs.layout);
  const mine = st.versionNow();
  // 自分の前の保存が残っていれば、それを送ったときの自分の版から比べる（前に送った変更を、相手の変更と数えないように）
  const merged = mergeVersions(today(own?.mine ?? st.versionOf(base)), today(mine), st.versionOf(theirs));
  const picks = Object.fromEntries(merged.clashes.flatMap((c) => (prev?.merged.clashes.some((x) => sameClash(x, c)) ? [[c.key, prev.picks[c.key]]] : [])));
  return { how, theirs, who, version, merged, picks, mine, sent: st.layout.peek(), note: prev ? `保存の前に、${byWhom(who)}版 ${version} を保存。選ぶところを確認して、もう一度保存` : "" };
}

/** 選ぶところがなければ合わせて保存する（取り込む）。あれば窓を開く。chosen は窓で選んだもの。 */
async function join(how: Joining["how"], chosen: Joining | null = null): Promise<boolean | "gone"> {
  const base = st.storedNow();
  if (!base?.id || !going(base)) return false;
  let j = chosen ?? await meet(how, base, null);
  for (let i = 0; j && i < TRIES; i++) {
    if (asks(j)) {
      joining.value = j;
      return false;
    }
    try {
      return how === "take" ? took(j) : await write(j, base);
    } catch (e) {
      const why = st.refusedBy(e);
      if (why === "gone" && !base.draftOf) return why;
      if (!why) throw e;
      j = await meet(how, base, j);
    }
  }
  if (!j) return false;
  throw new Error("ほかの人の保存が続いている。少し待ってからもう一度保存");
}

/** 取り込んだ変更の文（どちらのものにしたか・残したものも）。 */
function tookLines({ merged: m, picks, who }: Joining, notes: string[]): string[] {
  return [
    ...m.kept.theirs, ...m.clashes.map((c) => `${c.name}は${picks[c.key] === "theirs" ? whose(who) : "自分の"}ものに`), ...notes,
    ...(m.moved.length ? [`両方で動かした${m.moved.slice(0, 3).join("・")}${m.moved.length > 3 ? ` ほか ${m.moved.length - 3} 枚` : ""}は、自分の位置・大きさに`] : []),
    ...(m.own.length ? [`共通の条件${m.own.map((x) => `「${x}」`).join("")}のはじめの値は、自分のものに`] : []),
  ];
}

/** 編集中のものに取り込む（保存はしない）。 */
function took(j: Joining): boolean {
  const { version, notes } = decide(j.merged, j.picks);
  st.rebase(j.theirs, version, false);
  taken.value = { id: j.theirs.id, who: j.who, revision: j.version, lines: tookLines(j, notes) };
  status(`${byWhom(j.who)}保存した版 ${j.version} の変更を取り込み（まだ保存していない）`);
  return true;
}

/** ほかの人の版の上に、合わせたものを保存する（自分の前の保存から何も直していなければ、もう保存済み）。 */
async function write(j: Joining, base: DashItem): Promise<boolean> {
  const { version, notes } = decide(j.merged, j.picks);
  const own = j.who === OWN;
  const changes = describeChanges(st.versionOf(j.theirs), version);
  const kept = j.theirs.revision > j.version || own;
  const take = (id: string) => { taken.value = own ? null : { id, who: j.who, revision: j.version, lines: tookLines(j, notes) }; };
  if (kept && changes[0] === NO_CHANGES) {
    st.rebase(j.theirs, st.versionOf(j.theirs), true);
    take(j.theirs.id);
    status(`「${j.theirs.title}」は保存済み（${OWN}が、答えだけ届かずに版 ${j.theirs.revision} として残っていた${own ? "" : `。${byWhom(j.who)}保存した版 ${j.version} の変更も入れて`}）`);
    return true;
  }
  const { item: saved, note } = await st.saveMerged(j.theirs, version, [...(own ? [] : [`${whose(j.who)}版 ${j.version} と合わせて保存`]), ...changes]).catch((e: unknown) => {
    st.keepUnsure(e, { id: base.id, from: base.revision, revision: j.theirs.revision + 1, sent: version, mine: j.mine, ...(own ? {} : { others: { who: j.who, revision: j.version } }) });
    throw e;
  });
  const text = `「${saved.title}」を保存（${own ? `${OWN}も、答えだけ届かずに版 ${j.version} として残っていた` : `${byWhom(j.who)}保存した版 ${j.version} の変更も入れて`}）`;
  if (!going(base)) {
    status(note ? `${text}。${note}` : text, note ? "warn" : undefined);
    return true;
  }
  // 待つ間に SQL の画面などから足したものは、編集中のまま残す
  const more = st.layout.peek() !== j.sent && !same(st.layout.peek(), latest(j.sent));
  st.rebase(saved, more ? decide(mergeVersions(version, st.versionNow(), st.versionOf(saved))).version : st.versionOf(saved), !more);
  take(saved.id);
  const rest = [note, more ? "保存中に加えた変更は未保存" : ""].filter(Boolean).join("。");
  status(rest ? `${text}。${rest}` : text, rest ? "warn" : undefined);
  return true;
}

/** 1 つずつ行う。できなければ、わけを窓（開いていれば）と下の欄に。 */
async function run(what: "save" | "add", work: () => Promise<boolean | "gone">, failed: string): Promise<boolean> {
  try {
    const got = await st.alone(what, work) ?? false;
    if (got) joining.value = null;
    return got === "gone" ? await removed() : got;
  } catch (e) {
    const text = `${failed}: ${(e as Error).message}`;
    if (joining.peek()) joining.value = { ...joining.peek()!, note: text };
    status(text, "bad", true);
    return false;
  }
}
const start = (how: Joining["how"], chosen: Joining | null = null): Promise<boolean> =>
  (how === "save" ? run("save", () => join(how, chosen), "保存に失敗") : run("add", () => join(how, chosen), "取り込みに失敗"));

/** 帯の「取り込む」: 先に保存された変更を、編集中のものに（保存はしない）。 */
export const takeIn = (): Promise<boolean> => start("take");
/** 窓の「合わせて保存」（取り込む）。選んでいないところは自分のもの。 */
export function finish(): Promise<boolean> {
  const j = joining.peek();
  if (!j) return Promise.resolve(false);
  return start(j.how, { ...j, picks: Object.fromEntries(j.merged.clashes.map((c) => [c.key, j.picks[c.key] ?? "mine"])) });
}
export const pick = (key: string, side: Side): void => { const j = joining.peek(); if (j) joining.value = { ...j, picks: { ...j.picks, [key]: side } }; };
/** 「編集に戻る」。 */
export const back = (): void => { if (!st.writing.peek()) joining.value = null; };
/** 「自分の版を別のダッシュボードとして保存」。 */
export async function apart(): Promise<boolean> {
  const ok = await st.saveApart();
  if (ok) joining.value = null;
  return ok;
}

/** 編集中に削除された・共有が変わって保存できなくなった: 自分の版を別のダッシュボードとして残すか。 */
async function removed(why: "gone" | "shut" = "gone"): Promise<boolean> {
  const what = `「${st.storedNow()?.title ?? ""}」は${why === "gone" ? "編集中に削除済み" : "編集中に共有が変わり、保存できなくなった"}`;
  if (!(await st.sure("保存", `${what}。自分の版を別のダッシュボードとして保存`, "別のダッシュボードとして保存"))) return false;
  return st.saveApart();
}

st.whenRefused((why) => (why === "newer" || (why === "gone" && st.storedNow()?.draftOf) ? start("save") : removed(why)));
