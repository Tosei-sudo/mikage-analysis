// 画面の部品を、はじめて出すときに読む（React の部品。1 度読んだら、次からはすぐ出る）。
//   const ChartBody = later(() => import("./ChartPanels").then((m) => m.ChartBody));
// 窓（ダイアログ）は、開いているかを答える関数も渡す（はじめて開くときに読み、閉じたあとは今までどおり部品が自分で隠れる）:
//   const DataDialog = later(() => import("./Editor").then((m) => m.DataDialog), () => st.dataOpen.value);
// 読めなかったら理由と「もう一度」を出し、MIKAGE につなぎ直したときには自分でもう一度読む。
import { useEffect, useRef, useState, type ComponentType } from "react";
import { RefreshCwIcon } from "lucide-react";
import { Notice } from "@/components/app";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { returned } from "../core/link";
import { part } from "../core/parts";

/** 窓のまわり（読んでいる間・読めなかったとき）: 画面の並びを動かさないように、上に重ねる。 */
const OVER = "fixed inset-0 z-50 m-auto size-fit rounded-md border bg-popover p-4 text-popover-foreground shadow-md";

export function later<P extends object>(load: () => Promise<ComponentType<P>>, open?: () => unknown): ComponentType<P> {
  let Body: ComponentType<P> | null = null;
  return function Later(props: P) {
    const [, drawn] = useState(0);
    const [why, setWhy] = useState("");
    const [run, setRun] = useState(0);
    const back = returned.value;
    const now = !open || Boolean(open());
    const been = useRef(false);
    if (now) been.current = true;
    const wanted = been.current;
    useEffect(() => {
      if (Body || !wanted) return;
      let on = true;
      setWhy("");
      part(load).then((c) => {
        Body = c;
        if (on) drawn((n) => n + 1);
      }, (e: Error) => { if (on) setWhy(e.message); });
      return () => { on = false; };
    }, [wanted, run, back]);
    if (!wanted) return null;
    if (Body) return <Body {...props} />;
    if (!now) return null;
    if (!why) return <div className={cn("partWait animate-in fade-in delay-300 fill-mode-backwards", open ? OVER : "m-auto p-2")}><Spinner /></div>;
    return (
      <div className={cn("partGone flex max-w-md flex-col items-center gap-2", open ? OVER : "m-auto p-2")}>
        <Notice tone="bad">{why}</Notice>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={() => setRun((n) => n + 1)}>もう一度</Button>
          <Button size="sm" variant="outline" onClick={() => location.reload()}><RefreshCwIcon />再読み込み</Button>
        </div>
      </div>
    );
  };
}
