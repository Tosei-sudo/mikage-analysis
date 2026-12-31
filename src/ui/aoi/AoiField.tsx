// 「AOI を選択」: 共有の関心地域・管理番号リスト・個人の関心地域と地点・地図で描いた形から、IN_AOI の並びを選ぶ。
// AoiPicker は選んだものを並べる行（簡易集計・:名前 の値）、AoiInsert は書いてある SQL に IN_AOI を入れるボタン（SQL の画面・ダッシュボードの問い）。
import { useEffect, useMemo, useState } from "react";
import { ChevronDownIcon, MapPinnedIcon, PencilIcon, PlusIcon, XIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { InlineField, Note } from "@/components/app";
import { aoiTree, itemOfKey, itemText, keyOfItem } from "../../dash/aoi-book";
import { aoiState, choices, finder, loadAois, own } from "../../dash/aoi-setup";
import * as masters from "../../dash/masters";
import { Tree } from "../../dash/TreeSelector";
import { isWkt, listText, namedAoi, splitAoi } from "../../sql/aoi";
import { aoiSql } from "../../sql/builder";
import { AoiMap } from "./AoiMap";
import { type AoiCall, addToWhere, aoiCallAt, insertAt, shapeOf } from "./insert";

/** 名前を引く（読むまで null）。 */
const named = (item: string) => (finder.value ? namedAoi(item, choices.value.over) : null);

/** 並びの形（地図に重ねる）。 */
const shapesOf = (items: string[]): string[] => items.flatMap((x) => {
  if (isWkt(x)) return [x];
  const hit = named(x);
  return hit && typeof hit !== "string" ? hit.wkts : [];
});

/** 選んだ AOI の 1 つ（見つからない名前は赤く。描いた形は押すと地図で直す）。 */
function Chip({ item, remove, edit }: { item: string; remove: () => void; edit?: () => void }) {
  const text = itemText(choices.value.book, choices.value.places, item);
  const hit = isWkt(item) ? null : named(item);
  const bad = typeof hit === "string" ? `該当なし${hit ? `（${hit}）` : ""}` : hit && !hit.wkts.length ? "形なし" : "";
  const label = <>{text.name}{text.kind ? <span className="text-muted-foreground">{text.kind}</span> : null}</>;
  return (
    <Badge variant="secondary" className={cn("aoiItem h-6 max-w-64 gap-1 pr-0.5 font-normal", bad && "border-destructive text-destructive")} title={bad || (edit ? "押すと地図で編集" : text.name)}>
      {edit ? <button type="button" className="inline-flex items-center gap-1 hover:underline" onClick={edit}><PencilIcon className="size-3" />{label}</button>
        : <span className="inline-flex min-w-0 gap-1 overflow-hidden text-ellipsis whitespace-nowrap">{label}</span>}
      <Button type="button" variant="ghost" size="icon-xs" className="size-5" aria-label={`${text.name}を解除`} onClick={remove}><XIcon /></Button>
    </Badge>
  );
}

/** 選んだ AOI を並べる。 */
function Chips({ items, set, edit }: { items: string[]; set: (items: string[]) => void; edit: (at: number) => void }) {
  return <>{items.map((x, i) => <Chip key={`${i} ${x}`} item={x} remove={() => set(items.filter((_x, k) => k !== i))} edit={isWkt(x) ? () => edit(i) : undefined} />)}</>;
}

/** 関心地域・リスト・個人の木と「地図で描く」。 */
function AoiList({ items, set, draw }: { items: string[]; set: (items: string[]) => void; draw: () => void }) {
  useEffect(() => { void loadAois(); }, []);
  const { book, places } = choices.value;
  const mine = { places, why: own.value.why };
  const nodes = useMemo(() => aoiTree(book, places), [book, places]);
  const keys = items.map((x) => keyOfItem(book, mine.places, x)).filter(Boolean);
  const pick = (next: string[]) => {
    // 木にないもの（描いた形・カテゴリーなど）はそのまま、外した鍵のものは除き、足した鍵を後ろに
    const kept = items.filter((x) => {
      const k = keyOfItem(book, mine.places, x);
      return !k || next.includes(k);
    });
    set([...kept, ...next.filter((k) => !keys.includes(k)).map((k) => itemOfKey(book, mine.places, k)).filter(Boolean)]);
  };
  const running = aoiState.value !== "done";
  const why = finder.value && !book ? masters.info.value.area : null;
  return (
    <>
      <Button type="button" variant="outline" size="xs" className="self-start" onClick={draw}><MapPinnedIcon />地図で描く・表示中の範囲…</Button>
      {running && !nodes.length ? <Note>関心地域の読み込み中…</Note> : (
        <Tree nodes={nodes} chosen={keys} set={pick} label="AOI" placeholder="名前・別名・管理番号で検索" empty="登録した関心地域なし（地図で描いた形は使用可能）" bare />
      )}
      {why?.state === "error" ? <Note className="text-destructive">共有の関心地域の読み込みに失敗: {why.error}</Note> : null}
      {!running && mine.why ? <Note>{mine.why}</Note> : null}
    </>
  );
}

/** 地図で描く（at: 直す形の番号。null は足す）。 */
function MapFor({ items, at, done, close }: { items: string[]; at: number | null; done: (items: string[]) => void; close: () => void }) {
  return (
    <AoiMap shapes={at === null ? [] : [items[at]]} context={shapesOf(items.filter((_x, i) => i !== at))} onClose={close}
      onDone={(wkts) => done(at === null ? [...items, ...wkts] : [...items.slice(0, at), ...wkts, ...items.slice(at + 1)])} />
  );
}

/** 「周り [ ] km まで」。 */
function KmField({ km, set }: { km: string; set: (km: string) => void }) {
  return (
    <InlineField label="周り" title="AOI の外側も、この距離まで対象に含める（空は AOI に重なるもののみ）">
      <Input type="number" min={0} step="any" className="h-7 w-20 text-xs" value={km} placeholder="0" aria-label="AOI の周り（km）" onChange={(e) => set(e.target.value)} />
      <span>km まで</span>
    </InlineField>
  );
}

/** 選んだ AOI の行: [横須賀港 共有 ×] [＋ AOI を選択] 周り [2] km まで。 */
export function AoiPicker({ items, onItems, km, onKm }: { items: string[]; onItems: (items: string[]) => void; km?: string; onKm?: (km: string) => void }) {
  const [open, setOpen] = useState(false);
  const [map, setMap] = useState<{ at: number | null } | null>(null);
  // 選んであるものの名前を出すのに読む
  useEffect(() => { if (items.some((x) => !isWkt(x))) void loadAois(); }, [items.length > 0]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <>
      <Chips items={items} set={onItems} edit={(at) => setMap({ at })} />
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild><Button type="button" variant="outline" size="xs" className="aoiPick"><PlusIcon />AOI を選択</Button></PopoverTrigger>
        <PopoverContent align="start" className="aoiList flex max-h-[26rem] w-96 flex-col gap-1.5 p-2">
          <AoiList items={items} set={onItems} draw={() => { setOpen(false); setMap({ at: null }); }} />
        </PopoverContent>
      </Popover>
      {onKm && (items.length || km) ? <KmField km={km ?? ""} set={onKm} /> : null}
      {map ? <MapFor items={items} at={map.at} close={() => setMap(null)} done={(next) => { setMap(null); onItems(next); }} /> : null}
    </>
  );
}

/** :名前 の値（IN_AOI の並び）を選ぶボタン: 値の入力の横に。 */
export function AoiValue({ value, onChange, name }: { value: string; onChange: (v: string) => void; name: string }) {
  const [open, setOpen] = useState(false);
  const [map, setMap] = useState<{ at: number | null } | null>(null);
  const items = splitAoi(value);
  const set = (next: string[]) => onChange(listText(next));
  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild><Button type="button" variant="outline" size="xs" className="aoiPick" aria-label={`:${name} の AOI を選択`}><MapPinnedIcon />AOI を選択</Button></PopoverTrigger>
        <PopoverContent align="start" className="aoiList flex max-h-[28rem] w-96 flex-col gap-1.5 p-2">
          {items.length ? <div className="flex flex-wrap gap-1"><Chips items={items} set={set} edit={(at) => { setOpen(false); setMap({ at }); }} /></div> : null}
          <AoiList items={items} set={set} draw={() => { setOpen(false); setMap({ at: null }); }} />
        </PopoverContent>
      </Popover>
      {map ? <MapFor items={items} at={map.at} close={() => setMap(null)} done={(next) => { setMap(null); set(next); }} /> : null}
    </>
  );
}

/** ダッシュボードの条件「地域」の「位置」: パネルの中に木と km（compact は 1 つのボタンから開く: 上の欄）。 */
export function AoiChooser({ items, km, label, name, compact, onChange }: {
  items: string[]; km: string; label: string; name: string; compact: boolean; onChange: (items: string[], km: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [map, setMap] = useState<{ at: number | null } | null>(null);
  // km は打ち終えてから（Enter・欄を離れたとき）
  const [far, setFar] = useState(km);
  useEffect(() => setFar(km), [km]);
  const apply = () => { if (far !== km && !(Number(far) < 0)) onChange(items, far); };
  const body = (
    <>
      {items.length ? <div className="flex flex-wrap gap-1"><Chips items={items} set={(next) => onChange(next, far)} edit={(at) => { setOpen(false); setMap({ at }); }} /></div> : null}
      {items.length ? <form onSubmit={(e) => { e.preventDefault(); apply(); }} onBlur={apply}><KmField km={far} set={setFar} /></form> : null}
      <AoiList items={items} set={(next) => onChange(next, far)} draw={() => { setOpen(false); setMap({ at: null }); }} />
    </>
  );
  return (
    <>
      {compact ? (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <Button variant="outline" size="xs" className="treePick max-w-64 justify-between" aria-label={name}>
              <span className="overflow-hidden text-ellipsis whitespace-nowrap">{label}</span><ChevronDownIcon />
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" className="aoiList flex max-h-[28rem] w-96 flex-col gap-1.5 p-2">{body}</PopoverContent>
        </Popover>
      ) : body}
      {map ? <MapFor items={items} at={map.at} close={() => setMap(null)} done={(next) => { setMap(null); onChange(next, far); }} /> : null}
    </>
  );
}

/** 書いてある SQL に IN_AOI(…) を入れるボタン。area は SQL の入力欄（カーソルの所）。 */
export function AoiInsert({ sql, onSql, area }: { sql: string; onSql: (sql: string) => void; area: () => HTMLTextAreaElement | null }) {
  const [open, setOpen] = useState(false);
  const [map, setMap] = useState<{ at: number | null } | null>(null);
  const [draft, setDraft] = useState<{ items: string[]; km: string; shape: string }>({ items: [], km: "", shape: "SHAPE" });
  const [at, setAt] = useState<{ start: number; end: number; call: AoiCall | null }>({ start: 0, end: 0, call: null });
  const patch = (x: Partial<typeof draft>) => setDraft({ ...draft, ...x });
  const begin = () => {
    const a = area();
    const [start, end] = a ? [a.selectionStart, a.selectionEnd] : [sql.length, sql.length];
    const call = aoiCallAt(sql, start);
    setAt({ start, end, call });
    setDraft(call ? { items: call.items, km: call.km, shape: call.shape } : { items: [], km: "", shape: shapeOf(sql) });
    setOpen(true);
  };
  const put = (next: string, caret: number) => {
    onSql(next);
    setOpen(false);
    requestAnimationFrame(() => { const a = area(); a?.focus(); a?.setSelectionRange(caret, caret); });
  };
  const far = draft.km.trim() ? Number(draft.km) : 0;
  const ready = draft.items.length > 0 && Number.isFinite(far) && far >= 0 && Boolean(draft.shape.trim());
  const text = ready ? aoiSql(draft.shape.trim(), draft.items, draft.km) : "";
  const joined = ready ? addToWhere(sql, draft.shape.trim(), draft.items, draft.km) : null;
  return (
    <>
      <Popover open={open} onOpenChange={(v) => (v ? begin() : setOpen(false))}>
        <PopoverTrigger asChild>
          <Button type="button" variant="outline" size="xs" className="aoiInsert" title="AOI（関心地域・地図で描いた形）に重なる記録に絞り込む条件 IN_AOI を SQL に挿入"><MapPinnedIcon />AOI を選択</Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="aoiList flex max-h-[34rem] w-[26rem] flex-col gap-1.5 p-2">
          {draft.items.length ? <div className="flex flex-wrap gap-1"><Chips items={draft.items} set={(items) => patch({ items })} edit={(k) => { setOpen(false); setMap({ at: k }); }} /></div> : null}
          <AoiList items={draft.items} set={(items) => patch({ items })} draw={() => { setOpen(false); setMap({ at: null }); }} />
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t pt-1.5">
            <KmField km={draft.km} set={(km) => patch({ km })} />
            <InlineField label="位置の列" title="形状の列（SHAPE）か、「経度の列, 緯度の列」"><Input className="h-7 w-32 font-mono text-xs" value={draft.shape} aria-label="位置の列" onChange={(e) => patch({ shape: e.target.value })} /></InlineField>
          </div>
          <div className="flex flex-wrap justify-end gap-1.5">
            {at.call ? <Button type="button" size="xs" disabled={!ready} onClick={() => put(sql.slice(0, at.call!.start) + text + sql.slice(at.call!.end), at.call!.start + text.length)}>記述済みの IN_AOI を変更</Button> : null}
            <Button type="button" size="xs" variant="outline" disabled={!ready} onClick={() => { const r = insertAt(sql, at.start, at.end, text); put(r.sql, r.caret); }}>カーソルの位置に挿入</Button>
            {!at.call && sql.trim() ? (
              <Button type="button" size="xs" disabled={joined === null} title={ready && joined === null ? "SELECT が 1 つの SQL のみ（UNION などはカーソルの位置に挿入）" : undefined}
                onClick={() => put(joined!, joined!.indexOf(text) + text.length)}>条件（WHERE）に追加</Button>
            ) : null}
          </div>
        </PopoverContent>
      </Popover>
      {map ? <MapFor items={draft.items} at={map.at} close={() => { setMap(null); setOpen(true); }} done={(items) => { patch({ items }); setMap(null); setOpen(true); }} /> : null}
    </>
  );
}
