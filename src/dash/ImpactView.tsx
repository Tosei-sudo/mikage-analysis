// 影響範囲の画面（ダッシュボードの一覧の「影響範囲」）: 表・列・共通の指標を変えると影響を受けるダッシュボードと、今すでに動かないものの一覧。
// CSV で保存・作成者へコメントで知らせる。決まりは impact.ts、状態は impact-state.ts。
import { Fragment, useState } from "react";
import { ArrowLeftIcon, CheckIcon, DownloadIcon, MessageSquareTextIcon, RefreshCwIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Bar, Check, InlineField, Note, Notice } from "@/components/app";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelect, NativeSelectOptGroup, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { roleOf } from "../sql/esri-read";
import * as sql from "../ui/sql/state";
import { type BoardImpact, type Effect, EFFECTS, effectLabel, rowsOf, stops, totals } from "./impact";
import { partsUsing, viewsUsing } from "./impact-parts";
import * as im from "./impact-state";
import * as st from "./state";

const TONE: Record<Effect, string> = {
  data: "border-destructive/30 bg-destructive/10 text-destructive",
  error: "border-destructive/30 bg-destructive/10 text-destructive",
  value: "border-warning/40 bg-warning/10 text-warning",
  less: "border-warning/40 bg-warning/10 text-warning",
  maybe: "border-border bg-muted text-muted-foreground",
};
const hintOf = (e: Effect) => EFFECTS.find(([k]) => k === e)![2];

function EffectBadge({ e }: { e: Effect }) {
  return <Badge variant="outline" className={cn("whitespace-nowrap", TONE[e])} title={hintOf(e)} data-effect={e}>{effectLabel(e)}</Badge>;
}

const n = (x: number) => x.toLocaleString("ja-JP");

// ---- 変えるもの --------------------------------------------------------------------------------------

/** 選ぶ欄の値: 共通の指標は「metric:ID」、表は名前。 */
const METRIC = "metric:";

function TargetBar() {
  const g = im.target.value;
  const all = sql.tables.value;
  const t = im.tableNow.value;
  const metrics = im.sharedUsed.value;
  const mikage = all.filter((x) => x.kind);
  const extra = all.filter((x) => !x.kind && x.url);
  const pick = (v: string) => void im.choose(v.startsWith(METRIC) ? { table: "", column: "", metric: v.slice(METRIC.length) } : { table: v, metric: "" });
  const option = (x: { name: string; title: string }) => <NativeSelectOption key={x.name} value={x.name}>{im.nameWith(x.title, x.name)}</NativeSelectOption>;
  return (
    <div className="impactTarget flex flex-wrap items-center gap-x-4 gap-y-2">
      <InlineField label="変更の対象">
        <NativeSelect aria-label="変更の対象" containerClassName="w-96" value={g.metric ? METRIC + g.metric : g.table} onChange={(e) => pick(e.target.value)}>
          <NativeSelectOption value="">表を選択</NativeSelectOption>
          {metrics.length ? (
            <NativeSelectOptGroup label="共通の指標（使用中のもの）">
              {metrics.map((m) => <NativeSelectOption key={m.id} value={METRIC + m.id}>{m.name}{m.data ? "（データ）" : ""}</NativeSelectOption>)}
            </NativeSelectOptGroup>
          ) : null}
          <NativeSelectOptGroup label="MIKAGE の表">{mikage.map(option)}</NativeSelectOptGroup>
          {extra.length ? <NativeSelectOptGroup label="他の表（ビューなど）">{extra.map(option)}</NativeSelectOptGroup> : null}
        </NativeSelect>
      </InlineField>
      {g.table ? (
        <InlineField label="列">
          <NativeSelect aria-label="列" containerClassName="w-64" value={g.column} disabled={!t?.columns.length} onChange={(e) => void im.choose({ column: e.target.value })}>
            <NativeSelectOption value="">列を選択</NativeSelectOption>
            <NativeSelectOption value={im.WHOLE}>（表ごと）</NativeSelectOption>
            {t?.columns.map((c) => <NativeSelectOption key={c.name} value={c.name}>{im.nameWith(c.alias ?? "", c.name)}</NativeSelectOption>)}
          </NativeSelect>
        </InlineField>
      ) : null}
      {g.table && g.column !== im.WHOLE ? (
        <InlineField label="変更の内容">
          <NativeSelect aria-label="変更の内容" value={g.how} onChange={(e) => void im.choose({ how: e.target.value as im.Target["how"] })}>
            <NativeSelectOption value="gone">列の削除・名前の変更</NativeSelectOption>
            <NativeSelectOption value="meaning">列は残し、値や意味を変更</NativeSelectOption>
          </NativeSelect>
        </InlineField>
      ) : null}
    </div>
  );
}

// ---- 一覧 -----------------------------------------------------------------------------------------

function Rows({ list, why }: { list: BoardImpact[]; why: boolean }) {
  const rows = rowsOf(list, im.titleOf);
  return (
    <div className="overflow-hidden rounded-lg border bg-card">
      <Table className="impactTable">
        <TableHeader className="bg-muted/60">
          <TableRow>
            <TableHead className="w-[22%]">ダッシュボード</TableHead>
            <TableHead>作成者</TableHead>
            <TableHead>使用箇所</TableHead>
            <TableHead>影響を受けるパネル</TableHead>
            <TableHead className="text-right">数</TableHead>
            <TableHead>影響の内容</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r, i) => {
            const first = !r.board || rows[i - 1]?.board !== r.board;
            const b = r.board && first ? list.find((x) => x.board === r.board) : undefined;
            return (
              <TableRow key={i} className={cn(!first && "border-t-0", rows[i + 1]?.board && rows[i + 1].board === r.board && "border-b-0")}>
                <TableCell className="align-top whitespace-normal">
                  {!r.board ? <span className="text-muted-foreground">自分のみのダッシュボード {n(r.count)} 件</span> : first ? (
                    <>
                      <button type="button" className="text-left font-medium text-primary underline-offset-4 hover:underline" title="ダッシュボードを開く（一覧に戻ると、この画面を表示）" onClick={() => void im.openBoard(r.board!.id)}>{r.board.title}</button>
                      {b && im.told.value.has(im.toldKey(b)) ? <span className="ml-1.5 inline-flex items-center gap-0.5 text-xs text-muted-foreground"><CheckIcon className="size-3" />連絡済み</span> : null}
                    </>
                  ) : null}
                </TableCell>
                <TableCell className="align-top">{first ? r.owner || "不明" : null}</TableCell>
                <TableCell className="align-top whitespace-normal" title={r.why || undefined}>
                  {r.board ? r.at : <span className="text-muted-foreground">（内容は非表示）</span>}
                  {r.why && (why || !stops(r.effect)) ? <span className="block text-xs break-all text-muted-foreground">{r.why}</span> : null}
                </TableCell>
                <TableCell className="align-top whitespace-normal"><span className="line-clamp-3" title={r.panels.join("、")}>{r.panels.join("、")}</span></TableCell>
                <TableCell className="text-right align-top tabular-nums">{r.n ? n(r.n) : ""}</TableCell>
                <TableCell className="align-top"><EffectBadge e={r.effect} /></TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}

/** まとめの帯（数・CSV・コメント）。 */
function Summary({ list, onTell }: { list: BoardImpact[]; onTell: () => void }) {
  const now = im.tab.value === "now";
  const t = totals(list);
  const all = im.boards.value?.length ?? 0;
  const comments = st.listing.value?.comments;
  const some = list.some(im.canTell);
  return (
    <div className="impactSummary flex flex-wrap items-center gap-2 rounded-lg bg-muted/60 px-4 py-2.5">
      <span className="mr-auto">
        {!list.length ? <>{now ? "現在動作しないものなし" : "影響を受けるダッシュボードなし"}（{n(all)} 件を確認）</> : (
          <>
            {t.boards ? <><b>{n(t.boards)} 件のダッシュボード</b>{now ? <>に動作しない箇所あり（{n(t.stopped)} パネル）</> : <>の {n(t.panels)} パネルに影響{t.stopped ? `。うち ${n(t.stopped)} パネルは動作しなくなる` : ""}</>}</> : null}
            {t.maybe ? <span className={cn(t.boards && "text-muted-foreground")}>{t.boards ? "。その他、" : ""}要確認 {n(t.maybe)} 件</span> : null}
          </>
        )}
      </span>
      {list.length ? (
        <>
          <Button variant="outline" size="sm" onClick={() => im.saveImpactCsv(list, now ? "動作しないダッシュボード" : "影響範囲")}><DownloadIcon />CSV で保存</Button>
          {comments ? <Button id="impactTell" size="sm" disabled={!some} title={some ? undefined : "連絡先なし（自分のものと大画面用は除外）"} onClick={onTell}><MessageSquareTextIcon />作成者へコメントで連絡…</Button> : null}
        </>
      ) : null}
    </div>
  );
}

/** ダッシュボードのほかに、その表を使うもの。 */
function Elsewhere() {
  const t = im.tableNow.value;
  const g = im.target.value;
  if (!t || !g.column || g.metric) return null;
  const views = t.kind ? viewsUsing(t.kind) : [];
  const parts = t.kind ? partsUsing(t.kind) : [];
  const role = g.column !== im.WHOLE && t.kind ? roleOf({ ...t, url: "", where: null, spatial: null }, g.column) : "";
  const lines: [string, string][] = [
    ...(role ? [["MIKAGE 本体", `この列を読み書き。名前を変更する場合は、設定ファイルの fields（${role}）も変更が必要`] as [string, string]] : []),
    ...(views.length ? [["ビュー", views.join("・")] as [string, string]] : []),
    ...(parts.length ? [["MIKAGE の部品", parts.join("・")] as [string, string]] : []),
  ];
  if (!lines.length) return null;
  return (
    <section className="impactElsewhere text-xs">
      <h3 className="mb-1 font-semibold">この表の他の使用箇所</h3>
      <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-3 gap-y-1">
        {lines.map(([k, v]) => <Fragment key={k}><dt className="text-muted-foreground">{k}</dt><dd>{v}</dd></Fragment>)}
      </dl>
    </section>
  );
}

// ---- コメントで知らせる -----------------------------------------------------------------------------------

function TellDialog({ list, onClose }: { list: BoardImpact[]; onClose: () => void }) {
  const now = im.tab.value === "now";
  const [text, setText] = useState(() => (now ? "現在の表では動作しない箇所があります。修正するか、使用していない場合は削除をお願いします。"
    : `${im.planWords()}。\nこのダッシュボードへの影響を確認し、修正が必要な箇所があれば対応をお願いします。`));
  const can = list.filter(im.canTell);
  const [off, setOff] = useState<Set<string>>(() => new Set(can.filter((b) => b.worst === "maybe" || im.told.peek().has(im.toldKey(b))).map((b) => b.board.id)));
  const [sent, setSent] = useState<number | null>(null);
  const [failed, setFailed] = useState<{ title: string; why: string }[]>([]);
  const chosen = can.filter((b) => !off.has(b.board.id));
  const sending = sent !== null;
  const nameOf = (b: BoardImpact) => (b.board.hidden ? "自分のみのダッシュボード" : b.board.title);
  const skipped = list.length - can.length;
  const send = async () => {
    setSent(0);
    setFailed([]);
    const bad = await im.tell(text, chosen, setSent);
    setSent(null);
    if (!bad.length) return onClose();
    setFailed(bad.map((x) => ({ title: x.board.hidden ? `自分のみのダッシュボード（${x.board.owner}）` : x.board.title, why: x.why })));
    setOff(new Set(can.filter((b) => !bad.some((x) => x.board.id === b.board.id)).map((b) => b.board.id)));
  };
  return (
    <Dialog open onOpenChange={(v) => { if (!v && !sending) onClose(); }}>
      <DialogContent className="flex max-h-[90vh] flex-col sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>作成者へコメントで連絡</DialogTitle>
          <DialogDescription>選択したダッシュボードごとに、画面全体へのコメントを 1 件ずつ追加。文の後に、そのダッシュボードの影響を受ける箇所を付記</DialogDescription>
        </DialogHeader>
        <Textarea aria-label="コメントの文" rows={4} maxLength={1000} value={text} disabled={sending} onChange={(e) => setText(e.target.value)} />
        <ul className="impactTell -mx-1 flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-1">
          {can.map((b) => (
            <li key={b.board.id} className="flex items-center gap-2">
              <Check checked={!off.has(b.board.id)} disabled={sending} className="min-w-0 flex-1" onChange={(v) => { const s = new Set(off); if (v) s.delete(b.board.id); else s.add(b.board.id); setOff(s); }}>
                {nameOf(b)}<span className="ml-1.5 text-xs text-muted-foreground">{b.board.owner}{im.told.value.has(im.toldKey(b)) ? "・連絡済み" : ""}</span>
              </Check>
              <EffectBadge e={b.worst} />
            </li>
          ))}
        </ul>
        {skipped ? <Note>自分のダッシュボードと、コメント欄がない大画面用は除外（{n(skipped)} 件）</Note> : null}
        {failed.length ? <Notice tone="bad">{failed.map((x) => `「${x.title}」への追加に失敗: ${x.why}`).join("\n")}</Notice> : null}
        <DialogFooter>
          <Button variant="outline" disabled={sending} onClick={onClose}>取消</Button>
          <Button disabled={sending || !chosen.length || !text.trim()} onClick={() => void send()}>
            {sending ? <><Spinner />{sent} / {chosen.length}</> : `${n(chosen.length)} 件に連絡`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---- 画面 -----------------------------------------------------------------------------------------

export function ImpactView() {
  const [telling, setTelling] = useState(false);
  const tab = im.tab.value;
  const list = tab === "now" ? im.broken.value : im.found.value;
  const busy = im.busy.value;
  const bad = im.broken.value;
  const maps = im.boards.value?.filter((b) => b.layout.webMaps?.length).length ?? 0;
  return (
    <div className="impactView mx-auto flex w-full max-w-6xl flex-col gap-3 overflow-auto p-4">
      <Bar>
        <Button variant="ghost" size="sm" onClick={im.closeImpact}><ArrowLeftIcon />一覧</Button>
        <h2 className="mr-2 text-base font-semibold">影響範囲</h2>
        <Tabs value={tab} onValueChange={(v) => { im.tab.value = v as "check" | "now"; }}>
          <TabsList aria-label="確認の内容">
            <TabsTrigger value="check" className="px-3">変更前の確認</TabsTrigger>
            <TabsTrigger value="now" className="px-3">現在動作しないもの{bad ? <span className="ml-1 tabular-nums" data-broken={bad.length}>{n(bad.length)}</span> : null}</TabsTrigger>
          </TabsList>
        </Tabs>
        <span className="flex-1" />
        <Button variant="outline" size="sm" disabled={Boolean(busy)} onClick={() => void im.load()}><RefreshCwIcon className={cn(busy && "animate-spin")} />再確認</Button>
      </Bar>
      {tab === "check" ? <TargetBar /> : null}
      {im.error.value ? <Notice tone="bad">{im.error.value}</Notice> : null}
      {busy ? <Note className="impactBusy flex items-center gap-2 py-4"><Spinner />{busy}</Note> : null}
      {!busy && !list && !im.error.value && tab === "check" ? (
        <Note className="py-6 text-center">変更する表と列を選択すると、影響を受けるダッシュボードと影響の内容を一覧表示。サーバーの表は変更せず、業務の記録も読み込まない</Note>
      ) : null}
      {list ? <Summary list={list} onTell={() => setTelling(true)} /> : null}
      {list?.length ? <Rows list={list} why={tab === "now"} /> : null}
      {tab === "check" && !busy ? <Elsewhere /> : null}
      {tab === "now" && maps ? <Note>Web マップを重ねたダッシュボード（{n(maps)} 件）の、Web マップ内のレイヤーは確認の対象外</Note> : null}
      {telling && list ? <TellDialog list={list} onClose={() => setTelling(false)} /> : null}
    </div>
  );
}
