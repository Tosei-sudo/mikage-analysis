// 入力「個人の関心地域・地点」: 自分の関心地点・地域を地図のパネルで置く・描いて保存し、名前・色・メモ・形を直す・消す。
// MIKAGE の「関心地域・地点」と同じ（自分の行だけ。書くのは MIKAGE: mikage/input/interests/…）。新着画像のカードにも効く。
import { useEffect, useRef, useState } from "react";
import { PlusIcon, RefreshCwIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Bar, FieldRow, Note, Notice } from "@/components/app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { modal, status } from "../../core/esri";
import { el } from "../../core/util";
import * as dr from "../drawn";
import { written } from "../input-api";
import { type InputProps, useAct, useMended } from "./common";
import { ShapeField, clearDrawn, useEditForm } from "./Linked";
import { changesOf } from "./forms";

export interface Item {
  id: string;
  kind: "point" | "area";
  name: string;
  color: string;
  note: string;
  shape: string;
  point?: [number, number];
  rings?: [number, number][][];
}

interface Form {
  id: string;
  kind: "point" | "area";
  name: string;
  color: string;
  note: string;
  shape: dr.Shape | null;
}

const shapeOf = (x: Item): dr.Shape | null =>
  x.kind === "point" ? (x.point ? { kind: "point", point: x.point } : null) : x.rings?.length ? { kind: "polygon", rings: dr.openRings(x.rings) } : null;
const formOf = (x: Item): Form => ({ id: x.id, kind: x.kind, name: x.name, color: x.color, note: x.note, shape: shapeOf(x) });
const valuesOf = (f: Form) => ({ name: f.name, color: f.color, note: f.note });

export function InterestsInput({ p, state, wall, call }: InputProps) {
  const kinds = (Array.isArray(state.kinds) ? state.kinds : []) as [string, string][];
  const color = typeof state.color === "string" ? state.color : "#f97316";
  const title = typeof state.label === "string" && state.label ? state.label : "関心地域・地点";
  const owner = `interests:${p.id}`;
  const firstKind = (kinds[0]?.[0] ?? "point") as Form["kind"];
  const blank = (kind: Form["kind"] = firstKind): Form => ({ id: "", kind, name: "", color, note: "", shape: null });
  const [items, setItems] = useState<Item[] | null>(null);
  const { f, opened, set, open, send, leave } = useEditForm<Form>(owner, title, () => blank(), (x) => [x.name, x.color, x.note]);
  const act = useAct();
  useMended(act, f, dr.drawnOf(owner));
  const seen = written.value.at;
  // 前の頼みの答えがあとから来ても使わない
  const asked = useRef(0);
  const load = () => void act.run(async () => {
    const n = ++asked.current;
    const v = await call<{ items: Item[] }>("list");
    if (n === asked.current) setItems(v.items);
  });
  useEffect(load, [seen]); // eslint-disable-line react-hooks/exhaustive-deps
  const pick = async (x: Item) => {
    if (await leave()) open(formOf(x));
  };
  const fresh = async () => {
    if (await leave()) open(blank(f.kind));
  };
  // 地域と地点では形が違うので、描いた形は消す（名前・色・メモは残す）
  const kindTo = (kind: Form["kind"]) => {
    clearDrawn(owner);
    set({ kind });
  };
  const word = f.kind === "point" ? "地点" : "地域";
  const save = () => void act.save(async () => {
    if (!f.name.trim()) throw new Error("名前を入力");
    const drawn = dr.drawnOf(owner);
    const shape = drawn ?? (f.id ? null : f.shape);
    if (!f.id && !dr.hasShape(shape)) throw new Error(f.kind === "point" ? "地点を地図のパネルで置く" : "地域を地図のパネルで描く");
    const item = {
      ...(f.id ? { id: f.id, ...changesOf(valuesOf(f), valuesOf(opened)) } : { kind: f.kind, ...valuesOf(f) }),
      ...(shape?.kind === "point" ? { point: shape.point } : shape?.kind === "polygon" ? { rings: dr.closedRings(shape) } : {}),
    };
    const saved = send();
    const v = await call<{ item: Item; new: boolean }>("save", { item });
    saved(formOf(v.item));
    status(`${title}「${v.item.name}」を${v.new ? "保存" : "更新"}`);
  });
  const remove = () => void act.run(async () => {
    const yes = await modal(`${title}の削除`, [el("p", { text: `「${f.name}」を削除` })], [{ label: "取消", value: null }, { label: "削除", value: true, cls: "primary" }]);
    if (!yes) return;
    const v = await call<{ ok: boolean; failed: string[] }>("delete", { ids: [f.id] });
    if (!v.ok) throw new Error(`削除できなかったもの: ${v.failed.join("・")}`);
    status(`${title}「${f.name}」を削除`);
    open(blank(f.kind));
  });
  return (
    <div className="interestsInput flex flex-col gap-1.5 text-sm">
      <Bar>
        <span className="text-xs font-medium">自分の{title}</span>
        <Button size="icon-xs" variant="ghost" aria-label="最新を取得" title="最新を取得" disabled={act.busy} onClick={load}><RefreshCwIcon /></Button>
        {items ? <Note>{items.length} 件</Note> : null}
      </Bar>
      {!items ? (act.busy ? <Spinner /> : null) : !items.length ? <Note>{title}なし（下で置く・描く）</Note> : (
        <ul className="interestList flex max-h-44 flex-col overflow-auto rounded border">
          {items.map((x) => (
            <li key={x.id} data-interest={x.id} className={cn("interestRow border-t first:border-t-0", f.id === x.id && "bg-muted/60")}>
              <button type="button" className="flex w-full items-center gap-1.5 px-1.5 py-0.5 text-left" onClick={() => void pick(x)} title={wall ? undefined : "押して直す（下の欄に）"}>
                <span className="size-3 shrink-0 rounded-sm border" style={{ background: x.color || color }} />
                <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap font-medium">{x.name}</span>
                <span className="shrink-0 text-xs text-muted-foreground">{x.shape}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {act.error ? <Notice tone="bad">{act.error}</Notice> : null}
      {wall ? (f.id ? <ShapeField owner={owner} kind={f.kind === "point" ? "point" : "polygon"} label={f.name} shown={f.shape} word="地域" disabled /> : null) : (
        <div className="interestForm flex flex-col rounded border px-2 py-1">
          <Bar className="pb-0.5">
            <span className="text-xs font-medium">{f.id ? `関心${word}を直す` : `新しい関心${word}`}</span>
            {f.id ? <Button size="xs" variant="ghost" className="ml-auto" onClick={() => void fresh()}><PlusIcon />新しく</Button> : null}
          </Bar>
          {!f.id && kinds.length > 1 ? (
            <FieldRow label="種類">
              <NativeSelect size="sm" value={f.kind} aria-label="種類" onChange={(e) => kindTo(e.target.value as Form["kind"])}>
                {kinds.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
              </NativeSelect>
            </FieldRow>
          ) : null}
          <FieldRow label="名前" as="label"><Input className="h-7 flex-1" value={f.name} aria-label="名前" onChange={(e) => set({ name: e.target.value })} /></FieldRow>
          <FieldRow label="色">
            <input type="color" className="h-6 w-10 cursor-pointer rounded border bg-transparent p-0" aria-label="色" value={/^#[0-9a-f]{6}$/i.test(f.color) ? f.color : color}
              onChange={(e) => set({ color: e.target.value })} />
          </FieldRow>
          <FieldRow label="メモ"><Input className="h-7 flex-1" value={f.note} aria-label="メモ" onChange={(e) => set({ note: e.target.value })} /></FieldRow>
          <FieldRow label={word}>
            <ShapeField owner={owner} kind={f.kind === "point" ? "point" : "polygon"} label={`関心${word}${f.name ? `「${f.name}」` : ""}`} shown={f.shape} word="地域" empty="未設定" />
          </FieldRow>
          <Bar className="pt-1">
            <Button size="sm" disabled={act.busy} onClick={save}>{f.id ? "更新" : "保存"}</Button>
            {f.id ? <Button size="sm" variant="ghost" className="ml-auto text-destructive" disabled={act.busy} onClick={remove}>削除</Button> : null}
          </Bar>
        </div>
      )}
    </div>
  );
}
