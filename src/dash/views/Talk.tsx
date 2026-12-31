// 表示の部品「ミカゲと話す」（設計 A20）: 質問を打つと、MIKAGE の生成 AI（MIKAGE の「ミカゲと話す」と同じモデル・表の説明。
// 窓口は「言葉で作る」と同じ mikage/words）が問い（SQL）を書き、このページで実行して答える（数・表・グラフ。見せ方は
// words.ts の pickShown）。答えは「パネルとして残す」で、このダッシュボードのパネルに（言葉で作ったパネルと同じもの）。
// 1 問ずつ（前の答えは引き継がない）。やりとりはこのページのメモリだけ（閉じると消える。ブラウザにもダッシュボードにも残さない）。
import { useEffect, useMemo, useRef, useState } from "react";
import { effect, signal } from "@preact/signals-react";
import { SendHorizontalIcon } from "lucide-react";
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Note, Notice } from "@/components/app";
import { status } from "../../core/esri";
import { limit, sentCap } from "../../core/limit";
import { mikage } from "../../core/mikage";
import { cellText } from "../../sql/csv";
import { chartFromNote } from "../../notes/note";
import { Chart, autoSpec, fmtNum } from "../../ui/sql/Chart";
import * as sql from "../../ui/sql/state";
import { KIND_LABEL, panelId, type Panel } from "../model";
import { TablePanel } from "../TablePanel";
import { MAX_WORDS, answerWords, wordsPanel, type WordsAnswer } from "../words";
import * as st from "../state";
import type { ViewProps } from "../ViewPanels";

/** 1 つのパネルに残すやりとりの数（古いものから消す）。 */
export const MAX_TURNS = 20;
/** 答えの表に出す行の数（残したパネルはすべて）。 */
const SHOWN_ROWS = 200;

const EXAMPLES = ["今月の観測記録は何件", "種類ごとの観測記録の数", "月ごとの撮像依頼の数の推移", "地名ごとの観測記録の数を地図に"];

interface Made {
  answer: WordsAnswer;
  columns: string[];
  rows: SqlValue[][];
  cut: boolean;
  /** 画像カタログを直近だけ読んだときの言葉（なければ ""）。 */
  note: string;
  panel: Panel;
  problem: string;
  retried: boolean;
}

interface Turn {
  n: number;
  question: string;
  /** 今していること（"" は終わった）。 */
  stage: string;
  error: string;
  made: Made | null;
  /** 残したパネルの ID（"" はまだ）。 */
  kept: string;
}

/** パネルごとのやりとり（このページのメモリだけ）。 */
const talks = signal<Record<string, Turn[]>>({});
const asking = new Map<string, AbortController>();
let serial = 0;
// 表示の上限が変わったら、前の上限で読んだ答えは残さない
let askedCap = "";
effect(() => {
  const cap = sentCap(limit.value);
  if (cap === askedCap) return;
  askedCap = cap;
  for (const ac of asking.values()) ac.abort();
  talks.value = {};
});

function patch(panel: string, n: number, change: Partial<Turn>): void {
  const all = talks.peek();
  const list = all[panel];
  if (!list?.some((t) => t.n === n)) return;
  talks.value = { ...all, [panel]: list.map((t) => (t.n === n ? { ...t, ...change } : t)) };
}

/** 聞く（答えはこのパネルのやりとりに）。 */
async function ask(panel: string, question: string): Promise<void> {
  const n = ++serial;
  const list = [...(talks.peek()[panel] ?? []), { n, question, stage: "送信中…", error: "", made: null, kept: "" }].slice(-MAX_TURNS);
  talks.value = { ...talks.peek(), [panel]: list };
  const ac = new AbortController();
  asking.set(panel, ac);
  const run = (text: string) => st.tryQuery("sql", text);
  try {
    const { answer, result, retried } = await answerWords(question, run, {
      signal: ac.signal, stage: (stage) => patch(panel, n, { stage }), again: (e) => !(e instanceof sql.ManyReads),
    });
    if (ac.signal.aborted) return;
    const { panel: made, problem } = wordsPanel(question, answer, result.columns, result.rows, st.layout.peek().panels.map((p) => p.id));
    patch(panel, n, { stage: "", made: { answer, columns: result.columns, rows: result.rows, cut: result.cut, note: st.spanNote(result), panel: made, problem, retried } });
  } catch (e) {
    patch(panel, n, { stage: "", error: ac.signal.aborted ? "取消" : (e as Error).message });
  } finally {
    if (asking.get(panel) === ac) asking.delete(panel);
  }
}

/** 答えをパネルとして残す（edit: 編集してから）。 */
function keep(panel: string, t: Turn, edit: boolean): void {
  if (!t.made) return;
  const p = { ...t.made.panel, id: panelId(st.layout.peek().panels.map((x) => x.id)) };
  if (edit) {
    st.editorPanel.value = p;
    return;
  }
  st.putPanel(p);
  patch(panel, t.n, { kept: p.id });
  status(`「${p.title}」を追加`);
}

const show = (v: SqlValue | undefined) => (typeof v === "number" ? fmtNum(v) : typeof v === "bigint" ? v.toLocaleString("ja-JP") : cellText(v ?? null));
const NONE = new Set<number>();

/** 答えの見せ方（数・グラフ・表。地図とカレンダーは表で、残すと地図・カレンダー）。 */
function Shown({ m }: { m: Made }) {
  const p = m.panel;
  const rows = useMemo(() => m.rows.slice(0, SHOWN_ROWS), [m]);
  const view = useMemo(() => rows.map((_r, i) => i), [rows]);
  const spec = useMemo(() => (p.chart ? chartFromNote(p.chart, m.columns) : null) ?? autoSpec(m.columns, rows), [p, m, rows]);
  if ((p.kind === "number" || p.kind === "gauge") && rows.length) {
    const at = p.number?.value ? m.columns.indexOf(p.number.value) : -1;
    return (
      <div className="talkNumber flex items-baseline gap-2 py-1">
        <span className="text-3xl font-semibold tabular-nums">{show(at >= 0 ? rows[0][at] : rows.length)}</span>
        {at >= 0 ? <span className="text-sm text-muted-foreground">{m.columns[at]}</span> : null}
      </div>
    );
  }
  if (p.kind === "chart" && rows.length) {
    return (
      <div className="talkChart flex h-52 min-h-0 flex-col">
        <Chart columns={m.columns} rows={rows} view={view} spec={spec} selected={NONE} onSelect={() => {}} small />
      </div>
    );
  }
  if (!rows.length) return <Note>該当なし（0 行）</Note>;
  return (
    <div className="talkTable flex min-h-0 flex-col" style={{ height: Math.min(208, 44 + rows.length * 25) }}>
      <TablePanel columns={m.columns} rows={rows} marked={NONE} clickable={false} onPick={() => {}} looks={null} />
      {m.rows.length > rows.length || m.cut ? <Note className="pt-1">先頭 {rows.length.toLocaleString("ja-JP")} 行（パネルとして残すとすべて表示）</Note> : null}
    </div>
  );
}

function TurnView({ panel, t }: { panel: string; t: Turn }) {
  const [open, setOpen] = useState(false);
  const m = t.made;
  return (
    <div className="talkTurn flex flex-col gap-1">
      <div className="talkQuestion ml-auto max-w-[85%] rounded-lg bg-muted px-2.5 py-1 text-sm whitespace-pre-wrap">{t.question}</div>
      {t.stage ? <Note className="flex items-center gap-1.5"><Spinner className="size-3" />{t.stage}</Note> : null}
      {t.error ? <Notice tone="bad">{t.error}</Notice> : null}
      {m ? (
        <section className="talkAnswer flex flex-col gap-1 rounded-md border p-2" aria-label="回答">
          <div className="text-sm">
            <span className="font-semibold">{m.panel.title}</span>
            <span className="text-muted-foreground">（{KIND_LABEL[m.panel.kind]}・{m.rows.length.toLocaleString("ja-JP")} 行）{m.note}</span>
          </div>
          {m.problem ? <Notice tone="warn">{m.problem}</Notice> : null}
          {m.retried ? <Note>1 回目の SQL がエラーのため、エラーの内容を渡して再作成</Note> : null}
          <Shown m={m} />
          {open ? <pre className="max-h-32 overflow-auto rounded-sm bg-muted p-2 font-mono text-xs whitespace-pre-wrap">{m.answer.sql}</pre> : null}
          <div className="flex flex-wrap items-center gap-1">
            <Button className="talkKeep" size="xs" disabled={Boolean(t.kept)} onClick={() => keep(panel, t, false)}
              title="この回答をダッシュボードのパネルとして追加（「言葉で作る」のパネルと同じ。後から「編集…」で表示方法・題を変更可能）">
              {t.kept ? "追加済み" : "パネルとして残す"}
            </Button>
            <Button size="xs" variant="outline" onClick={() => keep(panel, t, true)}>編集して残す</Button>
            <Button size="xs" variant="ghost" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "SQL を閉じる" : "SQL"}</Button>
          </div>
        </section>
      ) : null}
    </div>
  );
}

export function Talk({ p }: ViewProps) {
  const [q, setQ] = useState("");
  const turns = talks.value[p.id] ?? [];
  const busy = turns.some((t) => t.stage);
  const end = useRef<HTMLDivElement>(null);
  const last = turns.at(-1);
  useEffect(() => { end.current?.scrollIntoView({ block: "nearest" }); }, [turns.length, last?.made, last?.error]);
  if (!mikage.words) {
    return (
      <div className="flex h-full">
        <Note className="m-auto max-w-md px-2 text-center">ミカゲと話す: MIKAGE の生成 AI（ミカゲと話す）の設定なし。MIKAGE の「解析・処理 ▸ 統合データ分析（ブラウザ）」から開く</Note>
      </div>
    );
  }
  const send = (text = q) => {
    const question = text.trim();
    if (!question || busy) return;
    setQ("");
    void ask(p.id, question);
  };
  return (
    <div className="talk flex h-full min-h-0 flex-col gap-2">
      <div className="talkTurns flex min-h-0 flex-1 flex-col gap-3 overflow-auto pr-1">
        {turns.length ? turns.map((t) => <TurnView key={t.n} panel={p.id} t={t} />) : (
          <div className="m-auto flex max-w-md flex-col items-center gap-2 text-center">
            <Note>質問を入力すると、MIKAGE の生成 AI が表をもとに回答（数・表・グラフ）。回答はパネルとして残すことが可能。1 問ごとに独立（前の回答は引き継がない）</Note>
            <div className="flex flex-wrap justify-center gap-1">
              {EXAMPLES.map((x) => <Button key={x} variant="outline" size="xs" onClick={() => send(x)}>{x}</Button>)}
            </div>
          </div>
        )}
        <div ref={end} />
      </div>
      <div className="flex items-center gap-1">
        <Input className="talkText h-8" value={q} maxLength={MAX_WORDS} aria-label="質問" placeholder="例: 先月の種類ごとの観測記録の数" disabled={busy}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }} />
        {busy ? (
          <Button size="sm" variant="outline" onClick={() => asking.get(p.id)?.abort()}>取消</Button>
        ) : (
          <Button className="talkSend" size="sm" disabled={!q.trim()} onClick={() => send()} aria-label="送信"><SendHorizontalIcon />送信</Button>
        )}
      </div>
    </div>
  );
}
