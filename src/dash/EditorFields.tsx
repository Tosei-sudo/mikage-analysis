// パネルの編集の窓の、種類ごとの欄: 数値（上・中・下の文字・換算・桁・アイコン・色の決まり）・ゲージ・リスト・条件・地図。
import { PlusIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Check, CommitInput, FieldRow, Note } from "@/components/app";
import {
  CELL_OPS, DOCKS, GAUGE_STYLES, MAP_OPTS, MAX_RULES, NUMBER_ICONS, RULE_OPS, SELECTOR_MODES, SELECTOR_STYLES, SUN_MIN, SUN_MOST, TREE_LOOKS, UPS, isAoiSelector, isParamName, isTreeMode, map3dOf, newGauge, newList, newSelector,
  type CellOp, type CellRule, type ColorRule, type Dock, type GaugeSpec, type GaugeStyle, type Map3dOpts, type NumberSpec, type Panel, type RuleOp, type SelectorMode, type SelectorSpec, type SelectorStyle,
  type TreeLook,
} from "./model";
import { demNote, demNow } from "./dem";
import { COLUMN_NAMES, guessColumn, treeSelector } from "./trees";
import { AREA_BY, AREA_GROUPS, EVENT_BY, EVENT_ITEMS, TEAM_BY } from "./places";
import { ORG_BY, type OrgBy } from "./org-select";
import { timeColumnOf } from "./state";
import { listTemplates } from "./RecordPanels";
import { type CardBy, type ObsRole, type ObsSpec, type PresenceUnit, CARD_BYS, PRESENCE_UNITS, obsColumns } from "./obs";
import { selectorValue } from "./SelectorPanel";
import * as ms from "../ui/map/state";
import { Num } from "./views/common";

type Set = (patch: Partial<Panel>) => void;

function ColumnPick({ value, columns, onChange, none, label }: { value: string; columns: string[]; onChange: (v: string) => void; none: string; label: string }) {
  const list = value && !columns.includes(value) ? [value, ...columns] : columns;
  return (
    <NativeSelect size="sm" value={value} aria-label={label} onChange={(e) => onChange(e.target.value)}>
      <NativeSelectOption value="">{none}</NativeSelectOption>
      {list.map((c) => <NativeSelectOption key={c} value={c}>{c}</NativeSelectOption>)}
    </NativeSelect>
  );
}

const numText = (t: string, d: number) => (t.trim() !== "" && Number.isFinite(Number(t)) ? Number(t) : d);

/** 換算と桁（数値・ゲージ）。 */
function Convert({ factor, digits, onChange }: { factor: number; digits: number | null; onChange: (factor: number, digits: number | null) => void }) {
  return (
    <FieldRow label="換算・桁数" note="値に掛ける数（m → km は 0.001、割合 → % は 100）と小数の桁数">
      <span className="inline-flex items-center gap-1 text-xs">×<CommitInput className="h-7 w-24 text-xs" inputMode="decimal" value={factor} aria-label="値に掛ける数" onCommit={(t) => onChange(numText(t, 1) || 1, digits)} /></span>
      <NativeSelect size="sm" value={digits === null ? "" : String(digits)} aria-label="小数の桁数" onChange={(e) => onChange(factor, e.target.value === "" ? null : Number(e.target.value))}>
        <NativeSelectOption value="">桁数: 自動</NativeSelectOption>
        {[0, 1, 2, 3, 4].map((d) => <NativeSelectOption key={d} value={String(d)}>小数 {d} 桁</NativeSelectOption>)}
      </NativeSelect>
    </FieldRow>
  );
}

/** 色（"" はなし）。 */
function ColorPick({ value, onChange, label, fallback }: { value: string; onChange: (v: string) => void; label: string; fallback: string }) {
  return (
    <span className="inline-flex items-center gap-0.5">
      <input type="color" className="h-6 w-8 shrink-0 cursor-pointer rounded border bg-transparent p-0" aria-label={label} value={value || fallback} onChange={(e) => onChange(e.target.value)} />
      {value ? <Button variant="ghost" size="icon-xs" aria-label={`${label}を削除`} onClick={() => onChange("")}><XIcon /></Button> : null}
    </span>
  );
}

// ---- 数値 -------------------------------------------------------------------------------------------

export function NumberFields({ p, set, columns, built }: { p: Panel; set: Set; columns: string[]; built: boolean }) {
  const n: NumberSpec = p.number ?? { value: "", reference: "", unit: "" };
  const put = (patch: Partial<NumberSpec>) => set({ number: { ...n, ...patch } });
  const rules = n.rules ?? [];
  const setRule = (i: number, patch: Partial<ColorRule>) => put({ rules: rules.map((r, k) => (k === i ? { ...r, ...patch } : r)) });
  return (
    <>
      {!built ? (
        <>
          <FieldRow label="値" note="1 行目のこの列の値（なしの場合は行数）">
            <ColumnPick value={n.value} columns={columns} none="行数" label="値の列" onChange={(v) => put({ value: v })} />
          </FieldRow>
          <FieldRow label="比べる値" note="1 行目のこの列の値との差を下に表示">
            <ColumnPick value={n.reference} columns={columns} none="なし" label="比べる値の列" onChange={(v) => put({ reference: v })} />
          </FieldRow>
        </>
      ) : null}
      <FieldRow label="単位">
        <Input className="h-8 w-28" value={n.unit} aria-label="単位" onChange={(e) => put({ unit: e.target.value })} />
        <NativeSelect size="sm" value={n.icon ?? ""} aria-label="アイコン" onChange={(e) => put({ icon: e.target.value || undefined })}>
          {NUMBER_ICONS.map(([k, l]) => <NativeSelectOption key={k} value={k}>アイコン: {l}</NativeSelectOption>)}
        </NativeSelect>
      </FieldRow>
      <Convert factor={n.factor ?? 1} digits={n.digits ?? null} onChange={(factor, digits) => put({ factor: factor === 1 ? undefined : factor, digits })} />
      <FieldRow label="上・中・下" note={<>{"{値}・{比べる値}・{差}・{比}・{行数}・{全体}・{列名}"} を差し込み（空欄なら既定の表示）</>}>
        <Input className="h-7 text-xs" value={n.top ?? ""} placeholder="上の文字（例: 今日の記録）" aria-label="上の文字" onChange={(e) => put({ top: e.target.value || undefined })} />
        <Input className="h-7 text-xs" value={n.middle ?? ""} placeholder={`中の文字（既定: {値}${n.unit ? ` ${n.unit}` : ""}）`} aria-label="中の文字" onChange={(e) => put({ middle: e.target.value || undefined })} />
        <Input className="h-7 text-xs" value={n.bottom ?? ""} placeholder="下の文字（例: 前日 {比べる値}（{差}））" aria-label="下の文字" onChange={(e) => put({ bottom: e.target.value || undefined })} />
      </FieldRow>
      <FieldRow label="色のルール" note="上から順に判定し、最初に該当したものの色（値・差は換算後）">
        <div className="flex w-full flex-col gap-1">
          {rules.map((r, i) => (
            <div key={i} className="flex flex-wrap items-center gap-1">
              <NativeSelect size="sm" value={r.on} aria-label="比較の対象" onChange={(e) => setRule(i, { on: e.target.value as ColorRule["on"] })}>
                <NativeSelectOption value="value">値が</NativeSelectOption>
                <NativeSelectOption value="diff">差が</NativeSelectOption>
              </NativeSelect>
              <NativeSelect size="sm" value={r.op} aria-label="比較方法" onChange={(e) => setRule(i, { op: e.target.value as RuleOp })}>
                {RULE_OPS.map((o) => <NativeSelectOption key={o} value={o}>{o}</NativeSelectOption>)}
              </NativeSelect>
              <CommitInput className="h-7 w-20 text-xs" inputMode="decimal" value={r.value} aria-label="比較する数" onCommit={(t) => setRule(i, { value: numText(t, r.value) })} />
              <span className="text-xs text-muted-foreground">文字</span><ColorPick value={r.color} label="文字の色" fallback="#c22b2b" onChange={(c) => setRule(i, { color: c })} />
              <span className="text-xs text-muted-foreground">背景</span><ColorPick value={r.background} label="背景の色" fallback="#fde2e2" onChange={(c) => setRule(i, { background: c })} />
              <Button variant="ghost" size="icon-xs" aria-label="このルールを削除" onClick={() => put({ rules: rules.filter((_r, k) => k !== i) })}><XIcon /></Button>
            </div>
          ))}
          {rules.length < MAX_RULES ? (
            <Button variant="outline" size="xs" className="self-start" onClick={() => put({ rules: [...rules, { on: "value", op: ">=", value: 0, color: "#c22b2b", background: "" }] })}><PlusIcon />ルールを追加</Button>
          ) : null}
        </div>
      </FieldRow>
    </>
  );
}

// ---- ゲージ -----------------------------------------------------------------------------------------

export function GaugeFields({ p, set, columns, built }: { p: Panel; set: Set; columns: string[]; built: boolean }) {
  const g: GaugeSpec = p.gauge ?? newGauge();
  const put = (patch: Partial<GaugeSpec>) => set({ gauge: { ...g, ...patch } });
  return (
    <>
      {!built ? (
        <FieldRow label="値" note="1 行目のこの列の値（なしの場合は行数）">
          <ColumnPick value={g.value} columns={columns} none="行数" label="値の列" onChange={(v) => put({ value: v })} />
        </FieldRow>
      ) : null}
      <FieldRow label="範囲" note="最大の列は 1 行目の値（目標・上限の列）">
        <span className="inline-flex items-center gap-1 text-xs">最小<CommitInput className="h-7 w-20 text-xs" inputMode="decimal" value={g.min} aria-label="最小" onCommit={(t) => put({ min: numText(t, g.min) })} /></span>
        <span className="inline-flex items-center gap-1 text-xs">最大<CommitInput className="h-7 w-20 text-xs" inputMode="decimal" value={g.max} aria-label="最大" disabled={Boolean(g.maxColumn)} onCommit={(t) => put({ max: numText(t, g.max) })} /></span>
        {!built ? <ColumnPick value={g.maxColumn} columns={columns} none="最大の列: なし" label="最大の列" onChange={(v) => put({ maxColumn: v })} /> : null}
      </FieldRow>
      <FieldRow label="表示方法">
        <NativeSelect size="sm" value={g.style} aria-label="ゲージの表示方法" onChange={(e) => put({ style: e.target.value as GaugeStyle })}>
          {GAUGE_STYLES.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
        </NativeSelect>
        <Input className="h-7 w-24 text-xs" value={g.unit} placeholder="単位" aria-label="単位" onChange={(e) => put({ unit: e.target.value })} />
      </FieldRow>
      <Convert factor={g.factor} digits={g.digits} onChange={(factor, digits) => put({ factor, digits })} />
      <FieldRow label="色の帯" note="値がこの数まで → この色（小さい順。なしの場合は主の色）">
        <div className="flex w-full flex-col gap-1">
          {g.bands.map((b, i) => (
            <div key={i} className="flex items-center gap-1 text-xs">
              〜<CommitInput className="h-7 w-20 text-xs" inputMode="decimal" value={b.to} aria-label="この数まで" onCommit={(t) => put({ bands: g.bands.map((x, k) => (k === i ? { ...x, to: numText(t, x.to) } : x)).sort((a, c) => a.to - c.to) })} />
              <input type="color" className="h-6 w-8 cursor-pointer rounded border bg-transparent p-0" aria-label="帯の色" value={b.color} onChange={(e) => put({ bands: g.bands.map((x, k) => (k === i ? { ...x, color: e.target.value } : x)) })} />
              <Button variant="ghost" size="icon-xs" aria-label="この帯を削除" onClick={() => put({ bands: g.bands.filter((_x, k) => k !== i) })}><XIcon /></Button>
            </div>
          ))}
          {g.bands.length < MAX_RULES ? (
            <Button variant="outline" size="xs" className="self-start" onClick={() => {
              const last = g.bands[g.bands.length - 1]?.to ?? g.min;
              const next = Math.min(g.max, last + (g.max - g.min) / 3);
              put({ bands: [...g.bands, { to: Number(next.toPrecision(6)), color: ["#2f9e44", "#f08c00", "#e03131"][g.bands.length % 3] }] });
            }}><PlusIcon />帯を追加</Button>
          ) : null}
        </div>
      </FieldRow>
    </>
  );
}

// ---- リスト -----------------------------------------------------------------------------------------

export function ListFields({ p, set, columns }: { p: Panel; set: Set; columns: string[] }) {
  const l = p.list ?? newList();
  const put = (patch: Partial<typeof l>) => set({ list: { ...l, ...patch } });
  const [line, sub] = listTemplates(columns);
  return (
    <FieldRow label="行の文字" note={<>{"{列名}"} を差し込み（空欄なら先頭の列と次の 2 列）{columns.length ? `。列: ${columns.filter((c) => !/^SHAPE$/i.test(c)).slice(0, 12).join("・")}` : ""}</>}>
      <Input className="h-7 text-xs" value={l.line} placeholder={line || "1 行目（例: {種類}）"} aria-label="1 行目の文字" onChange={(e) => put({ line: e.target.value })} />
      <Input className="h-7 text-xs" value={l.sub} placeholder={sub || "2 行目（例: {撮像日時}・{記録者}）"} aria-label="2 行目の文字" onChange={(e) => put({ sub: e.target.value })} />
      <Check checked={l.search} onChange={(v) => put({ search: v })}>検索欄</Check>
    </FieldRow>
  );
}

// ---- 地図 -------------------------------------------------------------------------------------------

/** 3D マップだけの欄: 標高・高さの強調・建物・はじめの見え方。 */
function Map3dFields({ p, set }: { p: Panel; set: Set }) {
  const o = p.map3d ?? {};
  const put = (patch: Partial<Map3dOpts>) => set({ map3d: map3dOf({ ...o, ...patch }) });
  return (
    <>
      <Check checked={!o.flat} onChange={(v) => put({ flat: !v })}>標高の起伏を付ける</Check>
      <Check checked={Boolean(o.buildings)} onChange={(v) => put({ buildings: v })}>建物を立体で表示（建物台帳）</Check>
      <NativeSelect size="sm" value={String(o.up ?? 1)} aria-label="高さの強調" onChange={(e) => put({ up: Number(e.target.value) })}>
        {UPS.map((x) => <NativeSelectOption key={x} value={String(x)}>高さの強調: {x === 1 ? "なし" : `${x} 倍`}</NativeSelectOption>)}
        {o.up && !(UPS as readonly number[]).includes(o.up) ? <NativeSelectOption value={String(o.up)}>高さの強調: {o.up} 倍</NativeSelectOption> : null}
      </NativeSelect>
      {o.view ? <Check checked onChange={() => put({ view: undefined })}>初期の表示を固定（チェックを外すと、すべての記録が入る範囲）</Check> : null}
    </>
  );
}

export function MapOptsFields({ p, set }: { p: Panel; set: Set }) {
  const o = p.mapOpts ?? MAP_OPTS;
  const tall = p.kind === "map3d";
  return (
    <FieldRow label={tall ? "3D マップ" : "地図"} note={tall ? <>ドラッグで移動・右ドラッグで回転・ホイールで拡大縮小（縮小すると地球儀）。初期の表示は、編集中にパネルのメニュー（山の印）から設定{demNote(demNow()) ? <>。{demNote(demNow())}</> : null}</> : undefined}>
      <Check checked={o.popup} onChange={(v) => set({ mapOpts: { ...o, popup: v } })}>押すと記録の属性を表示</Check>
      <Check checked={o.legend} onChange={(v) => set({ mapOpts: { ...o, legend: v } })}>凡例を表示</Check>
      {tall ? null : <Check checked={Boolean(o.scale)} onChange={(v) => set({ mapOpts: { ...o, scale: v } })}>縮尺を表示</Check>}
      {p.data ? <Check checked={Boolean(o.follow)} onChange={(v) => set({ mapOpts: { ...o, follow: v } })}>他のパネルで選択した記録へ移動して強調表示</Check> : null}
      <span className="flex items-center gap-1.5">
        <Check checked={o.sun !== undefined} onChange={(v) => set({ mapOpts: { ...o, sun: v ? SUN_MIN : undefined } })}>日照域を重ねる</Check>
        {o.sun === undefined ? null : <>
          <Note>太陽高度</Note>
          <Num value={o.sun} min={0} max={SUN_MOST} step="1" width="w-16" label="日照域の太陽高度の下限（度）" onChange={(v) => set({ mapOpts: { ...o, sun: v } })} />
          <Note>° 以上</Note>
        </>}
      </span>
      {tall ? <Map3dFields p={p} set={set} /> : <Check checked={Boolean(o.extent)} onChange={(v) => set({ mapOpts: { ...o, extent: v } })}>最初から表示範囲で絞り込む（他のパネルを、表示範囲の記録のみに絞り込み）</Check>}
      <NativeSelect size="sm" value={o.base ?? ""} aria-label="背景地図" onChange={(e) => set({ mapOpts: { ...o, base: e.target.value } })}>
        <NativeSelectOption value="">背景地図: 「SQL・地図」と同じ</NativeSelectOption>
        {ms.baseMaps().map((b) => <NativeSelectOption key={b.id} value={b.id}>背景地図: {b.label}</NativeSelectOption>)}
      </NativeSelect>
    </FieldRow>
  );
}

// ---- 条件 -------------------------------------------------------------------------------------------

/** イベントの紐付けの列の見当（項目の種類ごと）。 */
const ITEM_COLUMNS: Record<string, readonly string[]> = { observation: COLUMN_NAMES.record, image: COLUMN_NAMES.image, request: COLUMN_NAMES.request, building: COLUMN_NAMES.building };

/** 地域・チーム・人・イベントの欄。 */
function PlaceFields({ p, s, put, columns }: { p: Panel; s: SelectorSpec; put: (patch: Partial<SelectorSpec>) => void; columns: string[] }) {
  const all = <Check checked={Boolean(s.all)} onChange={(v) => put({ all: v || undefined })}>{s.mode === "area" ? "データにない地域も表示" : s.mode === "team" ? "データにないチーム・人も表示" : "データにないイベントも表示"}</Check>;
  if (s.mode === "area" && s.by === "aoi") {
    return (
      <FieldRow label="地域の列" note="共有の関心地域・管理番号リスト・個人の関心地域と地点・地図で描いた形から選択し、一部でも重なる記録に絞り込み。位置（SHAPE・経度と緯度・地域の列）のあるデータはすべて対象。位置のないデータは、結合する列でたどって最も近い、位置のあるデータから判定">
        <NativeSelect size="sm" value="aoi" aria-label="地域の列の内容" onChange={(e) => put({ ...treeSelector("area", columns, { column: s.column }), by: e.target.value, initial: null })}>
          {AREA_BY.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
        </NativeSelect>
      </FieldRow>
    );
  }
  if (s.mode === "area") {
    return (
      <>
        <FieldRow label="地域の列" note="観測記録の NAMED_AREA_OBJECTID・撮像依頼の NAMED_AREA_ID・地名の列、または形状（SHAPE: 地域の範囲と重なる記録）。上位の地域・国・カテゴリーを選択すると、その下の地域をすべて含む">
          <ColumnPick value={s.column} columns={columns} none="列を選択" label="地域の列" onChange={(v) => put({ column: v })} />
          <NativeSelect size="sm" value={s.by ?? "id"} aria-label="地域の列の内容" onChange={(e) => put(e.target.value === "aoi" ? { by: "aoi", initial: null, all: undefined } : { by: e.target.value })}>
            {AREA_BY.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
          </NativeSelect>
        </FieldRow>
        <FieldRow label="表示方法" note="MIKAGE の「関心地域・地点」の「共有」の一覧と同じ分け方。上部に「リスト」を表示（管理番号リストがある場合）: 選択したリストの地域に絞り込み">
          <NativeSelect size="sm" value={s.group ?? "parent"} aria-label="地域の表示方法" onChange={(e) => put({ group: e.target.value })}>
            {AREA_GROUPS.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
          </NativeSelect>
        </FieldRow>
        <FieldRow label="表示の対象" note="地名・共有の関心地域（地名のレイヤー）・カテゴリー・国。停止中の地域に「停止中」">{all}</FieldRow>
      </>
    );
  }
  if (s.mode === "team") {
    return (
      <>
        <FieldRow label="チーム・人の列" note="チームの列（REQUEST_GROUP など）か、人の列（記録者 OBSERVER・作成者 CREATED_USER など。記録者名も同じ人として照合）。チームを選択すると、下のチームとメンバーも含む">
          <ColumnPick value={s.column} columns={columns} none="列を選択" label="チーム・人の列" onChange={(v) => put({ column: v, by: guessColumn([v], COLUMN_NAMES.person) ? "person" : guessColumn([v], COLUMN_NAMES.team) ? "team" : s.by })} />
          <NativeSelect size="sm" value={s.by ?? "team"} aria-label="チーム・人の列の内容" onChange={(e) => put({ by: e.target.value })}>
            {TEAM_BY.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
          </NativeSelect>
        </FieldRow>
        <FieldRow label="表示の対象" note="チームの表の並び順。人の列の場合は、チームの下にメンバーを表示（2 つのチームに所属する人は両方に表示）">{all}</FieldRow>
      </>
    );
  }
  const by = s.by ?? "link";
  const time = s.time ?? "";
  const linkColumn = (item: string) => guessColumn(columns, ITEM_COLUMNS[item] ?? []);
  return (
    <>
      <FieldRow label="絞り込み方法" note="紐付けた項目: MIKAGE の「イベント」に登録した画像・観測記録などの ID。期間と範囲: 日時がイベントの期間内で、形がイベントの範囲と重なるもの（範囲のないイベントは期間のみ）">
        <NativeSelect size="sm" value={by} aria-label="イベントの絞り込み方法" onChange={(e) => {
          const next = e.target.value;
          const t = time || timeColumnOf(p.data);
          put({ by: next, ...(t ? { time: t } : {}), column: next === "period" ? t : (s.by === "period" ? linkColumn(s.item ?? "observation") : s.column) || linkColumn(s.item ?? "observation") });
        }}>
          {EVENT_BY.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
        </NativeSelect>
      </FieldRow>
      {by !== "period" ? (
        <FieldRow label="紐付けの列" note="イベントに登録した項目の ID の列と、その種類">
          <ColumnPick value={s.column} columns={columns} none="列を選択" label="紐付けの列" onChange={(v) => put({ column: v })} />
          <NativeSelect size="sm" value={s.item ?? "observation"} aria-label="紐付けの項目の種類" onChange={(e) => put({ item: e.target.value, column: linkColumn(e.target.value) || s.column })}>
            {EVENT_ITEMS.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
          </NativeSelect>
        </FieldRow>
      ) : null}
      {by !== "link" ? (
        <FieldRow label="日時の列・形の列" note="日時の列の日がイベントの期間内（開始〜終了。終了がなければ現在まで）で、形の列がイベントの範囲と重なるもの">
          <ColumnPick value={time} columns={columns} none="列を選択" label="日時の列" onChange={(v) => put({ time: v || undefined, ...(by === "period" ? { column: v } : {}) })} />
          <ColumnPick value={s.shape ?? ""} columns={columns} none="形で判定しない" label="形の列" onChange={(v) => put({ shape: v || undefined })} />
        </FieldRow>
      ) : null}
      <FieldRow label="表示の対象" note="種別 ▸ イベント（対応中が先、開始の新しい順）。対応中のイベントに「対応中」を表示">{all}</FieldRow>
    </>
  );
}

/** 条件「組織」: 組織の列（組織 ID）か、組織の持つもの（分類の列・個体の列。対象物・記録の列は名前で見当）。 */
function OrgFields({ p, s, put, columns }: { p: Panel; s: SelectorSpec; put: (patch: Partial<SelectorSpec>) => void; columns: string[] }) {
  const by = (s.by ?? "org") as OrgBy;
  return (
    <>
      <FieldRow label="絞り込み方法" note="組織の列: 組織の紐付け・組織台帳のように組織 ID の列があるデータ。組織の持つもの: 観測記録のように分類の列があるデータで、組織に紐付けた分類とその下（下で他の組織に紐付けた分類は除外）・個体・対象物・記録（観測記録ドックの「組織」と同じ。紐付けの期間は日時の列で判定）。どちらも選択した組織の下の組織を含む">
        <NativeSelect size="sm" value={by} aria-label="組織の絞り込み方法" onChange={(e) => {
          const next = e.target.value as OrgBy;
          const column = next === "org" ? guessColumn(columns, COLUMN_NAMES.org) : guessColumn(columns, COLUMN_NAMES.taxonomy);
          const member = next === "holding" ? guessColumn(columns, COLUMN_NAMES.member) : "";
          put({ by: next, column: column || s.column, member: member || undefined, initial: null });
        }}>
          {ORG_BY.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
        </NativeSelect>
      </FieldRow>
      <FieldRow label={by === "org" ? "組織の列" : "分類の列・個体の列"} note={by === "org" ? "組織 ID（ORG_ID）の列" : "「船舶 > 支援船」の形の分類の列と、個体 ID（MEMBER_ID）の列"}>
        <ColumnPick value={s.column} columns={columns} none="列を選択" label={by === "org" ? "組織の列" : "分類の列"} onChange={(v) => put({ column: v })} />
        {by === "holding" ? <ColumnPick value={s.member ?? ""} columns={columns} none="なし" label="個体の列" onChange={(v) => put({ member: v || undefined })} /> : null}
      </FieldRow>
      <FieldRow label="表示の対象" note="組織台帳の階層（組織 ▸ 下の組織、表示順）。組織の持つものの場合は、件数のない組織も表示">
        <Check checked={Boolean(s.all)} onChange={(v) => put({ all: v || undefined })}>データにない組織も表示</Check>
      </FieldRow>
      {!p.data ? <Note className="text-destructive">元のデータを選択（この条件はデータを絞り込み）</Note> : null}
    </>
  );
}

function TreeFields({ p, s, put, columns }: { p: Panel; s: SelectorSpec; put: (patch: Partial<SelectorSpec>) => void; columns: string[] }) {
  if (s.mode === "org") return <OrgFields p={p} s={s} put={put} columns={columns} />;
  if (s.mode === "area" || s.mode === "team" || s.mode === "event") {
    return (
      <>
        <PlaceFields p={p} s={s} put={put} columns={columns} />
        {!p.data ? <Note className="text-destructive">元のデータを選択（この条件はデータを絞り込み）</Note> : null}
      </>
    );
  }
  const tax = s.mode === "taxonomy";
  return (
    <>
      <FieldRow label={tax ? "分類の列" : "衛星の列"} note={tax ? "観測記録の種別のように「船舶 > 支援船」の形の列。選択した分類と、その下のすべてで絞り込み" : "衛星名・センサーの列。衛星名の対応表の別名も同じ衛星として絞り込み"}>
        <ColumnPick value={s.column} columns={columns} none="列を選択" label={tax ? "分類の列" : "衛星の列"} onChange={(v) => put({ column: v })} />
      </FieldRow>
      {tax ? (
        <FieldRow label="個体の列" note="個体 ID（MEMBER_ID）の列。指定すると分類の下に個体（艦名・機番）を表示し、個体でも絞り込み可能">
          <ColumnPick value={s.member ?? ""} columns={columns} none="なし" label="個体の列" onChange={(v) => put({ member: v || undefined, memberName: v ? s.memberName || guessColumn(columns, COLUMN_NAMES.memberName) || undefined : undefined })} />
          {s.member ? <ColumnPick value={s.memberName ?? ""} columns={columns} none="名前の列なし" label="個体の名前の列" onChange={(v) => put({ memberName: v || undefined })} /> : null}
        </FieldRow>
      ) : null}
      {tax ? (
        <FieldRow label="表示方法" note="どちらも上部に「組織」を表示（組織台帳の紐付けがある場合）: 選択した組織（とその下）の分類・個体に絞り込み">
          <NativeSelect size="sm" value={s.look ?? "tree"} aria-label="分類の表示方法" onChange={(e) => { const look = e.target.value as TreeLook; put({ look, multiple: look === "tree", initial: null }); }}>
            {TREE_LOOKS.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
          </NativeSelect>
        </FieldRow>
      ) : null}
      <FieldRow label="表示の対象" note={tax ? "分類体系（MIKAGE の分類の表・個体の表）の並び順。表がなければデータの値から作成" : "種別（光学・SAR・IR）▸ 衛星シリーズ ▸ 衛星。衛星カタログがなければデータの値の一覧。障害の衛星に「障害」「障害予定」を表示"}>
        <Check checked={Boolean(s.all)} onChange={(v) => put({ all: v || undefined })}>{tax ? "データにない分類・個体も表示" : "データにない衛星も表示"}</Check>
      </FieldRow>
      {!p.data ? <Note className="text-destructive">元のデータを選択（分類・衛星の条件はデータを絞り込み）</Note> : null}
    </>
  );
}

export function SelectorFields({ p, set, columns }: { p: Panel; set: Set; columns: string[] }) {
  const s = p.selector ?? newSelector();
  const put = (patch: Partial<typeof s>) => {
    if (isTreeMode(patch.mode ?? s.mode)) {
      set({ selector: { ...s, ...patch, param: "", param2: "" } });
      return;
    }
    const next = { ...s, ...patch };
    // 共通の条件に入れるとき・範囲は 1 つだけ。チェックの一覧は複数
    if (next.param || next.mode !== "list") next.multiple = false;
    else if (next.style === "checks") next.multiple = true;
    set({ selector: next });
  };
  const target = s.param ? "param" : "data";
  const current = selectorValue(p);
  return (
    <>
      <FieldRow label="指定方法">
        <NativeSelect size="sm" value={s.mode} aria-label="条件の指定方法" onChange={(e) => {
          const mode = e.target.value as SelectorMode;
          if (isTreeMode(mode)) set({ selector: treeSelector(mode, columns, { column: s.column }, p.data ? timeColumnOf(p.data) : "") });
          else put({ mode, style: "dropdown", initial: null, multiple: false, member: undefined, memberName: undefined, look: undefined, all: undefined, by: undefined, group: undefined, item: undefined, time: undefined, shape: undefined });
        }}>
          {SELECTOR_MODES.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
        </NativeSelect>
        {s.mode === "list" ? (
          <NativeSelect size="sm" value={s.style} aria-label="一覧の表示方法" onChange={(e) => {
            const style = e.target.value as SelectorStyle;
            put({ style, multiple: style === "checks" ? !s.param : style === "buttons" ? s.multiple && !s.param : false });
          }}>
            {SELECTOR_STYLES.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
          </NativeSelect>
        ) : null}
        {s.mode === "list" && s.style === "buttons" && !s.param ? <Check checked={s.multiple} onChange={(v) => put({ multiple: v })}>複数選択</Check> : null}
      </FieldRow>
      {isTreeMode(s.mode) ? <TreeFields p={p} s={s} put={put} columns={columns} /> : <PlainFields p={p} s={s} put={put} columns={columns} />}
      {isTreeMode(s.mode) || target === "data" ? (
        <FieldRow label="開いたとき" note={s.initial ? "保存すると、開いたときにこの値で絞り込み" : "選択中の値を、開いたときの値に設定"}>
          <Button variant="outline" size="xs" disabled={!current} onClick={() => put({ initial: current })}>現在の値に設定</Button>
          {s.initial ? <Button variant="ghost" size="xs" onClick={() => put({ initial: null })}>設定を解除</Button> : null}
        </FieldRow>
      ) : null}
      <FieldRow label="配置場所">
        <NativeSelect size="sm" value={p.dock ?? ""} aria-label="配置場所" onChange={(e) => set({ dock: e.target.value as Dock })}>
          {DOCKS.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
        </NativeSelect>
      </FieldRow>
    </>
  );
}

/** 一覧から選ぶ・数の範囲・日付の範囲の欄（列・決めた候補・入れる先）。 */
function PlainFields({ p, s, put, columns }: { p: Panel; s: SelectorSpec; put: (patch: Partial<SelectorSpec>) => void; columns: string[] }) {
  const target = s.param ? "param" : "data";
  const paramOk = !s.param || isParamName(s.param);
  const param2Ok = !s.param2 || isParamName(s.param2);
  return (
    <>
      <FieldRow label="列" note={p.data ? `データ「${p.data}」のこの列の値で${s.mode === "list" ? "候補を表示し、" : "範囲を取得し、"}絞り込み` : "問いの結果のこの列の値を候補に使用（なしの場合は 1 列目）"}>
        <ColumnPick value={s.column} columns={columns} none={p.data ? "列を選択" : "1 列目"} label="条件の列" onChange={(v) => put({ column: v })} />
      </FieldRow>
      {s.mode === "list" ? (
        <FieldRow label="固定の候補" note="1 行に 1 つ（空欄ならデータ・問いの値）">
          <textarea className="min-h-14 w-full rounded-md border bg-transparent px-2 py-1 text-xs" value={s.values.join("\n")} aria-label="固定の候補"
            onChange={(e) => put({ values: e.target.value.split(/\r?\n/).map((x) => x.trim()).filter(Boolean) })} />
        </FieldRow>
      ) : null}
      <FieldRow label="反映先" note={target === "data" ? "データを絞り込み（他のパネルは選択と同様に、絞り込み・強調）" : `共通の条件に設定（問いの :名前 で使用${s.mode === "date" ? "。日付は YYYY-MM-DD" : ""}）`}>
        <NativeSelect size="sm" value={target} aria-label="反映先" onChange={(e) => put(e.target.value === "data" ? { param: "", param2: "" } : { param: s.param || (s.mode === "date" ? "開始" : s.mode === "number" ? "下限" : "値"), param2: s.mode === "date" ? "終了" : s.mode === "number" ? "上限" : "" })}>
          <NativeSelectOption value="data" disabled={!p.data}>データを絞り込み</NativeSelectOption>
          <NativeSelectOption value="param">共通の条件（:名前）</NativeSelectOption>
        </NativeSelect>
        {s.param || target === "param" ? (
          <span className="inline-flex items-center gap-1 text-xs">:
            <Input className="h-7 w-24 text-xs" value={s.param} aria-label={s.mode === "list" ? "反映先の :名前" : "下限の :名前"} aria-invalid={!paramOk} onChange={(e) => put({ param: e.target.value.trim() })} />
            {s.mode !== "list" ? <>〜 :<Input className="h-7 w-24 text-xs" value={s.param2} aria-label="上限の :名前" aria-invalid={!param2Ok} onChange={(e) => put({ param2: e.target.value.trim() })} /></> : null}
          </span>
        ) : null}
      </FieldRow>
      {!paramOk || !param2Ok ? <Note className="text-destructive">:名前 は文字で始め、文字・数字・_ のみ使用可能</Note> : null}
    </>
  );
}

/** 条件のパネルの決め方が使えるか（:名前 の形・データを絞るなら列）。 */
export function selectorOk(p: Panel): boolean {
  const s = p.selector;
  if (!s) return true;
  if (isAoiSelector(s)) return Boolean(p.data);
  if (isTreeMode(s.mode)) return Boolean(p.data && s.column && (s.mode !== "event" || s.by === "link" || s.time));
  if (s.param && !isParamName(s.param)) return false;
  if (s.param2 && !isParamName(s.param2)) return false;
  if (!s.param && !p.data) return false;
  return true;
}

// ---- 色のルール（表・グラフ・地図） ------------------------------------------------------------------------

/** 列の値で色を決める（式なし）。表は行全体かマス、グラフは棒・点、地図は記録の色。 */
export function RulesFields({ p, set, columns }: { p: Panel; set: Set; columns: string[] }) {
  const rules = p.rules ?? [];
  const put = (next: CellRule[]) => set({ rules: next.length ? next : undefined });
  const setRule = (i: number, patch: Partial<CellRule>) => put(rules.map((r, k) => (k === i ? { ...r, ...patch } : r)));
  const cols = columns.filter((c) => !/^SHAPE$/i.test(c));
  const target = p.kind === "table" ? "マス（行全体も）" : p.kind === "chart" ? "棒・点" : "記録";
  return (
    <FieldRow label="色のルール" note={`列の値が条件に合えば、${target}をその色で表示（上から順に判定し、最初に該当したもの。数どうしは数として比較。式の見た目を優先）`}>
      <div className="flex w-full flex-col gap-1">
        {rules.map((r, i) => (
          <div key={i} className="cellRule flex flex-wrap items-center gap-1">
            <ColumnPick value={r.column} columns={cols} none="列を選択" label="比較する列" onChange={(v) => setRule(i, { column: v })} />
            <span className="text-xs text-muted-foreground">が</span>
            <CommitInput className="h-7 w-24 text-xs" value={r.value} aria-label="比較する値" onCommit={(t) => setRule(i, { value: t.trim() })} />
            <NativeSelect size="sm" value={r.op} aria-label="比較方法" onChange={(e) => setRule(i, { op: e.target.value as CellOp })}>
              {CELL_OPS.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
            </NativeSelect>
            <span className="text-xs text-muted-foreground">文字</span><ColorPick value={r.color} label="文字の色" fallback="#c22b2b" onChange={(c) => setRule(i, { color: c })} />
            <span className="text-xs text-muted-foreground">背景</span><ColorPick value={r.background} label="背景の色" fallback="#fde2e2" onChange={(c) => setRule(i, { background: c })} />
            {p.kind === "table" ? <Check checked={Boolean(r.row)} onChange={(v) => setRule(i, { row: v || undefined })}>行全体</Check> : null}
            <Button variant="ghost" size="icon-xs" aria-label="このルールを削除" onClick={() => put(rules.filter((_r, k) => k !== i))}><XIcon /></Button>
          </div>
        ))}
        {rules.length < MAX_RULES ? (
          <Button variant="outline" size="xs" className="self-start" disabled={!cols.length}
            onClick={() => put([...rules, { column: cols.find((c) => c !== cols[0]) ?? cols[0] ?? "", op: ">=", value: "", color: "#c22b2b", background: p.kind === "table" ? "#fde2e2" : "" }])}>
            <PlusIcon />ルールを追加
          </Button>
        ) : null}
        {!cols.length ? <Note>「試しに実行」で列を取得すると選択可能</Note> : null}
      </div>
    </FieldRow>
  );
}

// ---- MIKAGE の観測記録の見方（動静表・個体・分類のカード） ------------------------------------------------

/** 列を選ぶ役割（見出し・説明）。 */
const OBS_FIELDS: [ObsRole, string][] = [
  ["member", "個体 ID"], ["object", "対象物 ID"], ["name", "名前"], ["kind", "分類"], ["time", "撮像日時"], ["present", "在不在"], ["unseen", "不可の理由"], ["activity", "活動"],
];

export function ObsFields({ p, set, columns }: { p: Panel; set: Set; columns: string[] }) {
  const o = p.obs ?? {};
  const guess = obsColumns(columns);
  const put = (patch: ObsSpec) => set({ obs: { ...o, ...patch } });
  return (
    <>
      <FieldRow label="列" note="観測記録の列（自動の場合は列の名前から推定。個体は個体 ID、なければ対象物 ID でまとめる。消失・不在は対象物ごとに MIKAGE と同じ方法で判定）">
        <div className="grid w-full grid-cols-2 gap-1 sm:grid-cols-4">
          {OBS_FIELDS.map(([role, label]) => (
            <NativeSelect key={role} size="sm" value={o[role] ?? "*"} aria-label={`${label}の列`} onChange={(e) => {
              const v = e.target.value;
              const next = { ...o };
              if (v === "*") delete next[role];
              else next[role] = v;
              set({ obs: next });
            }}>
              <NativeSelectOption value="*">{label}: 自動（{guess[role] || "なし"}）</NativeSelectOption>
              <NativeSelectOption value="">{label}: なし</NativeSelectOption>
              {columns.filter((c) => !/^SHAPE$/i.test(c)).map((c) => <NativeSelectOption key={c} value={c}>{label}: {c}</NativeSelectOption>)}
            </NativeSelect>
          ))}
        </div>
      </FieldRow>
      {p.kind === "presence" ? (
        <FieldRow label="マスの幅" note="閲覧者も表の上で切り替え可能。期間は上の欄の期間（なしの場合は記録の最初から最後まで）">
          <NativeSelect size="sm" value={o.unit ?? "day"} aria-label="マスの幅" onChange={(e) => put({ unit: e.target.value as PresenceUnit })}>
            {PRESENCE_UNITS.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}ごと</NativeSelectOption>)}
          </NativeSelect>
        </FieldRow>
      ) : p.kind === "card" ? (
        <FieldRow label="まとめ方" note="1 つに絞り込むと大きなカードで表示（他のパネルで個体・分類を選択）">
          <NativeSelect size="sm" value={o.by ?? "member"} aria-label="カードのまとめ方" onChange={(e) => put({ by: e.target.value as CardBy })}>
            {CARD_BYS.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
          </NativeSelect>
        </FieldRow>
      ) : null}
    </>
  );
}
