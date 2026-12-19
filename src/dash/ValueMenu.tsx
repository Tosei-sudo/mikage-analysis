// 値の右クリックのメニュー（グラフの棒・点、表のマス）: これだけ・これを除く・元の記録を見る・共通の条件に入れる・MIKAGE の地図で見る・値をコピー。
import { useState, type ReactNode } from "react";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { status } from "../core/esri.js";
import { canShowOnMap } from "../core/mikage";
import { cellText } from "../sql/csv";
import type { Answer } from "../ui/sql/state";
import type { Panel } from "./model";
import { pickRow } from "./Panels";
import * as st from "./state";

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
  const what = ci >= 0 ? `${at.column} = ${short(text || "（空）")}` : `${at.rows.length.toLocaleString("ja-JP")} 件`;
  const items: ReactNode[] = [];
  if (selectable) {
    items.push(<DropdownMenuItem key="only" onSelect={() => st.selectRows(p, at.rows)}>これだけ（ほかのパネルを絞る）</DropdownMenuItem>);
    items.push(<DropdownMenuItem key="not" onSelect={() => st.excludeRows(p, at.rows)}>これを除く</DropdownMenuItem>);
  } else if (p.pick && !p.data) {
    items.push(<DropdownMenuItem key="pick" onSelect={() => pickRow(p, a, at.rows[0])}>これで絞る（:{p.pick.param}）</DropdownMenuItem>);
  }
  if (p.data) items.push(<DropdownMenuItem key="rec" onSelect={() => st.showRecords(p, selectable ? at.rows : undefined)}>元の記録を見る</DropdownMenuItem>);
  if (ci >= 0 && params.length) {
    items.push(
      <DropdownMenuSub key="param">
        <DropdownMenuSubTrigger>共通の条件に入れる</DropdownMenuSubTrigger>
        <DropdownMenuSubContent>
          {params.map((x) => <DropdownMenuItem key={x.name} onSelect={() => st.setValues({ [x.name]: text })}>:{x.name} ＝ {short(text || "（空）")}</DropdownMenuItem>)}
        </DropdownMenuSubContent>
      </DropdownMenuSub>,
    );
  }
  if (hasShape && canShowOnMap()) items.push(<DropdownMenuItem key="map" onSelect={() => void st.showOnMap(p, at.rows)}>MIKAGE の地図で見る</DropdownMenuItem>);
  if (ci >= 0) {
    items.push(
      <DropdownMenuItem key="copy" onSelect={() => {
        navigator.clipboard.writeText(text).then(() => status(`「${short(text)}」をコピー`), () => status("コピーに失敗", "warn"));
      }}>値をコピー</DropdownMenuItem>,
    );
  }
  if (!items.length) return null;
  return (
    <DropdownMenu open onOpenChange={(v) => { if (!v) onClose(); }}>
      <DropdownMenuTrigger asChild>
        <span aria-hidden className="pointer-events-none fixed size-0" style={{ left: at.x, top: at.y }} />
      </DropdownMenuTrigger>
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
