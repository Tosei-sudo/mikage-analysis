// 記事の本文を出す（読む画面・版・観測記録の作成の窓・書く画面の写真）: 見出し・表（諸元の行つき）・枠・写真。写真を押すと大きく。
import { type ReactNode, useMemo, useState } from "react";
import { ImageOffIcon, InfoIcon, MapPinnedIcon, TriangleAlertIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { status } from "../core/esri";
import { canShowOnMap } from "../core/mikage";
import { timeText } from "../core/zone";
import { inputCall } from "../dash/input-api";
import type { Figure, Specs } from "./api";
import { ARTICLE, type Block, type Item, type Run, type Shot, blocksOf } from "./markdown";
import * as m from "./model";
import { usePicture } from "./pictures";

/** 本文の中で使うもの: 写真の情報、記事を開く。 */
export interface Around { figures: ReadonlyMap<string, Figure>; onArticle: (id: string) => void }

// ---- 文 ----------------------------------------------------------------------------------------------------

const LINK = "text-primary underline underline-offset-2";
/** 文の中の記事の ID（KN-XXXXXXXX）を押せるように。 */
export function withArticles(text: string, onArticle: (id: string) => void): ReactNode[] {
  return text.split(new RegExp(`(${m.ARTICLE_ID.source})`)).map((s, i) => (i % 2 ? <button key={i} type="button" className={LINK} onClick={() => onArticle(s)}>{s}</button> : s));
}
export function Runs({ runs, onArticle }: { runs: Run[]; onArticle: (id: string) => void }) {
  return runs.map((r, i) => {
    const words = r.href?.startsWith(ARTICLE) ? <button type="button" className={cn(LINK, "text-left")} onClick={() => onArticle(r.href!.slice(ARTICLE.length))}>{r.text}</button>
      : r.href ? <a href={r.href} target="_blank" rel="noopener noreferrer" className={cn(LINK, "break-all")}>{r.text}</a> : withArticles(r.text, onArticle);
    return r.bold ? <strong key={i} className="font-semibold">{words}</strong> : <span key={i}>{words}</span>;
  });
}

// ---- まとまり ------------------------------------------------------------------------------------------------

const CELL = "border px-2.5 py-1.5 align-top";
function Table({ head, rows, add, around }: { head: Run[][]; rows: Run[][][]; add: m.SpecRows | null; around: Around }) {
  const fill = (row: number, col: number) => add?.fills.find((f) => f.row === row && f.col === col)?.text;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-md border-collapse text-sm">
        <thead><tr>{head.map((c, i) => <th key={i} className={cn(CELL, "bg-muted text-left font-semibold")}><Runs runs={c} onArticle={around.onArticle} /></th>)}</tr></thead>
        <tbody>
          {add?.rows.map((r) => (
            <tr key={r[0]} className="specRow bg-muted/40 text-muted-foreground">
              {r.map((c, i) => <td key={i} className={CELL}>{c}{i ? null : <span className="ml-1.5 text-[11px] opacity-80">諸元</span>}</td>)}
            </tr>
          ))}
          {rows.map((r, n) => (
            <tr key={n}>{r.map((c, i) => {
              const spec = fill(n, i);
              return <td key={i} className={cn(CELL, "break-words whitespace-pre-line", spec && "text-muted-foreground")}>{spec ?? <Runs runs={c} onArticle={around.onArticle} />}</td>;
            })}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function List({ items, ordered, around }: { items: Item[]; ordered?: boolean; around: Around }) {
  const Tag = ordered ? "ol" : "ul";
  return (
    <Tag className={cn("flex flex-col gap-1 pl-6", ordered ? "list-decimal" : "list-disc")}>
      {items.map((x, i) => <li key={i} className="whitespace-pre-line"><Runs runs={x.text} onArticle={around.onArticle} />{x.items?.length ? <div className="mt-1"><List items={x.items} ordered={x.ordered} around={around} /></div> : null}</li>)}
    </Tag>
  );
}

function OneBlock({ b, add, around }: { b: Block; add: m.SpecRows | null; around: Around }) {
  switch (b.type) {
    case "heading": return b.level === 2 ? <h3 className="mt-3 text-base font-bold first:mt-0"><Runs runs={b.text} onArticle={around.onArticle} /></h3> : <h4 className="mt-1 text-sm font-bold"><Runs runs={b.text} onArticle={around.onArticle} /></h4>;
    case "paragraph": return <p className="break-words whitespace-pre-line"><Runs runs={b.text} onArticle={around.onArticle} /></p>;
    case "rule": return <hr className="my-1" />;
    case "list": return <List items={b.items} ordered={b.ordered} around={around} />;
    case "table": return <Table head={b.head} rows={b.rows} add={add} around={around} />;
    case "note": {
      const Icon = b.tone === "warning" ? TriangleAlertIcon : InfoIcon;
      return (
        <div role="note" aria-label={b.tone === "warning" ? "間違えやすいこと" : "知っておくこと"} className={cn("flex gap-2 rounded-md border px-3 py-2", b.tone === "warning" ? "border-warning/40 bg-warning/10" : "border-primary/25 bg-accent")}>
          <Icon className={cn("mt-1 size-4 shrink-0", b.tone === "warning" ? "text-warning" : "text-primary")} />
          <div className="flex min-w-0 flex-1 flex-col gap-2">{b.blocks.map((x, i) => <OneBlock key={i} b={x} add={null} around={around} />)}</div>
        </div>
      );
    }
    case "figures": return <Figures items={b.items} around={around} />;
  }
}

/** 本文。specs があれば、合う表に諸元の行を足す（合う表がなければ、はじめに小さな表）。 */
export function Body({ text, summary = "", specs = [], around, className }: { text: string; summary?: string; specs?: Specs[]; around: Around; className?: string }) {
  const blocks = useMemo(() => blocksOf(text), [text]);
  const at = useMemo(() => m.specTable(blocks, specs), [blocks, specs]);
  const sheet = at ? [] : m.specSheet(specs);
  return (
    <div className={cn("knowledgeBody flex flex-col gap-3 text-[15px] leading-7", className)}>
      {summary ? <Summary text={summary} onArticle={around.onArticle} /> : null}
      {sheet.length ? <SpecSheet rows={sheet} /> : null}
      {blocks.map((b, i) => <OneBlock key={i} b={b} add={at?.block === b ? at.add : null} around={around} />)}
    </div>
  );
}
/** 「ひと目で」。 */
export function Summary({ text, onArticle }: { text: string; onArticle: (id: string) => void }) {
  return <p aria-label="ひと目で" className="border-l-4 border-primary bg-accent/50 px-4 py-2.5 break-words"><Runs runs={blocksOf(text).flatMap((b) => ("text" in b ? b.text : []))} onArticle={onArticle} /></p>;
}
export function SpecSheet({ rows: [head, ...rows] }: { rows: string[][] }) {
  return (
    <div className="overflow-x-auto">
      <table aria-label="諸元" className="border-collapse text-sm text-muted-foreground">
        <thead><tr>{head.map((c, i) => <th key={i} className={cn(CELL, "bg-muted text-left font-semibold")}>{c}</th>)}</tr></thead>
        <tbody>{rows.map((r) => <tr key={r[0]} className="specRow bg-muted/40">{r.map((c, i) => <td key={i} className={CELL}>{c}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

// ---- 写真 ---------------------------------------------------------------------------------------------------

/** 写真の下の 2 行目（撮像日時・衛星・場所）。 */
export const figureLine = (f: Figure | null | undefined): string => (f ? [f.imageTime === null ? "" : timeText(f.imageTime), f.sensorType, f.satellite, f.place].filter(Boolean).join("・") : "");

/** 写真の絵（読んでいる間は回る印、読めなければ理由）。 */
export function Photo({ id, alt, again, className }: { id: string; alt: string; again?: unknown; className?: string }) {
  const { url, why } = usePicture(id, again);
  if (url) return <img src={url} alt={alt} className={cn("w-full bg-muted object-contain", className)} draggable={false} />;
  return <div className={cn("grid min-h-28 w-full place-items-center bg-muted p-2 text-center text-xs text-muted-foreground", className)}>{why ? <span className="flex flex-col items-center gap-1"><ImageOffIcon className="size-5" />{why}</span> : <Spinner />}</div>;
}

function Figures({ items, around }: { items: Shot[]; around: Around }) {
  const [big, setBig] = useState<Shot | null>(null);
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(12.5rem,1fr))] items-start gap-3">
      {items.map((x) => (
        <figure key={x.id} className="min-w-0">
          <button type="button" title="大きく表示" className="block w-full overflow-hidden rounded-md border hover:ring-2 hover:ring-primary" onClick={() => setBig(x)}><Photo id={x.id} alt={x.caption || "写真"} className="max-h-64" /></button>
          <figcaption className="mt-1 text-sm leading-snug break-words">{x.caption}<div className="text-xs text-muted-foreground">{figureLine(around.figures.get(x.id))}</div></figcaption>
        </figure>
      ))}
      {big ? <BigFigure shot={big} figure={around.figures.get(big.id)} onClose={() => setBig(null)} /> : null}
    </div>
  );
}
function BigFigure({ shot, figure, onClose }: { shot: Shot; figure?: Figure; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const show = async () => {
    setBusy(true);
    try {
      const v = await inputCall<{ message?: string }>("obs_new", "open", { image: figure!.image, ...(figure!.obs ? { record: figure!.obs } : {}) });
      status(v.message || "QGIS で表示");
    } catch (e) {
      status(`QGIS での表示に失敗: ${(e as Error).message}`, "bad");
    } finally {
      setBusy(false);
    }
  };
  const lines = figure ? [figure.kind.replaceAll(" > ", " › "), figureLine(figure)].filter(Boolean) : [];
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="sm:max-w-4xl">
        <DialogTitle className="pr-8 text-base">{shot.caption || "写真"}</DialogTitle>
        <Photo id={shot.id} alt={shot.caption || "写真"} className="max-h-[70vh]" />
        <div className="flex flex-wrap items-center gap-2">
          <DialogDescription className="flex-1">{lines.join("・") || "観測記録とのつながりなし"}</DialogDescription>
          {figure?.image && canShowOnMap() ? <Button variant="outline" disabled={busy} title={figure.obs ? "観測記録のドックで、この画像と記録を表示" : "観測記録のドックで、この画像を表示"} onClick={() => void show()}><MapPinnedIcon />QGIS で開く</Button> : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
