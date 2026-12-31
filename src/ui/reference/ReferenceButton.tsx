// 「リファレンス」: SQL・SPARQL の書き方と関数の説明を右の欄に出すボタン（SQL の画面・ダッシュボードの問いの欄の下）と、エラーの「直し方」。
import { BookOpenIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { hasFix } from "../../reference/errors";
import type { Lang } from "../../reference/types";
import { closeReference, openReference, referenceOpen } from "./open";

/** area: このボタンの入力欄（例を入れる先）。 */
export function ReferenceButton({ area, size = "xs" }: { area: () => HTMLTextAreaElement | null; size?: "xs" | "sm" }) {
  const open = referenceOpen.value;
  return (
    <Button type="button" variant="outline" size={size} className="refButton aria-pressed:border-primary aria-pressed:bg-accent aria-pressed:text-primary" aria-pressed={open}
      title="SQL・SPARQL の書き方・関数・例（入力欄で F1 を押すと、カーソルの位置の語を表示）" onClick={() => (open ? closeReference() : openReference(null, area()))}>
      <BookOpenIcon />リファレンス
    </Button>
  );
}

/** エラーの文の「直し方」（リファレンスに当てはまる項目があるものだけ）。 */
export function FixButton({ error, lang = "sql" }: { error: string; lang?: Lang }) {
  if (!hasFix(error, lang)) return null;
  return (
    <button type="button" className="refFix ml-2 rounded-sm font-medium whitespace-nowrap underline underline-offset-2 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
      onClick={() => openReference({ error }, null, lang)}>修正方法</button>
  );
}
