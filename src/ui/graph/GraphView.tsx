// ネットワーク図の画面: 上に読み方と探す・保存、左に種類とまとめ方、まん中に図（graph.js の canvas）、右に選んだ点。
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDownIcon, DownloadIcon, Maximize2Icon, SearchIcon, Trash2Icon } from "lucide-react";
import { GROUPS, KINDS as KINDS_, KIND_ORDER, TABLES } from "@/core/schema.js";
import { S as S_, graphUsed, loadDetails, rowText, srcsOf } from "@/core/data.js";
import { fieldName } from "@/core/esri.js";
import { plain } from "@/core/util.js";
import { edgeText, expandView, hideNode, mountGraph, releaseFixed, resize, select, underlying, viewEdge, viewNeighbors } from "@/graph/graph.js";
import { kindColor, openIconDialog } from "@/icons/picker";
import { csvText } from "@/sql/csv";
import { fileStamp, saveCsv } from "@/export/save";
import * as ui from "../ui.js";
import * as G from "./state";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Separator } from "@/components/ui/separator";
import { Bar, Check, Key, Note, Notice, Section } from "@/components/app";
import { KindIcon } from "@/components/icon";
import { cn } from "@/lib/utils";
import { Spinner } from "@/components/ui/spinner";

/* eslint-disable @typescript-eslint/no-explicit-any -- S は型のない JS（core/data.js） */
type Any = any;
const S: Any = S_;
const KINDS: Any = KINDS_;

const fmt = (n: number) => Number(n).toLocaleString("ja-JP");

// ---- 上: 読み方・探す・保存 ---------------------------------------------------------------------------

function Hits() {
  const s = G.search.value;
  if (!s.open) return null;
  const hits = s.hits as Any[] | null;
  let last = "";
  return (
    <div id="hits" role="listbox" className="absolute top-[calc(100%+4px)] left-0 z-20 max-h-[60vh] w-[460px] overflow-auto rounded-md border bg-popover py-1 text-popover-foreground shadow-md">
      {hits === null ? <div className="px-3 py-1.5 text-sm text-muted-foreground">検索中…</div>
        : !hits.length ? <div className="px-3 py-1.5 text-sm text-muted-foreground">該当なし</div>
          : hits.map((n, i) => {
            const head = n.kind !== last ? (last = n.kind, (
              <h4 key={`h${n.kind}`} className="mx-3 mt-1.5 mb-0.5 flex items-center gap-1.5 text-[11px] font-semibold text-muted-foreground"><KindIcon kind={n.kind} />{KINDS[n.kind].label}</h4>
            )) : null;
            return [head, (
              <button key={n.id} type="button" role="option" aria-selected={i === s.cur}
                className={cn("flex w-full items-baseline gap-2 px-3 py-1 text-left text-sm hover:bg-accent", i === s.cur && "cur bg-accent")}
                onMouseDown={(e) => e.preventDefault()} onClick={() => void ui.pickHit(n)}>
                <span>{n.label || n.key}</span>
                <small className="overflow-hidden text-ellipsis whitespace-nowrap text-xs text-muted-foreground">{n.sub || ""}</small>
              </button>
            )];
          })}
    </div>
  );
}

function SearchBox() {
  const ready = G.configReady.value;
  const s = G.search.value;
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) ui.closeHits(); };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, []);
  return (
    <span className="searchBox relative" ref={box}>
      <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input id="search" type="search" className="w-[340px] pl-8 max-[1100px]:w-[240px]" autoComplete="off" disabled={!ready}
        placeholder="地域・組織・建物・対象物・依頼・イベント・画像 ID などで検索" value={s.text}
        onChange={(e) => ui.searchFor(e.target.value)}
        onFocus={() => { if (s.text.trim() && (s.hits?.length ?? 0)) G.search.value = { ...s, open: true }; }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); ui.moveHit(e.key === "ArrowDown" ? 1 : -1); }
          else if (e.key === "Enter") { e.preventDefault(); const n = (s.hits as Any[] | null)?.[Math.max(0, s.cur)]; if (n) void ui.pickHit(n); }
          else if (e.key === "Escape") ui.closeHits();
        }} />
      <Hits />
    </span>
  );
}

function Choice({ id, label, title, options }: { id: "steps" | "period" | "cap"; label: string; title: string; options: [string, string][] }) {
  return (
    <label className="inline-flex items-center gap-1.5 text-sm" title={title}>
      {label}
      <NativeSelect id={id} value={G[id].value} onChange={(e) => ui.setChoice(id, e.target.value)}>
        {options.map(([v, t]) => <NativeSelectOption key={v} value={v}>{t}</NativeSelectOption>)}
      </NativeSelect>
    </label>
  );
}

function Toolbar() {
  const mode = G.mode.value;
  const ready = G.configReady.value;
  return (
    <div id="toolbar" className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 border-b bg-background px-4 py-1.5">
      <ToggleGroup type="single" variant="outline" size="sm" value={mode} aria-label="取得の方法" onValueChange={(v) => { if (v) ui.setMode(v); }}>
        <ToggleGroupItem id="modeStart" value="start" title="名前・ID で検索した点を起点に、つながりを取得" className="px-3">起点から</ToggleGroupItem>
        <ToggleGroupItem id="modeAll" value="all" title="期間内の記録と基礎情報をまとめて取得" className="px-3">すべて</ToggleGroupItem>
      </ToggleGroup>
      {/* どちらの読み方の欄も置いておき、使わないほうを隠す（読み込み直しても #search がある） */}
      <span className={cn("contents", mode !== "start" && "hidden")}>
        <SearchBox />
        <Choice id="steps" label="段数" title="起点からたどる段数。2 段目からは、分類・カテゴリーなど多くの点につながる点は展開対象外" options={[["1", "1"], ["2", "2"], ["3", "3"]]} />
      </span>
      <span className={cn("contents", mode === "start" && "hidden")}>
        <Choice id="period" label="期間" title="観測記録・撮像依頼・通報など日時のある記録の期間（基礎情報はすべて取得）"
          options={[["7", "直近 7 日"], ["30", "直近 30 日"], ["90", "直近 90 日"], ["365", "直近 1 年"], ["0", "すべて"]]} />
        <Button id="btnLoadAll" size="sm" disabled={!ready} onClick={() => void ui.loadAllNow()}>取得</Button>
      </span>
      <Choice id="cap" label="表ごとの上限" title="1 つの表から取得する件数の上限（日時のある表は新しい順）" options={[["1000", "1,000 件"], ["5000", "5,000 件"], ["20000", "20,000 件"]]} />
      <span className="flex-1" />
      <Check id="byKind" checked={G.byKind.value} onChange={ui.setByKind} title="表ごとに 1 点に集約し、表どうしのつながりを件数付きで表示">種類ごとに集約</Check>
      <Button id="btnFit" variant="outline" size="sm" title="図の全体を表示（F）" onClick={() => ui.fitAll()}><Maximize2Icon />全体を表示</Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button id="saveMenu" variant="outline" size="sm" title="図を PNG・PowerPoint で、点と線を CSV で保存"><DownloadIcon />保存<ChevronDownIcon className="opacity-60" /></Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="menuList">
          <DropdownMenuItem id="btnPng" onSelect={() => void ui.saveGraph("png")}>PNG で保存</DropdownMenuItem>
          <DropdownMenuItem id="btnPptx" title="点・線・名前を図形で保存（PowerPoint で移動可能）" onSelect={() => void ui.saveGraph("pptx")}>PowerPoint で保存</DropdownMenuItem>
          <DropdownMenuItem id="btnNodesCsv" onSelect={() => void ui.saveGraph("nodes")}>点の一覧を CSV で保存</DropdownMenuItem>
          <DropdownMenuItem id="btnEdgesCsv" onSelect={() => void ui.saveGraph("edges")}>線の一覧を CSV で保存</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Button id="btnClear" variant="outline" size="sm" title="図を消去（取得したデータは残る）" onClick={() => ui.clearGraph()}><Trash2Icon />消去</Button>
    </div>
  );
}

// ---- 左: 種類とまとめ方 --------------------------------------------------------------------------------

function Legend() {
  void G.graphTick.value;
  const [find, setFind] = useState("");
  const inView = new Map<string, number>();
  const add = (m: Map<string, number>, k: string, n: number) => m.set(k, (m.get(k) || 0) + n);
  if (S.view) for (const v of S.view.nodes as Any[]) {
    add(inView, v.kind, v.kindNode || v.group ? v.count : 1);
    if (v.merged && v.merged.length) add(inView, "obs", v.merged.length);
  }
  const known = new Map<string, number>();
  for (const n of S.nodes.values() as Iterable<Any>) if (S.shown.has(n.id)) add(known, n.kind, 1);
  const q = plain(find);
  const hits = q && S.view ? (S.view.nodes as Any[]).filter((v) => plain(`${v.label} ${v.sub || ""}`).includes(q)).slice(0, 30) : [];
  const o = S.opts as Any;
  return (
    <nav id="legend" className="min-h-0 overflow-auto border-r bg-background pb-6">
      <Section label="種類" title={<>種類<span className="ml-1.5 font-normal">クリックで表示・非表示</span></>} className="border-b-0 px-0 pb-1" headClassName="px-3"
        actions={<Button id="btnIcons" variant="outline" size="xs" title="種類ごとに形・色・図柄を変更" onClick={() => void openIconDialog()}>アイコン…</Button>}>
        {GROUPS.map((g: Any) => {
          const kinds = KIND_ORDER.filter((k: string) => KINDS[k].group === g.id);
          const same = new Set(kinds.map(kindColor)).size === 1;
          return (
            <div key={g.id}>
              <div className="grpHead mx-3 mt-2 mb-0.5 flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
                {same ? <span className="size-2.5 rounded-sm" style={{ background: kindColor(kinds[0]) }} /> : null}{g.label}
              </div>
              {kinds.map((k: string) => {
                const off = S.hiddenKinds.has(k);
                const n = inView.get(k) || 0, all = known.get(k) || 0;
                return (
                  <div key={k} role="checkbox" aria-checked={!off} tabIndex={0} title={off ? "非表示（クリックで表示）" : "表示中（クリックで非表示）"}
                    className={cn("kindRow flex cursor-pointer items-center gap-1.5 px-3 py-px text-[13px] hover:bg-muted", off && "off text-muted-foreground [&_svg]:opacity-35")}
                    onClick={() => void ui.toggleKind(k)} onKeyDown={(e) => { if (e.key === " " || e.key === "Enter") { e.preventDefault(); void ui.toggleKind(k); } }}>
                    <KindIcon kind={k} /><span>{KINDS[k].label}</span>
                    <span className="cnt ml-auto text-xs text-muted-foreground tabular-nums">{off ? (all ? `非表示（${fmt(all)}）` : "非表示") : n || all ? fmt(n) : ""}</span>
                  </div>
                );
              })}
            </div>
          );
        })}
      </Section>
      <Separator className="my-2" />
      <Section title="集約" className="border-b-0 py-1">
        <div className="flex flex-col gap-1 text-[13px]">
          <Check checked={o.mergeObs} onChange={(v) => ui.setOpt("mergeObs", v)} title="同じ対象物の観測記録を、対象物の 1 点に集約（記録の線は対象物につなぐ）">観測記録を対象物に集約</Check>
          <span className="inline-flex flex-wrap items-center gap-1" title="1 つの点のみにつながる同じ種類の点がこの数以上あれば、「観測記録 ×120」のように 1 点に集約（ダブルクリックで解除）">
            <Check checked={o.groupLeaves} onChange={(v) => ui.setOpt("groupLeaves", v)}>端の点を</Check>
            <Input type="number" min={2} max={500} className="h-7 w-16 px-1.5" defaultValue={String(o.groupMin)} key={o.groupMin}
              onBlur={(e) => ui.setOpt("groupMin", Math.max(2, Math.min(500, Number(e.target.value) || 12)))}
              onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} />件から集約
          </span>
          <Check checked={o.isolated} onChange={(v) => ui.setOpt("isolated", v)} title="線が 1 本もない点も表示">つながりのない点も表示</Check>
          <Check checked={o.edgeLabels} onChange={(v) => ui.setOpt("edgeLabels", v)} title="拡大時、すべての線に関係の名前を表示（選択した点の線は常に表示）">線の名前を表示</Check>
        </div>
      </Section>
      <Section title="図の中を検索" className="border-b-0 py-1">
        <Input type="search" placeholder="名前で図の中を検索" value={find} onChange={(e) => setFind(e.target.value)} />
        {q ? (
          <div className="found mt-1 -mx-3">
            {!hits.length ? <Note className="px-3 py-0.5">図の中になし。上の検索で表から検索</Note> : hits.map((v) => (
              <button key={v.id} type="button" title={v.sub || ""} onClick={() => select(v.id, true)}
                className="block w-full overflow-hidden text-ellipsis whitespace-nowrap px-3 py-0.5 text-left text-[13px] hover:bg-accent">
                {v.label}<span className="text-xs text-muted-foreground">（{KINDS[v.kind].label}）</span>
              </button>
            ))}
          </div>
        ) : null}
      </Section>
      {S.notes.length ? (
        <Section title="お知らせ" className="border-b-0 py-1" actions={<Button variant="ghost" size="xs" onClick={() => ui.clearNotes()}>消去</Button>}>
          <div className="notes text-xs">
            {(S.notes as Any[]).slice(-30).map((n, i) => (
              <div key={i} className={cn("border-b border-dashed py-0.5", n.level === "warn" && "warn text-warning", n.level === "bad" && "bad text-destructive")}>{n.msg}</div>
            ))}
          </div>
        </Section>
      ) : null}
    </nav>
  );
}

// ---- 右: 選んだ点 ------------------------------------------------------------------------------------

function Chip({ kind, text }: { kind: string; text?: string | null }) {
  return <span className="chip inline-flex items-center gap-1.5 text-xs text-muted-foreground"><KindIcon kind={kind} />{text ?? KINDS[kind].label}</span>;
}

function NodeLink({ id, extra }: { id: string; extra?: string }) {
  const n: Any = S.nodes.get(id) || (S.view && S.view.byId.get(id));
  return (
    <button type="button" className="link text-left text-primary underline-offset-2 hover:underline" title={n && n.sub ? n.sub : ""} onClick={() => ui.goTo(id)}>
      {n ? n.label || n.key : id}{extra ? <span className="text-xs text-muted-foreground"> {extra}</span> : null}
    </button>
  );
}

function H3({ children, csv }: { children: ReactNode; csv?: () => void }) {
  return (
    <h3 className="mt-3.5 mb-1 flex items-center gap-2 text-xs font-semibold text-muted-foreground">
      {children}
      {csv ? <Button variant="outline" size="xs" className="csv" title="この表を CSV で保存" onClick={csv}>CSV</Button> : null}
    </h3>
  );
}

function csvSave(name: string, head: string[], rows: () => unknown[][]) {
  return () => {
    const list = rows();
    saveCsv(`${name}_${fileStamp()}.csv`, csvText(head, list), { what: "web-graph", used: graphUsed(), count: list.length });
  };
}

function Lk({ children }: { children: ReactNode }) {
  return <div className="lk flex items-baseline gap-1.5 py-px text-[13px]">{children}</div>;
}
function Rel({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={cn("rel text-xs whitespace-nowrap text-muted-foreground", className)}>{children}</span>;
}

function LinksList({ nodes }: { nodes: Any[] }) {
  const groups = ui.linksOf(nodes) as [string, [string, string][]][];
  if (!groups.length) return <Note>取得した範囲では、他のつながりなし</Note>;
  return (
    <div className="links text-[13px]">
      {groups.map(([k, items]) => (
        <Collapsible key={k} defaultOpen={items.length <= 8}>
          <CollapsibleTrigger className="group flex w-full items-center gap-1 py-0.5 text-left text-[13px]">
            <ChevronDownIcon className="size-3.5 text-muted-foreground transition-transform group-data-[state=closed]:-rotate-90" />
            <Chip kind={k} /><span className="cnt text-muted-foreground">{fmt(items.length)}</span>
            {S.hiddenKinds.has(k) ? <span className="text-xs text-muted-foreground">（非表示の種類）</span> : null}
          </CollapsibleTrigger>
          <CollapsibleContent className="pl-5">
            {items.slice(0, 300).map(([id, rel]) => <Lk key={id}><NodeLink id={id} /><Rel>{rel}</Rel></Lk>)}
            {items.length > 300 ? <Note>他 {fmt(items.length - 300)} 件</Note> : null}
          </CollapsibleContent>
        </Collapsible>
      ))}
    </div>
  );
}

function AttrTable({ rows }: { rows: Any[] }) {
  const list = ui.attrRows(rows) as [string, string, string, string][];
  const many = new Set(list.map((r) => r[0])).size > 1 || rows.length > 1;
  let last: string | null = null;
  return (
    <table className="attrs w-full border-collapse text-xs">
      <tbody>
        {list.flatMap(([table, label, name, v], i) => {
          const out: ReactNode[] = [];
          if (many && table !== last) out.push(<tr key={`t${i}`} className="tbl"><th colSpan={2} className="pt-2 text-left font-semibold">{table}</th></tr>);
          last = table;
          out.push(<tr key={i}><th title={name} className="w-px py-0.5 pr-2 text-left align-top font-normal whitespace-nowrap text-muted-foreground">{label}</th><td className="py-0.5 break-all">{v}</td></tr>);
          return out;
        })}
      </tbody>
    </table>
  );
}

/** 「観測記録を読む」など、点の記録の表（押したら読む）。 */
function DetailTables({ n, label }: { n: Any; label: string }) {
  const [res, setRes] = useState<Any[] | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setRes(null); setBusy(false); }, [n]);
  const details = TABLES.filter((s: Any) => s.detailOf && s.detailOf.kind === n.kind && srcsOf(s).length);
  if (!details.length || n.key.startsWith("oid:")) return null;
  return (
    <>
      <H3>記録</H3>
      <Button variant="outline" size="xs" disabled={busy} onClick={async () => { setBusy(true); setRes(await loadDetails(n)); }}>
        {details.map((s: Any) => s.detailOf.title).join("・")}を取得
      </Button>
      {(res ?? []).map(({ spec, src, rows, more }: Any, i: number) => {
        const roles = spec.detailOf.show.filter((r: string) => fieldName(src, r));
        const heads = roles.map((r: string) => { const f = src.byLower.get(fieldName(src, r).toLowerCase()); return (f && f.alias) || r; });
        return (
          <div key={i}>
            <H3 csv={rows.length ? csvSave(`${spec.detailOf.title}_${label.slice(0, 30)}`, heads, () => rows.map((a: Any) => roles.map((r: string) => rowText(src, a, r)))) : undefined}>
              {spec.detailOf.title}（{fmt(rows.length)}{more ? "+" : ""}）
            </H3>
            {!rows.length ? <Note>なし</Note> : (
              <table className="detail my-1 w-full border-collapse text-xs">
                <thead><tr>{heads.map((h: string) => <th key={h} className="border-b px-1 py-0.5 text-left font-semibold whitespace-nowrap text-muted-foreground">{h}</th>)}</tr></thead>
                <tbody>{rows.map((a: Any, j: number) => <tr key={j}>{roles.map((r: string) => <td key={r} className="border-b px-1 py-0.5 align-top break-all">{rowText(src, a, r)}</td>)}</tr>)}</tbody>
              </table>
            )}
          </div>
        );
      })}
    </>
  );
}

function Overview() {
  return (
    <>
      <h2 className="mt-1 mb-0.5 text-[17px] font-semibold">使い方</h2>
      <ul className="keys my-1.5 list-disc space-y-0.5 pl-4.5 text-xs text-muted-foreground">
        <li>クリックで、点の属性とつながりを表示</li>
        <li>ダブルクリック（<Key>Enter</Key>）で、その点のつながりを展開。集約した点は解除</li>
        <li><Key>Shift</Key>＋クリックで、選択した点からの経路を表示</li>
        <li>ドラッグで点を固定・図を移動。ホイールで拡大・縮小</li>
        <li><Key>Delete</Key>で選択した点を非表示。<Key>F</Key>で全体を表示</li>
      </ul>
      <H3>色と形</H3>
      <Note>色はまとまり（左の見出し）、形は種類。白抜きは ID のみの点（他の表から参照され、行は未取得）、破線は表にない ID。二重の線は集約した点</Note>
      <H3>線</H3>
      <Note>ID の列と紐付けの表のみで結ぶ（位置の重なりでは結ばない）。太い線は、同じ 2 点の間に複数件あるもの（出力履歴の日ごとなど）</Note>
    </>
  );
}

function PathDetail() {
  const ids: string[] = S.path;
  return (
    <>
      <h2 className="mt-1 mb-0.5 text-[17px] font-semibold">経路（{ids.length - 1} 本の線）</h2>
      <Note>図に表示中の点で、線の数が最も少ない経路</Note>
      <div className="links mt-2 text-[13px]">
        {ids.map((id, i) => {
          const v: Any = S.view.byId.get(id);
          const e: Any = i < ids.length - 1 ? viewEdge(id, ids[i + 1]) : null;
          return (
            <div key={id}>
              <Lk><Chip kind={v.kind} text="" /><button type="button" className="link text-primary hover:underline" onClick={() => select(id, true)}>{v.label}</button></Lk>
              {i < ids.length - 1 ? <Lk><Rel className="pl-4.5">↓ {e ? edgeText(e) : ""}</Rel></Lk> : null}
            </div>
          );
        })}
      </div>
      <Bar className="mt-2.5"><Button variant="outline" size="sm" onClick={() => { S.path = null; S.dirty = true; ui.renderDetail(); }}>経路を消去</Button></Bar>
    </>
  );
}

function NodeDetail({ v }: { v: Any }) {
  const head = (
    <>
      <Chip kind={v.kind} text={v.kindNode ? "種類" : null} />
      <h2 className="mt-1 mb-0.5 text-[17px] font-semibold break-all">{v.label}</h2>
      {v.sub ? <div className="sub text-xs text-muted-foreground">{v.sub}</div> : null}
    </>
  );
  if (v.kindNode) {
    const rows = (viewNeighbors(v.id) as string[]).map((id) => [id, viewEdge(v.id, id)] as [string, Any]).sort((a, b) => b[1].n - a[1].n);
    return (
      <>
        {head}
        <Note className="mt-1">表ごとに集約した図。線の太さと名前は、表どうしのつながりの件数</Note>
        <H3>つながる種類</H3>
        <div className="links">{rows.map(([id, e]) => <Lk key={id}><Chip kind={S.view.byId.get(id).kind} /><Rel>{fmt(e.n)} 本（{edgeText(e)}）</Rel></Lk>)}</div>
        <Bar className="mt-2.5"><Button variant="outline" size="sm" onClick={() => hideNode(v.id)}>この種類を非表示</Button></Bar>
      </>
    );
  }
  if (v.group) {
    const parent: Any = S.view.byId.get(v.group.parent);
    const list = (v.group.ids as string[]).map((id) => S.nodes.get(id) as Any).sort((a, b) => (a.label || "").localeCompare(b.label || "", "ja"));
    return (
      <>
        {head}
        <Note className="mt-1">「{parent ? parent.label : ""}」のみにつながる{KINDS[v.kind].label}を集約した点</Note>
        <Bar className="mt-2.5">
          <Button size="sm" onClick={() => void expandView(v)}>集約を解除</Button>
          <Button variant="outline" size="sm" onClick={() => hideNode(v.id)}>非表示</Button>
        </Bar>
        <H3>内訳（{fmt(list.length)}）</H3>
        <div className="links">{list.slice(0, 300).map((n) => <Lk key={n.id}><NodeLink id={n.id} /><Rel>{n.sub}</Rel></Lk>)}</div>
      </>
    );
  }
  const n = v.node;
  const p: Any = S.pos.get(v.id);
  const flags: string[] = [];
  if (S.starts.has(v.id)) flags.push("起点");
  if (n.stub) flags.push(n.missing ? "表にない ID" : "ID のみ（未取得）");
  if (p && p.fx !== null) flags.push("固定");
  const more = [...new Set((underlying(v) as Any[]).flatMap((x) => x.more))];
  const recs = v.merged && v.merged.length ? (v.merged as string[]).map((id) => S.nodes.get(id) as Any).sort((a, b) => (b.sub || "").localeCompare(a.sub || "")) : null;
  return (
    <>
      {head}
      {flags.length ? <div className="sub text-xs text-muted-foreground">{flags.join("・")}</div> : null}
      <Bar className="mt-2.5">
        <Button size="sm" title="ダブルクリック・Enter でも" onClick={() => { for (const x of underlying(v) as Any[]) x.queried = false; void expandView(v); }}>
          {n.queried ? "再展開" : "つながりを展開"}
        </Button>
        <Button variant="outline" size="sm" title="Delete でも" onClick={() => hideNode(v.id)}>非表示</Button>
        {p && p.fx !== null ? <Button variant="outline" size="sm" onClick={() => { releaseFixed(p); ui.renderDetail(); }}>固定を解除</Button> : null}
      </Bar>
      {more.length ? <Notice tone="warn" className="mt-2">{more.join("。")}</Notice> : null}
      {recs ? (
        <Collapsible className="links mt-2 text-[13px]">
          <CollapsibleTrigger className="group flex items-center gap-1 text-left">
            <ChevronDownIcon className="size-3.5 text-muted-foreground transition-transform group-data-[state=closed]:-rotate-90" />観測記録 {fmt(recs.length)} 件を集約して表示中
          </CollapsibleTrigger>
          <CollapsibleContent className="pl-5">
            {recs.slice(0, 200).map((r) => <Lk key={r.id}><span>{r.sub || r.label}</span></Lk>)}
            <Button variant="outline" size="xs" className="mt-1" onClick={() => ui.setOpt("mergeObs", false)}>記録を分けて表示</Button>
          </CollapsibleContent>
        </Collapsible>
      ) : null}
      <H3>つながり</H3>
      <LinksList nodes={underlying(v) as Any[]} />
      {n.rows.length ? (
        <>
          <H3 csv={csvSave(`属性_${(v.label || "").slice(0, 30)}`, ["表", "項目", "列名", "値"], () => ui.attrRows(n.rows.slice(0, 3)))}>属性</H3>
          <AttrTable rows={n.rows.slice(0, 3)} />
        </>
      ) : null}
      <DetailTables n={n} label={v.label || ""} />
    </>
  );
}

function Detail() {
  void G.graphTick.value;
  let body: ReactNode = null;
  if (S.cfg) {
    const v: Any = S.sel && S.view && S.view.byId.get(S.sel);
    body = S.path ? <PathDetail /> : v ? <NodeDetail v={v} /> : <Overview />;
  }
  return <aside id="detail" className="min-h-0 overflow-auto border-l bg-background px-3.5 pt-2.5 pb-6">{body}</aside>;
}

// ---- まん中: 図 -------------------------------------------------------------------------------------

function Welcome() {
  void G.graphTick.value;
  const note = G.welcomeNote.value;
  if (S.cfg) return null;
  const last = ui.lastConfig();
  return (
    <div id="welcome" className="absolute inset-0 overflow-auto bg-page px-10 py-8">
      <div className="max-w-[760px]">
        {note ? (
          <>
            <h2 className="mb-1.5 text-xl font-semibold">{note.title}</h2>
            {note.help ? <p className="help my-1 mb-3 text-muted-foreground">{note.help}</p> : null}
          </>
        ) : (
          <>
            <h2 className="mb-1.5 text-xl font-semibold">管理データのつながりを図で表示</h2>
            <p className="help my-1 mb-3 text-muted-foreground">観測記録・対象物・分類・個体・共有の地域・建物・撮像依頼・画像・イベント・参考情報・組織・通報などの行を点、ID の列と紐付けの表を線にして描画。表は読み取りのみ（書き込みなし）</p>
            <ol className="steps list-decimal space-y-1 pl-5">
              <li>上の「設定ファイルを開く…」で、プラグインの設定ファイル（config.json）を選択。ここへのドロップも可能</li>
              <li>サインインの窓が出たら、ポータル（サーバー）のアカウントでサインイン</li>
              <li>「起点から」は、地域・組織・建物・対象物・依頼などを名前で検索し、そこからつながりを取得。「すべて」は、期間内の記録と基礎情報をまとめて取得</li>
              <li>点をダブルクリックで、その点のつながりを展開</li>
            </ol>
            <div className="drop my-4 rounded-lg border-2 border-dashed p-7 text-center text-muted-foreground [.dragging_&]:border-primary [.dragging_&]:text-primary">設定ファイル（.json・.jsonc）をここにドロップ</div>
            {last && last.config ? (
              <p className="flex flex-wrap items-center gap-2">
                <Button variant="outline" onClick={() => void ui.openConfigText(JSON.stringify(last.config), last.name, false)}>前回の設定ファイル（{last.name}、{new Date(last.at).toLocaleString("ja-JP", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })}）で開く</Button>
                <span className="text-xs text-muted-foreground">サインインは控えないため、必要なら再度サインイン</span>
              </p>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}

function Info() {
  void G.graphTick.value;
  const V: Any = S.view;
  if (!S.cfg || !V) return <div id="info" />;
  const total = (V.nodes as Any[]).reduce((s, v) => s + (v.kindNode || v.group ? v.count : 1 + (v.merged ? v.merged.length : 0)), 0);
  return (
    <div id="info" className="absolute bottom-2 left-2.5 rounded-md bg-surface/85 px-2 py-0.5 text-xs text-muted-foreground tabular-nums">
      点 {fmt(V.nodes.length)}（データ {fmt(total)} 件）・線 {fmt(V.edges.length)}　取得した点 {fmt(S.nodes.size)}
    </div>
  );
}

function Progress() {
  const msg = G.progressText.value;
  // 読んでいないときも置いておき、hidden で隠す（読み終わりを待つテストがこれを見る）
  return (
    <div id="progress" role="status" className={cn("absolute top-2.5 left-1/2 z-[5] flex -translate-x-1/2 items-center gap-2 rounded-full border bg-popover px-3.5 py-1 text-[13px] shadow-sm", !msg && "hidden")}>
      <Spinner className="size-3.5 text-primary" />{msg}
    </div>
  );
}

function Canvas() {
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    mountGraph(box.current!);
    const ro = new ResizeObserver(() => resize());
    ro.observe(box.current!);
    return () => ro.disconnect();
  }, []);
  return (
    <main id="main" ref={box} className="relative min-h-0 min-w-0 overflow-hidden bg-surface">
      <Info />
      <Progress />
      <Welcome />
    </main>
  );
}

export function GraphView({ hidden }: { hidden: boolean }) {
  return (
    <div className={cn("flex min-h-0 flex-1 flex-col", hidden && "hidden")}>
      <Toolbar />
      <div id="graphView" className="grid min-h-0 flex-1 grid-cols-[250px_minmax(0,1fr)_340px] max-[1100px]:grid-cols-[210px_minmax(0,1fr)_290px]">
        <Legend />
        <Canvas />
        <Detail />
      </div>
    </div>
  );
}
