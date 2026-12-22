// 3D マップのパネル: 標高の地面に背景地図を貼り、記録を高さつきで、建物台帳の建物を立体で描く（場面は src/map3d/view.ts）。
// 描く記録・選択の連動は平面の地図のパネルと同じもの（map-inputs.ts）。標高は MIKAGE の設定ファイルの dem。
import { useEffect, useMemo, useRef, useState } from "react";
import { signal } from "@preact/signals-react";
import { Building2Icon, CompassIcon, HouseIcon, ListIcon, LocateFixedIcon, MapIcon, MountainIcon, Rotate3dIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Note } from "@/components/app";
import type { LedgerBuilding } from "../b3d/scene";
import { isDark } from "../core/dark";
import { useLook } from "../core/look";
import { canShowOnMap } from "../core/mikage";
import { Map3d, type Notes, type Seat3d } from "../map3d/view";
import * as ms from "../ui/map/state";
import type { Answer } from "../ui/sql/state";
import { demNote, demNow, heightSource } from "./dem";
import { followExtent } from "./follow";
import { BaseItems, MapLegend, MapNotes, MapPopup, MapTip, useBase } from "./MapParts";
import { useMapInputs } from "./map-inputs";
import { MAP_OPTS, type Panel, UPS } from "./model";
import { recordOf } from "../map/raster";
import type { Hit, LegendGroup, MapInput } from "./panel-map";
import { pickRow } from "./Panels";
import * as st from "./state";

/** パネルのメニューで選んだ高さの強調・建物（ページを開いている間。編集で決め方を変えたら、そちらに従う）。 */
const picked3d = signal<Record<string, { up?: number; buildings?: boolean; over: string }>>({});
/** 作り直すパネルの見ている所（Panels.tsx の seats と同じ決まり）。 */
const seats = new Map<string, { seat: Seat3d; board: number }>();
/** 開いている 3D マップ（パネルの id → 場面。テスト）。 */
export const open3d = new Map<string, Map3d>();

const NO_NOTES: Notes = { base: "", dem: "", buildings: "", credit: "" };

export function Map3dBody({ p, a, r }: { p: Panel; a: Answer; r?: st.PanelResult }) {
  const box = useRef<HTMLDivElement>(null);
  const ctl = useRef<Map3d | null>(null);
  const [broken, setBroken] = useState("");
  const [notes, setNotes] = useState(NO_NOTES);
  const [tip, setTip] = useState<{ text: string; x: number; y: number } | null>(null);
  const [popup, setPopup] = useState<{ hit: Hit | null; building: LedgerBuilding | null; x: number; y: number } | null>(null);
  const [drawn, setDrawn] = useState<{ legend: LegendGroup[]; notes: string[] }>({ legend: [], notes: [] });
  const opts = p.mapOpts ?? MAP_OPTS;
  const [showLegend, setShowLegend] = useState(opts.legend);
  useEffect(() => setShowLegend(opts.legend), [opts.legend]);
  const [baseNow, setBase] = useBase(p);
  const own = p.map3d ?? {};
  const over = JSON.stringify([own.up, own.buildings]);
  const picks = picked3d.value;
  const mine = picks[p.id]?.over === over ? picks[p.id] : undefined;
  const up = mine?.up ?? own.up ?? 1;
  const buildings = mine?.buildings ?? Boolean(own.buildings);
  const editing = st.editing.value;
  /** メニューで変えた: 編集中はパネルの決め方に、見ているだけならこのページだけ。 */
  const choose = (patch: { up?: number; buildings?: boolean }) => {
    if (editing) st.setMap3d(p.id, patch);
    else picked3d.value = { ...picks, [p.id]: { ...mine, ...patch, over } };
  };

  const m = useMapInputs(p, a, r);
  const { inputs, specs, groupPanels, marks, marksKey, anyMarked, picked, multi, rowsAll, fitKey, dataKey, othersKey } = m;
  /** 押した: その記録を選ぶ（Ctrl なしはほかの組の選択を外す）。何もないところは、このパネルの選択を外す。 */
  const pickRef = useRef((_hit: Hit | null, _building: LedgerBuilding | null, _add: boolean, _pixel: [number, number]) => {});
  pickRef.current = (hit, building, add, [x, y]) => {
    setPopup((hit || building) && opts.popup ? { hit, building, x, y } : null);
    const g = hit ? groupPanels.find((q) => q.id === hit.key) : undefined;
    if (!add) for (const o of groupPanels) if (o.data && o !== g && st.selections.peek().some((s) => s.panel === o.id)) st.clearSelection(o.id);
    if (!hit) return;
    if (g?.data) st.selectRows(g, [hit.row], add);
    else if (g === p) pickRow(p, a, hit.row);
  };

  const { dark: panelDark } = useLook();
  const dark = panelDark ?? isDark(st.layout.value.theme);
  const resumed = useRef(false);
  useEffect(() => {
    if (!box.current) return;
    let map: Map3d;
    try {
      map = new Map3d(box.current, {
        onPick: (hit, building, add, pixel) => pickRef.current(hit, building, add, pixel), onHover: (text, x, y) => setTip(text ? { text, x, y } : null),
        onMove: () => setPopup(null), onNotes: setNotes,
      });
    } catch {
      setBroken("このブラウザでは 3D マップを表示不可（WebGL なし）");
      return;
    }
    ctl.current = map;
    open3d.set(p.id, map);
    const board = st.openedAt();
    const had = seats.get(p.id);
    resumed.current = had?.board === board;
    if (had && resumed.current) map.resume(had.seat);
    return () => {
      const seat = map.seat();
      if (seat) {
        const left = { seat, board };
        seats.set(p.id, left);
        window.setTimeout(() => { if (seats.get(p.id) === left) seats.delete(p.id); });
      }
      map.dispose();
      ctl.current = null;
      if (open3d.get(p.id) === map) open3d.delete(p.id);
    };
  }, []);
  useEffect(() => { ctl.current?.setDark(dark); }, [dark]);
  useEffect(() => { ctl.current?.setBase(ms.baseMaps().find((b) => b.id === baseNow) ?? null); }, [baseNow]);
  const dem = demNow();
  const demUrl = own.flat ? "" : dem?.url ?? "";
  useEffect(() => {
    const map = ctl.current;
    if (!map) return;
    if (!demUrl || !dem) {
      map.setHeights(null);
      return;
    }
    let on = true;
    void (async () => {
      try {
        const source = await heightSource(dem);
        if (on) map.setHeights(source);
      } catch (e) {
        if (on) map.setHeights(null, `標高の取得に失敗: ${(e as Error).message}`);
      }
    })();
    return () => { on = false; };
  }, [demUrl]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { ctl.current?.setExaggeration(up); }, [up]);
  useEffect(() => { ctl.current?.setBuildings(buildings); }, [buildings]);
  const startKey = JSON.stringify(own.view ?? null);
  useEffect(() => { ctl.current?.setStart(own.view ?? null); }, [startKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // 表示の部品「MIKAGE と連動」: QGIS の地図の範囲へ
  const fromMikage = followExtent.value;
  useEffect(() => {
    if (fromMikage && !resumed.current) ctl.current?.fitLonLat(fromMikage.box);
    resumed.current = false;
  }, [fromMikage]);
  const last = useRef<MapInput[] | null>(null);
  useEffect(() => {
    if (!ctl.current || (last.current && inputs.length === last.current.length && inputs.every((x, i) => x === last.current![i]))) return;
    last.current = inputs;
    setDrawn(ctl.current.set(inputs, fitKey, dataKey));
    for (const [k, v] of marks) ctl.current.select(k, v);
  });
  useEffect(() => setPopup(null), [fitKey]);
  const followed = useRef(othersKey);
  useEffect(() => {
    if (!opts.follow || !groupPanels.some((g) => g.data) || followed.current === othersKey) return;
    followed.current = othersKey;
    if (!(othersKey && anyMarked && ctl.current?.zoomTo(marks))) ctl.current?.home();
  }, [othersKey, a, marksKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { for (const [k, v] of marks) ctl.current?.select(k, v); }, [marksKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const legend = drawn.legend.filter((g) => g.items.length);
  const from = popup?.hit ? inputs.find((x) => x.key === popup.hit!.key) : undefined;
  const row = from ? recordOf(from, popup!.hit!.row) : null;
  const house = popup?.building;
  if (broken) return <Note className="noWebgl m-auto text-center">{broken}</Note>;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="relative min-h-0 flex-1 overflow-hidden rounded-md border">
        <div ref={box} className="panelMap3d absolute inset-0" />
        <div className="mapTools absolute top-1.5 right-1.5 z-10 flex gap-0.5 rounded-md border bg-card/90 p-0.5 shadow-xs">
          {anyMarked ? (
            <Button variant="ghost" size="icon-xs" title="選んだ記録へ寄せる" aria-label="選んだ記録へ寄せる" onClick={() => ctl.current?.zoomTo(marks)}><LocateFixedIcon /></Button>
          ) : null}
          <Button variant="ghost" size="icon-xs" title={own.view ? "はじめの見え方に戻す" : "全体に戻す（すべての記録が入る範囲）"} aria-label="全体に戻す" disabled={!rowsAll && !own.view} onClick={() => ctl.current?.home()}><HouseIcon /></Button>
          <Button variant="ghost" size="icon-xs" title="北を上に" aria-label="北を上に" onClick={() => ctl.current?.north()}><CompassIcon /></Button>
          <Button variant="ghost" size="icon-xs" title="真上から・斜めからを切り替え（右ドラッグでも回転）" aria-label="真上・斜め" onClick={() => ctl.current?.tilt()}><Rotate3dIcon /></Button>
          <Button variant={buildings ? "secondary" : "ghost"} size="icon-xs" aria-pressed={buildings} title="建物（建物台帳）" aria-label="建物" onClick={() => choose({ buildings: !buildings })}><Building2Icon /></Button>
          {canShowOnMap() && a.rows.length ? (
            <Button variant="ghost" size="icon-xs" title={picked.size ? "選んだ記録を MIKAGE（QGIS）の地図で見る" : "記録を MIKAGE（QGIS）の地図で見る"} aria-label="MIKAGE の地図で見る"
              onClick={() => void st.showOnMap(p, p.data ? undefined : picked.size ? [...picked] : undefined)}><MapIcon /></Button>
          ) : null}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-xs" title="高さの強調・背景地図" aria-label="高さの強調・背景地図"><MountainIcon /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuLabel className="text-xs text-muted-foreground">高さの強調（標高・記録・建物）</DropdownMenuLabel>
              <DropdownMenuRadioGroup value={String(up)} onValueChange={(v) => choose({ up: Number(v) })}>
                {UPS.map((x) => <DropdownMenuRadioItem key={x} value={String(x)}>{x === 1 ? "1 倍（そのまま）" : `${x} 倍`}</DropdownMenuRadioItem>)}
              </DropdownMenuRadioGroup>
              {demNote(dem) && !own.flat ? <DropdownMenuLabel className="max-w-64 text-xs font-normal text-muted-foreground">{demNote(dem)}</DropdownMenuLabel> : null}
              <DropdownMenuSeparator />
              <BaseItems value={baseNow} onChange={setBase} />
              {editing ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => { const v = ctl.current?.view(); if (v) st.setMap3d(p.id, { view: v }); }}>今の見え方を「はじめの見え方」に</DropdownMenuItem>
                  {own.view ? <DropdownMenuCheckboxItem checked onCheckedChange={() => st.setMap3d(p.id, { view: undefined })}>はじめの見え方を固定</DropdownMenuCheckboxItem> : null}
                </>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
          <Button variant={showLegend ? "secondary" : "ghost"} size="icon-xs" aria-pressed={showLegend} title="凡例" aria-label="凡例" disabled={!legend.length}
            onClick={() => setShowLegend(!showLegend)}><ListIcon /></Button>
        </div>
        {showLegend && legend.length ? <MapLegend groups={legend} /> : null}
        <Credit html={notes.credit} />
        {from && row ? <MapPopup columns={row.columns} row={row.row} at={popup!} box={box.current} title={multi ? from.title ?? p.title : p.title} onClose={() => setPopup(null)} />
          : house ? <MapPopup columns={["建物", "ID", "状態", "高さ（m）", "階数"]} row={[house.name, house.id, house.state, house.height, house.levels]} at={popup!} box={box.current} title="建物" onClose={() => setPopup(null)} /> : null}
        <MapTip tip={tip} />
        {typeof specs === "string" && !inputs.length ? <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-3"><Note className="rounded bg-card/90 px-2 py-1">{specs}</Note></div>
          : !rowsAll && p.text.trim() ? <div className="pointer-events-none absolute inset-x-0 bottom-2 flex justify-center"><Note className="noRows rounded bg-card/90 px-2 py-0.5">該当する記録なし（0 件）</Note></div>
            : notes.buildings ? <div className="pointer-events-none absolute inset-x-0 bottom-2 flex justify-center"><Note className="buildingNote rounded bg-card/90 px-2 py-0.5">{notes.buildings}</Note></div> : null}
      </div>
      <MapNotes p={p} m={m} base={notes.base} />
      {notes.dem ? <Note className="demProblem pt-1 text-destructive">{notes.dem}</Note> : null}
      {drawn.notes.map((t) => <Note key={t} className="layerNote pt-1">{t}</Note>)}
    </div>
  );
}

/** 出典（背景地図の出典は設定ファイルの HTML。文字とリンクだけを出す）。 */
function Credit({ html }: { html: string }) {
  const parts = useMemo(() => {
    const body = new DOMParser().parseFromString(html, "text/html").body;
    return [...body.childNodes].map((n) => {
      const href = n instanceof HTMLAnchorElement && /^https?:$/.test(n.protocol) ? n.href : "";
      return { text: n.textContent ?? "", href };
    });
  }, [html]);
  if (!html) return null;
  return (
    <div className="mapCredit absolute right-0 bottom-0 z-[5] max-w-[70%] overflow-hidden rounded-tl bg-card/75 px-1 text-[10px] text-ellipsis whitespace-nowrap text-muted-foreground">
      {parts.map((x, i) => (x.href ? <a key={i} href={x.href} target="_blank" rel="noreferrer" className="underline">{x.text}</a> : <span key={i}>{x.text}</span>))}
    </div>
  );
}
