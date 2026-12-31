// 入力「観測記録の作成」の一覧: 前後の画像の対象物（継続・消失・不可）と、この画像の記録。
import { useEffect, useMemo, useRef, useState } from "react";
import { EyeOffIcon } from "lucide-react";
import { Bar, Check, Note } from "@/components/app";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { dayText, timeText } from "../../core/zone";
import { titleOf } from "../../obs/title";
import { STATE_LOOK } from "../obs";
import * as rec from "../recording";
import { OriginBadge, OriginMenu, SURE_INK } from "./ObsNewAi";
import { Cut, cutPx, useCuts } from "./ObsNewCut";
import { type Ai, type AiResult, originOf, placeOf, scoreText } from "./obs-new-ai";
import { type Around, type Carried, type Rec, type Seen, chipsOf, easy, spanOf } from "./obs-new";

/** 前後の画像の対象物を一度に出す数（切り出しを頼みすぎないように）。 */
const PAGE = 30;
const day = (ms: number): string => dayText(ms).slice(5);

function UnseenMenu({ label, reasons, off, go, className = "" }: { label: string; reasons: string[]; off: boolean; go: (reason: string) => void; className?: string }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button size="xs" variant="outline" className={className} disabled={off} title="見えない（雲・影など）"><EyeOffIcon />{label}</Button></DropdownMenuTrigger>
      <DropdownMenuContent align="start">{reasons.map((r) => <DropdownMenuItem key={r} onSelect={() => go(r)}>{r}</DropdownMenuItem>)}</DropdownMenuContent>
    </DropdownMenu>
  );
}

export function CarriedList({ got, ai, focus, things, picked, setPicked, reasons, off, carry, open, letGo, there }: {
  got: Around; ai: Ai | null;
  /** 「次の要確認へ」で見ている結果の札。 */
  focus: string;
  things: Carried[]; picked: Set<string>; setPicked: (x: Set<string>) => void; reasons: string[]; off: boolean;
  carry: (things: string[], how: Seen, reason?: string, found?: Record<string, string>) => void; open: (c: Carried) => void;
  /** AI の一致を外す・候補の位置で継続。 */
  letGo: (r: AiResult) => void; there: (r: AiResult, thing: string) => void;
}) {
  const [most, setMost] = useState(PAGE);
  const looking = ai?.byTag.get(focus)?.object ?? "";
  const at = looking ? things.findIndex((c) => c.objectId === looking) : -1;
  useEffect(() => { if (at >= most) setMost(at + 1); }, [at]); // eslint-disable-line react-hooks/exhaustive-deps
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => { row.current?.scrollIntoView({ block: "nearest" }); }, [looking, at < most]);
  const list = things.slice(0, most);
  /** この画像での場所（AI の結果と一致していれば、AI が見つけた所）。 */
  const placed = useMemo(() => new Map(things.map((c) => [c.objectId, placeOf(c, ai?.can ? ai.matched.get(c.objectId) : undefined)])), [things, ai]);
  // 絵は部品「対象物の流れ」の窓口から（MIKAGE が画像を読めなければ、なし）
  const cutsOf = (c: Carried) => chipsOf(c, got.image, cutPx(), placed.get(c.objectId));
  const cut = useCuts(list.flatMap((c) => { const q = cutsOf(c); return [q.then, q.now]; }), got.image.id);
  const quick = easy(things);
  const all = quick.length > 0 && quick.every((c) => picked.has(c.objectId));
  const ids = [...picked];
  if (!things.length) {
    return <Note className="obsNewNone p-2">前後の画像の対象物なし{got.gap ? `（画像の欠けに ${got.gap} 件）` : ""}</Note>;
  }
  return (
    <div className="obsNewCarried flex flex-col gap-1">
      <Bar>
        <Check checked={all} disabled={off || !quick.length} onChange={(v) => setPicked(v ? new Set(quick.map((c) => c.objectId)) : new Set())} title="不可範囲の中と分類なしのものは除く">すべて選択</Check>
        <Button size="xs" className="carryPresent" disabled={off || !ids.length} onClick={() => carry(ids, "present")}>選択 {ids.length} 件を継続</Button>
        <Button size="xs" variant="outline" className="carryGone text-destructive" disabled={off || !ids.length} onClick={() => carry(ids, "gone")}>消失</Button>
        {got.keeps.unseen ? <UnseenMenu label="不可" className="carryUnseen" reasons={reasons} off={off || !ids.length} go={(r) => carry(ids, "unseen", r)} /> : null}
      </Bar>
      {got.gap ? <Note>画像の欠け（黒い所・範囲の外）にある {got.gap} 件は除く</Note> : null}
      {got.gapWhy ? <Note>画像の欠けは確認不可（{got.gapWhy}）: 欠けにある対象物も表示</Note> : null}
      <ul className="flex flex-col">
        {list.map((c) => {
          const q = cutsOf(c);
          const title = titleOf(c.kind, c.name);
          const origin = originOf(ai, c.objectId);
          const hit = ai?.can ? ai.matched.get(c.objectId) : undefined;
          const here = placed.get(c.objectId)!;
          return (
            <li key={c.objectId} ref={c.objectId === looking ? row : undefined} data-thing={c.objectId} aria-current={(Boolean(looking) && c.objectId === looking) || undefined}
              className={`flex items-center gap-2 border-t py-1.5 ${c.objectId === looking ? "bg-purple-600/10" : origin?.look === "sure" ? "bg-green-700/10" : ""}`}>
              <Check checked={picked.has(c.objectId)} disabled={off || c.unclassed} label={`${title} を選択`} onChange={(v) => {
                const next = new Set(picked);
                if (v) next.add(c.objectId); else next.delete(c.objectId);
                setPicked(next);
              }} />
              {cut ? (
                <>
                  <Cut chip={cut(q.then)} at={c} span={spanOf(c)} word={`${c.side === "before" ? "前" : "後"}の画像 ${c.imageTime === null ? "" : day(c.imageTime)}`}
                    state={c.present ? "在" : c.unseen ? "不可" : "消失"} color={c.present ? "#fb2c56" : STATE_LOOK.消失.edge} />
                  <Cut chip={cut(q.now)} at={here} span={spanOf(c)} word="この画像" color={hit ? SURE_INK : "#111827"} ring={hit?.ring} />
                </>
              ) : null}
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <div className="flex min-w-0 items-center gap-1.5">
                  <button type="button" className="min-w-0 cursor-pointer overflow-hidden text-left text-ellipsis whitespace-nowrap font-semibold hover:underline" title="画像で表示" onClick={() => rec.look(here)}>{title}</button>
                  <OriginBadge o={origin} />
                </div>
                <Note className="overflow-hidden text-ellipsis whitespace-nowrap">
                  {[c.present ? c.activity : c.unseen ? `不可（${c.unseen}）` : "消失", c.confidence, c.imageTime === null ? c.imageName : `${c.side === "before" ? "前" : "後"} ${timeText(c.imageTime)}`, c.satellite].filter(Boolean).join("・")}
                </Note>
                <Bar className="gap-1">
                  <Button size="xs" disabled={off || c.unclassed} onClick={() => carry([c.objectId], "present")} title={hit ? "AI が見つけた位置・大きさで継続" : undefined}>継続</Button>
                  <Button size="xs" variant="outline" className="text-destructive" disabled={off || c.unclassed} onClick={() => carry([c.objectId], "gone")}>消失</Button>
                  {got.keeps.unseen ? <UnseenMenu label="不可" reasons={reasons} off={off || c.unclassed} go={(r) => carry([c.objectId], "unseen", r)} /> : null}
                  <Button size="xs" variant="ghost" disabled={off} onClick={() => open(c)} title="活動・場所・大きさなどを編集して継続">編集して継続…</Button>
                  {origin?.result && ai?.can ? (
                    <OriginMenu o={origin} off={off || c.unclassed} letGo={() => letGo(origin.result!)} asBefore={() => carry([c.objectId], "present", "", {})} there={() => there(origin.result!, c.objectId)} />
                  ) : null}
                  {c.area ? <Badge variant="outline" className="h-4 px-1 text-[10px]">不可範囲の中（{c.area}）</Badge> : null}
                  {c.unclassed ? <Badge variant="outline" className="h-4 px-1 text-[10px]">分類なし</Badge> : null}
                </Bar>
              </div>
            </li>
          );
        })}
      </ul>
      {things.length > most ? <Button size="xs" variant="outline" onClick={() => setMost((n) => n + PAGE)}>さらに {Math.min(PAGE, things.length - most)} 件（残り {things.length - most}）</Button> : null}
      {got.more ? <Note>ほか {got.more} 件は QGIS の観測記録に表示</Note> : null}
    </div>
  );
}

export function RecordList({ records, ai, open, off, chosen }: { records: Rec[]; ai: Ai | null; open: (r: Rec) => void; off: boolean; chosen: string }) {
  if (!records.length) return <Note className="p-2">この画像の記録なし</Note>;
  return (
    <ul className="obsNewRecords flex flex-col">
      {records.map((r) => (
        <li key={r.id} data-record={r.id} className={`flex items-center gap-2 border-t py-1 ${r.id === chosen ? "bg-accent" : ""}`}>
          <button type="button" className="min-w-0 flex-1 cursor-pointer text-left hover:underline" title="画像で表示" onClick={() => rec.look(r)}>
            <span className="block overflow-hidden text-ellipsis whitespace-nowrap font-medium">{titleOf(r.kind, r.name)}</span>
            <span className="block overflow-hidden text-xs text-ellipsis whitespace-nowrap text-muted-foreground">
              {[r.present ? r.activity : r.unseen ? `不可（${r.unseen}）` : "消失", r.confidence, r.length ? `${Math.round(r.length)} m` : "", r.by, r.review].filter(Boolean).join("・")}
            </span>
          </button>
          {ai?.here.has(r.id) ? <Badge variant="outline" className="h-4 px-1 text-[10px]" title={`同じ場所に AI の結果あり\n${ai.here.get(r.id)!.origin}`}>AI 一致 {scoreText(ai.here.get(r.id)!.score)}</Badge> : null}
          <Button size="xs" variant="outline" disabled={off} onClick={() => open(r)}>編集</Button>
        </li>
      ))}
    </ul>
  );
}
