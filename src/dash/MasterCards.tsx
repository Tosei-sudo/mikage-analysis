// 基礎情報のカード（ダッシュボードの部品 A18、2026-12-20）: 「パネルを追加 ▸ MIKAGE ▸ 基礎情報のカード ▸ イベント・地域・建物・組織」と
// カードの画面。問い（カードのデータ）と列の決まりは dash/master-cards.ts。カードを押すとその 1 件を選ぶ（ほかのパネルを
// その 1 件で絞る）。
import { useMemo } from "react";
import { IdCardIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { DropdownMenuItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from "@/components/ui/dropdown-menu";
import { Note } from "@/components/app";
import { status } from "../core/esri";
import { tables } from "../ui/sql/state";
import type { Answer } from "../ui/sql/state";
import { MAX_DATA, type Panel } from "./model";
import { type MasterCard, type MasterCardKind, MASTER_CARDS, masterCardData, masterCardPanelSql, masterCardsOf, sketch } from "./master-cards";
import { MiniMap, type MiniLayer, miniSpec } from "./MiniMap";
import * as st from "./state";

/** 問いが数える表（列を先に確かめる）。 */
const USES: Record<MasterCardKind, string[]> = {
  event: ["TBL_EVENT", "TBL_EVENT_LINK"],
  area: ["TBL_NAMED_AREA", "TBL_OBSERVATION", "TBL_IMAGING_REQUEST", "TBL_BUILDING_AREA_LINK", "TBL_REFERENCE_INFO", "TBL_IMAGE_REVIEW"],
  building: ["TBL_BUILDING", "TBL_OBSERVATION", "TBL_BUILDING_CHANGE", "TBL_BUILDING_OPENING", "TBL_BUILDING_AREA_LINK", "TBL_EVENT_LINK", "TBL_ORG_LINK"],
  org: ["TBL_ORGANIZATION", "TBL_ORG_LINK", "TBL_OBSERVATION"],
};

/** カードを足す（カードのデータは同じ問いのものがあれば使い、なければ足す）。 */
export async function addMasterCard(kind: MasterCardKind): Promise<void> {
  const x = MASTER_CARDS.find((c) => c.id === kind)!;
  await st.learnColumns(USES[kind]);
  const r = st.resolver();
  const m = masterCardData(kind, r);
  if (!m) {
    status(`設定ファイルに「${x.label}」の表なし`, "bad");
    return;
  }
  const l = st.layout.peek();
  const had = l.data.find((d) => d.text === m.data.text);
  let name = had?.name ?? m.data.name;
  if (!had) {
    if (l.data.length >= MAX_DATA) {
      status(`データは ${MAX_DATA} 個まで（「データ…」での削除が必要）`, "bad");
      return;
    }
    for (let n = 2; l.data.some((d) => d.name === name); n++) name = `${m.data.name}${n}`;
    st.setDataDefs([...l.data, { ...m.data, name }], l.links);
  }
  const p = st.blankPanel("masterCard");
  st.putPanel({ ...p, data: name, title: `${x.label.replace(/（.*）/, "")}のカード`, text: masterCardPanelSql(name), build: null, masterCard: { kind, key: m.key } });
  status(`「${x.label}のカード」を追加（カードを押すとその 1 件で絞り込み。パネルの編集で問いを変更可能）`);
}

/** メニューの「基礎情報のカード ▸」。 */
export function MasterCardMenu() {
  const known = new Set(tables.value.map((t) => t.kind));
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger id="addMasterCard" className="mikagePart" title="イベント・地域・建物・組織の 1 件ごとのカード（属性・紐付けた件数・最近の記録・小さな地図）">
        <IdCardIcon />基礎情報のカード
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        {MASTER_CARDS.map((x) => (
          <DropdownMenuItem key={x.id} id={`addMasterCard-${x.id}`} disabled={!known.has(x.table)} title={known.has(x.table) ? x.hint : "設定ファイルにこの表なし"}
            onSelect={() => void addMasterCard(x.id)}>
            {x.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

const timeText = (t: string) => t.replace("T", " ").slice(0, 16);

export function MasterCardBody({ p, a, r }: { p: Panel; a: Answer; r?: st.PanelResult }) {
  const key = p.masterCard?.key ?? "";
  const { cards, cut } = useMemo(() => masterCardsOf(a, key), [a, key]);
  if (!cards.length) return <Note className="m-auto text-center">{p.empty || "該当なし"}</Note>;
  const one = cards.length === 1;
  const marked = r?.marked;
  const pick = (c: MasterCard, e: React.MouseEvent) => {
    const add = e.ctrlKey || e.metaKey || e.shiftKey;
    if (key && a.columns.includes(key)) st.selectKeys(p, key, [c.key], c.title, add);
    else st.selectRowsAs(p, [c.row], c.title, add);
  };
  return (
    <div className="masterCards flex h-full min-h-0 flex-col gap-1">
      <div className={cn("min-h-0 flex-1 overflow-auto", one ? "flex flex-col" : "grid content-start gap-2 [grid-template-columns:repeat(auto-fill,minmax(16rem,1fr))]")}>
        {cards.map((c) => <OneCard key={`${c.key}\u0000${c.row}`} c={c} big={one} on={Boolean(marked?.has(c.row))} onPick={(e) => pick(c, e)} />)}
      </div>
      {cut ? <Note className="shrink-0">ほか {cut.toLocaleString("ja-JP")} 件は省略（条件での絞り込みが必要）</Note> : null}
    </div>
  );
}

function OneCard({ c, big, on, onPick }: { c: MasterCard; big: boolean; on: boolean; onPick: (e: React.MouseEvent) => void }) {
  const points = c.recent.map((x) => x.p).filter(Boolean);
  return (
    <div role="button" tabIndex={0} data-key={c.key} onClick={onPick} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onPick(e as unknown as React.MouseEvent); } }}
      className={cn("masterCard flex w-full min-w-0 cursor-pointer flex-col gap-1.5 rounded-lg border bg-card p-3 text-left text-xs hover:bg-accent/40", on && "ring-2 ring-foreground", big && "h-full min-h-0")}>
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className={cn("cardTitle overflow-hidden font-semibold text-ellipsis whitespace-nowrap", big ? "text-base" : "text-sm")} title={c.title}>{c.title}</div>
          {c.sub.length ? <div className="overflow-hidden text-ellipsis whitespace-nowrap text-muted-foreground">{c.sub.join("・")}</div> : null}
        </div>
        {!big ? <Sketch shape={c.shape} points={points} /> : null}
      </div>
      {c.counts.length ? (
        <div className="cardCounts flex flex-wrap gap-1">
          {c.counts.map(([k, n]) => (
            <span key={k} className={cn("inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5", !n && "text-muted-foreground")}>
              {k}<b className="font-semibold tabular-nums">{n.toLocaleString("ja-JP")}</b>
            </span>
          ))}
        </div>
      ) : null}
      {c.attrs.length ? (
        <dl className="cardAttrs grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5">
          {c.attrs.slice(0, big ? 20 : 4).map(([k, v]) => (
            <div key={k} className="contents"><dt className="text-muted-foreground">{k}</dt><dd className="overflow-hidden text-ellipsis whitespace-nowrap" title={v}>{v}</dd></div>
          ))}
        </dl>
      ) : null}
      {c.recent.length ? (
        <div className="cardRecent border-t pt-1.5">
          <div className="mb-0.5 text-muted-foreground">最近の記録</div>
          <ul className="flex flex-col gap-0.5">
            {c.recent.slice(0, big ? 5 : 3).map((x, i) => (
              <li key={i} className="flex min-w-0 gap-2"><span className="shrink-0 text-muted-foreground tabular-nums">{timeText(x.t)}</span><span className="overflow-hidden text-ellipsis whitespace-nowrap" title={x.text}>{x.text}</span></li>
            ))}
          </ul>
        </div>
      ) : null}
      {big && (c.shape || points.length) ? <BigMap c={c} /> : null}
    </div>
  );
}

/** カードの右上の形の絵（範囲・外形と、最近の記録の点）。 */
function Sketch({ shape, points }: { shape: string; points: string[] }) {
  const w = 72;
  const h = 52;
  const s = useMemo(() => sketch(shape, points, w, h), [shape, points.join("|")]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!s) return null;
  return (
    <svg className="cardSketch shrink-0 rounded border bg-muted/40" width={w} height={h} viewBox={`0 0 ${w} ${h}`} role="img" aria-label="範囲と最近の記録の位置">
      {s.paths.map((d, i) => <path key={i} d={d} fill="#2563eb33" stroke="#2563eb" strokeWidth={1} />)}
      {s.dots.map(([x, y], i) => <circle key={i} cx={x} cy={y} r={2.2} fill="#dc2626" stroke="#fff" strokeWidth={0.6} />)}
    </svg>
  );
}

/** 1 枚だけのときの地図（背景地図つき）。 */
function BigMap({ c }: { c: MasterCard }) {
  const layers = useMemo((): MiniLayer[] => {
    const out: MiniLayer[] = [];
    if (c.shape) out.push({ key: "shape", title: c.title, columns: ["名前", "SHAPE"], rows: [[c.title, c.shape]], spec: miniSpec(c.title, /^\s*(MULTI)?POINT/i.test(c.shape) ? "point" : "area", "名前", { [c.title]: "#2563eb" }) });
    const recent = c.recent.filter((x) => x.p);
    if (recent.length) {
      out.push({ key: "recent", title: "最近の記録", columns: ["種類", "記録", "日時", "SHAPE"], rows: recent.map((x) => ["最近の記録", x.text, timeText(x.t), x.p]),
        spec: miniSpec("最近の記録", "point", "種類", { 最近の記録: "#dc2626" }) });
    }
    return out;
  }, [c]);
  // 地図を動かす・押すのは、カードを押すのとは別
  return (
    <div className="flex min-h-40 flex-1 flex-col" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      <MiniMap className="min-h-40" layers={layers} fit={`${c.key}|${c.recent.length}`} />
    </div>
  );
}
