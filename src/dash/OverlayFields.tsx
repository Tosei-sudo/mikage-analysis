// 「パネルを追加 ▸ MIKAGE ▸ MIKAGE の重ねるレイヤー」: 重ねる MIKAGE の表と ArcGIS Web マップのレイヤーを選んで地図のパネルを足す。
// 地図のパネルの編集の「MIKAGE の重ねるレイヤーから足す」（1 つずつ）も。表を読むだけの自分の問い（dash/overlays.ts）。
// Web マップは設定ファイルのポータルのもの。このページが ArcGIS から直接読む（dash/webmaps.ts。MIKAGE は道とトークンだけ）。
import { useEffect, useState } from "react";
import { signal } from "@preact/signals-react";
import { status } from "../core/esri.js";
import { tables } from "../ui/sql/state";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Input } from "@/components/ui/input";
import { Check, Note } from "@/components/app";
import { type MapLayer, MAX_LAYERS } from "./model";
import { type OverlayMade, OVERLAYS, overlayLayer, overlayOf } from "./overlays";
import { type WebMapLayer, webMapOverlay } from "./webmap";
import { addTables, itemUrlOf, readWebMap, tableOfUrl } from "./webmaps";
import * as st from "./state";

export const overlayAddOpen = signal(false);

/** 読んだ Web マップ（窓で選ぶレイヤーと、その Web マップ）。 */
export interface WebMapPick {
  url: string;
  title: string;
  layers: WebMapLayer[];
}

/** 重ねるレイヤーの地図のパネルを足す（1 つ目がパネルの問い、ほかは重ねるレイヤー）。web: 選んだ Web マップのレイヤー。 */
export async function addOverlays(ids: string[], web?: WebMapPick): Promise<void> {
  const want = OVERLAYS.filter((x) => ids.includes(x.id));
  await st.learnColumns(want.map((x) => x.table));
  const r = st.resolver();
  const made: (readonly [string, OverlayMade])[] = want.flatMap((x) => { const m = overlayOf(x.id, r); return m ? [[x.id, m] as const] : []; });
  if (web?.layers.length) {
    // Web マップのレイヤーを表（WM_…）にして、ダッシュボードに Web マップを覚える（開くたびに読む）
    addTables(web.title, web.layers);
    st.keepWebMap({ url: web.url, title: web.title });
    web.layers.forEach((l, i) => {
      const t = tableOfUrl(l.url);
      if (t) made.push([`wm${i + 1}`, webMapOverlay(l, t.name)] as const);
    });
  }
  made.splice(MAX_LAYERS + 1);
  if (!made.length) {
    status("重ねる表（画像の評価・不可範囲・建物・イベント…・Web マップのレイヤー）なし", "bad");
    return;
  }
  const [[, first], ...rest] = made;
  const p = st.blankPanel("map");
  st.putPanel({
    ...p, title: "MIKAGE の重ねるレイヤー", data: "", lang: "sql", text: first.text, map: [first.spec], build: null, link: "none",
    ...(rest.length ? { layers: rest.map(([id, m]) => overlayLayer(id, m)) } : {}),
    mapOpts: { popup: true, legend: true, scale: true, follow: false },
    note: web?.layers.length ? `MIKAGE の表と Web マップ「${web.title}」のレイヤー（${made.map(([, m]) => m.title).join("・")}）を、それぞれ MIKAGE・Web マップと同じ色で`
      : `MIKAGE の地図に重ねる表（${made.map(([, m]) => m.title).join("・")}）を MIKAGE と同じ色で`,
  });
  status("「MIKAGE の重ねるレイヤー」を追加（パネルの編集で変更）");
}

/** パネルの編集の「MIKAGE の重ねるレイヤーから足す」: レイヤーを 1 つ。足せなければ理由の文字。 */
export async function overlayPresetLayer(id: string, taken: string[]): Promise<MapLayer | string> {
  const x = OVERLAYS.find((o) => o.id === id);
  if (!x) return "不明なレイヤー";
  await st.learnColumns([x.table]);
  const m = overlayOf(id, st.resolver());
  if (!m) return `設定ファイルに「${x.label}」の表なし`;
  let lid = id;
  for (let n = 2; taken.includes(lid); n++) lid = `${id}${n}`;
  return overlayLayer(lid, m);
}

/** 地図のパネルの編集のレイヤーの欄の「MIKAGE の重ねるレイヤーから足す…」。 */
export function OverlayPresetSelect({ layers, put, disabled, onNote }: { layers: MapLayer[]; put: (l: MapLayer[]) => void; disabled: boolean; onNote: (s: string) => void }) {
  const known = new Set(tables.value.map((t) => t.kind));
  return (
    <NativeSelect size="sm" className="ml-1.5" value="" aria-label="MIKAGE の重ねるレイヤーから足す" disabled={disabled}
      onChange={async (e) => {
        const id = e.target.value;
        if (!id) return;
        onNote("");
        const got = await overlayPresetLayer(id, layers.map((x) => x.id));
        if (typeof got === "string") onNote(got);
        else put([...layers, got]);
      }}>
      <NativeSelectOption value="">MIKAGE の重ねるレイヤーから足す…</NativeSelectOption>
      {OVERLAYS.filter((x) => known.has(x.table)).map((x) => <NativeSelectOption key={x.id} value={x.id}>{x.label}</NativeSelectOption>)}
    </NativeSelect>
  );
}

/** 重ねる MIKAGE の表を選ぶ窓。 */
export function OverlayAddDialog() {
  const open = overlayAddOpen.value;
  const known = new Set(tables.value.map((t) => t.kind));
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [mapText, setMapText] = useState("");
  const [web, setWeb] = useState<WebMapPick | null>(null);
  const [webPicked, setWebPicked] = useState<Set<number>>(new Set());
  const [webNote, setWebNote] = useState("");
  const [reading, setReading] = useState(false);
  useEffect(() => {
    if (open) {
      setPicked(new Set(OVERLAYS.filter((x) => x.shown && known.has(x.table)).map((x) => x.id)));
      setWeb(null);
      setWebPicked(new Set());
      setWebNote("");
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!open) return null;
  const close = () => { overlayAddOpen.value = false; };
  const toggle = (id: string, v: boolean) => setPicked((s) => { const n = new Set(s); if (v) n.add(id); else n.delete(id); return n; });
  const toggleWeb = (i: number, v: boolean) => setWebPicked((s) => { const n = new Set(s); if (v) n.add(i); else n.delete(i); return n; });
  const readMap = async () => {
    setWebNote("");
    setWeb(null);
    setReading(true);
    try {
      const url = itemUrlOf(mapText);
      const m = await readWebMap(url);
      setWeb({ url, title: m.title, layers: m.layers });
      setWebPicked(new Set(m.layers.flatMap((l, i) => (!l.why && l.visible ? [i] : []))));
      if (!m.layers.some((l) => !l.why)) setWebNote("重ねられるレイヤー（フィーチャレイヤー）なし");
    } catch (e) {
      setWebNote(`読めない: ${(e as Error).message}`);
    } finally {
      setReading(false);
    }
  };
  const count = picked.size + webPicked.size;
  return (
    <Dialog open onOpenChange={(v) => { if (!v) close(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>MIKAGE の重ねるレイヤー</DialogTitle>
          <DialogDescription>地図に重ねる MIKAGE の表と Web マップのレイヤーを選ぶ（それぞれ MIKAGE・Web マップと同じ色）。あとからパネルの編集の「レイヤー」で足す・外す</DialogDescription>
        </DialogHeader>
        <div id="overlayPresets" className="flex flex-col gap-1.5">
          {OVERLAYS.map((x) => {
            const ok = known.has(x.table);
            return (
              <Check key={x.id} id={`overlay-${x.id}`} checked={ok && picked.has(x.id)} disabled={!ok} onChange={(v) => toggle(x.id, v)} title={ok ? x.hint : "設定ファイルにこの表なし"}>
                <span className="flex flex-col">
                  <span>{x.label}</span>
                  <span className="text-xs text-muted-foreground">{ok ? x.hint : "設定ファイルにこの表なし"}</span>
                </span>
              </Check>
            );
          })}
        </div>
        <div className="flex flex-col gap-1.5 border-t pt-2">
          <span className="text-sm font-medium">ArcGIS Web マップのレイヤー</span>
          <div className="flex gap-1.5">
            <Input id="overlayWebMap" className="h-8" value={mapText} placeholder="Web マップの URL（アイテムのページ・Map Viewer）か ID"
              aria-label="Web マップの URL か ID" onChange={(e) => setMapText(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && mapText.trim()) void readMap(); }} />
            <Button id="overlayWebMapRead" size="sm" variant="outline" disabled={!mapText.trim() || reading} onClick={() => void readMap()}>読む</Button>
          </div>
          {web ? (
            <div id="overlayWebLayers" className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground">Web マップ「{web.title}」</span>
              {web.layers.map((l, i) => (
                <Check key={i} id={`overlay-wm-${i}`} checked={!l.why && webPicked.has(i)} disabled={Boolean(l.why)} onChange={(v) => toggleWeb(i, v)}
                  title={l.why || l.url}>
                  <span className="flex flex-col">
                    <span>{l.title}</span>
                    <span className="text-xs text-muted-foreground">{l.why || [l.where ? `条件 ${l.where}` : "", l.visible ? "" : "Web マップでは非表示"].filter(Boolean).join("・") || "Web マップと同じ色"}</span>
                  </span>
                </Check>
              ))}
            </div>
          ) : null}
          {webNote ? <Note id="overlayWebNote" className="text-destructive">{webNote}</Note> : null}
        </div>
        <Note>表を読むだけ（期間・選択では絞らない）。点・形を押すと中身が出る。Web マップは設定ファイルのポータルのものを ArcGIS から直接読む</Note>
        <DialogFooter>
          <Button variant="outline" onClick={close}>やめる</Button>
          <Button id="overlayAdd" disabled={!count || busy || count > MAX_LAYERS + 1} title={count > MAX_LAYERS + 1 ? `1 つの地図に ${MAX_LAYERS + 1} つまで` : undefined} onClick={async () => {
            setBusy(true);
            try {
              await addOverlays([...picked], web ? { ...web, layers: web.layers.filter((l, i) => !l.why && webPicked.has(i)) } : undefined);
            } finally { setBusy(false); close(); }
          }}>追加</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
