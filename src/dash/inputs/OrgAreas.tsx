// 入力「共有の関心地域」: 組織の関心地域（地名のレイヤー TBL_NAMED_AREA の用途 関心地域・両方）を地図のパネルで描いて
// 登録し、一覧で見直して直す（tsudo 2026-12-19: 「点じゃなくてポリゴンなら」）。欄は MIKAGE の「関心地域・地点 ▸ 共有」
// タブと同じ（基本・詳細）。削除はなし（有効を外す）。形は描く・足す（重なりは 1 つに）・頂点を直す・部分を消す。
// 一覧はほかのパネルの選択（scope）と言葉で絞り、行を押すとダッシュボードの選択に。書くのは MIKAGE（mikage/input/org_areas/…:
// 「共有」タブと同じ決まり。形を変えたら、つながる撮像依頼が地域の形に合わせ、観測記録の属性ルールを流し直す）。
import { useEffect, useMemo, useRef, useState } from "react";
import { PlusIcon, RefreshCwIcon, SearchIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Bar, Check, FieldRow, Note, Notice } from "@/components/app";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { status } from "../../core/esri.js";
import * as dr from "../drawn";
import { written } from "../input-api";
import * as st from "../state";
import {
  type AreaForm, type AreaImages, type AreaSort, type LinkedRequest, type OrgArea, type OrgList, SORT_WORDS, STOPPED,
  areasShown, blankForm, formChanges, formEdited, formOf, formProblem, markCounts, marksOf, requestsText,
} from "../org-areas";
import { type InputProps, useAct, when } from "./common";
import { keepTyped } from "./forms";
import { ShapeField, askDiscard, clearDrawn, sentShape } from "./Linked";

/** 一覧にはじめに出す数（「さらに表示」で足す）。 */
const STEP = 200;

interface Detail {
  area: OrgArea;
  requests: LinkedRequest[];
  problems: string[];
}

const shapeOf = (a: OrgArea | undefined): dr.Shape | null => {
  const rings = dr.openRings(a?.rings ?? []);
  return rings.length ? { kind: "polygon", rings } : null;
};

export function OrgAreasInput({ p, state, wall, scope, column, call }: InputProps) {
  const title = typeof state.label === "string" && state.label ? state.label : "共有の関心地域";
  const kinds = (Array.isArray(state.kinds) ? state.kinds : []) as [string, string][];
  const uses = (Array.isArray(state.uses) ? state.uses : ["地名", "関心地域", "両方"]) as string[];
  const idExample = typeof state.idExample === "string" ? state.idExample : "";
  const owner = `org_areas:${p.id}`;
  const [list, setList] = useState<OrgList | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [find, setFind] = useState("");
  const [sort, setSort] = useState<AreaSort>("name");
  const [mark, setMark] = useState("");
  const [stopped, setStopped] = useState(false);
  const [more, setMore] = useState(STEP);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [images, setImages] = useState<AreaImages | null | "wait">(null);
  const [f, setF] = useState<AreaForm>(blankForm);
  const [tab, setTab] = useState<"basic" | "detail">("basic");
  const [said, setSaid] = useState<string[]>([]);
  const act = useAct();
  const seen = written.value.at;
  const askedList = useRef(0);
  const askedArea = useRef(0);

  const load = (fresh = false) => void act.run(async () => {
    const n = ++askedList.current;
    const v = await call<OrgList>("list", { show: showAll ? "all" : "interest", fresh });
    if (n === askedList.current) setList(v);
  });
  useEffect(() => load(), [seen, showAll]); // eslint-disable-line react-hooks/exhaustive-deps

  const has = useMemo(() => new Set(list?.has ?? []), [list]);
  const canEdit = Boolean(list?.editable) && !wall;
  const drawn = dr.drawnOf(owner);
  const edited = formEdited(f, detail?.area ?? null, has) || Boolean(drawn);
  const filter = { scope: scope ?? null, find, mark, stopped };
  const shown = useMemo(() => (list ? areasShown(list.areas, filter, sort) : []), [list, scope, find, mark, stopped, sort]); // eslint-disable-line react-hooks/exhaustive-deps
  const marks = useMemo(() => markCounts(list?.areas ?? []), [list]);

  // ダッシュボードの選択（このパネルが選んだ地域）
  const own = st.selections.value.find((x) => x.panel === p.id);
  const picked = new Set((column && own && !own.not && own.dims.length === 1 && own.dims[0] === column ? own.tuples : []).map((t) => String(t[0]).toUpperCase()));

  const discard = async (): Promise<boolean> => !edited || askDiscard(title);
  /** 地域を開く。saved: 保存したばかりの値（読み直しの答えを待つ間に始めた直し・描いた形は残す）。 */
  const openArea = (oid: number, saved?: OrgArea) => void act.run(async () => {
    const n = ++askedArea.current;
    const v = await call<Detail>("get", { oid });
    if (n !== askedArea.current) return;
    if (!saved) clearDrawn(owner);
    setDetail(v);
    setF((x) => (saved ? keepTyped(x, formOf(saved), formOf(v.area)) : formOf(v.area)));
    // 画像の検索は時間がかかるので待たせない（その間も直して「更新」できる）
    setImages("wait");
    void call<AreaImages>("images", { oid }).catch(() => null).then((got) => {
      if (n === askedArea.current) setImages(got);
    });
  });
  const pick = async (a: OrgArea, add: boolean) => {
    if (column && a.id && !(picked.size === 1 && picked.has(a.id.toUpperCase()) && !add)) st.selectKeys(p, column, [a.id], a.name, add);
    if (add || a.oid === null || a.oid === detail?.area.oid) return;
    if (!(await discard())) return;
    setSaid([]);
    openArea(a.oid);
  };
  const fresh = async () => {
    if (!(await discard())) return;
    askedArea.current += 1;
    clearDrawn(owner);
    setDetail(null);
    setImages(null);
    setF(blankForm());
    setTab("basic");
    setSaid([]);
  };
  const undo = () => {
    clearDrawn(owner);
    setF(detail ? formOf(detail.area) : blankForm());
  };

  // ほかのパネルの選択で 1 つに絞れたら、その地域を開く（直している途中なら開かない）
  const only = scope && shown.length === 1 ? shown[0] : null;
  useEffect(() => {
    if (only && only.oid !== null && only.oid !== detail?.area.oid && !edited) openArea(only.oid);
  }, [only?.oid]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = () => void act.run(async () => {
    const problem = formProblem(f, dr.hasShape(drawn) || dr.hasShape(shapeOf(detail?.area)));
    if (problem) throw new Error(problem);
    const body = {
      area: formChanges(f, detail?.area ?? null, has),
      ...(drawn ? { rings: dr.closedRings(drawn) } : {}),
      ...(detail?.area.updatedAt ? { seen: detail.area.updatedAt } : {}),
    };
    const clear = sentShape(owner);
    const n = askedArea.current;
    const v = await call<{ area: OrgArea; new: boolean; said: string[] }>("save", body);
    status(v.said[0] ?? `${title}「${v.area.name}」を保存`);
    if (n !== askedArea.current) return; // 待つ間に別の地域を開いた
    clear();
    setSaid(v.said.slice(1));
    if (v.area.oid !== null) {
      setDetail({ area: v.area, requests: detail?.requests ?? [], problems: [] });
      setF((x) => keepTyped(x, f, formOf(v.area)));
      openArea(v.area.oid, v.area);
    }
  });

  const set = (patch: Partial<AreaForm>) => setF({ ...f, ...patch });
  const a = detail?.area;
  const word = "地域";
  const field = (role: string) => has.has(role);
  const kindNames = kinds.map((k) => k[0]);
  const categories = list?.categories ?? [];
  const countries = list?.countries ?? [];
  const teams = list?.teams ?? [];

  return (
    <div className="orgAreasInput flex min-h-0 flex-col gap-1.5 text-sm">
      <Bar>
        <span className="text-xs font-medium">{title}</span>
        <Button size="icon-xs" variant="ghost" aria-label="最新を取得" title="最新を取得" disabled={act.busy} onClick={() => load(true)}><RefreshCwIcon /></Button>
        {list ? <Note className="orgAreaCount">{shown.length === list.areas.length ? `${list.areas.length} 件` : `${shown.length} / ${list.areas.length} 件`}</Note> : null}
        {canEdit ? <Button size="xs" variant="ghost" className="ml-auto" onClick={() => void fresh()}><PlusIcon />新しく</Button> : null}
      </Bar>
      <Bar className="orgAreaFilters">
        <div className="relative min-w-28 flex-1">
          <SearchIcon className="pointer-events-none absolute top-1.5 left-1.5 size-3.5 text-muted-foreground" />
          <Input className="h-7 pl-6 text-xs" value={find} aria-label="名前・よみがな・別名・管理番号で絞り込む" placeholder="名前・よみがな・管理番号"
            onChange={(e) => { setFind(e.target.value); setMore(STEP); }} />
        </div>
        <NativeSelect size="sm" value={sort} aria-label="並び" onChange={(e) => setSort(e.target.value as AreaSort)}>
          {(Object.keys(SORT_WORDS) as AreaSort[]).map((k) => <NativeSelectOption key={k} value={k}>{SORT_WORDS[k]}</NativeSelectOption>)}
        </NativeSelect>
        <NativeSelect size="sm" value={mark} aria-label="見直しの目印" title="見直しの目印で絞り込む" onChange={(e) => { setMark(e.target.value); setMore(STEP); }}>
          <NativeSelectOption value="">目印: すべて</NativeSelectOption>
          <NativeSelectOption value="any">目印のあるもの</NativeSelectOption>
          {marks.map(([m, n]) => <NativeSelectOption key={m} value={m}>{m}（{n}）</NativeSelectOption>)}
        </NativeSelect>
        <Check checked={stopped} onChange={setStopped} className="text-xs" title="有効でない地域も出す">{STOPPED}も</Check>
        <Check checked={showAll} onChange={setShowAll} className="text-xs" title="用途が地名だけの行も出す">地名も</Check>
      </Bar>
      {!list ? (act.busy ? <Spinner /> : null) : !shown.length ? (
        <Note>{list.areas.length ? "条件に合う地域なし" : `${title}なし${canEdit ? "（「新しく」から地図のパネルで描く）" : ""}`}</Note>
      ) : (
        <ul className="orgAreaList flex max-h-52 min-h-16 flex-col overflow-auto rounded border">
          {shown.slice(0, more).map((x) => {
            const ms = marksOf(x);
            const req = requestsText(x.requests);
            return (
              <li key={x.key} data-org-area={x.id || x.key} className={cn("orgAreaRow border-t first:border-t-0", (a?.oid === x.oid || (x.id && picked.has(x.id.toUpperCase()))) && "bg-muted/60", !x.active && "opacity-60")}>
                <button type="button" className="flex w-full items-center gap-1.5 px-1.5 py-0.5 text-left" title="押して開く（Ctrl で選択に足す）"
                  onClick={(e) => void pick(x, e.ctrlKey || e.metaKey || e.shiftKey)}>
                  <span className="size-3 shrink-0 rounded-sm border" style={{ background: x.colorShown || "transparent" }} />
                  <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap">
                    <span className="font-medium">{x.name}</span>
                    {x.id ? <span className="ml-1 text-xs text-muted-foreground">{x.id}</span> : null}
                  </span>
                  {req ? <span className="shrink-0 text-xs text-muted-foreground">{req}</span> : null}
                  {ms.map((m) => <Badge key={m} variant={m === STOPPED ? "outline" : "secondary"} className="orgAreaMark h-4 shrink-0 px-1 text-[10px] font-normal">{m}</Badge>)}
                </button>
              </li>
            );
          })}
          {shown.length > more ? (
            <li className="border-t px-1.5 py-0.5"><Button size="xs" variant="ghost" onClick={() => setMore(more + STEP)}>さらに表示（残り {shown.length - more}）</Button></li>
          ) : null}
        </ul>
      )}
      {list?.problems.length ? <Notice tone="warn">{list.problems.join("\n")}</Notice> : null}
      {list && !list.editable && !wall ? <Notice tone="warn">地名のレイヤーがマップサービスなので変更不可（管理者に連絡: namedAreas に …/FeatureServer/&lt;n&gt;）</Notice> : null}
      {act.error ? <Notice tone="bad">{act.error}</Notice> : null}
      {said.length ? <Notice className="orgAreaSaid">{said.join("\n")}</Notice> : null}
      {list && (a || canEdit) ? (
        <div className="orgAreaForm flex flex-col rounded border px-2 py-1">
          <Bar className="pb-0.5">
            <span className="text-xs font-medium">{a ? (canEdit ? `「${a.name}」を直す` : `「${a.name}」`) : `新しい${title}`}</span>
            <Tabs value={tab} onValueChange={(v) => setTab(v as "basic" | "detail")} className="ml-auto">
              <TabsList className="h-6!">
                <TabsTrigger value="basic" className="px-2 text-xs">基本</TabsTrigger>
                <TabsTrigger value="detail" className="px-2 text-xs">詳細</TabsTrigger>
              </TabsList>
            </Tabs>
          </Bar>
          <fieldset disabled={!canEdit} className="contents">
            {tab === "basic" ? (
              <>
                <FieldRow label="名前" as="label"><Input className="h-7 flex-1" value={f.name} aria-label="名前" onChange={(e) => set({ name: e.target.value })} /></FieldRow>
                {field("kana") ? <FieldRow label="よみがな" as="label"><Input className="h-7 flex-1" value={f.kana} aria-label="よみがな" onChange={(e) => set({ kana: e.target.value })} /></FieldRow> : null}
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
                      {kindNames.map((k) => <NativeSelectOption key={k} value={k}>{k}</NativeSelectOption>)}
                      {f.kind && !kindNames.includes(f.kind) ? <NativeSelectOption value={f.kind}>{f.kind}（設定になし）</NativeSelectOption> : null}
                    </NativeSelect>
                  </FieldRow>
                ) : null}
                {field("category") ? (
                  <FieldRow label="カテゴリー" as="label">
                    {categories.length ? (
                      <NativeSelect size="sm" value={f.category} aria-label="カテゴリー" onChange={(e) => set({ category: e.target.value })}>
                        <NativeSelectOption value="">（なし）</NativeSelectOption>
                        {categories.filter((c) => c.active || c.id === f.category).map((c) => (
                          <NativeSelectOption key={c.id} value={c.id}>{"　".repeat(c.depth)}{c.name}</NativeSelectOption>
                        ))}
                        {f.category && !categories.some((c) => c.id.toLowerCase() === f.category.toLowerCase()) ? <NativeSelectOption value={f.category}>{f.category}（表になし）</NativeSelectOption> : null}
                      </NativeSelect>
                    ) : <Input className="h-7 flex-1" value={f.category} aria-label="カテゴリー" onChange={(e) => set({ category: e.target.value })} />}
                  </FieldRow>
                ) : null}
                {field("country") ? (
                  <FieldRow label="国" as="label">
                    {countries.length ? (
                      <NativeSelect size="sm" value={f.country} aria-label="国" onChange={(e) => set({ country: e.target.value })}>
                        <NativeSelectOption value="">（なし）</NativeSelectOption>
                        {countries.map(([code, name]) => <NativeSelectOption key={code} value={code}>{name}（{code}）</NativeSelectOption>)}
                        {f.country && !countries.some(([c]) => c === f.country) ? <NativeSelectOption value={f.country}>{f.country}（国のレイヤーになし）</NativeSelectOption> : null}
                      </NativeSelect>
                    ) : <Input className="h-7 w-24" value={f.country} aria-label="国" onChange={(e) => set({ country: e.target.value })} />}
                  </FieldRow>
                ) : null}
              </>
            ) : (
              <>
                {field("alias") ? <FieldRow label="別名" as="label" note="「,」で区切る"><Input className="h-7 flex-1" value={f.aliases} aria-label="別名" onChange={(e) => set({ aliases: e.target.value })} /></FieldRow> : null}
                {field("id") ? (
                  <FieldRow label="管理番号" as="label" note={a?.requests?.total ? `撮像依頼 ${a.requests.total} 件がつながっているので変更不可` : !a ? `空なら自動で付番（${idExample} の形）` : undefined}>
                    <Input className="h-7 flex-1" value={f.id} aria-label="管理番号" disabled={Boolean(a?.requests?.total)} onChange={(e) => set({ id: e.target.value })} />
                  </FieldRow>
                ) : null}
                {field("parent") ? (
                  <FieldRow label="上位の地域" as="label">
                    <Input className="h-7 flex-1" value={f.parent} aria-label="上位の地域" list={`${owner}-parents`} placeholder="管理番号" onChange={(e) => set({ parent: e.target.value })} />
                    <datalist id={`${owner}-parents`}>{(list.parents ?? []).filter(([id]) => id !== f.id).slice(0, 3000).map(([id, name]) => <option key={id} value={id}>{name}</option>)}</datalist>
                    {f.parent ? <Note>{list.parents.find(([id]) => id.toUpperCase() === f.parent.trim().toUpperCase())?.[1] ?? "上位の地域が不明"}</Note> : null}
                  </FieldRow>
                ) : null}
                {field("ownerGroup") ? (
                  <FieldRow label="担当チーム" as="label">
                    {teams.length ? (
                      <NativeSelect size="sm" value={f.ownerGroup} aria-label="担当チーム" onChange={(e) => set({ ownerGroup: e.target.value })}>
                        <NativeSelectOption value="">（なし）</NativeSelectOption>
                        {teams.map((t) => <NativeSelectOption key={t} value={t}>{t}</NativeSelectOption>)}
                        {f.ownerGroup && !teams.includes(f.ownerGroup) ? <NativeSelectOption value={f.ownerGroup}>{f.ownerGroup}（チームの表になし）</NativeSelectOption> : null}
                      </NativeSelect>
                    ) : <Input className="h-7 flex-1" value={f.ownerGroup} aria-label="担当チーム" onChange={(e) => set({ ownerGroup: e.target.value })} />}
                  </FieldRow>
                ) : null}
                {field("priority") ? (
                  <FieldRow label="重要度" as="label" note="1（最も高い）〜1000。空なら依頼の既定と同じ 500">
                    <Input className="h-7 w-24" inputMode="numeric" value={f.priority} aria-label="重要度" placeholder="500" onChange={(e) => set({ priority: e.target.value })} />
                  </FieldRow>
                ) : null}
                {field("color") ? (
                  <FieldRow label="色">
                    <input type="color" className="h-6 w-10 cursor-pointer rounded border bg-transparent p-0" aria-label="色"
                      value={/^#[0-9a-f]{6}$/i.test(f.color) ? f.color : (a?.colorShown && /^#[0-9a-f]{6}$/i.test(a.colorShown) ? a.colorShown : "#f97316")} onChange={(e) => set({ color: e.target.value })} />
                    {f.color ? <Button size="xs" variant="ghost" onClick={() => set({ color: "" })} title="空にする（カテゴリーの色）">カテゴリーの色に</Button> : <Note>カテゴリーの色</Note>}
                  </FieldRow>
                ) : null}
                {field("nameEn") ? <FieldRow label="英語の名前" as="label"><Input className="h-7 flex-1" value={f.nameEn} aria-label="英語の名前" onChange={(e) => set({ nameEn: e.target.value })} /></FieldRow> : null}
                {field("note") ? <FieldRow label="メモ" as="label"><Textarea className="min-h-12 flex-1 text-xs" value={f.note} aria-label="メモ" onChange={(e) => set({ note: e.target.value })} /></FieldRow> : null}
                {field("active") ? (
                  <FieldRow label="有効">
                    <Check checked={f.active} onChange={(v) => set({ active: v })} className="text-xs" title="外すと停止中（削除の代わり。一覧では「停止中も」で出す）">有効</Check>
                  </FieldRow>
                ) : null}
              </>
            )}
          </fieldset>
          <FieldRow label="形">
            <ShapeField owner={owner} kind="polygon" label={`${title}${f.name ? `「${f.name}」` : ""}`} shown={shapeOf(a)} word={word} empty="形なし" disabled={!canEdit} />
          </FieldRow>
          {a ? <AreaFacts a={a} requests={detail?.requests ?? []} images={images} problems={detail?.problems ?? []} /> : null}
          {canEdit ? (
            <Bar className="pt-1">
              <Button size="sm" className="orgAreaSave" disabled={act.busy || (Boolean(a) && !edited)} onClick={save}>{a ? "更新" : "保存"}</Button>
              {edited ? <Button size="sm" variant="ghost" disabled={act.busy} onClick={undo}>取消</Button> : null}
              {a?.requests?.following && drawn ? <Note>形を変えると、地域の形に合わせる撮像依頼 {a.requests.following} 件もこの形に</Note> : null}
            </Bar>
          ) : null}
        </div>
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
        {r?.total ? `${r.total} 件（有効 ${r.active}・地域の形に合わせる ${r.following}）` : "つながる依頼なし"}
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
          ? `最後 ${when(images.last.time)}（${[images.last.sensor, images.last.catalog].filter(Boolean).join("・")}）・直近 ${images.days} 日 ${images.recent} 枚`
          : `なし（直近 ${images.days} 日 ${images.recent} 枚）`}
      </div>
      <div className="text-muted-foreground">更新: {a.updatedAt ? `${when(a.updatedAt)}${a.updatedBy ? `（${a.updatedBy}）` : ""}` : "不明"}・{a.shape}</div>
      {[...problems, ...(images && images !== "wait" ? images.problems : [])].map((x) => <Note key={x} className="text-warning">{x}</Note>)}
    </div>
  );
}
