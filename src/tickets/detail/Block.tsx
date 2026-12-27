// 詳細の続きの 1 まとまり（見出し・件数・右端の足すボタン）と、押して待つ仕組み。
import { useRef, useState, type ReactNode } from "react";
import { PlusIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { fail } from "../more/base";

export function Block({ title, sub, add, adding, setAdding, children }: {
  title: string; sub?: ReactNode; /** 足すボタンの言葉（足せないときは出さない）。 */ add?: string; adding?: boolean; setAdding?: (on: boolean) => void; children: ReactNode;
}) {
  return (
    <section aria-label={title} className="flex min-w-0 flex-col gap-1.5">
      <div className="flex min-h-6 items-center gap-2">
        <h3 className="text-xs font-semibold">{title}</h3>
        {sub ? <span className="text-xs text-muted-foreground">{sub}</span> : null}
        {add && setAdding ? <Button variant="ghost" size="icon-xs" className="ml-auto" aria-label={adding ? "追加をやめる" : add} title={adding ? "追加をやめる" : add} onClick={() => setAdding(!adding)}>{adding ? <XIcon /> : <PlusIcon />}</Button> : null}
      </div>
      {children}
    </section>
  );
}

/** 押して待つ（待つ間は二度押せない。失敗は右下に）。通れば true。 */
export function useAct(): { busy: boolean; run: (what: string, f: () => Promise<unknown>) => Promise<boolean> } {
  const [busy, setBusy] = useState(false);
  const now = useRef(false);
  return {
    busy,
    run: async (what, f) => {
      if (now.current) return false;
      now.current = true;
      setBusy(true);
      try {
        await f();
        return true;
      } catch (e) {
        fail(what, e);
        return false;
      } finally {
        now.current = false;
        setBusy(false);
      }
    },
  };
}
