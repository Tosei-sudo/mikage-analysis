// 入力「共有の関心地域」: 組織の関心地域（地名のレイヤー TBL_NAMED_AREA の用途 関心地域・両方）を地図のパネルで描いて
// 登録し、一覧で見直して直す（tsudo 2026-12-19: 「点じゃなくてポリゴンなら」）。欄は MIKAGE の「関心地域・地点 ▸ 共有」
// タブと同じ（基本・詳細）。削除はなし（有効を外す）。形は描く・足す（重なりは 1 つに）・頂点を直す・部分を消す。
// 一覧はほかのパネルの選択（scope）と言葉で絞り、行を押すとダッシュボードの選択に。書くのは MIKAGE（mikage/input/org_areas/…:
// 「共有」タブと同じ決まり。形を変えたら、つながる撮像依頼が地域の形に合わせ、観測記録の属性ルールを流し直す）。
import { useEffect, useMemo, useRef, useState } from "react";
import { PlusIcon, RefreshCwIcon, SearchIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Bar, Check, Note, Notice } from "@/components/app";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { status } from "../../core/esri";
import * as dr from "../drawn";
import { written } from "../input-api";
import * as st from "../state";
import {
  type AreaForm, type AreaImages, type AreaSort, type OrgArea, type OrgList, SORT_WORDS, STOPPED, areasShown, blankForm, formChanges, formEdited, formOf, formProblem, markCounts,
  marksOf, requestsText,
} from "../org-areas";
import { type InputProps, useAct, useMended } from "./common";
import { keepTyped } from "./forms";
import { askDiscard, clearDrawn, sentShape } from "./Linked";
import { AreaFormBox, type Detail, type FormWords, type Tab, shapeOf } from "./OrgAreaForm";

/** 一覧にはじめに出す数（「さらに表示」で足す）。 */
const STEP = 200;

/** 一覧の絞り込みと並び。 */
interface View { find: string; sort: AreaSort; mark: string; stopped: boolean; showAll: boolean; more: number }
const VIEW: View = { find: "", sort: "name", mark: "", stopped: false, showAll: false, more: STEP };

/** このパネルが選んだ地域（管理番号の大文字）。 */
function pickedBy(panel: string, column: string | undefined): Set<string> {
  const own = st.selections.value.find((x) => x.panel === panel);
  const mine = column && own && !own.not && own.dims.length === 1 && own.dims[0] === column ? own.tuples : [];
  return new Set(mine.map((t) => String(t[0]).toUpperCase()));
}

/** 設定ファイルの言葉（窓口の答え）。 */
const wordsOf = (state: InputProps["state"]): FormWords => ({
  title: typeof state.label === "string" && state.label ? state.label : "共有の関心地域",
  kinds: ((Array.isArray(state.kinds) ? state.kinds : []) as [string, string][]).map((k) => k[0]),
  uses: (Array.isArray(state.uses) ? state.uses : ["地名", "関心地域", "両方"]) as string[],
  idExample: typeof state.idExample === "string" ? state.idExample : "",
});

export function OrgAreasInput({ p, state, wall, scope, column, call }: InputProps) {
  const words = wordsOf(state);
  const { title } = words;
  const owner = `org_areas:${p.id}`;
  const [list, setList] = useState<OrgList | null>(null);
  const [view, setView] = useState(VIEW);
  const { find, sort, mark, stopped, showAll } = view;
  const [detail, setDetail] = useState<Detail | null>(null);
  const [images, setImages] = useState<AreaImages | null | "wait">(null);
  const [f, setF] = useState<AreaForm>(blankForm);
  const [tab, setTab] = useState<Tab>("basic");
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
  useMended(act, f, drawn);
  const edited = formEdited(f, detail?.area ?? null, has) || Boolean(drawn);
  const filter = { scope: scope ?? null, find, mark, stopped };
  const shown = useMemo(() => (list ? areasShown(list.areas, filter, sort) : []), [list, scope, find, mark, stopped, sort]); // eslint-disable-line react-hooks/exhaustive-deps
  const marks = useMemo(() => markCounts(list?.areas ?? []), [list]);

  const picked = pickedBy(p.id, column);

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

  const save = () => void act.save(async () => {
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

  const a = detail?.area;
  return (
    <div className="orgAreasInput flex min-h-0 flex-col gap-1.5 text-sm">
      <Bar>
        <span className="text-xs font-medium">{title}</span>
        <Button size="icon-xs" variant="ghost" aria-label="最新を取得" title="最新を取得" disabled={act.busy} onClick={() => load(true)}><RefreshCwIcon /></Button>
        {list ? <Note className="orgAreaCount">{shown.length === list.areas.length ? `${list.areas.length} 件` : `${shown.length} / ${list.areas.length} 件`}</Note> : null}
        {canEdit ? <Button size="xs" variant="ghost" className="ml-auto" onClick={() => void fresh()}><PlusIcon />新しく</Button> : null}
      </Bar>
      <Filters view={view} set={(patch) => setView((v) => ({ ...v, ...patch }))} marks={marks} />
      {!list ? (act.busy ? <Spinner /> : null) : !shown.length ? (
        <Note>{list.areas.length ? "条件に合う地域なし" : `${title}なし${canEdit ? "（「新しく」から地図のパネルで描く）" : ""}`}</Note>
      ) : (
        <ul className="orgAreaList flex max-h-52 min-h-16 flex-col overflow-auto rounded border">
          {shown.slice(0, view.more).map((x) => (
            <Row key={x.key} x={x} on={Boolean(a?.oid === x.oid || (x.id && picked.has(x.id.toUpperCase())))} onPick={(add) => void pick(x, add)} />
          ))}
          {shown.length > view.more ? (
            <li className="border-t px-1.5 py-0.5"><Button size="xs" variant="ghost" onClick={() => setView((v) => ({ ...v, more: v.more + STEP }))}>さらに表示（残り {shown.length - view.more}）</Button></li>
          ) : null}
        </ul>
      )}
      <Messages list={list} wall={Boolean(wall)} error={act.error} said={said} />
      {list && (a || canEdit) ? (
        <AreaFormBox words={words} owner={owner} list={list} f={f} set={(patch) => setF({ ...f, ...patch })} tab={tab} setTab={setTab} detail={detail} images={images} canEdit={canEdit}
          edited={edited} drawn={Boolean(drawn)} busy={act.busy} onSave={save} onUndo={undo} />
      ) : null}
    </div>
  );
}

/** 一覧の絞り込みと並び。 */
function Filters({ view, set, marks }: { view: View; set: (patch: Partial<View>) => void; marks: [string, number][] }) {
  return (
    <Bar className="orgAreaFilters">
      <div className="relative min-w-28 flex-1">
        <SearchIcon className="pointer-events-none absolute top-1.5 left-1.5 size-3.5 text-muted-foreground" />
        <Input className="h-7 pl-6 text-xs" value={view.find} aria-label="名前・よみがな・別名・管理番号で絞り込む" placeholder="名前・よみがな・管理番号"
          onChange={(e) => set({ find: e.target.value, more: STEP })} />
      </div>
      <NativeSelect size="sm" value={view.sort} aria-label="並び" onChange={(e) => set({ sort: e.target.value as AreaSort })}>
        {(Object.keys(SORT_WORDS) as AreaSort[]).map((k) => <NativeSelectOption key={k} value={k}>{SORT_WORDS[k]}</NativeSelectOption>)}
      </NativeSelect>
      <NativeSelect size="sm" value={view.mark} aria-label="見直しの目印" title="見直しの目印で絞り込む" onChange={(e) => set({ mark: e.target.value, more: STEP })}>
        <NativeSelectOption value="">目印: すべて</NativeSelectOption>
        <NativeSelectOption value="any">目印のあるもの</NativeSelectOption>
        {marks.map(([m, n]) => <NativeSelectOption key={m} value={m}>{m}（{n}）</NativeSelectOption>)}
      </NativeSelect>
      <Check checked={view.stopped} onChange={(v) => set({ stopped: v })} className="text-xs" title="有効でない地域も出す">{STOPPED}も</Check>
      <Check checked={view.showAll} onChange={(v) => set({ showAll: v })} className="text-xs" title="用途が地名だけの行も出す">地名も</Check>
    </Bar>
  );
}

/** 一覧の 1 行（押すと開く）。 */
function Row({ x, on, onPick }: { x: OrgArea; on: boolean; onPick: (add: boolean) => void }) {
  const req = requestsText(x.requests);
  return (
    <li data-org-area={x.id || x.key} className={cn("orgAreaRow border-t first:border-t-0", on && "bg-muted/60", !x.active && "opacity-60")}>
      <button type="button" className="flex w-full items-center gap-1.5 px-1.5 py-0.5 text-left" title="押して開く（Ctrl で選択に足す）"
        onClick={(e) => onPick(e.ctrlKey || e.metaKey || e.shiftKey)}>
        <span className="size-3 shrink-0 rounded-sm border" style={{ background: x.colorShown || "transparent" }} />
        <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap">
          <span className="font-medium">{x.name}</span>
          {x.id ? <span className="ml-1 text-xs text-muted-foreground">{x.id}</span> : null}
        </span>
        {req ? <span className="shrink-0 text-xs text-muted-foreground">{req}</span> : null}
        {marksOf(x).map((m) => <Badge key={m} variant={m === STOPPED ? "outline" : "secondary"} className="orgAreaMark h-4 shrink-0 px-1 text-[10px] font-normal">{m}</Badge>)}
      </button>
    </li>
  );
}

/** 読めなかったもの・変更できない理由・誤り・保存の知らせ。 */
function Messages({ list, wall, error, said }: { list: OrgList | null; wall: boolean; error: string; said: string[] }) {
  return (
    <>
      {list?.problems.length ? <Notice tone="warn">{list.problems.join("\n")}</Notice> : null}
      {list && !list.editable && !wall ? <Notice tone="warn">地名のレイヤーがマップサービスなので変更不可（管理者に連絡: namedAreas に …/FeatureServer/&lt;n&gt;）</Notice> : null}
      {error ? <Notice tone="bad">{error}</Notice> : null}
      {said.length ? <Notice className="orgAreaSaid">{said.join("\n")}</Notice> : null}
    </>
  );
}
