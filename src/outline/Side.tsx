// 「外形の入力」の右の欄（今の記録・入力中の大きさ・前回の外形・キー）と、下の帯（入力済み・今・次）。
import type { ReactNode } from "react";
import { CheckIcon, ClockIcon, CornerDownLeftIcon, TriangleAlertIcon, UndoIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Key, Notice, Section } from "@/components/app";
import { cn } from "@/lib/utils";
import { shortTime } from "../tickets/model";
import { timeText } from "../core/zone";
import { shown } from "../manage/model";
import * as m from "./model";
import type { Entry } from "./model";
import * as st from "./state";
import { Thumb } from "./Thumb";

function Item({ label, children, title }: { label: string; children: ReactNode; title?: string }) {
  return <div className="flex gap-2 py-0.5 text-sm"><dt className="w-16 shrink-0 text-muted-foreground">{label}</dt><dd title={title} className="min-w-0 flex-1 [overflow-wrap:anywhere]">{children}</dd></div>;
}
/** キーと同じことをするボタン（押したあとも、キーは絵に届くように、フォーカスを取らない）。 */
function Act({ keys, children, onClick, disabled }: { keys: string; children: ReactNode; onClick?: () => void; disabled?: boolean }) {
  const body = <><span className="w-24 shrink-0 text-left"><Key>{keys}</Key></span><span>{children}</span></>;
  return onClick
    ? <button type="button" tabIndex={-1} disabled={disabled} onMouseDown={(e) => e.preventDefault()} onClick={onClick} className="flex w-full items-center rounded px-1 py-1 text-left text-sm hover:bg-accent disabled:opacity-45 disabled:hover:bg-transparent">{body}</button>
    : <div className="flex items-center px-1 py-1 text-sm">{body}</div>;
}
const pointsWord = (r: Entry["r"]): string => (r.points === 1 ? "1 点（場所のみ）" : `${r.points} 点・${m.sizeText(r)}`);

function Live({ e }: { e: Entry }) {
  const cursor = st.cursor.value;
  return <>{m.sizeText(m.sizeOf(cursor && e.points.length < 3 ? [...e.points, cursor] : e.points)) || "なし"}</>;
}
function Before({ e }: { e: Entry }) {
  const b = e.r.before;
  if (!b) return null;
  const size = { ...b, heading: e.r.points === 1 ? b.heading : null };
  return (
    <Section title="前回の外形">
      <button type="button" tabIndex={-1} disabled={!st.before.value} onMouseDown={(x) => x.preventDefault()} onClick={st.accept}
        className="outlineBefore flex w-full items-center gap-3 rounded-lg border border-primary/30 bg-accent/60 p-2 text-left hover:bg-accent disabled:opacity-50">
        <span className="size-[72px] shrink-0 overflow-hidden rounded"><Thumb id={`b${e.n}`} points={m.pointsOf(b)} wide={Math.max(b.length ?? 0, b.width ?? 0, 10) * 1.5} /></span>
        <span className="min-w-0 text-sm">
          <span className="block">{b.imageTime === null ? "同じ対象物" : `${shortTime(b.imageTime, Date.now()).split(" ")[0]} の同じ対象物`}</span>
          <span className="block">{m.sizeText(size)}</span>
          <span className="mt-0.5 block text-muted-foreground"><Key>Enter</Key> {e.r.points === 1 ? "で記録" : "で幅を記録"}</span>
        </span>
      </button>
    </Section>
  );
}

export function Side() {
  const e = st.now.value;
  const failed = st.failed.value;
  return (
    <aside aria-label="記録" className="flex w-72 shrink-0 flex-col overflow-y-auto border-l bg-background">
      {failed.length ? (
        <Notice tone="bad" className="m-2">
          保存できていない記録 {failed.length} 件: {failed[0].why}
          <span className="mt-1 flex gap-1.5">
            <Button variant="outline" size="sm" onClick={st.resend}>再送</Button>
            <Button variant="outline" size="sm" onClick={() => st.show(failed[0].n)}>記録を開く</Button>
          </span>
        </Notice>
      ) : null}
      {e ? (
        <>
          <div className="px-3 pt-3 pb-1">
            <h2 className="outlineName text-lg font-semibold [overflow-wrap:anywhere]">{e.r.name}</h2>
            <p className="text-sm text-muted-foreground">{shown(e.r.kind) || "分類なし"}</p>
          </div>
          <Section title="記録">
            <dl>
              <Item label="撮像日時">{e.r.imageTime === null ? "なし" : timeText(e.r.imageTime)}</Item>
              <Item label="衛星">{e.r.satellite || "記入なし"}</Item>
              <Item label="活動">{e.r.activity || "記入なし"}</Item>
              <Item label="画像" title={e.r.imageId}>{e.r.imageName || e.r.imageId}</Item>
              {e.r.note ? <Item label="備考"><span className="line-clamp-3">{e.r.note}</span></Item> : null}
            </dl>
          </Section>
          <Section title="外形">
            <dl>
              <Item label="今の記録"><span className="outlineNow">{pointsWord(e.r)}</span></Item>
              <Item label="入力中"><b className="outlineLive"><Live e={e} /></b></Item>
            </dl>
            {e.state === "saved" ? <Button variant="outline" size="sm" className="mt-1.5" tabIndex={-1} onMouseDown={(x) => x.preventDefault()} onClick={() => void st.restore()}><UndoIcon />入力前に戻す</Button> : null}
          </Section>
          {e.state === "todo" ? <Before e={e} /> : null}
        </>
      ) : null}
      <Section title="キー" className="mt-auto border-t">
        {e && (m.isHeld(e) || e.state !== "todo") ? <Act keys="Enter" onClick={st.accept}>{m.isHeld(e) ? "この外形で記録" : "このままで次へ"}</Act> : null}
        <Act keys="Esc" disabled={!e?.points.length} onClick={st.undo}>{e && m.isHeld(e) ? "囲み直す" : "点を 1 つ取り消す"}</Act>
        <Act keys="Backspace" disabled={!st.canBack.value} onClick={st.goBack}>前の記録に戻って直す</Act>
        <Act keys="S" disabled={e?.state !== "todo"} onClick={st.skip}>後回しにして次へ</Act>
        <Act keys="B" disabled={!e} onClick={() => { st.bright.value = !st.bright.peek(); }}>明るさの切り替え</Act>
        <Act keys="ホイール">拡大・縮小</Act>
        <Act keys="ドラッグ">移動</Act>
      </Section>
    </aside>
  );
}

const WORD: Record<m.State, string> = { todo: "", saving: "保存中", saved: "保存済み", failed: "保存できず", skipped: "後回し", left: "", unread: "" };
function Badge({ state }: { state: m.State }) {
  if (state === "todo") return null;
  const cls = "absolute top-1 right-1 grid size-5 place-items-center rounded-full text-white shadow";
  if (state === "saving") return <span className={cn(cls, "bg-black/55")}><Spinner className="size-3.5" /></span>;
  if (state === "failed") return <span className={cn(cls, "bg-destructive")}><TriangleAlertIcon className="size-3" /></span>;
  if (state === "skipped") return <span className={cn(cls, "bg-black/55")}><ClockIcon className="size-3" /></span>;
  return <span className={cn(cls, "bg-[#1b7f3b]")}><CheckIcon className="size-3.5" strokeWidth={3} /></span>;
}
function Frame({ e, on }: { e: Entry; on?: boolean }) {
  const shape = e.shape ?? m.pointsOf({ ...e.r, width: null });
  const size = m.sizeOf(shape);
  const wide = size ? Math.max(size.length, size.width ?? 0) * 1.7 : (e.look ?? m.firstLook(e.r, undefined)).reach;
  return (
    <button type="button" tabIndex={-1} title={[e.r.name, WORD[e.state], e.why].filter(Boolean).join("\n")} aria-label={`${e.r.name}${WORD[e.state] ? `（${WORD[e.state]}）` : ""}`} aria-current={on || undefined} data-state={e.state}
      onMouseDown={(x) => x.preventDefault()} onClick={() => st.show(e.n)}
      className={cn("outlineFrame relative h-[76px] w-[100px] shrink-0 overflow-hidden rounded-md border", on ? "ring-[3px] ring-primary" : "opacity-90 hover:opacity-100")}>
      <Thumb id={`${e.n}`} points={shape} wide={wide} />
      <Badge state={e.state} />
    </button>
  );
}
export function Strip() {
  const { done, now, next } = st.strip.value;
  return (
    <div role="group" aria-label="記録の並び" className="flex h-[96px] shrink-0 items-center gap-2.5 overflow-hidden border-t bg-page px-3">
      {done.length ? <span className="shrink-0 text-xs text-muted-foreground">入力済み</span> : null}
      {done.map((e) => <Frame key={e.n} e={e} />)}
      {now ? <Frame e={now} on /> : null}
      {next.length ? <span className="shrink-0 text-xs text-muted-foreground">次</span> : null}
      {next.map((e) => <Frame key={e.n} e={e} />)}
      {now && now.state !== "todo" ? <Button variant="outline" size="sm" className="ml-auto" tabIndex={-1} onMouseDown={(x) => x.preventDefault()} onClick={st.next}><CornerDownLeftIcon />続きへ</Button> : null}
    </div>
  );
}
