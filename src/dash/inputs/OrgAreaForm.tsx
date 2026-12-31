// 入力「共有の関心地域」の、開いた地域（か新しい地域）の欄: 基本・詳細・形・つながる撮像依頼と画像。
import { Bar, Check, FieldRow, Note } from "@/components/app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import * as dr from "../drawn";
import type { AreaForm, AreaImages, LinkedRequest, OrgArea, OrgList } from "../org-areas";
import { when } from "./common";
import { ShapeField } from "./Linked";

export interface Detail {
  area: OrgArea;
  requests: LinkedRequest[];
  problems: string[];
}
export type Tab = "basic" | "detail";
/** 設定ファイルの言葉: 名前（「共有の関心地域」）・種類・用途・管理番号の例。 */
export interface FormWords { title: string; kinds: string[]; uses: string[]; idExample: string }

export const shapeOf = (a: OrgArea | undefined): dr.Shape | null => {
  const rings = dr.openRings(a?.rings ?? []);
  return rings.length ? { kind: "polygon", rings } : null;
};

interface FieldsProps {
  words: FormWords;
  owner: string;
  list: OrgList;
  f: AreaForm;
  set: (patch: Partial<AreaForm>) => void;
  /** 開いた地域（新しい地域なら undefined）。 */
  a: OrgArea | undefined;
  /** 地名のレイヤーにある欄か。 */
  field: (role: string) => boolean;
}

/** 文字の欄。 */
function TextField({ label, value, onChange, note }: { label: string; value: string; onChange: (v: string) => void; note?: string }) {
  return <FieldRow label={label} as="label" note={note}><Input className="h-7 flex-1" value={value} aria-label={label} onChange={(e) => onChange(e.target.value)} /></FieldRow>;
}

/**
 * 候補から選ぶ欄。候補にない今の値は missing の言葉つきで残す。候補がなければ（any: false）文字で書く。
 * known: 今の値が候補にあるか。
 */
function ChoiceField({ label, value, any, options, known, missing, short, onChange }: {
  label: string; value: string; any: boolean; options: [string, string][]; known: boolean; missing: string; short?: boolean; onChange: (v: string) => void;
}) {
  return (
    <FieldRow label={label} as="label">
      {any ? (
        <NativeSelect size="sm" value={value} aria-label={label} onChange={(e) => onChange(e.target.value)}>
          <NativeSelectOption value="">（なし）</NativeSelectOption>
          {options.map(([k, name]) => <NativeSelectOption key={k} value={k}>{name}</NativeSelectOption>)}
          {value && !known ? <NativeSelectOption value={value}>{value}（{missing}）</NativeSelectOption> : null}
        </NativeSelect>
      ) : <Input className={short ? "h-7 w-24" : "h-7 flex-1"} value={value} aria-label={label} onChange={(e) => onChange(e.target.value)} />}
    </FieldRow>
  );
}

function BasicFields({ words, list, f, set, field }: FieldsProps) {
  const { kinds, uses } = words;
  const categories = list.categories ?? [];
  const countries = list.countries ?? [];
  return (
    <>
      <TextField label="名前" value={f.name} onChange={(name) => set({ name })} />
      {field("kana") ? <TextField label="よみがな" value={f.kana} onChange={(kana) => set({ kana })} /> : null}
      {field("use") ? (
        <FieldRow label="用途" as="label">
          <NativeSelect size="sm" value={f.use} aria-label="用途" onChange={(e) => set({ use: e.target.value })}>
            {uses.map((u) => <NativeSelectOption key={u} value={u}>{u}</NativeSelectOption>)}
          </NativeSelect>
        </FieldRow>
      ) : null}
      {field("kind") && (kinds.length || f.kind) ? (
        <FieldRow label="種類" as="label">
          <NativeSelect size="sm" value={f.kind} aria-label="種類" onChange={(e) => set({ kind: e.target.value })}>
            <NativeSelectOption value="">（なし）</NativeSelectOption>
            {kinds.map((k) => <NativeSelectOption key={k} value={k}>{k}</NativeSelectOption>)}
            {f.kind && !kinds.includes(f.kind) ? <NativeSelectOption value={f.kind}>{f.kind}（設定になし）</NativeSelectOption> : null}
          </NativeSelect>
        </FieldRow>
      ) : null}
      {field("category") ? (
        <ChoiceField label="カテゴリー" value={f.category} any={categories.length > 0} options={categories.filter((c) => c.active || c.id === f.category).map((c) => [c.id, `${"　".repeat(c.depth)}${c.name}`])}
          known={categories.some((c) => c.id.toLowerCase() === f.category.toLowerCase())} missing="表になし" onChange={(category) => set({ category })} />
      ) : null}
      {field("country") ? (
        <ChoiceField label="国" value={f.country} any={countries.length > 0} options={countries.map(([code, name]) => [code, `${name}（${code}）`])} known={countries.some(([c]) => c === f.country)}
          missing="国のレイヤーになし" short onChange={(country) => set({ country })} />
      ) : null}
    </>
  );
}

/** 管理番号（撮像依頼がつながっていれば変えられない）。 */
function IdField({ words, f, set, a }: FieldsProps) {
  const linked = a?.requests?.total;
  return (
    <FieldRow label="管理番号" as="label" note={linked ? `撮像依頼 ${linked} 件が紐付いているため変更不可` : !a ? `空欄の場合は自動で付番（${words.idExample} の形式）` : undefined}>
      <Input className="h-7 flex-1" value={f.id} aria-label="管理番号" disabled={Boolean(linked)} onChange={(e) => set({ id: e.target.value })} />
    </FieldRow>
  );
}

function ParentField({ owner, list, f, set }: FieldsProps) {
  const name = (list.parents ?? []).find(([id]) => id.toUpperCase() === f.parent.trim().toUpperCase())?.[1];
  return (
    <FieldRow label="上位の地域" as="label">
      <Input className="h-7 flex-1" value={f.parent} aria-label="上位の地域" list={`${owner}-parents`} placeholder="管理番号" onChange={(e) => set({ parent: e.target.value })} />
      <datalist id={`${owner}-parents`}>{(list.parents ?? []).filter(([id]) => id !== f.id).slice(0, 3000).map(([id, x]) => <option key={id} value={id}>{x}</option>)}</datalist>
      {f.parent ? <Note>{name ?? "上位の地域が不明"}</Note> : null}
    </FieldRow>
  );
}

const HEX = /^#[0-9a-f]{6}$/i;
function ColorField({ f, set, a }: FieldsProps) {
  const shown = [f.color, a?.colorShown ?? ""].find((c) => HEX.test(c)) ?? "#f97316";
  return (
    <FieldRow label="色">
      <input type="color" className="h-6 w-10 cursor-pointer rounded border bg-transparent p-0" aria-label="色" value={shown} onChange={(e) => set({ color: e.target.value })} />
      {f.color ? <Button size="xs" variant="ghost" onClick={() => set({ color: "" })} title="空欄にする（カテゴリーの色を使用）">カテゴリーの色を使用</Button> : <Note>カテゴリーの色</Note>}
    </FieldRow>
  );
}

function DetailFields(d: FieldsProps) {
  const { list, f, set, field } = d;
  const teams = list.teams ?? [];
  return (
    <>
      {field("alias") ? <TextField label="別名" value={f.aliases} note="「,」区切り" onChange={(aliases) => set({ aliases })} /> : null}
      {field("id") ? <IdField {...d} /> : null}
      {field("parent") ? <ParentField {...d} /> : null}
      {field("ownerGroup") ? (
        <ChoiceField label="担当チーム" value={f.ownerGroup} any={teams.length > 0} options={teams.map((t) => [t, t])} known={teams.includes(f.ownerGroup)} missing="チームの表になし" onChange={(ownerGroup) => set({ ownerGroup })} />
      ) : null}
      {field("priority") ? (
        <FieldRow label="重要度" as="label" note="1（最も高い）〜1000。空欄の場合は依頼の既定と同じ 500">
          <Input className="h-7 w-24" inputMode="numeric" value={f.priority} aria-label="重要度" placeholder="500" onChange={(e) => set({ priority: e.target.value })} />
        </FieldRow>
      ) : null}
      {field("color") ? <ColorField {...d} /> : null}
      {field("nameEn") ? <TextField label="英語の名前" value={f.nameEn} onChange={(nameEn) => set({ nameEn })} /> : null}
      {field("note") ? <FieldRow label="メモ" as="label"><Textarea className="min-h-12 flex-1 text-xs" value={f.note} aria-label="メモ" onChange={(e) => set({ note: e.target.value })} /></FieldRow> : null}
      {field("active") ? (
        <FieldRow label="有効">
          <Check checked={f.active} onChange={(v) => set({ active: v })} className="text-xs" title="外すと停止中（削除の代わり。一覧では「停止中も」で表示）">有効</Check>
        </FieldRow>
      ) : null}
    </>
  );
}

/** 開いた地域（か新しい地域）の欄と、「更新」「保存」「取消」。 */
export function AreaFormBox({ words, owner, list, f, set, tab, setTab, detail, images, canEdit, edited, drawn, busy, onSave, onUndo }: {
  words: FormWords; owner: string; list: OrgList; f: AreaForm; set: (patch: Partial<AreaForm>) => void; tab: Tab; setTab: (t: Tab) => void;
  detail: Detail | null; images: AreaImages | null | "wait"; canEdit: boolean; edited: boolean; drawn: boolean; busy: boolean; onSave: () => void; onUndo: () => void;
}) {
  const { title } = words;
  const a = detail?.area;
  const has = new Set(list.has ?? []);
  const fields: FieldsProps = { words, owner, list, f, set, a, field: (role) => has.has(role) };
  const following = drawn ? a?.requests?.following : 0;
  return (
    <div className="orgAreaForm flex flex-col rounded border px-2 py-1">
      <Bar className="pb-0.5">
        <span className="text-xs font-medium">{a ? (canEdit ? `「${a.name}」を編集` : `「${a.name}」`) : `新しい${title}`}</span>
        <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)} className="ml-auto">
          <TabsList className="h-6!">
            <TabsTrigger value="basic" className="px-2 text-xs">基本</TabsTrigger>
            <TabsTrigger value="detail" className="px-2 text-xs">詳細</TabsTrigger>
          </TabsList>
        </Tabs>
      </Bar>
      <fieldset disabled={!canEdit} className="contents">
        {tab === "basic" ? <BasicFields {...fields} /> : <DetailFields {...fields} />}
      </fieldset>
      <FieldRow label="形">
        <ShapeField owner={owner} kind="polygon" label={`${title}${f.name ? `「${f.name}」` : ""}`} shown={shapeOf(a)} word="地域" empty="形なし" disabled={!canEdit} />
      </FieldRow>
      {a ? <AreaFacts a={a} requests={detail?.requests ?? []} images={images} problems={detail?.problems ?? []} /> : null}
      {canEdit ? (
        <Bar className="pt-1">
          <Button size="sm" className="orgAreaSave" disabled={busy || (Boolean(a) && !edited)} onClick={onSave}>{a ? "更新" : "保存"}</Button>
          {edited ? <Button size="sm" variant="ghost" disabled={busy} onClick={onUndo}>取消</Button> : null}
          {following ? <Note>形を変更すると、地域の形に合わせる撮像依頼 {following} 件もこの形に変更</Note> : null}
        </Bar>
      ) : null}
    </div>
  );
}

/** 開いた地域のこと: つながる撮像依頼・この地域の画像・更新。 */
function AreaFacts({ a, requests, images, problems }: { a: OrgArea; requests: LinkedRequest[]; images: AreaImages | null | "wait"; problems: string[] }) {
  const r = a.requests;
  return (
    <div className="orgAreaFacts mt-1 flex flex-col gap-0.5 border-t pt-1 text-xs">
      <div>
        <span className="text-muted-foreground">撮像依頼: </span>
        {r?.total ? `${r.total} 件（有効 ${r.active}・地域の形に合わせる ${r.following}）` : "紐付く依頼なし"}
      </div>
      {requests.length ? (
        <ul className="orgAreaRequests ml-2 flex max-h-24 flex-col overflow-auto">
          {requests.map((x) => (
            <li key={`${x.store}\t${x.id}`} className="flex gap-1.5">
              <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap" title={`${x.store}: ${x.id}`}>{x.name}</span>
              <span className="shrink-0">{x.status}</span>
              <span className="shrink-0 text-muted-foreground">{x.follow ? "形に合わせる" : "形は依頼のまま"}</span>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="orgAreaImages">
        <span className="text-muted-foreground">この地域の画像: </span>
        {images === "wait" ? "検索中…" : !images ? "取得不可" : images.last
          ? `最新 ${when(images.last.time)}（${[images.last.sensor, images.last.catalog].filter(Boolean).join("・")}）・直近 ${images.days} 日 ${images.recent} 枚`
          : `なし（直近 ${images.days} 日 ${images.recent} 枚）`}
      </div>
      <div className="text-muted-foreground">更新: {a.updatedAt ? `${when(a.updatedAt)}${a.updatedBy ? `（${a.updatedBy}）` : ""}` : "不明"}・{a.shape}</div>
      {[...problems, ...(images && images !== "wait" ? images.problems : [])].map((x) => <Note key={x} className="text-warning">{x}</Note>)}
    </div>
  );
}
