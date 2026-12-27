// 詳細の「つながり」: 先に終わらせる・このあとに続く・重複・関連のチケットと、MIKAGE のデータ（画像・依頼など）。足す・外す・開く。
import { useState } from "react";
import { DatabaseIcon, SearchIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { Note } from "@/components/app";
import { inputCall } from "../../dash/input-api";
import { newId, type Link } from "../api";
import { TicketPick } from "../more/parts";
import { say } from "../more/base";
import { StateBadge, TicketLink } from "../parts";
import * as st from "../state";
import { Block, useAct } from "./Block";
import type { PartProps } from "./Children";
import { type FoundItem, canFind, findItems } from "./find-items";
import { type ItemKind, ITEM_KINDS, itemWord } from "./items";

type Kind = "before" | "after" | "same" | "near" | "item";
const KINDS: [Kind, string, string][] = [
  ["before", "先に終わらせる", "このチケットより先に終わらせるチケット"],
  ["after", "このあとに続く", "このチケットが終わってから始めるチケット"],
  ["same", "重複", "同じ内容のチケット"],
  ["near", "関連", "関係のあるチケット"],
  ["item", "MIKAGE のデータ", "画像・観測記録・撮像依頼・イベント・建物"],
];
const kindOf = (l: Link): Kind => (l.type === "BLOCKS" ? (l.direction === "in" ? "before" : "after") : l.type === "DUPLICATE" ? "same" : l.type === "RELATED" ? "near" : "item");

export function Links({ whole: w, reload, may, adding, setAdding }: PartProps) {
  const r = w.ticket;
  const [kind, setKind] = useState<Kind>("before");
  const act = useAct();
  const groups = KINDS.map(([k, word]) => ({ k, word, list: w.links.filter((l) => kindOf(l) === k) })).filter((g) => g.list.length);
  const taken = new Set([r.id, ...w.links.filter((l) => kindOf(l) === kind && l.ticket).map((l) => l.ticket!.id)]);
  const link = async (to: string) => {
    // 「先に終わらせる」は、先のチケット → このチケットの向きで残る
    const [ticket, other] = kind === "before" ? [to, r.id] : [r.id, to];
    if (await act.run("つながりの追加", () => st.call("link", { newId: newId("link"), ticket, type: kind === "same" ? "DUPLICATE" : kind === "near" ? "RELATED" : "BLOCKS", to: other }))) await done();
  };
  const linkItem = async (item: { kind: string; id: string; name: string }) => {
    const ok = await act.run("つながりの追加", () => st.call("link", { newId: newId("link"), ticket: r.id, type: "ITEM", item }));
    if (ok) await done();
    return ok;
  };
  const done = async () => { await reload(); void st.refresh(); };
  const cut = async (l: Link) => { if (await act.run("つながりの解除", () => st.call("unlink", { id: l.id }))) await done(); };
  const openImage = (id: string) => void act.run("画像を開く操作", async () => {
    const v = await inputCall<{ message?: string }>("obs_new", "open", { image: { id } });
    if (v.message) say(v.message);
  });
  return (
    <Block title="つながり" sub={r.blocked && r.stateClass !== "DONE" ? <span className="text-warning">先のチケットが未完了</span> : undefined} add={may ? "つながりを追加" : undefined} adding={adding} setAdding={setAdding}>
      {groups.map((g) => (
        <div key={g.k} className="grid grid-cols-[6.5rem_minmax(0,1fr)] items-start gap-x-2 text-sm">
          <span className="pt-1 text-xs text-muted-foreground">{g.word}</span>
          <ul className="flex min-w-0 flex-col">
            {g.list.map((l) => (
              <li key={l.id} className="flex min-h-7 min-w-0 items-center gap-2">
                {l.ticket ? <><TicketLink row={st.rowOf(l.ticket.id) ?? l.ticket} title className="min-w-0" /><StateBadge id={(st.rowOf(l.ticket.id) ?? l.ticket).state} className="shrink-0 align-middle" /></>
                  : l.item ? (
                    <>
                      <DatabaseIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap" title={`${itemWord(l.item.kind)}: ${l.item.id}`}>{itemWord(l.item.kind)}: {l.item.name || l.item.id}</span>
                      {l.item.kind === "IMAGE" ? <Button variant="ghost" size="xs" className="shrink-0" disabled={act.busy} title="この画像を MIKAGE（QGIS）で開く" onClick={() => openImage(l.item!.id)}>MIKAGE で開く</Button> : null}
                    </>
                  ) : null}
                {may ? <Button variant="ghost" size="icon-xs" className="ml-auto shrink-0" aria-label={`${l.ticket?.no ?? l.item?.id ?? ""} とのつながりを外す`} title="つながりを外す" disabled={act.busy} onClick={() => void cut(l)}><XIcon /></Button> : null}
              </li>
            ))}
          </ul>
        </div>
      ))}
      {adding ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <NativeSelect size="sm" aria-label="つながりの種類" title={KINDS.find(([k]) => k === kind)?.[2]} value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
            {KINDS.map(([k, word]) => <NativeSelectOption key={k} value={k}>{word}</NativeSelectOption>)}
          </NativeSelect>
          {kind === "item" ? <ItemPick busy={act.busy} onPick={linkItem} /> : <TicketPick project={r.project} except={taken} onPick={(x) => void link(x.id)} onNumber={(no) => void link(no)} />}
          {act.busy ? <Spinner /> : null}
        </div>
      ) : null}
    </Block>
  );
}

function ItemPick({ onPick, busy }: { onPick: (item: { kind: string; id: string; name: string }) => Promise<boolean>; busy: boolean }) {
  const [kind, setKind] = useState<ItemKind>("IMAGE");
  const [word, setWord] = useState("");
  const [found, setFound] = useState<{ word: string; list: FoundItem[] } | null>(null);
  const act = useAct();
  const text = word.trim();
  const find = () => void act.run("データの検索", async () => setFound({ word: text, list: canFind(kind) ? await findItems(kind, text) : [] }));
  const pick = async (item: FoundItem) => { if (await onPick(item)) { setWord(""); setFound(null); } };
  const shown = found && found.word === text ? found.list : null;
  return (
    <form className="relative flex min-w-0 flex-1 items-center gap-1.5" onSubmit={(e) => { e.preventDefault(); if (text) find(); }}>
      <NativeSelect size="sm" aria-label="データの種類" value={kind} onChange={(e) => { setKind(e.target.value as ItemKind); setFound(null); }}>
        {ITEM_KINDS.map(([k, w]) => <NativeSelectOption key={k} value={k}>{w}</NativeSelectOption>)}
      </NativeSelect>
      <Input autoFocus className="h-7 min-w-24 flex-1 text-xs" value={word} placeholder={kind === "IMAGE" ? "画像の ID" : "ID か名前"} aria-label="データの ID か名前" onChange={(e) => setWord(e.target.value)} />
      <Button type="submit" size="sm" variant="outline" disabled={!text || act.busy || busy}>{act.busy ? <Spinner /> : <SearchIcon />}検索</Button>
      {shown ? (
        <div role="listbox" aria-label="見つかったデータ" className="absolute inset-x-0 top-9 z-20 max-h-64 overflow-auto rounded-md border bg-popover p-1 text-xs shadow-md">
          {shown.map((x) => (
            <button key={x.id} type="button" role="option" aria-selected={false} className="flex w-full items-center gap-2 rounded-sm px-2 py-1 text-left hover:bg-accent" onClick={() => void pick(x)}>
              <span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{x.name || x.id}</span>
              {x.name && x.name !== x.id ? <span className="ml-auto shrink-0 text-muted-foreground">{x.id}</span> : null}
            </button>
          ))}
          {shown.some((x) => x.id === text) ? null : (
            <button type="button" role="option" aria-selected={false} className="w-full rounded-sm px-2 py-1 text-left hover:bg-accent" onClick={() => void pick({ kind, id: text, name: "" })}>ID「{text}」のまま追加</button>
          )}
          {shown.length ? null : <Note className="px-2 py-1">{canFind(kind) ? "当てはまるデータなし" : `${itemWord(kind)}の表が未設定`}</Note>}
        </div>
      ) : null}
    </form>
  );
}
