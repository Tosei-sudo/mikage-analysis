// 詳細の属性の 1 つ（名前と値。2 列の格子に並べる）。wide: 2 列ぶん。詳細が狭いときは、名前の欄を詰め、長い名前のものは 1 行に 1 つ。
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export function Fact({ label, children, wide, title }: { label: ReactNode; children: ReactNode; wide?: boolean; title?: string }) {
  const long = typeof label === "string" && label.length > 4;
  return (
    <div title={title} className={cn("grid min-h-7 items-center gap-x-2", wide || long ? "grid-cols-[5.5rem_minmax(0,1fr)]" : "grid-cols-[3rem_minmax(0,1fr)] @md:grid-cols-[5.5rem_minmax(0,1fr)]", wide ? "col-span-2" : long && "col-span-2 @md:col-span-1")}>
      <span className="text-xs text-muted-foreground">{label}</span>
      <div className="min-w-0 text-sm">{children}</div>
    </div>
  );
}
