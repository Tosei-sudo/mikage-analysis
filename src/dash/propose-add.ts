// 「どう見せたい？」で選んだ部品を今のダッシュボードに足す: 生成 AI に見せるデータと部品を今の画面から作り（readAsk）、
// 選んだ部品は「パネルを追加」と同じ関数で、データの項目と値から作る部品は中身を入れて足す（要るデータがなければ先に足す）。
import { effect } from "@preact/signals-react";
import { mikage } from "../core/mikage";
import * as sql from "../ui/sql/state";
import { CAL_PRESETS } from "./calendar";
import { MASTER_CARDS } from "./master-cards";
import { addMasterCard } from "./MasterCards";
import { addImageCards, addSatelliteStatus, addView } from "./mikage-views";
import { type DataDef, MAX_DATA, type ObsKind, type Panel, type TreeMode } from "./model";
import { isObsData } from "./obs";
import { overlayAddOpen } from "./OverlayFields";
import { type ProposePart, type Settings, proposePanel, proposeParts, usedColumns } from "./propose";
import { type AskData, type OwnData, STANDARD, askData, dataFor } from "./propose-data";
import { addQuicklook } from "./quicklook";
import { addSky } from "./SkyMenu";
import * as st from "./state";
import { TL_PRESETS } from "./timeline";
import { addRequestFunnel, addTimeline } from "./TimelineMenu";

/** 生成 AI に見せるもの（窓を開いたときの画面から）。 */
export interface AskLists {
  parts: ProposePart[];
  data: AskData[];
}

const owns = (): OwnData[] => st.layout.peek().data.map((def) => ({ def, columns: st.dataColumns(def.name), kinds: st.dataKinds(def.name) }));

/** 見せるデータと部品（まだ聞いていない表の列を先に確かめる: 設定ファイルの表にない列を見せない）。 */
export async function readAsk(): Promise<AskLists> {
  await st.learnColumns(STANDARD.map((s) => s.kind));
  const tables = sql.tables.peek();
  const data = askData(st.resolver(), owns(), tables);
  return { data, parts: proposeParts({ tables: new Set(tables.map((t) => t.kind)), data, mikage: { on: mikage.on, views: mikage.views, words: mikage.words } }) };
}

/** データを足す（名前が重なれば 2・3 … を付ける）。足せなければ投げる。 */
function addData(made: DataDef): string {
  const l = st.layout.peek();
  if (l.data.length >= MAX_DATA) throw new Error(`データが ${MAX_DATA} 個まで（「データ…」で減らしてから）`);
  let name = made.name;
  for (let n = 2; l.data.some((d) => d.name === name); n++) name = `${made.name}${n}`;
  st.setDataDefs([...l.data, { ...made, name }], l.links);
  return name;
}

/** 観測記録のデータ（在不在の列があるもの。なければ足す）。設定ファイルに表もなければ ""。 */
function obsDataName(data: AskData[]): string {
  const had = st.layout.peek().data.find((d) => isObsData(st.dataColumns(d.name)));
  const d = data.find((x) => x.table === "TBL_OBSERVATION");
  return had?.name ?? (d?.made ? addData(d.made([])) : "");
}

/** データが読めるまで待つ（読めなくても 30 秒で先へ）。 */
function loaded(name: string): Promise<void> {
  return new Promise((done) => {
    let stop = () => {};
    const end = () => { clearTimeout(timer); queueMicrotask(() => stop()); done(); };
    const timer = setTimeout(end, 30_000);
    stop = effect(() => {
      const state = st.dataResults.value[name]?.state;
      if (state && state !== "running") end();
    });
  });
}

/** データの列（まだ読んでいないデータは、元の表の列）。 */
function columnsOf(name: string, d: AskData | undefined, def: DataDef | null): string[] {
  const had = st.dataColumns(name);
  if (had.length) return had;
  // 列を並べた問い（画像カタログ）は、並べた列だけ
  if (def && !/^SELECT (o\.)?\*/i.test(def.text)) return [...def.text.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  const t = sql.tables.peek().find((x) => x.kind === d?.table);
  return [...(t?.columns ?? []).map((c) => c.name), ...(d?.placed && !t?.columns.some((c) => c.name === "SHAPE") ? ["SHAPE"] : [])];
}

/** 部品ごと足す（中身は「パネルを追加」のまま）関数。データの項目と値から作る部品はなし。 */
function whole(part: ProposePart, s: Settings): (() => void | Promise<void>) | null {
  const [kind, id] = part.id.split(":");
  if (kind === "view") return () => addView(id);
  switch (part.id) {
    case "funnel": return addRequestFunnel;
    case "timeline": return () => addTimeline(TL_PRESETS.find((x) => x.label === s.choice)?.id ?? TL_PRESETS[0].id);
    case "calendar": return () => st.addCalendar([CAL_PRESETS.find((x) => x.label === s.choice)?.id ?? CAL_PRESETS[0].id]);
    case "masterCard": return () => addMasterCard((MASTER_CARDS.find((x) => x.label === s.choice) ?? MASTER_CARDS[0]).id);
    case "satStatus": return addSatelliteStatus;
    case "satPositions": return st.addSatellitePositions;
    case "imageCards": return addImageCards;
    case "quicklook": return addQuicklook;
    case "sky": return () => addSky(s.choice === "地図" ? "map" : "table");
    case "overlays": return () => { overlayAddOpen.value = true; };
  }
  return null;
}

/** 中身を人が決めるので、「追加」の代わりに出す窓の名前（なければそのまま足せる）。 */
export const opens = (part: ProposePart): string => ({ overlays: "レイヤーを選択…", text: "文章を入力…" })[part.id] ?? "";

/** 足す前に編集の窓を開けるか（部品ごと足すものは、足してから「編集…」）。 */
export const editable = (part: ProposePart): boolean => !opens(part) && !whole(part, {});

/** 部品と中身のパネル（要るデータを足してから。置き場所は足すときに）。 */
async function panelOf(part: ProposePart, s: Settings, lists: AskLists): Promise<Panel | null> {
  const [kind, id] = part.id.split(":");
  if (kind === "tree") {
    // 絞るデータがまだなければ、観測記録を
    if (!st.layout.peek().data.length) await loaded(addData((lists.data.find((d) => d.table === "TBL_OBSERVATION") ?? lists.data[0]).made!([])));
    return st.blankTree(id as TreeMode);
  }
  if (kind === "obs") {
    const data = obsDataName(lists.data);
    return { ...(id === "map" ? st.blankObsMap() : st.blankObs(id as ObsKind)), data };
  }
  const d = lists.data.find((x) => x.name === s.data);
  if (!d) return proposePanel(part, s, undefined, st.layout.peek().data[0]?.name ?? "", st.blankPanel);
  const { had, add } = dataFor(d, usedColumns(d, s), owns(), st.resolver());
  const name = had || addData(add!);
  return proposePanel(part, s, d, name, st.blankPanel, columnsOf(name, d, add));
}

/** 選んだ部品を足す（edit: 足す前に編集の窓へ）。足したものの題（窓を開いただけなら ""）。 */
export async function addProposed(part: ProposePart, s: Settings, lists: AskLists, edit: boolean): Promise<string> {
  const put = whole(part, s);
  if (put) {
    await put();
    return "";
  }
  const p = await panelOf(part, s, lists);
  if (!p) throw new Error(`「${part.name}」は追加不可（「パネルを追加」の一覧から）`);
  if (edit || opens(part)) {
    st.editorPanel.value = p;
    return "";
  }
  st.putPanel(p);
  return p.title || part.name;
}
