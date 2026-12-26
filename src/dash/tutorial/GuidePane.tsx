// チュートリアルの右の欄（タスク・考え方・タスク完了・戻る / 実演 / とばす / 次へ）と、押す所の赤い枠。
import { useLayoutEffect } from "react";
import { CheckIcon, XIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Rich } from "./Rich";
import { Spot } from "./Spot";
import { back, hinted, next, now, play, playing, reached, skip, spot, stop, wrong } from "./run";

/** 右の欄の幅（px）。窓は、残りの幅の真ん中に出す（styles.css の [data-guiding]）。 */
export const GUIDE_PX = 336;

function Box({ title, lines, className }: { title: string; lines: string[]; className?: string }) {
  return (
    <section className={cn("rounded-md bg-muted px-3 py-2.5 text-sm leading-relaxed", className)}>
      <h4 className="mb-0.5 text-xs font-semibold text-muted-foreground">{title}</h4>
      {lines.map((t) => <p key={t} className="not-first-of-type:mt-1.5"><Rich text={t} /></p>)}
    </section>
  );
}

export function GuidePane() {
  const g = now.value;
  useLayoutEffect(() => {
    const el = document.documentElement;
    el.dataset.guiding = "";
    el.style.setProperty("--guide-w", `${GUIDE_PX}px`);
    return () => {
      delete el.dataset.guiding;
      el.style.removeProperty("--guide-w");
    };
  }, []);
  if (!g) return null;
  const { course, at } = g;
  const s = course.steps[at];
  const ok = reached.value;
  const read = !s.done;
  const n = spot.value?.n ?? 0;
  const demo = playing.value;
  const last = at === course.steps.length - 1;
  const [first, ...rest] = s.learned ?? [];
  return (
    <>
      {/* aria-live: 手順が変わった・完了したことを読み上げる。窓（モーダル）を開いている間も、読み上げと操作の対象に残る */}
      <aside aria-label="チュートリアル" aria-live="polite" data-keep-dialog style={{ width: GUIDE_PX }}
        className="guidePane pointer-events-auto relative z-[60] flex min-h-0 shrink-0 flex-col border-l bg-background shadow-[-6px_0_14px_-10px_rgb(0_0_0/0.25)]">
        <header className="border-b px-4 pt-3 pb-3.5">
          <div className="flex items-start gap-2">
            <span className="flex-1 pt-0.5 text-xs text-muted-foreground">コース {course.no}　{course.title}</span>
            <Button variant="ghost" size="icon-xs" aria-label="チュートリアルを中断" title="中断（続きから再開可能）" onClick={stop}><XIcon /></Button>
          </div>
          <div className="text-sm font-semibold" id="guideAt">手順 {at + 1} / {course.steps.length}</div>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden>
            <div className="h-full rounded-full bg-primary transition-[width] duration-300" style={{ width: `${((at + (ok ? 1 : 0)) / course.steps.length) * 100}%` }} />
          </div>
        </header>
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-3.5">
          <h3 id="guideTitle" className="text-base leading-snug font-semibold">{s.title}</h3>
          {ok ? (
            <section id="guideDone" className="rounded-md bg-green-100 px-3 py-2.5 text-sm leading-relaxed text-green-950 dark:bg-green-950/70 dark:text-green-100">
              <b className="mr-1.5 inline-flex items-center gap-1 text-green-800 dark:text-green-300"><CheckIcon className="size-4" />タスク完了</b>
              {first ? <p className="mt-0.5"><Rich text={first} /></p> : null}
            </section>
          ) : (
            <section id="guideTask" className="rounded-md border border-rose-600 bg-rose-50 px-3 py-2.5 text-sm leading-relaxed dark:bg-rose-950/40">
              <h4 className="mb-0.5 text-xs font-semibold text-rose-700 dark:text-rose-300">{s.hint ? "タスク（案内なし）" : "タスク"}</h4>
              {s.todo.length > 1 ? (
                <ol className="flex flex-col gap-1">
                  {s.todo.map((t, i) => (
                    <li key={t} className={cn("flex gap-2", i + 1 < n && "text-muted-foreground")} aria-current={i + 1 === n ? "step" : undefined}>
                      <span className={cn("mt-0.5 grid size-4.5 shrink-0 place-items-center rounded-full text-[11px] font-semibold",
                        i + 1 === n ? "bg-rose-600 text-white" : "border border-rose-600/40 text-rose-700 dark:text-rose-300")}>{i + 1 < n ? <CheckIcon className="size-3" /> : i + 1}</span>
                      <span><Rich text={t} /></span>
                    </li>
                  ))}
                </ol>
              ) : <p><Rich text={s.todo[0]} /></p>}
              {s.hint && hinted.value ? <p className="mt-1.5 border-t border-rose-600/25 pt-1.5"><b>ヒント</b>　<Rich text={s.hint} /></p> : null}
            </section>
          )}
          {!ok && wrong.value ? <section id="guideWrong" className="rounded-md bg-amber-100 px-3 py-2 text-sm leading-relaxed text-amber-950 dark:bg-amber-950/60 dark:text-amber-100">{wrong.value}</section> : null}
          {ok && s.points ? (
            <section className="rounded-md bg-muted px-3 py-2.5 text-sm leading-relaxed">
              <h4 className="mb-0.5 text-xs font-semibold text-muted-foreground">コースの要点</h4>
              <ul className="list-disc space-y-1 pl-4.5">{s.points.map((t) => <li key={t}><Rich text={t} /></li>)}</ul>
            </section>
          ) : null}
          {ok && rest.length ? <Box title={s.points ? "次は" : "分かったこと"} lines={rest} /> : null}
          {s.points && ok ? null : <Box title="考え方" lines={s.why} />}
          {s.more && !ok ? <Box title={s.more[0]} lines={[s.more[1]]} /> : null}
        </div>
        <footer className="flex items-center gap-2 border-t px-4 py-3">
          <Button variant="outline" size="sm" disabled={!at} onClick={back}>戻る</Button>
          {s.hint && !ok && !hinted.value ? <Button variant="outline" size="sm" onClick={() => { hinted.value = true; }}>ヒント</Button> : null}
          {read || ok || s.own ? null : <Button variant="outline" size="sm" aria-pressed={demo} title="代わりに操作して見せる" onClick={() => void play()}>{demo ? "停止" : "実演"}</Button>}
          <span className="flex-1" />
          {read || ok ? <Button id="guideNext" size="sm" onClick={next}>{last ? "コースを終了" : "次へ"}</Button>
            : s.must ? null : <Button id="guideSkip" variant="ghost" size="sm" title="この手順を済ませた形にして、次へ進む" onClick={skip}>とばす</Button>}
        </footer>
      </aside>
      <Spot />
    </>
  );
}
