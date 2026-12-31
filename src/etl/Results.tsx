// 下の欄: 選んだ部品の試し実行の結果（表・地図・メッセージ）。表と地図は部品ごとに先頭 50 行（MIKAGE が返す分）。
import { useMemo, useState } from "react";
import GeoJSON from "ol/format/GeoJSON";
import WKT from "ol/format/WKT";
import { ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Note, Notice } from "@/components/app";
import { cn } from "@/lib/utils";
import { MiniMap, miniSpec, type MiniLayer } from "../dash/MiniMap";
import { nodeLabel, type NodeAnswer } from "./model";
import * as st from "./state";

type Tab = "table" | "map" | "messages";
const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;

const geo = new GeoJSON();
const wkt = new WKT();

/** GeoJSON の地物（WGS 84）→ 地図の行（_row の行の番号と WKT）。 */
export function featureRows(a: NodeAnswer | undefined): unknown[][] {
  const out: unknown[][] = [];
  for (const f of a?.features?.features ?? []) {
    if (!f || !f.geometry) continue;
    try {
      const g = geo.readGeometry(f.geometry);
      if (g) out.push([Number(f.properties?._row ?? out.length), wkt.writeGeometry(g)]);
    } catch { /* 読めない形は描かない */ }
  }
  return out;
}

function cell(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

export function Results() {
  const [tab, setTab] = useState<Tab>("table");
  const [open, setOpen] = useState(true);
  const last = st.lastTry.value;
  const run = st.running.value;
  const id = st.selected.value;
  const p = st.pipeline.value;
  const n = id ? p.nodes.find((x) => x.id === id) : null;
  const a = id ? last?.answer.nodes?.[id] : undefined;
  const limit = st.places.value?.tryLimit ?? 500;
  return (
    <section className={cn("flex shrink-0 flex-col border-t bg-background", open ? "h-[38%] min-h-48" : "h-9")} aria-label="試し実行の結果">
      <div className="flex items-center gap-2 px-2 py-1">
        <Tabs value={tab} onValueChange={(v) => { setTab(v as Tab); setOpen(true); }}>
          <TabsList aria-label="結果の表示方法" className="h-7">
            <TabsTrigger value="table" className="px-2 text-xs">表{n ? `（${nodeLabel(n)}）` : ""}</TabsTrigger>
            <TabsTrigger value="map" className="px-2 text-xs">地図</TabsTrigger>
            <TabsTrigger value="messages" className="px-2 text-xs">メッセージ{last?.answer.messages?.length ? `（${last.answer.messages.length}）` : ""}</TabsTrigger>
          </TabsList>
        </Tabs>
        <span className="flex-1" />
        <span className="text-xs text-muted-foreground" aria-label="試し実行の状況">
          {run ? <span className="inline-flex items-center gap-1"><Spinner className="size-3" />試し実行中（{Math.round(run.seconds)} 秒・{run.progress.filter((x) => x.state === "done").length}/{p.nodes.length} 部品）</span>
            : last ? `試し実行 ${hhmm(last.at)}・${last.answer.seconds ?? "?"} 秒・${last.answer.ok ? "成功" : "失敗"}・書き込みなし（各ソース ${limit} 行まで。結果はこの PC の一時フォルダのみに保存）`
            : "試し実行の結果なし"}
        </span>
        <Button variant="ghost" size="icon-xs" aria-label={open ? "結果を折りたたむ" : "結果を広げる"} title={open ? "折りたたむ" : "広げる"} onClick={() => setOpen(!open)}>
          {open ? <ChevronDownIcon /> : <ChevronUpIcon />}
        </Button>
      </div>
      {open ? (
        <div className="flex min-h-0 flex-1 flex-col px-2 pb-2">
          {tab === "table" ? <TableTab a={a} hasNode={Boolean(n)} /> : null}
          {tab === "map" ? <MapTab a={a} title={n ? nodeLabel(n) : ""} /> : null}
          {tab === "messages" ? <MessagesTab /> : null}
        </div>
      ) : null}
    </section>
  );
}

function TableTab({ a, hasNode }: { a: NodeAnswer | undefined; hasNode: boolean }) {
  if (!hasNode) return <Note className="p-2">図の部品を選択すると、その部品の試し実行の結果（先頭 50 行）を表示。</Note>;
  if (!a) return <Note className="p-2">この部品の結果なし（試し実行が必要）。</Note>;
  if (a.error) return <Notice tone="bad">{a.error}</Notice>;
  if (a.kind === "write") {
    return (
      <div className="flex flex-col gap-1 p-1 text-sm" aria-label="書き出しの見込み">
        <div>書き出しの見込み: <b>{a.count?.toLocaleString() ?? "?"}</b> 行・{a.plan}（試し実行のため、書き出しなし）</div>
        {a.target ? <div className="font-mono text-xs break-all text-muted-foreground">{a.target}</div> : null}
        {Array.isArray(a.matched) ? <div className="text-xs">書き出す列: <span className="font-mono">{a.matched.join(", ") || "なし"}</span></div> : null}
        {a.missing?.length ? <div className="text-xs text-warning">書き出し先にあり、入力にない列（空になる）: <span className="font-mono">{a.missing.join(", ")}</span></div> : null}
        {Array.isArray(a.dropped) && a.dropped.length ? <div className="text-xs text-warning">書き出し先にない列（書き出しの対象外）: <span className="font-mono">{a.dropped.join(", ")}</span></div> : null}
      </div>
    );
  }
  const fields = a.fields ?? [];
  const rows = a.rows ?? [];
  const cols = fields.length ? fields.map((f) => f.name) : Object.keys(rows[0] ?? {});
  const extra = [
    `${a.count?.toLocaleString() ?? "?"} 行${a.limited ? `（${a.limited} 行まで読み込み）` : ""}`,
    a.geometry ? `形 ${a.geometry}${a.wkid ? `・WKID ${a.wkid}` : ""}` : "表（形なし）",
    a.seconds !== undefined ? `${a.seconds} 秒` : "",
    a.where ? `条件 ${a.where}` : "",
    typeof a.dropped === "number" ? `重複で除外した ${a.dropped} 行` : "",
    typeof a.matched === "number" ? `結合できたキー ${a.matched}` : "",
  ].filter(Boolean).join("・");
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-1">
      <Note>{extra}{rows.length < (a.count ?? 0) ? `。表は先頭 ${rows.length} 行` : ""}</Note>
      <div className="min-h-0 flex-1 overflow-auto rounded-md border">
        <table className="w-full border-collapse text-xs" aria-label="結果の表">
          <thead className="sticky top-0 bg-muted">
            <tr>{cols.map((c) => {
              const f = fields.find((x) => x.name === c);
              return <th key={c} className="border-b px-2 py-1 text-left font-semibold whitespace-nowrap" title={[f?.alias, f?.type].filter(Boolean).join("・")}>{c}</th>;
            })}</tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i} className="even:bg-muted/30">{cols.map((c) => <td key={c} className="max-w-72 overflow-hidden text-ellipsis whitespace-nowrap border-b px-2 py-0.5 whitespace-nowrap" title={cell(r[c])}>{cell(r[c])}</td>)}</tr>
            ))}
          </tbody>
        </table>
        {!rows.length ? <Note className="p-2">行なし</Note> : null}
      </div>
    </div>
  );
}

function MapTab({ a, title }: { a: NodeAnswer | undefined; title: string }) {
  const rows = useMemo(() => featureRows(a), [a]);
  const layers: MiniLayer[] = useMemo(() => (rows.length ? [{
    key: "etl", title: title || "結果", columns: ["_row", "SHAPE"], rows,
    spec: miniSpec(title || "結果", /POLYGON/i.test(a?.geometry ?? "") ? "area" : "point", "", {}),
  }] : []), [rows, title, a?.geometry]);
  if (!a) return <Note className="p-2">図の部品を選択して試し実行すると、地図に表示（先頭 50 件）。</Note>;
  if (!rows.length) return <Note className="p-2">{a.geometry ? "描画できる形なし" : "形のない表"}</Note>;
  return <MiniMap layers={layers} fit={`${title}|${rows.length}`} className="min-h-40" />;
}

function MessagesTab() {
  const last = st.lastTry.value;
  const probs = st.problems.value;
  return (
    <div className="min-h-0 flex-1 overflow-auto rounded-md border p-2 text-xs" aria-label="メッセージ">
      {probs.length ? (
        <div className="mb-2">
          <div className="font-semibold">修正が必要な箇所</div>
          <ul>{probs.map((x, i) => <li key={i} className={x.level === "warn" ? "text-warning" : "text-destructive"}>{x.message}</li>)}</ul>
        </div>
      ) : null}
      {last ? (
        <>
          <div className="font-semibold">試し実行 {hhmm(last.at)}（{last.answer.ok ? "成功" : "失敗"}）</div>
          <ul className="font-mono">{(last.answer.messages ?? []).map((m, i) => <li key={i}>{m}</li>)}</ul>
          {last.answer.error ? <div className="text-destructive">{last.answer.error}</div> : null}
          <ul className="mt-1">
            {Object.entries(last.answer.nodes ?? {}).map(([k, v]) => (
              <li key={k}>{v.label ?? k}: {v.error ? <span className="text-destructive">{v.error}</span> : `${v.count?.toLocaleString() ?? "?"} 行${v.seconds !== undefined ? `（${v.seconds} 秒）` : ""}${v.plan ? `・${v.plan}` : ""}`}</li>
            ))}
          </ul>
        </>
      ) : !probs.length ? <Note>なし</Note> : null}
    </div>
  );
}
