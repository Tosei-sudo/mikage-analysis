// タブ「空間 ETL」: 左に部品の棚、中央に組み立て図（React Flow）、右に選んだ部品の設定、下に試し実行の結果。
// 上の欄: 組み立ての名前・新規・開く・保存・実行時の値・試し実行・Web ツールとして公開。
// 試し実行は MIKAGE の窓口（mikage/etl/try）で、MIKAGE が設定ファイルの ArcGIS Pro の Python で動かす（各ソース 500 行・書き込みなし）。
import { memo, useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import {
  Background, Controls, Handle, Position, ReactFlow, ReactFlowProvider, useReactFlow, type Connection, type Edge, type EdgeChange, type Node,
  type NodeChange, type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { CirclePlayIcon, FilePlusIcon, FolderOpenIcon, SaveIcon, SlidersHorizontalIcon, SquareIcon, UploadCloudIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Note, Notice } from "@/components/app";
import { cn } from "@/lib/utils";
import { status } from "../core/esri.js";
import {
  GROUPS, GROUP_COLOR, KINDS, PORT_WORD, SHELF, connectProblem, groupOf, nodeKindText, nodeLabel, nodeSummary, type EtlNode, type Shelf,
} from "./model";
import * as st from "./state";
import { Settings } from "./NodeSettings";
import { Results } from "./Results";
import { ParamsDialog, paramsOpen } from "./ParamsDialog";
import { PublishDialog, publishOpen } from "./PublishDialog";

const DRAG = "application/x-mikage-etl";
const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;

let started = false;
/** はじめてタブを出したとき: MIKAGE の接続・フォルダを聞く。 */
export function etlShown(): void {
  if (started) return;
  started = true;
  void st.loadPlaces();
}

export function EtlView() {
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" id="etlRoot">
      <TopBar />
      <div className="flex min-h-0 flex-1">
        <ShelfPane />
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <ReactFlowProvider><Canvas /></ReactFlowProvider>
          <Results />
        </div>
        <aside className="w-80 shrink-0 overflow-auto border-l bg-background" aria-label="設定">
          <Settings />
        </aside>
      </div>
      <ParamsDialog />
      <PublishDialog />
    </div>
  );
}

// ---- 上の欄 ---------------------------------------------------------------------------------------------

function TopBar() {
  const p = st.pipeline.value;
  const places = st.places.value;
  const run = st.running.value;
  const errors = st.errors.value;
  const passed = st.tryPassed.value;
  const last = st.lastTry.value;
  const file = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(p.name);
  useEffect(() => setName(p.name), [p.name]);
  const ready = Boolean(places?.ready);
  const tryWhy = !places ? (st.placesError.value || "MIKAGE に問い合わせ中") : !ready ? places.why || "ArcGIS Pro の Python が使えない" : errors.length ? `直すところがある（${errors.length} 件）` : "";
  const publishWhy = !passed ? (last && !last.answer.ok ? "試し実行が失敗した（直して試し直す）" : last ? "組み立てを直したので試し実行し直す" : "まず試し実行（通った組み立てだけ公開できる）") : "";
  const doTry = async () => {
    try {
      const r = await st.runTry();
      status(r.answer.ok ? `試し実行: 成功（${r.answer.seconds ?? "?"} 秒・書き込みなし）` : `試し実行: ${r.answer.messages?.[0] ?? "失敗"}`, r.answer.ok ? "ok" : "bad");
    } catch (e) {
      const problems = (e as { problems?: { message: string }[] }).problems;
      if (problems?.length) st.problems.value = problems as typeof st.problems.value;
      status(`試し実行: ${(e as Error).message}`, "bad");
    }
  };
  const openFile = async (f: File | undefined) => {
    if (!f) return;
    if (st.dirty.peek() && !confirm("保存していない変更がある。捨てて開く？")) return;
    try {
      st.open(await f.text());
      status(`組み立てを開いた: ${f.name}`);
    } catch (e) {
      status(`開けない: ${(e as Error).message}`, "bad");
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2" role="toolbar" aria-label="空間 ETL">
      <h2 className="mr-1 text-sm font-semibold whitespace-nowrap">空間 ETL の組み立て</h2>
      <Input aria-label="組み立ての名前" className="h-8 w-72" value={name} onChange={(e) => setName(e.target.value)}
        onBlur={() => { if (name.trim() && name !== p.name) st.rename(name.trim()); }} onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} />
      <Button variant="outline" size="sm" title="新しい組み立て" onClick={() => { if (!st.dirty.peek() || confirm("保存していない変更がある。捨てて新しくする？")) st.reset(); }}><FilePlusIcon />新規</Button>
      <Button variant="outline" size="sm" onClick={() => file.current?.click()}><FolderOpenIcon />開く…</Button>
      <input ref={file} type="file" accept=".json,application/json" className="hidden" aria-label="組み立てのファイル" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; void openFile(f); }} />
      <Button variant="outline" size="sm" onClick={() => st.save()} title="組み立てを JSON のファイルに保存（ブラウザには残さない）"><SaveIcon />保存</Button>
      <span className="text-xs text-muted-foreground" aria-label="保存の様子">{st.dirty.value ? "未保存" : st.savedAt.value ? `保存済み ${hhmm(st.savedAt.value)}` : ""}</span>
      <span className="flex-1" />
      <Button variant="outline" size="sm" onClick={() => { paramsOpen.value = true; }} title="Web ツールの入力になる値（期間・距離など）。{名前} で設定に差し込む">
        <SlidersHorizontalIcon />実行時の値<Badge variant="secondary" className="ml-0.5 h-4 px-1.5 text-[10px]">{p.params.length}</Badge>
      </Button>
      {run ? (
        <Button variant="outline" size="sm" onClick={() => st.stopRunning()}><SquareIcon />取り消す<Spinner /></Button>
      ) : (
        <Button variant="outline" size="sm" disabled={Boolean(tryWhy)} title={tryWhy || `ArcGIS Pro の Python で試しに動かす（各ソース ${places?.tryLimit ?? 500} 行まで・書き込みなし）`}
          onClick={() => void doTry()}><CirclePlayIcon />試し実行</Button>
      )}
      <Button size="sm" disabled={Boolean(publishWhy) || Boolean(run)} title={publishWhy || "ArcGIS Enterprise に Web ツールとして公開"} onClick={() => { publishOpen.value = true; }}>
        <UploadCloudIcon />Web ツールとして公開…
      </Button>
      <span className="max-w-72 overflow-hidden text-ellipsis whitespace-nowrap text-xs text-muted-foreground" title={places ? `${places.why || "ArcGIS Pro の Python: 使用可"}\n公開先: ${places.portal || places.portalWhy}` : st.placesError.value}>
        {!places ? st.placesError.value || "MIKAGE に問い合わせ中…" : places.ready ? `ArcGIS Pro: 使用可${places.portal ? `・${places.portal.replace(/^https?:\/\//, "")}` : ""}` : `ArcGIS Pro: ${places.why || "使用不可"}`}
      </span>
    </div>
  );
}

// ---- 左の棚 ---------------------------------------------------------------------------------------------

function ShelfPane() {
  return (
    <nav className="w-60 shrink-0 overflow-auto border-r bg-background px-2 py-2" aria-label="部品の棚">
      {GROUPS.map((g) => (
        <section key={g.id} className="mb-2">
          <h3 className="px-1 pb-1 text-xs font-semibold text-muted-foreground">{g.label}</h3>
          <div className="flex flex-col gap-1">
            {SHELF.filter((s) => s.group === g.id).map((s) => <ShelfItem key={s.id} s={s} />)}
          </div>
        </section>
      ))}
      <Note className="px-1">ドラッグで置く（押すと空いたところに置く）。</Note>
    </nav>
  );
}

function ShelfItem({ s }: { s: Shelf }) {
  return (
    <button type="button" draggable title={s.title ?? s.label} data-shelf={s.id}
      className="flex h-8 items-center gap-2 rounded-md border bg-card px-2 text-left text-[13px] hover:bg-accent active:cursor-grabbing"
      onDragStart={(e) => { e.dataTransfer.setData(DRAG, s.id); e.dataTransfer.effectAllowed = "copy"; }}
      onClick={() => addAtFree(s)}>
      <span className="size-2.5 shrink-0 rounded-sm" style={{ background: GROUP_COLOR[s.group] }} />
      <span className="shrink-0">{s.label.replace(/（.*$/, "")}</span>
      {s.label.includes("（") ? <span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-[11px] text-muted-foreground">{s.label.replace(/^[^（]*（|）$/g, "")}</span> : null}
    </button>
  );
}

/** 押したとき: 今の部品の右下の空いたところに置く。 */
function addAtFree(s: Shelf): void {
  const nodes = st.pipeline.peek().nodes;
  const col = GROUPS.findIndex((g) => g.id === s.group);
  const x = 40 + col * 340;
  const sameCol = nodes.filter((n) => Math.abs((n.pos?.x ?? 0) - x) < 170);
  const y = sameCol.length ? Math.max(...sameCol.map((n) => n.pos?.y ?? 0)) + 140 : 40;
  st.add(s, { x, y });
}

// ---- 組み立て図 -----------------------------------------------------------------------------------------

interface CardData extends Record<string, unknown> {
  n: EtlNode;
}
type CardNode = Node<CardData, "etl">;

/** 部品の箱（左に入力の口、右に出力の口。上の行に名前と最後の試し実行の件数）。 */
const Card = memo(function Card({ data, selected }: NodeProps<CardNode>) {
  const n = data.n;
  const ports = Object.keys(KINDS[n.kind].ports);
  const answer = st.lastTry.value?.answer;
  const a = answer?.nodes?.[n.id];
  const run = st.running.value?.progress.find((x) => x.node === n.id);
  const failed = answer?.failed === n.id || run?.state === "failed";
  const probs = st.problemsOf(n.id);
  const count = run?.count ?? a?.count;
  return (
    <div data-node={n.id} aria-label={`部品 ${nodeLabel(n)}`}
      className={cn("w-[236px] rounded-md border bg-card text-card-foreground shadow-xs", selected && "ring-2 ring-primary", failed && "border-destructive ring-destructive/60")}>
      {ports.map((port, i) => (
        <Handle key={port} type="target" id={port} position={Position.Left} title={PORT_WORD[port] ?? port}
          style={{ top: ports.length === 1 ? "50%" : `${30 + (i * 40) / Math.max(1, ports.length - 1)}%` }} className="size-2.5! border-2! bg-background!" />
      ))}
      {ports.length > 1 ? (
        <div className="pointer-events-none absolute top-0 -left-1 h-full -translate-x-full text-right text-[10px] leading-none text-muted-foreground">
          {ports.map((port, i) => (
            <div key={port} className="absolute right-1 whitespace-nowrap" style={{ top: `calc(${30 + (i * 40) / Math.max(1, ports.length - 1)}% - 5px)` }}>{(PORT_WORD[port] ?? port).replace(/（.*$/, "")}</div>
          ))}
        </div>
      ) : null}
      <div className="flex items-center gap-1.5 border-b px-2.5 py-1.5">
        <span className="size-2.5 shrink-0 rounded-sm" style={{ background: GROUP_COLOR[groupOf(n)] }} />
        <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap text-sm font-semibold">{nodeLabel(n)}</span>
        {run?.state === "running" ? <Spinner className="size-3" /> : null}
        {count !== undefined ? <span className={cn("text-xs tabular-nums", failed ? "text-destructive" : "text-success")} aria-label="件数">{count.toLocaleString()}</span> : null}
        {probs.length ? <span className={cn("size-2 rounded-full", probs.some((x) => x.level !== "warn") ? "bg-destructive" : "bg-warning")} title={probs.map((x) => x.message).join("\n")} /> : null}
      </div>
      <div className="px-2.5 py-1.5">
        <div className="text-[11px] text-muted-foreground">{nodeKindText(n)}</div>
        <div className="overflow-hidden text-ellipsis whitespace-nowrap font-mono text-xs" title={nodeSummary(n)}>{nodeSummary(n)}</div>
        {a?.kind === "write" || n.kind === "write" ? (a?.plan ? <div className="mt-0.5 overflow-hidden text-ellipsis whitespace-nowrap text-[11px] text-muted-foreground">書く見込み: {a.count?.toLocaleString()} 行・{a.plan}</div> : null) : null}
      </div>
      {n.kind !== "write" ? <Handle type="source" id="out" position={Position.Right} className="size-2.5! border-2! bg-background!" /> : null}
    </div>
  );
});

const nodeTypes = { etl: Card };

function Canvas() {
  const p = st.pipeline.value;
  const sel = st.selected.value;
  // 描き直しのきっかけ（件数・問題・動いている様子）
  void st.lastTry.value;
  void st.running.value;
  void st.problems.value;
  const flow = useReactFlow();
  const [edgeSel, setEdgeSel] = useState<Set<string>>(new Set());
  const nodes: CardNode[] = useMemo(() => p.nodes.map((n) => ({
    id: n.id, type: "etl", position: n.pos ?? { x: 0, y: 0 }, data: { n }, selected: n.id === sel,
  })), [p.nodes, sel, st.lastTry.value, st.running.value, st.problems.value]); // eslint-disable-line react-hooks/exhaustive-deps
  const edges: Edge[] = useMemo(() => p.nodes.flatMap((n) => Object.entries(n.inputs ?? {}).flatMap(([port, v]) =>
    (Array.isArray(v) ? v : [v]).filter((s): s is string => typeof s === "string" && p.nodes.some((x) => x.id === s)).map((s) => {
      const id = `${s}->${n.id}:${port}`;
      return { id, source: s, target: n.id, sourceHandle: "out", targetHandle: port, selected: edgeSel.has(id), data: { port }, style: { strokeWidth: 1.6 } } as Edge;
    }))), [p.nodes, edgeSel]);
  const onNodesChange = useCallback((changes: Iterable<NodeChange<CardNode>>) => {
    const gone: string[] = [];
    for (const c of changes) {
      if (c.type === "position" && c.position) st.move(c.id, c.position);
      else if (c.type === "select" && c.selected) st.selected.value = c.id;
      else if (c.type === "remove") gone.push(c.id);
    }
    if (gone.length) st.remove(gone);
  }, []);
  const onEdgesChange = useCallback((changes: Iterable<EdgeChange>) => {
    for (const c of changes) {
      if (c.type === "select") setEdgeSel((s) => { const x = new Set(s); if (c.selected) x.add(c.id); else x.delete(c.id); return x; });
      else if (c.type === "remove") {
        const m = c.id.match(/^(.*)->(.*):([^:]+)$/);
        if (m) st.unlink(m[1], m[2], m[3]);
      }
    }
  }, []);
  const onConnect = useCallback((c: Connection) => {
    if (!c.source || !c.target) return;
    const why = connectProblem(st.pipeline.peek(), c.source, c.target, c.targetHandle ?? "in");
    if (why) status(`線を引けない: ${why}`, "warn");
    else st.link(c.source, c.target, c.targetHandle ?? "in");
  }, []);
  const isValid = useCallback((c: Connection | Edge) => !connectProblem(st.pipeline.peek(), c.source!, c.target!, c.targetHandle ?? "in"), []);
  const onDrop = (e: DragEvent) => {
    const id = e.dataTransfer.getData(DRAG);
    const s = SHELF.find((x) => x.id === id);
    if (!s) return;
    e.preventDefault();
    const pos = flow.screenToFlowPosition({ x: e.clientX, y: e.clientY });
    st.add(s, { x: pos.x - 118, y: pos.y - 30 });
  };
  // 開いたファイル・新規のときは全体を見せる
  const opened = useRef("");
  useEffect(() => {
    const key = p.nodes.map((n) => n.id).join(",");
    if (st.savedKey.value && opened.current !== st.savedKey.value) {
      opened.current = st.savedKey.value;
      if (key) setTimeout(() => void flow.fitView({ padding: 0.1, minZoom: 0.65, maxZoom: 1 }), 30);
    }
  }, [st.savedKey.value]); // eslint-disable-line react-hooks/exhaustive-deps
  const last = st.lastTry.value;
  return (
    <div className="relative min-h-0 flex-1 bg-muted/30" onDragOver={(e) => { if (e.dataTransfer.types.includes(DRAG)) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; } }} onDrop={onDrop}>
      <ReactFlow<CardNode, Edge> nodes={nodes} edges={edges} nodeTypes={nodeTypes} onNodesChange={onNodesChange} onEdgesChange={onEdgesChange}
        onConnect={onConnect} isValidConnection={isValid} onPaneClick={() => { st.selected.value = null; }} deleteKeyCode={["Delete", "Backspace"]}
        minZoom={0.3} maxZoom={1.6} defaultViewport={{ x: 0, y: 0, zoom: 1 }} snapToGrid snapGrid={[10, 10]} aria-label="組み立て図">
        <Background gap={20} size={1} />
        <Controls showInteractive={false} position="bottom-left" />
      </ReactFlow>
      {!p.nodes.length ? (
        <div className="pointer-events-none absolute inset-0 grid place-items-center">
          <Note className="text-sm">左の棚から部品を置き、右の口から次の部品へ線を引く（読む → 変換・結合 → 書く）</Note>
        </div>
      ) : null}
      <div className="pointer-events-none absolute top-2 right-3 text-xs text-muted-foreground">
        {last ? `件数は最後の試し実行（${hhmm(last.at)}・各ソース ${st.places.value?.tryLimit ?? 500} 件まで）${st.tryPassed.value ? "" : "。組み立てを直したので古い"}` : "件数は試し実行のあとに出る"}
      </div>
      {st.placesError.value ? <Notice tone="bad" className="absolute top-2 left-2 max-w-md">{st.placesError.value}</Notice> : null}
    </div>
  );
}
