// 詳細の属性の 1 つ（名前と値。2 列の格子に並べる）。wide: 2 列ぶん。must: 必須の印。
// 詳細が狭いときは、名前の欄を詰め、長いもの（名前が 5 文字から。値が長ければ long）は 1 行に 1 つ。並べる側のどこかに @container が要る。
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export function Fact({ label, children, wide, long = label.length > 4, must, title }: { label: string; children: ReactNode; wide?: boolean; long?: boolean; must?: boolean; title?: string }) {
  return (
    <div title={title} className={cn("grid min-h-7 items-center gap-x-2", wide || long ? "grid-cols-[5.5rem_minmax(0,1fr)]" : "grid-cols-[3.25rem_minmax(0,1fr)] @md:grid-cols-[5.5rem_minmax(0,1fr)]", wide ? "col-span-2" : long && "col-span-2 @md:col-span-1")}>
      <span className={cn("text-xs text-muted-foreground", !long && "whitespace-nowrap")}>{label}{must ? <span className="ml-1 text-destructive" title="必須">*</span> : null}</span>
      <div className="min-w-0 text-sm">{children}</div>
    </div>
  );
}
