// 入力「観測記録の作成」の AI の結果の画面: 上の 1 行（数・要確認・確信度）、「AI 新規」の一覧、クラス名の分類を聞く窓。
// 決まりは obs-new-ai.ts、書くのは MIKAGE（obs_new/ai_record・ai_reject・carry）。
import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDownIcon, RefreshCwIcon, SkipForwardIcon, SparklesIcon } from "lucide-react";
import { Bar, Check, FieldRow, Note, Notice } from "@/components/app";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuSub,
  DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { titleOf } from "../../obs/title";
import * as rec from "../recording";
import type { ViewQuery } from "../views";
import { Choices } from "./ObsNewChoices";
import { Cut, cutPx, useCuts } from "./ObsNewCut";
import { type Around, kindAt, levelsOf, spanOf } from "./obs-new";
import { ASK_OVER, type Ai, type AiResult, type AiSay, LEASTS, MOST_AT_ONCE, type Origin, SURES, nameOf, scoreText, summaryOf } from "./obs-new-ai";

const PAGE = 30;
const LOOK: Record<Origin["look"], string> = {
  sure: "border-transparent bg-green-700 text-white", match: "border-green-700/60 text-green-800 dark:text-green-300", maybe: "text-foreground", none: "text-muted-foreground",
};
const NEW_TONE = "border-purple-600/60 text-purple-700 dark:text-purple-300";
/** 印の色（画像の上の色とそろえる: views/record-marks.ts）。 */
const FOUND_INK = "#c084fc";
export const SURE_INK = "#4ade80";

/** 前後の画像の対象物の「出どころ」。 */
export function OriginBadge({ o }: { o: Origin | null }) {
  return o ? <Badge variant="outline" className={`obsNewOrigin h-4 px-1 text-[10px] ${LOOK[o.look]}`} data-look={o.look} title={o.tip}>{o.text}</Badge> : null;
}

/** 上の 1 行。 */
export function AiBar({ ai, say, setScores, loading, off, todo, next, again, matched, carry }: {
  ai: Ai; say: AiSay; setScores: (x: Partial<Pick<AiSay, "least" | "sure">>) => void; loading: boolean; off: boolean;
  /** 要確認の数。 */
  todo: number; next: () => void; again: () => void;
  /** 「AI の一致を継続」にする対象物の数（一覧に出しているときだけ）。 */
  matched: number; carry: () => void;
}) {
  const { read } = ai;
  const scores = (now: number, list: number[], set: (v: number) => void, none = "") => (
    <DropdownMenuRadioGroup value={String(now)} onValueChange={(v) => set(Number(v))}>
      {list.map((v) => <DropdownMenuRadioItem key={v} value={String(v)}>{v ? scoreText(v) : none}</DropdownMenuRadioItem>)}
    </DropdownMenuRadioGroup>
  );
  const tip = [
    `AI 一致: 前後の画像の対象物と一致した結果（緑は${read.checks ? "、このまま「点検して完了」を押すと一覧に表示されて継続になるもの" : `確信度 ${scoreText(say.sure)} 以上`}）`,
    "新規: どの対象物とも一致しない結果", "該当なし: 近くに AI の結果のない対象物（消失か、AI の見落とし）",
    read.recorded ? `記録済み ${read.recorded} 件` : "", read.rejected ? `誤検出 ${read.rejected} 件` : "", read.below ? `確信度 ${scoreText(say.least)} 未満の ${read.below} 件を除く` : "",
    read.unplaced ? `位置なし ${read.unplaced} 件` : "", read.over ? `表示の上限を超える対象物・記録と一致 ${read.over} 件` : "",
  ].filter(Boolean).join("\n");
  return (
    <div className="flex flex-col gap-1">
      <Bar className="obsNewAi rounded-md border border-purple-600/30 bg-purple-600/5 px-1.5 py-0.5">
        <SparklesIcon className="size-3.5 text-purple-600" />
        <span className="obsNewAiSum text-xs font-medium" title={tip}>{summaryOf(ai)}</span>
        {matched ? <Button size="xs" className="carryMatched bg-green-700 text-white hover:bg-green-800" disabled={off} onClick={carry} title="一致した対象物を、AI が見つけた位置・大きさで継続（不可範囲の中は除く）">一致 {matched} 件を継続</Button> : null}
        {todo ? <Button size="xs" variant="outline" className="nextFound" onClick={next} title={`確信度 ${scoreText(say.sure)} 未満を低い順に表示。記録・継続・誤検出にすると次へ移動`}><SkipForwardIcon />次の要確認へ（{todo}）</Button> : null}
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button size="xs" variant="ghost" className="aiMenu ml-auto" aria-label="AI の設定">{loading ? <Spinner /> : null}AI<ChevronDownIcon /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={again}><RefreshCwIcon />最新を取得</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>確信度の下限: {say.least ? scoreText(say.least) : "なし"}</DropdownMenuSubTrigger>
              <DropdownMenuSubContent>{scores(say.least, LEASTS, (v) => setScores({ least: v }), "なし")}</DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>確認不要の確信度: {scoreText(say.sure)}</DropdownMenuSubTrigger>
              <DropdownMenuSubContent>{scores(say.sure, SURES, (v) => setScores({ sure: v }))}</DropdownMenuSubContent>
            </DropdownMenuSub>
          </DropdownMenuContent>
        </DropdownMenu>
      </Bar>
      {read.problems.length ? <Notice tone="warn" quiet>{`AI の結果の取得に失敗: ${read.problems.join("\n")}`}</Notice> : null}
      {read.why && read.results.length ? <Note className="obsNewAiWhy">AI の結果は表示のみ: {read.why}</Note> : null}
    </div>
  );
}

/** 対象物の行の、AI の一致・候補の扱い。 */
export function OriginMenu({ o, off, letGo, asBefore, there }: { o: Origin; off: boolean; letGo: () => void; asBefore: () => void; there: () => void }) {
  if (!o.result) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button size="xs" variant="ghost" className="originMenu" disabled={off} aria-label="AI の一致の扱い">AI<ChevronDownIcon /></Button></DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {o.look === "maybe" ? <DropdownMenuItem onSelect={there}>AI の候補の位置で継続</DropdownMenuItem> : (
          <>
            <DropdownMenuItem onSelect={asBefore}>前の位置のまま継続</DropdownMenuItem>
            <DropdownMenuItem onSelect={letGo}>AI の一致を解除（結果は「AI 新規」に移動）</DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** この画像の、結果の場所の切り出し。 */
function foundChip(r: AiResult, image: Around["image"], size: number): ViewQuery {
  return {
    image: r.scene || image.id, name: !r.scene && image.name !== image.id ? image.name : null,
    lon: Number(r.lon.toFixed(7)), lat: Number(r.lat.toFixed(7)), span: spanOf(r), size,
  };
}

/** 「AI 新規」: どの対象物とも一致しない結果。 */
export function FoundList({ got, ai, off, focus, record, reject, open, pick }: {
  got: Around; ai: Ai; off: boolean;
  /** 「次の要確認へ」で見ている結果の札。 */
  focus: string;
  record: (tags: string[], picks?: Record<string, string>) => void; reject: (tags: string[]) => void; open: (r: AiResult) => void;
  pick: (tag: string, thing: string) => void;
}) {
  const [most, setMost] = useState(PAGE);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [sure, setSure] = useState(false);
  const at = ai.fresh.findIndex((r) => r.tag === focus);
  useEffect(() => { if (at >= most) setMost(at + 1); }, [at]); // eslint-disable-line react-hooks/exhaustive-deps
  const list = useMemo(() => ai.fresh.slice(0, most), [ai, most]);
  const size = cutPx();
  const cut = useCuts(list.map((r) => foundChip(r, got.image, size)), got.image.id);
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => { row.current?.scrollIntoView({ block: "nearest" }); }, [focus, at < most]);
  const now = new Set(ai.fresh.map((r) => r.tag));
  const tags = [...chosen].filter((t) => now.has(t));
  const every = ai.fresh.slice(0, MOST_AT_ONCE);
  const cannot = off || !ai.can;
  useEffect(() => setSure(false), [chosen]);
  const go = () => {
    if (tags.length > ASK_OVER && !sure) { setSure(true); return; }
    setSure(false);
    setChosen(new Set());
    record(tags);
  };
  if (!ai.fresh.length) return <Note className="obsNewNoFound p-2">どの対象物とも一致しない AI の結果なし</Note>;
  return (
    <div className="obsNewFound flex flex-col gap-1">
      <Bar>
        <Check checked={every.length > 0 && every.every((r) => chosen.has(r.tag))} disabled={cannot} onChange={(v) => setChosen(v ? new Set(every.map((r) => r.tag)) : new Set())}
          title={ai.fresh.length > MOST_AT_ONCE ? `一度に ${MOST_AT_ONCE} 件まで` : undefined}>すべて選択</Check>
        <Button size="xs" className="recordFound" disabled={cannot || !tags.length} onClick={go}>{sure ? `${tags.length} 件を新しい対象物として記録（確認）` : `選択 ${tags.length} 件を記録`}</Button>
        <Button size="xs" variant="outline" className="rejectFound text-destructive" disabled={cannot || !tags.length} onClick={() => { setChosen(new Set()); reject(tags); }}>誤検出</Button>
      </Bar>
      <ul className="flex flex-col">
        {list.map((r) => {
          const title = nameOf(r);
          return (
            <li key={r.tag} ref={r.tag === focus ? row : undefined} data-tag={r.tag} aria-current={r.tag === focus || undefined} className={`flex items-center gap-2 border-t py-1.5 ${r.tag === focus ? "bg-purple-600/10" : ""}`}>
              <Check checked={chosen.has(r.tag)} disabled={cannot} label={`${title} を選択`} onChange={(v) => {
                const next = new Set(chosen);
                if (v) next.add(r.tag); else next.delete(r.tag);
                setChosen(next);
              }} />
              {cut ? <Cut chip={cut(foundChip(r, got.image, size))} at={r} span={spanOf(r)} word="この画像" color={FOUND_INK} ring={r.ring} /> : null}
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <div className="flex min-w-0 items-center gap-1.5">
                  <button type="button" className="min-w-0 cursor-pointer overflow-hidden text-left text-ellipsis whitespace-nowrap font-semibold hover:underline" title="画像で表示" onClick={() => rec.look(r)}>{title}</button>
                  <Badge variant="outline" className={`h-4 shrink-0 px-1 text-[10px] ${NEW_TONE}`} title={r.origin}>AI 新規 {scoreText(r.score)}</Badge>
                  {r.problem ? <Badge variant="outline" className="h-4 shrink-0 px-1 text-[10px]" title={r.problem}>分類なし（{r.called || r.cls}）</Badge> : null}
                </div>
                <Note className="overflow-hidden text-ellipsis whitespace-nowrap">
                  {[r.activity, r.confidence, r.length ? `${Math.round(r.length)} m` : "", r.model || r.source, r.note].filter(Boolean).join("・")}
                </Note>
                {r.options?.length ? <Note className="overflow-hidden text-ellipsis whitespace-nowrap" title={r.options.map((o) => o.text).join("\n")}>候補: {r.options.map((o) => o.text).join("、")}</Note> : null}
                <Bar className="gap-1">
                  <Button size="xs" disabled={cannot} onClick={() => record([r.tag])} title="新しい対象物として、AI の位置・大きさで記録">記録</Button>
                  {r.options?.length ? (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild><Button size="xs" variant="outline" className="continueFound" disabled={cannot}>継続…</Button></DropdownMenuTrigger>
                      <DropdownMenuContent align="start">
                        <DropdownMenuLabel>この対象物の継続として記録</DropdownMenuLabel>
                        {r.options.map((o) => <DropdownMenuItem key={o.object} onSelect={() => record([r.tag], { [r.tag]: o.object })}><b>{titleOf(o.kind, o.name)}</b>{o.reasons.join("・")}</DropdownMenuItem>)}
                        <DropdownMenuSeparator />
                        {r.options.map((o) => <DropdownMenuItem key={o.object} onSelect={() => pick(r.tag, o.object)}>「{titleOf(o.kind, o.name)}」との一致に変更（この時点では記録なし）</DropdownMenuItem>)}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  ) : null}
                  <Button size="xs" variant="outline" className="text-destructive" disabled={cannot} onClick={() => reject([r.tag])} title="誤検出として記録（次回から非表示。AI 学習の「違うもの」にも使用）">誤検出</Button>
                  <Button size="xs" variant="ghost" disabled={off} onClick={() => open(r)} title="分類・活動・場所・大きさなどを編集して記録">編集して記録…</Button>
                </Bar>
              </div>
            </li>
          );
        })}
      </ul>
      {ai.fresh.length > most ? <Button size="xs" variant="outline" onClick={() => setMost((n) => n + PAGE)}>さらに {Math.min(PAGE, ai.fresh.length - most)} 件（残り {ai.fresh.length - most}）</Button> : null}
      {ai.read.more ? <Note>ほか {ai.read.more} 件は、上の結果を記録か誤検出にすると表示（確信度の高い順）</Note> : null}
    </div>
  );
}

/** 分類体系にない AI のクラス名を、どの分類で記録するか。 */
export function ClassAsk({ names, kinds, busy, go, back }: {
  names: { name: string; count: number }[]; kinds: string[]; busy: boolean; go: (said: Record<string, string>) => void; back: () => void;
}) {
  const [said, setSaid] = useState<Record<string, string>>({});
  const [out, setOut] = useState<Set<string>>(new Set());
  return (
    <div className="flex flex-col gap-1.5">
      {names.map(({ name, count }) => (
        <div key={name} className="rounded-md border bg-background p-1.5" data-class={name}>
          <FieldRow label={name || "（クラス名なし）"} labelWidth="6rem" note={`${count} 件`}>
            <Check checked={out.has(name)} onChange={(v) => { const next = new Set(out); if (v) next.add(name); else next.delete(name); setOut(next); }}>記録しない</Check>
            {out.has(name) ? null : (
              <div className="flex min-w-0 flex-col gap-1">
                {levelsOf(kinds, said[name] ?? "").map((l, i) => (
                  <Choices key={i} label={`${name} の分類 ${i + 1} 段目`} options={l.options} value={l.chosen} set={(v) => setSaid({ ...said, [name]: v ? kindAt(said[name] ?? "", i, v) : kindAt(said[name] ?? "", i, l.chosen) })} />
                ))}
              </div>
            )}
          </FieldRow>
        </div>
      ))}
      <Bar>
        <Button size="xs" className="classesGo" disabled={busy || names.some(({ name }) => !out.has(name) && !said[name])} onClick={() => go(Object.fromEntries(names.map(({ name }) => [name, out.has(name) ? "" : said[name]])))}>この分類で記録</Button>
        <Button size="xs" variant="outline" className="askBack" disabled={busy} onClick={back}>取消</Button>
      </Bar>
    </div>
  );
}
