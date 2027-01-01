// 第 4 弾（高度 10）の窓: 言葉で作る（MIKAGE の生成 AI）・計算した指標・しきい値で知らせ。
import { useEffect, useRef, useState } from "react";
import { PlusIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { Note, Notice } from "@/components/app";
import { ReferenceButton } from "../ui/reference/ReferenceButton";
import { sqlField } from "../ui/reference/open";
import { status } from "../core/esri";
import { cellText } from "../sql/csv";
import * as sql from "../ui/sql/state";
import { metricPlace } from "./hints";
import { KIND_LABEL, RULE_OPS, type Panel, type RuleOp } from "./model";
import { answerWords, wordsPanel, MAX_WORDS, type WordsAnswer } from "./words";
import { MAX_EXPR, MAX_METRICS, isMetricName, metricSql, newMetric, type Metric } from "./metrics";
import { ALERT_LEVELS, ALERT_ON, MAX_ALERTS, checkAlerts, newAlert, panelValue, type AlertLevel, type AlertOn, type AlertRule } from "./alerts";
import { fmtDigits } from "./values";
import { panelTitle } from "./PanelExtras";
import { usable } from "./shared"; // 共通の指標
import { SharedBadge } from "./SharedParts";
import * as ss from "./shared-state";
import { alertsOpen, metricsOpen, wordsOpen } from "./opens";
import * as st from "./state";

// ---- 言葉で作る ------------------------------------------------------------------------------------------

const EXAMPLES = ["月ごとの観測記録の数の推移", "先月の地名ごとの記録の数を地図に", "種別ごとの記録の数を棒グラフで", "今月の記録は何件"];

interface Made {
  panel: Panel;
  problem: string;
  answer: WordsAnswer;
  rows: number;
  /** 画像カタログを直近だけ読んだときの言葉（なければ ""）。 */
  note: string;
  columns: string[];
  retried: boolean;
}

/** 言葉で作る: 作りたいパネルを言葉で書くと、MIKAGE の生成 AI が問い（SQL）を書き、ここで実行して見せ方を選ぶ。 */
export function WordsDialog() {
  const open = wordsOpen.value;
  const [q, setQ] = useState("");
  const [stage, setStage] = useState("");
  const [made, setMade] = useState<Made | null>(null);
  const [error, setError] = useState("");
  const abort = useRef<AbortController | null>(null);
  useEffect(() => {
    if (!open) {
      abort.current?.abort();
      setStage("");
    }
  }, [open]);
  if (!open) return null;
  const busy = Boolean(stage);
  const close = () => { wordsOpen.value = false; };
  const run = (text: string) => st.tryQuery("sql", text);
  const make = async () => {
    const question = q.trim();
    if (!question) return;
    setError("");
    setMade(null);
    const ac = new AbortController();
    abort.current = ac;
    try {
      const { answer, result: a, retried } = await answerWords(question, run, { signal: ac.signal, stage: setStage, again: (e) => !(e instanceof sql.ManyReads) });
      if (ac.signal.aborted) return;
      const { panel, problem } = wordsPanel(question, answer, a.columns, a.rows, st.layout.peek().panels.map((p) => p.id));
      setMade({ panel, problem, answer, rows: a.rows.length, note: st.spanNote(a), columns: a.columns, retried });
    } catch (e) {
      if (!ac.signal.aborted) setError((e as Error).message);
    } finally {
      if (abort.current === ac) setStage("");
    }
  };
  const put = (edit: boolean) => {
    if (!made) return;
    close();
    if (edit) st.editorPanel.value = made.panel;
    else {
      st.putPanel(made.panel);
      status(`「${made.panel.title}」を追加`);
    }
    setMade(null);
    setQ("");
  };
  return (
    <Dialog open onOpenChange={(v) => { if (!v) close(); }}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>言葉で作る</DialogTitle>
          <DialogDescription>作成するパネルを言葉で入力。MIKAGE の生成 AI（ミカゲと話すと同じモデル）が問い（SQL）を作成し、ここで実行して表示方法（数値・グラフ・地図・表）を選択</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-2">
          <Textarea id="wordsText" rows={2} value={q} maxLength={MAX_WORDS} aria-label="作成するパネル" placeholder="例: 月ごとの観測記録の数の推移" disabled={busy}
            onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void make(); } }} />
          <div className="flex flex-wrap gap-1">
            {EXAMPLES.map((x) => <Button key={x} variant="outline" size="xs" disabled={busy} onClick={() => setQ(x)}>{x}</Button>)}
          </div>
          {stage ? <Note className="flex items-center gap-1.5"><Spinner className="size-3" />{stage}</Note> : null}
          {error ? <Notice tone="bad">{error}</Notice> : null}
          {made ? (
            <section className="wordsMade flex flex-col gap-1.5 rounded-md border p-2.5" aria-label="作成したパネル">
              <div className="text-sm"><span className="font-semibold">{made.panel.title}</span>（{KIND_LABEL[made.panel.kind]}・{made.rows.toLocaleString("ja-JP")} 行・列 {made.columns.join("、")}）{made.note}</div>
              {made.problem ? <Notice tone="warn">{made.problem}</Notice> : null}
              {made.retried ? <Note>1 回目の SQL がエラーのため、エラーの内容を渡して再作成</Note> : null}
              <pre className="max-h-40 overflow-auto rounded-sm bg-muted p-2 font-mono text-xs whitespace-pre-wrap">{made.answer.sql}</pre>
              <Note>削除済みの記録を除く条件と地名の結合は MIKAGE が追加。配置後に「編集…」で表示方法・題を変更可能</Note>
            </section>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={close}>{busy ? "取消" : "閉じる"}</Button>
          {made ? <Button variant="outline" onClick={() => put(true)}>編集して配置</Button> : null}
          {made ? <Button id="wordsPut" onClick={() => put(false)}>配置</Button> : <Button id="wordsMake" disabled={busy || !q.trim()} onClick={() => void make()}>作成</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---- 計算した指標 ---------------------------------------------------------------------------------------

interface DraftMetric extends Metric {
  orig: string;
  trial?: string;
}

/** 計算した指標: 名前を付けた式。どのパネルの SQL からも 指標(名前) で、データから作るパネルは「値」で選んで使う。 */
export function MetricsDialog() {
  const open = metricsOpen.value;
  const [list, setList] = useState<DraftMetric[]>([]);
  useEffect(() => {
    if (open) setList((st.layout.peek().metrics ?? []).map((m) => ({ ...m, orig: m.name })));
  }, [open]);
  if (!open) return null;
  const data = st.layout.value.data.map((d) => d.name);
  const close = () => { metricsOpen.value = false; };
  const set = (i: number, patch: Partial<DraftMetric>) => setList(list.map((m, k) => (k === i ? { ...m, ...patch, ...(patch.expr !== undefined || patch.data !== undefined ? { trial: undefined } : {}) } : m)));
  // 共通の指標と同じ名前は付けられない（前からあるものは「共通に置き換える」を出す）
  const common = new Map(ss.available.value ? usable(ss.items.value, "metric").map((x) => [x.name, x]) : []);
  const bad = list.map((m, i) => (!m.shared && m.orig !== m.name && common.has(m.name) ? "共通の指標と同じ名前" : !isMetricName(m.name) ? "名前は文字で始め、文字・数字・_ のみ使用可能"
    : list.some((x, k) => k < i && x.name === m.name) ? "同じ名前あり" : !m.expr.trim() ? "式が空" : ""));
  const tryOne = async (i: number) => {
    const m = list[i];
    try {
      const text = metricSql(m, list);
      const a = m.data ? await st.tryHere(text) : await st.tryQuery("sql", text);
      const v = a.rows[0]?.[0];
      set(i, { trial: `現在の値: ${typeof v === "number" ? fmtDigits(v, m.digits) : cellText(v ?? null)}${m.unit ? ` ${m.unit}` : ""}${st.spanNote(a)}` });
    } catch (e) {
      set(i, { trial: `誤り: ${(e as Error).message}` });
    }
  };
  const toShared = (i: number) => {
    const c = ss.clashesHere.peek().find((x) => x.kind === "metric" && x.at === list[i].orig);
    if (!c) return;
    ss.replaceHere(c);
    const now = st.layout.peek().metrics?.find((x) => x.name === c.at);
    if (now) setList(list.map((m, k) => (k === i ? { ...now, orig: now.name } : m)));
  };
  const save = () => {
    const metrics = list.map(({ orig: _o, trial: _t, ...m }) => ({ ...m, expr: m.expr.trim() }));
    const renames = Object.fromEntries(list.filter((m) => m.orig && m.orig !== m.name).map((m) => [m.orig, m.name]));
    st.setMetrics(metrics, renames);
    close();
  };
  return (
    <Dialog open onOpenChange={(v) => { if (!v) close(); }}>
      <DialogContent className="max-h-[90vh] overflow-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>計算した指標</DialogTitle>
          <DialogDescription>名前を付けた式を、すべてのパネルで同じ定義として使用（SQL では 指標(名前)、データから作成するパネルは「値」で選択）。名前を変更すると、使用中のパネルにも反映。「共通」は全ダッシュボードで同じ定義</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-2">
          {list.map((m, i) => (m.shared ? (
            <section key={i} className="metric flex flex-col gap-1 rounded-md border p-2.5" aria-label={`指標 ${m.name}`}>
              <div className="flex flex-wrap items-center gap-1.5 text-sm">
                <b>{m.name}</b><SharedBadge /><Note>データ「{m.data}」{m.unit ? `・${m.unit}` : ""}</Note>
                <span className="flex-1" />
                <Button variant="link" size="xs" onClick={() => { close(); void ss.openPage(m.shared!.id); }}>「共通の指標」の画面で表示</Button>
                <Button variant="ghost" size="icon-xs" aria-label={`指標「${m.name}」をこのダッシュボードから除外`} title="このダッシュボードから除外（共通の指標は削除されない）" onClick={() => setList(list.filter((_x, k) => k !== i))}><XIcon /></Button>
              </div>
              {m.note ? <Note>{m.note}</Note> : null}
              <pre className="overflow-auto rounded-sm bg-muted p-2 font-mono text-xs whitespace-pre-wrap">{m.expr}</pre>
            </section>
          ) : (
            <section key={i} className="metric flex flex-col gap-1 rounded-md border p-2.5" aria-label={`指標 ${m.name || i + 1}`}>
              <div className="flex flex-wrap items-center gap-1.5">
                <Input className="h-8 w-40" value={m.name} aria-label="指標の名前" placeholder="判読率" aria-invalid={Boolean(bad[i])} onChange={(e) => set(i, { name: e.target.value.trim() })} />
                <NativeSelect size="sm" value={m.data} aria-label="指標のデータ" onChange={(e) => set(i, { data: e.target.value })}>
                  <NativeSelectOption value="">データを指定しない（表に問い合わせる式）</NativeSelectOption>
                  {data.map((d) => <NativeSelectOption key={d} value={d}>データ「{d}」の行を集計</NativeSelectOption>)}
                </NativeSelect>
                <Input className="h-8 w-20" value={m.unit} aria-label="単位" placeholder="単位" onChange={(e) => set(i, { unit: e.target.value })} />
                <span className="flex-1" />
                <Button variant="ghost" size="icon-xs" aria-label={`指標「${m.name}」を削除`} onClick={() => setList(list.filter((_x, k) => k !== i))}><XIcon /></Button>
              </div>
              <Textarea rows={2} className="font-mono text-xs" value={m.expr} maxLength={MAX_EXPR} {...sqlField(`指標「${m.name}」の式`, "sql", "expr", metricPlace(m, list))} data-metric={i} aria-label="指標の式" spellCheck={false}
                placeholder={m.data ? "SUM(CASE WHEN STATUS = '判読済み' THEN 1 ELSE 0 END) * 100.0 / COUNT(*)" : "(SELECT COUNT(*) FROM TBL_IMAGE_DONE) * 100.0 / (SELECT COUNT(*) FROM TBL_CATALOG)"}
                onChange={(e) => set(i, { expr: e.target.value })} />
              <Input className="h-8" value={m.note} aria-label="指標の説明" placeholder="説明（定義の文。例: 判読済みの画像 ÷ 新着の画像）" onChange={(e) => set(i, { note: e.target.value })} />
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="outline" size="xs" disabled={Boolean(bad[i])} onClick={() => void tryOne(i)}>試しに実行</Button>
                <ReferenceButton area={() => document.querySelector<HTMLTextAreaElement>(`textarea[data-metric="${i}"]`)} />
                {m.trial ? <Note className={m.trial.startsWith("誤り") ? "text-destructive" : ""}>{m.trial}</Note> : null}
                {bad[i] ? <Note className="text-destructive">{bad[i]}</Note> : null}
                {m.orig && m.orig === m.name && common.has(m.name) ? <><Note className="text-warning">共通の指標と同じ名前</Note><Button variant="outline" size="xs" onClick={() => toShared(i)}>共通に置き換え</Button></> : null}
              </div>
            </section>
          )))}
          {!list.length ? <Note>指標なし。「指標を追加」で作成</Note> : null}
          <Button variant="outline" size="sm" className="self-start" disabled={list.length >= MAX_METRICS} onClick={() => setList([...list, { ...newMetric(), data: data[0] ?? "", orig: "" }])}><PlusIcon />指標を追加</Button>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={close}>取消</Button>
          <Button id="metricsApply" disabled={bad.some(Boolean)} onClick={save}>反映</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---- しきい値で知らせ -------------------------------------------------------------------------------------

const OP_LABEL: Record<RuleOp, string> = { ">": "より大きい", ">=": "以上", "<": "より小さい", "<=": "以下", "=": "と同じ", "!=": "と異なる" };

/** 見られる値（パネルの種類による）。 */
function onsFor(p: Panel | undefined): [AlertOn, string][] {
  return ALERT_ON.filter(([k]) => k === "value" || k === "rows" || (k === "unusual" && (p?.kind === "chart" || p?.kind === "obsUnusual")) || (k === "projected" && p?.kind === "goal"));
}

/** しきい値で知らせ: 更新のたび（自動更新も）に決まりを見て、当たれば画面の上に知らせ、パネルの縁を色付きに。 */
export function AlertsDialog() {
  const open = alertsOpen.value;
  const [list, setList] = useState<AlertRule[]>([]);
  useEffect(() => {
    if (open) setList(st.layout.peek().alerts ?? []);
  }, [open]);
  if (!open) return null;
  const panels = st.layout.value.panels.filter((p) => p.kind !== "text" && p.kind !== "selector");
  const close = () => { alertsOpen.value = false; };
  const set = (i: number, patch: Partial<AlertRule>) => setList(list.map((a, k) => (k === i ? { ...a, ...patch } : a)));
  const results = st.results.value;
  const now = st.lastRun.value ?? Date.now();
  const fresh = () => {
    let n = list.length + 1;
    while (list.some((a) => a.id === `a${n}`)) n++;
    return `a${n}`;
  };
  return (
    <Dialog open onOpenChange={(v) => { if (!v) close(); }}>
      <DialogContent className="max-h-[90vh] overflow-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>しきい値の通知</DialogTitle>
          <DialogDescription>開いたとき・更新のたび（自動更新を含む）にパネルの値を確認し、該当すれば画面の上部に通知を表示し、パネルの縁を黄・赤で強調</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-2">
          {list.map((a, i) => {
            const p = panels.find((x) => x.id === a.panel);
            const ans = results[a.panel]?.answer;
            const cols = ans ? ans.columns.filter((_c, k) => ans.rows.some((r) => typeof r[k] === "number")) : [];
            const v = p && ans ? panelValue(p, ans, a, now) : null;
            const hit = p && ans ? checkAlerts([a], [p], { [p.id]: ans }, now).length > 0 : false;
            return (
              <section key={a.id} className="alertRule flex flex-col gap-1 rounded-md border p-2.5" aria-label={`通知 ${i + 1}`}>
                <div className="flex flex-wrap items-center gap-1.5">
                  <NativeSelect size="sm" value={a.panel} aria-label="確認するパネル" onChange={(e) => set(i, { panel: e.target.value, column: "", on: "value" })}>
                    <NativeSelectOption value="">パネルを選択</NativeSelectOption>
                    {panels.map((x) => <NativeSelectOption key={x.id} value={x.id}>{panelTitle(x) || KIND_LABEL[x.kind]}</NativeSelectOption>)}
                  </NativeSelect>
                  <NativeSelect size="sm" value={a.on} aria-label="確認する値" onChange={(e) => set(i, { on: e.target.value as AlertOn })}>
                    {onsFor(p).map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
                  </NativeSelect>
                  {a.on === "value" && p && p.kind !== "number" && p.kind !== "gauge" && p.kind !== "goal" ? (
                    <NativeSelect size="sm" value={a.column} aria-label="値の列" onChange={(e) => set(i, { column: e.target.value })}>
                      <NativeSelectOption value="">1 行目の最初の数</NativeSelectOption>
                      {cols.map((c) => <NativeSelectOption key={c} value={c}>{c}（1 行目）</NativeSelectOption>)}
                    </NativeSelect>
                  ) : null}
                  <span className="flex-1" />
                  <Button variant="ghost" size="icon-xs" aria-label={`通知 ${i + 1} を削除`} onClick={() => setList(list.filter((_x, k) => k !== i))}><XIcon /></Button>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs">が</span>
                  <Input type="number" className="h-8 w-28" value={String(a.value)} aria-label="しきい値" onChange={(e) => set(i, { value: Number(e.target.value) || 0 })} />
                  <NativeSelect size="sm" value={a.op} aria-label="比較方法" onChange={(e) => set(i, { op: e.target.value as RuleOp })}>
                    {RULE_OPS.map((o) => <NativeSelectOption key={o} value={o}>{OP_LABEL[o]}</NativeSelectOption>)}
                  </NativeSelect>
                  <span className="text-xs">とき</span>
                  <NativeSelect size="sm" value={a.level} aria-label="通知の強さ" onChange={(e) => set(i, { level: e.target.value as AlertLevel })}>
                    {ALERT_LEVELS.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
                  </NativeSelect>
                </div>
                <Input className="h-8" value={a.text} aria-label="通知の文" placeholder="通知の文（空欄なら「パネル: 値（しきい値 を超えた）」。{値}・{パネル}・{しきい値} を差し込み）" onChange={(e) => set(i, { text: e.target.value })} />
                {p ? <Note>{v === null ? "現在の値: なし（パネルの結果を待つか、値の列を確認）" : `現在の値: ${fmtDigits(v, null)}${hit ? "（該当）" : ""}`}</Note> : null}
              </section>
            );
          })}
          {!list.length ? <Note>通知なし。「通知を追加」で作成</Note> : null}
          <Button variant="outline" size="sm" className="self-start" disabled={list.length >= MAX_ALERTS || !panels.length} onClick={() => setList([...list, newAlert(fresh(), panels[0]?.id ?? "")])}><PlusIcon />通知を追加</Button>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={close}>取消</Button>
          <Button id="alertsApply" disabled={list.some((a) => !a.panel)} onClick={() => { st.setAdvanced({ alerts: list }); close(); }}>反映</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
