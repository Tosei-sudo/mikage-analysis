// チュートリアルのコースを選ぶ窓（番号・題・1 行の説明・手順の数・進み具合・開始 / 続きから / 再挑戦）。
import { CheckIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { COURSES } from "./courses";
import { coursesOpen } from "./open";
import { book } from "./progress";
import { start } from "./run";

export function CoursesDialog() {
  if (!coursesOpen.value) return null;
  const done = book.value;
  // 次にするコース: 途中のもの、なければ済んでいない最初のもの
  const nextId = (COURSES.find((c) => done[c.id]?.at) ?? COURSES.find((c) => !done[c.id]?.done))?.id;
  return (
    <Dialog open onOpenChange={(v) => { if (!v) coursesOpen.value = false; }}>
      <DialogContent className="max-h-[90vh] overflow-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>チュートリアル</DialogTitle>
          <DialogDescription>実際に作成しながら学習。右の欄の案内に沿って操作すると、次の手順へ進む。コース 1〜4 は練習用のデータを使用し、MIKAGE の表には書き込みなし</DialogDescription>
        </DialogHeader>
        <ol className="flex flex-col gap-2">
          {COURSES.map((c) => {
            const p = done[c.id];
            const on = c.id === nextId;
            const why = c.why?.() ?? "";
            return (
              <li key={c.id} data-course={c.id} className={cn("flex items-center gap-3 rounded-lg border bg-card p-3", on && "border-primary bg-accent/50")}>
                <span className={cn("grid size-7.5 shrink-0 place-items-center rounded-full text-sm font-semibold",
                  p?.done ? "bg-success text-white" : on ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground")}>
                  {p?.done ? <CheckIcon className="size-4" aria-label="済み" /> : c.no}
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="text-sm font-semibold">{c.title}</span>
                  <span className="text-xs text-muted-foreground">{c.hint}</span>
                  {why ? <span className="text-xs text-destructive">{why}</span> : null}
                </span>
                <span className="shrink-0 text-right text-xs text-muted-foreground">
                  {c.steps.length} 手順
                  {p?.at ? <span className="block">手順 {p.at} まで</span> : p?.done ? <span className="block">済み</span> : null}
                </span>
                {p?.at ? <Button size="sm" variant="ghost" disabled={Boolean(why)} onClick={() => void start(c)}>最初から</Button> : null}
                <Button size="sm" variant={on ? "default" : "outline"} disabled={Boolean(why)} onClick={() => void start(c, p?.at ?? 0)}>{p?.at ? "再開" : p?.done ? "再挑戦" : "開始"}</Button>
              </li>
            );
          })}
        </ol>
      </DialogContent>
    </Dialog>
  );
}
