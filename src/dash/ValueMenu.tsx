// 値の右クリックのメニュー（グラフの棒・点、表のマス、数値・ゲージ）: これだけ・これを除く・増減の要因を見る・元の記録を見る・共通の条件に入れる・
// MIKAGE の地図で見る・値をコピー。
import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { status } from "../core/esri";
import { outside } from "../core/look";
import { canShowOnMap } from "../core/mikage";
import { cellText } from "../sql/csv";
import type { Answer } from "../ui/sql/state";
import type { Panel } from "./model";
import { pickRow } from "./Panels";
import { throughValue } from "./drill";
import { valueLabel } from "./AdvancedParts";
import { factorsOf, openFactors } from "./factors-state";
import * as st from "./state";
import { copyText } from "../export/save";
import { panelSource } from "./used";
import { valueText } from "./values";

export interface MenuAt {
  rows: number[];
  /** 押したマスの列（表）。グラフは横軸の列。 */
  column: string;
  x: number;
  y: number;
}

const short = (t: string) => (t.length > 24 ? `${t.slice(0, 24)}…` : t);

/** 右クリックのメニュー（at が null なら出さない）。 */
export function ValueMenu({ p, a, at, onClose }: { p: Panel; a: Answer; at: MenuAt | null; onClose: () => void }) {
  if (!at) return null;
  const r = st.results.value[p.id];
  const ci = at.column ? a.columns.indexOf(at.column) : -1;
  const value = ci >= 0 ? a.rows[at.rows[0]]?.[ci] ?? null : null;
  const text = value === null ? "" : cellText(value);
  const selectable = Boolean(p.data && r?.dims?.length);
  const params = st.params.value;
  const hasShape = a.columns.some((c) => /^SHAPE$/i.test(c)) || Boolean(p.data && st.dataColumns(p.data).some((c) => /^SHAPE$/i.test(c)));
  // 数値・ゲージは、見えているとおりの数と単位で
  const one = p.kind === "number" ? p.number : p.kind === "gauge" ? p.gauge : null;
  const what = one ? `${short(p.title || at.column)} = ${valueText(value, one.factor ?? 1, one.digits ?? null)}${one.unit ? ` ${one.unit}` : ""}`
    : ci >= 0 ? `${at.column} = ${short(text || "（空）")}` : `${at.rows.length.toLocaleString("ja-JP")} 件`;
  const items: ReactNode[] = [];
  // ドリルダウン（押した項目の中を次の段で）・ドリルスルー（押した値で別のダッシュボード）
  if (at.rows.length === 1 && st.drillable(p)) {
    const v = st.drillValue(p, a, at.rows[0]);
    items.push(<DropdownMenuItem key="drill" onSelect={() => st.drillDown(p, v)}>「{short(valueLabel(v))}」の内訳を表示（ドリルダウン）</DropdownMenuItem>);
  }
  if (at.rows.length === 1 && p.through && !st.editing.value) {
    const t = p.through;
    const v = throughValue(t, a.columns, a.rows[at.rows[0]], text);
    const name = st.listing.value?.items.find((x) => x.id === t.dashboard)?.title;
    items.push(
      <DropdownMenuItem key="through" disabled={!v} onSelect={() => void st.openThrough(p, v)}>
        {t.label || (name ? `「${short(name)}」で開く` : "別のダッシュボードで開く")}（:{t.param} ＝ {short(v || "（空）")}）
      </DropdownMenuItem>,
    );
  }
  if (items.length) items.push(<DropdownMenuSeparator key="sep0" />);
  if (selectable) {
    items.push(<DropdownMenuItem key="only" onSelect={() => st.selectRows(p, at.rows)}>この値のみ（他のパネルを絞り込み）</DropdownMenuItem>);
    items.push(<DropdownMenuItem key="not" onSelect={() => st.excludeRows(p, at.rows)}>この値を除外</DropdownMenuItem>);
  } else if (p.pick && !p.data) {
    items.push(<DropdownMenuItem key="pick" onSelect={() => pickRow(p, a, at.rows[0])}>この値で絞り込み（:{p.pick.param}）</DropdownMenuItem>);
  }
  const factors = factorsOf(p, a, at.rows, at.column);
  if (factors) items.push(<DropdownMenuItem key="factors" onSelect={() => openFactors(p, factors)}>増減の要因を表示</DropdownMenuItem>);
  if (p.data) items.push(<DropdownMenuItem key="rec" onSelect={() => st.showRecords(p, selectable ? at.rows : undefined)}>元の記録を表示</DropdownMenuItem>);
  if (ci >= 0 && params.length) {
    items.push(
      <DropdownMenuSub key="param">
        <DropdownMenuSubTrigger>共通の条件に設定</DropdownMenuSubTrigger>
        <DropdownMenuSubContent>
          {params.map((x) => <DropdownMenuItem key={x.name} onSelect={() => st.setValues({ [x.name]: text })}>:{x.name} ＝ {short(text || "（空）")}</DropdownMenuItem>)}
        </DropdownMenuSubContent>
      </DropdownMenuSub>,
    );
  }
  if (hasShape && canShowOnMap()) items.push(<DropdownMenuItem key="map" onSelect={() => void st.showOnMap(p, at.rows)}>MIKAGE の地図で表示</DropdownMenuItem>);
  if (ci >= 0) {
    items.push(
      <DropdownMenuItem key="copy" onSelect={() => {
        copyText(text, panelSource(p)).then(() => status(`「${short(text)}」をコピー`), () => status("コピーに失敗", "warn"));
      }}>値をコピー</DropdownMenuItem>,
    );
  }
  if (!items.length) return null;
  return (
    <DropdownMenu open onOpenChange={(v) => { if (!v) onClose(); }}>
      {createPortal(<DropdownMenuTrigger asChild><span aria-hidden className="pointer-events-none fixed size-0" style={{ left: at.x, top: at.y }} /></DropdownMenuTrigger>, outside())}
      <DropdownMenuContent align="start" className="valueMenu min-w-52">
        <DropdownMenuLabel className="max-w-72 overflow-hidden text-xs text-ellipsis whitespace-nowrap text-muted-foreground">{what}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {items}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** 右クリックの位置を覚える（パネルの中身で使う）。 */
export function useValueMenu(): [MenuAt | null, (at: MenuAt | null) => void] {
  return useState<MenuAt | null>(null);
}

/** パネルの「…」の「増減の要因を見る」（件数・合計を、項目と値を選んで作ったパネル）。 */
export function FactorsItem({ p }: { p: Panel }) {
  const factors = factorsOf(p);
  return factors ? <DropdownMenuItem onSelect={() => openFactors(p, factors)}>増減の要因を表示</DropdownMenuItem> : null;
}

/** 数値・ゲージ（値が 1 つ）の右クリックのメニュー。 */
export function OneValueMenu({ p, a, children }: { p: Panel; a: Answer; children: ReactNode }) {
  const [menu, setMenu] = useValueMenu();
  const spec = p.kind === "gauge" ? p.gauge : p.number;
  const one = Boolean(a.rows.length && spec?.value && a.columns.includes(spec.value));
  return (
    <div className="h-full min-h-0" onContextMenu={one ? (e) => { e.preventDefault(); setMenu({ rows: [0], column: spec!.value, x: e.clientX, y: e.clientY }); } : undefined}>
      {children}
      <ValueMenu p={p} a={a} at={menu} onClose={() => setMenu(null)} />
    </div>
  );
}
