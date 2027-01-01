// 地図・3D マップのパネルの描き方・重ねるレイヤー・更新の間隔（パネルの編集の中）。
import { useMemo, useState } from "react";
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Check, FieldRow, Note } from "@/components/app";
import { DRAW_LABEL, autoLayer, columnRoles, drawAs, type DrawKind, type LayerSpec } from "../map/spec";
import { QL_ORDERS, type QlOrder } from "../map/quicklook";
import { LabelControls } from "../ui/map/LabelControls";
import { risesOf } from "../map3d/rise";
import { HeightControls } from "./HeightControls";
import * as sql from "../ui/sql/state";
import {
  LAYER_SEP, LINK_MODES, MAX_LAYERS, RELOAD_SECONDS, TICK_SECONDS, everyText, layerText,
  type LinkMode, type MapLayer, type Panel,
} from "./model";
import * as st from "./state";
import { CAL_PRESETS, newCalCols } from "./calendar";
import { CalColsFields } from "./CalendarFields";
import { ClockCheck } from "./ClockBar";
import { usesTime } from "./clock-links";
import { OverlayPresetSelect } from "./OverlayFields"; // MIKAGE の重ねるレイヤー
import { AoiInsert } from "../ui/aoi/AoiField"; // IN_AOI を入れるボタン
import { ReferenceButton } from "../ui/reference/ReferenceButton"; // SQL・SPARQL の書き方
import { sqlField } from "../ui/reference/open";
import { boardPlace } from "./hints"; // SQL の入力の候補

/** 更新の間隔の説明（パネル・レイヤー）。 */
export const TICK_NOTE = "ページ内で再計算（サーバーには問い合わせない。NOW()・SAT_ で始まる衛星の関数の値を更新）。パネル・データの編集画面を開いている間と、ページが隠れている間は停止";
/** 読み直す間隔の説明（データ）。 */
export const RELOAD_NOTE = "表のレイヤーの情報を先に確認し、変更があった場合のみ再読み込み（変更の有無が不明な表は毎回読み込み）。編集画面を開いている間と、ページが隠れている間は停止";

/** 更新の間隔（秒）を選ぶ。 */
export function TickSelect({ value, onChange, label = "更新の間隔", list = TICK_SECONDS }: {
  value: number | undefined; onChange: (v: number | undefined) => void; label?: string; list?: readonly number[];
}) {
  return (
    <NativeSelect size="sm" value={String(value ?? 0)} aria-label={label} onChange={(e) => onChange(Number(e.target.value) || undefined)}>
      {list.map((s) => <NativeSelectOption key={s} value={String(s)}>{everyText(s)}</NativeSelectOption>)}
    </NativeSelect>
  );
}

/** データの読み直す間隔。 */
export function ReloadSelect({ value, onChange }: { value: number | undefined; onChange: (v: number | undefined) => void }) {
  return <TickSelect value={value} onChange={onChange} label="再読み込みの間隔" list={RELOAD_SECONDS} />;
}

/** 簡単な描き方で選べる形（線（2 点）は「SQL で開いて編集」の地図の画面で）。 */
const DRAWS: DrawKind[] = ["point", "track", "area", "heat", "grid",
  "quicklook"];
/** 面は線の形（衛星の軌跡など）もそのまま描く。 */
const drawLabel = (k: DrawKind) => (k === "area" ? "面・線（形のまま）" : DRAW_LABEL[k]);

/** 描き方（1 つの層: 形・色分け・まとめる列）とラベル、3D マップ（tall）では高さ。層が 2 つ以上のときは名前と「自動に戻す」だけ。 */
export function DrawFields({ map, title, answer, onChange, note, labelWidth, tall = false }: {
  map: LayerSpec[]; title: string; answer: sql.Answer | null; onChange: (map: LayerSpec[]) => void; note?: string; labelWidth?: string; tall?: boolean;
}) {
  const columns = answer?.columns ?? [];
  const rows = (answer?.rows ?? []) as unknown[][];
  const spec = map.length === 1 ? map[0] : undefined;
  const [problem, setProblem] = useState("");
  if (map.length > 1) {
    return (
      <FieldRow label="描き方" note={note} labelWidth={labelWidth}>
        <span className="text-xs">{map.map((m) => `${m.name}（${drawLabel(m.draw)}）`).join("、")}</span>
        <Button variant="outline" size="xs" onClick={() => onChange([])}>自動に戻す</Button>
      </FieldRow>
    );
  }
  const nums = new Set(columnRoles(columns, rows).num);
  const cols = columns.filter((c) => !/^SHAPE$/i.test(c));
  const put = (patch: Partial<LayerSpec>) => spec && onChange([{ ...spec, ...patch }]);
  // 描き方が自動のときにラベル・高さを決めたら、今の結果に合わせた描き方に決める
  const auto = useMemo(() => (map.length || !answer ? null : autoLayer(title || "結果", columns, rows)), [map.length, answer, title]);
  const now = spec ?? (typeof auto === "string" ? undefined : auto ?? undefined);
  const rises = useMemo(() => (tall && now ? risesOf(now, columns, rows) : []), [tall, now?.draw, now?.place, answer]);
  return (
    <>
    <FieldRow label="描き方" note={problem || note} labelWidth={labelWidth}>
      <NativeSelect size="sm" value={spec?.draw ?? ""} aria-label="描き方" disabled={!spec && !columns.length} onChange={(e) => {
        const v = e.target.value as DrawKind | "";
        if (!v) { setProblem(""); onChange([]); return; }
        const next = drawAs(v, spec, title, columns, rows);
        if (typeof next === "string") setProblem(next);
        else { setProblem(""); onChange([next]); }
      }}>
        <NativeSelectOption value="">自動（結果に応じて選択）</NativeSelectOption>
        {DRAWS.map((k) => <NativeSelectOption key={k} value={k}>{drawLabel(k)}</NativeSelectOption>)}
        {spec && !DRAWS.includes(spec.draw) ? <NativeSelectOption value={spec.draw}>{drawLabel(spec.draw)}</NativeSelectOption> : null}
      </NativeSelect>
      {spec && spec.draw !== "heat" ? (
        <NativeSelect size="sm" value={spec.color} aria-label="色分け" onChange={(e) => {
          const c = e.target.value;
          put({ color: c, colorMode: c && nums.has(c) ? "value" : "category" });
        }}>
          <NativeSelectOption value="">色分けなし</NativeSelectOption>
          {(spec.color && !cols.includes(spec.color) ? [spec.color, ...cols] : cols).map((c) => <NativeSelectOption key={c} value={c}>色分け: {c}</NativeSelectOption>)}
        </NativeSelect>
      ) : null}
      {spec?.draw === "track" ? (
        <NativeSelect size="sm" value={spec.group} aria-label="まとめる列" onChange={(e) => put({ group: e.target.value })}>
          <NativeSelectOption value="">まとめない（1 本の線）</NativeSelectOption>
          {(spec.group && !cols.includes(spec.group) ? [spec.group, ...cols] : cols).map((c) => <NativeSelectOption key={c} value={c}>まとめる: {c}</NativeSelectOption>)}
        </NativeSelect>
      ) : null}
      {spec?.draw === "quicklook" ? (
        <NativeSelect size="sm" value={spec.ql?.order ?? "north"} aria-label="サムネイルの向き" title="画像の範囲の四隅のどれをサムネイルの左上にするか" onChange={(e) => put({ ql: { order: e.target.value as QlOrder } })}>
          {QL_ORDERS.map(([k, l]) => <NativeSelectOption key={k} value={k}>向き: {l}</NativeSelectOption>)}
        </NativeSelect>
      ) : null}
      {!spec && !columns.length ? <Note>「試しに実行」で列を取得すると選択可能</Note> : null}
    </FieldRow>
    {now && now.draw !== "heat" ? (
      <FieldRow label="ラベル" labelWidth={labelWidth}>
        <LabelControls spec={now} columns={cols} onChange={({ label, tag }) => {
          const { label: _label, tag: _tag, ...rest } = now;
          onChange([{ ...rest, ...(label ? { label } : {}), ...(tag ? { tag } : {}) }]);
        }} />
      </FieldRow>
    ) : null}
    {now && rises.length ? (
      <FieldRow label="高さ" labelWidth={labelWidth} note={(now.height?.from ?? "z") === "z" ? "形状に Z（高さ）がなければ、地面に密着。地図のパネルでは高さは不使用" : undefined}>
        <HeightControls spec={now} kinds={rises} numbers={cols.filter((c) => nums.has(c))} onChange={(height) => {
          const { height: _had, ...rest } = now;
          onChange([height ? { ...rest, height } : rest]);
        }} />
      </FieldRow>
    ) : null}
    </>
  );
}

/** レイヤーの新しい id（パネルの中で重ならない）。 */
function newLayerId(layers: MapLayer[]): string {
  let n = layers.length + 1;
  while (layers.some((l) => l.id === `l${n}`)) n++;
  return `l${n}`;
}

/** 新しいレイヤー（データがあれば 1 つ目のデータの記録をそのまま）。カレンダーは予定の列（見当）も。 */
export function newLayer(layers: MapLayer[], data: string, calendar = false): MapLayer {
  return { id: newLayerId(layers), title: "", data, lang: "sql", text: "", map: [], link: "highlight", ...(calendar ? { cal: newCalCols() } : {}) };
}

/** 「重ねるレイヤー」の一覧（地図: パネルの問いの上に重ねる。後のほど上。カレンダー: 同じカレンダーに重ねる予定）。 */
export function LayersFields({ p, set }: { p: Panel; set: (patch: Partial<Panel>) => void }) {
  const layers = p.layers ?? [];
  const calendar = p.kind === "calendar";
  const [presetNote, setPresetNote] = useState("");
  const dataNames = st.layout.value.data.map((d) => d.name);
  const [trials, setTrials] = useState<Record<string, { answer?: sql.Answer; note: string }>>({});
  const [busy, setBusy] = useState("");
  const put = (next: MapLayer[]) => set({ layers: next.length ? next : undefined });
  const edit = (i: number, patch: Partial<MapLayer>) => put(layers.map((l, k) => (k === i ? { ...l, ...patch } : l)));
  const move = (i: number, d: -1 | 1) => {
    const next = [...layers];
    [next[i], next[i + d]] = [next[i + d], next[i]];
    put(next);
  };
  const tryRun = async (l: MapLayer) => {
    setBusy(l.id);
    try {
      const text = layerText(l);
      const a = l.data ? await st.tryHere(text) : await st.tryQuery(l.lang, text, st.wantsShapeFor(p.kind, text));
      setTrials((t) => ({ ...t, [l.id]: { answer: a, note: `${a.rows.length.toLocaleString("ja-JP")} 行・列 ${a.columns.join("、")}${st.spanNote(a)}` } }));
    } catch (e) {
      setTrials((t) => ({ ...t, [l.id]: { note: (e as Error).message } }));
    } finally {
      setBusy("");
    }
  };
  const answerOf = (l: MapLayer) => trials[l.id]?.answer ?? st.results.peek()[`${p.id}${LAYER_SEP}${l.id}`]?.answer ?? null;
  return (
    <FieldRow label="重ねるレイヤー" note={calendar
      ? "パネルの問いと同じカレンダーに重ねる予定。レイヤーごとに元・列・色・更新の間隔・他のパネルの選択への動作を設定。閲覧者はパネル内のチェックで表示・非表示を切り替え"
      : "パネルの問いの上に重ねる（後のレイヤーほど上）。レイヤーごとに元・描き方・更新の間隔・他のパネルの選択への動作を設定"}>
      <div className="flex w-full flex-col gap-1.5">
        {layers.map((l, i) => {
          const trial = trials[l.id];
          return (
            <section key={l.id} className="mapLayer flex flex-col gap-0.5 rounded-md border p-2" aria-label={`レイヤー ${i + 1}`}>
              <FieldRow label="題" labelWidth="4.5rem">
                <Input className="h-7 w-48 text-xs" value={l.title} placeholder={`レイヤー ${i + 1}`} aria-label="レイヤーの題" onChange={(e) => edit(i, { title: e.target.value })} />
                <Check checked={!l.hidden} onChange={(v) => edit(i, { hidden: v ? undefined : true })}>{calendar ? "最初から表示" : "表示"}</Check>
                <span className="flex-1" />
                <Button variant="ghost" size="icon-xs" aria-label={calendar ? "上へ" : "上へ（下に描く）"} title={calendar ? "上へ" : "上へ（下に描く）"} disabled={i === 0} onClick={() => move(i, -1)}><ArrowUpIcon /></Button>
                <Button variant="ghost" size="icon-xs" aria-label={calendar ? "下へ" : "下へ（上に描く）"} title={calendar ? "下へ" : "下へ（上に描く）"} disabled={i === layers.length - 1} onClick={() => move(i, 1)}><ArrowDownIcon /></Button>
                <Button variant="ghost" size="icon-xs" aria-label="このレイヤーを削除" title="このレイヤーを削除" onClick={() => put(layers.filter((_x, k) => k !== i))}><XIcon /></Button>
              </FieldRow>
              <FieldRow label="元" labelWidth="4.5rem">
                <NativeSelect size="sm" value={l.data} aria-label="レイヤーの元" onChange={(e) => {
                  const data = e.target.value;
                  edit(i, { data, lang: data ? "sql" : l.lang, ...(data ? {} : { link: "highlight" as LinkMode }) });
                }}>
                  <NativeSelectOption value="">自分の問い（SQL・SPARQL）</NativeSelectOption>
                  {dataNames.map((n) => <NativeSelectOption key={n} value={n}>データ「{n}」</NativeSelectOption>)}
                  {l.data && !dataNames.includes(l.data) ? <NativeSelectOption value={l.data}>データ「{l.data}」（なし）</NativeSelectOption> : null}
                </NativeSelect>
                {!l.data ? (
                  <NativeSelect size="sm" value={l.lang} aria-label="レイヤーの問いの言語" onChange={(e) => edit(i, { lang: e.target.value as "sql" | "sparql", ...(e.target.value === "sparql" ? { tick: undefined } : {}) })}>
                    <NativeSelectOption value="sql">SQL</NativeSelectOption>
                    <NativeSelectOption value="sparql">SPARQL</NativeSelectOption>
                  </NativeSelect>
                ) : null}
              </FieldRow>
              <FieldRow label="問い" labelWidth="4.5rem" note={l.data ? <>空欄ならデータの記録をそのまま使用。データの名前を表として使用する SQL も入力可能（例: SELECT *, SAT_POINT(TLE1, TLE2) AS SHAPE FROM {l.data}）</> : undefined}>
                <Textarea rows={3} className="font-mono text-xs" value={l.text} data-aoi-sql={`layer-${i}`} {...sqlField("レイヤーの問い", l.data ? "sql" : l.lang, undefined, boardPlace(l.data))} aria-label="レイヤーの問い" spellCheck={false}
                  placeholder={l.data ? `SELECT * FROM ${l.data}` : ""} onChange={(e) => edit(i, { text: e.target.value })} />
                {l.lang === "sql" || l.data ? <AoiInsert sql={l.text} onSql={(text) => edit(i, { text })} area={() => document.querySelector<HTMLTextAreaElement>(`[data-aoi-sql=layer-${i}]`)} /> : null}
                <ReferenceButton area={() => document.querySelector<HTMLTextAreaElement>(`[data-aoi-sql=layer-${i}]`)} />
              </FieldRow>
              {calendar ? (
                <CalColsFields cols={l.cal ?? newCalCols()} columns={answerOf(l)?.columns ?? (l.data && !l.text.trim() ? st.dataColumns(l.data) : [])}
                  rows={(answerOf(l)?.rows ?? []) as unknown[][]} labelWidth="4.5rem" onChange={(cal) => edit(i, { cal })} />
              ) : (
                <DrawFields map={l.map} title={l.title || `レイヤー ${i + 1}`} answer={answerOf(l)} onChange={(map) => edit(i, { map })} labelWidth="4.5rem" tall={p.kind === "map3d"} />
              )}
              <FieldRow label="更新の間隔" labelWidth="4.5rem">
                {l.lang === "sparql" && !l.data ? <Note>SPARQL の問いは更新の間隔なし</Note> : <TickSelect value={l.tick} onChange={(tick) => edit(i, { tick })} label="レイヤーの更新の間隔" />}
                {l.data ? (
                  <NativeSelect size="sm" value={l.link} aria-label="レイヤーの、他のパネルの選択への動作" onChange={(e) => edit(i, { link: e.target.value as LinkMode })}>
                    {LINK_MODES.map(([k, label]) => <NativeSelectOption key={k} value={k}>他のパネルの選択: {label}</NativeSelectOption>)}
                  </NativeSelect>
                ) : null}
                {usesTime(l.text) ? <ClockCheck p={{ kind: p.kind, text: l.text, clock: l.clock }} onChange={(clock) => edit(i, { clock })} /> : null}
                <Button variant="outline" size="xs" disabled={Boolean(busy) || (!l.data && !l.text.trim())} onClick={() => void tryRun(l)}>試しに実行</Button>
              </FieldRow>
              {trial ? <Note className="pl-[5rem]">{trial.note}</Note> : null}
            </section>
          );
        })}
        <div>
          <Button variant="outline" size="xs" disabled={layers.length >= MAX_LAYERS} onClick={() => put([...layers, newLayer(layers, p.data || dataNames[0] || "", calendar)])}>
            <PlusIcon />レイヤーを追加
          </Button>
          {calendar ? (
            <NativeSelect size="sm" className="ml-1.5" value="" aria-label="MIKAGE の表から追加" disabled={layers.length >= MAX_LAYERS} onChange={async (e) => {
              const id = e.target.value;
              if (!id) return;
              setPresetNote("");
              const got = await st.calendarPresetLayer(id, layers.map((x) => x.id));
              if (typeof got === "string") setPresetNote(got);
              else put([...layers, got]);
            }}>
              <NativeSelectOption value="">MIKAGE の表から追加…</NativeSelectOption>
              {CAL_PRESETS.map((x) => <NativeSelectOption key={x.id} value={x.id}>{x.label}</NativeSelectOption>)}
            </NativeSelect>
          ) : <OverlayPresetSelect layers={layers} put={put} disabled={layers.length >= MAX_LAYERS} onNote={setPresetNote} />}
          {layers.length >= MAX_LAYERS ? <Note className="inline pl-2">{MAX_LAYERS} つまで</Note> : null}
          {presetNote ? <Note className="pt-1 text-destructive">{presetNote}</Note> : null}
        </div>
      </div>
    </FieldRow>
  );
}
