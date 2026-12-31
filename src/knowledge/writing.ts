// 書いている記事の状態: 欄の値、下書きの自動保存、写真を送る、公開（同時の編集の知らせ）。書く画面（write/）は TipTap を読むので別の部品。
// 下書きは MIKAGE が表に保存する。ブラウザには残さない。
import { batch, computed, effect, signal } from "@preact/signals-react";
import { status } from "../core/esri";
import { returned } from "../core/link";
import { base64 } from "../core/picked-files";
import { currentView } from "../ui/views";
import * as api from "./api";
import type { Article, Conflict, Figure, Kind, Link, RecordRow, Revision, Saved, Sent, Specs, Whole } from "./api";
import { tidied } from "./doc";
import { type Block, blocksOf, shotsOf, textOf } from "./markdown";
import * as m from "./model";
import { putPicture } from "./pictures";
import * as st from "./state";

const call = api.call;
const said = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export interface Form { kind: Kind; title: string; summary: string; links: Link[]; reviewMonths: number; level: string; note: string }
interface Session {
  /** 記事の ID（新しい記事は、書き始めたときに作る）と、書き始めたときの版。 */
  id: string; base: number;
  /** 公開中の記事（新しい記事は null）。 */
  before: Article | null;
  /** 書き始めの本文。 */
  start: string;
  /** 差し戻された理由。 */
  sentBack: { by: string; at: number | null; why: string } | null;
}
export const session = signal<Session | null>(null);
export const form = signal<Form>({ kind: "IDENTIFY", title: "", summary: "", links: [], reviewMonths: 0, level: "", note: "" });
/** 書く画面の本文（画面が中身を入れる）。 */
export const editor = { blocks: (): Block[] => [], replace: (_blocks: Block[]): void => {} };
/** 書いている本文（打つ手が止まるたびに。写真・諸元・近い記事のため）。 */
export const blocks = signal<Block[]>([]);
/** 本文に載せた写真（ID）。 */
export const shots = computed(() => shotsOf(blocks.value));
/** つながる分類・個体の、今の諸元。 */
export const specs = signal<Specs[]>([]);

// ---- 始める・終える --------------------------------------------------------------------------------------------

function begin(s: Session, f: Form, figures: Figure[], keptAt = 0): void {
  turn = keptTurn = 0;
  clearTimeout(timer);
  batch(() => {
    session.value = s;
    form.value = f;
    pics.value = new Map(figures.map((x) => [x.id, { figure: x, how: "ready", local: false, why: "" }]));
    blocks.value = blocksOf(s.start);
    specs.value = [];
    kept.value = { how: keptAt ? "kept" : "none", at: keptAt, why: "" };
    trouble.value = "";
    clash.value = null;
  });
  void readSpecs(f.links);
}
/** つながる分類・個体の諸元を読む（窓口のない前の版の MIKAGE では、なし）。 */
async function readSpecs(links: Link[]): Promise<void> {
  const s = session.peek();
  const list = links.filter((x) => !x.gone).map((x) => `${x.kind}:${x.id}`);
  const got = list.length ? await call<{ specs: Specs[] }>(api.ask("specs", { links: list })).then((v) => v.specs, () => []) : [];
  if (session.peek() === s && form.peek().links === links) specs.value = got;
}
const formOf = (c: Article | Revision, note = ""): Form => ({ kind: c.kind, title: c.title, summary: c.summary, links: c.links, reviewMonths: c.reviewMonths, level: c.level, note });

/** 新しい記事を書く（kind・links: はじめの値）。 */
export function startNew(part: { kind?: Kind; links?: Link[] } = {}): void {
  const home = st.home.peek();
  if (!home) return;
  const kind = part.kind ?? "IDENTIFY";
  const info = m.kindOf(home, kind);
  const links = part.links ?? [];
  begin({ id: api.newArticle(), base: 0, before: null, start: m.templateFor(info, links), sentBack: null },
    { kind, title: "", summary: "", links, reviewMonths: info?.reviewMonths ?? 0, level: "", note: "" }, []);
}
/** 開いている記事を直す: 自分の下書きがあればその続き、from があればその版の中身から。 */
export async function startEdit(w: Whole, from?: Revision): Promise<void> {
  const mine = w.mine;
  const base = w.article?.revision ?? 0;
  if (from) {
    if (mine && !(await st.sure("自分の下書きあり", `版 ${from.revision} の内容で編集を開始すると、自分の下書きは削除`, "編集を開始", true))) return;
    begin({ id: from.article, base, before: w.article, start: from.body ?? "", sentBack: null }, formOf(from, `版 ${from.revision} の内容に戻す`), w.figures);
    touch();
  } else if (mine && mine.state !== "WAITING") {
    begin({ id: mine.article, base: mine.base, before: w.article, start: mine.body ?? "", sentBack: mine.state === "RETURNED" ? { by: mine.decidedBy, at: mine.decidedAt, why: mine.decidedNote } : null },
      formOf(mine, mine.note), w.figures, mine.at ?? 0);
  } else if (w.article) begin({ id: w.article.id, base, before: w.article, start: w.article.body, sentBack: null }, formOf(w.article), w.figures);
}
function end(): void {
  clearTimeout(timer);
  session.value = null;
}

/** 欄を変える。ひな形のままなら、種類・分類に合わせて本文も替える。 */
export function set(part: Partial<Form>): void {
  const now = form.peek();
  const next = { ...now, ...part };
  const home = st.home.peek();
  const info = m.kindOf(home, next.kind);
  const fresh = !session.peek()?.before;
  if (part.kind && fresh && now.reviewMonths === m.kindOf(home, now.kind)?.reviewMonths) next.reviewMonths = info?.reviewMonths ?? 0;
  if (fresh && (part.kind || part.links) && textOf(editor.blocks()) === m.templateFor(m.kindOf(home, now.kind), now.links)) editor.replace(blocksOf(m.templateFor(info, next.links)));
  form.value = next;
  if (part.links) void readSpecs(next.links);
  touch();
}

// ---- 下書き -------------------------------------------------------------------------------------------------

/** 下書きの保存の様子。 */
export const kept = signal<{ how: "none" | "changed" | "sending" | "kept" | "failed"; at: number; why: string }>({ how: "none", at: 0, why: "" });
/** 変えるたびに 1 つ進む番号と、そのうち保存した所。 */
let turn = 0;
let keptTurn = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let chain: Promise<unknown> = Promise.resolve();
/** 手を止めてから保存するまで。 */
const PAUSE = 1500;

const sent = (s: Session, body: Block[]): Sent => {
  const f = form.peek();
  return { id: s.id, base: s.base, kind: f.kind, title: f.title, summary: f.summary, body: textOf(body), links: f.links.map(({ kind, id }) => ({ kind, id })), reviewMonths: f.reviewMonths, level: f.level, note: f.note };
};

/** 変えた（少し待って下書きに保存）。 */
export function touch(): void {
  turn++;
  if (kept.peek().how !== "sending") kept.value = { ...kept.peek(), how: "changed" };
  clearTimeout(timer);
  timer = setTimeout(() => void keep(), PAUSE);
}
/** まだ保存していない変更があるか。 */
export const unkept = (): boolean => session.peek() !== null && turn !== keptTurn;

/** 下書きを今すぐ保存する（変更がなければ何もしない）。保存できなければ false。 */
export function keep(): Promise<boolean> {
  clearTimeout(timer);
  const s = session.peek();
  const run = chain.then(async () => {
    if (!s || session.peek() !== s || !unkept()) return true;
    const mine = turn;
    kept.value = { ...kept.peek(), how: "sending" };
    try {
      const v = await call<{ at: number }>("draft", sent(s, editor.blocks()));
      keptTurn = mine;
      kept.value = { how: turn === mine ? "kept" : "changed", at: v.at, why: "" };
      return true;
    } catch (e) {
      kept.value = { ...kept.peek(), how: "failed", why: said(e) };
      return false;
    }
  });
  chain = run;
  return run;
}

/** 書く画面を閉じる（下書きは残る）。保存できなければ、確かめる。 */
export async function leave(): Promise<boolean> {
  if (!session.peek()) return true;
  const drafted = kept.peek().at > 0 || unkept();
  if (!(await keep()) && !(await st.sure("下書きの保存に失敗", `このまま閉じると、最後の変更は失われる（${kept.peek().why}）`, "閉じる", true))) return false;
  end();
  if (drafted) status("入力途中の内容を下書きに保存");
  void st.refresh();
  return true;
}
st.leaving.ask = leave;
/** 下書きを破棄して閉じる。 */
export async function throwAway(): Promise<void> {
  const s = session.peek();
  if (!s) return;
  clearTimeout(timer);
  await chain;
  try {
    if (kept.peek().at) await call("discard", { id: s.id });
  } catch (e) {
    status(`下書きの破棄に失敗: ${said(e)}`, "bad");
    return;
  }
  end();
  status("下書きを破棄");
  await Promise.all([st.refresh(false), s.before ? st.reload() : undefined]);
}

// ---- 写真 ---------------------------------------------------------------------------------------------------

/** 載せた写真の様子（figure: 送り終えたもの。local: 貼り付けた絵が手元にあるので、送る前から出せる）。 */
interface Pic { figure: Figure | null; how: "ready" | "sending" | "failed"; local: boolean; why: string; again?: () => void }
export const pics = signal<ReadonlyMap<string, Pic>>(new Map());
const putPic = (id: string, p: Pic): void => { pics.value = new Map(pics.peek()).set(id, p); };

const TAKEN = /^image\/(png|jpeg|gif)$/;
/** 窓口が受け取る形に（PNG・JPEG・GIF はそのまま。ほかの画像と大きすぎるものは、描き直して小さくする）。 */
async function prepared(file: File, max: number): Promise<{ name: string; blob: Blob }> {
  if (TAKEN.test(file.type) && file.size <= max) return { name: file.name, blob: file };
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("画像として読み込み不可（PNG・JPEG・GIF に変換）");
  }
  const canvas = document.createElement("canvas");
  for (let scale = Math.min(1, 4000 / Math.max(bitmap.width, bitmap.height)); scale > 0.05; scale *= 0.7) {
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", 0.92));
    if (blob && blob.size <= max) return { name: `${file.name.replace(/\.[^.]*$/, "")}.jpg`, blob };
  }
  throw new Error("写真のサイズが過大のため送信不可");
}
const running = new Set<Promise<void>>();
/** 送る（失敗したら、その写真に「もう一度」）。 */
function send(id: string, local: boolean, work: () => Promise<{ figure: Figure }>): void {
  const go = async () => {
    putPic(id, { figure: null, how: "sending", local, why: "" });
    try {
      putPic(id, { figure: (await work()).figure, how: "ready", local, why: "" });
    } catch (e) {
      putPic(id, { figure: null, how: "failed", local, why: said(e), again: () => start() });
    }
  };
  const start = () => { const p = go(); running.add(p); void p.finally(() => running.delete(p)); };
  start();
}
/** 貼り付けた・選んだ写真を足す。答えは、本文に載せる ID（送り終わる前に返す）。 */
export function addFile(file: File): string {
  const id = api.newFigure();
  const article = session.peek()!.id;
  putPicture(id, file);
  send(id, true, async () => {
    const { name, blob } = await prepared(file, st.home.peek()?.fileMax ?? 10 * 1024 * 1024);
    return call("figure_add", { article, id, name, data: await base64(blob) });
  });
  return id;
}
/** 観測記録の画像を切り抜いて足す（MIKAGE が切り抜く）。 */
export function addRecord(r: RecordRow, span: number): string {
  const id = api.newFigure();
  const article = session.peek()!.id;
  send(id, false, () => call("figure_from_obs", { article, id, obs: r.id, span }));
  return id;
}

// ---- 公開 ---------------------------------------------------------------------------------------------------

/** 公開を頼んでいる間。 */
export const publishing = signal(false);
/** 公開できない理由。 */
export const trouble = signal("");
/** 書き始めたあとに、ほかの人の版が公開されていた（違いを見せて、上書きするかを選ぶ窓）。 */
export const clash = signal<{ conflict: Conflict; theirs: Revision | null } | null>(null);
/** 書いている間に公開された、ほかの版（一覧の読み直しで気づいたとき）。 */
export const newer = computed(() => {
  const s = session.value;
  const now = s ? st.articleOf(s.id) : undefined;
  return s && now && now.revision > s.base ? now : null;
});
/** 公開すると、管理人の承認を待つか。 */
export const waits = computed(() => { const home = st.home.value; return Boolean(home && session.value && m.needsApproval(home, session.value.before, form.value.kind)); });

/** 今の書きかけの本文（公開するときの形）。 */
export const bodyNow = (): Block[] => tidied(editor.blocks());

async function unready(s: Session): Promise<string> {
  const f = form.peek();
  const body = bodyNow();
  if (!f.title.trim()) return "題名を入力";
  if (!body.length) return "本文を入力";
  const b = s.before;
  const ids = (links: Link[]) => links.map((x) => x.kind + x.id).join();
  if (b && b.kind === f.kind && b.title === f.title.trim() && b.summary === f.summary && b.level === f.level && b.reviewMonths === f.reviewMonths && ids(b.links) === ids(f.links) && textOf(blocksOf(b.body)) === textOf(body)) return "公開中の記事から変更なし";
  while (running.size) await Promise.all(running);
  const bad = shotsOf(body).filter((id) => pics.peek().get(id)?.how === "failed").length;
  return bad ? `写真 ${bad} 枚の送信に失敗。写真の「再試行」を押すか、写真を削除` : "";
}

/** 公開する（承認が要る種類は、管理人に送る）。over: ほかの人の版のあとに、自分の版を重ねる。 */
export async function publish(over = false): Promise<void> {
  const s = session.peek();
  if (!s || publishing.peek()) return;
  publishing.value = true;
  trouble.value = "";
  try {
    trouble.value = await unready(s);
    if (trouble.peek()) return;
    clearTimeout(timer);
    await chain;
    const v = await call<Saved>("save", { ...sent(s, bodyNow()), ...(over ? { over } : {}) });
    if (v.conflict) {
      const theirs = await st.revisionOf(v.conflict.article, v.conflict.revision).catch(() => null);
      clash.value = { conflict: v.conflict, theirs };
      return;
    }
    clash.value = null;
    const title = form.peek().title.trim();
    end();
    status(v.state === "PUBLISHED" ? `「${title}」を公開（版 ${v.revision}）` : `「${title}」を承認待ちに提出。管理人の承認で公開`);
    st.looking.value = "";
    // 下書きの一覧から書いていて公開したら、もうそこにはないので、全部の一覧へ
    if (v.state === "PUBLISHED" && st.where.peek().care === "mine") st.where.value = m.EVERYWHERE;
    await Promise.all([st.refresh(false), st.openArticle(v.article)]);
  } catch (e) {
    trouble.value = said(e);
    // 公開できなかった分も、下書きには残す
    if (unkept()) timer = setTimeout(() => void keep(), PAUSE);
  } finally {
    publishing.value = false;
  }
}

// ---- 離れるとき・つなぎ直したとき ----------------------------------------------------------------------------------

window.addEventListener("beforeunload", (e) => {
  if (!unkept()) return;
  void keep();
  e.preventDefault();
});
document.addEventListener("visibilitychange", () => { if (document.hidden) void keep(); });
currentView.subscribe((v) => { if (v !== "knowledge") void keep(); });
returned.subscribe(() => { if (kept.peek().how === "failed") void keep(); });
// 書いている間は、ほかの人の版に早く気づくように、一覧を 1 分ごとに読み直す
effect(() => {
  if (!session.value) return;
  const look = setInterval(() => { if (!document.hidden) void st.refresh(); }, 60_000);
  return () => clearInterval(look);
});
