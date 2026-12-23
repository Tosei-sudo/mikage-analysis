// 入力「引き継ぎメモ」: 期間（前回のメモの終わりから今まで）と申し送りから MIKAGE がメモを作成し、ここで直してから保存（表と、
// 設定ファイルのファイル）・コピー。MIKAGE の観測記録の「分担と引き継ぎ…」の引き継ぎメモと同じ（mikage/input/handover/last・make・save）。
import { useEffect, useState } from "react";
import { CopyIcon } from "lucide-react";
import { Bar, Note, Notice } from "@/components/app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { status } from "../../core/esri.js";
import { current, levelNamed, markedName, usedTables } from "../../core/classification";
import { levelFor } from "../../core/audit";
import { copyText, type Source } from "../../export/save";
import { msOfText, timeText } from "../../core/zone";
import { INPUT_TABLES } from "../impact-parts";
import { type InputProps, useAct, when } from "./common";

interface Memo {
  text: string;
  memo: string;
  by: string;
  at: number | null;
  start: number | null;
  end: number | null;
}
interface Last {
  last: Memo | null;
  start: number;
  end: number;
  table: boolean;
}

export function HandoverInput({ state, wall, call }: InputProps) {
  const canSave = state.canSave === true && !wall;
  const [last, setLast] = useState<Memo | null>(null);
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [memo, setMemo] = useState("");
  const [text, setText] = useState("");
  const [made, setMade] = useState(false);
  /** 作成したメモの機密区分の名前（MIKAGE が、メモに入れた記録・画像の区分も見て決める）。 */
  const [level, setLevel] = useState("");
  const [problems, setProblems] = useState<string[]>([]);
  const [said, setSaid] = useState("");
  const [showLast, setShowLast] = useState(false);
  const act = useAct();
  useEffect(() => {
    void act.run(async () => {
      const v = await call<Last>("last");
      setLast(v.last);
      setStart(timeText(v.start));
      setEnd(timeText(v.end));
    });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const period = () => {
    const s = msOfText(start);
    const e = msOfText(end);
    if (s === null || e === null) throw new Error("期間の日時が読めない（YYYY-MM-DD HH:MM）");
    return { start: s, end: e };
  };
  const make = () => void act.run(async () => {
    const v = await call<{ text: string; problems: string[]; level?: string }>("make", { ...period(), memo });
    setText(v.text);
    setLevel(v.level ?? "");
    setMade(true);
    setProblems(v.problems ?? []);
    setSaid("");
  });
  const save = () => void act.run(async () => {
    const v = await call<{ ok: boolean; message: string }>("save", { ...period(), memo, text, level });
    setSaid(v.message);
    status(`引き継ぎメモを保存（${v.message}）`);
    // 保存したメモを「前回のメモ」に（期間はそのまま）
    setLast((await call<Last>("last")).last);
  });
  const copy = async () => {
    // 渡す文なので、1 行目の頭に機密区分の印（MIKAGE の引き継ぎメモの「コピー」と同じ）
    const source: Source = { what: "web-text", used: usedTables(INPUT_TABLES.handover), raised: levelNamed(current.value, level) };
    try {
      await copyText(markedName(text, levelFor(source)), source);
      status("引き継ぎメモをコピー");
    } catch {
      status("コピー不可（メモを選んで Ctrl+C）", "warn");
    }
  };
  return (
    <div className="handoverInput flex h-full min-h-0 flex-col gap-1.5 text-sm">
      <Bar>
        <span className="text-xs text-muted-foreground">期間</span>
        <Input className="h-7 w-40 text-xs" value={start} aria-label="期間の始まり" disabled={wall} onChange={(e) => setStart(e.target.value)} />
        <span className="text-xs">〜</span>
        <Input className="h-7 w-40 text-xs" value={end} aria-label="期間の終わり" disabled={wall} onChange={(e) => setEnd(e.target.value)} />
        <Button size="sm" variant="outline" className="nowEnd" disabled={act.busy || wall} onClick={() => setEnd(timeText(Date.now()))}>今</Button>
      </Bar>
      <Textarea rows={2} value={memo} placeholder="申し送り（次の担当者へ伝えること）" aria-label="申し送り" disabled={wall} onChange={(e) => setMemo(e.target.value)} />
      <Bar>
        <Button size="sm" className="makeMemo" disabled={act.busy || wall || state.canSave !== true} onClick={make}>{act.busy ? <Spinner /> : null}作成</Button>
        {last ? <Button size="sm" variant="ghost" onClick={() => setShowLast(!showLast)}>前回のメモ（{last.by} {when(last.at)}）</Button> : <Note>前回のメモなし（30 日以内）</Note>}
      </Bar>
      {showLast && last ? <pre className="lastMemo max-h-40 overflow-auto rounded border bg-muted/40 p-1.5 text-xs whitespace-pre-wrap">{last.text}</pre> : null}
      {problems.length ? <Notice tone="warn">一部を読めず: {problems.join("。")}</Notice> : null}
      {act.error ? <Notice tone="bad">{act.error}</Notice> : null}
      {made ? (
        <>
          <Textarea className="memoText min-h-24 flex-1 font-mono text-xs" value={text} aria-label="引き継ぎメモ" readOnly={wall} onChange={(e) => setText(e.target.value)} />
          <Bar>
            <Button size="sm" className="saveMemo" disabled={act.busy || !canSave || !text.trim()} onClick={save}>保存</Button>
            <Button size="sm" variant="outline" disabled={!text} onClick={() => void copy()}><CopyIcon />コピー</Button>
            <Note>{said}</Note>
          </Bar>
        </>
      ) : null}
      {state.canSave !== true ? <Note>引き継ぎメモは担当の機能外のため作成不可</Note> : null}
    </div>
  );
}
