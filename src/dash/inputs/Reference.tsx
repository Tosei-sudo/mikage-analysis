// 入力「参考情報」: 出典つきの参考情報を入れる・直す・消す（作った人か管理者）。場所は地図のパネルで置く。ほかのパネルで選んだ
// 観測記録（か、その対象物）に紐付ける・外す。MIKAGE の「参考情報」と同じ（書くのは MIKAGE: mikage/input/reference/…）。
import { useEffect, useRef, useState } from "react";
import { LinkIcon, PlusIcon, RefreshCwIcon, UnlinkIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Bar, Check, FieldRow, Note, Notice } from "@/components/app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { modal, status } from "../../core/esri";
import { el } from "../../core/util";
import { msOfText, timeText } from "../../core/zone";
import * as dr from "../drawn";
import { written } from "../input-api";
import { type InputProps, useAct, useMended, when } from "./common";
import { ITEM_WORDS } from "./items";
import { ShapeField, useEditForm, useLinkItems } from "./Linked";
import { changesOf } from "./forms";

export interface Info {
  id: string;
  title: string;
  time: number | null;
  published: number | null;
  source: string;
  sourceRef: string;
  sourceText: string;
  reliability: string;
  summary: string;
  kind: string;
  areaId: string;
  note: string;
  /** 機密区分のレベルと、情報の種類の名前。 */
  level?: string;
  categories?: string[];
  lon: number | null;
  lat: number | null;
  createdBy: string;
  createdAt: number | null;
  mayDelete: boolean;
}
interface Of {
  infos: Info[];
  links: { info: string; type: string; id: string; label: string }[];
}

/** 入力欄の値（日時は画面の言葉のまま）。 */
interface Form {
  id: string;
  title: string;
  time: string;
  published: string;
  source: string;
  sourceRef: string;
  reliability: string;
  kind: string;
  summary: string;
  note: string;
  level: string;
  categories: string[];
  place: dr.Shape | null;
}

const blank = (): Form => ({ id: "", title: "", time: timeText(Date.now()), published: "", source: "", sourceRef: "", reliability: "", kind: "", summary: "", note: "", level: "", categories: [], place: null });
const formOf = (x: Info): Form => ({
  id: x.id, title: x.title, time: x.time === null ? "" : timeText(x.time), published: x.published === null ? "" : timeText(x.published),
  source: x.source, sourceRef: x.sourceRef, reliability: x.reliability, kind: x.kind, summary: x.summary, note: x.note, level: x.level ?? "", categories: x.categories ?? [],
  place: x.lon !== null && x.lat !== null ? { kind: "point", point: [x.lon, x.lat] } : null,
});

/** 日時の欄 → ms（空は null。読めなければ理由を投げる）。 */
function msOf(text: string, what: string): number | null {
  if (!text.trim()) return null;
  const v = msOfText(text);
  if (v === null) throw new Error(`${what}の日時の形式が不正（YYYY-MM-DD HH:MM）`);
  return v;
}

const valuesOf = (f: Form) => ({
  title: f.title, time: msOf(f.time, "出来事"), published: msOf(f.published, "発表"), source: f.source, sourceRef: f.sourceRef,
  reliability: f.reliability, kind: f.kind, summary: f.summary, note: f.note,
});

export function ReferenceInput({ p, part, state, wall, targets, call }: InputProps) {
  const reliabilities = (Array.isArray(state.reliabilities) ? state.reliabilities : []) as string[];
  // 機密区分: 表の区分から上だけ、表の区分の情報の種類は外せない（区分の設定・列がなければ欄は出ない）
  const levels = (Array.isArray(state.levels) ? state.levels : []) as string[];
  const kinds = (Array.isArray(state.categories) ? state.categories : []) as string[];
  const fixed = (Array.isArray(state.fixedCategories) ? state.fixedCategories : []) as string[];
  const canLink = state.links === true;
  const owner = `reference:${p.id}`;
  const linked = useLinkItems(p, part, targets);
  const [of, setOf] = useState<"row" | "thing">("row");
  const items = canLink ? linked.items(linked.thing ? of : "row") : [];
  const word = items.length ? ITEM_WORDS[items[0].type] : linked.type ? ITEM_WORDS[linked.type] : "項目";
  const [list, setList] = useState<Info[] | null>(null);
  const [links, setLinks] = useState<Of["links"]>([]);
  const [more, setMore] = useState(false);
  const { f, opened, set, open, send, leave } = useEditForm<Form>(owner, "参考情報", blank);
  const [link, setLink] = useState(true);
  const act = useAct();
  useMended(act, f, dr.drawnOf(owner));
  const seen = written.value.at;
  const key = items.map((x) => `${x.type}:${x.id}`).join(",");
  // 前の頼みの答えがあとから来ても使わない（選び直した・書いたあとの読み直しが重なったとき）
  const asked = useRef(0);
  const load = () => void act.run(async () => {
    const n = ++asked.current;
    if (items.length) {
      const v = await call<Of>("of", { items });
      if (n !== asked.current) return;
      setList(v.infos);
      setLinks(v.links);
      setMore(false);
    } else {
      const v = await call<{ infos: Info[]; more: boolean }>("recent", { days: 30 });
      if (n !== asked.current) return;
      setList(v.infos);
      setLinks([]);
      setMore(v.more);
    }
  });
  useEffect(load, [key, seen]); // eslint-disable-line react-hooks/exhaustive-deps
  /** 別の参考情報（なければ新しい欄）を開く。 */
  const change = async (x?: Info) => {
    if (await leave()) open(x ? formOf(x) : blank());
  };
  const editing = list?.find((x) => x.id === f.id) ?? null;
  const save = () => void act.save(async () => {
    const t = msOf(f.time, "出来事");
    if (!f.title.trim()) throw new Error("題名を入力");
    if (t === null) throw new Error("出来事の日時を入力");
    const values = { ...valuesOf(f), ...(levels.length ? { level: f.level || levels[0], categories: f.categories } : {}) };
    const point = (dr.drawnOf(owner) ?? f.place)?.point ?? null;
    const moved = !f.id || JSON.stringify(point) !== JSON.stringify(opened.place?.point ?? null);
    const info = {
      ...(f.id ? { id: f.id, ...changesOf(values, { ...valuesOf(opened), ...(levels.length ? { level: opened.level, categories: opened.categories } : {}) }) } : values),
      ...(moved ? { lon: point?.[0] ?? null, lat: point?.[1] ?? null } : {}),
    };
    const saved = send();
    const v = await call<{ info: Info; new: boolean; added: number; there: number }>("save", { info, links: link && items.length ? items : [] });
    saved(formOf(v.info));
    const linkedText = v.added || v.there ? `・紐付け ${v.added} 件${v.there ? `（${v.there} 件は紐付け済み）` : ""}` : "";
    status(`参考情報「${v.info.title}」を${v.new ? "保存" : "更新"}${linkedText}`);
  });
  const remove = () => void act.run(async () => {
    if (!editing) return;
    const yes = await modal("参考情報の削除", [el("p", { text: `「${editing.title}」を削除（紐付けも削除。紐付けた項目は残る）` })],
      [{ label: "取消", value: null }, { label: "削除", value: true, cls: "primary" }]);
    if (!yes) return;
    const v = await call<{ title: string; removed: number }>("delete", { id: editing.id });
    open(blank());
    status(`参考情報「${v.title}」を削除（紐付け ${v.removed} 件も）`);
  });
  const linkTo = (x: Info, unlink = false) => void act.run(async () => {
    const v = await call<{ added?: number; there?: number; removed?: number }>("link", { ids: [x.id], items, unlink });
    status(unlink ? `「${x.title}」の紐付けを解除（${v.removed ?? 0} 件）` : `「${x.title}」に紐付け ${v.added ?? 0} 件${v.there ? `（${v.there} 件は紐付け済み）` : ""}`);
  });
  const linksOf = (id: string) => links.filter((l) => l.info === id);
  return (
    <div className="referenceInput flex flex-col gap-1.5 text-sm">
      {linked.thing && canLink ? (
        <Bar>
          <span className="text-xs text-muted-foreground">紐付け先</span>
          <NativeSelect size="sm" value={of} aria-label="紐付け先" onChange={(e) => setOf(e.target.value as "row" | "thing")}>
            <NativeSelectOption value="row">選択した観測記録</NativeSelectOption>
            <NativeSelectOption value="thing">その対象物</NativeSelectOption>
          </NativeSelect>
          <Note>{items.length} 件</Note>
        </Bar>
      ) : null}
      <Bar>
        <span className="text-xs font-medium">{items.length ? `選択した${word}の参考情報` : "最近の参考情報（30 日）"}</span>
        <Button size="icon-xs" variant="ghost" aria-label="最新を取得" title="最新を取得" disabled={act.busy} onClick={load}><RefreshCwIcon /></Button>
        {list ? <Note>{list.length}{more ? " 件以上" : " 件"}</Note> : null}
      </Bar>
      {!list ? (act.busy ? <Spinner /> : null) : !list.length ? <Note>{items.length ? "紐付いた参考情報なし" : "参考情報なし"}</Note> : (
        <ul className="infoList flex max-h-48 flex-col overflow-auto rounded border">
          {list.map((x) => (
            <li key={x.id} data-info={x.id} className={cn("infoRow flex items-center gap-1.5 border-t px-1.5 py-0.5 first:border-t-0", f.id === x.id && "bg-muted/60")}>
              <button type="button" className="min-w-0 flex-1 text-left" onClick={() => void change(x)} title="押すと下の欄で編集">
                <div className="overflow-hidden text-ellipsis whitespace-nowrap font-medium">{x.title}</div>
                <div className="overflow-hidden text-xs text-ellipsis whitespace-nowrap text-muted-foreground">
                  {[when(x.time), x.sourceText, x.reliability, items.length ? linksOf(x.id).map((l) => l.label || l.id).join("・") : ""].filter(Boolean).join("　")}
                </div>
              </button>
              {!wall && canLink && items.length ? (
                linksOf(x.id).length
                  ? <Button size="icon-xs" variant="ghost" aria-label="紐付けを解除" title={`選択した${word}との紐付けを解除`} disabled={act.busy} onClick={() => linkTo(x, true)}><UnlinkIcon /></Button>
                  : null
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {act.error ? <Notice tone="bad">{act.error}</Notice> : null}
      {wall ? null : (
        <div className="referenceForm flex flex-col rounded border px-2 py-1">
          <Bar className="pb-0.5">
            <span className="text-xs font-medium">{f.id ? "参考情報を編集" : "新しい参考情報"}</span>
            {f.id ? <Button size="xs" variant="ghost" className="ml-auto" onClick={() => void change()}><PlusIcon />新規</Button> : null}
          </Bar>
          <FieldRow label="題名" as="label"><Input className="h-7 flex-1" value={f.title} aria-label="題名" onChange={(e) => set({ title: e.target.value })} /></FieldRow>
          <FieldRow label="出来事の日時" as="label"><Input className="h-7 w-44" value={f.time} placeholder="YYYY-MM-DD HH:MM" aria-label="出来事の日時" onChange={(e) => set({ time: e.target.value })} /></FieldRow>
          <FieldRow label="発表日時" as="label"><Input className="h-7 w-44" value={f.published} placeholder="YYYY-MM-DD HH:MM" aria-label="発表日時" onChange={(e) => set({ published: e.target.value })} /></FieldRow>
          <FieldRow label="出典"><Input className="h-7 min-w-24 flex-1" value={f.source} placeholder="〇〇新聞・〇〇省 など" aria-label="出典" onChange={(e) => set({ source: e.target.value })} /></FieldRow>
          <FieldRow label="文書番号・URL"><Input className="h-7 flex-1" value={f.sourceRef} aria-label="文書番号・URL" onChange={(e) => set({ sourceRef: e.target.value })} /></FieldRow>
          <FieldRow label="確度">
            <NativeSelect size="sm" value={f.reliability} aria-label="確度" onChange={(e) => set({ reliability: e.target.value })}>
              <NativeSelectOption value="">（なし）</NativeSelectOption>
              {[...reliabilities, ...(f.reliability && !reliabilities.includes(f.reliability) ? [f.reliability] : [])].map((r) => <NativeSelectOption key={r} value={r}>{r}</NativeSelectOption>)}
            </NativeSelect>
            <Input className="h-7 min-w-20 flex-1" value={f.kind} placeholder="分類" aria-label="分類" onChange={(e) => set({ kind: e.target.value })} />
          </FieldRow>
          <FieldRow label="要旨"><Textarea className="min-h-12 text-sm" value={f.summary} aria-label="要旨" onChange={(e) => set({ summary: e.target.value })} /></FieldRow>
          <FieldRow label="メモ"><Input className="h-7 flex-1" value={f.note} aria-label="メモ" onChange={(e) => set({ note: e.target.value })} /></FieldRow>
          {levels.length ? (
            <FieldRow label="機密区分">
              <NativeSelect size="sm" value={levels.includes(f.level) ? f.level : levels[0]} aria-label="機密区分" title="この参考情報の区分。表の区分より下は選択不可" onChange={(e) => set({ level: e.target.value })}>
                {levels.map((x) => <NativeSelectOption key={x} value={x}>{x}</NativeSelectOption>)}
              </NativeSelect>
              {[...kinds, ...f.categories.filter((x) => !kinds.includes(x))].map((x) => (
                <Check key={x} checked={fixed.includes(x) || f.categories.includes(x)} disabled={fixed.includes(x)} className="text-xs"
                  onChange={(on) => set({ categories: on ? [...f.categories, x] : f.categories.filter((c) => c !== x) })}>{x}</Check>
              ))}
            </FieldRow>
          ) : null}
          <FieldRow label="場所">
            <ShapeField owner={owner} kind="point" label="参考情報の場所" shown={f.place} word="場所" empty="場所なし" onClear={() => set({ place: null })} />
          </FieldRow>
          <Bar className="pt-1">
            <Button size="sm" disabled={act.busy} onClick={save}>{f.id ? "更新" : "保存"}</Button>
            {canLink && items.length ? (
              <Check checked={link} onChange={setLink} className="text-xs"><LinkIcon className="size-3" />選択した{word}（{items.length} 件）に紐付け</Check>
            ) : null}
            {editing?.mayDelete ? <Button size="sm" variant="ghost" className="ml-auto text-destructive" disabled={act.busy} onClick={remove}>削除</Button> : null}
          </Bar>
          {editing ? <Note>作成: {[editing.createdBy, when(editing.createdAt)].filter(Boolean).join("・")}</Note> : null}
        </div>
      )}
    </div>
  );
}
