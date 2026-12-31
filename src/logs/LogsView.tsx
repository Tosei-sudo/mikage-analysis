// 画面「ログ分析」（ポータルの「開発者グループ」。tsudo 2026-12-24・12-27）: 上に期間とログの選択、原因ごとのまとめ、下に時刻順の一覧、右に選んだ失敗。
// 監査ログ（この PC・共有フォルダの全員）と ArcGIS Server のログを、時計の差を直して 1 つの時間に並べる。読むだけ。
// 上の切り替えで「MIKAGE のバージョン」（VersionsView.tsx）と「稼働状況」（UptimeView.tsx）。
import { useEffect, useMemo, useRef, useState } from "react";
import { signal } from "@preact/signals-react";
import { ChevronLeftIcon, ChevronRightIcon, CopyIcon, DatabaseIcon, DownloadIcon, FilePlusIcon, RefreshCwIcon, SquareIcon, XIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Check, InlineField, Note, Notice, Section } from "@/components/app";
import { cn } from "@/lib/utils";
import { status } from "../core/esri";
import { timeText } from "../core/zone";
import { copyText, fileStamp, saveCsv } from "../export/save";
import { csvText } from "../sql/csv";
import { pageTables, showResult, sql as sqlText, mode as sqlMode } from "../ui/sql/state";
import { ticketsOn } from "../ui/graph/state";
import { later } from "../ui/later";
import { views } from "../ui/views";
import type { Built, Group } from "./match";
import type { Line } from "./model";
import * as st from "./state";
import { LOG_COLUMNS, logRow } from "./rows";
import { LOG_SQL, logTable } from "./table";
import * as up from "./uptime-state";
import { LastLook, MuteButton, UptimeView } from "./UptimeView";
import { VersionsView } from "./VersionsView";
import { LEVEL_WORD, badgeOf, candidateText, candidatesOf, detailText, exact, placeWord, short, sideWord, spanText, whatOf } from "./words";

// 失敗からチケットを作る（チケットのタブがあるときだけ。使うときに読む）
const FromLog = later(() => import("../tickets/FromLog").then((x) => x.FromLog));

let started = false;

const search = signal("");
const onlyBad = signal(true);
const many = (n: number) => n.toLocaleString("ja-JP");

export function LogsView() {
  // はじめてタブを出したとき: 何が読めるかを MIKAGE に聞き、今日のログを読む
  useEffect(() => {
    if (started) return;
    started = true;
    pageTables.value = [...pageTables.peek().filter((t) => t.name !== logTable.name), logTable];
    void st.open();
  }, []);
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" id="logsRoot">
      <TopBar />
      {st.screen.value === "uptime" ? <UptimeView /> : st.screen.value === "versions" ? <VersionsView files={<Files />} /> : <Causes />}
    </div>
  );
}

function Causes() {
  return (
    <>
      <Situation />
      <div className="flex min-h-0 flex-1">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <Groups />
          <Timeline />
        </div>
        <aside className="w-[22rem] shrink-0 min-[1400px]:w-[26rem] overflow-auto border-l bg-background" aria-label="選択した失敗"><Detail /></aside>
      </div>
    </>
  );
}

// ---- 上の欄 ---------------------------------------------------------------------------------------------

function TopBar() {
  const screen = st.screen.value;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b px-3 py-2" role="toolbar" aria-label="ログ分析">
      <h2 className="text-sm font-semibold whitespace-nowrap">ログ分析</h2>
      <ToggleGroup type="single" variant="outline" size="sm" value={screen} aria-label="調べること" onValueChange={(v) => { if (v) st.show(v as st.Screen); }}>
        <ToggleGroupItem value="causes" className="px-3 text-xs" title="保存の失敗などの原因を、ArcGIS Server のログと突き合わせて調べる">失敗の原因</ToggleGroupItem>
        <ToggleGroupItem value="versions" className="px-3 text-xs" title="誰が・どの PC で・どのバージョンの MIKAGE を使用しているか">MIKAGE のバージョン</ToggleGroupItem>
        {st.start.value?.uptime ? <ToggleGroupItem value="uptime" className="px-3 text-xs" title="ArcGIS・画像の取り込み・定期処理・軌道と予報が動いているか">稼働状況</ToggleGroupItem> : null}
      </ToggleGroup>
      {screen === "uptime" ? <UptimeBar /> : <LogBar />}
    </div>
  );
}

function UptimeBar() {
  return (
    <>
      <LastLook />
      <span className="flex-1" />
      <MuteButton />
      <Button size="sm" disabled={up.busy.value} title="確認用の PC が最後に残した記録を再読み込み（この画面からは確認しない）" onClick={() => void st.reload()}>{up.busy.value ? <Spinner /> : <RefreshCwIcon />}最新を取得</Button>
    </>
  );
}

function LogBar() {
  const s = st.start.value;
  const file = useRef<HTMLInputElement>(null);
  const skipped = st.skipped.value;
  const versions = st.screen.value === "versions";
  const busy = versions ? st.usesBusy.value : st.loading.value;
  const again = () => void st.reload();
  const pickPeriod = (p: st.Period) => {
    if (p === "custom" && !st.fromText.peek()) {
      const r = st.range();
      if (r) {
        st.fromText.value = timeText(r.from).replace(" ", "T").slice(0, 16);
        st.toText.value = timeText(r.to).replace(" ", "T").slice(0, 16);
      }
    }
    st.period.value = p;
    if (p !== "custom") again();
  };
  const add = async (list: File[]) => {
    const bad = await st.addFiles(list);
    if (bad.length) status(`ログとして読み取れないファイル: ${bad.join("、")}（MIKAGE の監査ログ（.jsonl・.csv）か、ArcGIS Server のログ（.log・JSON）を選択）`, "bad");
  };
  return (
    <>
      {versions ? (
        <InlineField label="期間" title="この期間に MIKAGE を使用した人と PC">
          <NativeSelect size="sm" value={st.days.value} onChange={(e) => { st.days.value = e.target.value; again(); }}>
            {st.DAYS.map(([v, label]) => <NativeSelectOption key={v} value={v}>{label}</NativeSelectOption>)}
          </NativeSelect>
        </InlineField>
      ) : <Period pick={pickPeriod} />}
      <Check className="text-xs" checked={st.useHere.value} disabled={!s?.here} title={s?.here === false ? "この PC に監査ログなし（設定ファイルの auditLog）" : "この PC の監査ログ"}
        onChange={(v) => { st.useHere.value = v; again(); }}>この PC</Check>
      <Check className="text-xs" checked={st.useShared.value && Boolean(s?.shared)} disabled={!s?.shared} onChange={(v) => { st.useShared.value = v; again(); }}
        title={s?.shared ? `${s.shared}\n各 PC から ${s.sendMinutes} 分ごとに送信（未送信の行は非表示）` : "設定ファイルに監査ログの送信先フォルダなし（auditLog.folder）"}>送信先フォルダ（全員）</Check>
      {versions ? null : s?.sites.map((x) => (
        <Check key={x.url} className="text-xs" checked={!skipped.has(x.url)} title={`${x.url}\nArcGIS Server のログ（管理者か公開者の権限が必要）`} onChange={(v) => {
          st.skipped.value = new Set(v ? [...skipped].filter((u) => u !== x.url) : [...skipped, x.url]);
          again();
        }}>ArcGIS Server{s.sites.length > 1 ? `（${x.name}）` : ""}</Check>
      ))}
      {!versions && s?.sites.length ? (
        <InlineField label="サーバーのログ">
          <NativeSelect size="sm" value={st.serverLevel.value} onChange={(e) => { st.serverLevel.value = e.target.value; again(); }}>
            {st.LEVELS.map(([v, label]) => <NativeSelectOption key={v} value={v}>{label}</NativeSelectOption>)}
          </NativeSelect>
        </InlineField>
      ) : null}
      {versions ? null : (
        <Check className="text-xs" checked={st.withOk.value} title="失敗しなかった操作の監査ログも取得（失敗の前後の操作を確認）" onChange={(v) => { st.withOk.value = v; if (v) onlyBad.value = false; again(); }}>成功した操作も表示</Check>
      )}
      <span className="flex-1" />
      <Button variant="outline" size="sm" title="監査ログ（.jsonl・.csv）か ArcGIS Server のログのファイル（.log）を選択して追加。ファイルはこのページ内での読み込みのみ" onClick={() => file.current?.click()}><FilePlusIcon />ファイルを追加…</Button>
      <input ref={file} type="file" multiple accept=".log,.jsonl,.csv,.json,.xml,.txt" className="hidden" aria-label="ログのファイル" onChange={(e) => {
        const list = [...(e.target.files ?? [])];
        e.target.value = "";
        void add(list);
      }} />
      {busy ? <Button variant="outline" size="sm" disabled={versions} onClick={() => st.stop()}>{versions ? <><Spinner />読み取り中</> : <><SquareIcon />取消<Spinner /></>}</Button>
        : <Button size="sm" onClick={again}><RefreshCwIcon />最新を取得</Button>}
    </>
  );
}

function Period({ pick }: { pick: (p: st.Period) => void }) {
  return (
    <>
      <InlineField label="期間">
        <NativeSelect size="sm" value={st.period.value} onChange={(e) => pick(e.target.value as st.Period)}>
          {st.PERIODS.map(([v, label]) => <NativeSelectOption key={v} value={v}>{label}</NativeSelectOption>)}
        </NativeSelect>
      </InlineField>
      {st.period.value === "custom" ? (
        <span className="inline-flex items-center gap-1 text-xs">
          <Input type="datetime-local" className="h-7 w-44 text-xs" max="9999-12-31T23:59" aria-label="期間の開始日時" value={st.fromText.value} onChange={(e) => { st.fromText.value = e.target.value; }} />〜
          <Input type="datetime-local" className="h-7 w-44 text-xs" max="9999-12-31T23:59" aria-label="期間の終了日時" value={st.toText.value} onChange={(e) => { st.toText.value = e.target.value; }} />
        </span>
      ) : null}
    </>
  );
}

const secondsText = (s: number) => (Math.abs(s) < 0.05 ? "差なし" : `${Math.abs(s).toFixed(1)} 秒${s > 0 ? "進み" : "遅れ"}`);

/** 選んで足したログのファイル。 */
function Files() {
  const files = st.files.value;
  if (!files.length) return null;
  const causes = st.screen.value === "causes";
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="text-muted-foreground">追加したファイル:</span>
      {files.map((f) => (
        <Badge key={f.file.name} variant="outline" className="gap-1 pr-1">
          {f.file.name}（{f.kind === "server" ? "ArcGIS Server" : "監査ログ"} {many(f.audit.length + f.server.length)} 行）
          <button type="button" aria-label={`${f.file.name} を削除`} title="削除" className="rounded hover:bg-muted" onClick={() => { st.files.value = files.filter((x) => x !== f); }}><XIcon className="size-3" /></button>
        </Badge>
      ))}
      {files.some((f) => f.kind === "server") ? (
        <InlineField label="ファイルの時刻" title="ArcGIS Server のログのファイルの時刻には、時間帯の記載なし">
          <NativeSelect size="sm" value={st.filesUtc.value ? "utc" : "local"} onChange={(e) => void st.readFilesAs(e.target.value === "utc")}>
            <NativeSelectOption value="local">この PC と同じ時間帯</NativeSelectOption>
            <NativeSelectOption value="utc">UTC</NativeSelectOption>
          </NativeSelect>
        </InlineField>
      ) : null}
      {causes && st.outside.value ? <span className="text-warning">期間の外で非表示: {many(st.outside.value)} 行</span> : null}
    </div>
  );
}

function Situation() {
  const lines = st.built.value.lines;
  const server = useMemo(() => lines.filter((l) => l.side === "server").length, [lines]);
  const web = useMemo(() => lines.filter((l) => l.web).length, [lines]);
  const unsure = useMemo(() => lines.filter((l) => !l.sure).length, [lines]);
  const ahead = Object.entries(st.ahead.value);
  const read = st.read.value;
  const problems = [st.startError.value, st.error.value, ...st.problems.value].filter(Boolean);
  return (
    <div className="flex flex-col gap-1.5 border-b px-3 py-1.5 text-xs">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-muted-foreground" role="status" aria-label="読み取りの状況">
        {st.loading.value ? <span className="inline-flex items-center gap-1.5"><Spinner className="size-3" />{st.loading.value}</span> : null}
        <span title="Web: 統合データ分析（ブラウザ）のエラーと操作">MIKAGE {many(lines.length - server)} 行{web ? `（うち Web ${many(web)} 行）` : ""}・ArcGIS Server {many(server)} 行{read ? `（${timeText(read.from)} 〜 ${timeText(read.to)}）` : ""}</span>
        {ahead.length ? <span title="サーバーの応答の時刻（Date）とこの PC の時計の差">時計の差: {ahead.map(([h, s]) => `${ahead.length > 1 ? `${h} は` : "サーバーが"} ${secondsText(s)}`).join("、")}<b className="ml-1 font-semibold text-success">（補正して並べ替え済み）</b></span> : null}
        {unsure ? <span className="text-warning">時計の差が不明で未補正: {many(unsure)} 行</span> : null}
      </div>
      <Files />
      {problems.length ? <Notice tone="warn" className="py-1.5 text-xs">{problems.join("\n")}</Notice> : null}
    </div>
  );
}

// ---- 原因ごとのまとめ -------------------------------------------------------------------------------------

const TH = "sticky top-0 z-[1] h-7 overflow-hidden text-ellipsis whitespace-nowrap border-b bg-muted px-2 text-left font-semibold";
const TD = "h-7 overflow-hidden text-ellipsis whitespace-nowrap border-b border-border/60 px-2";

function Groups() {
  const { groups } = st.built.value;
  const chosen = st.shownGroup.value?.key;
  const total = groups.reduce((n, g) => n + (g.serverOnly ? 0 : g.times), 0);
  const people = (g: Group) => (g.people.length ? `${g.people.length} 人` : "不明");
  const openSql = () => {
    sqlText.value = LOG_SQL;
    sqlMode.value = "sql";
    showResult("table");
    views.show("sql");
  };
  return (
    <section aria-label="原因ごとのまとめ" className="flex max-h-[42%] min-h-32 flex-col border-b px-3 py-2">
      <div className="mb-1 flex items-center gap-2">
        <h3 className="text-xs font-semibold">原因ごとのまとめ</h3>
        <span className="text-xs text-muted-foreground">{groups.length ? `${many(groups.length)} 種類・${many(total)} 回` : ""}</span>
        <Button variant="ghost" size="xs" className="ml-auto" title="読み込んだ行を SQL の表 LOGS として集計（SQL・地図の画面へ）" disabled={!st.read.value} onClick={openSql}><DatabaseIcon />SQL で集計</Button>
      </div>
      {groups.length ? (
        <div className="min-h-0 flex-1 overflow-auto rounded-md border bg-surface">
          <table className="w-full table-fixed border-collapse text-xs">
            <colgroup><col /><col style={{ width: "max(20%, 10.5rem)" }} /><col style={{ width: "3.5rem" }} /><col style={{ width: "3.5rem" }} /><col style={{ width: "10.5rem" }} /><col style={{ width: "7rem" }} /></colgroup>
            <thead><tr><th className={TH}>原因</th><th className={TH}>表</th><th className={cn(TH, "text-right")}>回数</th><th className={TH}>人</th><th className={TH}>最初 〜 最後</th><th className={TH}>サーバーのログ</th></tr></thead>
            <tbody>
              {groups.map((g) => (
                <tr key={g.key} aria-selected={g.key === chosen} tabIndex={0} className={cn("cursor-pointer outline-none hover:bg-muted/60 focus-visible:bg-muted", g.key === chosen && "bg-accent hover:bg-accent")}
                  onClick={() => st.pickGroup(g)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); st.pickGroup(g); } }}>
                  <td className={TD} title={g.cause.title}>{badgeOf(g.cause) ? <Badge variant="outline" className="mr-1.5 h-4 px-1.5 text-[10px]">{badgeOf(g.cause)}</Badge> : null}{g.cause.title}</td>
                  <td className={TD} title={g.table}>{g.table || "—"}</td>
                  <td className={cn(TD, "text-right tabular-nums")} title={g.rows ? `拒否された行 ${many(g.rows)} 件` : undefined}>{many(g.times)}</td>
                  <td className={TD} title={g.people.join("、")}>{people(g)}</td>
                  <td className={cn(TD, "tabular-nums")}>{spanText(g)}</td>
                  <td className={cn(TD, !g.server && !g.serverOnly && "text-muted-foreground")} title={g.serverOnly ? "対応する MIKAGE の監査ログなし（他のアプリからの操作か、未送信の PC）" : undefined}>
                    {g.serverOnly ? "サーバーのみ" : g.server ? `${many(g.server)} 行と一致` : "なし"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <Note>{st.loading.value ? "読み取り中…" : st.read.value ? "この期間に失敗・エラーの記録なし" : ""}</Note>}
    </section>
  );
}

// ---- 時刻順の一覧 -----------------------------------------------------------------------------------------

const ROW = 26;
const CELL = "h-[26px] overflow-hidden text-ellipsis whitespace-nowrap border-b border-border/60 px-2";
/** 一覧の内容（失敗は理由、ほかは対象）。 */
function textOf(l: Line, table: string): string {
  if (l.side === "server") return l.text;
  const what = whatOf(l);
  const count = l.rows ? ` ${many(l.rows)} 件` : "";
  const more = l.repeated ? `（ほか ${many(l.repeated)} 回）` : "";
  // 表のない行（開いた画像・書いたファイルなど）は、その対象
  const target = table || (l.url && !/^https?:/.test(l.url) ? l.url : "");
  return [`${what}${count}${more}`, target, l.text, placeWord(l)].filter(Boolean).join(" ｜ ");
}
const matches = (l: Line, words: string[], b: Built): boolean => {
  if (!words.length) return true;
  const all = [l.text, l.user, l.from, l.service, l.url, l.code, sideWord(l), placeWord(l), whatOf(l), b.failures.get(l.key)?.table ?? "", b.failures.get(l.key)?.cause.title ?? ""].join("\n").toLowerCase();
  return words.every((w) => all.includes(w));
};

function Timeline() {
  const b = st.built.value;
  const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
  const bad = onlyBad.value;
  const list = useMemo(() => b.lines.filter((l) => (!bad || l.level !== "info") && matches(l, words, b)), [b, bad, words.join(" ")]);
  const f = st.shownFailure.value;
  const key = f?.line.key ?? "";
  const box = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(0);
  const [height, setHeight] = useState(300);
  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setHeight(e.contentRect.height));
    if (box.current) ro.observe(box.current);
    return () => ro.disconnect();
  }, []);
  // 選んだ失敗の行が見えるように（一覧で押した行は見えているので動かない）
  useEffect(() => {
    const at = key ? list.findIndex((l) => l.key === key) : -1;
    const el = box.current;
    if (at < 0 || !el) return;
    const y = at * ROW;
    if (y < el.scrollTop || y + 3 * ROW > el.scrollTop + el.clientHeight) el.scrollTop = Math.max(0, y - el.clientHeight / 2);
  }, [key, list]);
  const first = Math.max(0, Math.floor(top / ROW) - 10);
  const last = Math.min(list.length, Math.ceil((top + height) / ROW) + 10);
  const save = () => {
    const now = st.built.peek();
    saveCsv(`ログ分析_${fileStamp()}.csv`, csvText(LOG_COLUMNS.map((c) => c.name), list.map((l) => logRow(l, now, st.tableOfLine(l)))), { what: "web-log", used: st.usedOf(list), count: list.length });
  };
  return (
    <section aria-label="時刻順" className="flex min-h-0 flex-1 flex-col px-3 py-2">
      <div className="mb-1 flex flex-wrap items-center gap-2">
        <h3 className="text-xs font-semibold">時刻順</h3>
        <span className="text-xs text-muted-foreground" aria-label="行の数">{many(list.length)} 行</span>
        <span className="flex-1" />
        <Check className="text-xs" checked={bad} onChange={(v) => { onlyBad.value = v; }}>警告とエラーのみ</Check>
        <Input type="search" className="h-7 w-56 text-xs" placeholder="文字で絞り込み" aria-label="文字で絞り込み" value={search.value} onChange={(e) => { search.value = e.target.value; }} />
        <Button variant="outline" size="sm" disabled={!list.length} onClick={save} title="表示中の行を CSV に保存"><DownloadIcon />CSV で保存…</Button>
      </div>
      <div ref={box} onScroll={(e) => setTop(e.currentTarget.scrollTop)} tabIndex={0} className="min-h-0 flex-1 overflow-auto rounded-md border bg-surface outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
        <table className="w-full table-fixed border-collapse text-xs">
          <colgroup><col style={{ width: "8.5rem" }} /><col style={{ width: "8rem" }} /><col style={{ width: "11rem" }} /><col /></colgroup>
          <thead><tr><th className={TH}>時刻</th><th className={TH}>出力元</th><th className={TH}>人（PC・マシン）</th><th className={TH}>内容</th></tr></thead>
          <tbody>
            {first > 0 ? <tr style={{ height: `${first * ROW}px` }} /> : null}
            {list.slice(first, last).map((l) => {
              const mine = l.key === key;
              const owned = Boolean(key) && !mine && (b.owner.get(l.key) === key || b.echo.get(l.key) === key);
              const text = textOf(l, st.tableOfLine(l));
              return (
                <tr key={l.key} data-side={l.side} data-of={mine ? "failure" : owned ? "matched" : undefined} onClick={() => st.pickLine(l)}
                  className={cn("cursor-pointer hover:brightness-95", l.side === "server" && "bg-warning/10", (mine || owned) && "bg-destructive/15", mine && "font-semibold")}>
                  <td className={cn(CELL, "tabular-nums")} title={`${exact(l.at)}${l.raw === l.at ? "" : `\nログの時刻: ${exact(l.raw)}`}${l.sure ? "" : "\n時計の差が不明で未補正"}`}>{short(l.at)}{l.sure ? "" : " ?"}</td>
                  <td className={cn(CELL, l.level === "error" ? "text-destructive" : l.level === "warn" ? "text-warning" : "")}>{sideWord(l)}・{LEVEL_WORD[l.level]}</td>
                  <td className={CELL} title={`${l.user}（${l.from}）`}>{[l.user, l.from].filter(Boolean).join("（") + (l.user && l.from ? "）" : "")}</td>
                  <td className={CELL} title={text}>{text}</td>
                </tr>
              );
            })}
            {last < list.length ? <tr style={{ height: `${(list.length - last) * ROW}px` }} /> : null}
          </tbody>
        </table>
      </div>
      <div className="mt-1 flex flex-wrap gap-x-4 text-xs text-muted-foreground">
        {([["bg-surface", "MIKAGE の監査ログ（Web は統合データ分析のブラウザ）"], ["bg-warning/10", "ArcGIS Server のログ"], ["bg-destructive/15", "選択した失敗と、対応する行"]] as const).map(([c, t]) => (
          <span key={t} className="inline-flex items-center gap-1.5"><span className={cn("inline-block h-3 w-5 rounded-[2px] border", c)} />{t}</span>
        ))}
      </div>
    </section>
  );
}

// ---- 選んだ失敗 -------------------------------------------------------------------------------------------

/** はじめに出す列の数。 */
const FEW = 6;

function Detail() {
  const f = st.shownFailure.value;
  const g = st.shownGroup.value;
  const [all, setAll] = useState(false);
  const key = f?.line.key;
  useEffect(() => setAll(false), [key]);
  if (!f) return <Section title="選択した失敗"><Note>左の「原因ごとのまとめ」か「時刻順」の行を選択すると、原因の推定・拒否された列と値・対処・対応するサーバーのログを表示</Note></Section>;
  const l = f.line;
  const list = candidatesOf(f);
  const look = f.cause.look ?? "numbers";
  const shown = all ? list : list.slice(0, FEW);
  const at = g ? g.failures.indexOf(f) : -1;
  const go = (n: number) => { const x = g?.failures[at + n]; if (x) st.failure.value = x.line.key; };
  const copy = async () => {
    try {
      await copyText(detailText(f, g), { what: "web-log", used: st.usedOf([l, ...f.server]), count: 1 + f.server.length });
      status("詳細をコピー", "ok");
    } catch (e) {
      status(`コピー不可: ${(e as Error).message}`, "bad");
    }
  };
  return (
    <>
      <Section title="選択した失敗" actions={g && g.failures.length > 1 && at >= 0 ? (
        <>
          <Button variant="ghost" size="icon-xs" aria-label="前の失敗" title="同じ原因の前の失敗" disabled={at <= 0} onClick={() => go(-1)}><ChevronLeftIcon /></Button>
          <span className="text-xs tabular-nums text-muted-foreground">{many(at + 1)} / {many(g.failures.length)}</span>
          <Button variant="ghost" size="icon-xs" aria-label="次の失敗" title="同じ原因の次の失敗" disabled={at >= g.failures.length - 1} onClick={() => go(1)}><ChevronRightIcon /></Button>
        </>
      ) : undefined}>
        <div className="mb-1 text-xs text-muted-foreground">原因（推定）</div>
        <h4 className="text-sm font-semibold text-destructive">{f.cause.title}{badgeOf(f.cause) ? <Badge variant="outline" className="ml-1.5 h-4 px-1.5 align-middle text-[10px]">{badgeOf(f.cause)}</Badge> : null}</h4>
        {f.cause.why ? <p className="mt-1 text-xs leading-relaxed">{f.cause.why}</p> : null}
        <dl className="mt-2 grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-2 gap-y-0.5 text-xs [&_dd]:break-words [&_dt]:text-muted-foreground">
          <dt>時刻</dt><dd className="tabular-nums">{exact(l.at)}{l.sure ? "" : "（時計の差が不明で未補正）"}</dd>
          <dt>人</dt><dd>{l.user || "不明"}（{l.from || "不明"}）</dd>
          <dt>操作</dt><dd>{l.web ? "Web・" : ""}{whatOf(l)}{l.rows ? ` ${many(l.rows)} 件` : ""}{l.ms !== null ? `・${(l.ms / 1000).toFixed(2)} 秒` : ""}</dd>
          {l.screen ? <><dt>画面</dt><dd>{l.screen}</dd></> : null}
          {l.panels.length ? <><dt>パネル</dt><dd>{l.panels.join("、")}</dd></> : null}
          <dt>表</dt><dd title={l.url}>{f.table || "不明"}</dd>
        </dl>
      </Section>
      {list.length ? (
        <Section title={look === "chars" ? "拒否された行の文字数（多い順）" : "拒否された行の数値（大きい順）"} label="拒否された列と値">
          <table className="w-full border-collapse text-xs">
            <tbody>
              {shown.map((c) => (
                <tr key={c.column} data-first={c.first || undefined} className={cn("border-b border-border/60", c.first && "bg-destructive/10 font-semibold")}>
                  <td className="py-1 pr-2 pl-1.5 break-all">{c.column}</td>
                  <td className="py-1 pr-1.5 text-right tabular-nums whitespace-nowrap">{candidateText(c, look)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {list.length > FEW ? <Button variant="link" size="xs" className="px-0" onClick={() => setAll(!all)}>{all ? "上位のみ表示" : `ほか ${many(list.length - FEW)} 列も表示`}</Button> : null}
          <Note className="mt-1">
            {f.cause.column ? `サーバーが指摘した列: ${f.cause.column}`
              : look === "chars" ? "どの列かはサーバーの理由に記載なし。長い列から確認"
                : "どの列かはサーバーの理由に記載なし。色付きは整数の桁が最も大きい列（列の桁数は、MIKAGE からは不明）"}
            {l.refused.length > 1 ? `。拒否された ${many(l.refused.length)} 行のうち最大の値` : ""}{l.refusedCut ? `（ほか ${many(l.refusedCut)} 行は記録を省略）` : ""}
          </Note>
        </Section>
      ) : f.cause.look && l.side === "mikage" ? <Section title="拒否された列と値"><Note>記録なし（列と値を記録する版より前の MIKAGE の記録か、値のない行）</Note></Section> : null}
      {f.cause.remedy ? <Section title="対処"><p className="text-xs leading-relaxed">{f.cause.remedy}</p></Section> : null}
      <Section title="対応するサーバーのログ">
        {f.server.length ? (
          <>
            <div className="mb-1.5 flex flex-wrap gap-1" aria-label="対応の決め手">{f.because.map((x) => <Badge key={x} variant="secondary" className="h-5 text-[11px]">{x}</Badge>)}</div>
            <ul className="flex flex-col gap-1.5">
              {f.server.map((s) => (
                <li key={s.key} className="rounded-md bg-warning/10 px-2 py-1.5 text-xs">
                  <div className="text-muted-foreground"><span className="tabular-nums">{short(s.at)}</span>・{LEVEL_WORD[s.level]}・{s.kind || s.from}{s.code ? `・${s.code}` : ""}{s.user ? `・${s.user}` : ""}</div>
                  <div className="mt-0.5 break-words whitespace-pre-wrap">{s.text}</div>
                </li>
              ))}
            </ul>
          </>
        ) : <Note>{l.side === "server" ? "サーバーのログのみの失敗（対応する MIKAGE の監査ログなし）" : "対応する行なし"}</Note>}
      </Section>
      {l.text || l.trace ? (
        <Section title={l.side === "server" ? "サーバーのログの文" : "MIKAGE の監査ログの理由"}>
          <p className="text-xs break-words whitespace-pre-wrap">{l.text}</p>
          {l.trace ? <pre className="mt-1.5 max-h-60 overflow-auto rounded bg-muted p-2 text-[11px]">{l.trace}</pre> : null}
        </Section>
      ) : null}
      <Section>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button variant="outline" size="sm" onClick={() => void copy()}><CopyIcon />詳細をコピー</Button>
          {ticketsOn.value ? <FromLog failure={f} group={g} /> : null}
        </div>
      </Section>
    </>
  );
}
