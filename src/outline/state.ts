// 「外形の入力」の状態: 条件 → 幅のない記録の一覧 → 今の記録に点を置く → 置き終えたら裏で保存して次へ。計算は model.ts、絵は pictures.ts。
// 書くのは MIKAGE（mikage/input/outline）で、ここからの頼みは 1 つずつ順に送る（戻って直した記録も、前の保存のあとに届く）。
import { batch, computed, effect, signal } from "@preact/signals-react";
import { status } from "../core/esri";
import { returned } from "../core/link";
import { cutPx } from "./cut";
import { loadViewState, viewState, viewStateError } from "../dash/views";
import { currentView } from "../ui/views";
import * as api from "./api";
import type { Before, Cut, Where } from "./api";
import * as m from "./model";
import type { Box, Entry, Look, Pt } from "./model";
import { type Want, onPictures, pics, want } from "./pictures";

/** 先に絵を取っておく数と、戻れるように絵を残しておく数。 */
export const AHEAD = 5;
export const BEHIND = 4;
/** 残りがこれより少なくなったら、続きの一覧を聞く。 */
const LOW = 20;
/** 条件を変えたあとも、戻れるように残しておく数。 */
const KEPT = 20;
/** 同じ画像の絵がこの数だけ続けて読めなければ、その画像の残りの記録も飛ばす。 */
const TRIES = 3;
/** 保存して次へ移った直後の押し（二重の押し）は、次の記録の点にしない。 */
const CALM_MS = 250;

export const where = signal<Where>(m.ALL);
export const choices = signal<api.Choices | null>(null);
export const store = signal("");
/** 画面を出せない理由（はじめの様子・一覧を取れない）。 */
export const problem = signal("");
export const ready = signal(false);
export const listing = signal(false);

export const entries = signal<readonly Entry[]>([]);
/** 今の記録（Entry.n。0 はなし）。 */
export const at = signal(0);
export const now = computed(() => entries.value.find((e) => e.n === at.value) ?? null);
const todo = computed(() => entries.value.filter((e) => e.state === "todo"));
/** 条件に合う、まだの記録の数（後回しを除く）・後回しの数・今日の入力の数。 */
export const total = signal(0);
export const off = signal(0);
export const today = signal(0);
export const unread = computed(() => entries.value.filter((e) => e.state === "unread"));
export const failed = computed(() => entries.value.filter((e) => e.state === "failed"));
/** まだ送り終えていないもの（閉じる前に確かめる）。 */
export const unsent = computed(() => entries.value.some((e) => e.state === "saving" || e.state === "failed"));
/** 点を置けなかった理由（次に押すまで）。 */
export const slip = signal("");
/** 今の記録にカーソルがある所。 */
export const cursor = signal<Pt | null>(null);
export const box = signal<Box>({ w: 0, h: 0 });
/** 明るさを、切り出した範囲で合わせるか（ふだんは画像全体）。 */
export const bright = signal(false);
/** 分類ごとに、さっき見ていた広さ。 */
const reaches = signal<ReadonlyMap<string, number>>(new Map());

let last = 0;
let moved = 0;
/** もう新しい記録が来ない（続きを聞いても、並んでいるものだけ）。 */
let dry = false;
let round = 0;
/** 画像ごとの、続けて読めなかった数（1 つでも読めた画像は -1）。 */
const images = new Map<string, number>();

const patch = (n: number, part: Partial<Entry>): void => { entries.value = entries.peek().map((e) => (e.n === n ? { ...e, ...part } : e)); };
const find = (n: number): Entry | undefined => entries.peek().find((e) => e.n === n);

// ---- MIKAGE への頼み（1 つずつ） ---------------------------------------------------------------------------------

let tail: Promise<unknown> = Promise.resolve();
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const run = tail.then(work);
  tail = run.catch(() => undefined);
  return run;
}
const said = (e: unknown): string => (e as Error).message || "MIKAGE から応答なし";

/** はじめの様子（条件は、この PC で最後に使ったもの）と一覧。 */
export async function open(): Promise<void> {
  problem.value = "";
  void loadViewState(Boolean(viewStateError.peek()));
  try {
    const s = await api.state();
    batch(() => { store.value = s.store; today.value = s.today; where.value = { ...m.ALL, ...s.where }; });
  } catch (e) {
    problem.value = said(e);
    return;
  }
  refresh();
}
export function put(part: Partial<Where>): void {
  where.value = { ...where.peek(), ...part };
  reload();
}
/** 一覧を聞き直す（入力したものは、戻れるように残す）。 */
function reload(): void {
  round++;
  dry = false;
  images.clear();
  batch(() => {
    const done = entries.peek().filter(m.isDone);
    entries.value = done.filter((e, i) => e.state === "saving" || e.state === "failed" || i >= done.length - KEPT);
    at.value = 0;
    slip.value = "";
    problem.value = "";
  });
  void more();
}
/** 一覧と条件の候補を、今のものに。 */
export function refresh(): void {
  reload();
  void offered();
}
/** 条件の候補と、それぞれの数。 */
async function offered(): Promise<void> {
  try {
    choices.value = await api.choices();
  } catch { /* 一覧の方で理由が出る */ }
}
/** 続きの一覧（送っている保存のあとで聞く: 数がそろう）。 */
async function more(): Promise<void> {
  const mine = round;
  listing.value = true;
  try {
    // 読めない画像の記録は、もう聞かない（まだ試していない記録が並んでいる画像は、読めるかもしれないので入れない）
    const trying = new Set(todo.peek().map((e) => e.r.imageId));
    const without = new Set([...images].filter(([id, n]) => n > 0 && !trying.has(id)).map(([id]) => id));
    const got = await inTurn(async () => (mine === round ? api.list(where.peek(), [...without]) : null));
    if (!got || mine !== round) return;
    const fresh = m.newOnes(entries.peek(), got.records);
    dry = !fresh.length;
    batch(() => {
      entries.value = [...entries.peek(), ...fresh.map((r) => m.entryOf(++last, r))];
      total.value = got.total - unread.peek().filter((e) => !without.has(e.r.imageId)).length;
      off.value = got.off;
      today.value = got.today;
      problem.value = "";
      ready.value = true;
      if (!at.peek()) next();
    });
  } catch (e) {
    if (mine === round) problem.value = said(e);
  } finally {
    if (mine === round) listing.value = false;
  }
}
effect(() => {
  const few = todo.value.length < LOW && total.value > todo.value.length;
  if (ready.value && few && !listing.value && !dry && !problem.value) queueMicrotask(() => { if (!listing.peek() && !dry) void more(); });
});

// ---- 並びを動く ------------------------------------------------------------------------------------------------------

function go(n: number): void {
  const e = find(n);
  batch(() => {
    at.value = e ? n : 0;
    cursor.value = null;
    slip.value = "";
    if (e && e.state !== "todo") patch(n, { points: m.reopened(e) });
  });
}
/** これからの記録の先頭へ。 */
export function next(): void {
  moved = performance.now();
  go(todo.peek()[0]?.n ?? 0);
}
/** 入力した記録のうち、今の前のもの。 */
const earlier = computed(() => {
  const list = entries.value;
  const end = at.value ? list.findIndex((e) => e.n === at.value) : list.length;
  return list.slice(0, end).filter(m.isDone).at(-1) ?? null;
});
export const canBack = computed(() => Boolean(earlier.value));
export const goBack = (): void => { if (earlier.peek()) go(earlier.peek()!.n); };
export const show = (n: number): void => { const e = find(n); if (e && (m.isDone(e) || e.state === "todo")) go(n); };

// ---- 点を置く ----------------------------------------------------------------------------------------------------------

/** 切り出しの上を押した（near: 画面の数画素の長さ）。3 点そろえば保存して次へ。元の点が外形の外なら、保存の前に止まる。 */
export function press(p: Pt, near: number): void {
  const e = now.peek();
  if (!e || m.isHeld(e) || performance.now() - moved < CALM_MS) return;
  const points = [...e.points, p];
  slip.value = m.slipOf(points, near);
  if (slip.peek()) return;
  if (points.length < 3 || !(e.own || m.holdsPlace(points))) return patch(e.n, { points });
  record(e, points, { points: e.own ? [p] : points, at: e.cut });
}
/** 点を 1 つ取る（元の点が外形の外で止まっていたら、はじめから囲み直す）。 */
export function undo(): void {
  const e = now.peek();
  if (!e?.points.length) return;
  slip.value = "";
  patch(e.n, { points: m.isHeld(e) && e.state === "todo" ? [] : e.points.slice(0, -1), own: false });
}
/** 前回の外形（まだ何も置いていないときだけ）。 */
export const before = computed<Before | null>(() => {
  const e = now.value;
  return e && e.state === "todo" && e.r.before && e.points.length === (e.r.points === 2 ? 2 : 0) && e.own === (e.r.points === 2) ? e.r.before : null;
});
/** Enter: 前回の外形で記録する。元の点が外形の外で止まっていたら、その外形で記録する。入力した記録に戻っていたら、そのまま次へ。 */
export function accept(): void {
  const [e, b] = [now.peek(), before.peek()];
  if (e && m.isHeld(e)) record(e, e.points, { points: e.points, at: e.cut });
  else if (e && m.isDone(e)) next();
  else if (e && b && performance.now() - moved >= CALM_MS) record(e, m.fromBefore(e.r, b), { before: b.id });
}
/** 後回し（この PC の一覧に、戻すまで出さない）。 */
export function skip(): void {
  const e = now.peek();
  if (!e) return;
  if (e.state !== "todo") return next();
  batch(() => {
    patch(e.n, { state: "skipped" });
    count(e.n, "off");
    next();
  });
  inTurn(() => api.putOff([e.r.id])).catch((x) => status(`後回しの記録に失敗: ${said(x)}`, "warn"));
}
export async function recall(): Promise<void> {
  try {
    await inTurn(api.allBack);
    entries.value = entries.peek().filter((e) => e.state !== "skipped");
    reload();
  } catch (e) {
    status(`後回しの取り消しに失敗: ${said(e)}`, "bad");
  }
}
/** 読めなかった画像を、もう一度。 */
export function retryImages(): void {
  entries.value = entries.peek().filter((e) => e.state !== "unread");
  void loadViewState(true);
  reload();
}

// ---- 保存 --------------------------------------------------------------------------------------------------------------

/** 記録がどの数に入っているか（はじめは「残り」）。 */
type Pool = "total" | "off" | "";
const pools = new Map<number, Pool>();
function count(n: number, to: Pool): void {
  const from = pools.get(n) ?? "total";
  pools.set(n, to);
  if (from === "total") total.value--;
  if (from === "off") off.value--;
  if (to === "total") total.value++;
  if (to === "off") off.value++;
}
/** 送る中身（送れなかったら、同じものをもう一度）。 */
const sent = new Map<number, api.Shape>();
function record(e: Entry, points: Pt[], shape: api.Shape): void {
  sent.set(e.n, shape);
  batch(() => {
    patch(e.n, { state: "saving", why: "", points, shape: points });
    next();
  });
  void send(e.n);
}
async function send(n: number): Promise<void> {
  const shape = sent.get(n)!;
  try {
    const got = await inTurn(() => api.save(find(n)!.r, shape));
    // （送っている間に測り直した: 新しい方がこのあとに届く）
    const again = sent.get(n) !== shape;
    if (!again) sent.delete(n);
    if (!got.ok) return refused(n, got);
    batch(() => {
      count(n, "");
      today.value = got.today!;
      patch(n, { r: got.record!, ...("points" in shape && shape.points.length === 3 ? { own: false } : {}), ...(again ? {} : { state: "saved" as const }) });
      entries.value = entries.peek().map((e) => m.withBefore(e, got.record!));
    });
  } catch (e) {
    if (sent.get(n) === shape) patch(n, { state: "failed", why: said(e) });
  }
}
/** 送れなかったものを、もう一度送る。 */
export function resend(): void {
  for (const e of failed.peek()) {
    patch(e.n, { state: "saving" });
    void send(e.n);
  }
}
function refused(n: number, got: api.Saved): void {
  patch(n, { state: "left", why: got.why ?? "" });
  status(got.why ?? "保存できず", "warn");
}
/** 記録した外形を、ここで入力する前に戻す。 */
export async function restore(): Promise<void> {
  const e = now.peek();
  if (!e || e.state !== "saved") return;
  patch(e.n, { state: "saving" });
  try {
    const got = await inTurn(() => api.back(find(e.n)!.r));
    if (!got.ok) return refused(e.n, got);
    const again = m.entryOf(e.n, { ...got.record!, before: e.r.before });
    batch(() => {
      patch(e.n, { ...again, cut: e.cut, look: e.look });
      // この形を前回の外形にしていた記録からは外す
      entries.value = entries.peek().map((x) => (x.state === "todo" && x.r.before?.id === e.r.id ? { ...x, r: { ...x.r, before: undefined } } : x));
      count(e.n, "total");
      today.value = got.today!;
    });
  } catch (x) {
    patch(e.n, { state: "saved" });
    status(`元に戻せず: ${said(x)}`, "bad");
  }
}
effect(() => { if (returned.value) queueMicrotask(() => { resend(); if (problem.peek()) void open(); else wanted(0); }); });

// ---- 見える範囲と絵 -------------------------------------------------------------------------------------------------------

const lookOf = (e: Entry, by: ReadonlyMap<string, number>): Look => e.look ?? m.firstLook(e.r, by.get(e.r.kind));
export const look = computed<Look | null>(() => (now.value ? lookOf(now.value, reaches.value) : null));
export function lookAt(v: Look): void {
  const e = now.peek();
  if (!e) return;
  batch(() => {
    patch(e.n, { look: v });
    // 大きさの分からない記録は、同じ分類の次も同じ広さで見せる
    if (e.r.length === null && !e.r.before && v.reach !== reaches.peek().get(e.r.kind)) reaches.value = new Map(reaches.peek()).set(e.r.kind, v.reach);
  });
}

const placeOf = (r: { imageId: string; imageName: string }, c: Cut) => ({ image: r.imageId, name: r.imageName, file: c.file, lon: c.lon, lat: c.lat, px: c.px, py: c.py });
function wantOf(e: Entry): Want {
  const [v, b] = [lookOf(e, reaches.peek()), box.peek()];
  const [size, tall] = cutPx(b);
  const span = m.spanOf(v, b);
  const q = { ...placeOf(e.r, e.cut), span: span.toFixed(2), size, tall, dx: v.x.toFixed(2), dy: v.y.toFixed(2), stretch: bright.peek() ? "chip" : "image" };
  return { id: `${e.n}`, key: JSON.stringify(q), q, seen: { x: v.x, y: v.y, w: span, h: (span * tall) / size } };
}
/** 前回の外形の小さな絵。 */
function wantBefore(e: Entry, b: Before): Want {
  const reach = Math.max(b.length ?? 0, b.width ?? 0, 10) * 1.5;
  const q = { ...placeOf(b, b), span: reach.toFixed(2), size: 176, stretch: "image" };
  return { id: `b${e.n}`, key: JSON.stringify(q), q, seen: { x: 0, y: 0, w: reach, h: reach } };
}
export const canCut = computed(() => Boolean(viewState.value?.parts.obs_flow?.chips));
/** 絵を出せない理由（MIKAGE の様子）。 */
export const noPictures = computed(() => {
  const v = viewState.value;
  return viewStateError.value || (v && !canCut.value ? String(v.parts.obs_flow?.chipsWhy || v.parts.obs_flow?.why || v.problem || "MIKAGE は画像の読み込み不可") : "");
});
/** 帯に出す、入力した記録・今の記録・これからの記録。 */
export const strip = computed(() => {
  const list = entries.value;
  const end = now.value ? list.indexOf(now.value) : list.length;
  const coming = list.slice(now.value ? end + 1 : end).filter((e) => e.state === "todo" || (now.value?.state !== "todo" && m.isDone(e)));
  return { done: list.slice(0, end).filter(m.isDone).slice(-BEHIND), now: now.value, next: coming.slice(0, AHEAD) };
});
let timer: ReturnType<typeof setTimeout> | undefined;
/** 要る絵を頼む。calm: 広さを変えている間は、止まるまで待つ。 */
function wanted(calm: number): void {
  clearTimeout(timer);
  timer = setTimeout(() => {
    const { done: behind, now: e, next: ahead } = strip.peek();
    if (!canCut.peek() || !box.peek().w || currentView.peek() !== "outline") return;
    const list = [...(e ? [e] : []), ...ahead];
    const all = list.flatMap((x, i) => [wantOf(x), ...(x.state === "todo" && x.r.before && i < 3 ? [wantBefore(x, x.r.before)] : [])]);
    // 戻った記録の前のものは、絵が残っていなければ頼む
    for (const x of behind) if (!pics.peek().has(`${x.n}`)) all.push(wantOf(x));
    want(all, new Set([...all.map((w) => w.id), ...behind.map((x) => `${x.n}`)]));
  }, calm);
}
effect(() => {
  void strip.value; void reaches.value; void bright.value; void box.value; void canCut.value; void currentView.value;
  wanted(now.value && pics.peek().has(`${now.value.n}`) ? 160 : 0);
});
onPictures({
  read: (id) => { const e = find(Number(id)); if (e) images.set(e.r.imageId, -1); },
  failed: (id, why) => {
    const e = find(Number(id));
    if (!e || e.state !== "todo") return;
    const n = images.get(e.r.imageId) ?? 0;
    if (n >= 0) images.set(e.r.imageId, n + 1);
    const all = n + 1 >= TRIES;
    batch(() => {
      for (const x of entries.peek()) {
        if (x.n !== e.n && !(all && x.state === "todo" && x.r.imageId === e.r.imageId)) continue;
        count(x.n, "");
        patch(x.n, { state: "unread", why });
      }
      if (now.peek()?.state === "unread" || !now.peek()) next();
    });
  },
});
