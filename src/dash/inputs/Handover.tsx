// 入力「引き継ぎメモ」: 期間（前回のメモの終わりから今まで）と申し送りから MIKAGE がメモを作成し、ここで直してから保存（表と、
// 設定ファイルのファイル）・コピー。MIKAGE の観測記録の「分担と引き継ぎ…」の引き継ぎメモと同じ（mikage/input/handover/last・make・save）。
import { useEffect, useRef, useState } from "react";
import { CopyIcon } from "lucide-react";
import { Bar, Note, Notice } from "@/components/app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { status } from "../../core/esri";
import { current, levelNamed, markedName, usedTables } from "../../core/classification";
import { levelFor } from "../../core/audit";
import { copyText, type Source } from "../../export/save";
import { timeText } from "../../core/zone";
import { INPUT_TABLES } from "../impact-parts";
import { type InputProps, useAct, when } from "./common";
import { type PeriodTexts, periodOf } from "./forms";

/** 前回のメモを読み直す間（ms）: 開いたままのページで、ほかの人が保存したメモを出す。 */
const READ_AGAIN_MS = 5 * 60_000;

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
  /** 欄に入れた期間の文字（欄がこのままなら手で直していない: 作成のときに「前回のメモの終わりから今まで」にする）。 */
  const given = useRef<PeriodTexts>({ start: "", end: "" });
  const texts = useRef<PeriodTexts>({ start, end });
  texts.current = { start, end };
  /** 作成したメモの期間（保存するのはこの期間）と、まだ保存していないか（欄はそのメモの期間のまま）。 */
  const used = useRef<{ start: number; end: number } | null>(null);
  const unsaved = useRef(false);
  /** 期間を欄に入れる（手で直した欄は残す。again: 直した欄も）。 */
  const give = (from: number, to: number, again = false) => {
    const next = { start: timeText(from), end: timeText(to) };
    const auto = given.current;
    if (again || texts.current.start === auto.start) setStart(next.start);
    else next.start = auto.start; // （直した欄は、直したまま）
    if (again || texts.current.end === auto.end) setEnd(next.end);
    else next.end = auto.end;
    given.current = next;
  };
  useEffect(() => {
    void act.run(async () => {
      const v = await call<Last>("last");
      setLast(v.last);
      give(v.start, v.end);
    });
    const timer = setInterval(() => {
      if (document.hidden) return;
      call<Last>("last").then((v) => {
        setLast(v.last);
        if (!unsaved.current) give(v.start, v.end);
      }, () => undefined); // （読めなければ次で。作成のときは理由が出る）
    }, READ_AGAIN_MS);
    return () => clearInterval(timer);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const make = () => void act.run(async () => {
    const to = await call<Last>("last");
    setLast(to.last);
    const at = periodOf({ start, end }, given.current, to.start, to.end);
    if (!at) throw new Error("期間の日時の形式が不正（YYYY-MM-DD HH:MM）");
    const v = await call<{ text: string; problems: string[]; level?: string }>("make", { ...at, memo });
    used.current = at;
    unsaved.current = true;
    give(at.start, at.end);
    setText(v.text);
    setLevel(v.level ?? "");
    setMade(true);
    setProblems(v.problems ?? []);
    setSaid("");
  });
  const save = () => void act.run(async () => {
    const v = await call<{ ok: boolean; message: string }>("save", { ...used.current, memo, text, level });
    setSaid(v.message);
    status(`引き継ぎメモを保存（${v.message}）`);
    unsaved.current = false;
    // 保存したメモを「前回のメモ」に、期間は次のメモの分（このメモの終わりから今まで）に（MIKAGE の引き継ぎメモと同じ）
    const next = await call<Last>("last");
    setLast(next.last);
    give(next.start, next.end, true);
  });
  const endNow = () => {
    given.current = { ...given.current, end: timeText(Date.now()) };
    setEnd(given.current.end);
  };
  const copy = async () => {
    // 渡す文なので、1 行目の頭に機密区分の印（MIKAGE の引き継ぎメモの「コピー」と同じ）
    const source: Source = { what: "web-text", used: usedTables(INPUT_TABLES.handover), raised: levelNamed(current.value, level) };
    try {
      await copyText(markedName(text, levelFor(source)), source);
      status("引き継ぎメモをコピー");
    } catch {
      status("コピー不可（メモを選択して Ctrl+C）", "warn");
    }
  };
  return (
    <div className="handoverInput flex h-full min-h-0 flex-col gap-1.5 text-sm">
      <Bar>
        <span className="text-xs text-muted-foreground">期間</span>
        <Input className="h-7 w-40 text-xs" value={start} aria-label="期間の開始" disabled={wall} onChange={(e) => setStart(e.target.value)} />
        <span className="text-xs">〜</span>
        <Input className="h-7 w-40 text-xs" value={end} aria-label="期間の終了" disabled={wall} onChange={(e) => setEnd(e.target.value)} />
        <Button size="sm" variant="outline" className="nowEnd" disabled={act.busy || wall} onClick={endNow}>今</Button>
      </Bar>
      <Textarea rows={2} value={memo} placeholder="申し送り（次の担当者へ伝えること）" aria-label="申し送り" disabled={wall} onChange={(e) => setMemo(e.target.value)} />
      <Bar>
        <Button size="sm" className="makeMemo" disabled={act.busy || wall || state.canSave !== true} onClick={make}>{act.busy ? <Spinner /> : null}作成</Button>
        {last ? <Button size="sm" variant="ghost" onClick={() => setShowLast(!showLast)}>前回のメモ（{last.by} {when(last.at)}）</Button> : <Note>前回のメモなし（30 日以内）</Note>}
      </Bar>
      {showLast && last ? <pre className="lastMemo max-h-40 overflow-auto rounded border bg-muted/40 p-1.5 text-xs whitespace-pre-wrap">{last.text}</pre> : null}
      {problems.length ? <Notice tone="warn">一部の読み込みに失敗: {problems.join("。")}</Notice> : null}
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
