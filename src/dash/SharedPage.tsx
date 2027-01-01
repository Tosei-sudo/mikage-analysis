// 「共通の指標」の画面（ダッシュボードの一覧・パネルの ⓘ から）: 左に一覧、真ん中に定義・変更履歴・同じ名前の一覧、右に「保存すると変わるもの」。
// 足す・変える・廃止は担当「管理者」だけ（ほかの人は見るだけ）。動きは shared-state.ts。
import { useMemo, useState, type ReactNode } from "react";
import { ArrowLeftIcon, ArrowRightIcon, ChevronDownIcon, ChevronRightIcon, HistoryIcon, PlusIcon, SearchIcon, TriangleAlertIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { FieldRow, Note, Notice } from "@/components/app";
import { ReferenceButton } from "../ui/reference/ReferenceButton";
import { sqlField } from "../ui/reference/open";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { dayText, timeText } from "../core/zone";
import { sharedMetricPlace } from "./hints";
import { CLASH_WORDS, type Draft, KIND_WORD, NAME_MAX, NOTE_MAX, REASON_MAX, type SharedItem, isNews, lineDiff } from "./shared";
import * as ss from "./shared-state";
import { SharedBadge, metricText } from "./SharedParts";
import * as st from "./state";

const CARD = "rounded-lg border bg-card p-3 shadow-xs";

export function SharedPage() {
  const tab = ss.tab.value;
  return (
    <div className="sharedPage flex min-h-0 flex-1 flex-col bg-background">
      <div className="flex items-center gap-2 border-b px-4 py-2">
        <Button variant="ghost" size="sm" onClick={() => void ss.closePage()}><ArrowLeftIcon />{st.item.value ? `「${st.item.value.title}」に戻る` : "一覧"}</Button>
        <h2 className="text-base font-semibold">共通の指標</h2>
        <Note className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap">全ダッシュボードで共通の定義{ss.canEdit.value ? "" : "（追加・変更は担当「管理者」のみ）"}</Note>
      </div>
      {ss.loadError.value ? <Notice tone="bad" className="mx-4 mt-3">共通の指標の取得に失敗: {ss.loadError.value}</Notice> : null}
      <div className="flex min-h-0 flex-1 gap-3 overflow-auto p-4 max-lg:flex-col">
        <Items />
        <div className="flex min-w-0 flex-1 flex-col gap-3 lg:overflow-auto">
          {tab === "clashes" ? <Clashes /> : tab === "history" ? <History /> : ss.draft.value ? <Form d={ss.draft.value} /> : <Empty />}
        </div>
        {tab === "form" && ss.draft.value ? <Effects d={ss.draft.value} /> : null}
      </div>
    </div>
  );
}

function Empty() {
  if (!ss.items.value.length && !ss.loadError.value) return <div className={cn(CARD, "flex flex-col items-start gap-2")}><Note>登録なし。{ss.canEdit.value ? "標準の指標（撮像率など）を登録するか、「追加」で作成" : "担当「管理者」の人が登録すると、ここに一覧表示"}</Note><First /></div>;
  return null;
}

/** はじめの指標の登録（管理者。設定ファイルにある表の分だけ）。 */
function First() {
  const names = ss.firstLeft.value.filter((x) => x.kind === "metric").map((x) => x.name);
  if (!names.length) return null;
  return (
    <div className="sharedFirst flex flex-col items-start gap-1.5">
      <Button size="sm" variant={ss.items.value.length ? "outline" : "default"} disabled={ss.busy.value} onClick={() => void ss.saveFirst()}>標準の指標を登録（{names.length} 個）</Button>
      <Note>{names.join("・")}</Note>
    </div>
  );
}

// ---- 左: 一覧 -----------------------------------------------------------------------------------------

function Items() {
  const [text, setText] = useState("");
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const [old, setOld] = useState(false);
  const all = ss.items.value;
  const find = text.trim().toLowerCase();
  const hit = (x: SharedItem) => !find || `${x.name}\n${x.note}`.toLowerCase().includes(find);
  const live = all.filter((x) => old || !x.retired || x.id === ss.chosen.value);
  const groups = live.filter((x) => x.kind === "data").map((d) => ({ d, list: live.filter((x) => x.kind === "metric" && x.source === d.id && (hit(x) || hit(d))) })).filter((g) => hit(g.d) || g.list.length);
  // 元のデータだけが廃止のものは、指標の見出しがなくなるので最後に
  const lost = live.filter((x) => x.kind === "metric" && hit(x) && !groups.some((g) => g.d.id === x.source));
  const retired = all.filter((x) => x.retired).length;
  const clashes = ss.clashes.value.length;
  const row = (x: SharedItem) => (
    <button key={x.id} type="button" aria-current={ss.chosen.value === x.id && ss.tab.value !== "clashes" ? "true" : undefined} data-shared={x.name} onClick={() => void ss.choose(x.id)}
      className={cn("sharedItem flex w-full items-center gap-2 rounded-md py-1.5 pr-2 pl-6 text-left text-sm hover:bg-accent/60 aria-[current]:bg-accent aria-[current]:font-semibold", x.retired && "text-muted-foreground")}>
      <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap">{x.name}</span>
      {x.retired ? <Badge variant="outline">廃止</Badge> : isNews(x) ? <span className="size-1.5 rounded-full bg-amber-500" title="直近 30 日に定義の変更あり" /> : null}
      {ss.boards.value ? <span className="shrink-0 text-xs font-normal text-muted-foreground tabular-nums">{ss.panelCount(x.id)} パネル</span> : null}
    </button>
  );
  return (
    <aside aria-label="共通の指標の一覧" className={cn(CARD, "flex shrink-0 flex-col gap-2 lg:w-76")}>
      <div className="flex items-center gap-2">
        <h3 className="flex-1 text-sm font-semibold">一覧</h3>
        {ss.canEdit.value ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button id="sharedAdd" variant="outline" size="xs"><PlusIcon />追加</Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem disabled={!all.some((x) => x.kind === "data" && !x.retired)} onSelect={() => void ss.start("metric")}>共通の指標（式）</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void ss.start("data")}>共通のデータ（元になる SQL）</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>
      <InputGroup className="h-8">
        <InputGroupAddon><SearchIcon /></InputGroupAddon>
        <InputGroupInput type="search" placeholder="名前・説明で検索" aria-label="共通の指標の検索" value={text} onChange={(e) => setText(e.target.value)} />
      </InputGroup>
      <div className="-mx-1 flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-1">
        {groups.map(({ d, list }) => {
          const shut = closed.has(d.id);
          return (
            <section key={d.id}>
              <div className={cn("flex items-center rounded-md text-xs text-muted-foreground", ss.chosen.value === d.id && ss.tab.value !== "clashes" && "bg-accent font-semibold text-accent-foreground")}>
                <Button variant="ghost" size="icon-xs" className="size-5" aria-label={shut ? `「${d.name}」の指標を表示` : `「${d.name}」の指標を非表示`} aria-expanded={!shut}
                  onClick={() => { const next = new Set(closed); if (shut) next.delete(d.id); else next.add(d.id); setClosed(next); }}>{shut ? <ChevronRightIcon /> : <ChevronDownIcon />}</Button>
                <button type="button" data-shared={d.name} title="元のデータ（SQL）を表示" className="sharedData min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap py-1 text-left hover:underline" onClick={() => void ss.choose(d.id)}>{d.name}</button>
                {d.retired ? <Badge variant="outline">廃止</Badge> : isNews(d) ? <span className="mr-2 size-1.5 rounded-full bg-amber-500" title="直近 30 日に定義の変更あり" /> : null}
              </div>
              {shut ? null : list.map(row)}
            </section>
          );
        })}
        {lost.map(row)}
        {find && !groups.length && !lost.length ? <Note className="py-3 text-center">「{text}」に該当するものなし</Note> : null}
        {retired ? <Button variant="link" size="xs" className="h-auto self-start p-0 text-muted-foreground" onClick={() => setOld(!old)}>{old ? "廃止したものを非表示" : `廃止したもの ${retired} 件も表示`}</Button> : null}
        {all.length ? <First /> : null}
      </div>
      {ss.boardsError.value ? <Note className="text-destructive">使用箇所の取得に失敗: {ss.boardsError.value}</Note> : null}
      {clashes ? (
        <div className="sharedClash rounded-md border border-amber-300 bg-amber-50 px-2.5 py-2 text-sm dark:border-amber-500/40 dark:bg-amber-500/10">
          同じ名前で式が違うもの <b>{clashes} 件</b>
          <Button variant="link" size="sm" className="block h-auto p-0" onClick={() => void ss.showTab("clashes")}>確認…</Button>
        </div>
      ) : null}
    </aside>
  );
}

// ---- 真ん中: 定義 ---------------------------------------------------------------------------------------

const Field = ({ label, children, className }: { label: ReactNode; children: ReactNode; className?: string }) => (
  <label className={cn("flex flex-col gap-1", className)}><span className="text-xs text-muted-foreground">{label}</span>{children}</label>
);

function Form({ d }: { d: Draft }) {
  const now = ss.itemOf(d.id);
  const can = ss.canEdit.value;
  const data = d.kind === "data";
  const items = ss.items.value;
  const source = ss.itemOf(d.source);
  const columns = (ss.trial.value?.columns ?? []).filter((c) => !/^SHAPE$/i.test(c));
  const withOwn = (v: string) => (v && v !== "-" && !columns.includes(v) ? [v, ...columns] : columns);
  const boards = d.id ? ss.usesFor(d.id).length : 0;
  const changed = ss.changed.value;
  const lines = now && now.text !== d.text ? lineDiff(now.text, d.text).filter((x) => x.how !== "same") : [];
  return (
    <section className={cn(CARD, "sharedForm flex flex-col gap-3")} aria-label={d.id ? `${KIND_WORD[d.kind]}「${d.name}」` : `新しい${KIND_WORD[d.kind]}`}>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-base font-semibold">{d.id ? d.name : `新しい${KIND_WORD[d.kind]}`}</h3>
        {now ? <Note>{KIND_WORD[d.kind]}・版 {now.revision}{now.at ? `・${dayText(now.at)} に ${now.user} が${now.revision > 1 ? "変更" : "登録"}` : ""}</Note> : null}
        {now?.retired ? <Badge variant="outline">廃止</Badge> : null}
        <span className="flex-1" />
        {now && !st.readOnly.value ? <Button variant="outline" size="sm" onClick={() => void ss.showTab("history")}><HistoryIcon />変更履歴</Button> : null}
      </div>
      {!d.id ? <Field label="名前（登録後は変更不可。ダッシュボードの SQL が 指標(名前) で参照するため）"><Input className="h-8 max-w-72" value={d.name} maxLength={NAME_MAX} autoFocus onChange={(e) => ss.edit({ name: e.target.value.trim() })} /></Field> : null}
      <Field label={data ? "説明（対象の記録）" : "説明（パネルの ⓘ に表示）"}><Textarea rows={2} value={d.note} readOnly={!can} maxLength={NOTE_MAX} onChange={(e) => ss.edit({ note: e.target.value })} /></Field>
      {data ? null : (
        <div className="flex flex-wrap gap-3">
          <Field label="元のデータ" className="min-w-48 flex-1">
            <NativeSelect containerClassName="w-full" value={d.source} disabled={!can} onChange={(e) => ss.edit({ source: e.target.value })}>
              <NativeSelectOption value="">選択</NativeSelectOption>
              {items.filter((x) => x.kind === "data" && (!x.retired || x.id === d.source)).map((x) => <NativeSelectOption key={x.id} value={x.id}>{x.name}</NativeSelectOption>)}
            </NativeSelect>
          </Field>
          <Field label="期間の判定に使う日時"><span className="flex h-8 items-center text-sm" title="元のデータで指定">{source ? timeWord(source.time, ss.trial.value?.time) : "—"}</span></Field>
          <Field label="単位"><Input className="h-8 w-20" value={d.unit} readOnly={!can} maxLength={40} onChange={(e) => ss.edit({ unit: e.target.value })} /></Field>
          <Field label="小数">
            <NativeSelect value={d.digits === null ? "" : String(d.digits)} disabled={!can} onChange={(e) => ss.edit({ digits: e.target.value === "" ? null : Number(e.target.value) })}>
              <NativeSelectOption value="">自動</NativeSelectOption>
              {[0, 1, 2, 3].map((n) => <NativeSelectOption key={n} value={String(n)}>{n ? `${n} 桁` : "なし"}</NativeSelectOption>)}
            </NativeSelect>
          </Field>
        </div>
      )}
      {!data && source ? <Note>{source.note || source.name}</Note> : null}
      <Field label={data ? "SQL（記録 1 件が 1 行。集計は指標側で実行）" : "式（元のデータの行の集計）"}>
        <Textarea rows={data ? 9 : 6} className="font-mono text-xs" value={d.text} readOnly={!can} data-shared-sql {...(data ? sqlField("SQL", "sql") : sqlField("指標の式", "sql", "expr", sharedMetricPlace(source)))} spellCheck={false} placeholder={data ? "SELECT * FROM TBL_… WHERE …" : "SUM(CASE WHEN … THEN 1 ELSE 0 END) * 100.0 / NULLIF(COUNT(*), 0)"} onChange={(e) => ss.edit({ text: e.target.value })} />
      </Field>
      {can ? <div><ReferenceButton area={() => document.querySelector<HTMLTextAreaElement>("textarea[data-shared-sql]")} /></div> : null}
      {lines.length ? <Diff lines={lines} /> : null}
      {data ? (
        <div className="flex flex-wrap gap-3">
          <Field label="ID の列">
            <NativeSelect value={d.key} disabled={!can} onChange={(e) => ss.edit({ key: e.target.value })}>
              <NativeSelectOption value="">なし</NativeSelectOption>
              {withOwn(d.key).map((c) => <NativeSelectOption key={c} value={c}>{c}</NativeSelectOption>)}
            </NativeSelect>
          </Field>
          <Field label="期間の判定に使う日時">
            <NativeSelect value={d.time} disabled={!can} onChange={(e) => ss.edit({ time: e.target.value })}>
              <NativeSelectOption value="">自動{ss.trial.value?.time ? `（${ss.trial.value.time}）` : ""}</NativeSelectOption>
              <NativeSelectOption value="-">期間で絞り込まない</NativeSelectOption>
              {withOwn(d.time).map((c) => <NativeSelectOption key={c} value={c}>{c}</NativeSelectOption>)}
            </NativeSelect>
          </Field>
        </div>
      ) : null}
      {can && now && changed ? <Field label="変更の理由（履歴とパネルの ⓘ に残る）"><Input className="h-8" value={d.reason} maxLength={REASON_MAX} onChange={(e) => ss.edit({ reason: e.target.value })} /></Field> : null}
      {can && now && d.retired !== now.retired ? <Notice>{d.retired ? `保存すると廃止。使用中のパネル（${ss.panelCount(now.id)}）は従来どおり動作し、新規の選択は不可` : "保存すると、再び選択可能"}</Notice> : null}
      {can ? (
        <div className="flex flex-wrap items-center gap-2">
          {now ? <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={() => ss.edit({ retired: !d.retired })}>{d.retired ? (now.retired ? "廃止を解除" : "廃止を取消") : "廃止"}</Button> : null}
          <span className="flex-1" />
          {ss.problem.value && changed ? <Note className="sharedProblem text-destructive">{ss.problem.value}</Note> : null}
          {changed || !d.id ? <Button variant="outline" size="sm" disabled={ss.busy.value} onClick={() => ss.giveUp()}>取消</Button> : null}
          <Button id="sharedSave" size="sm" disabled={!changed || Boolean(ss.problem.value) || ss.busy.value} onClick={() => void ss.save()}>{ss.busy.value ? <Spinner /> : null}{now && boards ? `${boards} 件のダッシュボードに反映して保存` : "保存"}</Button>
        </div>
      ) : null}
    </section>
  );
}

const timeWord = (time: string, guess = ""): string => (time === "-" ? "絞り込まない" : time || (guess ? `自動（${guess}）` : "自動"));

function Diff({ lines }: { lines: { how: "same" | "add" | "del"; text: string }[] }) {
  return (
    <pre aria-label="前の版との違い" className="sharedDiff overflow-auto rounded-md border font-mono text-xs whitespace-pre-wrap">
      {lines.map((x, i) => (
        <div key={i} className={cn("px-2", x.how === "add" ? "bg-emerald-500/15" : x.how === "del" ? "bg-rose-500/10 text-muted-foreground line-through" : "")}>{x.how === "add" ? "+ " : x.how === "del" ? "- " : "  "}{x.text}</div>
      ))}
    </pre>
  );
}

// ---- 右: 保存すると変わるもの -------------------------------------------------------------------------------

const cell = (c: ss.Cell | null, x: { unit: string; digits: number | null }): string => (!c ? "—" : "error" in c ? "計算不可" : metricText(c.value, x));

function Effects({ d }: { d: Draft }) {
  const t = ss.trial.value;
  const now = ss.itemOf(d.id);
  const uses = d.id ? ss.usesFor(d.id) : [];
  const [open, hidden] = [uses.filter((u) => !u.board.hidden), uses.filter((u) => u.board.hidden)];
  const owners = useMemo(() => {
    const out = new Map<string, { boards: number; panels: number }>();
    for (const u of hidden) { const had = out.get(u.board.owner) ?? { boards: 0, panels: 0 }; out.set(u.board.owner, { boards: had.boards + 1, panels: had.panels + u.panels.length }); }
    return [...out];
  }, [uses]); // eslint-disable-line react-hooks/exhaustive-deps
  const errors = t ? [...new Set([t.rows.now, t.rows.next, ...t.list.flatMap((x) => [x.now, x.next])].flatMap((c) => (c && "error" in c ? [c.error] : [])))] : [];
  const many = t && [t.rows.now, t.rows.next].some((c) => c && "error" in c && c.many);
  const rows = { unit: "件", digits: 0 };
  return (
    <aside aria-label="保存による変更内容" className={cn(CARD, "sharedEffects flex shrink-0 flex-col gap-3 lg:w-80 lg:self-start lg:max-h-full lg:overflow-auto")}>
      <h3 className="text-sm font-semibold">{now && ss.changed.value ? "保存による変更内容" : "使用箇所"}</h3>
      <section aria-label="直近 30 日の値" className="flex flex-col gap-1">
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">直近 30 日の値{ss.trialBusy.value ? <Spinner className="size-3" /> : null}</span>
        {t ? t.list.map((x) => (
          <div key={x.name}>
            {d.kind === "data" ? <span className="text-xs">{x.name}</span> : null}
            <div className={cn("sharedValue flex items-baseline gap-2 tabular-nums", ss.trialBusy.value && "opacity-50")}>
              {x.next && x.now ? <><span className="text-lg text-muted-foreground">{cell(x.now, x)}</span><ArrowRightIcon className="size-4 self-center text-muted-foreground" /></> : null}
              <b className="text-2xl">{cell(x.next ?? x.now, x)}</b>
            </div>
          </div>
        )) : <span className="text-2xl text-muted-foreground">…</span>}
        {t && (t.rows.now || t.rows.next) ? <Note>元の記録 {t.rows.next && t.rows.now ? `${cell(t.rows.now, rows)} → ` : ""}{cell(t.rows.next ?? t.rows.now, rows)}</Note> : null}
        {errors.map((e) => <Note key={e} className="text-destructive">{e}</Note>)}
        {many ? <Button variant="outline" size="xs" className="self-start" onClick={() => void ss.runTrial(true)}>このまま計算</Button> : null}
      </section>
      {d.id ? (
        <section aria-label="使用中のダッシュボード" className="flex flex-col border-t pt-2">
          <span className="text-xs text-muted-foreground">{ss.boards.value ? `ダッシュボード ${uses.length}・パネル ${ss.panelCount(d.id)}` : ss.boardsError.value ? "使用箇所の取得に失敗" : "使用箇所を確認中…"}</span>
          {open.map((u) => {
            const { titles, alerts } = ss.placesOf(u);
            return (
              <div key={u.board.id} data-board={u.board.title} className="border-b py-2 last:border-b-0">
                <div className="flex items-baseline gap-2"><b className="min-w-0 flex-1 text-sm">{u.board.title}</b><span className="text-xs text-muted-foreground">{u.board.owner}</span></div>
                <div className="text-xs text-muted-foreground">{titles.join("、")}{alerts.map((a) => <Badge key={a} variant="outline" className="ml-1.5 border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-300">通知のしきい値 {a}{d.kind === "metric" && d.unit === "%" ? "%" : ""}</Badge>)}</div>
              </div>
            );
          })}
          {owners.map(([owner, n]) => (
            <div key={owner} className="border-b py-2 last:border-b-0">
              <div className="flex items-baseline gap-2"><b className="min-w-0 flex-1 text-sm">自分のみのダッシュボード {n.boards} 件</b><span className="text-xs text-muted-foreground">{owner}</span></div>
              <div className="text-xs text-muted-foreground">{n.panels} パネル（題は非表示）</div>
            </div>
          ))}
          {ss.boards.value && !uses.length ? <Note className="pt-1">使用箇所なし。ダッシュボードの編集の「パネルを追加」の「共通の指標…」か、パネルの「値」で選択可能</Note> : null}
        </section>
      ) : null}
    </aside>
  );
}

// ---- 真ん中: 変更履歴 ------------------------------------------------------------------------------------

/** 1 つ前の版から変わったところの言葉（SQL・式は別に出す）。 */
function changesOf(x: SharedItem, was: SharedItem | undefined): string[] {
  if (!was) return ["登録"];
  const name = (id: string) => ss.itemOf(id)?.name ?? id;
  const out: string[] = [];
  if (x.text !== was.text) out.push(x.kind === "data" ? "SQL を変更" : "式を変更");
  if (x.source !== was.source) out.push(`元のデータを「${name(was.source)}」から「${name(x.source)}」に変更`);
  if (x.time !== was.time) out.push(`期間の判定に使う日時を「${timeWord(was.time)}」から「${timeWord(x.time)}」に変更`);
  if (x.key !== was.key) out.push(`ID の列を「${was.key || "なし"}」から「${x.key || "なし"}」に変更`);
  if (x.unit !== was.unit) out.push(`単位を「${was.unit || "なし"}」から「${x.unit || "なし"}」に変更`);
  if (x.digits !== was.digits) out.push(`小数を${x.digits === null ? "自動" : ` ${x.digits} 桁`}に変更`);
  if (x.note !== was.note) out.push("説明を変更");
  if (x.retired !== was.retired) out.push(x.retired ? "廃止" : "廃止を解除");
  return out;
}

function History() {
  const list = ss.history.value;
  const x = ss.itemOf(ss.chosen.value);
  return (
    <section className={cn(CARD, "sharedHistory flex flex-col gap-3")} aria-label="変更履歴">
      <div className="flex items-center gap-2">
        <Button variant="ghost" size="sm" onClick={() => { ss.tab.value = "form"; }}><ArrowLeftIcon />現在の定義</Button>
        <h3 className="text-base font-semibold">{x?.name} の変更履歴</h3>
      </div>
      {ss.historyError.value ? <Notice tone="bad">{ss.historyError.value}</Notice> : !list ? <Spinner /> : list.map((v, i) => {
        const was = list[i + 1];
        const diff = was && was.text !== v.text ? lineDiff(was.text, v.text) : [];
        return (
          <article key={v.revision} data-revision={v.revision} className="flex flex-col gap-1.5 border-t pt-2.5">
            <div className="flex flex-wrap items-baseline gap-2 text-sm">
              <b>版 {v.revision}</b>{i === 0 ? <Badge variant="secondary">現在の版</Badge> : null}
              <span className="text-xs text-muted-foreground">{v.at ? timeText(v.at) : ""} {v.user}</span>
              <span className="flex-1" />
              {i && ss.canEdit.value ? <Button variant="outline" size="xs" onClick={() => ss.bringBack(v)}>この版に戻す…</Button> : null}
            </div>
            <div className="text-sm">{changesOf(v, was).join("・")}{v.reason && was ? <span className="text-muted-foreground">。理由: {v.reason}</span> : null}</div>
            {diff.length ? <Diff lines={diff} /> : !was ? <pre className="overflow-auto rounded-md bg-muted p-2 font-mono text-xs whitespace-pre-wrap">{v.text}</pre> : null}
          </article>
        );
      })}
    </section>
  );
}

// ---- 真ん中: 同じ名前で式が違うもの --------------------------------------------------------------------------

function Clashes() {
  const list = ss.clashes.value;
  const open = list.filter((x) => !x.board.hidden);
  const hidden = list.filter((x) => x.board.hidden);
  const owners = [...new Set(hidden.map((x) => x.board.owner))];
  const talk = Boolean(st.listing.value?.comments) && !st.readOnly.value;
  return (
    <section className={cn(CARD, "sharedClashes flex flex-col gap-3")} aria-label="同じ名前で式が違うもの">
      <div>
        <h3 className="flex items-center gap-2 text-base font-semibold"><TriangleAlertIcon className="size-4 text-amber-500" />同じ名前で式が違うもの</h3>
        <Note>共通の指標と同じ名前で、ダッシュボードごとに式を定義しているもの。作成者が「共通に置き換え」を押すか、別の意味の場合は名前を変更</Note>
      </div>
      {!list.length ? <Note className="py-4 text-center">{ss.boards.value ? "なし" : "確認中…"}</Note> : null}
      {open.map((x) => {
        const { board, clash } = x;
        const told = ss.told.value.has(ss.clashKey(x));
        return (
          <article key={ss.clashKey(x)} data-clash={board.title} className="flex flex-col gap-1.5 border-t pt-2.5">
            <div className="flex flex-wrap items-baseline gap-2">
              <b className="text-sm">{board.title}</b><span className="text-xs text-muted-foreground">{board.owner}</span>
              <span className="flex-1" />
              {board.mine && !st.readOnly.value ? <Button variant="outline" size="xs" disabled={ss.busy.value} onClick={() => void ss.replace(x)}>共通に置き換え</Button>
                : talk ? <Button variant="outline" size="xs" disabled={ss.busy.value || told} onClick={() => void ss.tell(x)}>{told ? "連絡済み" : "作成者にコメントで連絡"}</Button> : null}
            </div>
            <div className="text-xs text-muted-foreground">{clash.kind === "metric" ? `指標「${clash.at}」` : `パネル「${clash.title}」`}: {CLASH_WORDS[clash.how]}</div>
            <FieldRow label="現在の式"><pre className="w-full overflow-auto rounded-md bg-muted p-2 font-mono text-xs whitespace-pre-wrap">{clash.text}</pre></FieldRow>
            {clash.how === "same" ? null : <FieldRow label={<SharedBadge />}><pre className="w-full overflow-auto rounded-md bg-muted p-2 font-mono text-xs whitespace-pre-wrap">{clash.item.text}</pre></FieldRow>}
          </article>
        );
      })}
      {owners.map((o) => <Note key={o} className="border-t pt-2.5">{o} の自分のみのダッシュボード: {hidden.filter((x) => x.board.owner === o).length} 件（題は非表示）</Note>)}
    </section>
  );
}
