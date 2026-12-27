// 詳細の属性の 1 つ（名前と値。2 列の格子に並べる）。wide: 2 列ぶん。
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export function Fact({ label, children, wide, title }: { label: ReactNode; children: ReactNode; wide?: boolean; title?: string }) {
  return (
    <div title={title} className={cn("grid min-h-7 grid-cols-[5.5rem_minmax(0,1fr)] items-center gap-x-2", wide && "col-span-2")}>
      <span className="text-xs text-muted-foreground">{label}</span>
      <div className="min-w-0 text-sm">{children}</div>
    </div>
  );
}
