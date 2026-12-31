// SQL の入力方法「組み立て」: 上に部品の棚、まん中に図（React Flow）、右に選んだ部品の設定とできた SQL。表は左の一覧からドラッグで置く。
// 置き方: 空いたところ（置くだけ）・部品の上（その先につなぐ。表なら結合になる）・線の上（間に入れる）。棚を押すと、選んだ部品の先に足す。
import { memo, useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import {
  Background, BaseEdge, Controls, Handle, Position, ReactFlow, ReactFlowProvider, getBezierPath, useReactFlow, type Connection, type Edge, type EdgeChange, type EdgeProps, type Node,
  type NodeChange, type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { EraserIcon, FlagIcon, FolderOpenIcon, HashIcon, PlayIcon, SaveIcon, SquarePenIcon, Undo2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Note } from "@/components/app";
import { cn } from "@/lib/utils";
import { status } from "../../../core/esri";
import { type FlowNode, GROUP_COLOR, KINDS, type Kind, type Link, PORT_WORD, SHELF, linkProblem, summaryOf } from "../../../sql/flow";
import { DRAG_TABLE, TOKEN } from "../parts";
import * as st from "../state";
import { pieces } from "../words";
import * as fs from "./state";
import { Settings } from "./Settings";

const DRAG = "application/x-mikage-sql-part";
const color = (k: Kind) => GROUP_COLOR[KINDS[k].group];

/** room: 右上に「たたむ」を置く分だけ、棚を空ける。 */
export function FlowBuilder({ room = false }: { room?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  // 部品を消したあとは、どこにも焦点がない: ページ全体で受けて、図の上か、焦点のないときだけ
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const at = e.target as HTMLElement;
      if (!(e.ctrlKey || e.metaKey) || e.isComposing || !box.current?.offsetParent || !(at === document.body || box.current.contains(at))) return;
      if (e.key === "Enter") void st.run();
      // 欄の中では、打った文字を戻す（ブラウザの Ctrl+Z）
      else if (e.key === "z" && !e.shiftKey && !at.closest("input, textarea, select")) fs.undo();
      else return;
      e.preventDefault();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  return (
    <div ref={box} className="flowBuilder flex h-[430px] min-h-64 resize-y flex-col overflow-hidden rounded-md border bg-surface">
      <Shelf room={room} />
      <div className="flex min-h-0 flex-1">
        <ReactFlowProvider><Canvas /></ReactFlowProvider>
        <SidePane />
      </div>
    </div>
  );
}

function Shelf({ room }: { room: boolean }) {
  const some = fs.flow.value.nodes.length > 0;
  return (
    <div className={cn("flowShelf flex flex-wrap items-center gap-1 border-b px-2 py-1.5", room && "pr-24")} role="toolbar" aria-label="部品の一覧">
      {SHELF.map((k, i) => (
        <span key={k} className="contents">
          {i && KINDS[SHELF[i - 1]].group !== KINDS[k].group ? <span className="mx-1 h-4 w-px bg-border" /> : null}
          <button type="button" draggable data-part={k} title={`${KINDS[k].hint}（ドラッグで配置・線の上なら間に挿入。クリックで選択中の部品の先に追加）`}
            className="inline-flex h-6.5 cursor-grab items-center gap-1.5 rounded-md border bg-card px-1.5 text-xs shadow-xs hover:bg-accent active:cursor-grabbing"
            onDragStart={(e) => { e.dataTransfer.setData(DRAG, k); e.dataTransfer.effectAllowed = "copy"; }}
            onClick={() => fs.place({ kind: k }, null, null)}>
            <span className="size-2 rounded-sm" style={{ background: color(k) }} />{KINDS[k].label}
          </button>
        </span>
      ))}
      <span className="ml-auto inline-flex items-center">
        <Button variant="ghost" size="icon-xs" title="元に戻す（図の上で Ctrl+Z）" aria-label="元に戻す" disabled={!fs.past.value.length} onClick={fs.undo}><Undo2Icon /></Button>
        <Button variant="ghost" size="icon-xs" title="図をすべて消去" aria-label="図をすべて消去" disabled={!some} onClick={fs.clear}><EraserIcon /></Button>
        <Button variant="ghost" size="icon-xs" title="図をファイル（.json）に保存（設定のみ。行の保存なし）" aria-label="図を保存" disabled={!some} onClick={fs.save}><SaveIcon /></Button>
        <Button asChild variant="ghost" size="icon-xs" title="保存した図（.json）を開く">
          <label className="cursor-pointer"><FolderOpenIcon />
            <input type="file" accept=".json,application/json" className="hidden" aria-label="図を開く" onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void fs.open(f);
              e.target.value = "";
            }} />
          </label>
        </Button>
      </span>
    </div>
  );
}

// ---- 図 ------------------------------------------------------------------------------------------------

type CardNode = Node<{ n: FlowNode; over: boolean }, "part">;

const Card = memo(function Card({ data: { n, over }, selected }: NodeProps<CardNode>) {
  const ports = Object.keys(KINDS[n.kind].ports);
  const c = fs.ctx.value;
  const count = fs.counts.value[n.id];
  const old = Boolean(count) && count.sql !== fs.sqlTo(n.id);
  const why = fs.problems.value.get(n.id);
  const end = fs.out.value === n.id;
  const name = c.names.get(n.id) ?? "";
  const title = n.kind !== "table" && !n.label ? KINDS[n.kind].label : name;
  return (
    <div data-node={n.id} aria-label={`部品 ${name}`} style={{ borderLeftColor: color(n.kind) }}
      className={cn("group/card w-[196px] rounded-md border border-l-4 bg-card text-card-foreground shadow-xs", selected && "ring-2 ring-primary", over && "ring-2 ring-(--s2)", why && "border-destructive/60")}>
      {ports.map((port, i) => (
        <Handle key={port} type="target" id={port} position={Position.Left} title={PORT_WORD[port]} style={{ top: ports.length === 1 ? "50%" : `${28 + i * 44}%` }} className="size-2.5! border-[1.5px]! border-muted-foreground! bg-background!" />
      ))}
      {ports.length > 1 ? ports.map((port, i) => (
        <span key={port} className="pointer-events-none absolute -left-1.5 -translate-x-full text-[10px] leading-none text-muted-foreground" style={{ top: `calc(${28 + i * 44}% - 12px)` }}>{port === "left" ? "左" : "右"}</span>
      )) : null}
      <div className="flex items-center gap-1.5 px-2 pt-1.5">
        <span className="min-w-0 flex-1 overflow-hidden text-[13px] font-semibold text-ellipsis whitespace-nowrap">{title}</span>
        {end ? <span className="inline-flex items-center gap-0.5 rounded bg-primary px-1 text-[10px] text-primary-foreground" title="「実行」で、この部品までの結果を表示"><FlagIcon className="size-2.5" />結果</span> : null}
        {count ? <span className={cn("text-xs tabular-nums", old ? "text-muted-foreground line-through" : "text-success")} title={old ? "設定を変える前の件数" : "件数"}>{count.n.toLocaleString("ja-JP")}</span> : null}
        <button type="button" className={cn("nodrag -mr-0.5 rounded p-0.5 text-primary hover:bg-accent focus-visible:opacity-100 group-hover/card:opacity-100", !selected && "opacity-0")} title="ここまでを実行" aria-label={`${name}までを実行`}
          onClick={(e) => { e.stopPropagation(); void fs.runTo(n.id); }}><PlayIcon className="size-3.5" /></button>
      </div>
      <div className={cn("overflow-hidden px-2 pb-1.5 font-mono text-[11px] text-ellipsis whitespace-nowrap", why ? "text-destructive" : "text-muted-foreground")} title={why ?? summaryOf(c, n)}>{why ?? summaryOf(c, n)}</div>
      <Handle type="source" id="out" position={Position.Right} className="size-2.5! border-[1.5px]! border-muted-foreground! bg-background!" />
    </div>
  );
});

function Line({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data, selected }: EdgeProps<Edge<{ over: boolean }>>) {
  const [path] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
  return <BaseEdge id={id} path={path} interactionWidth={24} style={{ strokeWidth: data?.over ? 5 : selected ? 2.5 : 1.8, stroke: data?.over ? "var(--s2)" : selected ? "var(--primary)" : undefined }} />;
}

const nodeTypes = { part: Card };
const edgeTypes = { line: Line };
const lineId = (l: Link) => `${l.from}->${l.to}:${l.port}`;

/** 図の全体を見るとき。 */
const WHOLE = { padding: "24px", minZoom: 0.35, maxZoom: 1 } as const;

function Canvas() {
  const f = fs.flow.value;
  const sel = fs.picked.value;
  const flow = useReactFlow();
  const [lines, setLines] = useState<Set<string>>(new Set());
  const [over, setOver] = useState("");
  // 足した部品が図の外なら、全体が見えるように
  const box = useRef<HTMLDivElement>(null);
  const many = useRef(0);
  useEffect(() => {
    const added = f.nodes.length > many.current ? f.nodes.at(-1) : undefined;
    many.current = f.nodes.length;
    if (!added || !box.current) return;
    const [w, h] = [box.current.clientWidth, box.current.clientHeight];
    const { x, y, zoom } = flow.getViewport();
    const [l, t] = [added.pos.x * zoom + x, added.pos.y * zoom + y];
    if (l < 0 || t < 0 || l + 200 * zoom > w || t + 56 * zoom > h) setTimeout(() => void flow.fitView({ ...WHOLE, duration: 200 }), 60);
  }, [f.nodes.length]); // eslint-disable-line react-hooks/exhaustive-deps
  // ファイルを開いた・ほかの入力方法から戻った: 図の全体が見えるように
  const asked = fs.fit.value;
  useEffect(() => {
    if (asked || fs.flow.peek().nodes.length) setTimeout(() => void flow.fitView(WHOLE), 60);
  }, [asked]); // eslint-disable-line react-hooks/exhaustive-deps
  // 測った大きさも渡す。渡さないと、作り直すたび（落とす先の印が付いたときも）に測り終えるまでカードが隠れ、その間に落とすとつながらない
  const sizes = useRef(new Map<string, { width: number; height: number }>());
  const nodes: CardNode[] = useMemo(() => f.nodes.map((n) => ({ id: n.id, type: "part", position: n.pos, data: { n, over: over === n.id }, selected: n.id === sel, measured: sizes.current.get(n.id) })), [f.nodes, sel, over]);
  const edges = useMemo(() => f.links.map((l) => ({ id: lineId(l), type: "line", source: l.from, target: l.to, sourceHandle: "out", targetHandle: l.port, selected: lines.has(lineId(l)), data: { over: over === lineId(l) } })),
    [f.links, lines, over]);
  const onNodesChange = useCallback((changes: Iterable<NodeChange<CardNode>>) => {
    for (const c of changes) {
      if (c.type === "position" && c.position) fs.move(c.id, c.position);
      else if (c.type === "select" && c.selected) fs.picked.value = c.id;
      else if (c.type === "dimensions" && c.dimensions) sizes.current.set(c.id, c.dimensions);
    }
  }, []);
  const onEdgesChange = useCallback((changes: Iterable<EdgeChange>) => {
    for (const c of changes) {
      if (c.type === "select") setLines((s) => { const x = new Set(s); if (c.selected) x.add(c.id); else x.delete(c.id); return x; });
    }
  }, []);
  /** Delete: 自分で消す（React Flow に任せると、部品の線が先に消えて、前後をつなぎ直せない）。 */
  const onBeforeDelete = useCallback(async ({ nodes: gone, edges: cut }: { nodes: { id: string }[]; edges: { id: string }[] }) => {
    if (gone.length) fs.remove(gone.map((n) => n.id));
    else fs.unlink(fs.flow.peek().links.filter((l) => cut.some((e) => e.id === lineId(l))));
    return false;
  }, []);
  const onConnect = useCallback((c: Connection) => { if (c.source && c.target) fs.link(c.source, c.target, c.targetHandle ?? "in"); }, []);
  const isValid = useCallback((c: Connection | Edge) => !linkProblem(fs.flow.peek(), c.source!, c.target!, c.targetHandle ?? "in"), []);
  /** ポインターの下の部品か線。 */
  const under = (e: DragEvent): string => {
    for (const el of document.elementsFromPoint(e.clientX, e.clientY)) {
      const id = (el.closest(".react-flow__node") ?? el.closest(".react-flow__edge"))?.getAttribute("data-id");
      if (id) return id;
    }
    return "";
  };
  const mine = (e: DragEvent) => e.dataTransfer.types.includes(DRAG) || e.dataTransfer.types.includes(DRAG_TABLE);
  const onDrop = (e: DragEvent) => {
    if (!mine(e)) return;
    e.preventDefault();
    setOver("");
    const table = e.dataTransfer.getData(DRAG_TABLE);
    const kind = table ? "table" : (e.dataTransfer.getData(DRAG) as Kind);
    const at = under(e);
    const l = fs.flow.peek().links.find((x) => lineId(x) === at);
    const pos = flow.screenToFlowPosition({ x: e.clientX - 100, y: e.clientY - 24 });
    fs.place({ kind, table }, pos, l && kind !== "table" ? { link: l } : fs.flow.peek().nodes.some((n) => n.id === at) ? { node: at } : null);
  };
  return (
    <div ref={box} className="flowCanvas relative min-h-0 min-w-0 flex-1 bg-muted/30" onDrop={onDrop} onDragLeave={() => setOver("")}
      onDragOver={(e) => { if (mine(e)) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; setOver(under(e)); } }}>
      <ReactFlow<CardNode, (typeof edges)[number]> nodes={nodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes} onNodesChange={onNodesChange} onEdgesChange={onEdgesChange}
        onBeforeDelete={onBeforeDelete} onConnect={onConnect} isValidConnection={isValid} onPaneClick={() => { fs.picked.value = null; }} deleteKeyCode={["Delete", "Backspace"]}
        minZoom={0.3} maxZoom={1.6} defaultViewport={{ x: 0, y: 0, zoom: 1 }} snapToGrid snapGrid={[10, 10]} attributionPosition="bottom-center" aria-label="SQL の組み立て図">
        <Background gap={20} size={1} />
        <Controls showInteractive={false} position="bottom-left" />
      </ReactFlow>
      {!f.nodes.length ? (
        <div className="pointer-events-none absolute inset-0 grid place-items-center">
          <Note className="text-center text-sm">左の一覧から表をドラッグして配置<br />部品は、表や線の上にドロップすると接続</Note>
        </div>
      ) : (
        <Button variant="outline" size="xs" className="absolute right-2 bottom-2" disabled={fs.counting.value} title="部品ごとの行数を集計（表は件数のみ、他は読み込みあり）" onClick={() => void fs.countAll()}>
          {fs.counting.value ? <Spinner className="size-3" /> : <HashIcon />}途中の件数
        </Button>
      )}
    </div>
  );
}

// ---- 右の欄 --------------------------------------------------------------------------------------------

function SidePane() {
  const [tab, setTab] = useState<"set" | "sql">("set");
  const { sql, error } = fs.made.value;
  const names = useMemo(() => new Set(st.tables.value.map((t) => t.name.toUpperCase())), [st.tables.value]);
  return (
    <aside className="flowSide flex w-[310px] shrink-0 flex-col border-l bg-background" aria-label="組み立ての設定">
      <div className="flex items-center gap-2 px-2 pt-1.5 pb-1">
        <Tabs value={tab} onValueChange={(v) => setTab(v as "set" | "sql")}>
          <TabsList className="h-7">
            <TabsTrigger value="set" className="px-3 text-xs">設定</TabsTrigger>
            <TabsTrigger value="sql" className="px-3 text-xs">生成した SQL</TabsTrigger>
          </TabsList>
        </Tabs>
        {tab === "sql" ? (
          <Button variant="outline" size="xs" className="ml-auto" disabled={!sql} title="SQL の入力欄にコピーし、手動で編集（図はそのまま残る）"
            onClick={() => { st.sql.value = sql; st.mode.value = "sql"; status("組み立てた SQL を入力欄にコピー"); }}><SquarePenIcon />SQL で編集</Button>
        ) : null}
      </div>
      <div className="min-h-0 flex-1 overflow-auto px-2.5 pb-2.5">
        {tab === "set" ? <Settings /> : error ? <Note className="text-destructive">{error}</Note> : (
          <pre className="flowSql m-0 font-mono text-[11px] leading-normal whitespace-pre-wrap">{pieces(sql, names).map(([k, v], i) => <span key={i} className={TOKEN[k]}>{v}</span>)}</pre>
        )}
      </div>
    </aside>
  );
}
