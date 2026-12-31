// 右の欄: 選んだ部品の設定（種類ごと）。部品を選んでいないときは組み立ての説明と問題の一覧。
import { useEffect, type ReactNode } from "react";
import { FolderIcon, RefreshCwIcon, Trash2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { Note, Notice } from "@/components/app";
import {
  FIELD_TYPES, FILE_FORMATS, GEOMETRIES, GROUP_COLOR, KINDS, MERGE_RULES, PORT_WORD, RELATIONS, RESULT_FORMATS, STATS, UNITS, WRITE_MODES,
  groupOf, inputsOf, nodeKindText, nodeLabel, type EtlNode, type FieldInfo, type NodeAnswer,
} from "./model";
import * as L from "./lookups";
import * as st from "./state";
import { AddButton, Choice, FieldChecks, FieldSelect, ParamChips, Row, RowButtons, Select, Text, Tick, fieldOptions, moved } from "./Fields";

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const str = (v: unknown): string => (typeof v === "string" ? v : v === undefined || v === null ? "" : String(v));
const list = <T,>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
/** 数か {名前}（そのまま文字で残す）。 */
const numOrText = (t: string): number | string => (t.trim() !== "" && Number.isFinite(Number(t)) ? Number(t) : t.trim());

export function Settings() {
  const id = st.selected.value;
  const p = st.pipeline.value;
  const n = id ? p.nodes.find((x) => x.id === id) : null;
  if (!n) return <PipelineSettings />;
  return <NodeSettings key={n.id} n={n} />;
}

/** 部品を選んでいないとき: 組み立ての名前・説明・問題。 */
function PipelineSettings() {
  const p = st.pipeline.value;
  const probs = st.problems.value;
  return (
    <div className="flex flex-col gap-1 p-3">
      <div className="text-xs text-muted-foreground">組み立て</div>
      <div className="mb-1 text-sm font-semibold">{p.name}</div>
      <Row label="説明（Web ツールの説明にも）">
        <Textarea aria-label="組み立ての説明" className="min-h-16 text-sm" value={p.description ?? ""}
          onChange={(e) => st.set({ ...p, description: e.target.value })} />
      </Row>
      <Row label={`修正が必要な箇所（${probs.length} 件）`}>
        {probs.length ? (
          <ul className="flex flex-col gap-1 text-xs" aria-label="修正が必要な箇所">
            {probs.map((x, i) => (
              <li key={i} className={x.level === "warn" ? "text-warning" : "text-destructive"}>
                {x.node ? <button type="button" className="underline-offset-2 hover:underline" onClick={() => { st.selected.value = x.node; }}>{x.message}</button> : x.message}
              </li>
            ))}
          </ul>
        ) : <Note>なし</Note>}
      </Row>
      <Note className="mt-2">部品は左の一覧からドラッグ（または押す）で配置し、右の出力から次の部品の左の入力へ線を引く。線や部品は選択して Delete で削除。</Note>
    </div>
  );
}

function NodeSettings({ n }: { n: EtlNode }) {
  const p = st.pipeline.value;
  const answer = st.lastTry.value?.answer ?? null;
  const set = (change: Partial<EtlNode>) => st.patch(n.id, change);
  const params = p.params.map((x) => x.name);
  const probs = st.problemsOf(n.id);
  const a = answer?.nodes?.[n.id];
  return (
    <div className="flex flex-col gap-0.5 p-3" aria-label="部品の設定">
      <div className="flex items-center gap-2">
        <span className="size-2.5 shrink-0 rounded-full" style={{ background: GROUP_COLOR[groupOf(n)] }} />
        <span className="text-xs text-muted-foreground">{nodeKindText(n)}</span>
        <Button variant="ghost" size="icon-xs" className="ml-auto text-muted-foreground" title="この部品を削除" aria-label="この部品を削除"
          onClick={() => st.remove([n.id])}><Trash2Icon /></Button>
      </div>
      <Text label="部品の名前" value={n.label ?? ""} placeholder={KINDS[n.kind].label} onCommit={(v) => set({ label: v.trim() || undefined })}
        className="mb-1 font-semibold" />
      {probs.length ? (
        <Notice quiet tone={probs.some((x) => x.level !== "warn") ? "bad" : "warn"} className="my-1">{probs.map((x) => x.message).join("\n")}</Notice>
      ) : null}
      {a?.error ? <Notice tone="bad" className="my-1">{a.error}</Notice> : null}
      <KindSettings n={n} set={set} params={params} />
      <Note className="mt-3 rounded-md bg-muted/60 px-2 py-1.5">ArcGIS の「{KINDS[n.kind].tool}」で実行。{a?.fields ? `結果の列: ${a.fields.length} 列。` : ""}</Note>
    </div>
  );
}

function KindSettings({ n, set, params }: { n: EtlNode; set: (c: Partial<EtlNode>) => void; params: string[] }) {
  const p = st.pipeline.value;
  const answer = st.lastTry.value?.answer ?? null;
  const fin = (port = "in") => L.fieldsIn(p, answer, n, port);
  switch (n.kind) {
    case "read": return <ReadSettings n={n} set={set} params={params} />;
    case "write": return <WriteSettings n={n} set={set} params={params} />;
    case "filter":
      return (
        <Row label="条件（SQL の where）" note={<>例 <code>OBSERVED_AT &gt;= {"{基準日時-日数d}"}</code>・<code>KIND IN ('SHIP', 'CAR')</code></>}>
          <Textarea aria-label="条件" className="min-h-20 font-mono text-xs" defaultValue={str(n.where)} onBlur={(e) => set({ where: e.target.value })} key={str(n.where)} />
          <ParamChips names={params} onPick={(t) => set({ where: `${str(n.where)}${str(n.where) && !str(n.where).endsWith(" ") ? " " : ""}${t}` })} />
          <FieldHint fields={fin()} />
        </Row>
      );
    case "fields": return <FieldsSettings n={n} set={set} fields={fin()} />;
    case "calc":
      return (
        <>
          <Row label="列の名前（英数字と _）"><Text label="列の名前" value={str(n.field)} onCommit={(v) => set({ field: v.trim() })} mono options={fieldOptions(fin())} /></Row>
          <Row label="型"><Select label="型" value={str(n.type)} onChange={(v) => set({ type: v })} options={FIELD_TYPES.map((t) => [t, t])} /></Row>
          <Row label="式（Arcade）" note={<>例 <code>ISOWeek($feature.OBSERVED_AT)</code>・<code>Upper($feature.KIND)</code></>}>
            <Textarea aria-label="式" className="min-h-20 font-mono text-xs" defaultValue={str(n.expression)} key={str(n.expression)} onBlur={(e) => set({ expression: e.target.value })} />
            <ParamChips names={params} onPick={(t) => set({ expression: `${str(n.expression)}${t}` })} />
            <FieldHint fields={fin()} prefix="$feature." />
          </Row>
        </>
      );
    case "xy":
      return (
        <>
          <Row label="経度（X）の列"><FieldSelect label="経度の列" value={str(n.x)} onChange={(v) => set({ x: v })} fields={fin()} /></Row>
          <Row label="緯度（Y）の列"><FieldSelect label="緯度の列" value={str(n.y)} onChange={(v) => set({ y: v })} fields={fin()} /></Row>
          <Row label="高さ（Z）の列（任意）"><FieldSelect label="高さの列" value={str(n.z)} onChange={(v) => set({ z: v || undefined })} fields={fin()} empty="（なし）" /></Row>
          <Row label="座標系（WKID）" note="4326 = WGS 84、6668 = JGD2011"><Text label="WKID" value={str(n.wkid ?? 4326)} onCommit={(v) => set({ wkid: numOrText(v) })} mono /></Row>
        </>
      );
    case "project":
      return <Row label="座標系（WKID）" note="4326 = WGS 84、6668 = JGD2011、6677 = 平面直角 IX 系"><Text label="WKID" value={str(n.wkid)} onCommit={(v) => set({ wkid: numOrText(v) })} mono /></Row>;
    case "buffer":
      return (
        <>
          <Row label="距離（数値か {実行時の値}）"><Text label="距離" value={str(n.distance)} onCommit={(v) => set({ distance: numOrText(v) })} mono /></Row>
          <Row label="単位"><Select label="単位" value={str(n.unit ?? "Meters")} onChange={(v) => set({ unit: v })} options={UNITS} /></Row>
          <Tick checked={n.dissolve === true} onChange={(v) => set({ dissolve: v })}>重なりを 1 つに統合</Tick>
        </>
      );
    case "centroid":
      return (
        <Row label="点の配置方法">
          <Choice label="点の配置方法" value={n.inside === false ? "center" : "inside"} onChange={(v) => set({ inside: v === "inside" })}
            options={[["inside", "形の内側の点"], ["center", "重心"]]} />
        </Row>
      );
    case "dissolve":
      return (
        <>
          <Row label="まとめる列（空ならすべてを 1 つに統合）"><FieldChecks label="まとめる列" value={list<string>(n.fields)} onChange={(v) => set({ fields: v })} fields={fin()} /></Row>
          <StatRows n={n} set={set} fields={fin()} />
        </>
      );
    case "clip":
      return <Note>入力（左上）を、切り抜く形（左下）の範囲内のみに切り抜き。</Note>;
    case "dedupe":
      return (
        <Row label="同じとみなす列（SHAPE で形も）" note="先に出現した行を保持">
          <FieldChecks label="同じとみなす列" value={list<string>(n.fields)} onChange={(v) => set({ fields: v })} fields={fin()} extra={[{ name: "SHAPE", alias: "形" }]} />
        </Row>
      );
    case "stats":
      return (
        <>
          <Row label="グループにする列"><FieldChecks label="グループにする列" value={list<string>(n.groupBy)} onChange={(v) => set({ groupBy: v })} fields={fin()} /></Row>
          <StatRows n={n} set={set} fields={fin()} />
          <Note>結果の列は SUM_列 のような名前と、行の数 FREQUENCY。</Note>
        </>
      );
    case "merge":
      return <Note>左の入力に 2 つ以上を接続（形の種類が同じもの）。列は名前で対応付け（{inputsOf(n).length} つを接続済み）。</Note>;
    case "join": return <JoinSettings n={n} set={set} spatial={false} />;
    case "spatialjoin": return <JoinSettings n={n} set={set} spatial />;
  }
  return null;
}

/** 列の候補（押すと名前を写す）。 */
function FieldHint({ fields, prefix = "" }: { fields: FieldInfo[]; prefix?: string }) {
  if (!fields.length) return <Note>列の候補は試し実行の後に表示。</Note>;
  return (
    <div className="flex max-h-20 flex-wrap gap-1 overflow-auto">
      {fields.map((f) => (
        <button key={f.name} type="button" title={`${f.alias ?? ""} ${f.type ?? ""}`.trim() + "（押すとコピー）"} className="rounded border px-1 font-mono text-[11px] text-muted-foreground hover:bg-accent"
          onClick={() => void navigator.clipboard?.writeText(prefix + f.name)}>{f.name}</button>
      ))}
    </div>
  );
}

function StatRows({ n, set, fields }: { n: EtlNode; set: (c: Partial<EtlNode>) => void; fields: FieldInfo[] }) {
  const stats = list<{ field: string; stat: string }>(n.stats);
  const put = (v: typeof stats) => set({ stats: v });
  return (
    <Row label="集計（列と方法）">
      {stats.map((s, i) => (
        <div key={i} className="flex items-center gap-1">
          <FieldSelect label={`集計 ${i + 1} の列`} value={s.field} onChange={(v) => put(stats.map((x, k) => (k === i ? { ...x, field: v } : x)))} fields={fields} />
          <Select label={`集計 ${i + 1} の方法`} className="w-28 shrink-0" value={s.stat} onChange={(v) => put(stats.map((x, k) => (k === i ? { ...x, stat: v } : x)))} options={STATS} />
          <RowButtons i={i} n={stats.length} onMove={(a, b) => put(moved(stats, a, b))} onRemove={() => put(stats.filter((_, k) => k !== i))} />
        </div>
      ))}
      <AddButton onClick={() => put([...stats, { field: fields[0]?.name ?? "", stat: "COUNT" }])}>集計を追加</AddButton>
    </Row>
  );
}

/** 列（選ぶ・名前・型・並び）。 */
function FieldsSettings({ n, set, fields }: { n: EtlNode; set: (c: Partial<EtlNode>) => void; fields: FieldInfo[] }) {
  const chosen = list<{ name: string; as?: string; type?: string; length?: number; alias?: string }>(n.fields);
  const put = (v: typeof chosen) => set({ fields: v.map((x) => Object.fromEntries(Object.entries(x).filter(([, y]) => y !== undefined && y !== ""))) as typeof chosen });
  const rest = fields.filter((f) => !chosen.some((c) => c.name === f.name));
  return (
    <>
      <Row label="残す列（上から順に。名前と型は変更可能）">
        {chosen.map((c, i) => (
          <div key={c.name + i} className="flex flex-wrap items-center gap-1 rounded-md border px-1.5 py-1">
            <span className="w-full font-mono text-xs">{c.name}</span>
            <Text label={`${c.name} の新しい名前`} value={c.as ?? ""} placeholder="名前を変更" mono className="h-7 w-28"
              onCommit={(v) => put(chosen.map((x, k) => (k === i ? { ...x, as: v.trim() || undefined } : x)))} />
            <Select label={`${c.name} の型`} className="h-7 w-24" value={c.type ?? ""} empty="型は変更なし"
              onChange={(v) => put(chosen.map((x, k) => (k === i ? { ...x, type: v || undefined } : x)))} options={FIELD_TYPES.map((t) => [t, t])} />
            <RowButtons i={i} n={chosen.length} onMove={(a, b) => put(moved(chosen, a, b))} onRemove={() => put(chosen.filter((_, k) => k !== i))} />
          </div>
        ))}
        {!chosen.length ? <Note>残す列なし。下から追加。</Note> : null}
      </Row>
      {rest.length ? (
        <Row label="追加">
          <div className="flex flex-wrap gap-1">
            {rest.map((f) => (
              <Button key={f.name} variant="outline" size="xs" className="font-mono" title={f.alias} onClick={() => put([...chosen, { name: f.name }])}>{f.name}</Button>
            ))}
            <Button variant="ghost" size="xs" onClick={() => put([...chosen, ...rest.map((f) => ({ name: f.name }))])}>すべて</Button>
          </div>
        </Row>
      ) : (
        <Row label="列の名前で追加"><Text label="追加する列の名前" value="" placeholder="列の名前" mono onCommit={(v) => { if (v.trim()) put([...chosen, { name: v.trim() }]); }} /></Row>
      )}
    </>
  );
}

/** 属性で結ぶ・空間結合。 */
function JoinSettings({ n, set, spatial }: { n: EtlNode; set: (c: Partial<EtlNode>) => void; spatial: boolean }) {
  const p = st.pipeline.value;
  const answer = st.lastTry.value?.answer ?? null;
  const ft = L.fieldsIn(p, answer, n, "target");
  const fj = L.fieldsIn(p, answer, n, "join");
  const fields = list<{ name: string; as?: string; stat?: string }>(n.fields);
  const put = (v: typeof fields) => set({ fields: v.map((x) => Object.fromEntries(Object.entries(x).filter(([, y]) => y !== undefined && y !== ""))) as typeof fields });
  const name = (id: string | undefined) => (id ? nodeLabel(p.nodes.find((x) => x.id === id) ?? { id, kind: "read" }) : "（未接続）");
  const target = inputsOf(n).find(([x]) => x === "target")?.[1];
  const join = inputsOf(n).find(([x]) => x === "join")?.[1];
  const one = n.mode !== "many";
  const rel = str(n.relation);
  const others = fj.filter((f) => !fields.some((x) => x.name === f.name));
  return (
    <>
      <Row label={PORT_WORD.target}><div className="rounded-md border bg-muted/40 px-2 py-1 text-sm">{name(target)}</div></Row>
      <Row label={PORT_WORD.join}><div className="rounded-md border bg-muted/40 px-2 py-1 text-sm">{name(join)}</div></Row>
      {spatial ? (
        <>
          <Row label="関係"><Choice label="関係" value={rel} onChange={(v) => set({ relation: v })} options={RELATIONS} /></Row>
          {rel === "near" || rel === "closest" ? (
            <Row label={rel === "near" ? "距離（必須）" : "距離の上限（空なら上限なし）"}>
              <div className="flex gap-1">
                <Text label="距離" value={str(n.distance)} onCommit={(v) => set({ distance: v.trim() === "" ? undefined : numOrText(v) })} mono />
                <Select label="距離の単位" className="w-28" value={str(n.unit ?? "Meters")} onChange={(v) => set({ unit: v })} options={UNITS} />
              </div>
            </Row>
          ) : null}
          {rel === "closest" ? (
            <Row label="距離の列（任意、英数字と _）"><Text label="距離の列" value={str(n.distanceField)} onCommit={(v) => set({ distanceField: v.trim() || undefined })} mono /></Row>
          ) : null}
        </>
      ) : (
        <>
          <Row label="対象のキー"><FieldSelect label="対象のキー" value={str(n.targetKey)} onChange={(v) => set({ targetKey: v })} fields={ft} /></Row>
          <Row label="結合するもののキー"><FieldSelect label="結合するもののキー" value={str(n.joinKey)} onChange={(v) => set({ joinKey: v })} fields={fj} /></Row>
        </>
      )}
      <Row label="行の数">
        <Choice label="行の数" value={one ? "one" : "many"} onChange={(v) => set({ mode: v })} options={[["one", "1 対 1（まとめる）"], ["many", "1 対多（行が増加）"]]} />
      </Row>
      <Row label="付ける列（結合するものの列）">
        {fields.map((f, i) => (
          <div key={f.name + i} className="flex flex-wrap items-center gap-1 rounded-md border px-1.5 py-1">
            <span className="w-full font-mono text-xs">{f.name}</span>
            <Text label={`${f.name} の付ける名前`} value={f.as ?? ""} placeholder="名前を変更" mono className="h-7 w-28"
              onCommit={(v) => put(fields.map((x, k) => (k === i ? { ...x, as: v.trim() || undefined } : x)))} />
            {spatial && one ? (
              <Select label={`${f.name} のまとめ方`} className="h-7 w-28" value={f.stat ?? "FIRST"}
                onChange={(v) => put(fields.map((x, k) => (k === i ? { ...x, stat: v === "FIRST" ? undefined : v } : x)))} options={MERGE_RULES} />
            ) : null}
            <RowButtons i={i} n={fields.length} onMove={(a, b) => put(moved(fields, a, b))} onRemove={() => put(fields.filter((_, k) => k !== i))} />
          </div>
        ))}
        {others.length ? (
          <div className="flex flex-wrap gap-1">
            {others.map((f) => <Button key={f.name} variant="outline" size="xs" className="font-mono" title={f.alias} onClick={() => put([...fields, { name: f.name }])}>{f.name}</Button>)}
          </div>
        ) : (
          <Text label="付ける列の名前" value="" placeholder="列の名前で追加" mono onCommit={(v) => { if (v.trim()) put([...fields, { name: v.trim() }]); }} />
        )}
        {spatial && one && fields.some((f) => f.stat === "JOIN") ? (
          <Text label="結合時の区切り文字" value={str(n.delimiter ?? "、")} onCommit={(v) => set({ delimiter: v })} />
        ) : null}
      </Row>
      {spatial ? <Tick checked={n.count !== false} onChange={(v) => set({ count: v })}>重なった数（Join_Count）を保持</Tick> : null}
      <Row label="どれにも該当しない行">
        <Choice label="どれにも該当しない行" value={n.keepAll === false ? "drop" : "keep"} onChange={(v) => set({ keepAll: v === "keep" })}
          options={[["keep", "保持（列は空）"], ["drop", "除外"]]} />
      </Row>
    </>
  );
}

// ---- 読む ----------------------------------------------------------------------------------------------------

function PlaceSelect({ kind, value, onChange }: { kind: "sde" | "folder"; value: string; onChange: (v: string) => void }) {
  const places = (st.places.value?.places ?? []).filter((x) => x.kind === kind);
  return <Select label={kind === "sde" ? "接続" : "フォルダ"} value={value} onChange={onChange} options={places.map((x) => [x.name, x.name])}
    empty={places.length ? "（選択）" : kind === "sde" ? "（設定ファイルの spatialEtl.connections に記載なし）" : "（設定ファイルの spatialEtl.folders に記載なし）"} />;
}

function ReadSettings({ n, set, params }: { n: EtlNode; set: (c: Partial<EtlNode>) => void; params: string[] }) {
  const src = obj(n.source);
  const put = (change: Obj) => set({ source: Object.fromEntries(Object.entries({ ...src, ...change }).filter(([, v]) => v !== undefined && v !== "")) });
  const t = str(src.type);
  const info = L.described.value.get(L.sourceKey(src));
  const busy = L.asking.value.has(L.sourceKey(src));
  const err = L.lookupError.value.get(L.sourceKey(src));
  return (
    <>
      <Row label="読み込み元">
        <Select label="読み込み元" value={t} onChange={(v) => set({ source: v === "sde" ? { type: v, connection: st.SDE_FIRST(), name: "" } : v === "file" ? { type: v, folder: st.FOLDER_FIRST(), path: "" } : { type: v, url: "" } })}
          options={[["sde", "SDE（MIKAGE の表・フィーチャクラス・表）"], ["file", "ファイル（gdb・shp・csv・xlsx・GeoJSON）"], ["service", "フィーチャサービス"]]} />
      </Row>
      {t === "sde" ? <SdeSource src={src} put={put} /> : null}
      {t === "file" ? <FileSource src={src} put={put} /> : null}
      {t === "service" ? (
        <Row label="レイヤーの URL" note="ArcGIS Pro のサインインで読み込み。Web ツールはサーバーのアカウントで動作するため、アクセス制限のあるサービスは読み込めない場合あり">
          <Text label="レイヤーの URL" value={str(src.url)} onCommit={(v) => put({ url: v.trim() })} placeholder="https://…/FeatureServer/0" mono />
        </Row>
      ) : null}
      <Row label="読み込みの条件（任意、SQL の where）">
        <Text label="読み込みの条件" value={str(src.where)} onCommit={(v) => put({ where: v.trim() || undefined })} mono placeholder="例 STATUS = 'DONE'" />
        <ParamChips names={params} onPick={(x) => put({ where: `${str(src.where)} ${x}`.trim() })} />
      </Row>
      <div className="mt-1 flex items-center gap-2">
        <Button variant="outline" size="xs" disabled={busy || !st.places.value?.ready} onClick={() => void L.loadSource(src)}>
          {busy ? <Spinner /> : <RefreshCwIcon />}列と件数を読み込み
        </Button>
        {info ? <span className="text-xs text-muted-foreground">{info.count.toLocaleString()} 件・{info.geometry || "表"}・{info.fields.length} 列</span> : null}
      </div>
      {err ? <Notice tone="bad" className="mt-1">{err}</Notice> : null}
    </>
  );
}

function SdeSource({ src, put }: { src: Obj; put: (c: Obj) => void }) {
  const place = str(src.connection);
  const items = place ? L.listingOf(place) : undefined;
  const busy = place ? L.listingBusy(place) : false;
  const err = place ? L.listingError(place) : "";
  useEffect(() => {
    if (place && st.places.peek()?.ready && !L.listingOf(place)) void L.loadListing(place);
  }, [place]);
  const name = str(src.name);
  const mk = L.mikageTableOf(name);
  return (
    <>
      <Row label="接続（.sde）"><PlaceSelect kind="sde" value={place} onChange={(v) => put({ connection: v })} /></Row>
      <Row label="MIKAGE の表">
        <Select label="MIKAGE の表" value={mk} empty="（選択。MIKAGE の表以外は下に名前を入力）" onChange={(v) => { if (v) put({ name: L.realName(items, v) }); }}
          options={L.MIKAGE_TABLES.map((x) => [x.name, `${x.title}（${x.name}）`])} />
      </Row>
      <Row label="表・フィーチャクラスの名前" note="所有者.表、または データセット/フィーチャクラス">
        <div className="flex gap-1">
          <Text label="表の名前" value={name} onCommit={(v) => put({ name: v.trim() })} mono placeholder="MIKAGE.TBL_OBSERVATION"
            options={(items ?? []).map((i) => ({ value: i.name, label: i.kind === "table" ? "表" : i.geometry ?? "フィーチャクラス" }))} />
          <Button variant="ghost" size="icon-sm" title="接続内の一覧を再読み込み" aria-label="一覧を再読み込み" disabled={!place || busy || !st.places.value?.ready}
            onClick={() => void L.loadListing(place, "", true)}>{busy ? <Spinner /> : <RefreshCwIcon />}</Button>
        </div>
      </Row>
      {err ? <Notice tone="bad">{err}</Notice> : null}
    </>
  );
}

function FileSource({ src, put }: { src: Obj; put: (c: Obj) => void }) {
  const place = str(src.folder);
  const path = str(src.path);
  const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
  const lower = path.toLowerCase();
  const isGdb = lower.endsWith(".gdb");
  return (
    <>
      <Row label="フォルダ"><PlaceSelect kind="folder" value={place} onChange={(v) => put({ folder: v, path: "" })} /></Row>
      <Row label="ファイル（フォルダの中のパス）">
        <Text label="ファイル" value={path} onCommit={(v) => put({ path: v.trim().replace(/\\/g, "/") })} mono placeholder="港湾/港湾一覧.xlsx" />
        {place ? <Browse place={place} dir={dir} onPick={(x) => put({ path: x, layer: undefined })} /> : null}
      </Row>
      {isGdb ? (
        <Row label="ジオデータベースの中のフィーチャクラス・表"><GdbLayer place={place} path={path} value={str(src.layer)} onChange={(v) => put({ layer: v })} /></Row>
      ) : null}
      {lower.endsWith(".xlsx") || lower.endsWith(".xls") ? (
        <Row label="シート（任意）" note="空なら最初のシート"><Text label="シート" value={str(src.layer)} onCommit={(v) => put({ layer: v.trim() || undefined })} /></Row>
      ) : null}
      {lower.endsWith(".geojson") || lower.endsWith(".json") ? (
        <Row label="形の種類"><Select label="形の種類" value={str(src.geometry)} onChange={(v) => put({ geometry: v })} options={GEOMETRIES} empty="（選択）" /></Row>
      ) : null}
    </>
  );
}

/** フォルダの中を見て選ぶ（フォルダは入れる、ファイルと .gdb は選ぶ）。 */
function Browse({ place, dir, onPick }: { place: string; dir: string; onPick: (path: string) => void }) {
  const items = L.listingOf(place, dir);
  const busy = L.listingBusy(place, dir);
  const err = L.listingError(place, dir);
  const ready = Boolean(st.places.value?.ready);
  const join = (name: string) => (dir ? `${dir}/${name}` : name);
  if (!items) {
    return (
      <Button variant="outline" size="xs" className="self-start" disabled={busy || !ready} onClick={() => void L.loadListing(place, dir)}>
        {busy ? <Spinner /> : <FolderIcon />}{dir ? `${dir} の中を表示` : "フォルダの中を表示"}
      </Button>
    );
  }
  return (
    <div className="flex max-h-40 flex-col overflow-auto rounded-md border py-1 text-xs" role="listbox" aria-label="フォルダの中">
      {dir ? <button type="button" className="px-2 py-0.5 text-left hover:bg-accent" onClick={() => onPick(dir.includes("/") ? dir.slice(0, dir.lastIndexOf("/")) + "/" : "")}>.. （上へ）</button> : null}
      {items.map((i) => (
        <button key={i.name} type="button" role="option" aria-selected={false} className="flex items-center gap-1 px-2 py-0.5 text-left hover:bg-accent"
          onClick={() => {
            if (i.kind === "folder") {
              void L.loadListing(place, join(i.name));
              onPick(join(i.name) + "/");
            } else onPick(join(i.name));
          }}>
          {i.kind === "folder" ? <FolderIcon className="size-3.5" /> : null}{i.name}{i.kind === "gdb" ? "（ジオデータベース）" : ""}
        </button>
      ))}
      {!items.length ? <span className="px-2 text-muted-foreground">空</span> : null}
      {err ? <span className="px-2 text-destructive">{err}</span> : null}
    </div>
  );
}

function GdbLayer({ place, path, value, onChange }: { place: string; path: string; value: string; onChange: (v: string) => void }) {
  const items = L.listingOf(place, path);
  const busy = L.listingBusy(place, path);
  return (
    <div className="flex gap-1">
      <Text label="ジオデータベースの中の名前" value={value} onCommit={(v) => onChange(v.trim())} mono
        options={(items ?? []).map((i) => ({ value: i.name, label: i.kind === "table" ? "表" : i.geometry ?? "" }))} />
      <Button variant="ghost" size="icon-sm" title="中の一覧を読み込み" aria-label="中の一覧を読み込み" disabled={busy || !st.places.value?.ready}
        onClick={() => void L.loadListing(place, path, true)}>{busy ? <Spinner /> : <RefreshCwIcon />}</Button>
    </div>
  );
}

// ---- 書く ----------------------------------------------------------------------------------------------------

function WriteSettings({ n, set, params }: { n: EtlNode; set: (c: Partial<EtlNode>) => void; params: string[] }) {
  const t = obj(n.target);
  const put = (change: Obj) => set({ target: Object.fromEntries(Object.entries({ ...t, ...change }).filter(([, v]) => v !== undefined && v !== "")) });
  const kind = str(t.type);
  const p = st.pipeline.value;
  const answer = st.lastTry.value?.answer ?? null;
  const a = answer?.nodes?.[n.id];
  const modes = kind === "sde" || (kind === "file" && t.format === "gdb");
  return (
    <>
      <Row label="書き出し先">
        <Select label="書き出し先" value={kind} onChange={(v) => set({ target: v === "sde" ? { type: v, connection: st.SDE_FIRST(), name: "" } : v === "file" ? { type: v, folder: st.FOLDER_FIRST(), format: "csv", name: "" } : { type: v, format: "csv" } })}
          options={[["sde", "SDE の表・フィーチャクラス"], ["file", "共有フォルダのファイル"], ["result", "結果として出力（Web ツールの出力ファイル）"]]} />
      </Row>
      {kind === "sde" ? (
        <>
          <Row label="接続（.sde）"><PlaceSelect kind="sde" value={str(t.connection)} onChange={(v) => put({ connection: v })} /></Row>
          <Row label="表の名前（存在しない場合は作成）" note="英数字と _（所有者.表 も可）"><Text label="書き出す表の名前" value={str(t.name)} onCommit={(v) => put({ name: v.trim() })} mono placeholder="TBL_RECENT_OBS" /></Row>
        </>
      ) : null}
      {kind === "file" ? (
        <>
          <Row label="フォルダ"><PlaceSelect kind="folder" value={str(t.folder)} onChange={(v) => put({ folder: v })} /></Row>
          <Row label="形式"><Select label="形式" value={str(t.format)} onChange={(v) => put({ format: v })} options={FILE_FORMATS} /></Row>
          <Row label="ファイルの名前（拡張子なし）" note="{名前} で日時などを挿入可能。例 週次_{基準日時}">
            <Text label="ファイルの名前" value={str(t.name)} onCommit={(v) => put({ name: v.trim() })} />
            <ParamChips names={params} onPick={(x) => put({ name: `${str(t.name)}${x}` })} />
          </Row>
          {t.format === "gdb" ? <Row label="ジオデータベースの中の名前"><Text label="中の名前" value={str(t.layer)} onCommit={(v) => put({ layer: v.trim() })} mono /></Row> : null}
        </>
      ) : null}
      {kind === "result" ? (
        <Row label="形式"><Choice label="形式" value={str(t.format)} onChange={(v) => put({ format: v })} options={RESULT_FORMATS} /></Row>
      ) : null}
      {modes ? (
        <>
          <Row label="書き出し方法"><Select label="書き出し方法" value={str(n.mode)} onChange={(v) => set({ mode: v })} options={WRITE_MODES} empty="（選択）" /></Row>
          {n.mode === "upsert" ? <Row label="キーの列"><FieldSelect label="キーの列" value={str(n.key)} onChange={(v) => set({ key: v })} fields={L.fieldsIn(p, answer, n)} /></Row> : null}
        </>
      ) : null}
      {a ? <WritePlan a={a} /> : <Note className="mt-1">試し実行では書き出しなし（見込みのみ表示）。書き出しは公開した Web ツールが実行。</Note>}
    </>
  );
}

function WritePlan({ a: x }: { a: NodeAnswer }) {
  const line = (label: string, v: unknown): ReactNode => (Array.isArray(v) && v.length ? <div><span className="text-muted-foreground">{label}: </span><span className="font-mono">{v.join(", ")}</span></div> : null);
  return (
    <div className="mt-2 rounded-md border bg-muted/40 px-2 py-1.5 text-xs" aria-label="書き出しの見込み">
      <div className="font-semibold">書き出しの見込み（試し実行。書き出しなし）</div>
      <div>{x.count?.toLocaleString() ?? "?"} 行・{x.plan ?? ""}</div>
      {x.target ? <div className="break-all text-muted-foreground">{x.target}</div> : null}
      {line("書き出す列", x.matched)}
      {line("書き出し先にあり、入力にない列", x.missing)}
      {line("書き出し先にない列（書き出しの対象外）", x.dropped)}
    </div>
  );
}
