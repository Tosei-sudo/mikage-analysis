// MIKAGE の見せ方の部品のパネル: 衛星の状況（衛星ごとの稼働・制限あり・撮像停止と直近の画像の数）と、画像のカード（新着画像と同じカード）。
import { useEffect, useMemo, useRef, useState } from "react";
import { effect, signal } from "@preact/signals-react";
import { CheckIcon, MapPinIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Note, Notice } from "@/components/app";
import { status } from "../core/esri";
import { limit, nameOver, overText, sentCap, tableOver } from "../core/limit";
import { returned } from "../core/link";
import { mikage } from "../core/mikage";
import { nameKey } from "../sql/text";
import { valueText } from "../core/zone";
import { pushAll } from "../many";
import type { Answer } from "../ui/sql/state";
import * as sql from "../ui/sql/state";
import * as masters from "./masters";
import * as st from "./state";
import type { Panel } from "./model";
import { SAT_KIND_COLORS } from "./templates";
import { splitList } from "./trees";
import { RECENT_DAYS, SAT_STATES, STATE_COLORS, type SatState, type Shots, shotsOf, shotsSql, tally, whenText } from "./satstatus";
import { CARD_STEP, cardColumns, cardRows, type CardRow } from "./image-cards";
import { catalogOfData, catalogTables } from "./mikage-views";
import * as api from "../feed/api";
import { afterWrite, written } from "./input-api";
import type { FeedState, Review } from "../feed/model";
import { defaultConditions, doneText } from "../feed/model";
import { ReviewBadge } from "../feed/FeedView";
import { pickRows } from "./ObsPanels";
import { useReadMark } from "./views/common";

const fmt = (n: number) => n.toLocaleString("ja-JP");
const text = (v: unknown) => (v === null || v === undefined ? "" : String(v));

// ---- 衛星の状況 ---------------------------------------------------------------------------------------

/** 直近の画像の数を読み直す間隔（ミリ秒）。 */
const SHOTS_MS = 10 * 60_000;
/** センサーの名前（名前を比べる形）ごとの直近の画像の数。null は読んでいない・画像カタログなし。cap: 数えたときの表示の上限。 */
const shots = signal<{ counts: Map<string, Shots>; at: number; note: string; cap: string } | null>(null);
let shotsJob: { cap: string; done: Promise<void> } | null = null;

/** 画像カタログ（すべて）の直近 30 日の画像を読んで数える（読んでいる最中ならその終わりを待つ。表示の上限が違えば数え直す）。 */
function loadShots(force = false): Promise<void> {
  const had = shots.peek();
  const over = limit.peek();
  const cap = over?.key ?? "";
  if (shotsJob?.cap === cap) return shotsJob.done;
  if (!force && had?.cap === cap && Date.now() - had.at < SHOTS_MS) return Promise.resolve();
  const r = st.resolver();
  const catalogs = catalogTables();
  const texts = catalogs.filter((t) => !over || !tableOver(over, t)).map((t) => shotsSql(r, t.name)).filter((x): x is string => Boolean(x));
  if (!texts.length) {
    shots.value = { counts: new Map(), at: Date.now(), note: over && catalogs.length ? `画像の数: ${overText(over)}` : "画像カタログなし", cap };
    return Promise.resolve();
  }
  const job = { cap, done: Promise.resolve() };
  job.done = (async () => {
    const rows: unknown[][] = [];
    const failed: string[] = [];
    for (const t of texts) {
      try {
        pushAll(rows, (await sql.query("sql", t, {}, { over })).rows as unknown[][]);
      } catch (e) {
        failed.push((e as Error).message);
      }
    }
    if (shotsJob === job) shots.value = { counts: tally(rows), at: Date.now(), note: failed.length ? `画像の数の一部を取得不可（${failed[0]}）` : "", cap };
  })().finally(() => { if (shotsJob === job) shotsJob = null; });
  shotsJob = job;
  return job.done;
}

interface SatLine {
  row: number;
  name: string;
  series: string;
  kind: string;
  state: SatState;
  reason: string;
  impact: string;
  expected: string;
  overdue: boolean;
  planned: string;
  plannedText: string;
}

function satLines(a: Answer): SatLine[] {
  const at = (c: string) => a.columns.indexOf(c);
  const get = (r: unknown[], c: string) => (at(c) >= 0 ? text(r[at(c)]) : "");
  return a.rows.map((r, row) => {
    const s = get(r, "状態");
    return {
      row, name: get(r, "衛星"), series: get(r, "シリーズ"), kind: get(r, "種別"), state: (SAT_STATES as readonly string[]).includes(s) ? (s as SatState) : "稼働",
      reason: get(r, "理由"), impact: get(r, "影響"), expected: get(r, "復旧見込み"), overdue: Number(get(r, "見込み超過")) === 1,
      planned: get(r, "障害予定"), plannedText: get(r, "予定の内容"),
    };
  });
}

const KIND_ORDER = ["光学", "SAR", "IR"];

function StateBadge({ state }: { state: SatState | "障害予定" }) {
  const color = STATE_COLORS[state];
  return (
    <Badge variant="outline" className="satState shrink-0 font-semibold" data-state={state}
      style={state === "稼働" || state === "障害予定" ? { color, borderColor: color } : { color: "#fff", background: color, borderColor: color }}>
      {state}
    </Badge>
  );
}

export function SatStatusBody({ p, a, r }: { p: Panel; a: Answer; r?: st.PanelResult }) {
  const lines = useMemo(() => satLines(a), [a]);
  useEffect(() => {
    void masters.load(["satellite"]);
    void loadShots();
    const t = window.setInterval(() => { if (!document.hidden) void loadShots(); }, SHOTS_MS);
    return () => window.clearInterval(t);
  }, []);
  const counts = shots.value?.cap === (limit.value?.key ?? "") ? shots.value : null;
  const sat = masters.satellites.value;
  const namesOf = (name: string) => [name, ...(sat?.aliases ?? []).filter((x) => nameKey(x.name) === nameKey(name)).flatMap((x) => splitList(x.alias))];
  const marked = r?.marked;
  const clickable = Boolean(r?.dims?.length);
  const pick = (rows: number[], add: boolean) => { if (clickable) st.selectRows(p, rows, add); };
  /** 状態の札: その衛星をまとめて選ぶ（もう一度押すと外す）。 */
  const pickAll = (rows: number[], label: string, add: boolean) => { if (clickable) pickRows(p, r, rows, `衛星の状況: ${label}`, add); };
  const sum = (s: SatState) => lines.filter((l) => l.state === s);
  const planned = lines.filter((l) => l.planned);
  const kinds = [...KIND_ORDER.filter((k) => lines.some((l) => l.kind === k)), ...[...new Set(lines.map((l) => l.kind))].filter((k) => !KIND_ORDER.includes(k))];
  return (
    <div className="satStatus flex h-full min-h-0 flex-col gap-1.5">
      <div className="satSummary flex shrink-0 flex-wrap items-center gap-1.5 text-xs">
        {([...SAT_STATES].reverse() as SatState[]).map((s) => {
          const list = sum(s);
          return (
            <button key={s} type="button" data-state={s} disabled={!list.length || !clickable}
              className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 enabled:cursor-pointer enabled:hover:bg-accent disabled:opacity-60"
              title={list.length ? `${s}の衛星を選択（Ctrl で追加）` : undefined} onClick={(e) => pickAll(list.map((l) => l.row), s, e.ctrlKey || e.metaKey)}>
              <span className="size-2 rounded-full" style={{ background: STATE_COLORS[s] }} />{s}<b className="tabular-nums">{fmt(list.length)}</b>
            </button>
          );
        })}
        {planned.length ? (
          <button type="button" data-state="障害予定" disabled={!clickable}
            className="inline-flex items-center gap-1 rounded-full border border-dashed px-2 py-0.5 enabled:cursor-pointer enabled:hover:bg-accent" style={{ borderColor: STATE_COLORS.障害予定 }}
            title="障害予定のある衛星を選択（Ctrl で追加）" onClick={(e) => pickAll(planned.map((l) => l.row), "障害予定", e.ctrlKey || e.metaKey)}>
            障害予定<b className="tabular-nums">{fmt(planned.length)}</b>
          </button>
        ) : null}
      </div>
      <div className="min-h-0 flex-1 overflow-auto" role="list">
        {kinds.map((k) => (
          <section key={k} className="mb-1">
            <h4 className="sticky top-0 z-[1] bg-card px-1 py-0.5 text-xs font-semibold text-muted-foreground">{k || "（種別なし）"}<span className="ml-1 font-normal">{fmt(lines.filter((l) => l.kind === k).length)}</span></h4>
            {lines.filter((l) => l.kind === k).map((l) => {
              const s = counts && counts.note !== "画像カタログなし" ? shotsOf(namesOf(l.name), counts.counts) : null;
              return (
                <div key={l.row} role="listitem" data-row={l.row} data-sat={l.name} data-state={l.state}
                  className={cn("satRow grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-2 rounded-md border-b px-1.5 py-1", clickable && "cursor-pointer hover:bg-accent/50", marked?.has(l.row) && "bg-primary/10 ring-1 ring-primary/40")}
                  onClick={(e) => pick([l.row], e.ctrlKey || e.metaKey || e.shiftKey)}>
                  <span className="mt-1.5 size-2.5 rounded-full" style={{ background: SAT_KIND_COLORS[l.kind] ?? "#64748b" }} title={l.kind} />
                  <div className="min-w-0">
                    <div className="flex min-w-0 items-baseline gap-1.5">
                      <b className="overflow-hidden text-sm text-ellipsis whitespace-nowrap">{l.name}</b>
                      {l.series ? <span className="overflow-hidden text-xs text-ellipsis whitespace-nowrap text-muted-foreground">{l.series}</span> : null}
                    </div>
                    {l.state !== "稼働" ? (
                      <div className="satWhy text-xs [overflow-wrap:anywhere]">
                        {[l.reason, l.impact].filter(Boolean).join("・")}
                        <span className={cn("ml-1.5 whitespace-nowrap", l.overdue ? "font-semibold text-destructive" : "text-muted-foreground")}>
                          {l.expected ? (l.overdue ? `復旧見込み ${whenText(l.expected)} を超過` : `復旧見込み ${whenText(l.expected)}`) : "復旧見込み 未定"}
                        </span>
                      </div>
                    ) : null}
                    {l.planned ? (
                      <div className="satPlanned text-xs [overflow-wrap:anywhere]" style={{ color: STATE_COLORS.障害予定 }}>
                        {whenText(l.planned)} から障害予定{l.plannedText ? `: ${l.plannedText}` : ""}
                      </div>
                    ) : null}
                  </div>
                  <div className="flex flex-col items-end gap-0.5">
                    <StateBadge state={l.state} />
                    {s ? (
                      <span className="satShots text-[11px] whitespace-nowrap text-muted-foreground tabular-nums" title={s.last ? `最新の画像 ${whenText(s.last)}` : `直近 ${RECENT_DAYS[1]} 日の画像なし`}>
                        {RECENT_DAYS[0]} 日 {fmt(s.recent)}・{RECENT_DAYS[1]} 日 {fmt(s.month)} 枚
                      </span>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </section>
        ))}
      </div>
      <Note className="shrink-0">
        {counts === null ? "画像の数を集計中…" : counts.note === "画像カタログなし" ? "画像カタログなし（画像の数は非表示）"
          : `画像の数: 撮像日時が直近 ${RECENT_DAYS[0]} 日・${RECENT_DAYS[1]} 日（${whenText(valueText(counts.at))} 集計${counts.note ? `。${counts.note}` : ""}）`}
      </Note>
    </div>
  );
}

// ---- 画像のカード -------------------------------------------------------------------------------------

/** MIKAGE の新着画像の窓口の様子（カタログの画像ファイルの有無・前の画像を閉じるか）。 */
const feedInfo = signal<{ state: FeedState | null; error: string } | null>(null);
let feedJob: Promise<void> | null = null;
/** again: 前に聞けなかった（または誤りがあった）ときだけ聞き直す。 */
function loadFeed(again = false): Promise<void> {
  const had = feedInfo.peek();
  if (feedJob || (had && !(again && had.error))) return feedJob ?? Promise.resolve();
  feedJob = api.feedState()
    .then((s) => { feedInfo.value = { state: s, error: s.problem || "" }; })
    .catch((e) => { feedInfo.value = { state: null, error: (e as Error).message }; })
    .finally(() => { feedJob = null; });
  return feedJob;
}

/**
 * カタログごとのサムネイルの有無（MIKAGE の検索の作り plan の thumb。設定ファイルの thumbnail）。
 * サムネイルのないカタログでは頼まない（MIKAGE は 400 を返す）。聞けなければ false（「サムネイルなし」。データを
 * 読み直したときに聞き直す）。
 */
const thumbs = signal<Map<string, boolean>>(new Map());
const thumbAsked = new Set<string>();
/** 撮像日時の条件なしで聞く（撮像日時の列がないカタログも外さない）。 */
const planOf = (catalog: string) => api.feedPlan({ ...defaultConditions(catalog), acquired: { kind: "none" } });
async function loadThumbs(label: string): Promise<void> {
  if (thumbAsked.has(label)) return;
  thumbAsked.add(label);
  let found: boolean | undefined;
  let answered = true;
  try {
    found = (await planOf(label)).catalogs.find((c) => c.label === label)?.thumb;
  } catch { /* 版のグループの 1 つ（カタログの欄にない名前）: すべてのカタログで聞き直す */ }
  if (found === undefined) {
    try {
      found = (await planOf("")).catalogs.find((c) => c.label === label)?.thumb;
    } catch { answered = false; /* MIKAGE が答えない */ }
  }
  if (!answered) thumbAsked.delete(label);
  thumbs.value = new Map(thumbs.peek()).set(label, Boolean(found));
}

interface Mark {
  markable: boolean;
  done: number | null;
  review: Review | null;
  records: number | null;
}
/** MIKAGE に渡した画像の判読済み・評価・観測記録の数（カードの鍵ごと）。 */
const marks = signal<Map<string, Mark>>(new Map());
const asking = new Set<string>();
/** 聞いている間に MIKAGE が書いたもの（答えは書く前のことがある）: 答えが届いたら、もう一度聞く。 */
const askAgain = new Map<string, CardRow>();
const marking = signal<Set<string>>(new Set());
const markNotes = signal<string[]>([]);
/** 表示の上限が変わったら、数を聞き直す（表ごと上限を超えるものは出さない）。 */
let markedCap = "";
effect(() => {
  const cap = sentCap(limit.value);
  if (cap === markedCap) return;
  markedCap = cap;
  asking.clear();
  askAgain.clear();
  marks.value = new Map();
  markNotes.value = [];
});

/**
 * まだ渡していない画像を MIKAGE に渡し（サムネイル・開くの前に要る）、判読済み・評価・観測記録の数を聞く。
 * again: 渡した画像も聞き直す（MIKAGE の画面やほかの部品で判読済みにした・観測記録が増えた。聞けるまでは前の表示のまま）。
 */
async function markCards(cards: CardRow[], again = false): Promise<void> {
  if (again) for (const c of cards) if (asking.has(c.key)) askAgain.set(c.key, c);
  const fresh = cards.filter((c) => (again || !marks.peek().has(c.key)) && !asking.has(c.key));
  if (!fresh.length) return;
  for (const c of fresh) asking.add(c.key);
  const over = limit.peek();
  const cap = sentCap(over);
  const hides = (table: string) => over !== null && nameOver(over, table);
  try {
    const m = await api.feedMarks(fresh.map((c) => c.found), cap);
    if (cap !== markedCap) return;
    const next = new Map(marks.peek());
    for (const c of fresh) {
      const id = c.found.id;
      next.set(c.key, {
        markable: m.done !== null && Boolean(id) && !hides("TBL_IMAGE_DONE"),
        done: m.done !== null && id in m.done && !hides("TBL_IMAGE_DONE") ? m.done[id] || 0 : null,
        review: m.reviews === null || hides("TBL_IMAGE_REVIEW") ? null : m.reviews[id] ?? null,
        records: m.records === null || hides("TBL_OBSERVATION") ? null : m.records[id] ?? 0,
      });
    }
    marks.value = next;
    markNotes.value = m.notes;
  } catch (e) {
    status((e as Error).message, "bad");
  } finally {
    if (cap === markedCap) {
      for (const c of fresh) asking.delete(c.key);
      const more = fresh.flatMap((c) => askAgain.get(c.key) ?? []);
      for (const c of more) askAgain.delete(c.key);
      void markCards(more, true);
    }
  }
}

async function setDone(c: CardRow, done: boolean): Promise<void> {
  marking.value = new Set([...marking.peek(), c.key]);
  try {
    const r = await api.feedDone([c.key], done);
    const next = new Map(marks.peek());
    const had = next.get(c.key);
    if (had && c.key in r.done) next.set(c.key, { ...had, done: r.done[c.key] });
    marks.value = next;
    afterWrite(r.wrote ?? []);
  } catch (e) {
    status(`${c.id}: ${(e as Error).message}`, "bad");
  } finally {
    const left = new Set(marking.peek());
    left.delete(c.key);
    marking.value = left;
  }
}

async function command(name: "open" | "map" | "record", c: CardRow): Promise<void> {
  const closePrevious = feedInfo.peek()?.state?.last?.choices?.closePrevious ?? true;
  try {
    const done = await api.feedCommand(name, c.key, { closePrevious });
    if (done.message) status(`${c.id}: ${done.message}`);
  } catch (e) {
    status(`${c.id}: ${(e as Error).message}`, "bad");
  }
}

function Thumb({ c, ready, read }: { c: CardRow; ready: boolean; read: unknown }) {
  const [failed, setFailed] = useState(false);
  // データを読み直したら・MIKAGE につなぎ直したら、読めなかったサムネイルをもう一度
  const back = returned.value;
  useEffect(() => setFailed(false), [read, back]);
  const known = thumbs.value.get(c.catalog);
  const none = failed || known === false;
  return (
    <div className="thumb grid aspect-[27/20] w-full place-items-center overflow-hidden rounded-md bg-muted">
      {ready && known && !none
        ? <img src={api.thumbUrl(c.key)} alt={`${c.id} のサムネイル`} loading="lazy" className="block size-full object-contain" onError={() => setFailed(true)} />
        : <span className="text-xs text-muted-foreground">{none ? "サムネイルなし" : "確認中…"}</span>}
    </div>
  );
}

function ImageCard({ c, on, files, read, pick }: { c: CardRow; on: boolean; files: boolean; read: unknown; pick: (add: boolean) => void }) {
  const m = marks.value.get(c.key);
  const busy = marking.value.has(c.key);
  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();
  return (
    <article data-key={c.key} data-row={c.row} onClick={(e) => pick(e.ctrlKey || e.metaKey || e.shiftKey)}
      className={cn("imageCard flex min-w-0 cursor-pointer flex-col gap-1 rounded-lg border bg-card p-1.5 text-card-foreground shadow-xs hover:bg-accent/30",
        m?.done !== null && m?.done !== undefined && "done", on && "bg-primary/10 ring-2 ring-primary/40")}>
      <Thumb c={c} ready={Boolean(m)} read={read} />
      <div className="flex min-w-0 items-baseline gap-1.5">
        <b className="id overflow-hidden text-[13px] text-ellipsis whitespace-nowrap" title={c.id}>{c.id}</b>
      </div>
      <div className="overflow-hidden text-xs text-ellipsis whitespace-nowrap text-muted-foreground tabular-nums" title={[c.acquired, c.sensor, c.angle, c.catalog].filter(Boolean).join("・")}>
        {[c.acquired, c.sensor, c.angle].filter(Boolean).join("・")}
      </div>
      <div className="flex flex-wrap gap-1">
        {m?.review ? <ReviewBadge review={m.review} /> : null}
        {m && m.records !== null ? (
          <Badge variant="outline" className={cn("recs font-normal text-muted-foreground", m.records && "border-success text-success")}>
            {m.records ? `観測記録 ${fmt(m.records)} 件` : "観測記録なし"}
          </Badge>
        ) : null}
        {m?.done !== null && m?.done !== undefined ? <Badge className="doneBadge bg-success text-white"><CheckIcon />判読済み{m.done ? ` ${doneText(m.done)}` : ""}</Badge> : null}
      </div>
      <div className="mt-auto flex flex-wrap gap-1" onClick={stop}>
        {files
          ? <Button size="xs" disabled={!m} onClick={() => void command("open", c)} title="画像ファイルを MIKAGE（QGIS）で開いて、その画像へ移動">MIKAGE で開く</Button>
          : <Button size="xs" disabled={!m} onClick={() => void command("record", c)} title="観測記録の画像一覧に追加（画像 ID・撮像日時・範囲はカタログから取得）">ファイルなしで記録</Button>}
        <Button variant="outline" size="xs" disabled={!m} onClick={() => void command("map", c)} title="QGIS の地図をこの画像の範囲へ移動して点滅" aria-label="MIKAGE の地図に表示"><MapPinIcon />地図</Button>
        {m?.markable && m.done === null ? (
          <Button variant="outline" size="xs" className="markDone" disabled={busy} onClick={() => void setDone(c, true)}
            title="この画像の判読の終了を記録（新着画像の判読済みと同じ。判読の履歴に追加）"><CheckIcon />判読済み</Button>
        ) : null}
        {m?.markable && m.done !== null ? (
          <Button variant="ghost" size="xs" className="undo text-muted-foreground" disabled={busy} onClick={() => void setDone(c, false)} title="判読済みを取消（判読の履歴からも削除）">取消</Button>
        ) : null}
      </div>
    </article>
  );
}

export function ImageCardsBody({ p, a, r }: { p: Panel; a: Answer; r?: st.PanelResult }) {
  const cat = useMemo(() => catalogOfData(p.data), [p.data]);
  const cards = useMemo(() => (cat ? cardRows(a.columns, a.rows, cardColumns(cat.table), cat.label, cat.table.url) : []), [a, cat]);
  const [count, setCount] = useState(CARD_STEP);
  const shown = cards.slice(0, count);
  const sig = shown.map((c) => c.key).join("\n");
  const read = useReadMark(p.data);
  const wasRead = useRef(read);
  useEffect(() => {
    if (!mikage.on) return;
    const again = wasRead.current !== read;
    wasRead.current = read;
    void loadFeed(again);
    for (const label of new Set(shown.map((c) => c.catalog))) void loadThumbs(label);
    void markCards(shown, again);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig, read]);
  // 入力の部品・新着画像が書いた（観測記録・画像の評価・判読済み）: 出ているカードの印だけ聞き直す
  const wroteAt = written.value.at;
  const sawWrite = useRef(wroteAt);
  useEffect(() => {
    if (!mikage.on || sawWrite.current === wroteAt) return;
    sawWrite.current = wroteAt;
    void markCards(shown, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wroteAt]);
  if (!mikage.on) return <Note className="m-auto text-center">画像のカードは MIKAGE から開いた場合のみ使用可能（サムネイル・判読済み・画像を開く操作は MIKAGE が実行）</Note>;
  if (!cat) return <Notice tone="warn" className="m-1">設定ファイルに画像カタログ（imageCatalogs）なし</Notice>;
  const info = feedInfo.value;
  const entry = info?.state?.catalogs.find((x) => x.label === cat.label);
  const files = entry ? entry.files : true;
  const clickable = Boolean(r?.dims?.length);
  const marked = r?.marked;
  return (
    <div className="imageCards flex h-full min-h-0 flex-col gap-1">
      {info?.error ? <Notice tone="warn" className="shrink-0">{info.error}</Notice> : null}
      {!cards.length && a.rows.length ? <Notice tone="warn" className="shrink-0">画像のオブジェクト ID（OBJECTID）の列なし（問いに OBJECTID を含める）</Notice> : null}
      <div className="@container min-h-0 flex-1 overflow-auto">
        <div className="grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-2">
          {shown.map((c) => <ImageCard key={c.key} c={c} on={Boolean(marked?.has(c.row))} files={files} read={read} pick={(add) => { if (clickable) st.selectRows(p, [c.row], add); }} />)}
        </div>
        {cards.length > count ? (
          <div className="py-2 text-center"><Button variant="outline" size="sm" onClick={() => setCount(count + CARD_STEP)}>さらに表示（残り {fmt(cards.length - count)} 枚）</Button></div>
        ) : null}
      </div>
      <Note className="shrink-0">
        {fmt(cards.length)} 枚{r?.base ? `（全体 ${fmt(r.base.rows.length)} 件から絞り込み）` : ""}・{cat.label}{markNotes.value.length ? `。${markNotes.value.join("。")}` : ""}
      </Note>
    </div>
  );
}
