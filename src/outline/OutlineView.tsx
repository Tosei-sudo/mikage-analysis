// 画面「外形の入力」（tsudo 2027-01-01「作業リストがあって、もう無心に画像を囲っていくWebツールみたいな」）: 1 点・2 点の観測記録を、画像の上で
// 後端 → 前端 → 側面とクリックして 3 点（長さ・幅・向き）にする。最後のクリックで裏で保存し、次の記録へ進む。
// 一覧と保存は MIKAGE（QGIS_SKYWATCH の mikage/core/dash_inputs/outline.py）、絵は部品「対象物の流れ」の切り出し。
import { useEffect } from "react";
import { CircleCheckBigIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Notice } from "@/components/app";
import { currentView } from "../ui/views";
import { count } from "../manage/model";
import { Conditions } from "./Conditions";
import { Side, Strip } from "./Side";
import { Stage } from "./Stage";
import * as st from "./state";

const KEYS: Record<string, () => void> = { Escape: st.undo, Backspace: st.goBack, Enter: st.accept, s: st.skip, b: () => { st.bright.value = !st.bright.peek(); } };
/** 文字を打つ所・開いている欄の中のキーは、そちらのもの。 */
const OWN = "input, textarea, select, [contenteditable], [role=dialog], [role=menu], [role=listbox], [data-radix-popper-content-wrapper]";
function onKey(e: KeyboardEvent): void {
  if (currentView.peek() !== "outline" || e.isComposing || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
  const el = e.target as HTMLElement;
  if (el.closest?.(OWN) || (e.key === "Enter" && el.closest?.("button, a"))) return;
  const act = KEYS[e.key.length === 1 ? e.key.toLowerCase() : e.key];
  if (!act || document.querySelector("[role=dialog], [role=menu]")) return;
  e.preventDefault();
  act();
}
const leaving = (e: BeforeUnloadEvent): void => { if (st.unsent.peek()) e.preventDefault(); };

/** 囲む記録がないとき。 */
function Empty() {
  if (st.listing.value || (!st.ready.value && !st.problem.value)) return <Spinner className="size-6" />;
  const [off, unread] = [st.off.value, st.unread.value.length];
  return (
    <div className="outlineDone flex max-w-md flex-col items-center gap-2 text-center">
      <CircleCheckBigIcon className="size-9 text-success" />
      <b className="text-lg">条件に合う記録の入力は完了</b>
      <p className="text-sm text-muted-foreground">今日の入力 {count(st.today.value)} 件{off ? `・後回し ${count(off)} 件` : ""}{unread ? `・画像なし ${count(unread)} 件` : ""}</p>
      <div className="mt-1 flex gap-2">
        {off ? <Button variant="outline" onClick={() => void st.recall()}>後回しの記録を戻す</Button> : null}
        {unread ? <Button variant="outline" onClick={st.retryImages}>画像をもう一度読み込む</Button> : null}
      </div>
    </div>
  );
}

export function OutlineView() {
  useEffect(() => {
    void st.open();
    window.addEventListener("keydown", onKey);
    window.addEventListener("beforeunload", leaving);
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener("beforeunload", leaving); };
  }, []);
  const problem = st.problem.value;
  const gone = st.noPictures.value;
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
      <Conditions />
      {problem ? <Notice tone="bad" className="m-2">{problem}<Button variant="link" size="sm" className="ml-1 h-auto p-0" onClick={() => void st.open()}>再試行</Button></Notice> : null}
      {gone ? <Notice tone="bad" className="m-2">画像の読み込みは不可: {gone}<Button variant="link" size="sm" className="ml-1 h-auto p-0" onClick={st.retryImages}>再試行</Button></Notice> : null}
      <div className="flex min-h-0 flex-1"><Stage empty={problem ? null : <Empty />} /><Side /></div>
      <Strip />
    </div>
  );
}
